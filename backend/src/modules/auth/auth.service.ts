import {
  Injectable,
  Inject,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { INJECT_TOKENS } from '@/common/constants/inject-tokens';
import {
  AUTH_CONSTANTS,
  parseDurationToMs,
} from '@/common/constants/auth.constants';
import { ERROR_CODES } from '@/common/constants/error-codes';
import { JwtPayload } from '@/common/types';
import { IUsersRepository } from '@/modules/users/interfaces/users-repository.interface';
import {
  RegisterDto,
  LoginDto,
  ForgotPasswordDto,
  VerifyResetOtpDto,
  ResetPasswordDto,
} from './dto';
import {
  AuthTokens,
  AuthResponse,
  UserResponse,
} from './interfaces/auth.interface';
import { MailService } from './services/mail.service';
import { AppLocale, DEFAULT_LOCALE } from '@/common/i18n/locale.util';
import { OtpService } from './services/otp.service';
import { PasswordResetService } from './services/password-reset.service';
import { TokenBlacklistService } from './services/token-blacklist.service';
import { User, AuthProvider, UserRole } from '@prisma/client';

const OAUTH_EXCHANGE_CODE_PATTERN = new RegExp(
  `^[a-f0-9]{${AUTH_CONSTANTS.OAUTH_EXCHANGE_CODE_BYTES * 2}}$`,
  'i',
);

export interface RegisterResult {
  message: string;
  expiresIn: number;
  retryAfter: number;
  registrationId: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(INJECT_TOKENS.USER_REPOSITORY)
    private readonly usersRepository: IUsersRepository,
    @Inject('REDIS_CLIENT')
    private readonly redisClient: Redis,
    @InjectQueue(AUTH_CONSTANTS.MAIL_QUEUE)
    private readonly mailQueue: Queue,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly otpService: OtpService,
    private readonly passwordResetService: PasswordResetService,
    private readonly tokenBlacklistService: TokenBlacklistService,
  ) {}

  public getPrimaryFrontendUrl(): string {
    return this.configService
      .getOrThrow<string>('FRONTEND_BASE_URL')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
  }

  private hashVerificationToken(token: string): string {
    const secret = this.configService.getOrThrow<string>('JWT_SECRET');
    return crypto.createHmac('sha256', secret).update(token).digest('hex');
  }

  /**
   * Helper: Atomic GET and DEL via Redis Lua script to prevent race conditions.
   * Guarantees single-use consumption even under concurrent requests.
   */
  public async atomicGetDel(key: string): Promise<string | null> {
    const luaScript = `
      local val = redis.call("get", KEYS[1])
      if val then
        redis.call("del", KEYS[1])
      end
      return val
    `;
    const result = await this.redisClient.eval(luaScript, 1, key);
    return typeof result === 'string' ? result : null;
  }

  /**
   * Đăng ký tài khoản bằng email & mật khẩu:
   * Lưu draft trong Redis với thời hạn 30 phút, gửi email link xác thực.
   * KHÔNG phát phiên hoặc cấp token khi chưa xác thực email.
   */
  async register(
    dto: RegisterDto,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<RegisterResult> {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const existingUser =
      await this.usersRepository.findByEmail(normalizedEmail);

    if (existingUser && existingUser.isVerified) {
      throw new ConflictException(
        'Email này đã được sử dụng bởi một tài khoản khác',
      );
    }

    const registrationId = randomUUID();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashVerificationToken(rawToken);

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    const draft = {
      registrationId,
      email: normalizedEmail,
      fullName: dto.fullName.trim(),
      passwordHash,
      tokenHash,
      createdAt: Date.now(),
    };

    const tokenKey = `email_verification:token:${tokenHash}`;
    const regKey = `email_verification:reg:${registrationId}`;
    const cooldownKey = `email_verification:cooldown:${registrationId}`;

    // ponytail: multi() pipelines all 3 writes in one round-trip and prevents partial state on process crash between awaits
    await this.redisClient
      .multi()
      .set(
        tokenKey,
        JSON.stringify(draft),
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      )
      .set(
        regKey,
        JSON.stringify(draft),
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      )
      .set(
        cooldownKey,
        '1',
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_COOLDOWN_SECONDS,
      )
      .exec();

    const frontendUrl = this.getPrimaryFrontendUrl();
    const verificationUrl = `${frontendUrl}/verify-email?token=${rawToken}`;

    // Dispatch email job to BullMQ queue — returns in ~20ms, worker retries on failure
    await this.mailQueue.add(
      'send-verification-email',
      { email: normalizedEmail, verificationUrl, locale },
      { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
    );

    return {
      message:
        'Đăng ký thành công! Vui lòng kiểm tra hộp thư email của bạn để xác thực tài khoản.',
      expiresIn: AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      retryAfter: AUTH_CONSTANTS.EMAIL_VERIFICATION_COOLDOWN_SECONDS,
      registrationId,
    };
  }

  /**
   * Xác thực tài khoản qua link email:
   * Consume verification token một lần duy nhất, lưu credentials và cấp phiên đăng nhập.
   */
  async verifyEmail(token: string): Promise<AuthResponse> {
    if (!token || typeof token !== 'string') {
      throw new BadRequestException('Mã xác thực email không hợp lệ');
    }

    const tokenHash = this.hashVerificationToken(token);
    const tokenKey = `email_verification:token:${tokenHash}`;

    const rawDraft = await this.atomicGetDel(tokenKey);
    if (!rawDraft) {
      throw new BadRequestException(
        'Đường link xác thực không hợp lệ hoặc đã hết hạn. Vui lòng yêu cầu gửi lại.',
      );
    }

    let draft: {
      registrationId: string;
      email: string;
      fullName: string;
      passwordHash: string;
    };

    try {
      draft = JSON.parse(rawDraft) as typeof draft;
    } catch {
      throw new BadRequestException('Dữ liệu xác thực không hợp lệ');
    }

    await this.redisClient.del(
      `email_verification:reg:${draft.registrationId}`,
    );

    let user = await this.usersRepository.findByEmail(draft.email);
    if (user && user.isVerified) {
      throw new ConflictException(
        'Email này đã được xác thực trước đó. Vui lòng đăng nhập.',
      );
    }

    if (user) {
      user = await this.usersRepository.update(user.id, {
        fullName: draft.fullName,
        passwordHash: draft.passwordHash,
        isVerified: true,
        verifiedAt: new Date(),
      });
    } else {
      user = await this.usersRepository.create({
        email: draft.email,
        fullName: draft.fullName,
        passwordHash: draft.passwordHash,
        avatarUrl: '/avatars/default-1.png',
        isVerified: true,
        verifiedAt: new Date(),
      });
    }

    // Set completion signal in Redis so waiting tab or other devices can auto-login (TTL: 120s)
    const completionKey = `email_verification:completed:${draft.registrationId}`;
    await this.redisClient.set(
      completionKey,
      user.id,
      'EX',
      AUTH_CONSTANTS.REGISTRATION_COMPLETION_TTL_SECONDS,
    );

    const tokens = await this.generateTokens(user);
    const formattedUser = await this.formatUserResponse(user);
    return { user: formattedUser, tokens };
  }

  /**
   * Check if a registration was verified by another tab or mobile device.
   * Atomically exchanges the completion signal for an active session.
   */
  async checkRegistrationStatus(registrationId: string): Promise<{
    verified: boolean;
    user?: UserResponse;
    tokens?: AuthTokens;
  }> {
    if (!registrationId) {
      return { verified: false };
    }

    const completionKey = `email_verification:completed:${registrationId}`;
    const userId = await this.atomicGetDel(completionKey);
    if (!userId) {
      return { verified: false };
    }

    const user = await this.usersRepository.findById(userId);
    if (!user || !user.isActive) {
      return { verified: false };
    }

    const tokens = await this.generateTokens(user);
    const formattedUser = await this.formatUserResponse(user);
    return { verified: true, user: formattedUser, tokens };
  }

  /**
   * Gửi lại email xác thực: Vô hiệu hóa link cũ và cấp link mới.
   */
  async resendVerificationEmail(
    registrationId: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<{
    message: string;
    expiresIn: number;
    retryAfter: number;
    registrationId: string;
  }> {
    const cooldownKey = `email_verification:cooldown:${registrationId}`;
    const remainingCooldown = await this.redisClient.ttl(cooldownKey);
    if (remainingCooldown > 0) {
      throw new BadRequestException(
        `Vui lòng đợi ${remainingCooldown} giây trước khi yêu cầu gửi lại email xác thực`,
      );
    }

    const regKey = `email_verification:reg:${registrationId}`;
    const rawReg = await this.redisClient.get(regKey);
    if (!rawReg) {
      throw new BadRequestException(
        'Phiên đăng ký đã hết hạn hoặc không tồn tại. Vui lòng đăng ký lại.',
      );
    }

    const draft = JSON.parse(rawReg) as {
      tokenHash?: string;
      email: string;
      [key: string]: unknown;
    };
    if (draft.tokenHash) {
      await this.redisClient.del(`email_verification:token:${draft.tokenHash}`);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashVerificationToken(rawToken);
    draft.tokenHash = tokenHash;

    const tokenKey = `email_verification:token:${tokenHash}`;
    await this.redisClient
      .multi()
      .set(
        tokenKey,
        JSON.stringify(draft),
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      )
      .set(
        regKey,
        JSON.stringify(draft),
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      )
      .set(
        cooldownKey,
        '1',
        'EX',
        AUTH_CONSTANTS.EMAIL_VERIFICATION_COOLDOWN_SECONDS,
      )
      .exec();

    const frontendUrl = this.getPrimaryFrontendUrl();
    const verificationUrl = `${frontendUrl}/verify-email?token=${rawToken}`;

    // Dispatch email job to BullMQ queue
    await this.mailQueue.add(
      'send-verification-email',
      { email: draft.email, verificationUrl, locale },
      { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
    );

    return {
      message: 'Đã gửi lại email xác thực. Vui lòng kiểm tra hộp thư của bạn.',
      expiresIn: AUTH_CONSTANTS.EMAIL_VERIFICATION_TTL_SECONDS,
      retryAfter: AUTH_CONSTANTS.EMAIL_VERIFICATION_COOLDOWN_SECONDS,
      registrationId,
    };
  }

  /**
   * Đăng nhập bằng email hoặc tên tài khoản (hỗ trợ tài khoản legacy).
   * Kiểm tra mật khẩu trước, nếu tài khoản chưa kích hoạt trả về EMAIL_NOT_VERIFIED.
   */
  async login(dto: LoginDto): Promise<AuthResponse> {
    const trimmedIdentifier = dto.identifier.trim();
    const user = await this.usersRepository.findByIdentifier(trimmedIdentifier);

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException(
        'Tên đăng nhập hoặc mật khẩu không chính xác',
      );
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException(
        'Tên đăng nhập hoặc mật khẩu không chính xác',
      );
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Tài khoản của bạn đã bị khóa');
    }

    if (!user.isVerified) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'EMAIL_NOT_VERIFIED',
        message:
          'Tài khoản chưa được kích hoạt. Vui lòng kiểm tra email để xác thực tài khoản.',
      });
    }

    const tokens = await this.generateTokens(user);
    const formattedUser = await this.formatUserResponse(user);
    return { user: formattedUser, tokens };
  }

  /**
   * Xử lý OAuth callback cho Google: xác thực/tạo user và cấp mã đổi phiên 1 lần (60s).
   * Không cấp JWT/cookie trực tiếp trên domain backend để tránh cookie lệch origin và session mồ côi.
   */
  async handleOAuthCallback(oauthProfile: {
    provider: string;
    providerUserId: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<{ code: string }> {
    const user = await this.resolveOAuthUser(oauthProfile);
    const code = await this.createOAuthExchangeCode(user.id);
    return { code };
  }

  /**
   * Issues a short-lived (60s) single-use opaque code hashed with HMAC in Redis (storing only userId,
   * never plaintext JWTs) so a cross-origin OAuth callback can mint HttpOnly cookies on the frontend origin.
   */
  async createOAuthExchangeCode(userId: string): Promise<string> {
    const rawCode = crypto
      .randomBytes(AUTH_CONSTANTS.OAUTH_EXCHANGE_CODE_BYTES)
      .toString('hex');
    const codeHash = this.hashVerificationToken(rawCode);
    await this.redisClient.set(
      `${AUTH_CONSTANTS.OAUTH_EXCHANGE_PREFIX}${codeHash}`,
      userId,
      'EX',
      AUTH_CONSTANTS.OAUTH_EXCHANGE_TTL_SECONDS,
    );
    return rawCode;
  }

  /**
   * Atomically exchanges a single-use OAuth code for a fresh token pair.
   */
  async consumeOAuthExchangeCode(code: string): Promise<AuthTokens> {
    const trimmed = typeof code === 'string' ? code.trim() : '';
    if (!OAUTH_EXCHANGE_CODE_PATTERN.test(trimmed)) {
      throw new UnauthorizedException('Mã xác thực OAuth không hợp lệ');
    }

    const codeHash = this.hashVerificationToken(trimmed);
    const userId = await this.atomicGetDel(
      `${AUTH_CONSTANTS.OAUTH_EXCHANGE_PREFIX}${codeHash}`,
    );
    if (!userId) {
      throw new UnauthorizedException(
        'Mã xác thực OAuth không hợp lệ hoặc đã hết hạn',
      );
    }

    const user = await this.usersRepository.findById(userId);
    if (!user || !user.isActive) {
      throw new UnauthorizedException(
        'Tài khoản đã bị vô hiệu hóa hoặc không tồn tại',
      );
    }

    return this.generateTokens(user);
  }

  async getProfile(userId: string): Promise<UserResponse> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new UnauthorizedException('Người dùng không tồn tại');
    }
    return this.formatUserResponse(user);
  }

  private async resolveOAuthUser(oauthProfile: {
    provider: string;
    providerUserId: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<User> {
    const existingIdentity = await this.usersRepository.findIdentity(
      oauthProfile.provider,
      oauthProfile.providerUserId,
    );

    let user: User | null = null;

    if (existingIdentity) {
      user =
        (existingIdentity as { user?: User }).user ||
        (await this.usersRepository.findById(existingIdentity.userId));
    } else {
      const normalizedEmail = oauthProfile.email.toLowerCase().trim();
      user = await this.usersRepository.findByEmail(normalizedEmail);

      if (user) {
        if (!user.isVerified) {
          throw new ConflictException(
            'Email này đã được dùng nhưng chưa xác thực. Vui lòng hoàn tất đăng ký qua email trước.',
          );
        }

        // Verified ở cả 2 phía → link Google vào tài khoản local hiện có
        await this.usersRepository.createIdentity({
          user: { connect: { id: user.id } },
          provider: oauthProfile.provider as AuthProvider,
          providerUserId: oauthProfile.providerUserId,
          canSignIn: true,
          identityData: oauthProfile,
        });
      } else {
        user = await this.usersRepository.create({
          email: normalizedEmail,
          fullName: oauthProfile.fullName,
          avatarUrl: oauthProfile.avatarUrl || '/avatars/default-1.png',
          isVerified: true,
          verifiedAt: new Date(),
        });

        await this.usersRepository.createIdentity({
          user: { connect: { id: user.id } },
          provider: oauthProfile.provider as AuthProvider,
          providerUserId: oauthProfile.providerUserId,
          canSignIn: true,
          identityData: oauthProfile,
        });
      }
    }

    if (!user || !user.isActive) {
      throw new UnauthorizedException(
        'Tài khoản đã bị vô hiệu hóa hoặc không tồn tại',
      );
    }

    return user;
  }

  /**
   * Xử lý đăng nhập/đăng ký qua Google OAuth.
   * - Identity tồn tại → đăng nhập thẳng.
   * - Email trùng tài khoản local đã verified → tự động link Google vào, đăng nhập.
   * - Email trùng tài khoản local chưa verified → ConflictException (hoàn tất đăng ký email trước).
   * - Email mới → tạo user + identity, isVerified = true ngay.
   */
  async validateOAuthUser(oauthProfile: {
    provider: string;
    providerUserId: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<AuthResponse> {
    const user = await this.resolveOAuthUser(oauthProfile);
    const tokens = await this.generateTokens(user);
    const formattedUser = await this.formatUserResponse(user);
    return { user: formattedUser, tokens };
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<{ message: string; expiresIn: number; retryAfter: number }> {
    return this.passwordResetService.forgotPassword(dto.email, locale);
  }

  async verifyResetOtp(
    dto: VerifyResetOtpDto,
  ): Promise<{ resetTicket: string; expiresIn: number }> {
    return this.passwordResetService.verifyResetOtp(dto.email, dto.otp);
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    return this.passwordResetService.resetPassword(
      dto.resetTicket,
      dto.password,
    );
  }

  private getAccessTokenExpiresIn(): string {
    return this.configService.get<string>(
      'JWT_EXPIRES_IN',
      AUTH_CONSTANTS.DEFAULT_ACCESS_TOKEN_EXPIRES_IN,
    );
  }

  private getRefreshTokenExpiresIn(): string {
    return this.configService.get<string>(
      'JWT_REFRESH_EXPIRES_IN',
      AUTH_CONSTANTS.DEFAULT_REFRESH_TOKEN_EXPIRES_IN,
    );
  }

  private getRefreshTtlSeconds(): number {
    return Math.ceil(
      parseDurationToMs(this.getRefreshTokenExpiresIn()) / 1_000,
    );
  }

  async refreshTokens(refreshToken: string): Promise<AuthTokens> {
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(
        refreshToken,
        {
          secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
        },
      );

      if (!payload.sub || !payload.sid || !payload.jti) {
        throw new UnauthorizedException({
          code: ERROR_CODES.TOKEN_REVOKED,
          message: 'Refresh token không hợp lệ',
        });
      }

      const user = await this.usersRepository.findById(payload.sub);
      if (!user || !user.isActive) {
        await this.tokenBlacklistService.revokeRefreshSessionBySid(payload.sid);
        throw new UnauthorizedException(
          'Tài khoản không hợp lệ hoặc đã bị khóa',
        );
      }

      const currentAuthVersion = user.authVersion ?? 0;
      const tokenAuthVersion = payload.authVersion ?? 0;
      if (tokenAuthVersion !== currentAuthVersion) {
        await this.tokenBlacklistService.revokeRefreshSessionBySid(payload.sid);
        throw new UnauthorizedException({
          code: ERROR_CODES.TOKEN_REVOKED,
          message: 'Phiên làm việc đã hết hạn do thay đổi tài khoản',
        });
      }

      const nextAccessJti = randomUUID();
      const nextRefreshJti = randomUUID();

      const rotateStatus =
        await this.tokenBlacklistService.rotateRefreshSession(
          payload.sid,
          payload.jti,
          nextRefreshJti,
          this.getRefreshTtlSeconds(),
        );

      if (
        rotateStatus === AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED
      ) {
        this.logger.warn(
          `Refresh token reuse detected for user=${user.id}, sid=${payload.sid} — session revoked`,
        );
        throw new UnauthorizedException({
          code: ERROR_CODES.TOKEN_REVOKED,
          message:
            'Phát hiện sử dụng lại refresh token, phiên đăng nhập đã bị thu hồi',
        });
      }

      if (rotateStatus !== AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK) {
        throw new UnauthorizedException({
          code: ERROR_CODES.TOKEN_REVOKED,
          message: 'Phiên đăng nhập đã bị thu hồi hoặc hết hạn',
        });
      }

      return this.signTokenPair(user, {
        accessJti: nextAccessJti,
        refreshJti: nextRefreshJti,
        sid: payload.sid,
      });
    } catch (err: unknown) {
      if (
        err instanceof UnauthorizedException ||
        err instanceof ServiceUnavailableException
      ) {
        throw err;
      }
      throw new UnauthorizedException(
        'Refresh token không hợp lệ hoặc đã hết hạn',
      );
    }
  }

  async logout(options: {
    accessToken?: string;
    refreshToken?: string;
  }): Promise<void> {
    await Promise.all([
      options.accessToken
        ? this.tokenBlacklistService.revokeAccessToken(options.accessToken)
        : Promise.resolve(),
      options.refreshToken
        ? this.tokenBlacklistService.revokeRefreshSession(options.refreshToken)
        : Promise.resolve(),
    ]);
  }

  private async signTokenPair(
    user: User,
    ids: { accessJti: string; refreshJti: string; sid: string },
  ): Promise<AuthTokens> {
    const basePayload = {
      sub: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      authVersion: user.authVersion ?? 0,
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { ...basePayload, jti: ids.accessJti },
        {
          secret: this.configService.getOrThrow<string>('JWT_SECRET'),
          expiresIn:
            this.getAccessTokenExpiresIn() as `${number}${'s' | 'm' | 'h' | 'd'}`,
        },
      ),
      this.jwtService.signAsync(
        { ...basePayload, jti: ids.refreshJti, sid: ids.sid },
        {
          secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
          expiresIn:
            this.getRefreshTokenExpiresIn() as `${number}${'s' | 'm' | 'h' | 'd'}`,
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  private async generateTokens(user: User): Promise<AuthTokens> {
    const sid = randomUUID();
    const accessJti = randomUUID();
    const refreshJti = randomUUID();

    const tokens = await this.signTokenPair(user, {
      accessJti,
      refreshJti,
      sid,
    });

    await this.tokenBlacklistService.registerRefreshSession(
      sid,
      refreshJti,
      this.getRefreshTtlSeconds(),
    );

    return tokens;
  }

  public async formatUserResponse(user: User): Promise<UserResponse> {
    const userWithIdentities =
      await this.usersRepository.findUserWithIdentities(user.id);
    const identities = userWithIdentities?.identities || [];

    const authMethods: ('LOCAL' | 'GOOGLE')[] = [];
    if (user.passwordHash) {
      authMethods.push('LOCAL');
    }
    if (identities.some((identity) => identity.provider === 'GOOGLE')) {
      authMethods.push('GOOGLE');
    }

    const hasVerifiedEmail = Boolean(user.email && user.isVerified);
    const canResetPasswordByEmail = Boolean(
      user.passwordHash && user.email && user.isVerified,
    );

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      role: user.role,
      isVerified: user.isVerified,
      isVerifiedCreator: Boolean(
        user.isVerifiedCreator || user.role === UserRole.ADMIN,
      ),
      authMethods,
      capabilities: {
        hasVerifiedEmail,
        canResetPasswordByEmail,
      },
    };
  }
}

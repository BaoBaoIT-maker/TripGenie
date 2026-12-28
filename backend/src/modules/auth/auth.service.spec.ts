import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { MailService } from './services/mail.service';
import { OtpService } from './services/otp.service';
import { PasswordResetService } from './services/password-reset.service';
import { TokenBlacklistService } from './services/token-blacklist.service';
import { INJECT_TOKENS } from '@/common/constants/inject-tokens';
import { AUTH_CONSTANTS } from '@/common/constants/auth.constants';
import { ERROR_CODES } from '@/common/constants/error-codes';

describe('AuthService', () => {
  let authService: AuthService;
  let mockUsersRepository: any;
  let mockJwtService: any;
  let mockConfigService: any;
  let mockMailService: any;
  let mockMailQueue: any;
  let mockOtpService: any;
  let mockPasswordResetService: any;
  let mockRedisClient: any;
  let mockTokenBlacklistService: any;

  beforeEach(async () => {
    mockUsersRepository = {
      findByEmail: jest.fn(),
      findByUsername: jest.fn(),
      findByIdentifier: jest.fn(),
      findById: jest.fn(),
      findUserWithIdentities: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findIdentity: jest.fn(),
      createIdentity: jest.fn(),
    };

    mockJwtService = {
      signAsync: jest.fn().mockResolvedValue('mock_token'),
      verify: jest.fn(),
      verifyAsync: jest.fn(),
      decode: jest.fn().mockReturnValue({
        jti: 'mock_jti',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    };

    mockConfigService = {
      get: jest.fn().mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'JWT_SECRET') return 'secret';
        if (key === 'JWT_REFRESH_SECRET') return 'refresh_secret';
        if (key === 'GOOGLE_CLIENT_ID') return 'google_id';
        if (key === 'GOOGLE_CALLBACK_URL')
          return 'http://localhost:3000/api/v1/auth/google/callback';
        return defaultValue;
      }),
      getOrThrow: jest.fn().mockImplementation((key: string) => {
        if (key === 'JWT_SECRET') return 'secret';
        if (key === 'JWT_REFRESH_SECRET') return 'refresh_secret';
        if (key === 'FRONTEND_BASE_URL') return 'http://localhost:3001';
        throw new Error(`Missing config key: ${key}`);
      }),
    };

    mockMailService = {
      sendOtpEmail: jest.fn().mockResolvedValue(true),
      sendVerificationLinkEmail: jest.fn().mockResolvedValue(true),
    };

    mockMailQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    mockOtpService = {
      generateAndSendOtp: jest.fn().mockResolvedValue({
        message: 'Mã OTP đã gửi',
        expiresIn: 600,
        retryAfter: 60,
      }),
      verifyOtp: jest.fn().mockResolvedValue(true),
    };

    mockPasswordResetService = {
      forgotPassword: jest.fn().mockResolvedValue({
        message: 'Mã OTP đã gửi nếu tồn tại',
        expiresIn: 600,
        retryAfter: 60,
      }),
      verifyResetOtp: jest.fn().mockResolvedValue({
        resetTicket: 'mock_ticket',
        expiresIn: 300,
      }),
      resetPassword: jest.fn().mockResolvedValue({
        message: 'Đặt lại mật khẩu thành công',
      }),
    };

    const redisStore = new Map<string, string>();
    const mockPipeline = {
      set: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    mockRedisClient = {
      set: jest.fn().mockImplementation((key: string, val: string) => {
        redisStore.set(key, val);
        return Promise.resolve('OK');
      }),
      get: jest.fn().mockImplementation((key: string) => {
        return Promise.resolve(redisStore.get(key) || null);
      }),
      del: jest.fn().mockImplementation((...keys: string[]) => {
        let count = 0;
        for (const key of keys) {
          if (redisStore.delete(key)) count++;
        }
        return Promise.resolve(count);
      }),
      ttl: jest.fn().mockResolvedValue(-1),
      eval: jest
        .fn()
        .mockImplementation(
          (_script: string, _numKeys: number, key: string) => {
            const val = redisStore.get(key) || null;
            if (val) {
              redisStore.delete(key);
            }
            return Promise.resolve(val);
          },
        ),
      multi: jest.fn().mockReturnValue(mockPipeline),
    };

    mockTokenBlacklistService = {
      revokeAccessToken: jest.fn().mockResolvedValue(undefined),
      revokeByJti: jest.fn().mockResolvedValue(undefined),
      isBlacklisted: jest.fn().mockResolvedValue(false),
      registerRefreshSession: jest.fn().mockResolvedValue(undefined),
      rotateRefreshSession: jest
        .fn()
        .mockResolvedValue(AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK),
      revokeRefreshSession: jest.fn().mockResolvedValue(undefined),
      revokeRefreshSessionBySid: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: INJECT_TOKENS.USER_REPOSITORY,
          useValue: mockUsersRepository,
        },
        { provide: 'REDIS_CLIENT', useValue: mockRedisClient },
        {
          provide: getQueueToken(AUTH_CONSTANTS.MAIL_QUEUE),
          useValue: mockMailQueue,
        },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: MailService, useValue: mockMailService },
        { provide: OtpService, useValue: mockOtpService },
        { provide: PasswordResetService, useValue: mockPasswordResetService },
        { provide: TokenBlacklistService, useValue: mockTokenBlacklistService },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
  });

  describe('register', () => {
    it('nên ném ra ConflictException nếu email đã tồn tại và đã xác thực', async () => {
      mockUsersRepository.findByEmail.mockResolvedValue({
        id: '1',
        email: 'traveler1@example.com',
        isVerified: true,
      });

      await expect(
        authService.register({
          email: 'traveler1@example.com',
          password: 'Password123!',
          fullName: 'Test User',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('nên lưu draft vào Redis, gửi email xác thực và trả về registrationId mà không cấp session', async () => {
      mockUsersRepository.findByEmail.mockResolvedValue(null);

      const result = await authService.register({
        email: 'traveler1@example.com',
        password: 'Password123!',
        fullName: 'Test User',
      });

      expect(mockRedisClient.multi).toHaveBeenCalled();
      expect(mockMailQueue.add).toHaveBeenCalledWith(
        'send-verification-email',
        expect.objectContaining({
          email: 'traveler1@example.com',
          verificationUrl: expect.stringContaining('/verify-email?token='),
        }),
        expect.any(Object),
      );
      expect(result.registrationId).toBeDefined();
      expect(result.message).toContain('xác thực tài khoản');
      expect((result as any).tokens).toBeUndefined();
    });
  });

  describe('checkRegistrationStatus', () => {
    it('nên trả về verified: false nếu registrationId chưa hoàn tất', async () => {
      mockRedisClient.eval.mockResolvedValueOnce(null);
      const res = await authService.checkRegistrationStatus('reg-not-ready');
      expect(res.verified).toBe(false);
      expect(res.tokens).toBeUndefined();
    });

    it('nên trả về verified: true và cấp session nếu registrationId đã hoàn tất', async () => {
      mockRedisClient.eval.mockResolvedValueOnce('user-1');
      mockUsersRepository.findById.mockResolvedValueOnce({
        id: 'user-1',
        email: 'traveler1@example.com',
        fullName: 'Test User',
        isActive: true,
        isVerified: true,
      });
      mockUsersRepository.findUserWithIdentities.mockResolvedValueOnce({
        id: 'user-1',
        identities: [],
      });

      const res = await authService.checkRegistrationStatus('reg-completed');
      expect(res.verified).toBe(true);
      expect(res.user).toBeDefined();
      expect(res.tokens).toBeDefined();
    });
  });

  describe('verifyEmail', () => {
    it('nên từ chối nếu token không hợp lệ hoặc đã hết hạn', async () => {
      await expect(authService.verifyEmail('invalid-token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('nên tạo tài khoản và cấp phiên khi token hợp lệ', async () => {
      const regId = 'reg-123';
      const email = 'newuser@example.com';
      const token = 'valid-token-32-chars-long-test-string-here';
      const tokenHash = (authService as any).hashVerificationToken(token);

      await mockRedisClient.set(
        `email_verification:token:${tokenHash}`,
        JSON.stringify({
          registrationId: regId,
          email,
          fullName: 'New User',
          passwordHash: 'hashed_pwd',
        }),
      );

      const createdUser = {
        id: 'user-new',
        email,
        fullName: 'New User',
        isVerified: true,
        role: 'USER',
      };
      mockUsersRepository.findByEmail.mockResolvedValue(null);
      mockUsersRepository.create.mockResolvedValue(createdUser);
      mockUsersRepository.findUserWithIdentities.mockResolvedValue({
        ...createdUser,
        identities: [],
      });

      const result = await authService.verifyEmail(token);
      expect(mockUsersRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email,
          fullName: 'New User',
          isVerified: true,
        }),
      );
      expect(result.tokens).toBeDefined();
      expect(result.user.email).toBe(email);
    });
  });

  describe('login', () => {
    it('nên từ chối đăng nhập nếu sai mật khẩu', async () => {
      const passwordHash = await bcrypt.hash('ValidPassword123!', 10);
      mockUsersRepository.findByIdentifier.mockResolvedValue({
        id: 'user-1',
        passwordHash,
        isActive: true,
        isVerified: true,
      });

      await expect(
        authService.login({
          identifier: 'user@example.com',
          password: 'WrongPassword',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('nên ném ForbiddenException với code EMAIL_NOT_VERIFIED nếu tài khoản chưa kích hoạt', async () => {
      const passwordHash = await bcrypt.hash('ValidPassword123!', 10);
      const user = {
        id: 'user-1',
        email: 'user@example.com',
        passwordHash,
        isActive: true,
        isVerified: false,
        role: 'USER',
      };
      mockUsersRepository.findByIdentifier.mockResolvedValue(user);

      try {
        await authService.login({
          identifier: 'user@example.com',
          password: 'ValidPassword123!',
        });
        fail('Should have thrown ForbiddenException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ForbiddenException);
        expect(err.getResponse()?.code).toBe('EMAIL_NOT_VERIFIED');
      }
    });

    it('nên đăng nhập thành công khi đúng mật khẩu và tài khoản đã kích hoạt', async () => {
      const passwordHash = await bcrypt.hash('ValidPassword123!', 10);
      const user = {
        id: 'user-1',
        email: 'user@example.com',
        passwordHash,
        isActive: true,
        isVerified: true,
        role: 'USER',
      };
      mockUsersRepository.findByIdentifier.mockResolvedValue(user);
      mockUsersRepository.findUserWithIdentities.mockResolvedValue({
        ...user,
        identities: [],
      });

      const result = await authService.login({
        identifier: 'user@example.com',
        password: 'ValidPassword123!',
      });

      expect(result.tokens).toBeDefined();
      expect(result.user.id).toBe('user-1');
    });
  });

  describe('Google OAuth login', () => {
    it('validateOAuthUser nên tự động link Google vào tài khoản local đã verified', async () => {
      const localUser = {
        id: 'user-local-1',
        email: 'alice@gmail.com',
        fullName: 'Alice',
        isVerified: true,
        isActive: true,
        passwordHash: 'hashed',
      };
      mockUsersRepository.findIdentity.mockResolvedValue(null);
      mockUsersRepository.findByEmail.mockResolvedValue(localUser);
      mockUsersRepository.findUserWithIdentities.mockResolvedValue({
        ...localUser,
        identities: [{ provider: 'GOOGLE' }],
      });

      const res = await authService.validateOAuthUser({
        provider: 'GOOGLE',
        providerUserId: 'g-123',
        email: 'alice@gmail.com',
        fullName: 'Alice',
      });

      expect(mockUsersRepository.createIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ canSignIn: true }),
      );
      expect(mockUsersRepository.create).not.toHaveBeenCalled();
      expect(res.tokens).toBeDefined();
    });

    it('validateOAuthUser nên từ chối nếu email trùng tài khoản local chưa xác thực', async () => {
      mockUsersRepository.findIdentity.mockResolvedValue(null);
      mockUsersRepository.findByEmail.mockResolvedValue({
        id: 'user-unverified',
        email: 'alice@gmail.com',
        isVerified: false,
        isActive: true,
      });

      await expect(
        authService.validateOAuthUser({
          provider: 'GOOGLE',
          providerUserId: 'g-123',
          email: 'alice@gmail.com',
          fullName: 'Alice',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('validateOAuthUser nên tạo mới Google user nếu chưa tồn tại', async () => {
      mockUsersRepository.findIdentity.mockResolvedValue(null);
      mockUsersRepository.findByEmail.mockResolvedValue(null);
      const createdUser = {
        id: 'g-user-1',
        email: 'newgoogle@gmail.com',
        fullName: 'Google User',
        isVerified: true,
        isActive: true,
      };
      mockUsersRepository.create.mockResolvedValue(createdUser);
      mockUsersRepository.findUserWithIdentities.mockResolvedValue({
        ...createdUser,
        identities: [{ provider: 'GOOGLE' }],
      });

      const res = await authService.validateOAuthUser({
        provider: 'GOOGLE',
        providerUserId: 'g-999',
        email: 'newgoogle@gmail.com',
        fullName: 'Google User',
      });

      expect(mockUsersRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'newgoogle@gmail.com',
          isVerified: true,
        }),
      );
      expect(mockUsersRepository.createIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ canSignIn: true }),
      );
      expect(res.tokens).toBeDefined();
    });
  });

  describe('token lifecycle: login, refresh rotation, logout', () => {
    const activeUser = {
      id: 'user-1',
      username: 'traveler1',
      email: 'user@example.com',
      fullName: 'Traveler One',
      role: 'USER',
      isActive: true,
      isVerified: true,
      authVersion: 2,
      passwordHash: '',
    };

    beforeEach(async () => {
      activeUser.passwordHash = await bcrypt.hash('ValidPassword123!', 10);
      mockUsersRepository.findByIdentifier.mockResolvedValue(activeUser);
      mockUsersRepository.findById.mockResolvedValue(activeUser);
      mockUsersRepository.findUserWithIdentities.mockResolvedValue({
        ...activeUser,
        identities: [],
      });
    });

    it('login đăng ký refresh session với sid, jti, TTL 7d và ký access token 15m', async () => {
      await authService.login({
        identifier: 'user@example.com',
        password: 'ValidPassword123!',
      });

      expect(mockJwtService.signAsync).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ sub: 'user-1', jti: expect.any(String) }),
        expect.objectContaining({ secret: 'secret', expiresIn: '15m' }),
      );
      expect(mockJwtService.signAsync).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          sub: 'user-1',
          jti: expect.any(String),
          sid: expect.any(String),
        }),
        expect.objectContaining({ secret: 'refresh_secret', expiresIn: '7d' }),
      );

      const refreshSignedPayload = mockJwtService.signAsync.mock.calls[1][0];
      expect(
        mockTokenBlacklistService.registerRefreshSession,
      ).toHaveBeenCalledWith(
        refreshSignedPayload.sid,
        refreshSignedPayload.jti,
        604800,
      );
    });

    it('refreshTokens xoay vòng session atomic và giữ nguyên sid với jti mới', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        sub: 'user-1',
        sid: 'sid-1',
        jti: 'old-refresh-jti',
        authVersion: 2,
      });
      mockTokenBlacklistService.rotateRefreshSession.mockResolvedValueOnce(
        AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK,
      );

      const tokens = await authService.refreshTokens('valid.refresh.token');

      expect(tokens).toEqual({
        accessToken: 'mock_token',
        refreshToken: 'mock_token',
      });
      expect(
        mockTokenBlacklistService.rotateRefreshSession,
      ).toHaveBeenCalledWith(
        'sid-1',
        'old-refresh-jti',
        expect.any(String),
        604800,
      );
      const nextRefreshJti =
        mockTokenBlacklistService.rotateRefreshSession.mock.calls[0][2];
      expect(nextRefreshJti).not.toBe('old-refresh-jti');
      expect(mockJwtService.signAsync).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          sid: 'sid-1',
          jti: nextRefreshJti,
        }),
        expect.any(Object),
      );
    });

    it('refreshTokens trả UnauthorizedException TOKEN_REVOKED khi session MISSING hoặc REUSED', async () => {
      for (const status of [
        AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.MISSING,
        AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED,
      ]) {
        mockJwtService.verifyAsync.mockResolvedValueOnce({
          sub: 'user-1',
          sid: 'sid-1',
          jti: 'stale-jti',
          authVersion: 2,
        });
        mockTokenBlacklistService.rotateRefreshSession.mockResolvedValueOnce(
          status,
        );

        await expect(authService.refreshTokens('token')).rejects.toMatchObject({
          response: expect.objectContaining({
            code: ERROR_CODES.TOKEN_REVOKED,
          }),
        });
      }
    });

    it('refreshTokens giữ nguyên ServiceUnavailableException khi Redis sập (fail-closed)', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        sub: 'user-1',
        sid: 'sid-1',
        jti: 'jti-1',
        authVersion: 2,
      });
      mockTokenBlacklistService.rotateRefreshSession.mockRejectedValueOnce(
        new ServiceUnavailableException('Redis down'),
      );

      await expect(authService.refreshTokens('token')).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('refreshTokens thu hồi sid khi user bị khóa hoặc lệch authVersion', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        sub: 'user-1',
        sid: 'sid-banned',
        jti: 'jti-1',
        authVersion: 2,
      });
      mockUsersRepository.findById.mockResolvedValueOnce({
        ...activeUser,
        isActive: false,
      });

      await expect(authService.refreshTokens('token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(
        mockTokenBlacklistService.revokeRefreshSessionBySid,
      ).toHaveBeenCalledWith('sid-banned');

      mockJwtService.verifyAsync.mockResolvedValueOnce({
        sub: 'user-1',
        sid: 'sid-stale-ver',
        jti: 'jti-2',
        authVersion: 1,
      });
      mockUsersRepository.findById.mockResolvedValueOnce({
        ...activeUser,
        authVersion: 2,
      });

      await expect(authService.refreshTokens('token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(
        mockTokenBlacklistService.revokeRefreshSessionBySid,
      ).toHaveBeenCalledWith('sid-stale-ver');
    });

    it('logout thu hồi cả accessToken và refreshSession', async () => {
      await authService.logout({
        accessToken: 'acc-token',
        refreshToken: 'ref-token',
      });

      expect(mockTokenBlacklistService.revokeAccessToken).toHaveBeenCalledWith(
        'acc-token',
      );
      expect(
        mockTokenBlacklistService.revokeRefreshSession,
      ).toHaveBeenCalledWith('ref-token');
    });

    it('createOAuthExchangeCode & consumeOAuthExchangeCode lưu HMAC hash + userId 60s và tiêu thụ đúng 1 lần', async () => {
      const code = await authService.createOAuthExchangeCode(activeUser.id);

      expect(code).toMatch(
        new RegExp(
          `^[a-f0-9]{${AUTH_CONSTANTS.OAUTH_EXCHANGE_CODE_BYTES * 2}}$`,
        ),
      );
      const [storedKey, storedVal, exFlag, ttl] =
        mockRedisClient.set.mock.calls.at(-1);
      expect(storedKey).toMatch(
        new RegExp(`^${AUTH_CONSTANTS.OAUTH_EXCHANGE_PREFIX}[a-f0-9]{64}$`),
      );
      expect(storedKey).not.toContain(code); // Stored under HMAC hash, never raw code
      expect(storedVal).toBe(activeUser.id); // Only userId stored, never plaintext JWTs
      expect(exFlag).toBe('EX');
      expect(ttl).toBe(AUTH_CONSTANTS.OAUTH_EXCHANGE_TTL_SECONDS);

      const first = await authService.consumeOAuthExchangeCode(code);
      expect(first).toEqual({
        accessToken: 'mock_token',
        refreshToken: 'mock_token',
      });
      expect(
        mockTokenBlacklistService.registerRefreshSession,
      ).toHaveBeenCalledTimes(1);

      // Second use fails (atomic one-time consumption)
      await expect(authService.consumeOAuthExchangeCode(code)).rejects.toThrow(
        UnauthorizedException,
      );

      // Inactive user is rejected even with valid fresh code
      const codeForBanned = await authService.createOAuthExchangeCode(
        activeUser.id,
      );
      mockUsersRepository.findById.mockResolvedValueOnce({
        ...activeUser,
        isActive: false,
      });
      await expect(
        authService.consumeOAuthExchangeCode(codeForBanned),
      ).rejects.toThrow(UnauthorizedException);

      // Malformed code fails before touching Redis
      await expect(
        authService.consumeOAuthExchangeCode('not-a-valid-hex-code'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });
});

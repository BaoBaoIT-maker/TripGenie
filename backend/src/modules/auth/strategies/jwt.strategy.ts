import { Injectable, UnauthorizedException, Inject } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { JwtPayload } from '@/common/types';
import { AUTH_CONSTANTS } from '@/common/constants/auth.constants';
import { ERROR_CODES } from '@/common/constants/error-codes';
import { INJECT_TOKENS } from '@/common/constants/inject-tokens';
import { IUsersRepository } from '@/modules/users/interfaces/users-repository.interface';
import { TokenBlacklistService } from '../services/token-blacklist.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    @Inject(INJECT_TOKENS.USER_REPOSITORY)
    private readonly usersRepository: IUsersRepository,
    private readonly tokenBlacklistService: TokenBlacklistService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) => {
          const cookies = req?.cookies as
            Record<string, string | undefined> | undefined;
          const cookieToken =
            cookies?.[AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME];
          if (cookieToken) {
            return cookieToken;
          }
          const fromHeader = ExtractJwt.fromAuthHeaderAsBearerToken()(req);
          if (fromHeader) return fromHeader;
          if (req?.query?.token && typeof req.query.token === 'string') {
            return req.query.token;
          }
          return null;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
      passReqToCallback: false,
    });
  }

  /**
   * Called by Passport after the JWT signature is verified and not expired.
   * We additionally check the Redis blacklist to handle logged-out tokens.
   */
  async validate(payload: JwtPayload) {
    // 1. Check blacklist (revoked on logout)
    if (payload.jti) {
      const revoked = await this.tokenBlacklistService.isBlacklisted(
        payload.jti,
      );
      if (revoked) {
        throw new UnauthorizedException({
          code: ERROR_CODES.TOKEN_REVOKED,
          message: 'Token đã bị thu hồi, vui lòng đăng nhập lại',
        });
      }
    }

    // 2. Verify user still exists and is active
    const user = await this.usersRepository.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedException(
        'Tài khoản không tồn tại hoặc đã bị khóa',
      );
    }

    // 3. Verify token authVersion matches current user authVersion
    const currentAuthVersion = user.authVersion ?? 0;
    const tokenAuthVersion = payload.authVersion ?? 0;
    if (tokenAuthVersion !== currentAuthVersion) {
      throw new UnauthorizedException(
        'Phiên đăng nhập đã hết hạn hoặc mật khẩu đã thay đổi, vui lòng đăng nhập lại',
      );
    }

    // Return full profile + jti/exp so logout can revoke without re-decoding the token
    return {
      id: user.id,
      username: user.username || null,
      email: user.email || null,
      role: user.role,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      isVerified: user.isVerified,
      authVersion: currentAuthVersion,
      jti: payload.jti ?? '',
      exp: payload.exp ?? 0,
    };
  }
}

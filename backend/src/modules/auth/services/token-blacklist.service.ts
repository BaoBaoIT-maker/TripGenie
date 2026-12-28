import {
  Injectable,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import {
  AUTH_CONSTANTS,
  RefreshSessionRotateStatus,
} from '@/common/constants/auth.constants';
import { JwtPayload } from '@/common/types';

/**
 * TokenBlacklistService — SRP: manages access-token blacklist and stateful refresh sessions in Redis.
 *
 * Strategy:
 * - Access tokens (short-lived, default 15m): stateless until logout, then verified & blacklisted by `jti`
 *   until their remaining `exp` TTL.
 * - Refresh tokens (long-lived, default 7d): stateful allowlist keyed by `sid` (`auth:refresh:<sid>` -> `jti`),
 *   rotated atomically via Lua with reuse detection and fail-closed Redis checks.
 */
@Injectable()
export class TokenBlacklistService {
  private readonly logger = new Logger(TokenBlacklistService.name);
  private readonly ROTATE_REFRESH_SESSION_LUA = `
    local current = redis.call("GET", KEYS[1])
    if not current then
      return "${AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.MISSING}"
    end
    if current ~= ARGV[1] then
      redis.call("DEL", KEYS[1])
      return "${AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED}"
    end
    redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
    return "${AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK}"
  `;

  constructor(
    @Inject('REDIS_CLIENT')
    private readonly redisClient: Redis,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  private refreshSessionKey(sid: string): string {
    return `${AUTH_CONSTANTS.REFRESH_SESSION_PREFIX}${sid}`;
  }

  /**
   * Verifies and revokes an access token by adding its jti to Redis with remaining TTL.
   * Forged, malformed, or already expired tokens are ignored to prevent Redis key pollution.
   */
  async revokeAccessToken(token: string): Promise<void> {
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      });

      if (!payload?.jti || !payload?.exp) {
        this.logger.warn('Access token missing jti or exp — cannot blacklist');
        return;
      }

      await this.revokeByJti(payload.jti, payload.exp, payload.sub);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.debug(`Skipped access token revocation: ${message}`);
    }
  }

  /**
   * Revokes a token by its jti + exp directly — preferred when jti is already available
   * in req.user (e.g. from JwtStrategy.validate), avoiding a second token verification.
   *
   * @param jti  — JWT ID claim
   * @param exp  — Token expiry as unix timestamp
   * @param sub  — Optional subject (userId) stored as Redis value for traceability
   */
  async revokeByJti(jti: string, exp: number, sub?: string): Promise<void> {
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const remainingTtl = exp - nowSec;

      if (remainingTtl <= 0) {
        return; // Already expired — nothing to revoke
      }

      const key = `${AUTH_CONSTANTS.TOKEN_BLACKLIST_PREFIX}${jti}`;
      await this.redisClient.set(key, sub ?? '1', 'EX', remainingTtl);
      this.logger.debug(`Token jti=${jti} blacklisted for ${remainingTtl}s`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to blacklist jti ${jti}: ${message}`);
      // Non-fatal: logout should succeed even if Redis is temporarily unavailable
    }
  }

  /**
   * Returns true if the given jti has been revoked.
   * Called by JwtStrategy.validate() on every authenticated request.
   */
  async isBlacklisted(jti: string): Promise<boolean> {
    try {
      const result = await this.redisClient.exists(
        `${AUTH_CONSTANTS.TOKEN_BLACKLIST_PREFIX}${jti}`,
      );
      return result === 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Redis blacklist check failed: ${message}`);
      // Fail-open only for short-lived access tokens (15m window); refresh sessions fail closed.
      return false;
    }
  }

  // ponytail: refresh sessions live only in Redis (no Postgres user_sessions table); a Redis flush forces active users to re-login (fail-closed) and per-device listing is unavailable. Upgrade to a Postgres user_sessions table only when device-management UI is required.

  /**
   * Stores the active refresh token `jti` for a session `sid` in Redis.
   */
  async registerRefreshSession(
    sid: string,
    jti: string,
    ttlSeconds: number,
  ): Promise<void> {
    if (!sid || !jti || ttlSeconds <= 0) return;

    try {
      await this.redisClient.set(
        this.refreshSessionKey(sid),
        jti,
        'EX',
        Math.ceil(ttlSeconds),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to register refresh session ${sid}: ${message}`,
      );
      throw new ServiceUnavailableException(
        'Dịch vụ xác thực tạm thời không khả dụng, vui lòng thử lại sau',
      );
    }
  }

  // ponytail: strict one-time rotation without a prevJti grace window; cross-tab races are serialized on the client via Web Locks, while a dropped TCP response mid-rotation requires re-login. Upgrade to store {jti, prevJti, rotatedAt} with a 10s grace window if mobile telemetry shows false-positive revocations.
  /**
   * Atomically validates `expectedJti` for `sid` and rotates it to `nextJti`.
   * Deletes the session immediately on mismatch (reuse detection) and fails closed on Redis outage.
   */
  async rotateRefreshSession(
    sid: string,
    expectedJti: string,
    nextJti: string,
    ttlSeconds: number,
  ): Promise<RefreshSessionRotateStatus> {
    if (!sid || !expectedJti || !nextJti || ttlSeconds <= 0) {
      return AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.MISSING;
    }

    try {
      const result = await this.redisClient.eval(
        this.ROTATE_REFRESH_SESSION_LUA,
        1,
        this.refreshSessionKey(sid),
        expectedJti,
        nextJti,
        String(Math.ceil(ttlSeconds)),
      );

      if (result === AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK) {
        return AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK;
      }
      if (result === AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED) {
        return AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED;
      }
      return AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.MISSING;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Redis refresh rotation failed for sid=${sid}: ${message}`,
      );
      throw new ServiceUnavailableException(
        'Dịch vụ xác thực tạm thời không khả dụng, vui lòng thử lại sau',
      );
    }
  }

  /**
   * Verifies a refresh token signature & expiry and revokes its session (`sid`) from Redis.
   * Forged or already expired tokens are ignored cleanly.
   */
  async revokeRefreshSession(refreshToken: string): Promise<void> {
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(
        refreshToken,
        {
          secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
        },
      );

      if (payload?.sid) {
        await this.revokeRefreshSessionBySid(payload.sid);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.debug(`Skipped refresh session revocation: ${message}`);
    }
  }

  /**
   * Deletes a refresh session allowlist entry by `sid`.
   */
  async revokeRefreshSessionBySid(sid: string): Promise<void> {
    if (!sid) return;

    try {
      await this.redisClient.del(this.refreshSessionKey(sid));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to revoke refresh session sid=${sid}: ${message}`,
      );
    }
  }
}

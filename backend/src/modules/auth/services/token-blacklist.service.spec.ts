import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  AUTH_CONSTANTS,
  parseDurationToMs,
} from '@/common/constants/auth.constants';
import { TokenBlacklistService } from './token-blacklist.service';

describe('TokenBlacklistService', () => {
  let service: TokenBlacklistService;
  let redisClient: any;
  let jwtService: any;

  const mockToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mock';

  const futureExp = Math.floor(Date.now() / 1000) + 3600; // 1 hour from now
  const mockPayload = {
    sub: 'user-1',
    jti: 'jti-uuid-1',
    sid: 'sid-uuid-1',
    exp: futureExp,
  };

  beforeEach(async () => {
    redisClient = {
      set: jest.fn().mockResolvedValue('OK'),
      get: jest.fn().mockResolvedValue(null),
      del: jest.fn().mockResolvedValue(1),
      exists: jest.fn().mockResolvedValue(0),
      eval: jest.fn().mockResolvedValue('OK'),
    };

    jwtService = {
      verifyAsync: jest.fn().mockResolvedValue(mockPayload),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TokenBlacklistService,
        { provide: 'REDIS_CLIENT', useValue: redisClient },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('test-secret'),
            getOrThrow: jest.fn().mockImplementation((key: string) => {
              if (key === 'JWT_SECRET') return 'access-secret';
              if (key === 'JWT_REFRESH_SECRET') return 'refresh-secret';
              return 'test-secret';
            }),
          },
        },
      ],
    }).compile();

    service = module.get<TokenBlacklistService>(TokenBlacklistService);
  });

  it('should be defined', () => expect(service).toBeDefined());

  describe('parseDurationToMs()', () => {
    it('parses duration strings and numeric seconds accurately', () => {
      expect(parseDurationToMs('15m')).toBe(900_000);
      expect(parseDurationToMs('7d')).toBe(604_800_000);
      expect(parseDurationToMs(60)).toBe(60_000);
    });

    it('throws on invalid duration strings or non-positive values', () => {
      expect(() => parseDurationToMs('invalid')).toThrow();
      expect(() => parseDurationToMs('0m')).toThrow();
      expect(() => parseDurationToMs(-5)).toThrow();
    });
  });

  describe('revokeAccessToken()', () => {
    it('should verify signature and add jti to Redis with remaining TTL', async () => {
      await service.revokeAccessToken(mockToken);

      expect(jwtService.verifyAsync).toHaveBeenCalledWith(mockToken, {
        secret: 'access-secret',
      });
      expect(redisClient.set).toHaveBeenCalledWith(
        `${AUTH_CONSTANTS.TOKEN_BLACKLIST_PREFIX}${mockPayload.jti}`,
        mockPayload.sub,
        'EX',
        expect.any(Number),
      );

      const ttlArg = redisClient.set.mock.calls[0][3];
      expect(ttlArg).toBeGreaterThanOrEqual(3590);
      expect(ttlArg).toBeLessThanOrEqual(3600);
    });

    it('should ignore forged or expired tokens rejected by verifyAsync', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('invalid signature'));

      await expect(
        service.revokeAccessToken('forged.jwt.token'),
      ).resolves.not.toThrow();
      expect(redisClient.set).not.toHaveBeenCalled();
    });

    it('should not call Redis.set if token is already expired', async () => {
      jwtService.verifyAsync.mockResolvedValue({
        ...mockPayload,
        exp: Math.floor(Date.now() / 1000) - 10,
      });

      await service.revokeAccessToken(mockToken);
      expect(redisClient.set).not.toHaveBeenCalled();
    });

    it('should not throw if token has no jti', async () => {
      jwtService.verifyAsync.mockResolvedValue({
        sub: 'user-1',
        exp: futureExp,
      });
      await expect(service.revokeAccessToken(mockToken)).resolves.not.toThrow();
      expect(redisClient.set).not.toHaveBeenCalled();
    });

    it('should not throw if Redis fails', async () => {
      redisClient.set.mockRejectedValue(new Error('Redis connection refused'));
      await expect(service.revokeAccessToken(mockToken)).resolves.not.toThrow();
    });
  });

  describe('isBlacklisted()', () => {
    it('should return false when jti is NOT in blacklist', async () => {
      redisClient.exists.mockResolvedValue(0);
      const result = await service.isBlacklisted('jti-uuid-1');
      expect(result).toBe(false);
      expect(redisClient.exists).toHaveBeenCalledWith(
        'blacklist:token:jti-uuid-1',
      );
    });

    it('should return true when jti IS in blacklist', async () => {
      redisClient.exists.mockResolvedValue(1);
      const result = await service.isBlacklisted('jti-uuid-1');
      expect(result).toBe(true);
    });

    it('should return false (fail-open) when Redis is unavailable', async () => {
      redisClient.exists.mockRejectedValue(new Error('Redis down'));
      const result = await service.isBlacklisted('jti-uuid-1');
      expect(result).toBe(false);
    });
  });

  describe('refresh session allowlist & rotation', () => {
    it('registerRefreshSession stores sid -> jti with EX ttlSeconds', async () => {
      await service.registerRefreshSession('sid-1', 'jti-1', 604800);

      expect(redisClient.set).toHaveBeenCalledWith(
        `${AUTH_CONSTANTS.REFRESH_SESSION_PREFIX}sid-1`,
        'jti-1',
        'EX',
        604800,
      );
    });

    it('rotateRefreshSession returns OK, MISSING, or REUSED according to Lua result', async () => {
      redisClient.eval.mockResolvedValueOnce('OK');
      await expect(
        service.rotateRefreshSession('sid-1', 'jti-1', 'jti-2', 604800),
      ).resolves.toBe(AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.OK);

      redisClient.eval.mockResolvedValueOnce('MISSING');
      await expect(
        service.rotateRefreshSession('sid-1', 'jti-1', 'jti-2', 604800),
      ).resolves.toBe(AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.MISSING);

      redisClient.eval.mockResolvedValueOnce('REUSED');
      await expect(
        service.rotateRefreshSession('sid-1', 'jti-1', 'jti-2', 604800),
      ).resolves.toBe(AUTH_CONSTANTS.REFRESH_SESSION_ROTATE_STATUS.REUSED);
    });

    it('rotateRefreshSession fails closed with ServiceUnavailableException when Redis throws', async () => {
      redisClient.eval.mockRejectedValue(new Error('Redis down'));

      await expect(
        service.rotateRefreshSession('sid-1', 'jti-1', 'jti-2', 604800),
      ).rejects.toThrow(ServiceUnavailableException);
    });


    it('revokeRefreshSession deletes session sid only after verifying refresh token signature', async () => {
      await service.revokeRefreshSession('valid.refresh.token');

      expect(jwtService.verifyAsync).toHaveBeenCalledWith(
        'valid.refresh.token',
        { secret: 'refresh-secret' },
      );
      expect(redisClient.del).toHaveBeenCalledWith(
        `${AUTH_CONSTANTS.REFRESH_SESSION_PREFIX}${mockPayload.sid}`,
      );

      redisClient.del.mockClear();
      jwtService.verifyAsync.mockRejectedValueOnce(new Error('forged'));
      await expect(
        service.revokeRefreshSession('forged.refresh.token'),
      ).resolves.not.toThrow();
      expect(redisClient.del).not.toHaveBeenCalled();
    });
  });
});

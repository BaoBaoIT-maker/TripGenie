import { UnauthorizedException } from '@nestjs/common';
import { AUTH_CONSTANTS } from '../../../common/constants/auth.constants';
import { ERROR_CODES } from '../../../common/constants/error-codes';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  const baseUser = {
    id: 'user-1',
    username: 'traveler',
    email: 'traveler@example.com',
    role: 'USER',
    fullName: 'Traveler',
    avatarUrl: null,
    isVerified: true,
    isActive: true,
    authVersion: 2,
  };

  let usersRepo: { findById: jest.Mock };
  let blacklist: { isBlacklisted: jest.Mock };
  let strategy: JwtStrategy;

  beforeEach(() => {
    usersRepo = { findById: jest.fn().mockResolvedValue(baseUser) };
    blacklist = { isBlacklisted: jest.fn().mockResolvedValue(false) };
    strategy = new JwtStrategy(
      { getOrThrow: jest.fn().mockReturnValue('unit-test-secret') } as never,
      usersRepo as never,
      blacklist as never,
    );
  });

  describe('token extraction', () => {
    // passport-jwt keeps the composed extractor on a private field; reading it verifies the
    // cookie > bearer header > ?token= (SSE/EventSource) precedence without mounting Passport.
    const extract = (req: Record<string, unknown>): string | null =>
      (
        strategy as unknown as {
          _jwtFromRequest: (r: unknown) => string | null;
        }
      )._jwtFromRequest(req);

    it('prefers the HttpOnly access-token cookie over every other source', () => {
      const token = extract({
        cookies: { [AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME]: 'cookie-token' },
        headers: { authorization: 'Bearer header-token' },
        query: { token: 'query-token' },
      });
      expect(token).toBe('cookie-token');
    });

    it('falls back to the Authorization Bearer header', () => {
      expect(
        extract({
          cookies: {},
          headers: { authorization: 'Bearer header-token' },
          query: {},
        }),
      ).toBe('header-token');
    });

    it('falls back to the ?token= query string for EventSource streams', () => {
      expect(
        extract({ cookies: {}, headers: {}, query: { token: 'query-token' } }),
      ).toBe('query-token');
    });

    it('ignores non-string ?token= values (array injection) and returns null when nothing is sent', () => {
      expect(
        extract({ cookies: {}, headers: {}, query: { token: ['a', 'b'] } }),
      ).toBeNull();
      expect(extract({ headers: {}, query: {} })).toBeNull();
    });
  });

  describe('validate', () => {
    it('returns the full profile plus jti/exp so logout can revoke without re-decoding', async () => {
      const res = await strategy.validate({
        sub: 'user-1',
        jti: 'jti-1',
        exp: 1_900_000_000,
        authVersion: 2,
      } as never);

      expect(blacklist.isBlacklisted).toHaveBeenCalledWith('jti-1');
      expect(res).toEqual({
        id: 'user-1',
        username: 'traveler',
        email: 'traveler@example.com',
        role: 'USER',
        fullName: 'Traveler',
        avatarUrl: null,
        isVerified: true,
        authVersion: 2,
        jti: 'jti-1',
        exp: 1_900_000_000,
      });
    });

    it('rejects a revoked token with the TOKEN_REVOKED error code before touching the DB', async () => {
      blacklist.isBlacklisted.mockResolvedValue(true);

      await expect(
        strategy.validate({
          sub: 'user-1',
          jti: 'jti-1',
          authVersion: 2,
        } as never),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: ERROR_CODES.TOKEN_REVOKED }),
      });
      expect(usersRepo.findById).not.toHaveBeenCalled();
    });

    it('skips the blacklist lookup for legacy tokens without jti', async () => {
      await strategy.validate({ sub: 'user-1', authVersion: 2 } as never);
      expect(blacklist.isBlacklisted).not.toHaveBeenCalled();
    });

    it.each([
      ['deleted user', null],
      ['deactivated user', { ...baseUser, isActive: false }],
    ])('rejects tokens of a %s', async (_label, user) => {
      usersRepo.findById.mockResolvedValue(user);

      await expect(
        strategy.validate({ sub: 'user-1', authVersion: 2 } as never),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects tokens issued before a password change (authVersion mismatch)', async () => {
      await expect(
        strategy.validate({ sub: 'user-1', authVersion: 1 } as never),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('treats missing authVersion on both sides as version 0', async () => {
      usersRepo.findById.mockResolvedValue({
        ...baseUser,
        authVersion: undefined,
      });

      const res = await strategy.validate({ sub: 'user-1' } as never);

      expect(res.authVersion).toBe(0);
      expect(res.jti).toBe('');
      expect(res.exp).toBe(0);
    });

    it('normalizes missing username/email to null', async () => {
      usersRepo.findById.mockResolvedValue({
        ...baseUser,
        username: undefined,
        email: undefined,
      });

      const res = await strategy.validate({
        sub: 'user-1',
        authVersion: 2,
      } as never);

      expect(res.username).toBeNull();
      expect(res.email).toBeNull();
    });
  });
});

import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AUTH_CONSTANTS } from '../../../common/constants/auth.constants';
import { OtpService } from './otp.service';
import { PasswordResetService } from './password-reset.service';

describe('PasswordResetService', () => {
  const JWT_SECRET = 'unit-test-secret';
  const EMAIL = 'traveler@example.com';
  const VALID_PASSWORD = 'x'.repeat(AUTH_CONSTANTS.PASSWORD_MIN_LENGTH + 4);
  const VALID_TICKET = 'a'.repeat(64);

  const makeUser = (overrides: Record<string, unknown> = {}) => ({
    id: 'user-1',
    email: EMAIL,
    isActive: true,
    isVerified: true,
    passwordHash: 'stored-hash',
    authVersion: 3,
    verifiedAt: null,
    ...overrides,
  });

  let usersRepo: { findByEmail: jest.Mock; findById: jest.Mock };
  let redis: { set: jest.Mock; get: jest.Mock; del: jest.Mock };
  let otp: { generateAndSendOtp: jest.Mock; verifyOtp: jest.Mock };
  let prisma: { user: { updateMany: jest.Mock } };
  let service: PasswordResetService;

  beforeEach(() => {
    usersRepo = { findByEmail: jest.fn(), findById: jest.fn() };
    redis = {
      set: jest.fn().mockResolvedValue('OK'),
      get: jest.fn(),
      del: jest.fn().mockResolvedValue(1),
    };
    otp = {
      generateAndSendOtp: jest.fn().mockResolvedValue(undefined),
      verifyOtp: jest.fn().mockResolvedValue(undefined),
    };
    prisma = {
      user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };

    service = new PasswordResetService(
      usersRepo as never,
      redis as never,
      { getOrThrow: jest.fn().mockReturnValue(JWT_SECRET) } as never,
      otp as unknown as OtpService,
      prisma as never,
    );
  });

  describe('forgotPassword', () => {
    it('sends a password-reset OTP for an active, verified, local-password user and normalizes the email', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());

      const res = await service.forgotPassword('  Traveler@Example.COM ', 'vi');

      expect(usersRepo.findByEmail).toHaveBeenCalledWith(EMAIL);
      expect(otp.generateAndSendOtp).toHaveBeenCalledWith(
        EMAIL,
        'password-reset',
        'vi',
      );
      expect(res.expiresIn).toBe(OtpService.OTP_TTL_SECONDS);
      expect(res.retryAfter).toBe(OtpService.RESEND_COOLDOWN_SECONDS);
    });

    it.each([
      ['unknown email', null],
      ['inactive user', makeUser({ isActive: false })],
      ['unverified user', makeUser({ isVerified: false })],
      ['OAuth-only user without password', makeUser({ passwordHash: null })],
    ])(
      'returns the same generic response without sending OTP for %s (anti user-enumeration)',
      async (_label, user) => {
        usersRepo.findByEmail.mockResolvedValue(user);

        const res = await service.forgotPassword(EMAIL);

        expect(otp.generateAndSendOtp).not.toHaveBeenCalled();
        expect(res.message).toContain('Nếu email tồn tại');
      },
    );

    it('propagates BadRequestException (e.g. resend cooldown) so the client can show the wait time', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());
      otp.generateAndSendOtp.mockRejectedValue(
        new BadRequestException('cooldown'),
      );

      await expect(service.forgotPassword(EMAIL)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('propagates 503 mail-provider outages instead of pretending the mail was sent', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());
      otp.generateAndSendOtp.mockRejectedValue(
        new ServiceUnavailableException('mail down'),
      );

      await expect(service.forgotPassword(EMAIL)).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('swallows unexpected errors and still returns the generic response', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());
      otp.generateAndSendOtp.mockRejectedValue(new Error('boom'));

      await expect(service.forgotPassword(EMAIL)).resolves.toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
    });
  });

  describe('verifyResetOtp', () => {
    it('verifies the OTP and stores only an HMAC-hashed ticket key in Redis with a 5 minute TTL', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());

      const res = await service.verifyResetOtp(
        ' Traveler@Example.com',
        '123456',
      );

      expect(otp.verifyOtp).toHaveBeenCalledWith(
        EMAIL,
        '123456',
        'password-reset',
      );
      expect(res.resetTicket).toMatch(/^[0-9a-f]{64}$/);
      expect(res.expiresIn).toBe(PasswordResetService.TICKET_TTL_SECONDS);

      const [key, payload, mode, ttl] = redis.set.mock.calls[0] as [
        string,
        string,
        string,
        number,
      ];
      expect(key).toMatch(/^reset:ticket:[0-9a-f]{64}$/);
      expect(key).not.toContain(res.resetTicket); // raw ticket is never persisted
      expect(mode).toBe('EX');
      expect(ttl).toBe(PasswordResetService.TICKET_TTL_SECONDS);
      expect(JSON.parse(payload)).toEqual(
        expect.objectContaining({ userId: 'user-1', authVersion: 3 }),
      );
    });

    it('issues unique tickets per verification', async () => {
      usersRepo.findByEmail.mockResolvedValue(makeUser());
      const a = await service.verifyResetOtp(EMAIL, '111111');
      const b = await service.verifyResetOtp(EMAIL, '111111');
      expect(a.resetTicket).not.toBe(b.resetTicket);
    });

    it.each([
      ['missing user', null],
      ['inactive user', makeUser({ isActive: false })],
      ['user without local password', makeUser({ passwordHash: null })],
    ])(
      'rejects %s after OTP verification and issues no ticket',
      async (_l, user) => {
        usersRepo.findByEmail.mockResolvedValue(user);

        await expect(service.verifyResetOtp(EMAIL, '123456')).rejects.toThrow(
          BadRequestException,
        );
        expect(redis.set).not.toHaveBeenCalled();
      },
    );

    it('does not touch the user store when the OTP itself is invalid', async () => {
      otp.verifyOtp.mockRejectedValue(new BadRequestException('bad otp'));

      await expect(service.verifyResetOtp(EMAIL, '000000')).rejects.toThrow(
        BadRequestException,
      );
      expect(usersRepo.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    const storeTicket = (data: Record<string, unknown> = {}) =>
      redis.get.mockResolvedValue(
        JSON.stringify({
          userId: 'user-1',
          authVersion: 3,
          createdAt: 1,
          ...data,
        }),
      );

    it('rejects malformed tickets before hitting Redis', async () => {
      await expect(
        service.resetPassword('short', VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      await expect(service.resetPassword('', VALID_PASSWORD)).rejects.toThrow(
        BadRequestException,
      );
      expect(redis.get).not.toHaveBeenCalled();
    });

    it('rejects passwords shorter than the minimum length', async () => {
      await expect(
        service.resetPassword(
          VALID_TICKET,
          'x'.repeat(AUTH_CONSTANTS.PASSWORD_MIN_LENGTH - 1),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(redis.get).not.toHaveBeenCalled();
    });

    it('rejects passwords above the bcrypt-safe byte limit (multi-byte aware)', async () => {
      // 4-byte emoji: char count stays small while byte length exceeds the cap
      const tooManyBytes = '😀'.repeat(
        AUTH_CONSTANTS.PASSWORD_MAX_BYTES / 4 + 1,
      );
      await expect(
        service.resetPassword(VALID_TICKET, tooManyBytes),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects unknown or expired tickets', async () => {
      redis.get.mockResolvedValue(null);
      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('deletes a corrupted ticket payload and rejects', async () => {
      redis.get.mockResolvedValue('{not-json');
      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      expect(redis.del).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['missing user', null],
      ['inactive user', makeUser({ isActive: false })],
      ['user without password', makeUser({ passwordHash: null })],
    ])('invalidates the ticket when the account is %s', async (_l, user) => {
      storeTicket();
      usersRepo.findById.mockResolvedValue(user);

      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      expect(redis.del).toHaveBeenCalledTimes(1);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('invalidates the ticket when authVersion changed since issuance (session/password changed meanwhile)', async () => {
      storeTicket({ authVersion: 3 });
      usersRepo.findById.mockResolvedValue(makeUser({ authVersion: 4 }));

      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      expect(redis.del).toHaveBeenCalledTimes(1);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('rejects concurrent reuse when another request already consumed the ticket', async () => {
      storeTicket();
      usersRepo.findById.mockResolvedValue(makeUser());
      redis.del.mockResolvedValue(0);

      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('rejects when the conditional authVersion update matches no row (lost race)', async () => {
      storeTicket();
      usersRepo.findById.mockResolvedValue(makeUser());
      prisma.user.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.resetPassword(VALID_TICKET, VALID_PASSWORD),
      ).rejects.toThrow(BadRequestException);
    });

    it('consumes the ticket once, stores a bcrypt hash and bumps authVersion to revoke old sessions', async () => {
      storeTicket({ authVersion: 3 });
      usersRepo.findById.mockResolvedValue(makeUser({ authVersion: 3 }));

      const res = await service.resetPassword(VALID_TICKET, VALID_PASSWORD);

      expect(res.message).toContain('thành công');
      expect(redis.del).toHaveBeenCalledTimes(1);

      const args = prisma.user.updateMany.mock.calls[0][0] as {
        where: { id: string; authVersion: number };
        data: {
          passwordHash: string;
          authVersion: number;
          isVerified: boolean;
          verifiedAt: Date;
        };
      };
      expect(args.where).toEqual({ id: 'user-1', authVersion: 3 });
      expect(args.data.authVersion).toBe(4);
      expect(args.data.isVerified).toBe(true);
      expect(args.data.verifiedAt).toBeInstanceOf(Date);
      expect(args.data.passwordHash).not.toBe(VALID_PASSWORD);
      await expect(
        bcrypt.compare(VALID_PASSWORD, args.data.passwordHash),
      ).resolves.toBe(true);
    });

    it('keeps an existing verifiedAt timestamp', async () => {
      const verifiedAt = new Date('2026-01-01T00:00:00Z');
      storeTicket({ authVersion: 3 });
      usersRepo.findById.mockResolvedValue(makeUser({ verifiedAt }));

      await service.resetPassword(VALID_TICKET, VALID_PASSWORD);

      const args = prisma.user.updateMany.mock.calls[0][0] as {
        data: { verifiedAt: Date };
      };
      expect(args.data.verifiedAt).toBe(verifiedAt);
    });
  });
});

import { Test, TestingModule } from '@nestjs/testing';
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('AuthController', () => {
  let controller: AuthController;
  let mockAuthService: any;
  let mockConfigService: any;

  beforeEach(async () => {
    mockAuthService = {
      register: jest.fn().mockResolvedValue({
        message:
          'Đăng ký thành công. Vui lòng kiểm tra email để kích hoạt tài khoản.',
        expiresIn: 1800,
        retryAfter: 60,
        registrationId: 'reg-uuid-1',
      }),
      verifyEmail: jest.fn().mockResolvedValue({
        user: { id: '1', email: 'traveler1@example.com', fullName: 'Test' },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      }),
      resendVerificationEmail: jest.fn().mockResolvedValue({
        message: 'Email xác thực mới đã được gửi.',
        expiresIn: 1800,
        retryAfter: 60,
      }),
      login: jest.fn().mockResolvedValue({
        user: { id: '1', email: 'traveler1@example.com' },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      }),
      handleOAuthCallback: jest.fn(),
      getPrimaryFrontendUrl: jest.fn().mockReturnValue('http://localhost:3000'),
      consumeOAuthExchangeCode: jest
        .fn()
        .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
      refreshTokens: jest
        .fn()
        .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
      forgotPassword: jest
        .fn()
        .mockResolvedValue({ message: 'OTP sent if exists' }),
      verifyResetOtp: jest
        .fn()
        .mockResolvedValue({ resetTicket: 'ticket', expiresIn: 300 }),
      resetPassword: jest
        .fn()
        .mockResolvedValue({ message: 'Password reset successful' }),
      logout: jest.fn().mockResolvedValue(undefined),
      getProfile: jest
        .fn()
        .mockResolvedValue({ id: '1', email: 'traveler1@example.com' }),
      checkRegistrationStatus: jest.fn().mockResolvedValue({ verified: false }),
    };

    mockConfigService = {
      get: jest.fn().mockImplementation((key: string, defaultValue?: any) => {
        if (key === 'FRONTEND_BASE_URL') return 'http://localhost:3000';
        return defaultValue;
      }),
      getOrThrow: jest.fn().mockReturnValue('http://localhost:3000'),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: mockAuthService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('nên được khởi tạo thành công', () => {
    expect(controller).toBeDefined();
  });

  describe('register', () => {
    it('nên gọi AuthService.register và không setAuthCookies', async () => {
      const dto = {
        email: 'traveler1@example.com',
        password: 'Password123!',
        fullName: 'Test',
      };
      const res = await controller.register(dto);
      expect(mockAuthService.register).toHaveBeenCalledWith(dto, 'vi');
      expect(res.registrationId).toBe('reg-uuid-1');
    });
  });

  describe('verifyEmail', () => {
    it('nên gọi AuthService.verifyEmail, setAuthCookies và không trả tokens trong JSON', async () => {
      const dto = { token: 'valid-32-byte-hex-token' };
      const mockRes: any = { cookie: jest.fn() };
      const res = await controller.verifyEmail(dto, mockRes);
      expect(mockAuthService.verifyEmail).toHaveBeenCalledWith(dto.token);
      expect(mockRes.cookie).toHaveBeenCalledTimes(2);
      expect(res.user.email).toBe('traveler1@example.com');
      expect(res).not.toHaveProperty('tokens');
    });
  });

  describe('checkRegistrationStatus', () => {
    it('setAuthCookies khi đã xác thực và không trả tokens trong JSON', async () => {
      mockAuthService.checkRegistrationStatus.mockResolvedValueOnce({
        verified: true,
        user: { id: '1', email: 'traveler1@example.com' },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      });
      const mockRes: any = { cookie: jest.fn() };

      const res = await controller.checkRegistrationStatus('reg-1', mockRes);

      expect(mockRes.cookie).toHaveBeenCalledTimes(2);
      expect(res).toEqual({
        verified: true,
        user: { id: '1', email: 'traveler1@example.com' },
      });
      expect(res).not.toHaveProperty('tokens');
    });
  });

  describe('resendVerificationEmail', () => {
    it('nên gọi AuthService.resendVerificationEmail', async () => {
      const dto = { registrationId: 'reg-uuid-1' };
      const res = await controller.resendVerificationEmail(dto);
      expect(mockAuthService.resendVerificationEmail).toHaveBeenCalledWith(
        'reg-uuid-1',
        'vi',
      );
      expect(res.expiresIn).toBe(1800);
    });
  });

  describe('login', () => {
    it('nên gọi AuthService.login, setAuthCookies đúng path và không trả tokens trong JSON', async () => {
      const dto = {
        identifier: 'traveler1@example.com',
        password: 'Password123!',
      };
      const mockRes: any = { cookie: jest.fn() };
      const res = await controller.login(dto, mockRes);
      expect(mockAuthService.login).toHaveBeenCalledWith(dto);
      expect(mockRes.cookie).toHaveBeenCalledWith('accessToken', 'a', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
        maxAge: 900_000,
      });
      expect(mockRes.cookie).toHaveBeenCalledWith('refreshToken', 'r', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: 604_800_000,
      });
      expect(res.user.email).toBe('traveler1@example.com');
      expect(res).not.toHaveProperty('tokens');
    });
  });

  describe('refresh', () => {
    it('cấp cookie mới khi thành công và không trả tokens trong JSON', async () => {
      const mockReq: any = { cookies: { refreshToken: 'ref-token' } };
      const mockRes: any = { clearCookie: jest.fn(), cookie: jest.fn() };

      const res = await controller.refresh(mockReq, mockRes);

      expect(mockAuthService.refreshTokens).toHaveBeenCalledWith('ref-token');
      expect(mockRes.cookie).toHaveBeenCalledWith('refreshToken', 'r', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: 604_800_000,
      });
      expect(res).not.toHaveProperty('tokens');
      expect(res.message).toBeDefined();
    });

    it('xóa cookies đúng path khi refreshTokens ném UnauthorizedException', async () => {
      mockAuthService.refreshTokens.mockRejectedValueOnce(
        new UnauthorizedException('Token revoked'),
      );
      const mockReq: any = { cookies: { refreshToken: 'ref-token' } };
      const mockRes: any = { clearCookie: jest.fn(), cookie: jest.fn() };

      await expect(controller.refresh(mockReq, mockRes)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockRes.clearCookie).toHaveBeenCalledWith('accessToken', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
      });
      expect(mockRes.clearCookie).toHaveBeenCalledWith('refreshToken', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/api/v1/auth',
      });
    });

    it('KHÔNG xóa cookies khi refreshTokens ném ServiceUnavailableException (503)', async () => {
      mockAuthService.refreshTokens.mockRejectedValueOnce(
        new ServiceUnavailableException('Redis down'),
      );
      const mockReq: any = { cookies: { refreshToken: 'ref-token' } };
      const mockRes: any = { clearCookie: jest.fn(), cookie: jest.fn() };

      await expect(controller.refresh(mockReq, mockRes)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(mockRes.clearCookie).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('logout an toàn gọi authService.logout và luôn luôn xóa cookies đúng path', async () => {
      const mockReq: any = {
        cookies: { accessToken: 'acc-token', refreshToken: 'ref-token' },
        headers: {},
      };
      const mockRes: any = { clearCookie: jest.fn() };

      const res = await controller.logout(mockReq, mockRes);

      expect(mockAuthService.logout).toHaveBeenCalledWith({
        accessToken: 'acc-token',
        refreshToken: 'ref-token',
      });
      expect(mockRes.clearCookie).toHaveBeenCalledWith('accessToken', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
      });
      expect(mockRes.clearCookie).toHaveBeenCalledWith('refreshToken', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/api/v1/auth',
      });
      expect(res.message).toBe('Đăng xuất thành công');
    });
  });


  describe('forgot-password & reset-password', () => {
    it('nên gọi AuthService.forgotPassword', async () => {
      const dto = { email: 'test@example.com' };
      const res = await controller.forgotPassword(dto);
      expect(mockAuthService.forgotPassword).toHaveBeenCalledWith(dto, 'vi');
      expect(res.message).toBeDefined();
    });

    it('nên gọi AuthService.resetPassword', async () => {
      const dto = { resetTicket: 'ticket', password: 'newPassword123' };
      const mockRes: any = { clearCookie: jest.fn() };
      const res = await controller.resetPassword(dto);
      expect(mockAuthService.resetPassword).toHaveBeenCalledWith(dto);
      expect(res.message).toBe('Password reset successful');
    });
  });

  describe('googleAuthRedirect', () => {
    it('chuyển hướng kèm mã code 1 lần và KHÔNG gắn cookie trên domain backend', async () => {
      const code = 'a'.repeat(64);
      mockAuthService.handleOAuthCallback.mockResolvedValue({ code });

      const mockReq: any = {
        user: { email: 'user@gmail.com' },
        cookies: {},
        query: {},
      };
      const mockRes: any = {
        cookie: jest.fn(),
        redirect: jest.fn(),
      };

      await controller.googleAuthRedirect(mockReq, mockRes);

      expect(mockAuthService.getPrimaryFrontendUrl).toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        `http://localhost:3000/auth/callback?success=true&code=${code}`,
      );
      expect(mockRes.cookie).not.toHaveBeenCalled();
    });

    it('chuyển hướng kèm error code khi login thất bại', async () => {
      mockAuthService.handleOAuthCallback.mockRejectedValue(
        new Error('OAuth error'),
      );

      const mockReq: any = {
        user: { email: 'user@gmail.com' },
        cookies: {},
        query: {},
      };
      const mockRes: any = {
        cookie: jest.fn(),
        redirect: jest.fn(),
      };

      await controller.googleAuthRedirect(mockReq, mockRes);

      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://localhost:3000/login?error=oauth_failed',
      );
    });
  });

  describe('exchangeOAuthCode', () => {
    it('đổi code lấy HttpOnly cookies đúng path và không trả tokens trong JSON', async () => {
      const mockRes: any = { cookie: jest.fn() };
      const code = 'a'.repeat(64);

      const res = await controller.exchangeOAuthCode({ code }, mockRes);

      expect(mockAuthService.consumeOAuthExchangeCode).toHaveBeenCalledWith(
        code,
      );
      expect(mockRes.cookie).toHaveBeenCalledWith('accessToken', 'a', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
        maxAge: 900_000,
      });
      expect(mockRes.cookie).toHaveBeenCalledWith('refreshToken', 'r', {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: 604_800_000,
      });
      expect(res).not.toHaveProperty('tokens');
      expect(res.message).toBeDefined();
    });

    it('ném UnauthorizedException khi thiếu code', async () => {
      const mockRes: any = { cookie: jest.fn() };
      await expect(
        controller.exchangeOAuthCode({}, mockRes),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockRes.cookie).not.toHaveBeenCalled();
    });
  });
});

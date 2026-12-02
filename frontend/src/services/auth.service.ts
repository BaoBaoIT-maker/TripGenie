import { API_BASE_URL, apiClient, ApiClientError } from '@/lib/api-client';
import {
  AuthUser,
  AuthResponse,
  OtpChallengeResponse,
  ResetTicketResponse,
  RegisterDto,
  RegisterResult,
  ResendVerificationEmailResult,
  LoginDto,
} from '@/types/auth';

export const authService = {
  async getMe(): Promise<AuthUser | null> {
    try {
      const user = await apiClient<AuthUser>('/auth/me');
      return user;
    } catch (error) {
      if (error instanceof ApiClientError && error.statusCode === 401) {
        return null;
      }
      throw error;
    }
  },

  async login(credentials: LoginDto): Promise<AuthResponse> {
    return apiClient<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
      skipAuthRefresh: true,
    });
  },

  async register(data: RegisterDto): Promise<RegisterResult> {
    return apiClient<RegisterResult>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuthRefresh: true,
    });
  },

  async verifyEmail(token: string): Promise<AuthResponse> {
    return apiClient<AuthResponse>('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
      skipAuthRefresh: true,
    });
  },

  async resendVerificationEmail(registrationId: string): Promise<ResendVerificationEmailResult> {
    return apiClient<ResendVerificationEmailResult>('/auth/resend-verification-email', {
      method: 'POST',
      body: JSON.stringify({ registrationId }),
      skipAuthRefresh: true,
    });
  },

  async checkRegistrationStatus(
    registrationId: string,
  ): Promise<{ verified: boolean; user?: AuthUser }> {
    return apiClient<{ verified: boolean; user?: AuthUser }>(
      `/auth/registration-status/${encodeURIComponent(registrationId)}`,
      {
        method: 'GET',
        skipAuthRefresh: true,
      },
    );
  },

  async forgotPassword(data: { email: string }): Promise<OtpChallengeResponse> {
    return apiClient<OtpChallengeResponse>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuthRefresh: true,
    });
  },

  async verifyResetOtp(data: {
    email: string;
    otp: string;
  }): Promise<ResetTicketResponse> {
    return apiClient<ResetTicketResponse>('/auth/verify-reset-otp', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuthRefresh: true,
    });
  },

  async resetPassword(data: {
    resetTicket: string;
    password: string;
  }): Promise<{ message: string }> {
    return apiClient<{ message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuthRefresh: true,
    });
  },

  async logout(): Promise<{ message: string }> {
    return apiClient<{ message: string }>('/auth/logout', {
      method: 'POST',
      keepalive: true,
      skipAuthRefresh: true,
    });
  },

  async exchangeOAuthCode(code: string): Promise<{ message: string }> {
    return apiClient<{ message: string }>('/auth/oauth/exchange', {
      method: 'POST',
      body: JSON.stringify({ code }),
      skipAuthRefresh: true,
    });
  },

  getGoogleAuthUrl(): string {
    return `${API_BASE_URL}/auth/google`;
  },
};

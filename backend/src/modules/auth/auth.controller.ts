import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  Res,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { CookieOptions, Response, Request } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import {
  RegisterDto,
  LoginDto,
  ForgotPasswordDto,
  VerifyResetOtpDto,
  ResetPasswordDto,
  VerifyEmailDto,
  ResendVerificationEmailDto,
} from './dto';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequestLocale } from '@/common/decorators/request-locale.decorator';
import { AppLocale } from '@/common/i18n/locale.util';
import {
  AUTH_CONSTANTS,
  parseDurationToMs,
} from '@/common/constants/auth.constants';
import { AuthenticatedUser } from '@/common/types';
import { UserResponse } from './interfaces/auth.interface';
import { RateLimit } from '../../common/decorators/rate-limit.decorator';
import { RateLimitTier } from '../../config/rate-limit.config';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {}

  private getCookieBaseOptions(): CookieOptions {
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';

    return {
      httpOnly: true,
      secure: isProd,
      sameSite: AUTH_CONSTANTS.COOKIE_SAME_SITE,
      path: AUTH_CONSTANTS.COOKIE_PATH,
    };
  }

  private setAuthCookies(
    res: Response,
    tokens: { accessToken: string; refreshToken: string },
  ) {
    const baseOptions = this.getCookieBaseOptions();
    const accessMaxAge = parseDurationToMs(
      this.configService.get<string>(
        'JWT_EXPIRES_IN',
        AUTH_CONSTANTS.DEFAULT_ACCESS_TOKEN_EXPIRES_IN,
      ),
    );
    const refreshMaxAge = parseDurationToMs(
      this.configService.get<string>(
        'JWT_REFRESH_EXPIRES_IN',
        AUTH_CONSTANTS.DEFAULT_REFRESH_TOKEN_EXPIRES_IN,
      ),
    );

    res.cookie(AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME, tokens.accessToken, {
      ...baseOptions,
      maxAge: accessMaxAge,
    });

    res.cookie(AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME, tokens.refreshToken, {
      ...baseOptions,
      path: AUTH_CONSTANTS.REFRESH_COOKIE_PATH,
      maxAge: refreshMaxAge,
    });
  }

  private clearAuthCookies(res: Response) {
    const baseOptions = this.getCookieBaseOptions();
    res.clearCookie(AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME, baseOptions);
    res.clearCookie(AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME, {
      ...baseOptions,
      path: AUTH_CONSTANTS.REFRESH_COOKIE_PATH,
    });
  }

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterDto,
    @RequestLocale() locale: AppLocale = 'vi',
  ) {
    return this.authService.register(dto, locale);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tokens } = await this.authService.verifyEmail(dto.token);
    this.setAuthCookies(res, tokens);
    return { user };
  }

  @Post('resend-verification-email')
  @HttpCode(HttpStatus.OK)
  async resendVerificationEmail(
    @Body() dto: ResendVerificationEmailDto,
    @RequestLocale() locale: AppLocale = 'vi',
  ) {
    return this.authService.resendVerificationEmail(dto.registrationId, locale);
  }

  @Get('registration-status/:registrationId')
  @HttpCode(HttpStatus.OK)
  async checkRegistrationStatus(
    @Param('registrationId') registrationId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { verified, user, tokens } =
      await this.authService.checkRegistrationStatus(registrationId);
    if (verified && tokens) {
      this.setAuthCookies(res, tokens);
    }
    return user ? { verified, user } : { verified };
  }

  @RateLimit({ tier: RateLimitTier.AUTH_LOGIN })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { user, tokens } = await this.authService.login(dto);
    this.setAuthCookies(res, tokens);
    return { user };
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @RequestLocale() locale: AppLocale = 'vi',
  ) {
    return this.authService.forgotPassword(dto, locale);
  }

  @Post('verify-reset-otp')
  @HttpCode(HttpStatus.OK)
  async verifyResetOtp(@Body() dto: VerifyResetOtpDto) {
    return this.authService.verifyResetOtp(dto);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @RateLimit({ tier: RateLimitTier.AUTH_REFRESH })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, string | undefined>;
    const refreshToken = cookies?.[AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME];
    if (!refreshToken) {
      this.clearAuthCookies(res);
      throw new UnauthorizedException(
        'Không tìm thấy refresh token trong cookie',
      );
    }

    try {
      const tokens = await this.authService.refreshTokens(refreshToken);
      this.setAuthCookies(res, tokens);
      return { message: 'Làm mới phiên đăng nhập thành công' };
    } catch (err: unknown) {
      if (err instanceof UnauthorizedException) {
        this.clearAuthCookies(res);
      }
      throw err;
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = req.cookies as Record<string, string | undefined>;
    const accessToken = cookies?.[AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME];
    const refreshToken = cookies?.[AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME];

    await this.authService.logout({ accessToken, refreshToken });
    this.clearAuthCookies(res);
    return { message: 'Đăng xuất thành công' };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getProfile(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UserResponse> {
    return this.authService.getProfile(user.id);
  }

  @Get('google')
  @UseGuards(AuthGuard('google'))
  async googleAuth() {
    // Passport initiates Google OAuth flow
  }

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  async googleAuthRedirect(
    @Req()
    req: Request & { user: Parameters<AuthService['handleOAuthCallback']>[0] },
    @Res() res: Response,
  ) {
    const frontendUrl = this.authService.getPrimaryFrontendUrl();

    try {
      const { code } = await this.authService.handleOAuthCallback(req.user);
      return res.redirect(
        `${frontendUrl}/auth/callback?success=true&code=${code}`,
      );
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? (err as { status?: unknown }).status
          : undefined;
      const errorCode = status === 409 ? 'account_collision' : 'oauth_failed';
      return res.redirect(`${frontendUrl}/login?error=${errorCode}`);
    }
  }

  @RateLimit({ tier: RateLimitTier.AUTH_LOGIN })
  @Post('oauth/exchange')
  @HttpCode(HttpStatus.OK)
  async exchangeOAuthCode(
    @Body() body: { code?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!body?.code) {
      throw new UnauthorizedException('Thiếu mã xác thực OAuth');
    }
    const tokens = await this.authService.consumeOAuthExchangeCode(body.code);
    this.setAuthCookies(res, tokens);
    return { message: 'Thiết lập phiên đăng nhập thành công' };
  }
}

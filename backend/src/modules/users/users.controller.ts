import {
  Controller,
  Patch,
  Get,
  Put,
  Delete,
  Body,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { UsersService } from './users.service';
import { UpdateUsernameDto } from './dto/update-username.dto';
import { UpdateUserPreferenceDto } from './dto/update-user-preference.dto';
import { UpdateAvatarDto } from './dto/update-avatar.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthenticatedUser } from '@/common/types';
import { AUTH_CONSTANTS } from '@/common/constants/auth.constants';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
  ) {}

  @Patch('me/username')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateUsername(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateUsernameDto,
  ) {
    const updated = await this.usersService.updateUsername(
      user.id,
      dto.username,
    );
    return {
      message: 'Cập nhật tên tài khoản thành công',
      user: {
        id: updated.id,
        username: updated.username,
        email: updated.email,
        fullName: updated.fullName,
        avatarUrl: updated.avatarUrl,
        role: updated.role,
        isVerified: updated.isVerified,
        isVerifiedCreator: updated.isVerifiedCreator,
      },
    };
  }

  @Patch('me/avatar')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateAvatar(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateAvatarDto,
  ) {
    const updated = await this.usersService.updateAvatar(
      user.id,
      dto.avatarUrl,
    );
    return {
      message: 'Cập nhật ảnh đại diện thành công',
      user: {
        id: updated.id,
        username: updated.username,
        email: updated.email,
        fullName: updated.fullName,
        avatarUrl: updated.avatarUrl,
        role: updated.role,
        isVerified: updated.isVerified,
        isVerifiedCreator: updated.isVerifiedCreator,
      },
    };
  }

  @Patch('me/profile')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    const updated = await this.usersService.updateProfile(user.id, dto);
    return {
      message: 'Cập nhật thông tin hồ sơ thành công',
      user: {
        id: updated.id,
        username: updated.username,
        email: updated.email,
        fullName: updated.fullName,
        avatarUrl: updated.avatarUrl,
        bio: updated.bio,
        role: updated.role,
        isVerified: updated.isVerified,
        isVerifiedCreator: updated.isVerifiedCreator,
      },
    };
  }

  @Get('me/preferences')
  @UseGuards(JwtAuthGuard)
  async getPreferences(@CurrentUser() user: AuthenticatedUser) {
    const preferences = await this.usersService.getUserPreferences(user.id);
    return {
      message: 'Lấy thông tin sở thích du lịch thành công',
      preferences,
    };
  }

  @Put('me/preferences')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateUserPreferenceDto,
  ) {
    const preferences = await this.usersService.updateUserPreferences(
      user.id,
      dto,
    );
    return {
      message: 'Cập nhật sở thích du lịch thành công',
      preferences,
    };
  }

  @Delete('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async deleteMe(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.usersService.deleteMyAccount(user.id);

    const baseCookieOptions = {
      httpOnly: true,
      secure: this.configService.get<string>('NODE_ENV') === 'production',
      sameSite: AUTH_CONSTANTS.COOKIE_SAME_SITE,
      path: AUTH_CONSTANTS.COOKIE_PATH,
    };
    res.clearCookie(AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME, baseCookieOptions);
    res.clearCookie(AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME, {
      ...baseCookieOptions,
      path: AUTH_CONSTANTS.REFRESH_COOKIE_PATH,
    });

    return {
      message: 'Xóa tài khoản thành công',
    };
  }
}

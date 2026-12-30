import {
  Injectable,
  Inject,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { INJECT_TOKENS } from '@/common/constants/inject-tokens';
import { IUsersRepository } from './interfaces/users-repository.interface';
import { User, UserPreference, BudgetLevel, UserRole } from '@prisma/client';
import { UpdateUserPreferenceDto } from './dto/update-user-preference.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { USERS_CONSTANTS } from './users.constants';

@Injectable()
export class UsersService {
  constructor(
    @Inject(INJECT_TOKENS.USER_REPOSITORY)
    private readonly usersRepository: IUsersRepository,
  ) {}

  async updateUsername(userId: string, username: string): Promise<User> {
    const trimmedUsername = username.trim();
    const existing = await this.usersRepository.findByUsername(trimmedUsername);
    if (existing && existing.id !== userId) {
      throw new ConflictException('Tên tài khoản này đã được sử dụng');
    }

    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy người dùng');
    }

    return this.usersRepository.update(userId, {
      username: trimmedUsername,
    });
  }

  async updateAvatar(userId: string, avatarUrl: string): Promise<User> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy người dùng');
    }

    return this.usersRepository.update(userId, {
      avatarUrl: avatarUrl.trim(),
    });
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<User> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy người dùng');
    }

    const updateData: { fullName?: string; bio?: string; avatarUrl?: string } =
      {};

    if (dto.fullName !== undefined) {
      const trimmed = dto.fullName.trim();
      if (trimmed.length > 0) {
        updateData.fullName = trimmed;
      }
    }

    if (dto.bio !== undefined) {
      updateData.bio = dto.bio.trim();
    }

    if (dto.avatarUrl !== undefined) {
      updateData.avatarUrl = dto.avatarUrl.trim();
    }

    return this.usersRepository.update(userId, updateData);
  }

  async getUserPreferences(userId: string): Promise<UserPreference> {
    const existing = await this.usersRepository.findPreferences(userId);
    if (existing) {
      return existing;
    }

    // Default taste profile if not yet customized
    return {
      id: '',
      userId,
      budgetLevel: BudgetLevel.MEDIUM,
      travelStyle: ['CULTURE', 'FOOD', 'CHILL'],
      preferredCategories: ['am-thuc', 'cafe', 'diem-tham-quan'],
      dietaryRestrictions: [],
      updatedAt: new Date(),
    };
  }

  async updateUserPreferences(
    userId: string,
    dto: UpdateUserPreferenceDto,
  ): Promise<UserPreference> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy người dùng');
    }

    return this.usersRepository.upsertPreferences(userId, {
      budgetLevel: dto.budgetLevel,
      travelStyle: dto.travelStyle || [],
      preferredCategories: dto.preferredCategories || [],
      dietaryRestrictions: dto.dietaryRestrictions || [],
    });
  }

  /**
   * Soft-deletes and anonymizes a user account without breaking shared trips/content.
   * Incrementing authVersion invalidates all existing JWTs and refresh sessions.
   */
  async deleteMyAccount(userId: string): Promise<void> {
    const user = await this.usersRepository.findById(userId);
    if (!user) {
      throw new NotFoundException('Không tìm thấy người dùng');
    }

    if (user.role === UserRole.ADMIN) {
      throw new ForbiddenException('Không thể tự xóa tài khoản quản trị viên');
    }

    await this.usersRepository.update(userId, {
      email: null,
      username: null,
      passwordHash: null,
      fullName: USERS_CONSTANTS.DELETED_USER_FULL_NAME,
      avatarUrl: null,
      bio: null,
      isActive: false,
      isVerified: false,
      deletedAt: new Date(),
      authVersion: { increment: 1 },
      identities: { deleteMany: {} },
      chatSessions: { deleteMany: {} },
    });
  }
}

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { BudgetLevel, UserRole } from '@prisma/client';
import { AUTH_CONSTANTS } from '@/common/constants/auth.constants';

describe('UsersController', () => {
  let controller: UsersController;
  let mockUsersService: {
    updateUsername: jest.Mock;
    updateAvatar: jest.Mock;
    getUserPreferences: jest.Mock;
    updateUserPreferences: jest.Mock;
    deleteMyAccount: jest.Mock;
  };
  let mockConfigService: {
    get: jest.Mock;
  };

  const mockUser = {
    id: 'user-1',
    email: 'test@example.com',
    role: UserRole.USER,
  } as any;

  beforeEach(async () => {
    mockUsersService = {
      updateUsername: jest.fn(),
      updateAvatar: jest.fn(),
      getUserPreferences: jest.fn(),
      updateUserPreferences: jest.fn(),
      deleteMyAccount: jest.fn(),
    };
    mockConfigService = {
      get: jest.fn().mockReturnValue('test'),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        {
          provide: UsersService,
          useValue: mockUsersService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    controller = module.get<UsersController>(UsersController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('updateAvatar', () => {
    it('should update avatar and return user info', async () => {
      const updatedUser = {
        id: 'user-1',
        username: 'nguyenvana',
        email: 'test@example.com',
        fullName: 'Nguyen Van A',
        avatarUrl: '/avatars/avatar-1.jpg',
        role: UserRole.USER,
        isVerified: true,
      };
      mockUsersService.updateAvatar.mockResolvedValue(updatedUser);

      const result = await controller.updateAvatar(mockUser, {
        avatarUrl: '/avatars/avatar-1.jpg',
      });

      expect(mockUsersService.updateAvatar).toHaveBeenCalledWith(
        'user-1',
        '/avatars/avatar-1.jpg',
      );
      expect(result.message).toBe('Cập nhật ảnh đại diện thành công');
      expect(result.user.avatarUrl).toBe('/avatars/avatar-1.jpg');
    });
  });

  describe('getPreferences', () => {
    it('should return preferences for the current user', async () => {
      const mockPref = {
        id: 'pref-1',
        userId: 'user-1',
        budgetLevel: BudgetLevel.MEDIUM,
        travelStyle: ['CULTURE'],
        preferredCategories: ['am-thuc'],
        dietaryRestrictions: [],
        updatedAt: new Date(),
      };
      mockUsersService.getUserPreferences.mockResolvedValue(mockPref);

      const result = await controller.getPreferences(mockUser);
      expect(result.preferences).toEqual(mockPref);
      expect(mockUsersService.getUserPreferences).toHaveBeenCalledWith(
        'user-1',
      );
    });
  });

  describe('updatePreferences', () => {
    it('should update and return preferences', async () => {
      const dto = {
        budgetLevel: BudgetLevel.HIGH,
        travelStyle: ['NATURE'],
        preferredCategories: ['diem-tham-quan'],
        dietaryRestrictions: ['HALAL'],
      };
      const mockPref = {
        ...dto,
        id: 'pref-1',
        userId: 'user-1',
        updatedAt: new Date(),
      };
      mockUsersService.updateUserPreferences.mockResolvedValue(mockPref);

      const result = await controller.updatePreferences(mockUser, dto);
      expect(result.preferences).toEqual(mockPref);
      expect(mockUsersService.updateUserPreferences).toHaveBeenCalledWith(
        'user-1',
        dto,
      );
    });
  });

  describe('deleteMe', () => {
    it('should delete account and clear both auth cookies with proper paths', async () => {
      mockUsersService.deleteMyAccount.mockResolvedValue(undefined);
      const mockRes = { clearCookie: jest.fn() } as any;

      const result = await controller.deleteMe(mockUser, mockRes);

      expect(mockUsersService.deleteMyAccount).toHaveBeenCalledWith('user-1');
      expect(mockRes.clearCookie).toHaveBeenCalledWith(
        AUTH_CONSTANTS.ACCESS_TOKEN_COOKIE_NAME,
        {
          httpOnly: true,
          secure: false,
          sameSite: AUTH_CONSTANTS.COOKIE_SAME_SITE,
          path: AUTH_CONSTANTS.COOKIE_PATH,
        },
      );
      expect(mockRes.clearCookie).toHaveBeenCalledWith(
        AUTH_CONSTANTS.REFRESH_TOKEN_COOKIE_NAME,
        {
          httpOnly: true,
          secure: false,
          sameSite: AUTH_CONSTANTS.COOKIE_SAME_SITE,
          path: AUTH_CONSTANTS.REFRESH_COOKIE_PATH,
        },
      );
      expect(result.message).toBe('Xóa tài khoản thành công');
    });
  });
});

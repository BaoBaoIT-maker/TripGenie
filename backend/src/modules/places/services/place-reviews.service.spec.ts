import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/database/prisma.service';
import { AdminModerationService } from '@/modules/admin/admin-moderation.service';
import { ADMIN_ERRORS } from '@/modules/admin/admin.constants';
import { PlaceReviewSortMode } from '../dto/place-reviews.dto';
import { PlaceReviewsService } from './place-reviews.service';

describe('PlaceReviewsService', () => {
  let service: PlaceReviewsService;
  let mockPrisma: any;
  let mockModeration: { assertContentAllowedSync: jest.Mock };

  const placeId = '11111111-1111-4111-8111-111111111111';
  const reviewId = '22222222-2222-4222-8222-222222222222';
  const ownerId = '33333333-3333-4333-8333-333333333333';
  const strangerId = '44444444-4444-4444-8444-444444444444';
  const anotherUserId = '55555555-5555-4555-8555-555555555555';
  const ownerProfile = {
    id: ownerId,
    fullName: 'Nguyen Van A',
    username: 'traveler',
    avatarUrl: null,
  };

  beforeEach(async () => {
    mockPrisma = {
      place: {
        findFirst: jest.fn().mockResolvedValue({
          id: placeId,
          ratingAvg: 4.5,
          reviewCount: 100,
        }),
        findUnique: jest.fn().mockResolvedValue({
          ratingAvg: 4.51,
          reviewCount: 101,
        }),
      },
      placeReview: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };

    mockModeration = {
      assertContentAllowedSync: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlaceReviewsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AdminModerationService, useValue: mockModeration },
      ],
    }).compile();

    service = module.get<PlaceReviewsService>(PlaceReviewsService);
  });

  describe('getPlaceReviews', () => {
    it('returns breakdown counts, community average, pagination metadata, and myReview', async () => {
      const sampleReview = {
        id: reviewId,
        userId: ownerId,
        placeId,
        rating: 5,
        comment: 'Cảnh đẹp và rất sạch sẽ.',
        images: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        user: ownerProfile,
      };

      mockPrisma.placeReview.findMany.mockResolvedValue([sampleReview]);
      mockPrisma.placeReview.count.mockResolvedValue(3);
      mockPrisma.placeReview.groupBy.mockResolvedValue([
        { rating: 5, _count: { _all: 2 } },
        { rating: 3, _count: { _all: 1 } },
      ]);
      mockPrisma.placeReview.findUnique.mockResolvedValue(sampleReview);

      const res = await service.getPlaceReviews(
        placeId,
        { page: 1, limit: 10, sort: PlaceReviewSortMode.HIGHEST },
        ownerId,
      );

      expect(res.items).toHaveLength(1);
      expect(res.meta).toEqual({ total: 3, page: 1, limit: 10, totalPages: 1 });
      expect(res.summary).toEqual({
        placeRatingAvg: 4.5,
        placeReviewCount: 100,
        communityReviewCount: 3,
        communityRatingAvg: 4.33,
        breakdown: { 1: 0, 2: 0, 3: 1, 4: 0, 5: 2 },
      });
      expect(res.myReview?.id).toBe(reviewId);
    });

    it('forwards rating filter into Prisma findMany and count where clauses', async () => {
      await service.getPlaceReviews(placeId, {
        page: 1,
        limit: 6,
        rating: 4,
        sort: PlaceReviewSortMode.NEWEST,
      });

      expect(mockPrisma.placeReview.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { placeId, rating: 4 },
        }),
      );
      expect(mockPrisma.placeReview.count).toHaveBeenCalledWith({
        where: { placeId, rating: 4 },
      });
    });

    it('throws NotFoundException when place does not exist', async () => {
      mockPrisma.place.findFirst.mockResolvedValue(null);

      await expect(
        service.getPlaceReviews(placeId, { page: 1, limit: 10 }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('createReview', () => {
    it('creates review, runs Tier 1 moderation, and returns updated place rating stats', async () => {
      mockPrisma.placeReview.create.mockResolvedValue({
        id: reviewId,
        userId: ownerId,
        placeId,
        rating: 5,
        comment: 'Quán cafe view núi rất chill.',
        images: ['/api/v1/uploads/community/photo-1.jpg'],
      });

      const res = await service.createReview(ownerId, placeId, {
        rating: 5,
        comment: '  Quán cafe view núi rất chill.  ',
        images: ['/api/v1/uploads/community/photo-1.jpg'],
      });

      expect(mockModeration.assertContentAllowedSync).toHaveBeenCalledWith(
        'Quán cafe view núi rất chill.',
      );
      expect(res.placeRatingAvg).toBe(4.51);
      expect(res.placeReviewCount).toBe(101);
    });

    it('throws ConflictException when user already reviewed the place', async () => {
      mockPrisma.placeReview.findUnique.mockResolvedValue({ id: reviewId });

      await expect(
        service.createReview(ownerId, placeId, { rating: 4 }),
      ).rejects.toThrow(ConflictException);

      expect(mockPrisma.placeReview.create).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when comment contains Tier 1 banned word', async () => {
      mockModeration.assertContentAllowedSync.mockImplementation(() => {
        throw new BadRequestException(ADMIN_ERRORS.CONTENT_VIOLATES_PROFANITY);
      });

      await expect(
        service.createReview(ownerId, placeId, {
          rating: 1,
          comment: 'Nội dung chửi bậy bị cấm',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.placeReview.create).not.toHaveBeenCalled();
    });

    it('rejects unsafe image URL schemes like javascript:', async () => {
      await expect(
        service.createReview(ownerId, placeId, {
          rating: 5,
          images: ['javascript:alert(1)'],
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mockPrisma.placeReview.create).not.toHaveBeenCalled();
    });
  });

  describe('updateReview', () => {
    it('updates owner review and checks Tier 1 moderation on new comment', async () => {
      mockPrisma.placeReview.findFirst.mockResolvedValue({
        id: reviewId,
        userId: ownerId,
        placeId,
        user: ownerProfile,
      });
      mockPrisma.placeReview.update.mockResolvedValue({
        id: reviewId,
        rating: 4,
        comment: 'Đã quay lại lần 2, phục vụ tốt hơn.',
        images: [],
      });

      const res = await service.updateReview(ownerId, placeId, reviewId, {
        rating: 4,
        comment: '  Đã quay lại lần 2, phục vụ tốt hơn.  ',
      });

      expect(mockModeration.assertContentAllowedSync).toHaveBeenCalledWith(
        'Đã quay lại lần 2, phục vụ tốt hơn.',
      );
      expect(res.review.rating).toBe(4);
    });

    it('returns existing review and stats without DB update on empty PATCH payload', async () => {
      const existingReview = {
        id: reviewId,
        userId: ownerId,
        placeId,
        rating: 5,
        comment: 'Giữ nguyên',
        images: [],
        user: ownerProfile,
      };
      mockPrisma.placeReview.findFirst.mockResolvedValue(existingReview);

      const res = await service.updateReview(ownerId, placeId, reviewId, {});

      expect(mockPrisma.placeReview.update).not.toHaveBeenCalled();
      expect(res.review).toEqual(existingReview);
      expect(res.placeRatingAvg).toBe(4.51);
      expect(res.placeReviewCount).toBe(101);
    });

    it('forbids updating another user review', async () => {
      mockPrisma.placeReview.findFirst.mockResolvedValue({
        id: reviewId,
        userId: ownerId,
        placeId,
        user: ownerProfile,
      });

      await expect(
        service.updateReview(strangerId, placeId, reviewId, { rating: 1 }),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.placeReview.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteReview', () => {
    it('allows owner to hard-delete own review', async () => {
      mockPrisma.placeReview.findFirst.mockResolvedValue({
        id: reviewId,
        userId: ownerId,
        placeId,
        rating: 5,
        comment: 'Nice',
        images: [],
      });

      const res = await service.deleteReview(ownerId, placeId, reviewId);

      expect(mockPrisma.placeReview.delete).toHaveBeenCalledWith({
        where: { id: reviewId },
      });
      expect(res.success).toBe(true);
    });

    it('forbids non-owners from deleting another user review', async () => {
      mockPrisma.placeReview.findFirst.mockResolvedValue({
        id: reviewId,
        userId: ownerId,
        placeId,
      });

      await expect(
        service.deleteReview(strangerId, placeId, reviewId),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.deleteReview(anotherUserId, placeId, reviewId),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.placeReview.delete).not.toHaveBeenCalled();
    });
  });
});

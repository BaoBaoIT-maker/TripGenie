import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/database/prisma.service';
import { SAFE_MEDIA_URL_REGEX } from '@/modules/community/community.constants';
import { AdminModerationService } from '@/modules/admin/admin-moderation.service';
import {
  PLACE_REVIEW_CONFIG,
  PLACE_REVIEW_ERRORS,
} from '../places.constants';
import {
  CreatePlaceReviewDto,
  PlaceReviewSortMode,
  QueryPlaceReviewsDto,
  UpdatePlaceReviewDto,
} from '../dto/place-reviews.dto';

const REVIEW_USER_SELECT = {
  id: true,
  fullName: true,
  username: true,
  avatarUrl: true,
} as const;

const REVIEW_SORT_STRATEGIES: Readonly<
  Record<PlaceReviewSortMode, Prisma.PlaceReviewOrderByWithRelationInput[]>
> = {
  [PlaceReviewSortMode.NEWEST]: [{ createdAt: 'desc' }, { id: 'desc' }],
  [PlaceReviewSortMode.HIGHEST]: [{ rating: 'desc' }, { createdAt: 'desc' }],
  [PlaceReviewSortMode.LOWEST]: [{ rating: 'asc' }, { createdAt: 'desc' }],
};

@Injectable()
export class PlaceReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly moderationService?: AdminModerationService,
  ) {}

  private sanitizeImages(images?: string[]): string[] {
    if (!images || images.length === 0) return [];
    const cleaned = Array.from(
      new Set(images.map((url) => url.trim()).filter(Boolean)),
    ).slice(0, PLACE_REVIEW_CONFIG.MAX_IMAGES);

    for (const url of cleaned) {
      if (!SAFE_MEDIA_URL_REGEX.test(url)) {
        throw new BadRequestException(PLACE_REVIEW_ERRORS.INVALID_IMAGE_URL);
      }
    }
    return cleaned;
  }

  private async assertPlaceExists(placeId: string) {
    const place = await this.prisma.place.findFirst({
      where: { id: placeId, deletedAt: null },
      select: { id: true, ratingAvg: true, reviewCount: true },
    });
    if (!place) {
      throw new NotFoundException(PLACE_REVIEW_ERRORS.PLACE_NOT_FOUND);
    }
    return place;
  }

  private async getPlaceRatingStats(placeId: string) {
    const place = await this.prisma.place.findUnique({
      where: { id: placeId },
      select: { ratingAvg: true, reviewCount: true },
    });
    return {
      placeRatingAvg: place?.ratingAvg ?? 0,
      placeReviewCount: place?.reviewCount ?? 0,
    };
  }

  async getPlaceReviews(
    placeId: string,
    query: QueryPlaceReviewsDto,
    viewerId?: string,
  ) {
    const place = await this.assertPlaceExists(placeId);

    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(
      Math.max(query.limit ?? PLACE_REVIEW_CONFIG.DEFAULT_LIMIT, 1),
      PLACE_REVIEW_CONFIG.MAX_LIMIT,
    );
    const skip = (page - 1) * limit;
    const sortMode = query.sort ?? PlaceReviewSortMode.NEWEST;

    const where: Prisma.PlaceReviewWhereInput = {
      placeId,
      ...(query.rating !== undefined ? { rating: query.rating } : {}),
    };

    const [items, total, ratingGroups, myReview] = await Promise.all([
      this.prisma.placeReview.findMany({
        where,
        skip,
        take: limit,
        orderBy: REVIEW_SORT_STRATEGIES[sortMode],
        include: { user: { select: REVIEW_USER_SELECT } },
      }),
      this.prisma.placeReview.count({ where }),
      this.prisma.placeReview.groupBy({
        by: ['rating'],
        where: { placeId },
        _count: { _all: true },
      }),
      viewerId
        ? this.prisma.placeReview.findUnique({
            where: { userId_placeId: { userId: viewerId, placeId } },
            include: { user: { select: REVIEW_USER_SELECT } },
          })
        : Promise.resolve(null),
    ]);

    const breakdown: Record<1 | 2 | 3 | 4 | 5, number> = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    };
    let communityReviewCount = 0;
    let ratingSum = 0;

    for (const grp of ratingGroups) {
      const star = grp.rating as 1 | 2 | 3 | 4 | 5;
      if (star >= 1 && star <= 5) {
        const count = grp._count._all ?? 0;
        breakdown[star] = count;
        communityReviewCount += count;
        ratingSum += star * count;
      }
    }

    const communityRatingAvg =
      communityReviewCount > 0
        ? Number((ratingSum / communityReviewCount).toFixed(2))
        : 0;

    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      summary: {
        placeRatingAvg: place.ratingAvg,
        placeReviewCount: place.reviewCount,
        communityReviewCount,
        communityRatingAvg,
        breakdown,
      },
      myReview,
    };
  }

  async createReview(
    userId: string,
    placeId: string,
    dto: CreatePlaceReviewDto,
  ) {
    await this.assertPlaceExists(placeId);

    const existing = await this.prisma.placeReview.findUnique({
      where: { userId_placeId: { userId, placeId } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(PLACE_REVIEW_ERRORS.ALREADY_REVIEWED);
    }

    // ponytail: PlaceReview enforces synchronous Tier 1 blocking only without an async Tier 2 moderation status column; upgrade by adding ModerationStatus + dedicated /admin/reviews moderation endpoints if review spam volume grows.
    const trimmedComment = dto.comment?.trim() || null;
    if (trimmedComment) {
      this.moderationService?.assertContentAllowedSync(trimmedComment);
    }

    const sanitizedImages = this.sanitizeImages(dto.images);

    try {
      const review = await this.prisma.placeReview.create({
        data: {
          userId,
          placeId,
          rating: dto.rating,
          comment: trimmedComment,
          images: sanitizedImages,
        },
        include: { user: { select: REVIEW_USER_SELECT } },
      });

      const stats = await this.getPlaceRatingStats(placeId);
      return { review, ...stats };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(PLACE_REVIEW_ERRORS.ALREADY_REVIEWED);
      }
      throw err;
    }
  }

  async updateReview(
    userId: string,
    placeId: string,
    reviewId: string,
    dto: UpdatePlaceReviewDto,
  ) {
    const existing = await this.prisma.placeReview.findFirst({
      where: { id: reviewId, placeId },
      include: { user: { select: REVIEW_USER_SELECT } },
    });
    if (!existing) {
      throw new NotFoundException(PLACE_REVIEW_ERRORS.REVIEW_NOT_FOUND);
    }
    if (existing.userId !== userId) {
      throw new ForbiddenException(
        PLACE_REVIEW_ERRORS.FORBIDDEN_REVIEW_ACTION,
      );
    }

    const data: Prisma.PlaceReviewUpdateInput = {};
    if (dto.rating !== undefined) {
      data.rating = dto.rating;
    }
    if (dto.comment !== undefined) {
      const trimmedComment = dto.comment?.trim() || null;
      if (trimmedComment) {
        this.moderationService?.assertContentAllowedSync(trimmedComment);
      }
      data.comment = trimmedComment;
    }
    if (dto.images !== undefined) {
      data.images = this.sanitizeImages(dto.images);
    }

    if (Object.keys(data).length === 0) {
      const stats = await this.getPlaceRatingStats(placeId);
      return { review: existing, ...stats };
    }

    const review = await this.prisma.placeReview.update({
      where: { id: reviewId },
      data,
      include: { user: { select: REVIEW_USER_SELECT } },
    });

    const stats = await this.getPlaceRatingStats(placeId);
    return { review, ...stats };
  }

  async deleteReview(userId: string, placeId: string, reviewId: string) {
    const existing = await this.prisma.placeReview.findFirst({
      where: { id: reviewId, placeId },
    });
    if (!existing) {
      throw new NotFoundException(PLACE_REVIEW_ERRORS.REVIEW_NOT_FOUND);
    }
    if (existing.userId !== userId) {
      throw new ForbiddenException(
        PLACE_REVIEW_ERRORS.FORBIDDEN_REVIEW_ACTION,
      );
    }

    // ponytail: removed/deleted review image URLs are not synchronously purged from Cloudinary during DB mutations to keep writes fast and atomic; upgrade by adding a scheduled orphan-media cleanup job.
    await this.prisma.placeReview.delete({ where: { id: reviewId } });

    const stats = await this.getPlaceRatingStats(placeId);
    return { success: true, id: reviewId, ...stats };
  }
}

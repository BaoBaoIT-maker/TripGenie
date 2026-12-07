import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  CrawlJob,
  CrawlJobStatus,
  CrawlCandidate,
  CandidateReviewStatus,
  CandidateImportStatus,
  SyncStatus,
  PlaceImageStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { QueryCrawlJobsDto } from './dto/query-crawl-jobs.dto';
import { QueryCandidatesDto } from './dto/query-candidates.dto';
import {
  CRAWLER_LIMITS,
  CRAWLER_PROVIDER,
  CRAWLER_HEARTBEAT_CONFIG,
} from './crawler.constants';

export interface CreateJobRecordParams {
  areaId: number;
  provider: string;
  targetTotal: number;
  province: string;
  topic: string;
  customQuery?: string;
  headless: boolean;
  createdBy: string;
  activeAttemptId: string;
  idempotencyKey?: string;
}

export interface CandidateBatchItem {
  sourceKey: string;
  provider?: string;
  rawData: Record<string, unknown>;
}

@Injectable()
export class CrawlerRepository {
  private readonly logger = new Logger(CrawlerRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  findAreaBySlug(slug: string) {
    return this.prisma.travelArea.findUnique({
      where: { slug },
      select: { id: true, slug: true },
    });
  }

  findStaleRunningJobs() {
    return this.prisma.crawlJob.findMany({
      where: {
        status: CrawlJobStatus.RUNNING,
        updatedAt: {
          lt: new Date(
            Date.now() - CRAWLER_HEARTBEAT_CONFIG.DISCONNECT_THRESHOLD_MS,
          ),
        },
        activeAttemptId: { not: null },
      },
    });
  }

  getSavedCandidates(jobId: string) {
    return this.prisma.crawlCandidate.findMany({
      where: { jobId },
      select: { sourceKey: true, rawData: true },
    });
  }

  async findActiveJobByIdempotency(
    idempotencyKey: string,
    createdBy?: string,
  ): Promise<CrawlJob | null> {
    if (!idempotencyKey) return null;
    return this.prisma.crawlJob.findFirst({
      where: {
        createdBy,
        status: { in: [CrawlJobStatus.PENDING, CrawlJobStatus.RUNNING] },
        params: {
          path: ['idempotencyKey'],
          equals: idempotencyKey,
        },
      },
      include: {
        area: true,
        creator: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });
  }

  async createJob(params: CreateJobRecordParams): Promise<CrawlJob> {
    return this.prisma.$transaction(async (tx) => {
      if (params.idempotencyKey) {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${params.createdBy + ':' + params.idempotencyKey})::bigint)`;
        const existing = await tx.crawlJob.findFirst({
          where: {
            createdBy: params.createdBy,
            status: { in: [CrawlJobStatus.PENDING, CrawlJobStatus.RUNNING] },
            params: { path: ['idempotencyKey'], equals: params.idempotencyKey },
          },
        });
        if (existing) return existing;
      }
      return tx.crawlJob.create({
        data: {
          jobType: 'REGION_CRAWL',
          status: CrawlJobStatus.PENDING,
          provider: params.provider,
          areaId: params.areaId,
          createdBy: params.createdBy,
          totalItems: params.targetTotal,
          processedItems: 0,
          activeAttemptId: params.activeAttemptId,
          params: {
            province: params.province,
            topic: params.topic,
            targetTotal: params.targetTotal,
            customQuery: params.customQuery,
            headless: params.headless,
            idempotencyKey: params.idempotencyKey,
          },
          checkpoint: {
            lastQueryIndex: 0,
            currentQuery: '',
            processedSourceKeys: [],
          },
        },
        include: {
          area: true,
          creator: {
            select: { id: true, fullName: true, email: true },
          },
        },
      });
    });
  }

  async setBullmqJobId(id: string, bullmqJobId: string, attemptId?: string) {
    return this.prisma.crawlJob.updateMany({
      where: { id, ...(attemptId ? { activeAttemptId: attemptId } : {}) },
      data: { bullmqJobId },
    });
  }

  async findById(id: string): Promise<
    | (CrawlJob & {
        area: { id: number; name: string; slug: string } | null;
        creator: { id: string; fullName: string; email: string | null } | null;
        _count: { candidates: number };
      })
    | null
  > {
    return this.prisma.crawlJob.findUnique({
      where: { id },
      include: {
        area: { select: { id: true, name: true, slug: true } },
        creator: { select: { id: true, fullName: true, email: true } },
        _count: { select: { candidates: true } },
      },
    });
  }

  async listJobs(
    query: QueryCrawlJobsDto,
  ): Promise<{ items: CrawlJob[]; total: number }> {
    const where: Prisma.CrawlJobWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.province) {
      where.params = {
        path: ['province'],
        equals: query.province.toUpperCase(),
      };
    }

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.crawlJob.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: { createdAt: 'desc' },
        include: {
          area: { select: { id: true, name: true, slug: true } },
          creator: { select: { id: true, fullName: true, email: true } },
          _count: { select: { candidates: true } },
        },
      }),
      this.prisma.crawlJob.count({ where }),
    ]);

    return { items, total };
  }

  async getCandidateCountsByJob(jobId: string): Promise<{
    collected: number;
    pendingReview: number;
    approved: number;
    rejected: number;
    imported: number;
    duplicate: number;
    error: number;
  }> {
    const grouped = await this.prisma.crawlCandidate.groupBy({
      by: ['reviewStatus', 'importStatus'],
      where: { jobId },
      _count: { _all: true },
    });

    let collected = 0;
    let pendingReview = 0;
    let approved = 0;
    let rejected = 0;
    let imported = 0;
    let duplicate = 0;
    let error = 0;

    for (const g of grouped) {
      const count = g._count._all;
      collected += count;
      if (g.reviewStatus === CandidateReviewStatus.PENDING)
        pendingReview += count;
      if (g.reviewStatus === CandidateReviewStatus.APPROVED) approved += count;
      if (g.reviewStatus === CandidateReviewStatus.REJECTED) rejected += count;
      if (g.importStatus === CandidateImportStatus.IMPORTED) imported += count;
      if (g.importStatus === CandidateImportStatus.DUPLICATE)
        duplicate += count;
      if (g.importStatus === CandidateImportStatus.ERROR) error += count;
    }

    return {
      collected,
      pendingReview,
      approved,
      rejected,
      imported,
      duplicate,
      error,
    };
  }

  async setCancelRequested(id: string): Promise<CrawlJob> {
    await this.prisma.crawlJob.updateMany({
      where: {
        id,
        status: { in: [CrawlJobStatus.PENDING, CrawlJobStatus.RUNNING] },
      },
      data: { cancelRequestedAt: new Date() },
    });
    return this.prisma.crawlJob.findUniqueOrThrow({ where: { id } });
  }

  async cancelPendingJob(id: string): Promise<CrawlJob> {
    await this.prisma.crawlJob.updateMany({
      where: { id, status: CrawlJobStatus.PENDING },
      data: {
        status: CrawlJobStatus.CANCELLED,
        cancelRequestedAt: new Date(),
        completedAt: new Date(),
        lastError: 'Job hủy bởi người quản trị.',
      },
    });
    return this.setCancelRequested(id);
  }

  async assignNewAttempt(
    id: string,
    newAttemptId: string,
    previousAttemptId: string | null,
  ): Promise<CrawlJob | null> {
    const result = await this.prisma.crawlJob.updateMany({
      where: {
        id,
        activeAttemptId: previousAttemptId,
        status: { in: [CrawlJobStatus.FAILED, CrawlJobStatus.CANCELLED] },
      },
      data: {
        activeAttemptId: newAttemptId,
        status: CrawlJobStatus.PENDING,
        startedAt: null,
        completedAt: null,
        lastError: null,
        bullmqJobId: null,
        cancelRequestedAt: null,
        retryCount: { increment: 1 },
      },
    });
    return result.count
      ? this.prisma.crawlJob.findUnique({ where: { id } })
      : null;
  }

  async verifyAttemptOwnership(
    jobId: string,
    attemptId: string,
  ): Promise<boolean> {
    const job = await this.prisma.crawlJob.findUnique({
      where: { id: jobId },
      select: { activeAttemptId: true, status: true, cancelRequestedAt: true },
    });
    if (!job) return false;
    if (job.activeAttemptId !== attemptId) return false;
    if (
      (job.status !== CrawlJobStatus.PENDING &&
        job.status !== CrawlJobStatus.RUNNING) ||
      job.cancelRequestedAt !== null
    ) {
      return false;
    }
    return true;
  }

  async updateJobProgress(params: {
    jobId: string;
    attemptId: string;
    status: CrawlJobStatus;
    processedCount?: number;
    insertedCount?: number;
    errorCount?: number;
    checkpoint?: Record<string, unknown>;
    lastError?: string;
  }): Promise<CrawlJob | null> {
    const data: Prisma.CrawlJobUpdateManyMutationInput = {
      status: params.status,
      updatedAt: new Date(),
    };

    if (
      params.status === CrawlJobStatus.COMPLETED ||
      params.status === CrawlJobStatus.FAILED ||
      params.status === CrawlJobStatus.CANCELLED
    ) {
      data.completedAt = new Date();
    }
    if (params.processedCount !== undefined) {
      data.processedItems = params.processedCount;
    }
    if (params.insertedCount !== undefined) {
      data.insertedCount = params.insertedCount;
    }
    if (params.errorCount !== undefined) {
      data.errorCount = params.errorCount;
    }
    if (params.checkpoint) {
      data.checkpoint = params.checkpoint as Prisma.InputJsonValue;
    }
    if (params.lastError !== undefined) {
      data.lastError = params.lastError;
    }

    const where: Prisma.CrawlJobWhereInput = {
      id: params.jobId,
      activeAttemptId: params.attemptId,
      status: { in: [CrawlJobStatus.PENDING, CrawlJobStatus.RUNNING] },
      ...(params.status === CrawlJobStatus.CANCELLED ||
      params.status === CrawlJobStatus.FAILED
        ? {}
        : { cancelRequestedAt: null }),
    };
    const result = await this.prisma.crawlJob.updateMany({
      where,
      data,
    });
    if (!result.count) return null;
    if (params.status === CrawlJobStatus.RUNNING) {
      await this.prisma.crawlJob.updateMany({
        where: { ...where, status: CrawlJobStatus.RUNNING, startedAt: null },
        data: { startedAt: new Date() },
      });
    }
    return this.prisma.crawlJob.findUnique({ where: { id: params.jobId } });
  }

  async upsertCandidateBatch(
    jobId: string,
    attemptId: string,
    candidates: CandidateBatchItem[],
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      // Lock the same row updated by retry/cancel, so an old attempt cannot write after either.
      await tx.$queryRaw`SELECT id FROM crawl_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
      const job = await tx.crawlJob.findUnique({ where: { id: jobId } });
      if (
        !job ||
        job.activeAttemptId !== attemptId ||
        job.cancelRequestedAt ||
        (job.status !== CrawlJobStatus.PENDING &&
          job.status !== CrawlJobStatus.RUNNING)
      )
        return 0;
      let saved = 0;
      for (const item of candidates) {
        await tx.crawlCandidate.upsert({
          where: {
            jobId_sourceKey: {
              jobId,
              sourceKey: item.sourceKey,
            },
          },
          create: {
            jobId,
            sourceKey: item.sourceKey,
            provider: item.provider || CRAWLER_PROVIDER,
            rawData: item.rawData as Prisma.InputJsonValue,
            reviewStatus: CandidateReviewStatus.PENDING,
            importStatus: CandidateImportStatus.NOT_IMPORTED,
          },
          // Retries preserve the exact data already reviewed by an administrator.
          update: {},
        });
        saved++;
      }
      return saved;
    });
  }

  async listCandidates(
    jobId: string,
    query: QueryCandidatesDto,
  ): Promise<{ items: CrawlCandidate[]; total: number }> {
    const where: Prisma.CrawlCandidateWhereInput = { jobId };

    if (query.reviewStatus) {
      where.reviewStatus = query.reviewStatus;
    }
    if (query.importStatus) {
      where.importStatus = query.importStatus;
    }
    if (query.search && query.search.trim()) {
      const term = query.search.trim();
      where.OR = [
        { sourceKey: { contains: term, mode: 'insensitive' } },
        {
          rawData: {
            path: ['name'],
            string_contains: term,
          },
        },
        {
          rawData: {
            path: ['title'],
            string_contains: term,
          },
        },
      ];
    }

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.crawlCandidate.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.crawlCandidate.count({ where }),
    ]);

    return { items, total };
  }

  async reviewCandidates(
    jobId: string,
    candidateIds: string[] | undefined,
    reviewStatus: CandidateReviewStatus,
    reviewerId: string,
    applyToAllPending?: boolean,
  ): Promise<{ count: number }> {
    const where: Prisma.CrawlCandidateWhereInput = applyToAllPending
      ? {
          jobId,
          reviewStatus: CandidateReviewStatus.PENDING,
        }
      : {
          jobId,
          id: { in: candidateIds || [] },
        };

    const result = await this.prisma.crawlCandidate.updateMany({
      where: {
        ...where,
        importStatus: {
          in: [CandidateImportStatus.NOT_IMPORTED, CandidateImportStatus.ERROR],
        },
      },
      data: {
        reviewStatus,
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
      },
    });

    return { count: result.count };
  }

  async importApprovedCandidates(
    jobId: string,
    candidateIds?: string[],
  ): Promise<{
    totalProcessed: number;
    imported: number;
    duplicate: number;
    error: number;
    importedPlaceIds: string[];
  }> {
    const job = await this.prisma.crawlJob.findUnique({
      where: { id: jobId },
      select: { id: true, areaId: true },
    });

    if (!job) {
      throw new NotFoundException(`CrawlJob ${jobId} không tồn tại.`);
    }

    const where: Prisma.CrawlCandidateWhereInput = {
      jobId,
      reviewStatus: CandidateReviewStatus.APPROVED,
      importStatus: {
        in: [CandidateImportStatus.NOT_IMPORTED, CandidateImportStatus.ERROR],
      },
    };

    if (candidateIds && candidateIds.length > 0) {
      where.id = { in: candidateIds };
    }

    const candidates = await this.prisma.crawlCandidate.findMany({
      where,
      take: CRAWLER_LIMITS.IMPORT_BATCH_SIZE,
      orderBy: { createdAt: 'asc' },
    });

    let imported = 0;
    let duplicate = 0;
    let error = 0;
    const importedPlaceIds: string[] = [];

    for (const candidate of candidates) {
      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          // Use the same lock order as candidate ingestion: job, then candidate.
          await tx.$queryRaw`SELECT id FROM crawl_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
          await tx.$queryRawUnsafe(
            'SELECT id FROM crawl_candidates WHERE id = $1::uuid FOR UPDATE',
            candidate.id,
          );
          const current = await tx.crawlCandidate.findUniqueOrThrow({
            where: { id: candidate.id },
          });
          if (
            current.reviewStatus !== CandidateReviewStatus.APPROVED ||
            (current.importStatus !== CandidateImportStatus.NOT_IMPORTED &&
              current.importStatus !== CandidateImportStatus.ERROR)
          )
            return null;

          // Serialize imports of the same source across different crawl jobs.
          const provider =
            current.provider === 'GOOGLE_PLACES'
              ? CRAWLER_PROVIDER
              : current.provider;
          const sourceKey = current.sourceKey;
          await tx.$queryRawUnsafe(
            'SELECT 1 FROM pg_advisory_xact_lock(hashtext($1)::bigint)',
            provider + ':' + sourceKey,
          );
          const existingSource = await tx.placeSource.findFirst({
            where: {
              provider: {
                in: [
                  provider,
                  ...(provider === CRAWLER_PROVIDER ? ['GOOGLE_PLACES'] : []),
                ],
              },
              externalId: sourceKey,
            },
          });
          if (existingSource) {
            await tx.crawlCandidate.update({
              where: { id: current.id },
              data: {
                importStatus: CandidateImportStatus.DUPLICATE,
                placeId: existingSource.placeId,
                importError: null,
              },
            });
            return { status: CandidateImportStatus.DUPLICATE } as const;
          }

          const raw = current.rawData as Prisma.JsonObject;
          const name = typeof raw.name === 'string' ? raw.name.trim() : '';
          const address =
            typeof raw.address === 'string' ? raw.address.trim() : '';
          const location = raw.location as Prisma.JsonObject | undefined;
          const lat = raw.latitude ?? location?.lat;
          const lng = raw.longitude ?? location?.lng;
          if (
            !name ||
            !address ||
            typeof lat !== 'number' ||
            typeof lng !== 'number' ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lng)
          ) {
            throw new Error(
              'Thiếu tên, địa chỉ hoặc tọa độ hợp lệ. Hãy sửa dữ liệu trước khi nạp.',
            );
          }
          if (!job.areaId) throw new Error('Job chưa có tỉnh/thành hợp lệ.');
          const category =
            typeof raw.categorySlug === 'string'
              ? await tx.category.findUnique({
                  where: { slug: raw.categorySlug },
                  select: { id: true },
                })
              : null;
          if (!category)
            throw new Error(
              'Danh mục chưa tồn tại trong database. Hãy nạp dữ liệu nền trước.',
            );
          const photos: string[] = [
            ...new Set<string>(
              (Array.isArray(raw.photos)
                ? raw.photos
                : Array.isArray(raw.images)
                  ? raw.images
                  : []
              ).filter(
                (url: unknown): url is string =>
                  typeof url === 'string' && /^https?:\/\//i.test(url),
              ),
            ),
          ].slice(0, CRAWLER_LIMITS.MAX_IMAGES);
          const rating = raw.ratingAvg ?? raw.rating ?? raw.totalScore ?? 0;
          const reviewCount =
            raw.reviewCount ?? raw.reviewsCount ?? raw.userRatingsTotal ?? 0;
          if (
            typeof rating !== 'number' ||
            typeof reviewCount !== 'number' ||
            !Number.isFinite(rating) ||
            rating < 0 ||
            rating > 5 ||
            !Number.isInteger(reviewCount) ||
            reviewCount < 0
          ) {
            throw new Error('Điểm hoặc số lượt đánh giá không hợp lệ.');
          }
          const place = await tx.place.create({
            data: {
              name,
              address,
              description:
                typeof raw.description === 'string' ? raw.description : null,
              latitude: lat,
              longitude: lng,
              areaId: job.areaId,
              categoryId: category.id,
              phone: typeof raw.phone === 'string' ? raw.phone : null,
              website:
                typeof raw.website === 'string' &&
                /^https?:\/\//i.test(raw.website)
                  ? raw.website
                  : null,
              ratingAvg: rating,
              reviewCount,
              imageCount: photos.length,
              priceRange: raw.priceRangeText
                ? { text: raw.priceRangeText, currency: 'VND' }
                : Prisma.DbNull,
              openingHours: raw.openingHoursText
                ? { rawText: raw.openingHoursText }
                : Prisma.DbNull,
              tags: Array.isArray(raw.tags)
                ? raw.tags.filter((tag: unknown) => typeof tag === 'string')
                : [],
              attributes: {
                tagline: raw.tagline || null,
                whyGo: raw.whyGo || [],
                tips: raw.tips || [],
                suggestedDuration: raw.suggestedDuration || null,
                styles: raw.styles || [],
              },
            },
          });
          await tx.placeSource.create({
            data: {
              placeId: place.id,
              provider,
              externalId: sourceKey,
              externalUrl:
                typeof raw.googleMapsUrl === 'string'
                  ? raw.googleMapsUrl
                  : null,
              rawData: current.rawData as Prisma.InputJsonValue,
              sourceRating: rating,
              sourceReviewCount: reviewCount,
              syncStatus: SyncStatus.OK,
            },
          });
          if (photos.length)
            await tx.placeImage.createMany({
              data: photos.map((url, index) => ({
                placeId: place.id,
                imageUrl: url,
                thumbnailUrl: url,
                displayOrder: index,
                isPrimary: index === 0,
                source: CRAWLER_PROVIDER,
                status: PlaceImageStatus.APPROVED,
              })),
            });
          await tx.crawlCandidate.update({
            where: { id: current.id },
            data: {
              importStatus: CandidateImportStatus.IMPORTED,
              placeId: place.id,
              importError: null,
            },
          });
          await tx.crawlJob.update({
            where: { id: jobId },
            data: { insertedCount: { increment: 1 } },
          });
          return {
            status: CandidateImportStatus.IMPORTED,
            placeId: place.id,
          } as const;
        });
        if (outcome?.status === CandidateImportStatus.IMPORTED) {
          imported++;
          importedPlaceIds.push(outcome.placeId);
        }
        if (outcome?.status === CandidateImportStatus.DUPLICATE) duplicate++;
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : 'Lỗi không xác định khi nạp địa điểm';
        this.logger.error(
          'Lỗi import candidate ' + candidate.id + ': ' + message,
        );
        const result = await this.prisma.crawlCandidate.updateMany({
          where: {
            id: candidate.id,
            importStatus: {
              in: [
                CandidateImportStatus.NOT_IMPORTED,
                CandidateImportStatus.ERROR,
              ],
            },
          },
          data: {
            importStatus: CandidateImportStatus.ERROR,
            importError: message,
          },
        });
        error += result.count;
      }
    }

    return {
      totalProcessed: candidates.length,
      imported,
      duplicate,
      error,
      importedPlaceIds,
    };
  }
}

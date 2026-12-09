import {
  Injectable,
  Inject,
  Logger,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CrawlJob, CrawlJobStatus } from '@prisma/client';
import { REDIS_CLIENT_TOKEN } from '../../database/redis.module';
import { CrawlerRepository } from './crawler.repository';
import {
  CRAWLER_QUEUE_NAME,
  CRAWLER_PROVIDER,
  CRAWLER_LIMITS,
  CRAWLER_REDIS_KEYS,
  CRAWLER_SUPPORTED_PROVINCES,
  CRAWLER_SUPPORTED_TOPICS,
  CRAWLER_HEARTBEAT_CONFIG,
  WorkerHeartbeatPayload,
  CrawlJobPayload,
  CrawlerTopic,
} from './crawler.constants';
import { CreateCrawlJobDto } from './dto/create-crawl-job.dto';
import { QueryCrawlJobsDto } from './dto/query-crawl-jobs.dto';
import { QueryCandidatesDto } from './dto/query-candidates.dto';
import { ReviewCandidatesDto } from './dto/review-candidates.dto';
import { ImportCandidatesDto } from './dto/import-candidates.dto';
import {
  CrawlerOptionsResponseDto,
  WorkerStatusResponseDto,
  CrawlJobSummaryDto,
} from './dto/admin-crawler-response.dto';
import { AdminEventsService } from '../admin/events/admin-events.service';
import { AdminLiveEventType } from '../admin/events/admin-events.constants';
import { PlaceEnrichmentService } from '../places/services/place-enrichment.service';
import { PlacesService } from '../places/places.service';

@Injectable()
export class AdminCrawlerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AdminCrawlerService.name);
  private reconcileTimer?: NodeJS.Timeout;
  private reconciling = false;
  private destroyed = false;
  // ponytail: serialize post-import enrichment bursts in-process without adding queue boilerplate;
  // upgrade path: dispatch CrawlJobType.PLACE_SYNC to BullMQ if single import batches exceed ~500 places.
  private enrichmentChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly crawlerRepo: CrawlerRepository,
    @InjectQueue(CRAWLER_QUEUE_NAME) private readonly crawlQueue: Queue,
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: Redis,
    private readonly adminEventsService: AdminEventsService,
    @Optional()
    private readonly placeEnrichmentService?: PlaceEnrichmentService,
    @Optional() private readonly placesService?: PlacesService,
  ) {}

  async onModuleInit() {
    await this.crawlQueue.setGlobalConcurrency(1);
    this.reconcileTimer = setInterval(() => {
      void this.reconcileJobs().catch((error: Error) =>
        this.logger.warn(error.message),
      );
    }, CRAWLER_HEARTBEAT_CONFIG.INTERVAL_MS);
    this.reconcileTimer.unref();
  }

  onModuleDestroy() {
    this.destroyed = true;
    clearInterval(this.reconcileTimer);
  }

  async reconcileJobs() {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      // A Redis outage is not evidence that a worker has stopped.
      const heartbeatRaw = await this.redis.get(
        CRAWLER_REDIS_KEYS.WORKER_HEARTBEAT,
      );
      const heartbeat = heartbeatRaw
        ? (JSON.parse(heartbeatRaw) as WorkerHeartbeatPayload)
        : null;
      const jobs = await this.crawlerRepo.findStaleRunningJobs();
      for (const job of jobs) {
        const ownsHeartbeat =
          heartbeat?.activeJobId === job.id &&
          heartbeat.activeAttemptId === job.activeAttemptId &&
          Date.now() - new Date(heartbeat.lastSeenAt).getTime() <
            CRAWLER_HEARTBEAT_CONFIG.TTL_SECONDS * 1000;
        if (ownsHeartbeat) continue;
        if (!job.activeAttemptId) continue;
        await this.crawlerRepo.updateJobProgress({
          jobId: job.id,
          attemptId: job.activeAttemptId,
          status: job.cancelRequestedAt
            ? CrawlJobStatus.CANCELLED
            : CrawlJobStatus.FAILED,
          lastError:
            'Worker disconnected. Khởi động lại worker rồi thử lại từ dữ liệu đã lưu.',
        });
      }
    } finally {
      this.reconciling = false;
    }
  }

  getOptions(): CrawlerOptionsResponseDto {
    return {
      provinces: CRAWLER_SUPPORTED_PROVINCES,
      topics: CRAWLER_SUPPORTED_TOPICS,
      limits: {
        defaultTotal: CRAWLER_LIMITS.DEFAULT_TOTAL,
        minTotal: CRAWLER_LIMITS.MIN_TOTAL,
        maxTotal: CRAWLER_LIMITS.MAX_TOTAL,
        batchSize: CRAWLER_LIMITS.BATCH_SIZE,
        recentLogsLimit: CRAWLER_LIMITS.RECENT_LOGS_LIMIT,
      },
    };
  }

  async getWorkerStatus(): Promise<WorkerStatusResponseDto> {
    try {
      const raw = await this.redis
        .get(CRAWLER_REDIS_KEYS.WORKER_HEARTBEAT)
        .catch(() => {
          throw new ServiceUnavailableException(
            'Không kết nối được Redis để kiểm tra worker.',
          );
        });
      if (!raw) {
        return {
          state: 'OFFLINE',
          isOnline: false,
          workerId: null,
          activeJobId: null,
          activeAttemptId: null,
          lastSeenAt: null,
          capabilities: null,
        };
      }

      const heartbeat = JSON.parse(raw) as WorkerHeartbeatPayload;
      const lastSeen = new Date(heartbeat.lastSeenAt).getTime();
      const elapsed = Date.now() - lastSeen;

      if (
        !Number.isFinite(lastSeen) ||
        elapsed < 0 ||
        elapsed > CRAWLER_HEARTBEAT_CONFIG.TTL_SECONDS * 1000
      ) {
        return {
          state: 'OFFLINE',
          isOnline: false,
          workerId: heartbeat.workerId,
          activeJobId: null,
          activeAttemptId: null,
          lastSeenAt: heartbeat.lastSeenAt,
          capabilities: heartbeat.capabilities,
        };
      }

      const state = heartbeat.activeJobId ? 'BUSY' : 'IDLE';

      return {
        state,
        isOnline: true,
        workerId: heartbeat.workerId,
        activeJobId: heartbeat.activeJobId,
        activeAttemptId: heartbeat.activeAttemptId,
        lastSeenAt: heartbeat.lastSeenAt,
        capabilities: heartbeat.capabilities,
      };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(
        `Failed to read crawler worker heartbeat: ${(error as Error).message}`,
      );
      return {
        state: 'OFFLINE',
        isOnline: false,
        workerId: null,
        activeJobId: null,
        activeAttemptId: null,
        lastSeenAt: null,
        capabilities: null,
      };
    }
  }

  private resolveBackendRoot(): string {
    const candidates = [
      process.cwd(),
      path.resolve(__dirname, '..', '..', '..'),
      path.resolve(__dirname, '..', '..', '..', '..'),
    ];
    for (const dir of candidates) {
      if (
        fs.existsSync(path.join(dir, 'src', 'modules', 'crawler', 'worker.ts'))
      ) {
        return dir;
      }
    }
    return process.cwd();
  }

  async startWorker(): Promise<{
    success: boolean;
    alreadyRunning?: boolean;
    message: string;
  }> {
    const currentStatus = await this.getWorkerStatus();
    if (currentStatus.isOnline) {
      return {
        success: true,
        alreadyRunning: true,
        message: 'Máy trạm Windows đang trực tuyến và sẵn sàng.',
      };
    }

    if (process.platform !== 'win32' || process.env.NODE_ENV === 'production') {
      throw new BadRequestException({
        code: 'LOCAL_WORKER_REQUIRED',
        message:
          'Backend đã deploy không thể bật máy cá nhân. Chạy npm run crawl:worker trong thư mục backend trên máy Windows, dùng chung DATABASE_URL và Redis public TLS với backend.',
      });
    }

    // 1. Kiểm tra Playwright đã được cài đặt chưa
    try {
      require.resolve('playwright');
    } catch {
      throw new BadRequestException({
        code: 'PLAYWRIGHT_NOT_INSTALLED',
        message:
          'Máy trạm chưa cài đặt Playwright. Vui lòng cài đặt Playwright (npm install playwright && npx playwright install) trước khi khởi động.',
      });
    }

    const backendRoot = this.resolveBackendRoot();
    const configPath = path.join(
      backendRoot,
      'src',
      'modules',
      'crawler',
      'config.js',
    );
    const workerTsPath = path.join(
      backendRoot,
      'src',
      'modules',
      'crawler',
      'worker.ts',
    );

    if (!fs.existsSync(configPath) || !fs.existsSync(workerTsPath)) {
      throw new ConflictException(
        'Không tìm thấy mã nguồn worker trên máy chủ để khởi chạy trực tiếp.',
      );
    }

    // 2. Kiểm tra trình duyệt Brave
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getBravePath } = require(configPath) as {
      getBravePath: () => string | null;
    };
    const bravePath = getBravePath();
    if (!bravePath) {
      throw new BadRequestException({
        code: 'BRAVE_NOT_FOUND',
        message:
          'Không tìm thấy trình duyệt Brave trên máy trạm. Vui lòng cài đặt Brave Browser hoặc kiểm tra lại.',
      });
    }

    // 3. Khởi chạy tiến trình worker độc lập (ghi log ra file tạm để tránh đầy pipe buffer sau unref)
    const args = [
      '-r',
      'ts-node/register',
      '-r',
      'tsconfig-paths/register',
      workerTsPath,
    ];
    const logPath = path.join(os.tmpdir(), 'tripgenie-crawler-worker.log');
    const logFd = fs.openSync(logPath, 'a');

    return new Promise((resolve, reject) => {
      let settled = false;

      const child = spawn(process.execPath, args, {
        cwd: backendRoot,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        fs.closeSync(logFd);
        reject(
          new ConflictException(
            `Không thể khởi động tiến trình worker: ${err.message}`,
          ),
        );
      });

      child.on('exit', (code) => {
        if (settled) return;
        settled = true;
        fs.closeSync(logFd);
        reject(
          new ConflictException(
            `Worker thoát sớm (mã ${code ?? 'unknown'}). Kiểm tra log trên máy Windows và kết nối Redis/Database.`,
          ),
        );
      });

      setTimeout(() => {
        if (settled) return;
        settled = true;
        fs.closeSync(logFd);
        child.unref();
        resolve({
          success: true,
          message:
            'Đã gửi lệnh khởi động máy trạm. Trạng thái sẽ chuyển sang Trực tuyến trong vài giây.',
        });
      }, 1500);
    });
  }

  async createJob(
    dto: CreateCrawlJobDto,
    userId: string,
  ): Promise<CrawlJobSummaryDto> {
    // 1. Idempotency Check
    if (dto.idempotencyKey) {
      const existing = await this.crawlerRepo.findActiveJobByIdempotency(
        dto.idempotencyKey,
        userId,
      );
      if (existing) {
        this.logger.log(`Idempotent request matched active job ${existing.id}`);
        return this.mapToJobSummary(existing);
      }
    }

    // 2. Validate Province & Area
    const provConfig = CRAWLER_SUPPORTED_PROVINCES.find(
      (p) => p.key === dto.province.toUpperCase(),
    );
    if (!provConfig) {
      throw new BadRequestException(
        `Tỉnh/thành "${dto.province}" chưa được hỗ trợ.`,
      );
    }
    const area = await this.crawlerRepo.findAreaBySlug(provConfig.slug);
    if (!area)
      throw new BadRequestException(
        'Chưa có dữ liệu tỉnh/thành trong database. Hãy nạp dữ liệu nền trước.',
      );

    const attemptId = randomUUID();

    // 3. Create CrawlJob in DB
    const job = await this.crawlerRepo.createJob({
      areaId: area.id,
      provider: CRAWLER_PROVIDER,
      targetTotal: dto.targetTotal,
      province: provConfig.key,
      topic: dto.topic,
      customQuery: dto.customQuery,
      headless: dto.headless !== false,
      createdBy: userId,
      activeAttemptId: attemptId,
      idempotencyKey: dto.idempotencyKey,
    });
    if (job.activeAttemptId !== attemptId && job.bullmqJobId)
      return this.mapToJobSummary(job);

    const payload: CrawlJobPayload = {
      jobId: job.id,
      attemptId: job.activeAttemptId!,
      province: provConfig.key,
      areaId: area.id,
      areaSlug: provConfig.slug,
      topic: dto.topic,
      targetTotal: dto.targetTotal,
      customQuery: dto.customQuery,
      headless: dto.headless !== false,
    };

    // 4. Enqueue into BullMQ with attempts = 1 (no auto-retry loops on failure)
    try {
      const bullJob = await this.crawlQueue.add(job.id, payload, {
        jobId: `${job.id}_${payload.attemptId}`,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false,
      });

      await this.crawlerRepo.setBullmqJobId(
        job.id,
        bullJob.id || job.id,
        payload.attemptId,
      );
    } catch (err) {
      this.logger.error(
        `Failed to enqueue job ${job.id} to BullMQ: ${(err as Error).message}`,
      );
      await this.crawlerRepo.updateJobProgress({
        jobId: job.id,
        attemptId: payload.attemptId,
        status: CrawlJobStatus.FAILED,
        lastError: `Không thể đẩy job vào hàng đợi: ${(err as Error).message}`,
      });
      throw new ConflictException(
        'Không thể đưa yêu cầu cào vào hàng đợi Redis. Vui lòng thử lại.',
      );
    }

    // 5. Broadcast SSE live event
    await this.adminEventsService.emit({
      type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
      payload: {
        jobId: job.id,
        status: CrawlJobStatus.PENDING,
        province: provConfig.name,
      },
      timestamp: new Date().toISOString(),
    });

    return this.mapToJobSummary(job);
  }

  async listJobs(query: QueryCrawlJobsDto) {
    const { items, total } = await this.crawlerRepo.listJobs(query);
    const summaries = await Promise.all(
      items.map((j) => this.mapToJobSummary(j)),
    );
    return {
      items: summaries,
      meta: this.buildPaginationMeta(total, query.page, query.limit),
    };
  }

  async getJobById(id: string): Promise<CrawlJobSummaryDto> {
    const job = await this.crawlerRepo.findById(id);
    if (!job) {
      throw new NotFoundException(`Không tìm thấy yêu cầu cào với ID: ${id}`);
    }
    return this.mapToJobSummary(job);
  }

  async cancelJob(
    id: string,
    _userId: string,
  ): Promise<{ success: boolean; message: string }> {
    const job = await this.crawlerRepo.findById(id);
    if (!job) {
      throw new NotFoundException(`Không tìm thấy yêu cầu cào với ID: ${id}`);
    }

    if (
      job.status === CrawlJobStatus.COMPLETED ||
      job.status === CrawlJobStatus.FAILED ||
      job.status === CrawlJobStatus.CANCELLED
    ) {
      throw new BadRequestException(
        `Không thể hủy job đã ở trạng thái ${job.status}`,
      );
    }

    let updatedJob: CrawlJob;
    if (job.status === CrawlJobStatus.PENDING) {
      updatedJob = await this.crawlerRepo.cancelPendingJob(id);
      // Try to remove from BullMQ queue
      if (job.bullmqJobId) {
        const bJob = await this.crawlQueue.getJob(job.bullmqJobId);
        if (bJob) await bJob.remove().catch(() => null);
      }
    } else {
      // If RUNNING, request cancel flag so worker terminates gracefully
      updatedJob = await this.crawlerRepo.setCancelRequested(id);
    }

    await this.adminEventsService.emit({
      type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
      payload: {
        jobId: id,
        status: updatedJob.status,
        cancelRequestedAt: updatedJob.cancelRequestedAt,
        requestedBy: _userId,
      },
      timestamp: new Date().toISOString(),
    });

    return {
      success: true,
      message: 'Đã gửi yêu cầu hủy thành công.',
    };
  }

  async retryJob(id: string, _userId: string): Promise<CrawlJobSummaryDto> {
    const job = await this.crawlerRepo.findById(id);
    if (!job) {
      throw new NotFoundException(`Không tìm thấy yêu cầu cào với ID: ${id}`);
    }

    if (
      job.status !== CrawlJobStatus.FAILED &&
      job.status !== CrawlJobStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Chỉ có thể thử lại các job đã thất bại hoặc bị hủy.',
      );
    }

    const params = (job.params || {}) as Record<string, unknown>;
    const provKey = typeof params.province === 'string' ? params.province : '';
    const provConfig = CRAWLER_SUPPORTED_PROVINCES.find(
      (p) => p.key === provKey,
    );
    if (!provConfig || !job.areaId)
      throw new BadRequestException('Job thiếu cấu hình tỉnh/thành hợp lệ.');
    const newAttemptId = randomUUID();
    const updatedJob = await this.crawlerRepo.assignNewAttempt(
      id,
      newAttemptId,
      job.activeAttemptId,
    );
    if (!updatedJob)
      throw new ConflictException(
        'Job đã được thay đổi hoặc thử lại bởi yêu cầu khác.',
      );

    const payload: CrawlJobPayload = {
      jobId: id,
      attemptId: newAttemptId,
      province: provKey,
      areaId: job.areaId,
      areaSlug: provConfig.slug,
      topic: CRAWLER_SUPPORTED_TOPICS.includes(params.topic as CrawlerTopic)
        ? (params.topic as CrawlerTopic)
        : 'ALL',
      targetTotal: updatedJob.totalItems || CRAWLER_LIMITS.DEFAULT_TOTAL,
      customQuery: (params.customQuery as string) || undefined,
      headless: params.headless !== false,
    };

    try {
      const bullJob = await this.crawlQueue.add(id, payload, {
        jobId: `${id}_${newAttemptId}`,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false,
      });
      await this.crawlerRepo.setBullmqJobId(id, bullJob.id || id, newAttemptId);
    } catch (error) {
      await this.crawlerRepo.updateJobProgress({
        jobId: id,
        attemptId: newAttemptId,
        status: CrawlJobStatus.FAILED,
        lastError: `Không thể đẩy lần thử lại vào hàng đợi: ${(error as Error).message}`,
      });
      throw new ConflictException(
        'Không thể đưa lần thử lại vào hàng đợi Redis. Vui lòng thử lại.',
      );
    }

    await this.adminEventsService.emit({
      type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
      payload: {
        jobId: id,
        status: CrawlJobStatus.PENDING,
        attemptId: newAttemptId,
        requestedBy: _userId,
      },
      timestamp: new Date().toISOString(),
    });

    return this.mapToJobSummary(updatedJob);
  }

  async getJobLogs(id: string): Promise<string[]> {
    const key = `${CRAWLER_REDIS_KEYS.JOB_LOGS_PREFIX}${id}`;
    const logs = await this.redis.lrange(
      key,
      -CRAWLER_LIMITS.RECENT_LOGS_LIMIT,
      -1,
    );
    return logs || [];
  }

  async listCandidates(jobId: string, query: QueryCandidatesDto) {
    const job = await this.crawlerRepo.findById(jobId);
    if (!job) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu cào với ID: ${jobId}`,
      );
    }
    const { items, total } = await this.crawlerRepo.listCandidates(
      jobId,
      query,
    );
    return {
      items,
      meta: this.buildPaginationMeta(total, query.page, query.limit),
    };
  }

  private buildPaginationMeta(total: number, page: number, limit: number) {
    const safeLimit = Math.max(1, limit);
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    return {
      total,
      page,
      limit: safeLimit,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  async reviewCandidates(
    jobId: string,
    dto: ReviewCandidatesDto,
    reviewerId: string,
  ) {
    const job = await this.crawlerRepo.findById(jobId);
    if (!job) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu cào với ID: ${jobId}`,
      );
    }

    const res = await this.crawlerRepo.reviewCandidates(
      jobId,
      dto.candidateIds,
      dto.reviewStatus,
      reviewerId,
      dto.applyToAllPending,
    );

    await this.adminEventsService.emit({
      type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
      payload: {
        jobId,
        action: 'REVIEW_CANDIDATES',
        status: dto.reviewStatus,
        count: res.count,
      },
      timestamp: new Date().toISOString(),
    });

    return {
      success: true,
      updatedCount: res.count,
      message: `Đã cập nhật trạng thái ${dto.reviewStatus} cho ${res.count} địa điểm.`,
    };
  }

  async importCandidates(jobId: string, dto: ImportCandidatesDto) {
    const job = await this.crawlerRepo.findById(jobId);
    if (!job) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu cào với ID: ${jobId}`,
      );
    }

    const { importedPlaceIds = [], ...summary } =
      await this.crawlerRepo.importApprovedCandidates(jobId, dto.candidateIds);

    await this.adminEventsService.emit({
      type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
      payload: {
        jobId,
        action: 'IMPORT_CANDIDATES',
        ...summary,
      },
      timestamp: new Date().toISOString(),
    });

    const enrichmentQueued =
      importedPlaceIds.length > 0 &&
      Boolean(this.placeEnrichmentService || this.placesService);

    if (enrichmentQueued) {
      this.enqueuePostImportEnrichment(
        jobId,
        job.areaId ?? undefined,
        importedPlaceIds,
      );
    }

    return {
      success: true,
      ...summary,
      enrichmentQueued,
      message: enrichmentQueued
        ? `Đã xử lý nhập: ${summary.imported} thành công, ${summary.duplicate} trùng, ${summary.error} lỗi. Đang tự động dịch đa ngôn ngữ và tạo vector ở nền.`
        : `Đã xử lý nhập: ${summary.imported} thành công, ${summary.duplicate} trùng, ${summary.error} lỗi.`,
    };
  }

  private enqueuePostImportEnrichment(
    jobId: string,
    areaId: number | undefined,
    placeIds: string[],
  ): void {
    this.enrichmentChain = this.enrichmentChain
      .catch(() => undefined)
      .then(() => this.runPostImportEnrichment(jobId, areaId, placeIds));
  }

  private async runPostImportEnrichment(
    jobId: string,
    areaId: number | undefined,
    placeIds: string[],
  ): Promise<void> {
    if (this.destroyed || placeIds.length === 0) return;

    let translationEnriched = 0;
    let tagsEnriched = 0;
    let embeddingsSynced = 0;

    if (this.placeEnrichmentService) {
      try {
        const translationRes =
          await this.placeEnrichmentService.enrichMissingTranslations({
            placeIds,
            limit: placeIds.length,
            areaId,
            syncEmbeddings: false,
          });
        translationEnriched = translationRes.enriched;
        this.logger.log(
          `[PostImport:${jobId}] Translations: enriched=${translationRes.enriched}, failed=${translationRes.failed}`,
        );
      } catch (err) {
        this.logger.warn(
          `[PostImport:${jobId}] Translation enrichment skipped/failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }

      if (this.destroyed) return;

      if (this.placeEnrichmentService.enrichMissingTags) {
        try {
          const tagsRes = await this.placeEnrichmentService.enrichMissingTags({
            placeIds,
            limit: placeIds.length,
            areaId,
            syncEmbeddings: false,
          });
          tagsEnriched = tagsRes.enriched;
          this.logger.log(
            `[PostImport:${jobId}] Tags: enriched=${tagsRes.enriched}, failed=${tagsRes.failed}`,
          );
        } catch (err) {
          this.logger.warn(
            `[PostImport:${jobId}] Tag enrichment skipped/failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    if (this.destroyed) return;

    if (this.placesService) {
      try {
        const embeddingRes = await this.placesService.syncEmbeddings({
          placeIds,
          limit: placeIds.length,
          areaId,
        });
        embeddingsSynced = embeddingRes.succeeded;
        this.logger.log(
          `[PostImport:${jobId}] Embeddings: succeeded=${embeddingRes.succeeded}, failed=${embeddingRes.failed}`,
        );
      } catch (err) {
        this.logger.warn(
          `[PostImport:${jobId}] Embedding sync failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (this.destroyed) return;

    try {
      await this.adminEventsService.emit({
        type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
        payload: {
          jobId,
          action: 'POST_IMPORT_ENRICHED',
          placeCount: placeIds.length,
          translationEnriched,
          tagsEnriched,
          embeddingsSynced,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      this.logger.warn(
        `[PostImport:${jobId}] Failed to emit completion SSE event: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async mapToJobSummary(
    job: CrawlJob & {
      area?: { name: string } | null;
      creator?: { id: string; fullName: string; email: string | null } | null;
    },
  ): Promise<CrawlJobSummaryDto> {
    const counts = await this.crawlerRepo.getCandidateCountsByJob(job.id);
    const params = (job.params || {}) as Record<string, unknown>;

    return {
      id: job.id,
      jobType: job.jobType,
      status: job.status,
      provider: job.provider,
      province:
        typeof params.province === 'string'
          ? params.province
          : job.area?.name || '',
      areaId: job.areaId,
      areaName: job.area?.name || null,
      targetTotal: job.totalItems || 0,
      collectedCount: counts.collected,
      pendingReviewCount: counts.pendingReview,
      approvedCount: counts.approved,
      rejectedCount: counts.rejected,
      importedCount: counts.imported,
      lastError: job.lastError,
      activeAttemptId: job.activeAttemptId,
      cancelRequestedAt: job.cancelRequestedAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      createdAt: job.createdAt,
      creator: job.creator
        ? {
            id: job.creator.id,
            fullName: job.creator.fullName,
            email: job.creator.email,
          }
        : null,
    };
  }
}

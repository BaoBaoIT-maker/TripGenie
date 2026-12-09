/* Jest inspects mocked methods without invoking them. */
/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment */
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { CrawlJobStatus } from '@prisma/client';
import { AdminCrawlerService } from './admin-crawler.service';
import { CrawlerRepository, CreateJobRecordParams } from './crawler.repository';
import { REDIS_CLIENT_TOKEN } from '../../database/redis.module';
import { AdminEventsService } from '../admin/events/admin-events.service';
import { PlaceEnrichmentService } from '../places/services/place-enrichment.service';
import { PlacesService } from '../places/places.service';
import { CRAWLER_QUEUE_NAME, CRAWLER_REDIS_KEYS } from './crawler.constants';

describe('AdminCrawlerService', () => {
  let service: AdminCrawlerService;
  let crawlerRepo: jest.Mocked<CrawlerRepository>;
  let crawlQueue: {
    add: jest.Mock;
    getJob: jest.Mock;
  };
  let redis: {
    get: jest.Mock;
    lrange: jest.Mock;
  };
  let adminEventsService: {
    emit: jest.Mock;
  };
  let placeEnrichmentService: {
    enrichMissingTranslations: jest.Mock;
    enrichMissingTags: jest.Mock;
  };
  let placesService: {
    syncEmbeddings: jest.Mock;
  };

  const mockJob = {
    id: 'job-uuid-1',
    jobType: 'REGION_CRAWL' as const,
    status: CrawlJobStatus.PENDING,
    provider: 'GOOGLE_PLACES',
    areaId: 5,
    totalItems: 200,
    processedItems: 0,
    insertedCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    activeAttemptId: 'attempt-uuid-1',
    params: {
      province: 'DANANG',
      topic: 'ALL',
      targetTotal: 200,
      headless: true,
      idempotencyKey: 'idem-key-1',
    },
    checkpoint: {},
    scheduledAt: new Date(),
    startedAt: null,
    completedAt: null,
    cancelRequestedAt: null,
    lastError: null,
    retryCount: 0,
    maxRetries: 3,
    bullmqJobId: 'job-uuid-1',
    createdBy: 'user-uuid-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    area: { id: 5, name: 'Đà Nẵng', slug: 'da-nang' },
    creator: {
      id: 'user-uuid-1',
      fullName: 'Admin User',
      email: 'admin@tripgenie.vn',
    },
    _count: { candidates: 0 },
  };

  const mockCandidateCounts = {
    collected: 10,
    pendingReview: 8,
    approved: 2,
    rejected: 0,
    imported: 0,
    duplicate: 0,
    error: 0,
  };

  beforeEach(async () => {
    crawlerRepo = {
      findActiveJobByIdempotency: jest.fn(),
      findAreaBySlug: jest.fn().mockResolvedValue({ id: 42, slug: 'da-nang' }),
      createJob: jest.fn().mockImplementation((params: CreateJobRecordParams) =>
        Promise.resolve({
          ...mockJob,
          activeAttemptId: params.activeAttemptId,
          bullmqJobId: null,
        }),
      ),
      setBullmqJobId: jest.fn().mockResolvedValue(mockJob),
      findById: jest.fn(),
      listJobs: jest.fn().mockResolvedValue({ items: [mockJob], total: 1 }),
      getCandidateCountsByJob: jest.fn().mockResolvedValue(mockCandidateCounts),
      setCancelRequested: jest.fn().mockResolvedValue(mockJob),
      cancelPendingJob: jest
        .fn()
        .mockResolvedValue({ ...mockJob, status: CrawlJobStatus.CANCELLED }),
      assignNewAttempt: jest
        .fn()
        .mockResolvedValue({ ...mockJob, activeAttemptId: 'new-attempt-2' }),
      updateJobProgress: jest.fn().mockResolvedValue(mockJob),
      upsertCandidateBatch: jest.fn().mockResolvedValue(1),
      verifyAttemptOwnership: jest.fn().mockResolvedValue(true),
      findStaleRunningJobs: jest.fn().mockResolvedValue([]),
      importApprovedCandidates: jest.fn().mockResolvedValue({
        totalProcessed: 0,
        imported: 0,
        duplicate: 0,
        error: 0,
        importedPlaceIds: [],
      }),
    } as unknown as jest.Mocked<CrawlerRepository>;

    crawlQueue = {
      add: jest.fn().mockResolvedValue({ id: 'bull-job-1' }),
      getJob: jest
        .fn()
        .mockResolvedValue({ remove: jest.fn().mockResolvedValue(true) }),
    };

    redis = {
      get: jest.fn(),
      lrange: jest
        .fn()
        .mockResolvedValue(['[LOG] Started crawler', '[LOG] Processing...']),
    };

    adminEventsService = {
      emit: jest.fn().mockResolvedValue(true),
    };

    placeEnrichmentService = {
      enrichMissingTranslations: jest.fn().mockResolvedValue({
        processed: 2,
        enriched: 2,
        skipped: 0,
        failed: 0,
      }),
      enrichMissingTags: jest.fn().mockResolvedValue({
        processed: 2,
        enriched: 2,
        skipped: 0,
        failed: 0,
      }),
    };

    placesService = {
      syncEmbeddings: jest.fn().mockResolvedValue({
        processed: 2,
        succeeded: 2,
        failed: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminCrawlerService,
        { provide: CrawlerRepository, useValue: crawlerRepo },
        { provide: getQueueToken(CRAWLER_QUEUE_NAME), useValue: crawlQueue },
        { provide: REDIS_CLIENT_TOKEN, useValue: redis },
        { provide: AdminEventsService, useValue: adminEventsService },
        { provide: PlaceEnrichmentService, useValue: placeEnrichmentService },
        { provide: PlacesService, useValue: placesService },
      ],
    }).compile();

    service = module.get<AdminCrawlerService>(AdminCrawlerService);
  });

  describe('getOptions', () => {
    it('returns supported provinces, topics and limits', () => {
      const options = service.getOptions();
      expect(options.provinces.length).toBeGreaterThan(0);
      expect(options.provinces.map((p) => p.key)).toContain('DANANG');
      expect(options.topics).toContain('ALL');
      expect(options.limits.defaultTotal).toBe(200);
      expect(options.limits.maxTotal).toBe(1000);
    });
  });

  it('instructs a deployed backend to start the Windows worker manually', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(service.startWorker()).rejects.toThrow(
        'Backend đã deploy không thể bật máy cá nhân',
      );
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('fails a disconnected active attempt so an admin can retry it', async () => {
    crawlerRepo.findStaleRunningJobs.mockResolvedValueOnce([
      { ...mockJob, status: CrawlJobStatus.RUNNING },
    ] as never);
    await service.reconcileJobs();
    expect(crawlerRepo.updateJobProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: mockJob.id,
        attemptId: mockJob.activeAttemptId,
        status: CrawlJobStatus.FAILED,
      }),
    );
  });

  it('does not fail jobs merely because Redis cannot be read', async () => {
    redis.get.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(service.reconcileJobs()).rejects.toThrow('Redis unavailable');
    expect(crawlerRepo.updateJobProgress).not.toHaveBeenCalled();
  });

  describe('getWorkerStatus', () => {
    it('reports a Redis error instead of pretending the worker is offline', async () => {
      redis.get.mockRejectedValueOnce(new Error('Redis unavailable'));
      await expect(service.getWorkerStatus()).rejects.toThrow(
        'Không kết nối được Redis',
      );
    });
    it('returns OFFLINE when no heartbeat exists in Redis', async () => {
      redis.get.mockResolvedValueOnce(null);
      const status = await service.getWorkerStatus();
      expect(status.state).toBe('OFFLINE');
      expect(status.isOnline).toBe(false);
      expect(status.workerId).toBeNull();
    });

    it('returns IDLE when worker heartbeat is fresh and no active job', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          workerId: 'windows-node-1',
          activeJobId: null,
          activeAttemptId: null,
          lastSeenAt: new Date().toISOString(),
          capabilities: {
            browser: 'Brave',
            os: 'Windows_NT',
            supportedProvinces: ['DANANG'],
          },
        }),
      );

      const status = await service.getWorkerStatus();
      expect(status.state).toBe('IDLE');
      expect(status.isOnline).toBe(true);
      expect(status.workerId).toBe('windows-node-1');
    });

    it('returns BUSY when worker heartbeat is fresh and has an active job', async () => {
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          workerId: 'windows-node-1',
          activeJobId: 'job-uuid-1',
          activeAttemptId: 'attempt-uuid-1',
          lastSeenAt: new Date().toISOString(),
          capabilities: {
            browser: 'Brave',
            os: 'Windows_NT',
            supportedProvinces: ['DANANG'],
          },
        }),
      );

      const status = await service.getWorkerStatus();
      expect(status.state).toBe('BUSY');
      expect(status.isOnline).toBe(true);
      expect(status.activeJobId).toBe('job-uuid-1');
    });

    it('returns OFFLINE when heartbeat is older than TTL threshold', async () => {
      const staleDate = new Date(Date.now() - 45_000).toISOString();
      redis.get.mockResolvedValueOnce(
        JSON.stringify({
          workerId: 'windows-node-1',
          activeJobId: null,
          activeAttemptId: null,
          lastSeenAt: staleDate,
          capabilities: {
            browser: 'Brave',
            os: 'Windows_NT',
            supportedProvinces: ['DANANG'],
          },
        }),
      );

      const status = await service.getWorkerStatus();
      expect(status.state).toBe('OFFLINE');
      expect(status.isOnline).toBe(false);
    });
  });

  describe('createJob', () => {
    it('creates job and enqueues to BullMQ with attempts = 1', async () => {
      const result = await service.createJob(
        {
          province: 'DANANG',
          topic: 'ALL',
          targetTotal: 200,
          headless: true,
        },
        'user-uuid-1',
      );

      expect(crawlerRepo.createJob).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 42,
          provider: 'google_maps',
          targetTotal: 200,
          province: 'DANANG',
        }),
      );
      expect(crawlQueue.add).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          jobId: 'job-uuid-1',
          province: 'DANANG',
          targetTotal: 200,
        }),
        expect.objectContaining({ attempts: 1 }),
      );
      expect(crawlerRepo.setBullmqJobId).toHaveBeenCalledWith(
        'job-uuid-1',
        'bull-job-1',
        expect.any(String),
      );
      expect(adminEventsService.emit).toHaveBeenCalled();
      expect(result.id).toBe('job-uuid-1');
      expect(result.collectedCount).toBe(10);
    });

    it('returns existing job if idempotencyKey matches an active job', async () => {
      crawlerRepo.findActiveJobByIdempotency.mockResolvedValueOnce(
        mockJob as never,
      );

      const result = await service.createJob(
        {
          province: 'DANANG',
          topic: 'ALL',
          targetTotal: 200,
          headless: true,
          idempotencyKey: 'idem-key-1',
        },
        'user-uuid-1',
      );

      expect(crawlerRepo.createJob).not.toHaveBeenCalled();
      expect(crawlQueue.add).not.toHaveBeenCalled();
      expect(result.id).toBe('job-uuid-1');
    });

    it('throws BadRequestException when province is not supported', async () => {
      await expect(
        service.createJob(
          {
            province: 'UNKNOWN_PROVINCE',
            topic: 'ALL',
            targetTotal: 100,
            headless: true,
          },
          'user-uuid-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('marks job FAILED and throws ConflictException if queue add fails', async () => {
      crawlQueue.add.mockRejectedValueOnce(new Error('Redis connection lost'));

      await expect(
        service.createJob(
          {
            province: 'DANANG',
            topic: 'ALL',
            targetTotal: 100,
            headless: true,
          },
          'user-uuid-1',
        ),
      ).rejects.toThrow(ConflictException);

      expect(crawlerRepo.updateJobProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: 'job-uuid-1',
          status: CrawlJobStatus.FAILED,
        }),
      );
    });
  });

  describe('getJobById', () => {
    it('throws NotFoundException when job does not exist', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(null);
      await expect(service.getJobById('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns mapped job summary when found', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(mockJob as never);
      const res = await service.getJobById('job-uuid-1');
      expect(res.id).toBe('job-uuid-1');
      expect(res.province).toBe('DANANG');
      expect(res.collectedCount).toBe(10);
      expect(res.pendingReviewCount).toBe(8);
      expect(res.approvedCount).toBe(2);
    });
  });

  describe('cancelJob', () => {
    it('throws NotFoundException when job is not found', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(null);
      await expect(service.cancelJob('non-existent', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when job is already completed or failed', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.COMPLETED,
      } as never);

      await expect(service.cancelJob('job-uuid-1', 'user-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('cancels pending job and removes from BullMQ queue', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.PENDING,
      } as never);

      const res = await service.cancelJob('job-uuid-1', 'user-1');
      expect(crawlerRepo.cancelPendingJob).toHaveBeenCalledWith('job-uuid-1');
      expect(crawlQueue.getJob).toHaveBeenCalledWith('job-uuid-1');
      expect(res.success).toBe(true);
    });

    it('sets cancelRequestedAt flag when job is RUNNING', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.RUNNING,
      } as never);

      const res = await service.cancelJob('job-uuid-1', 'user-1');
      expect(crawlerRepo.setCancelRequested).toHaveBeenCalledWith('job-uuid-1');
      expect(res.success).toBe(true);
    });
  });

  describe('retryJob', () => {
    it('marks the new attempt FAILED when Redis refuses a retry', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.FAILED,
      } as never);
      crawlQueue.add.mockRejectedValueOnce(new Error('Redis unavailable'));
      await expect(service.retryJob(mockJob.id, 'user-1')).rejects.toThrow(
        ConflictException,
      );
      expect(crawlerRepo.updateJobProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: mockJob.id,
          status: CrawlJobStatus.FAILED,
        }),
      );
    });

    it('rejects a competing retry that no longer owns the previous attempt', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.FAILED,
      } as never);
      crawlerRepo.assignNewAttempt.mockResolvedValueOnce(null);
      await expect(service.retryJob(mockJob.id, 'user-1')).rejects.toThrow(
        ConflictException,
      );
      expect(crawlQueue.add).not.toHaveBeenCalled();
    });
    it('throws NotFoundException when job is not found', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(null);
      await expect(service.retryJob('non-existent', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException if job is not FAILED or CANCELLED', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.RUNNING,
      } as never);

      await expect(service.retryJob('job-uuid-1', 'user-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('assigns new attempt ID and re-enqueues into BullMQ with attempts = 1', async () => {
      crawlerRepo.findById.mockResolvedValueOnce({
        ...mockJob,
        status: CrawlJobStatus.FAILED,
      } as never);

      const res = await service.retryJob('job-uuid-1', 'user-1');
      expect(crawlerRepo.assignNewAttempt).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.any(String),
        mockJob.activeAttemptId,
      );
      expect(crawlQueue.add).toHaveBeenCalledWith(
        'job-uuid-1',
        expect.objectContaining({
          jobId: 'job-uuid-1',
          attemptId: expect.any(String),
        }),
        expect.objectContaining({ attempts: 1 }),
      );
      expect(res.id).toBe('job-uuid-1');
    });
  });

  describe('getJobLogs', () => {
    it('retrieves recent logs from Redis list', async () => {
      const logs = await service.getJobLogs('job-uuid-1');
      expect(redis.lrange).toHaveBeenCalledWith(
        `${CRAWLER_REDIS_KEYS.JOB_LOGS_PREFIX}job-uuid-1`,
        -200,
        -1,
      );
      expect(logs.length).toBe(2);
      expect(logs[0]).toBe('[LOG] Started crawler');
    });
  });

  describe('importCandidates', () => {
    const flushAsyncChain = async () => {
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    it('queues translation enrichment before embedding sync for newly imported place IDs', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(mockJob as never);
      crawlerRepo.importApprovedCandidates.mockResolvedValueOnce({
        totalProcessed: 2,
        imported: 2,
        duplicate: 0,
        error: 0,
        importedPlaceIds: ['place-uuid-1', 'place-uuid-2'],
      });

      const callOrder: string[] = [];
      placeEnrichmentService.enrichMissingTranslations.mockImplementation(
        () => {
          callOrder.push('translate');
          return Promise.resolve({
            processed: 2,
            enriched: 2,
            skipped: 0,
            failed: 0,
          });
        },
      );
      placeEnrichmentService.enrichMissingTags.mockImplementation(() => {
        callOrder.push('tags');
        return Promise.resolve({
          processed: 2,
          enriched: 2,
          skipped: 0,
          failed: 0,
        });
      });
      placesService.syncEmbeddings.mockImplementation(() => {
        callOrder.push('embed');
        return Promise.resolve({ processed: 2, succeeded: 2, failed: 0 });
      });

      const res = await service.importCandidates('job-uuid-1', {});
      expect(res.success).toBe(true);
      expect(res.enrichmentQueued).toBe(true);
      expect(res.imported).toBe(2);

      await flushAsyncChain();

      expect(callOrder).toEqual(['translate', 'tags', 'embed']);
      expect(
        placeEnrichmentService.enrichMissingTranslations,
      ).toHaveBeenCalledWith({
        placeIds: ['place-uuid-1', 'place-uuid-2'],
        limit: 2,
        areaId: 5,
        syncEmbeddings: false,
      });
      expect(placeEnrichmentService.enrichMissingTags).toHaveBeenCalledWith({
        placeIds: ['place-uuid-1', 'place-uuid-2'],
        limit: 2,
        areaId: 5,
        syncEmbeddings: false,
      });
      expect(placesService.syncEmbeddings).toHaveBeenCalledWith({
        placeIds: ['place-uuid-1', 'place-uuid-2'],
        limit: 2,
        areaId: 5,
      });
      expect(adminEventsService.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            jobId: 'job-uuid-1',
            action: 'POST_IMPORT_ENRICHED',
            placeCount: 2,
            translationEnriched: 2,
            tagsEnriched: 2,
            embeddingsSynced: 2,
          }),
        }),
      );
    });

    it('still syncs embeddings if translation enrichment throws', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(mockJob as never);
      crawlerRepo.importApprovedCandidates.mockResolvedValueOnce({
        totalProcessed: 1,
        imported: 1,
        duplicate: 0,
        error: 0,
        importedPlaceIds: ['place-uuid-9'],
      });
      placeEnrichmentService.enrichMissingTranslations.mockRejectedValueOnce(
        new Error('GEMINI_API_KEY missing'),
      );

      const res = await service.importCandidates('job-uuid-1', {});
      expect(res.success).toBe(true);
      expect(res.enrichmentQueued).toBe(true);

      await flushAsyncChain();

      expect(placesService.syncEmbeddings).toHaveBeenCalledWith({
        placeIds: ['place-uuid-9'],
        limit: 1,
        areaId: 5,
      });
    });

    it('skips enrichment when zero new places are imported', async () => {
      crawlerRepo.findById.mockResolvedValueOnce(mockJob as never);
      crawlerRepo.importApprovedCandidates.mockResolvedValueOnce({
        totalProcessed: 3,
        imported: 0,
        duplicate: 3,
        error: 0,
        importedPlaceIds: [],
      });

      const res = await service.importCandidates('job-uuid-1', {});
      expect(res.success).toBe(true);
      expect(res.enrichmentQueued).toBe(false);

      await flushAsyncChain();

      expect(
        placeEnrichmentService.enrichMissingTranslations,
      ).not.toHaveBeenCalled();
      expect(placesService.syncEmbeddings).not.toHaveBeenCalled();
    });
  });
});

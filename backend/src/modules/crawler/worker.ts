import * as os from 'node:os';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { CrawlJobStatus } from '@prisma/client';
import { WorkerModule } from './worker.module';
import { CrawlerRepository, CandidateBatchItem } from './crawler.repository';
import { REDIS_CLIENT_TOKEN } from '../../database/redis.module';
import {
  CRAWLER_QUEUE_NAME,
  CRAWLER_REDIS_KEYS,
  CRAWLER_HEARTBEAT_CONFIG,
  CRAWLER_LIMITS,
  CrawlJobPayload,
  CRAWLER_SUPPORTED_PROVINCES,
  WorkerHeartbeatPayload,
} from './crawler.constants';
import {
  ADMIN_EVENTS_CONFIG,
  AdminLiveEventType,
} from '../admin/events/admin-events.constants';

// Require crawler.js và config.js
import { startCrawler } from './crawler';
import { getBravePath } from './config';

const logger = new Logger('CrawlerWorker');

async function bootstrap() {
  logger.log('🚀 Đang khởi động Crawler Worker trên máy Windows...');

  // 1. Kiểm tra Brave Browser
  const bravePath = getBravePath();
  if (!bravePath) {
    logger.error(
      '❌ Không tìm thấy trình duyệt Brave trên máy! Vui lòng cài đặt Brave để chạy crawler.',
    );
    process.exit(1);
  }
  logger.log(`🌐 Tìm thấy trình duyệt Brave tại: ${bravePath}`);

  // 2. Khởi tạo Nest context độc lập
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['log', 'warn', 'error'],
  });

  const crawlerRepo = app.get(CrawlerRepository);
  const redis = app.get<Redis>(REDIS_CLIENT_TOKEN);

  const workerId = `windows-worker-${os.hostname()}-${process.pid}`;
  let currentActiveJobId: string | null = null;
  let currentActiveAttemptId: string | null = null;
  let stopping = false;
  let leaseLost = false;

  const makeHeartbeat = (): WorkerHeartbeatPayload => ({
    workerId,
    activeJobId: currentActiveJobId,
    activeAttemptId: currentActiveAttemptId,
    lastSeenAt: new Date().toISOString(),
    capabilities: {
      browser: 'Brave',
      os: os.platform(),
      supportedProvinces: CRAWLER_SUPPORTED_PROVINCES.map((p) => p.key),
    },
  });
  const acquired = await redis.set(
    CRAWLER_REDIS_KEYS.WORKER_HEARTBEAT,
    JSON.stringify(makeHeartbeat()),
    'EX',
    CRAWLER_HEARTBEAT_CONFIG.TTL_SECONDS,
    'NX',
  );
  if (!acquired) {
    await app.close();
    throw new Error(
      'Một worker khác đang trực tuyến. Chỉ chạy một worker cho hàng đợi này.',
    );
  }

  // 3. Quản lý Heartbeat
  const sendHeartbeat = async () => {
    try {
      const renewed = await redis.eval(
        `
        local raw = redis.call('GET', KEYS[1])
        if raw and cjson.decode(raw).workerId == ARGV[1] then
          redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
          return 1
        end
        return 0`,
        1,
        CRAWLER_REDIS_KEYS.WORKER_HEARTBEAT,
        workerId,
        JSON.stringify(makeHeartbeat()),
        CRAWLER_HEARTBEAT_CONFIG.TTL_SECONDS,
      );
      if (renewed !== 1) leaseLost = true;
    } catch (cause: unknown) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      leaseLost = true;
      logger.warn(`Lỗi khi gửi heartbeat lên Redis: ${err.message}`);
    }
  };

  // Gửi heartbeat đầu tiên và lên lịch định kỳ
  await sendHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void sendHeartbeat()
      .then(() => {
        if (leaseLost) return bullWorker.pause(true);
      })
      .catch((err: Error) => logger.error(err.message));
  }, CRAWLER_HEARTBEAT_CONFIG.INTERVAL_MS);

  const publishJobUpdate = async (jobId: string) => {
    const job = await crawlerRepo.findById(jobId);
    if (!job) return;
    await redis.publish(
      ADMIN_EVENTS_CONFIG.REDIS_CHANNEL,
      JSON.stringify({
        type: AdminLiveEventType.CRAWLER_JOB_UPDATED,
        payload: { jobId, status: job.status, attemptId: job.activeAttemptId },
        timestamp: new Date().toISOString(),
      }),
    );
  };

  // 4. Helper đẩy logs lên Redis
  const appendJobLog = async (jobId: string, line: string) => {
    try {
      const key = `${CRAWLER_REDIS_KEYS.JOB_LOGS_PREFIX}${jobId}`;
      const logLine = `[${new Date().toLocaleTimeString('vi-VN')}] ${line}`;
      await redis.rpush(key, logLine);
      await redis.ltrim(key, -CRAWLER_LIMITS.RECENT_LOGS_LIMIT, -1);
      await redis.expire(key, CRAWLER_LIMITS.LOG_TTL_SECONDS);
    } catch {
      // bỏ qua lỗi redis log tạm
    }
  };

  // 5. Khởi tạo BullMQ Worker
  const bullWorker = new Worker<CrawlJobPayload>(
    CRAWLER_QUEUE_NAME,
    async (job: Job<CrawlJobPayload>) => {
      const {
        jobId,
        attemptId,
        province,
        topic,
        targetTotal,
        customQuery,
        headless,
      } = job.data;

      logger.log(`📥 Nhận job ${jobId} (Attempt: ${attemptId})`);

      // Kiểm tra xem attempt còn hợp lệ không
      const isOwner = await crawlerRepo.verifyAttemptOwnership(
        jobId,
        attemptId,
      );
      if (!isOwner) {
        logger.warn(
          `Job ${jobId} (attempt: ${attemptId}) không còn hợp lệ hoặc đã bị hủy. Bỏ qua.`,
        );
        return;
      }

      currentActiveJobId = jobId;
      currentActiveAttemptId = attemptId;
      await sendHeartbeat();

      await crawlerRepo.updateJobProgress({
        jobId,
        attemptId,
        status: CrawlJobStatus.RUNNING,
      });

      await appendJobLog(
        jobId,
        `Worker nhận job. Bắt đầu cào dữ liệu cho tỉnh ${province}...`,
      );

      let cancelTriggered = false;

      try {
        if (leaseLost || stopping)
          throw new Error('Worker không còn quyền xử lý hàng đợi.');
        const previousCandidates = await crawlerRepo.getSavedCandidates(jobId);
        const result = await startCrawler({
          province,
          topic: topic === 'ALL' ? undefined : topic,
          targetTotal,
          query: customQuery,
          headless,
          isWorker: true,
          previousCandidates,
          onLog: async (line: string) => {
            await appendJobLog(jobId, line);
          },
          isCancelRequested: async () => {
            if (leaseLost || stopping)
              throw new Error(
                'Worker đang dừng hoặc mất kết nối Redis. Hãy thử lại từ dữ liệu đã lưu.',
              );
            const valid = await crawlerRepo.verifyAttemptOwnership(
              jobId,
              attemptId,
            );
            if (!valid) {
              cancelTriggered = true;
              return true;
            }
            return false;
          },
          onCandidateBatch: async (batch: CandidateBatchItem[]) => {
            if (batch.length === 0) return;
            const saved = await crawlerRepo.upsertCandidateBatch(
              jobId,
              attemptId,
              batch,
            );
            if (saved !== batch.length)
              throw new Error(
                'Lần chạy đã bị hủy hoặc không còn quyền lưu dữ liệu.',
              );
          },
          onProgress: async (progress: {
            processed: number;
            target: number;
            currentQuery?: string;
          }) => {
            await crawlerRepo.updateJobProgress({
              jobId,
              attemptId,
              status: CrawlJobStatus.RUNNING,
              processedCount: progress.processed,
              checkpoint: {
                currentQuery: progress.currentQuery || '',
                processedItems: progress.processed,
                targetTotal: progress.target,
              },
            });
            await publishJobUpdate(jobId);
          },
        });

        if (
          !cancelTriggered &&
          (await crawlerRepo.verifyAttemptOwnership(jobId, attemptId)) === false
        )
          cancelTriggered = true;
        if (!cancelTriggered && previousCandidates.length + result.count === 0)
          throw new Error(
            'Không thu thập được địa điểm nào. Kiểm tra trình duyệt và truy vấn rồi thử lại.',
          );

        if (cancelTriggered) {
          logger.warn(`Job ${jobId} bị hủy trong quá trình xử lý.`);
          await crawlerRepo.updateJobProgress({
            jobId,
            attemptId,
            status: CrawlJobStatus.CANCELLED,
            lastError: 'Job hủy theo yêu cầu của quản trị viên.',
          });
          await appendJobLog(jobId, '⏹️ Job đã bị hủy theo yêu cầu.');
        } else {
          logger.log(`🎉 Job ${jobId} hoàn thành thành công!`);
          const completed = await crawlerRepo.updateJobProgress({
            jobId,
            attemptId,
            status: CrawlJobStatus.COMPLETED,
          });
          if (!completed) {
            await crawlerRepo.updateJobProgress({
              jobId,
              attemptId,
              status: CrawlJobStatus.CANCELLED,
            });
          }
          await appendJobLog(
            jobId,
            completed
              ? 'Thu thập dữ liệu hoàn tất!'
              : 'Lần chạy đã bị hủy hoặc thay thế.',
          );
        }
      } catch (cause: unknown) {
        const err = cause instanceof Error ? cause : new Error(String(cause));
        logger.error(
          `❌ Lỗi khi thực thi job ${jobId}: ${err.message}`,
          err.stack,
        );
        const currentJob = await crawlerRepo.findById(jobId);
        await crawlerRepo.updateJobProgress({
          jobId,
          attemptId,
          status: currentJob?.cancelRequestedAt
            ? CrawlJobStatus.CANCELLED
            : CrawlJobStatus.FAILED,
          lastError: err.message,
        });
        await appendJobLog(jobId, `❌ Lỗi: ${err.message}`);
        throw err;
      } finally {
        currentActiveJobId = null;
        currentActiveAttemptId = null;
        await sendHeartbeat();
        await publishJobUpdate(jobId).catch((err: Error) =>
          logger.warn(err.message),
        );
      }
    },
    {
      connection: redis.duplicate({ maxRetriesPerRequest: null }),
      concurrency: 1,
      maxStalledCount: 0,
    },
  );

  bullWorker.on('completed', (job) => {
    logger.log(`✅ BullMQ Job ${job.id} đã hoàn tất.`);
  });

  bullWorker.on('failed', (job, err) => {
    logger.error(`❌ BullMQ Job ${job?.id} thất bại: ${err.message}`);
  });
  bullWorker.on('error', (err) => logger.error(`BullMQ: ${err.message}`));

  await bullWorker.waitUntilReady();

  logger.log('✅ Crawler Worker đã sẵn sàng lắng nghe jobs từ queue!');

  // 6. Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.log(`Nhận tín hiệu ${signal}. Đang đóng Worker an toàn...`);
    if (stopping) return;
    stopping = true;
    try {
      await bullWorker.close();
      clearInterval(heartbeatTimer);
      await redis.eval(
        `local raw = redis.call('GET', KEYS[1])
        if raw and cjson.decode(raw).workerId == ARGV[1] then return redis.call('DEL', KEYS[1]) end
        return 0`,
        1,
        CRAWLER_REDIS_KEYS.WORKER_HEARTBEAT,
        workerId,
      );
      await app.close();
      logger.log('👋 Worker đã dừng an toàn.');
      process.exit(0);
    } catch (cause: unknown) {
      const err = cause instanceof Error ? cause : new Error(String(cause));
      logger.error(`Lỗi khi dừng worker: ${err.message}`);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

bootstrap().catch((err: Error) => {
  logger.error(`Khởi động worker thất bại: ${err.message}`, err.stack);
  process.exit(1);
});

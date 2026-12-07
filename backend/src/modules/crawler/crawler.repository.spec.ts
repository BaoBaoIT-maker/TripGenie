/* Jest asymmetric matchers are intentionally loosely typed. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { CrawlJobStatus } from '@prisma/client';
import { CrawlerRepository } from './crawler.repository';
import { PrismaService } from '../../database/prisma.service';

describe('CrawlerRepository attempt fencing', () => {
  const prisma = {
    crawlJob: {
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const repo = new CrawlerRepository(prisma as unknown as PrismaService);

  beforeEach(() => jest.resetAllMocks());

  it('does not resurrect a failed attempt', async () => {
    prisma.crawlJob.findUnique.mockResolvedValue({
      activeAttemptId: 'old',
      status: CrawlJobStatus.FAILED,
      cancelRequestedAt: null,
    });
    expect(await repo.verifyAttemptOwnership('job', 'old')).toBe(false);
  });

  it('finalizes cancellation despite the cancellation flag', async () => {
    const job = {
      id: 'job',
      activeAttemptId: 'attempt',
      status: CrawlJobStatus.RUNNING,
      cancelRequestedAt: new Date(),
    };
    prisma.crawlJob.findUnique.mockResolvedValue(job);
    prisma.crawlJob.updateMany.mockResolvedValue({ count: 1 });
    const result = await repo.updateJobProgress({
      jobId: 'job',
      attemptId: 'attempt',
      status: CrawlJobStatus.CANCELLED,
    });
    expect(result).not.toBeNull();
    expect(prisma.crawlJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'job',
          activeAttemptId: 'attempt',
        }),
        data: expect.objectContaining({ status: CrawlJobStatus.CANCELLED }),
      }),
    );
  });

  it('rejects progress if ownership changed before the database write', async () => {
    prisma.crawlJob.findUnique.mockResolvedValue({
      activeAttemptId: 'old',
      status: CrawlJobStatus.RUNNING,
      cancelRequestedAt: null,
    });
    prisma.crawlJob.updateMany.mockResolvedValue({ count: 0 });
    expect(
      await repo.updateJobProgress({
        jobId: 'job',
        attemptId: 'old',
        status: CrawlJobStatus.COMPLETED,
      }),
    ).toBeNull();
    expect(prisma.crawlJob.update).not.toHaveBeenCalled();
  });
});

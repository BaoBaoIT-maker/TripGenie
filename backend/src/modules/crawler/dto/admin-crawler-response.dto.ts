import { CrawlJobStatus } from '@prisma/client';
import {
  CrawlerProvinceOption,
  WorkerExecutionState,
  WorkerHeartbeatPayload,
} from '../crawler.constants';

export interface CrawlerOptionsResponseDto {
  provinces: CrawlerProvinceOption[];
  topics: readonly string[];
  limits: {
    defaultTotal: number;
    minTotal: number;
    maxTotal: number;
    batchSize: number;
    recentLogsLimit: number;
  };
}

export interface WorkerStatusResponseDto {
  state: WorkerExecutionState;
  isOnline: boolean;
  workerId: string | null;
  activeJobId: string | null;
  activeAttemptId: string | null;
  lastSeenAt: string | null;
  capabilities: WorkerHeartbeatPayload['capabilities'] | null;
}

export interface CrawlJobSummaryDto {
  id: string;
  jobType: string;
  status: CrawlJobStatus;
  provider: string | null;
  province: string;
  areaId: number | null;
  areaName: string | null;
  targetTotal: number;
  collectedCount: number;
  pendingReviewCount: number;
  approvedCount: number;
  rejectedCount: number;
  importedCount: number;
  lastError: string | null;
  activeAttemptId: string | null;
  cancelRequestedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  creator: {
    id: string;
    fullName: string;
    email: string | null;
  } | null;
}

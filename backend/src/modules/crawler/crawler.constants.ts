export const CRAWLER_QUEUE_NAME = 'crawl-queue';
export const CRAWLER_PROVIDER = 'google_maps';

export const CRAWLER_LIMITS = {
  DEFAULT_TOTAL: 200,
  MIN_TOTAL: 10,
  MAX_TOTAL: 1000,
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_PAGE_LIMIT: 100,
  BATCH_SIZE: 25,
  RECENT_LOGS_LIMIT: 200,
  MAX_IMAGES: 10,
  LOG_TTL_SECONDS: 604_800,
  IMPORT_BATCH_SIZE: 500,
} as const;

export const CRAWLER_HEARTBEAT_CONFIG = {
  INTERVAL_MS: 10_000,
  TTL_SECONDS: 30,
  DISCONNECT_THRESHOLD_MS: 60_000,
} as const;

export const CRAWLER_REDIS_KEYS = {
  WORKER_HEARTBEAT: 'crawler:worker:heartbeat',
  JOB_LOGS_PREFIX: 'crawler:job:logs:',
} as const;

export interface CrawlerProvinceOption {
  key: string;
  name: string;
  slug: string;
}

export const CRAWLER_SUPPORTED_PROVINCES: CrawlerProvinceOption[] = [
  { key: 'DANANG', name: 'Đà Nẵng', slug: 'da-nang' },
  { key: 'HCMC', name: 'TP. Hồ Chí Minh', slug: 'ho-chi-minh' },
  { key: 'LAMDONG', name: 'Lâm Đồng (Đà Lạt)', slug: 'lam-dong' },
  { key: 'ANGIANG', name: 'An Giang', slug: 'an-giang' },
];

export const CRAWLER_SUPPORTED_TOPICS = [
  'ALL',
  'STAY',
  'FOOD',
  'CAFE',
  'SIGHTSEEING',
  'NIGHTLIFE',
  'SHOPPING',
] as const;

export type CrawlerTopic = (typeof CRAWLER_SUPPORTED_TOPICS)[number];

export type WorkerExecutionState = 'IDLE' | 'BUSY' | 'OFFLINE';

export interface WorkerHeartbeatPayload {
  workerId: string;
  activeJobId: string | null;
  activeAttemptId: string | null;
  lastSeenAt: string;
  capabilities: {
    browser: string;
    os: string;
    supportedProvinces: string[];
  };
}

export interface CrawlJobPayload {
  jobId: string;
  attemptId: string;
  province: string;
  areaId: number;
  areaSlug: string;
  topic: CrawlerTopic;
  targetTotal: number;
  customQuery?: string;
  headless: boolean;
}

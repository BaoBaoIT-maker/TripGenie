import type { CandidateBatchItem } from './crawler.repository';

interface WorkerCrawlOptions {
  province: string;
  topic?: string;
  targetTotal: number;
  query?: string;
  headless: boolean;
  isWorker: true;
  previousCandidates: { sourceKey: string; rawData: unknown }[];
  onLog(line: string): Promise<void>;
  isCancelRequested(): Promise<boolean>;
  onCandidateBatch(batch: CandidateBatchItem[]): Promise<void>;
  onProgress(progress: {
    processed: number;
    target: number;
    currentQuery?: string;
  }): Promise<void>;
}

export function startCrawler(
  options: WorkerCrawlOptions,
): Promise<{ count: number; places: unknown[] }>;

export const GEMINI_RETRY_DEFAULTS = {
  MAX_RETRIES: 2,
  RETRY_BASE_DELAY_MS: 1000,
  RETRYABLE_HTTP_STATUSES: [429, 500, 502, 503, 504] as readonly number[],
  RETRYABLE_NETWORK_CODES: [
    'ECONNABORTED',
    'ETIMEDOUT',
    'ECONNRESET',
  ] as readonly string[],
} as const;

export interface GeminiRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  retryableStatuses?: readonly number[];
  canRetryAfterError?: () => boolean;
  onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
}

/**
 * Determine whether a failed Gemini HTTP/stream error is transient and safe to retry.
 */
export function isRetryableGeminiError(
  err: unknown,
  retryableStatuses: readonly number[] = GEMINI_RETRY_DEFAULTS.RETRYABLE_HTTP_STATUSES,
): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const maybeAxios = err as {
    response?: { status?: number };
    status?: number;
    code?: string;
  };
  const status = maybeAxios.response?.status ?? maybeAxios.status;
  if (typeof status === 'number' && retryableStatuses.includes(status)) {
    return true;
  }

  return (
    typeof maybeAxios.code === 'string' &&
    GEMINI_RETRY_DEFAULTS.RETRYABLE_NETWORK_CODES.includes(maybeAxios.code)
  );
}

/**
 * Execute a Gemini API call with exponential backoff on transient HTTP/network failures.
 * ponytail: network-timeout codes are retried too, so worst case is (retries + 1) x axios timeout;
 * if a proxy cuts requests earlier, drop ECONNABORTED/ETIMEDOUT from RETRYABLE_NETWORK_CODES.
 */
export async function withGeminiRetry<T>(
  options: GeminiRetryOptions,
  execute: () => Promise<T>,
): Promise<T> {
  const maxRetries = options.maxRetries ?? GEMINI_RETRY_DEFAULTS.MAX_RETRIES;
  const baseDelayMs =
    options.baseDelayMs ?? GEMINI_RETRY_DEFAULTS.RETRY_BASE_DELAY_MS;
  const retryableStatuses =
    options.retryableStatuses ?? GEMINI_RETRY_DEFAULTS.RETRYABLE_HTTP_STATUSES;
  const canRetryAfterError = options.canRetryAfterError ?? (() => true);

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await execute();
    } catch (err) {
      lastError = err;
      const canRetry =
        attempt < maxRetries &&
        canRetryAfterError() &&
        isRetryableGeminiError(err, retryableStatuses);
      if (!canRetry) {
        throw err;
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt);
      options.onRetry?.(attempt, delayMs, err);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

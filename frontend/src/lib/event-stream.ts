import { apiClient } from '@/lib/api-client';

const AUTH_PROBE_ENDPOINT = '/auth/me';
const MAX_CONSECUTIVE_RECONNECTS = 3;
const BASE_RECONNECT_DELAY_MS = 1_000;

/**
 * Opens a cookie-authenticated EventSource that survives access-token expiry.
 *
 * The browser retries dropped connections itself, but gives up for good (readyState CLOSED)
 * when a non-200 HTTP response arrives (401/403/502). In that case we wait a linear backoff,
 * probe an authenticated endpoint so apiClient refreshes the session on 401, and reopen the stream.
 * The attempt counter resets on every successful open, so persistent 403/404 cannot loop forever.
 *
 * @returns cleanup function that closes the stream and cancels pending reconnects.
 */
export function openAuthenticatedEventStream(
  url: string,
  onMessage: (event: MessageEvent) => void,
): () => void {
  let source: EventSource | null = null;
  let disposed = false;
  let reconnecting = false;
  let consecutiveReconnects = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    const current = new EventSource(url, { withCredentials: true });
    source = current;
    current.onopen = () => {
      consecutiveReconnects = 0;
    };
    current.onmessage = onMessage;
    current.onerror = () => {
      if (current !== source || disposed) return;
      if (current.readyState === EventSource.CLOSED) void reconnect();
    };
  };

  const reconnect = async () => {
    if (
      disposed ||
      reconnecting ||
      consecutiveReconnects >= MAX_CONSECUTIVE_RECONNECTS
    ) {
      return;
    }

    reconnecting = true;
    consecutiveReconnects += 1;

    try {
      await new Promise<void>((resolve) => {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          resolve();
        }, BASE_RECONNECT_DELAY_MS * consecutiveReconnects);
      });
      if (disposed) return;

      await apiClient(AUTH_PROBE_ENDPOINT);
      if (!disposed) connect();
    } catch {
      // Session is gone (refresh failed) or backend unreachable — stay closed.
    } finally {
      reconnecting = false;
    }
  };

  connect();

  return () => {
    disposed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    source?.close();
  };
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiClientMock } = vi.hoisted(() => ({ apiClientMock: vi.fn() }));
vi.mock('@/lib/api-client', () => ({
  apiClient: apiClientMock,
  AUTH_PROBE_ENDPOINT: '/auth/me',
}));

import { openAuthenticatedEventStream } from '@/lib/event-stream';

class FakeEventSource {
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(
    public url: string,
    public init?: { withCredentials?: boolean },
  ) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  failPermanently() {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.();
  }
}

describe('openAuthenticatedEventStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    apiClientMock.mockReset();
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens with credentials and forwards messages', () => {
    const onMessage = vi.fn();
    openAuthenticatedEventStream('/stream', onMessage);

    const [es] = FakeEventSource.instances;
    expect(es.init).toEqual({ withCredentials: true });
    es.onmessage?.({ data: '{}' } as MessageEvent);
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it('waits 1s linear backoff before probing /auth/me and deduplicates reentrant onerror events', async () => {
    apiClientMock.mockResolvedValue({});
    openAuthenticatedEventStream('/stream', vi.fn());

    FakeEventSource.instances[0].failPermanently();
    FakeEventSource.instances[0].failPermanently(); // reentrant while backing off

    await vi.advanceTimersByTimeAsync(999);
    expect(apiClientMock).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(apiClientMock).toHaveBeenCalledTimes(1);
    expect(apiClientMock).toHaveBeenCalledWith('/auth/me');
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('does not touch the stream while the browser is still reconnecting on its own', async () => {
    openAuthenticatedEventStream('/stream', vi.fn());

    FakeEventSource.instances[0].onerror?.(); // readyState stays CONNECTING/OPEN
    await vi.advanceTimersByTimeAsync(5_000);

    expect(apiClientMock).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('stays closed when the session cannot be refreshed', async () => {
    apiClientMock.mockRejectedValue(new Error('401'));
    openAuthenticatedEventStream('/stream', vi.fn());

    FakeEventSource.instances[0].failPermanently();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('enforces linear backoff 1s/2s/3s cap and cancels pending timer on dispose', async () => {
    apiClientMock.mockResolvedValue({});
    const dispose = openAuthenticatedEventStream('/stream', vi.fn());

    for (const delayMs of [1_000, 2_000, 3_000]) {
      FakeEventSource.instances.at(-1)!.failPermanently();
      await vi.advanceTimersByTimeAsync(delayMs);
    }
    expect(FakeEventSource.instances).toHaveLength(4); // 1 initial + 3 reconnects

    // 4th failure hits the cap and does not reconnect
    FakeEventSource.instances.at(-1)!.failPermanently();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeEventSource.instances).toHaveLength(4);

    // Resetting via onopen allows a new reconnect, which dispose() cancels cleanly
    FakeEventSource.instances.at(-1)!.onopen?.();
    FakeEventSource.instances.at(-1)!.failPermanently();
    dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeEventSource.instances).toHaveLength(4);
    expect(FakeEventSource.instances.at(-1)!.closed).toBe(true);
  });
});

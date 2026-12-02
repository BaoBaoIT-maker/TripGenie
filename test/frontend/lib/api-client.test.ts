import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/lib/api-client';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as Response;
}

describe('apiClient token refresh & cross-tab lock coordination', () => {
  const originalLocks = navigator.locks;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: originalLocks,
    });
  });

  it('refreshes token on 401 and retries original request once', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse({ tokens: {} }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ statusCode: 200, success: true, data: { id: 'u-1' } }, 200),
      );

    const user = await apiClient<{ id: string }>('/auth/me');

    expect(user).toEqual({ id: 'u-1' });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[1][0]).toContain('/auth/refresh');
  });

  it('deduplicates concurrent 401 requests in the same tab to a single /auth/refresh call', async () => {
    let meCalls = 0;
    let plannersCalls = 0;
    let refreshCalls = 0;

    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/auth/refresh')) {
        refreshCalls++;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return jsonResponse({ tokens: {} }, 200);
      }
      if (url.includes('/auth/me')) {
        meCalls++;
        return meCalls === 1
          ? jsonResponse({ message: 'Unauthorized' }, 401)
          : jsonResponse({ statusCode: 200, success: true, data: { id: 'u-1' } }, 200);
      }
      plannersCalls++;
      return plannersCalls === 1
        ? jsonResponse({ message: 'Unauthorized' }, 401)
        : jsonResponse({ statusCode: 200, success: true, data: { items: [] } }, 200);
    });

    const [me, planners] = await Promise.all([
      apiClient<{ id: string }>('/auth/me'),
      apiClient<{ items: unknown[] }>('/planners'),
    ]);

    expect(me).toEqual({ id: 'u-1' });
    expect(planners).toEqual({ items: [] });
    expect(refreshCalls).toBe(1);
  });

  it('skips /auth/refresh when navigator.locks reveals another tab refreshed after requestStartedAt', async () => {
    const requestLockMock = vi.fn(
      async (_name: string, callback: () => Promise<boolean>) => callback(),
    );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: requestLockMock },
    });

    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => {
        localStorage.setItem(
          'tripgenie:auth_refreshed_at',
          String(Date.now() + 50),
        );
        return jsonResponse({ message: 'Unauthorized' }, 401);
      })
      .mockResolvedValueOnce(
        jsonResponse({ statusCode: 200, success: true, data: { ok: true } }, 200),
      );

    const res = await apiClient<{ ok: boolean }>('/auth/me');
    expect(res).toEqual({ ok: true });
    expect(requestLockMock).toHaveBeenCalledWith(
      'tripgenie:auth_refresh_lock',
      expect.any(Function),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(
      fetchSpy.mock.calls.some(([u]) => String(u).includes('/auth/refresh')),
    ).toBe(false);
  });

  it('calls /auth/refresh when cross-tab refresh timestamp is older than requestStartedAt', async () => {
    const requestLockMock = vi.fn(
      async (_name: string, callback: () => Promise<boolean>) => callback(),
    );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: requestLockMock },
    });

    localStorage.setItem(
      'tripgenie:auth_refreshed_at',
      String(Date.now() - 1000),
    );
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse({ tokens: {} }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ statusCode: 200, success: true, data: { ok: true } }, 200),
      );

    const res = await apiClient<{ ok: boolean }>('/auth/me');
    expect(res).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[1][0]).toContain('/auth/refresh');
  });

  it('never attempts token refresh for /auth/logout on 401', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401));

    await expect(apiClient('/auth/logout', { method: 'POST' })).rejects.toThrow();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

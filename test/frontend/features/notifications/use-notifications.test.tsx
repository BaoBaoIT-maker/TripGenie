import type { ReactNode } from "react";
import React from "react";
import {
  InfiniteData,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMUNITY_QUERY_KEYS } from "@/features/community/hooks/use-community";
import {
  NOTIFICATION_QUERY_KEYS,
  resetUnreadCountBaseline,
  syncCommunityCacheForNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotificationCount,
} from "@/features/notifications/hooks/use-notifications";
import { notificationService } from "@/services/notification.service";
import type {
  NotificationItem,
  NotificationListResponse,
} from "@/types/notification";

const USER_ID = "user-1";

vi.mock("@/features/auth/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: USER_ID },
  }),
}));

vi.mock("@/services/notification.service", () => ({
  notificationService: {
    getNotifications: vi.fn(),
    getUnreadCount: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
  },
}));

function makeNotification(
  id: string,
  overrides: Partial<NotificationItem> = {},
): NotificationItem {
  return {
    id,
    type: "POST_APPROVED",
    actor: null,
    post: { id: "post-1", title: "Kinh nghiệm Đà Lạt" },
    commentId: null,
    createdAt: "2026-12-03T10:00:00.000Z",
    readAt: null,
    ...overrides,
  };
}

describe("Notification cache synchronization hooks", () => {
  let queryClient: QueryClient;

  const createWrapper = () =>
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      );
    };

  beforeEach(() => {
    vi.clearAllMocks();
    resetUnreadCountBaseline();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  });

  afterEach(() => {
    resetUnreadCountBaseline();
  });

  it("invalidates notification lists and community queries once when unreadCount increases across multiple mounted hooks", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    vi.mocked(notificationService.getUnreadCount).mockResolvedValue({
      count: 1,
    });

    const { result } = renderHook(
      () => ({
        bell: useUnreadNotificationCount(),
        page: useUnreadNotificationCount(),
      }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.bell.data?.count).toBe(1));
    expect(invalidateSpy).not.toHaveBeenCalled();

    vi.mocked(notificationService.getUnreadCount).mockResolvedValue({
      count: 2,
    });
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: NOTIFICATION_QUERY_KEYS.unreadCount(USER_ID),
      });
    });

    await waitFor(() => expect(result.current.bell.data?.count).toBe(2));

    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: NOTIFICATION_QUERY_KEYS.lists(USER_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: COMMUNITY_QUERY_KEYS.all,
    });
  });

  it("does not invalidate on count drop, and invalidates again on subsequent increase", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    vi.mocked(notificationService.getUnreadCount).mockResolvedValue({
      count: 2,
    });

    const { result } = renderHook(() => useUnreadNotificationCount(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.data?.count).toBe(2));
    invalidateSpy.mockClear();

    vi.mocked(notificationService.getUnreadCount).mockResolvedValue({
      count: 1,
    });
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.data?.count).toBe(1));
    expect(invalidateSpy).not.toHaveBeenCalled();

    vi.mocked(notificationService.getUnreadCount).mockResolvedValue({
      count: 2,
    });
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.data?.count).toBe(2));
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: NOTIFICATION_QUERY_KEYS.lists(USER_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: COMMUNITY_QUERY_KEYS.all,
    });
  });

  it("respects enabled option in useNotifications before bell opens", async () => {
    vi.mocked(notificationService.getNotifications).mockResolvedValue({
      items: [makeNotification("n-1")],
      nextCursor: null,
    });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useNotifications("ALL", 10, { enabled }),
      {
        initialProps: { enabled: false },
        wrapper: createWrapper(),
      },
    );

    expect(notificationService.getNotifications).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(notificationService.getNotifications).toHaveBeenCalledTimes(1);
    expect(notificationService.getNotifications).toHaveBeenCalledWith({
      filter: "ALL",
      limit: 10,
      cursor: null,
    });
  });

  it("optimistically marks item read in ALL and removes it from UNREAD, rolling back on error", async () => {
    const n1 = makeNotification("n-1");
    const n2 = makeNotification("n-2");

    queryClient.setQueryData(NOTIFICATION_QUERY_KEYS.unreadCount(USER_ID), {
      count: 2,
    });
    queryClient.setQueryData<InfiniteData<NotificationListResponse>>(
      NOTIFICATION_QUERY_KEYS.list(USER_ID, "ALL"),
      { pages: [{ items: [n1, n2], nextCursor: null }], pageParams: [null] },
    );
    queryClient.setQueryData<InfiniteData<NotificationListResponse>>(
      NOTIFICATION_QUERY_KEYS.list(USER_ID, "UNREAD"),
      { pages: [{ items: [n1, n2], nextCursor: null }], pageParams: [null] },
    );

    let rejectApi!: (err: Error) => void;
    vi.mocked(notificationService.markRead).mockImplementation(
      () =>
        new Promise((_res, rej) => {
          rejectApi = rej;
        }),
    );

    const { result } = renderHook(() => useMarkNotificationRead(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.mutate("n-1");
    });

    await waitFor(() => {
      const allData = queryClient.getQueryData<
        InfiniteData<NotificationListResponse>
      >(NOTIFICATION_QUERY_KEYS.list(USER_ID, "ALL"));
      const unreadData = queryClient.getQueryData<
        InfiniteData<NotificationListResponse>
      >(NOTIFICATION_QUERY_KEYS.list(USER_ID, "UNREAD"));

      expect(allData?.pages[0].items[0].readAt).not.toBeNull();
      expect(allData?.pages[0].items[1].readAt).toBeNull();
      expect(unreadData?.pages[0].items.map((item) => item.id)).toEqual([
        "n-2",
      ]);
      expect(
        queryClient.getQueryData<{ count: number }>(
          NOTIFICATION_QUERY_KEYS.unreadCount(USER_ID),
        )?.count,
      ).toBe(1);
    });

    await act(async () => {
      rejectApi(new Error("Network failure"));
    });

    await waitFor(() => {
      const unreadData = queryClient.getQueryData<
        InfiniteData<NotificationListResponse>
      >(NOTIFICATION_QUERY_KEYS.list(USER_ID, "UNREAD"));
      expect(unreadData?.pages[0].items.map((item) => item.id)).toEqual([
        "n-1",
        "n-2",
      ]);
    });
  });

  it("optimistically clears UNREAD list when marking all notifications as read", async () => {
    const n1 = makeNotification("n-1");
    const n2 = makeNotification("n-2");

    queryClient.setQueryData(NOTIFICATION_QUERY_KEYS.unreadCount(USER_ID), {
      count: 2,
    });
    queryClient.setQueryData<InfiniteData<NotificationListResponse>>(
      NOTIFICATION_QUERY_KEYS.list(USER_ID, "ALL"),
      { pages: [{ items: [n1, n2], nextCursor: null }], pageParams: [null] },
    );
    queryClient.setQueryData<InfiniteData<NotificationListResponse>>(
      NOTIFICATION_QUERY_KEYS.list(USER_ID, "UNREAD"),
      { pages: [{ items: [n1, n2], nextCursor: null }], pageParams: [null] },
    );

    vi.mocked(notificationService.markAllRead).mockResolvedValue({
      updatedCount: 2,
      readAt: "2026-12-03T10:05:00.000Z",
    });

    const { result } = renderHook(() => useMarkAllNotificationsRead(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      result.current.mutate();
    });

    await waitFor(() => {
      const allData = queryClient.getQueryData<
        InfiniteData<NotificationListResponse>
      >(NOTIFICATION_QUERY_KEYS.list(USER_ID, "ALL"));
      const unreadData = queryClient.getQueryData<
        InfiniteData<NotificationListResponse>
      >(NOTIFICATION_QUERY_KEYS.list(USER_ID, "UNREAD"));

      expect(allData?.pages[0].items.every((item) => item.readAt !== null)).toBe(
        true,
      );
      expect(unreadData?.pages[0].items).toEqual([]);
      expect(
        queryClient.getQueryData<{ count: number }>(
          NOTIFICATION_QUERY_KEYS.unreadCount(USER_ID),
        )?.count,
      ).toBe(0);
    });
  });

  it("syncCommunityCacheForNotification invalidates community queries only when notification has a post", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    syncCommunityCacheForNotification(
      queryClient,
      makeNotification("n-post", {
        type: "POST_REJECTED",
        post: { id: "post-99", title: "Bài bị từ chối" },
      }),
    );

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: COMMUNITY_QUERY_KEYS.all,
    });

    invalidateSpy.mockClear();

    syncCommunityCacheForNotification(
      queryClient,
      makeNotification("n-trip", {
        type: "TRIP_INVITED",
        post: null,
        itinerary: { id: "trip-1", title: "Phú Quốc 3N2Đ" },
      }),
    );

    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

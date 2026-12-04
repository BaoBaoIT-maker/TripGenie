import { apiClient } from "@/lib/api-client";
import type {
  AdminAuditLogItem,
  AdminBannedWordItem,
  AdminCommunityGroupItem,
  AdminDashboardStats,
  AdminModerationConfig,
  AdminModerationPostItem,
  AdminModerationReportsResponse,
  AdminPaginatedResponse,
  AdminPlaceItem,
  AdminPlacePhotoContributionItem,
  AdminUserItem,
  CreateBannedWordPayload,
  CreateOrUpdateAdminGroupPayload,
  CreateOrUpdateAdminPlacePayload,
  CrawlerOptions,
  CrawlerWorkerInfo,
  CrawlJobItem,
  CrawlCandidateItem,
  CreateCrawlJobPayload,
  QueryAdminAuditLogsParams,
  QueryAdminBannedWordsParams,
  QueryAdminCommunityGroupsParams,
  QueryAdminModerationPostsParams,
  QueryAdminPlacePhotosParams,
  QueryAdminPlacesParams,
  QueryAdminReportsParams,
  QueryAdminUsersParams,
  UpdateBannedWordPayload,
} from "@/types/admin";

function buildQueryString(params?: Record<string, unknown>): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      const joined = value.filter(Boolean).join(",");
      if (joined) sp.set(key, joined);
    } else if (value !== undefined && value !== null && value !== "") {
      sp.set(key, String(value));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

export const adminService = {
  getDashboardStats: (): Promise<AdminDashboardStats> =>
    apiClient<AdminDashboardStats>("/admin/dashboard/stats"),

  getAuditLogs: (
    params?: QueryAdminAuditLogsParams
  ): Promise<AdminPaginatedResponse<AdminAuditLogItem>> =>
    apiClient<AdminPaginatedResponse<AdminAuditLogItem>>(
      `/admin/audit-logs${buildQueryString(params as Record<string, unknown>)}`
    ),

  getUsers: (
    params?: QueryAdminUsersParams
  ): Promise<AdminPaginatedResponse<AdminUserItem>> =>
    apiClient<AdminPaginatedResponse<AdminUserItem>>(
      `/admin/users${buildQueryString(params as Record<string, unknown>)}`
    ),

  banUser: (
    userId: string,
    reason: string
  ): Promise<{ success: boolean; message: string; userId: string }> =>
    apiClient(`/admin/users/${userId}/ban`, {
      method: "PATCH",
      body: JSON.stringify({ reason }),
    }),

  unbanUser: (
    userId: string
  ): Promise<{ success: boolean; message: string; userId: string }> =>
    apiClient(`/admin/users/${userId}/unban`, {
      method: "PATCH",
      body: JSON.stringify({}),
    }),

  promoteUser: (
    userId: string,
    notes?: string
  ): Promise<{ success: boolean; message: string; userId: string }> =>
    apiClient(`/admin/users/${userId}/promote`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    }),

  getPlaces: (
    params?: QueryAdminPlacesParams
  ): Promise<AdminPaginatedResponse<AdminPlaceItem>> =>
    apiClient<AdminPaginatedResponse<AdminPlaceItem>>(
      `/admin/places${buildQueryString(params as Record<string, unknown>)}`
    ),

  createPlace: (
    payload: CreateOrUpdateAdminPlacePayload
  ): Promise<{ success: boolean; message: string; data: AdminPlaceItem }> =>
    apiClient("/admin/places", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updatePlace: (
    placeId: string,
    payload: Partial<CreateOrUpdateAdminPlacePayload>
  ): Promise<{ success: boolean; message: string; data: AdminPlaceItem }> =>
    apiClient(`/admin/places/${placeId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deletePlace: (
    placeId: string
  ): Promise<{ success: boolean; message: string; placeId: string }> =>
    apiClient(`/admin/places/${placeId}`, {
      method: "DELETE",
    }),

  getPlacePhotoContributions: (
    params?: QueryAdminPlacePhotosParams
  ): Promise<AdminPaginatedResponse<AdminPlacePhotoContributionItem>> =>
    apiClient<AdminPaginatedResponse<AdminPlacePhotoContributionItem>>(
      `/admin/places/photo-contributions${buildQueryString(params as Record<string, unknown>)}`
    ),

  approvePlacePhoto: (
    imageId: string,
    payload?: { setAsPrimary?: boolean; note?: string }
  ): Promise<{
    success: boolean;
    message: string;
    image: AdminPlacePhotoContributionItem;
  }> =>
    apiClient(`/admin/places/photo-contributions/${imageId}/approve`, {
      method: "PATCH",
      body: JSON.stringify(payload ?? {}),
    }),

  rejectPlacePhoto: (
    imageId: string,
    payload?: { reason?: string }
  ): Promise<{
    success: boolean;
    message: string;
    image: AdminPlacePhotoContributionItem;
  }> =>
    apiClient(`/admin/places/photo-contributions/${imageId}/reject`, {
      method: "PATCH",
      body: JSON.stringify(payload ?? {}),
    }),

  getCommunityGroups: (
    params?: QueryAdminCommunityGroupsParams
  ): Promise<AdminPaginatedResponse<AdminCommunityGroupItem>> =>
    apiClient<AdminPaginatedResponse<AdminCommunityGroupItem>>(
      `/admin/community/groups${buildQueryString(params as Record<string, unknown>)}`
    ),

  createCommunityGroup: (
    payload: CreateOrUpdateAdminGroupPayload
  ): Promise<{
    success: boolean;
    message: string;
    data: AdminCommunityGroupItem;
  }> =>
    apiClient("/admin/community/groups", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateCommunityGroup: (
    groupId: string,
    payload: Partial<CreateOrUpdateAdminGroupPayload>
  ): Promise<{
    success: boolean;
    message: string;
    data: AdminCommunityGroupItem;
  }> =>
    apiClient(`/admin/community/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteCommunityGroup: (
    groupId: string
  ): Promise<{ success: boolean; message: string; groupId: string }> =>
    apiClient(`/admin/community/groups/${groupId}`, {
      method: "DELETE",
    }),

  getModerationConfig: (): Promise<AdminModerationConfig> =>
    apiClient<AdminModerationConfig>("/admin/moderation/config"),

  updateModerationConfig: (
    aiModerationEnabled: boolean
  ): Promise<{
    success: boolean;
    message: string;
    aiModerationEnabled: boolean;
  }> =>
    apiClient("/admin/moderation/config", {
      method: "PATCH",
      body: JSON.stringify({ aiModerationEnabled }),
    }),

  getModerationPosts: (
    params?: QueryAdminModerationPostsParams
  ): Promise<AdminPaginatedResponse<AdminModerationPostItem>> =>
    apiClient<AdminPaginatedResponse<AdminModerationPostItem>>(
      `/admin/moderation/posts${buildQueryString(params as Record<string, unknown>)}`
    ),

  approvePost: (
    postId: string,
    reason?: string
  ): Promise<{
    success: boolean;
    message: string;
    data: AdminModerationPostItem;
  }> =>
    apiClient(`/admin/moderation/posts/${postId}/approve`, {
      method: "PATCH",
      body: JSON.stringify({ reason }),
    }),

  rejectPost: (
    postId: string,
    reason?: string
  ): Promise<{
    success: boolean;
    message: string;
    data: AdminModerationPostItem;
  }> =>
    apiClient(`/admin/moderation/posts/${postId}/reject`, {
      method: "PATCH",
      body: JSON.stringify({ reason }),
    }),

  getModerationReports: (
    params?: QueryAdminReportsParams
  ): Promise<AdminModerationReportsResponse> =>
    apiClient<AdminModerationReportsResponse>(
      `/admin/moderation/reports${buildQueryString(params as Record<string, unknown>)}`
    ),

  resolveReport: (
    reportId: string,
    payload: {
      action: "RESOLVE" | "DISMISS";
      resolutionNote?: string;
      rejectTargetPost?: boolean;
    }
  ): Promise<{ success: boolean; message: string; reportId: string }> =>
    apiClient(`/admin/moderation/reports/${reportId}/resolve`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  getBannedWords: (
    params?: QueryAdminBannedWordsParams
  ): Promise<AdminPaginatedResponse<AdminBannedWordItem>> =>
    apiClient<AdminPaginatedResponse<AdminBannedWordItem>>(
      `/admin/banned-words${buildQueryString(params as Record<string, unknown>)}`
    ),

  createBannedWord: (
    payload: CreateBannedWordPayload
  ): Promise<AdminBannedWordItem> =>
    apiClient<AdminBannedWordItem>("/admin/banned-words", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateBannedWord: (
    id: string,
    payload: UpdateBannedWordPayload
  ): Promise<AdminBannedWordItem> =>
    apiClient<AdminBannedWordItem>(`/admin/banned-words/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  toggleBannedWord: (
    id: string,
    isActive: boolean
  ): Promise<AdminBannedWordItem> =>
    apiClient<AdminBannedWordItem>(`/admin/banned-words/${id}/toggle`, {
      method: "PATCH",
      body: JSON.stringify({ isActive }),
    }),

  deleteBannedWord: (
    id: string
  ): Promise<{ success: boolean; message: string; id: string }> =>
    apiClient(`/admin/banned-words/${id}`, {
      method: "DELETE",
    }),

  // ==========================================
  // CRAWLER API METHODS
  // ==========================================

  getCrawlerOptions: (): Promise<CrawlerOptions> =>
    apiClient<CrawlerOptions>("/admin/crawler/options"),

  getCrawlerWorkerStatus: (): Promise<CrawlerWorkerInfo> =>
    apiClient<CrawlerWorkerInfo>("/admin/crawler/worker-status"),

  startCrawlerWorker: (): Promise<{
    success: boolean;
    alreadyRunning?: boolean;
    message: string;
  }> =>
    apiClient("/admin/crawler/worker/start", {
      method: "POST",
    }),

  createCrawlJob: (payload: CreateCrawlJobPayload): Promise<CrawlJobItem> =>
    apiClient<CrawlJobItem>("/admin/crawler/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getCrawlJobs: (params?: {
    page?: number;
    limit?: number;
    status?: string;
    province?: string;
  }): Promise<AdminPaginatedResponse<CrawlJobItem>> =>
    apiClient<AdminPaginatedResponse<CrawlJobItem>>(
      `/admin/crawler/jobs${buildQueryString(params as Record<string, unknown>)}`
    ),

  getCrawlJobById: (id: string): Promise<CrawlJobItem> =>
    apiClient<CrawlJobItem>(`/admin/crawler/jobs/${id}`),

  cancelCrawlJob: (
    id: string
  ): Promise<{ success: boolean; message: string }> =>
    apiClient(`/admin/crawler/jobs/${id}/cancel`, {
      method: "POST",
    }),

  retryCrawlJob: (id: string): Promise<CrawlJobItem> =>
    apiClient<CrawlJobItem>(`/admin/crawler/jobs/${id}/retry`, {
      method: "POST",
    }),

  getCrawlJobLogs: (id: string): Promise<string[]> =>
    apiClient<string[]>(`/admin/crawler/jobs/${id}/logs`),

  getCrawlJobCandidates: (
    id: string,
    params?: {
      page?: number;
      limit?: number;
      reviewStatus?: string;
      importStatus?: string;
      search?: string;
    }
  ): Promise<AdminPaginatedResponse<CrawlCandidateItem>> =>
    apiClient<AdminPaginatedResponse<CrawlCandidateItem>>(
      `/admin/crawler/jobs/${id}/candidates${buildQueryString(
        params as Record<string, unknown>
      )}`
    ),

  reviewCrawlCandidates: (
    id: string,
    payload: {
      candidateIds?: string[];
      reviewStatus: string;
      applyToAllPending?: boolean;
    }
  ): Promise<{ success: boolean; updatedCount: number; message: string }> =>
    apiClient(`/admin/crawler/jobs/${id}/candidates/review`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  importCrawlCandidates: (
    id: string,
    payload?: { candidateIds?: string[] }
  ): Promise<{
    success: boolean;
    totalProcessed: number;
    imported: number;
    duplicate: number;
    error: number;
    message: string;
  }> =>
    apiClient(`/admin/crawler/jobs/${id}/import`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
};

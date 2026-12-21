"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, X } from "lucide-react";
import { AppModalPortal } from "@/components/common/AppModalPortal";
import { RatingStars } from "@/components/common/RatingStars";
import { Skeleton } from "@/components/ui/skeleton";
import { PlacePhotoLightboxModal } from "@/components/place/PlacePhotoLightboxModal";
import { useAuth } from "@/features/auth/hooks/use-auth";
import { PLACE_PHOTO_UPLOAD_CONFIG } from "@/features/admin/admin.constants";
import { formatNumber, formatRelativeTime, useI18n } from "@/i18n";
import { communityService } from "@/services/community.service";
import { placeService } from "@/services/place.service";
import {
  PLACE_REVIEW_UI_CONFIG,
  type CreatePlaceReviewPayload,
  type PlaceExternalReview,
  type PlaceReviewItem,
  type PlaceReviewSortMode,
  type UpdatePlaceReviewPayload,
} from "@/types/place";

interface PlaceReviewsSectionProps {
  placeId: string;
  placeName: string;
  placeSlug: string;
  initialRating: number;
  initialReviewCount: number;
  externalReviews?: PlaceExternalReview[];
  externalSourceUrl?: string;
  onPlaceRatingUpdated?: (ratingAvg: number, reviewCount: number) => void;
}

export function PlaceReviewsSection({
  placeId,
  placeName,
  placeSlug,
  initialRating,
  initialReviewCount,
  externalReviews = [],
  externalSourceUrl,
  onPlaceRatingUpdated,
}: PlaceReviewsSectionProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { locale, t, messages } = useI18n();
  const r = messages.place.reviews;

  const isAuthenticated = Boolean(user);
  const viewerKey = user?.id ?? PLACE_REVIEW_UI_CONFIG.GUEST_VIEWER_KEY;

  const [page, setPage] = useState(1);
  const [ratingFilter, setRatingFilter] = useState<number | undefined>(
    undefined
  );
  const [sortMode, setSortMode] = useState<PlaceReviewSortMode>("newest");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingReview, setEditingReview] = useState<PlaceReviewItem | null>(
    null
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    images: string[];
    index: number;
  } | null>(null);

  const reviewsQueryKey = [
    "place-reviews",
    placeId,
    viewerKey,
    { page, rating: ratingFilter, sort: sortMode },
  ] as const;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: reviewsQueryKey,
    queryFn: () =>
      placeService.getPlaceReviews(placeId, {
        page,
        limit: PLACE_REVIEW_UI_CONFIG.PAGE_SIZE,
        rating: ratingFilter,
        sort: sortMode,
      }),
    enabled: Boolean(placeId),
  });

  const invalidateReviewsAndSyncRating = (
    placeRatingAvg: number,
    placeReviewCount: number
  ) => {
    void queryClient.invalidateQueries({
      queryKey: ["place-reviews", placeId],
    });
    onPlaceRatingUpdated?.(placeRatingAvg, placeReviewCount);
  };

  const createMutation = useMutation({
    mutationFn: (payload: CreatePlaceReviewPayload) =>
      placeService.createPlaceReview(placeId, payload),
    onSuccess: (res) => {
      invalidateReviewsAndSyncRating(res.placeRatingAvg, res.placeReviewCount);
      toast.success(r.createSuccess);
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({
      reviewId,
      payload,
    }: {
      reviewId: string;
      payload: UpdatePlaceReviewPayload;
    }) => placeService.updatePlaceReview(placeId, reviewId, payload),
    onSuccess: (res) => {
      invalidateReviewsAndSyncRating(res.placeRatingAvg, res.placeReviewCount);
      toast.success(r.updateSuccess);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (reviewId: string) =>
      placeService.deletePlaceReview(placeId, reviewId),
    onSuccess: (res) => {
      setConfirmDeleteId(null);
      invalidateReviewsAndSyncRating(res.placeRatingAvg, res.placeReviewCount);
      toast.success(r.deleteSuccess);
    },
    onError: (err: unknown) => {
      const message =
        err instanceof Error && err.message ? err.message : r.deleteError;
      toast.error(message);
    },
  });

  const summary = data?.summary;
  const displayRating = summary?.placeRatingAvg ?? initialRating;
  const displayTotalCount = summary?.placeReviewCount ?? initialReviewCount;
  const communityCount = summary?.communityReviewCount ?? 0;
  const breakdown = summary?.breakdown ?? {
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
  };
  const ownedReview =
    user && data?.myReview && data.myReview.userId === user.id
      ? data.myReview
      : null;
  const items = data?.items ?? [];
  const totalPages = data?.meta?.totalPages ?? 1;

  const hasActiveFilters = ratingFilter !== undefined;
  const showPinnedOwnedReview = Boolean(ownedReview && !hasActiveFilters);
  const visibleItems = showPinnedOwnedReview
    ? items.filter((item) => item.id !== ownedReview!.id)
    : items;

  const handleOpenCreateModal = () => {
    if (!isAuthenticated) {
      toast.info(r.loginToReview);
      router.push(`/login?next=${encodeURIComponent(`/places/${placeSlug}`)}`);
      return;
    }
    setEditingReview(null);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (review: PlaceReviewItem) => {
    setEditingReview(review);
    setIsModalOpen(true);
  };

  const handleToggleStarFilter = (star: number) => {
    setRatingFilter((prev) => (prev === star ? undefined : star));
    setPage(1);
  };

  const handleResetFilters = () => {
    setRatingFilter(undefined);
    setPage(1);
  };

  const handleModalSubmit = async (payload: CreatePlaceReviewPayload) => {
    if (editingReview) {
      await updateMutation.mutateAsync({
        reviewId: editingReview.id,
        payload,
      });
    } else {
      await createMutation.mutateAsync(payload);
    }
    setIsModalOpen(false);
    setEditingReview(null);
  };

  return (
    <section
      aria-labelledby="place-reviews-heading"
      className="rounded-2xl border border-slate-200/85 bg-white p-6 space-y-6 shadow-2xs"
    >
      {/* Header & Write Review CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="place-reviews-heading"
          className="text-lg font-extrabold text-[#10243A] tracking-tight"
        >
          {r.heading}
        </h2>

        {!ownedReview && (
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="h-9 px-4 rounded-xl bg-[#0194F3] hover:bg-[#0084DE] active:scale-[0.98] text-white font-bold text-xs shadow-[0_2px_8px_rgba(1,148,243,0.28)] transition-all inline-flex items-center gap-1.5 cursor-pointer"
          >
            <i className="fa-solid fa-pen-to-square" aria-hidden="true" />
            <span>{r.writeButton}</span>
          </button>
        )}
      </div>

      {/* Rating Summary + Transparent TripGenie Community Breakdown (Read-Only) */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/80 items-center">
        <div className="md:col-span-4 flex flex-col items-start md:items-center md:text-center md:border-r md:border-slate-200/80 md:pr-4 space-y-1.5">
          <div className="text-4xl font-black text-[#10243A] tabular-nums leading-none">
            {displayRating > 0 ? displayRating.toFixed(1) : "—"}
          </div>
          <RatingStars rating={displayRating} size="md" />
          <p className="text-xs font-semibold text-slate-600 tabular-nums">
            {displayTotalCount > 0
              ? t("place.reviews.totalSummary", {
                  count: formatNumber(displayTotalCount, locale),
                })
              : r.noSummaryYet}
          </p>
        </div>

        <div className="md:col-span-8 space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            {communityCount > 0
              ? t("place.reviews.communityLabel", {
                  count: formatNumber(communityCount, locale),
                })
              : r.noCommunityCount}
          </div>

          <div className="space-y-1.5">
            {PLACE_REVIEW_UI_CONFIG.RATING_TIERS.map((star) => {
              const count =
                breakdown[String(star) as keyof typeof breakdown] ?? 0;
              const percent =
                communityCount > 0
                  ? Math.round((count / communityCount) * 100)
                  : 0;

              return (
                <div
                  key={star}
                  className="w-full flex items-center gap-2.5 text-xs px-1 py-0.5 text-slate-700 font-medium"
                >
                  <span className="w-8 shrink-0 text-left tabular-nums font-bold">
                    {star}★
                  </span>
                  <div className="flex-1 h-2 rounded-full bg-slate-200/90 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-all duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="w-9 shrink-0 text-right tabular-nums text-slate-500 text-[11px]">
                    {formatNumber(count, locale)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Pinned Owner Review (Default Unfiltered View Only) */}
      {showPinnedOwnedReview && ownedReview && (
        <div className="rounded-xl border border-[#D0E7FF] bg-[#F0F7FF] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-[#0194F3] uppercase tracking-wider">
              {r.yourReviewHeading}
            </span>
          </div>
          <ReviewCard
            review={ownedReview}
            isOwner={true}
            isConfirmingDelete={confirmDeleteId === ownedReview.id}
            isDeleting={deleteMutation.isPending}
            onEdit={() => handleOpenEditModal(ownedReview)}
            onRequestDelete={() => setConfirmDeleteId(ownedReview.id)}
            onCancelDelete={() => setConfirmDeleteId(null)}
            onConfirmDelete={() => deleteMutation.mutate(ownedReview.id)}
            onPhotoClick={(images, index) =>
              setLightboxState({ images, index })
            }
          />
        </div>
      )}

      {/* Filter Chips & Sort Control */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleResetFilters}
            aria-pressed={!hasActiveFilters}
            className={`px-3 py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
              !hasActiveFilters
                ? "bg-[#10243A] text-white border-[#10243A] font-bold"
                : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50 font-semibold"
            }`}
          >
            {r.filterAll}
          </button>

          {PLACE_REVIEW_UI_CONFIG.RATING_TIERS.map((star) => {
            const active = ratingFilter === star;
            return (
              <button
                key={star}
                type="button"
                onClick={() => handleToggleStarFilter(star)}
                aria-pressed={active}
                className={`px-2.5 py-1.5 rounded-lg text-xs border transition-colors cursor-pointer tabular-nums ${
                  active
                    ? "bg-[#0194F3] text-white border-[#0194F3] font-bold"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50 font-semibold"
                }`}
              >
                {t("place.reviews.filterStar", { star })}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label
            htmlFor="place-reviews-sort"
            className="text-slate-500 font-semibold"
          >
            {r.sortLabel}:
          </label>
          <select
            id="place-reviews-sort"
            value={sortMode}
            onChange={(e) => {
              setSortMode(e.target.value as PlaceReviewSortMode);
              setPage(1);
            }}
            className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-[#10243A] focus:outline-none focus:border-[#0194F3]"
          >
            <option value="newest">{r.sortNewest}</option>
            <option value="highest">{r.sortHighest}</option>
            <option value="lowest">{r.sortLowest}</option>
          </select>
        </div>
      </div>

      {/* 4-State Content Area */}
      {isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: PLACE_REVIEW_UI_CONFIG.SKELETON_COUNT }).map(
            (_, idx) => (
              <div
                key={idx}
                className="p-4 rounded-xl border border-slate-100 space-y-2.5"
              >
                <div className="flex items-center gap-3">
                  <Skeleton className="size-9 rounded-full" />
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-3/4" />
              </div>
            )
          )}
        </div>
      ) : isError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-900"
        >
          <div className="flex items-center gap-2 font-medium">
            <i
              className="fa-solid fa-circle-exclamation text-rose-500"
              aria-hidden="true"
            />
            <span>{r.loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 font-bold text-rose-700 hover:bg-rose-100/60 transition-colors cursor-pointer"
          >
            {r.retry}
          </button>
        </div>
      ) : items.length === 0 ? (
        !hasActiveFilters && externalReviews.length > 0 ? (
          <div className="rounded-xl border border-slate-200/80 bg-[#F8FAFC] p-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-medium text-slate-600">
              {r.beFirstCompact}
            </p>
            {!ownedReview && (
              <button
                type="button"
                onClick={handleOpenCreateModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0194F3] hover:bg-[#0084DE] text-white text-xs font-bold shrink-0 cursor-pointer"
              >
                <i className="fa-solid fa-pen-to-square" aria-hidden="true" />
                <span>{r.writeButton}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFC] p-8 text-center space-y-2.5">
            <div className="size-10 mx-auto rounded-full bg-white border border-slate-200/80 text-slate-400 flex items-center justify-center">
              <i className="fa-regular fa-comment-dots text-base" aria-hidden="true" />
            </div>
            <h3 className="text-sm font-bold text-[#10243A]">
              {hasActiveFilters ? r.emptyFilteredTitle : r.emptyTitle}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              {hasActiveFilters ? r.emptyFilteredDesc : r.emptyDesc}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#10243A] cursor-pointer"
              >
                {r.resetFilter}
              </button>
            ) : (
              !ownedReview && (
                <button
                  type="button"
                  onClick={handleOpenCreateModal}
                  className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0194F3] hover:bg-[#0084DE] text-white text-xs font-bold cursor-pointer"
                >
                  <i className="fa-solid fa-pen-to-square" aria-hidden="true" />
                  <span>{r.writeButton}</span>
                </button>
              )
            )}
          </div>
        )
      ) : visibleItems.length > 0 || totalPages > 1 ? (
        <div className="space-y-4">
          {visibleItems.map((review) => {
            const isOwner = Boolean(user && review.userId === user.id);
            return (
              <div
                key={review.id}
                className="p-4 rounded-xl border border-slate-200/80 bg-white"
              >
                <ReviewCard
                  review={review}
                  isOwner={isOwner}
                  isConfirmingDelete={confirmDeleteId === review.id}
                  isDeleting={deleteMutation.isPending}
                  onEdit={() => handleOpenEditModal(review)}
                  onRequestDelete={() => setConfirmDeleteId(review.id)}
                  onCancelDelete={() => setConfirmDeleteId(null)}
                  onConfirmDelete={() => deleteMutation.mutate(review.id)}
                  onPhotoClick={(images, index) =>
                    setLightboxState({ images, index })
                  }
                />
              </div>
            );
          })}

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-3 border-t border-slate-100 text-xs">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                {r.prevPage}
              </button>
              <span className="text-slate-500 font-medium tabular-nums">
                {t("place.reviews.pageInfo", { page, totalPages })}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                {r.nextPage}
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* Google Maps Reference Reviews (Only shown when crawled externalReviews exist & unfiltered) */}
      {!hasActiveFilters && externalReviews.length > 0 && (
        <div className="pt-4 border-t border-slate-200/80 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-[#10243A]">
                {r.externalHeading}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {r.externalDisclaimer}
              </p>
            </div>
            {externalSourceUrl && (
              <a
                href={externalSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F0F7FF] hover:text-[#0194F3] hover:border-[#0194F3]/40 text-xs font-semibold text-[#10243A] transition-colors shrink-0"
              >
                <span>{r.viewOnGoogleMaps}</span>
                <i
                  className="fa-solid fa-arrow-up-right-from-square text-[10px]"
                  aria-hidden="true"
                />
              </a>
            )}
          </div>

          <div className="space-y-3.5">
            {externalReviews.map((ext, idx) => {
              const initialLetter =
                ext.authorName.trim().charAt(0).toUpperCase() ||
                PLACE_REVIEW_UI_CONFIG.FALLBACK_AVATAR_INITIAL;
              return (
                <article
                  key={`${ext.authorName}-${idx}`}
                  className="p-4 rounded-xl border border-slate-200/80 bg-[#F8FAFC] space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="size-9 rounded-full bg-white border border-slate-200/90 text-[#10243A] font-extrabold text-xs flex items-center justify-center shrink-0">
                        {initialLetter}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[#10243A] truncate">
                          {ext.authorName}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5">
                          <RatingStars rating={ext.rating} size="sm" />
                          {ext.relativeTime && (
                            <span className="text-[11px] font-medium text-slate-500">
                              {ext.relativeTime}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200/80 text-[11px] font-semibold text-slate-600 shrink-0">
                      <i
                        className="fa-solid fa-location-dot text-[#0194F3] text-[10px]"
                        aria-hidden="true"
                      />
                      <span>{r.externalSourceBadge}</span>
                    </span>
                  </div>

                  {ext.comment && (
                    <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                      {ext.comment}
                    </p>
                  )}

                  {ext.images && ext.images.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {ext.images.map((imgUrl, imgIdx) => (
                        <button
                          key={`${imgUrl}-${imgIdx}`}
                          type="button"
                          onClick={() =>
                            setLightboxState({
                              images: ext.images,
                              index: imgIdx,
                            })
                          }
                          aria-label={t("place.reviews.photoAlt", {
                            index: imgIdx + 1,
                          })}
                          className="size-20 rounded-xl overflow-hidden border border-slate-200/80 hover:opacity-90 transition-opacity cursor-pointer shrink-0 bg-slate-100"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={imgUrl}
                            alt={t("place.reviews.photoAlt", {
                              index: imgIdx + 1,
                            })}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* Write / Edit Review Dialog */}
      {isModalOpen && (
        <ReviewFormDialog
          placeName={placeName}
          initialReview={editingReview}
          isSubmitting={createMutation.isPending || updateMutation.isPending}
          onClose={() => {
            if (createMutation.isPending || updateMutation.isPending) return;
            setIsModalOpen(false);
            setEditingReview(null);
          }}
          onSubmit={handleModalSubmit}
        />
      )}

      {/* Photo Lightbox */}
      <PlacePhotoLightboxModal
        placeName={placeName}
        images={lightboxState?.images ?? []}
        open={lightboxState !== null}
        activeIndex={lightboxState?.index ?? 0}
        onActiveIndexChange={(idx) =>
          setLightboxState((prev) => (prev ? { ...prev, index: idx } : null))
        }
        onClose={() => setLightboxState(null)}
      />
    </section>
  );
}

interface ReviewCardProps {
  review: PlaceReviewItem;
  isOwner: boolean;
  isConfirmingDelete: boolean;
  isDeleting: boolean;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onPhotoClick: (images: string[], index: number) => void;
}

function ReviewCard({
  review,
  isOwner,
  isConfirmingDelete,
  isDeleting,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onPhotoClick,
}: ReviewCardProps) {
  const { locale, t, messages } = useI18n();
  const r = messages.place.reviews;
  const authorName = review.user?.fullName || r.anonymousAuthor;
  const initialLetter =
    authorName.trim().charAt(0).toUpperCase() ||
    PLACE_REVIEW_UI_CONFIG.FALLBACK_AVATAR_INITIAL;

  return (
    <article className="space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {review.user?.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={review.user.avatarUrl}
              alt={authorName}
              className="size-9 rounded-full object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="size-9 rounded-full bg-[#E8F4FD] border border-sky-200/80 text-[#0194F3] font-extrabold text-xs flex items-center justify-center shrink-0">
              {initialLetter}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#10243A] truncate">
              {authorName}
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <RatingStars rating={review.rating} size="sm" />
              <span className="text-[11px] font-medium text-slate-500">
                {formatRelativeTime(review.createdAt, locale)}
              </span>
            </div>
          </div>
        </div>

        {isOwner && (
          <div className="flex items-center gap-1.5 text-xs">
            {isConfirmingDelete ? (
              <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">
                <span className="text-[11px] font-semibold text-rose-800">
                  {r.confirmDeletePrompt}
                </span>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={onCancelDelete}
                  className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-bold text-slate-700 cursor-pointer"
                >
                  {r.cancelDelete}
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={onConfirmDelete}
                  className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                >
                  {r.confirmDelete}
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onEdit}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-[#10243A] cursor-pointer"
                >
                  {r.edit}
                </button>
                <button
                  type="button"
                  onClick={onRequestDelete}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-xs font-semibold text-slate-600 transition-colors cursor-pointer"
                >
                  {r.delete}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {review.comment && (
        <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
          {review.comment}
        </p>
      )}

      {review.images && review.images.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {review.images.map((imgUrl, idx) => (
            <button
              key={imgUrl}
              type="button"
              onClick={() => onPhotoClick(review.images, idx)}
              aria-label={t("place.reviews.photoAlt", { index: idx + 1 })}
              className="size-20 rounded-xl overflow-hidden border border-slate-200/80 hover:opacity-90 transition-opacity cursor-pointer shrink-0 bg-slate-100"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imgUrl}
                alt={t("place.reviews.photoAlt", { index: idx + 1 })}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

interface ReviewFormDialogProps {
  placeName: string;
  initialReview: PlaceReviewItem | null;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (payload: CreatePlaceReviewPayload) => Promise<void>;
}

function ReviewFormDialog({
  placeName,
  initialReview,
  isSubmitting,
  onClose,
  onSubmit,
}: ReviewFormDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { t, messages } = useI18n();
  const r = messages.place.reviews;

  const [rating, setRating] = useState<number>(
    initialReview?.rating ?? PLACE_REVIEW_UI_CONFIG.MAX_RATING
  );
  const [comment, setComment] = useState<string>(initialReview?.comment ?? "");
  const [images, setImages] = useState<string[]>(initialReview?.images ?? []);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const starLabelKey = String(rating) as keyof typeof r.starLabels;

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const remainingSlots = PLACE_REVIEW_UI_CONFIG.MAX_IMAGES - images.length;
    const candidates = Array.from(fileList).slice(0, remainingSlots);
    e.target.value = "";

    const validFiles: File[] = [];
    for (const file of candidates) {
      const mime = (file.type || "").toLowerCase().trim();
      if (mime.startsWith("video/")) {
        toast.error(r.errorVideoNotSupported);
        continue;
      }
      if (!PLACE_PHOTO_UPLOAD_CONFIG.ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
        toast.error(r.errorInvalidFormat);
        continue;
      }
      if (file.size > PLACE_PHOTO_UPLOAD_CONFIG.MAX_FILE_SIZE_BYTES) {
        toast.error(
          t("place.reviews.errorFileTooLarge", {
            maxMb: PLACE_PHOTO_UPLOAD_CONFIG.MAX_FILE_SIZE_MB,
          })
        );
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) return;

    setIsUploading(true);
    setUploadProgress(0);
    try {
      const res = await communityService.uploadMedia(validFiles, (pct) =>
        setUploadProgress(pct)
      );
      const uploadedUrls = (res.items || [])
        .map((item) => item.url)
        .filter(Boolean);
      setImages((prev) =>
        Array.from(new Set([...prev, ...uploadedUrls])).slice(
          0,
          PLACE_REVIEW_UI_CONFIG.MAX_IMAGES
        )
      );
    } catch (err: unknown) {
      toast.error(
        err instanceof Error && err.message ? err.message : r.errorUploadFailed
      );
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    try {
      await onSubmit({
        rating,
        comment: comment.trim() || null,
        images,
      });
    } catch (err: unknown) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : r.errorSaveFallback
      );
    }
  };

  return (
    <AppModalPortal
      open={true}
      onClose={onClose}
      disableClose={isSubmitting || isUploading}
      ariaLabelledBy="place-review-modal-title"
      maxWidthClass="max-w-[540px]"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-100 bg-[#F8FAFC] flex items-center justify-between shrink-0">
        <div className="min-w-0">
          <h3
            id="place-review-modal-title"
            className="text-base font-bold text-[#10243A] truncate"
          >
            {initialReview ? r.modalEditTitle : r.modalCreateTitle}
          </h3>
          <p className="text-xs text-slate-500 truncate mt-0.5">{placeName}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting || isUploading}
          aria-label={r.closeModalAria}
          className="size-8 rounded-full bg-white border border-slate-200 hover:bg-slate-100 inline-flex items-center justify-center text-slate-500 hover:text-[#10243A] cursor-pointer disabled:opacity-50 shrink-0"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Form Body */}
      <form
        onSubmit={handleFormSubmit}
        className="p-5 space-y-4 overflow-y-auto flex-1"
      >
        <div className="space-y-2">
          <label className="block text-xs font-extrabold text-[#10243A]">
            {r.ratingLabel}
          </label>
          <div className="flex items-center gap-3 p-3 rounded-xl bg-[#F8FAFC] border border-slate-200/80">
            <RatingStars
              rating={rating}
              interactive={true}
              size="lg"
              onRatingChange={setRating}
            />
            <span className="text-xs font-bold text-[#10243A]">
              {r.starLabels[starLabelKey]}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label
              htmlFor="place-review-comment"
              className="font-extrabold text-[#10243A]"
            >
              {r.commentLabel}
            </label>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {comment.length}/{PLACE_REVIEW_UI_CONFIG.MAX_COMMENT_LENGTH}
            </span>
          </div>
          <textarea
            id="place-review-comment"
            rows={4}
            maxLength={PLACE_REVIEW_UI_CONFIG.MAX_COMMENT_LENGTH}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={r.commentPlaceholder}
            className="w-full p-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm text-[#10243A] placeholder:text-slate-400 focus:outline-none focus:border-[#0194F3] focus:bg-white resize-none leading-relaxed transition-colors"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-[#10243A]">
              {t("place.reviews.photosLabel", {
                max: PLACE_REVIEW_UI_CONFIG.MAX_IMAGES,
              })}
            </span>
            {images.length < PLACE_REVIEW_UI_CONFIG.MAX_IMAGES && (
              <button
                type="button"
                disabled={isUploading || isSubmitting}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F0F7FF] hover:text-[#0194F3] hover:border-[#0194F3]/40 text-xs font-semibold text-[#10243A] transition-colors cursor-pointer disabled:opacity-50"
              >
                <i className="fa-solid fa-camera" aria-hidden="true" />
                <span>
                  {isUploading
                    ? t("place.reviews.uploadingPhotos", {
                        progress: uploadProgress,
                      })
                    : r.addPhotos}
                </span>
              </button>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={PLACE_PHOTO_UPLOAD_CONFIG.ACCEPT_ATTR}
            onChange={handlePhotoUpload}
            className="hidden"
          />

          {images.length > 0 && (
            <div className="flex flex-wrap gap-2.5">
              {images.map((url, idx) => (
                <div
                  key={url}
                  className="relative size-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={url}
                    alt={t("place.reviews.photoAlt", { index: idx + 1 })}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setImages((prev) => prev.filter((item) => item !== url))
                    }
                    aria-label={r.removePhotoAria}
                    className="absolute top-1 right-1 size-5 rounded-full bg-slate-900/75 text-white flex items-center justify-center text-[10px] hover:bg-rose-600 cursor-pointer"
                  >
                    <i className="fa-solid fa-xmark" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {submitError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900"
          >
            <i
              className="fa-solid fa-circle-exclamation text-rose-500 mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span className="leading-relaxed">{submitError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-3.5 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || isUploading}
            className="h-9 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#10243A] cursor-pointer disabled:opacity-50"
          >
            {r.cancel}
          </button>
          <button
            type="submit"
            disabled={isSubmitting || isUploading}
            className="h-9 px-5 rounded-xl bg-[#0194F3] hover:bg-[#0084DE] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-[0_2px_8px_rgba(1,148,243,0.28)] cursor-pointer disabled:opacity-50"
          >
            {isSubmitting && <Loader2 className="size-3.5 animate-spin" />}
            <span>
              {isSubmitting
                ? r.submitting
                : initialReview
                  ? r.submitSave
                  : r.submitCreate}
            </span>
          </button>
        </div>
      </form>
    </AppModalPortal>
  );
}

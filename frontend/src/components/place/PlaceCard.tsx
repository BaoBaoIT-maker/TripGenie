"use client";

import { useState, useMemo, memo } from "react";
import Link from "next/link";
import Image from "next/image";
import dynamic from "next/dynamic";
import { Place } from "@/types/place";
import { Badge } from "@/components/ui/badge";
import { RatingStars } from "@/components/common/RatingStars";
import { cn } from "@/lib/utils";
import { routingService } from "@/services/routing.service";
import { useAuth } from "@/features/auth/hooks/use-auth";
import { useSavedPlaceIds, useToggleFavorite } from "@/features/collections/hooks/use-collections";
import { collectionService, DEFAULT_COLLECTION_TITLE } from "@/services/collection.service";

const SaveToCollectionModal = dynamic(
  () =>
    import("@/features/collections/components/SaveToCollectionModal").then(
      (m) => m.SaveToCollectionModal
    ),
  { ssr: false }
);
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import {
  getPlaceCategoryLabel,
  getPlaceCityLabel,
  getPlaceDisplayName,
  getPlacePriceRangeText,
} from "@/i18n";

interface PlaceCardProps {
  place: Place;
  className?: string;
  onContributePhoto?: (place: Place) => void;
  userLocation?: { latitude: number; longitude: number } | null;
  onCardClick?: (e: React.MouseEvent, place: Place) => void;
  isSelected?: boolean;
  currentCollectionId?: string | null;
  collectionName?: string;
  priority?: boolean;
}

export const PlaceCard = memo(function PlaceCard({
  place,
  className,
  onContributePhoto,
  userLocation,
  onCardClick,
  isSelected,
  currentCollectionId,
  collectionName,
  priority = false,
}: PlaceCardProps) {
  const { user } = useAuth();
  const { locale, t, messages } = useI18n();
  const p = messages.place;
  const isAuthenticated = Boolean(user);
  const { data: savedIdsSet } = useSavedPlaceIds({ enabled: isAuthenticated });
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [isCheckingCollections, setIsCheckingCollections] = useState(false);
  const displayName = getPlaceDisplayName(place, locale);
  const categoryDisplay = getPlaceCategoryLabel(place, locale);
  const cityDisplay = getPlaceCityLabel(place, locale);
  const priceDisplay = getPlacePriceRangeText(place.priceLevel, locale, place.priceRangeText);
  const localizedDesc =
    place.translations?.[locale]?.description?.trim() ||
    (locale !== "vi" ? place.translations?.en?.description?.trim() : "") ||
    (locale === "en" && typeof place.attributes?.descriptionEn === "string"
      ? place.attributes.descriptionEn.trim()
      : "");
  const displayTagline = localizedDesc
    ? localizedDesc.slice(0, 110) + (localizedDesc.length > 110 ? "..." : "")
    : place.tagline;

  const toggleMutation = useToggleFavorite({
    onSaved: (data) => {
      if (data.isSaved) {
        toast.success(
          t("place.savedToCollection", {
            name: displayName,
            collection: collectionName || DEFAULT_COLLECTION_TITLE,
          }),
          {
            action: {
              label: p.changeCollection,
              onClick: () => setIsSaveModalOpen(true),
            },
          }
        );
      } else {
        toast.info(
          collectionName
            ? t("place.removedFromCollection", {
                name: displayName,
                collection: collectionName,
              })
            : t("place.unsavedPlace", { name: displayName })
        );
      }
    },
  });

  const isBookmarked = isAuthenticated
    ? (currentCollectionId ? true : (savedIdsSet?.has(place.id) ?? false))
    : false;
  const [imgError, setImgError] = useState(false);

  // Prefer server-computed spatial distance (e.g. from searched landmark/GPS/pin) over client GPS fallback
  const distanceKm = useMemo(() => {
    if (typeof place.distanceKm === "number") {
      return place.distanceKm;
    }
    if (userLocation && place.latitude && place.longitude) {
      return routingService.calculateDirectDistanceKm(userLocation, {
        latitude: place.latitude,
        longitude: place.longitude,
      });
    }
    return null;
  }, [userLocation, place.latitude, place.longitude, place.distanceKm]);

  const toggleBookmark = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isAuthenticated) {
      toast.info(p.loginToSave);
      return;
    }
    if (toggleMutation.isPending || isCheckingCollections) return;

    if (currentCollectionId) {
      toggleMutation.mutate({ placeId: place.id, collectionId: currentCollectionId });
      return;
    }

    if (!isBookmarked) {
      toggleMutation.mutate({ placeId: place.id });
      return;
    }

    // Is currently bookmarked in 1 or more collections
    try {
      setIsCheckingCollections(true);
      const containing = await collectionService.getCollectionsContainingPlace(place.id);
      if (containing && containing.length > 1) {
        setIsSaveModalOpen(true);
      } else {
        toggleMutation.mutate({ placeId: place.id });
      }
    } catch {
      toggleMutation.mutate({ placeId: place.id });
    } finally {
      setIsCheckingCollections(false);
    }
  };

  const handleCardInteraction = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("button")) return;
    if (onCardClick) {
      onCardClick(e, place);
    }
  };

  const hasValidImage = Boolean(place.coverImage && !imgError);

  return (
    <div
      onClick={handleCardInteraction}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-2xl border bg-white transition-all duration-200 hover:shadow-xl cursor-pointer",
        isSelected
          ? "border-[#0194F3] ring-2 ring-[#0194F3] ring-offset-2 ring-offset-background shadow-lg"
          : "border-slate-200/80 hover:border-slate-300 shadow-2xs",
        className
      )}
    >
      {/* Card Image / Visual Header */}
      <div className="relative block h-44 sm:h-48 w-full overflow-hidden bg-slate-100">
        {/* Main Clickable Background to Detail Page */}
        <Link
          href={`/places/${place.slug}`}
          onClick={handleCardInteraction}
          className="absolute inset-0 z-0"
          aria-label={t("place.viewDetailsAria", { name: displayName })}
        >
          {hasValidImage ? (
            <>
              <Image
                src={place.coverImage}
                alt={displayName}
                fill
                priority={priority}
                unoptimized={
                  place.coverImage.includes("wikimedia.org") ||
                  place.coverImage.includes("wikipedia.org")
                }
                sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                className="object-cover transition-transform duration-500 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105 motion-reduce:transform-none"
                onError={() => setImgError(true)}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/30" />
            </>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-4 bg-slate-100 text-center transition-colors group-hover:bg-slate-200/70">
              <div className="size-10 rounded-full bg-white shadow-xs flex items-center justify-center text-slate-400 mb-1.5">
                <i className="fa-solid fa-camera text-base" />
              </div>
              <span className="text-xs font-semibold text-slate-700">
                {p.noRealPhoto}
              </span>
              <span className="text-[11px] text-slate-400 line-clamp-1">
                {p.beFirstToShare}
              </span>
            </div>
          )}
        </Link>

        {/* Contribute Photo Button Overlay (only rendered when callback provided and image missing) */}
        {!hasValidImage && onContributePhoto && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 z-10 pointer-events-auto">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onContributePhoto(place);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/95 hover:bg-white border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-800 shadow-xs transition-colors cursor-pointer"
            >
              <i className="fa-solid fa-cloud-arrow-up text-xs text-[#0194F3]" />
              <span>{p.contributePhoto}</span>
            </button>
          </div>
        )}

        {/* Top Badges & Optional Bookmark Action */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none z-10">
          <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
            <Badge
              variant="secondary"
              className="bg-black/50 text-white border border-white/20 backdrop-blur-md text-[11px] font-bold py-0.5 px-2.5 shadow-xs"
            >
              {categoryDisplay}
            </Badge>

            {place.matchScore && (
              <Badge className="bg-[#0194F3] text-white backdrop-blur-md text-[11px] font-bold py-0.5 px-2 shadow-xs gap-1.5">
                <i className="fa-solid fa-wand-magic-sparkles text-[10px]" />
                <span>{t("place.matchPercent", { score: place.matchScore })}</span>
              </Badge>
            )}
          </div>

          {/* Bookmark Button */}
          <button
            type="button"
            onClick={toggleBookmark}
            disabled={toggleMutation.isPending || isCheckingCollections}
            className={cn(
              "pointer-events-auto flex min-h-[40px] min-w-[40px] items-center justify-center rounded-full backdrop-blur-md transition-colors duration-150 motion-reduce:transition-none active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0194F3] shadow-xs cursor-pointer",
              isBookmarked
                ? "bg-rose-500 text-white shadow-md hover:bg-rose-600"
                : "bg-white/90 text-slate-600 hover:bg-white hover:text-rose-500 shadow-xs"
            )}
            aria-label={
              isBookmarked
                ? currentCollectionId
                  ? t("place.removeFromCollectionAria", {
                      collection: collectionName || "",
                    })
                  : p.unsaveAria
                : p.saveAria
            }
            title={
              isBookmarked
                ? currentCollectionId
                  ? t("place.removeFromCollectionAria", {
                      collection: collectionName || "",
                    })
                  : p.unsaveAria
                : p.saveAria
            }
          >
            <i
              className={cn(
                "fa-solid fa-heart text-sm transition-transform",
                isBookmarked ? "text-white scale-110" : "text-slate-600 group-hover/btn:text-rose-500"
              )}
            />
          </button>
        </div>

        {/* Bottom Image Info: Price, City & Distance (when image present) */}
        {hasValidImage && (
          <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs font-medium z-10 pointer-events-none">
            <div className="flex items-center gap-1.5 text-white drop-shadow-sm">
              <div className="flex items-center gap-1">
                <i className="fa-solid fa-location-dot text-[#0194F3] text-xs shrink-0 drop-shadow-xs" />
                <span>{cityDisplay}</span>
              </div>
              {distanceKm !== null && distanceKm > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md bg-black/65 text-white font-semibold px-2 py-0.5 backdrop-blur-xs text-[10px] border border-white/20 shadow-2xs">
                  <i className="fa-solid fa-route text-[#0194F3] text-[10px] shrink-0" />
                  <span>~{routingService.formatDistanceKm(distanceKm, locale)}</span>
                </span>
              )}
            </div>
            {priceDisplay ? (
              <span className="rounded-md bg-black/60 text-white px-2 py-0.5 backdrop-blur-xs text-[11px]">
                {priceDisplay}
              </span>
            ) : null}
          </div>
        )}
      </div>

      {/* Card Body */}
      <div className="flex flex-1 flex-col p-4 sm:p-5 justify-between space-y-3">
        <div className="space-y-1.5">
          <Link href={`/places/${place.slug}`} onClick={handleCardInteraction}>
            <h3 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 transition-colors group-hover:text-[#0194F3] line-clamp-1">
              {displayName}
            </h3>
          </Link>

          {displayTagline && (
            <p className="text-xs text-slate-500 line-clamp-2 leading-relaxed">
              {displayTagline}
            </p>
          )}
        </div>

        {/* Footer info: Rating & Reviews */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
          {place.rating > 0 ? (
            <RatingStars
              rating={place.rating}
              showValue
              reviewCount={place.reviewCount}
              size="sm"
            />
          ) : (
            <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              {p.newNoReviews}
            </span>
          )}

          <Link
            href={`/places/${place.slug}`}
            onClick={handleCardInteraction}
            className="font-bold text-[#0194F3] hover:underline text-xs"
          >
            {p.details} <span className="inline-block transition-transform duration-200 group-hover:translate-x-[3px] motion-reduce:transform-none" aria-hidden="true">→</span>
          </Link>
        </div>
      </div>

      {/* Save to Collection Modal */}
      {isSaveModalOpen && (
        <SaveToCollectionModal
          place={place}
          isOpen={isSaveModalOpen}
          onClose={() => setIsSaveModalOpen(false)}
        />
      )}
    </div>
  );
});

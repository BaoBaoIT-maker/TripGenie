'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AppModalPortal } from '@/components/common/AppModalPortal';
import { getPlaceDisplayAddress, getPlaceDisplayName, useI18n } from '@/i18n';
import { placeService } from '@/services/place.service';
import {
  useLodgingSuggestionsQuery,
  usePrefetchLodgingSuggestions,
  useUpdateLodging,
} from '../../hooks/use-itinerary-planner';
import { formatVnd } from '../../model/itinerary-format';
import type {
  ItineraryDay,
  ItineraryDayLodging,
  ItineraryLodgingSuggestionItem,
} from '@/types/itinerary';
import type { Place } from '@/types/place';

/** Slugs and name keywords that identify lodging places — mirrors backend ITINERARY_PLANNING_CONFIG.LODGING */
const LODGING_SLUGS = ['khach-san', 'homestay'] as const;
const LODGING_KEYWORDS = [
  'khách sạn',
  'khach san',
  'homestay',
  'resort',
  'lưu trú',
  'nha nghi',
  'villa',
  'hostel',
  'hotel',
] as const;
const EXCLUDED_SLUGS = ['spa'] as const;

function isLodgingPlace(place: Place): boolean {
  const cat = `${place.category || ''} ${place.categoryLabel || ''}`.toLowerCase();
  if (EXCLUDED_SLUGS.some((ex) => cat.includes(ex))) return false;
  if (LODGING_SLUGS.some((s) => cat.includes(s))) return true;
  const name = place.name.toLowerCase();
  return LODGING_KEYWORDS.some((kw) => cat.includes(kw) || name.includes(kw));
}

interface LodgingPickerDialogProps {
  open: boolean;
  onClose: () => void;
  itineraryId: string;
  initialNight: number;
  totalNights: number;
  budgetLevel?: string;
  destinationCity?: string | null;
  days?: ItineraryDay[];
}

type SuggestionGroupKey = 'nearest' | 'bestValue' | 'topRated';
type TargetSelectionMode = 'all' | number;

const GROUP_TABS: ReadonlyArray<{
  key: SuggestionGroupKey;
  icon: string;
}> = [
  {
    key: 'nearest',
    icon: 'fa-solid fa-location-crosshairs',
  },
  {
    key: 'bestValue',
    icon: 'fa-solid fa-scale-balanced',
  },
  {
    key: 'topRated',
    icon: 'fa-solid fa-award',
  },
];

export function LodgingPickerDialog({
  open,
  onClose,
  itineraryId,
  initialNight,
  totalNights,
  budgetLevel = 'MEDIUM',
  destinationCity,
  days = [],
}: LodgingPickerDialogProps) {
  const { t, locale } = useI18n();
  const rawTotalNights = Number(totalNights);
  const clampedTotalNights =
    Number.isFinite(rawTotalNights) && rawTotalNights >= 1
      ? Math.trunc(rawTotalNights)
      : 1;

  const rawInitialNight = Number(initialNight);
  const safeInitialNight =
    Number.isFinite(rawInitialNight) && rawInitialNight >= 1
      ? Math.max(1, Math.min(clampedTotalNights, Math.trunc(rawInitialNight)))
      : 1;

  const [selectedNight, setSelectedNight] = useState<number>(safeInitialNight);
  const [targetMode, setTargetMode] = useState<TargetSelectionMode>(
    clampedTotalNights > 1 ? safeInitialNight : 'all',
  );
  const [activeGroup, setActiveGroup] = useState<SuggestionGroupKey>('nearest');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Place[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const prefetchNight = usePrefetchLodgingSuggestions(itineraryId, budgetLevel);

  // Warm Night 1 cache in the background when viewing a multi-day itinerary
  useEffect(() => {
    if (days.length > 1) {
      prefetchNight(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itineraryId, budgetLevel, days.length]);

  const [prevOpen, setPrevOpen] = useState(open);
  const [prevSafeInitialNight, setPrevSafeInitialNight] = useState(safeInitialNight);
  const [prevClampedTotalNights, setPrevClampedTotalNights] = useState(clampedTotalNights);
  if (
    open !== prevOpen ||
    safeInitialNight !== prevSafeInitialNight ||
    clampedTotalNights !== prevClampedTotalNights
  ) {
    setPrevOpen(open);
    setPrevSafeInitialNight(safeInitialNight);
    setPrevClampedTotalNights(clampedTotalNights);
    if (!open) {
      setSearchQuery('');
      setSearchResults([]);
      setIsSearching(false);
      setActiveGroup('nearest');
    } else {
      setSelectedNight(safeInitialNight);
      setTargetMode(clampedTotalNights > 1 ? safeInitialNight : 'all');
    }
  }

  useEffect(() => {
    if (!open) return;

    // Prefetch all remaining nights so switching tabs is instantaneous
    for (let n = 1; n <= clampedTotalNights; n++) {
      if (n !== safeInitialNight) {
        prefetchNight(n);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, safeInitialNight, clampedTotalNights]);

  const nightList = useMemo(
    () => Array.from({ length: clampedTotalNights }, (_, i) => i + 1),
    [clampedTotalNights],
  );

  const lodgingByNight = useMemo(() => {
    const map = new Map<number, ItineraryDayLodging>();
    for (const d of days) {
      if (d.lodging && !d.lodging.isCheckOutDay) {
        map.set(d.lodging.nightNumber, d.lodging);
      }
    }
    return map;
  }, [days]);

  const {
    data: suggestions,
    isLoading,
    isError,
    refetch,
  } = useLodgingSuggestionsQuery(
    itineraryId,
    open ? selectedNight : null,
    budgetLevel,
  );

  const updateLodgingMutation = useUpdateLodging(itineraryId);

  const canSearch = open && searchQuery.trim().length >= 2;
  const [prevCanSearch, setPrevCanSearch] = useState(canSearch);
  if (canSearch !== prevCanSearch) {
    setPrevCanSearch(canSearch);
    if (!canSearch) {
      setSearchResults([]);
      setIsSearching(false);
    }
  }

  useEffect(() => {
    const q = searchQuery.trim();
    if (!open || q.length < 2) {
      return;
    }

    let active = true;
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const keyword = destinationCity ? `${q} ${destinationCity}` : q;
        const places = await placeService.getPlaces({ keyword });
        if (active) {
          const filtered = (Array.isArray(places) ? places : []).filter(
            isLodgingPlace,
          );
          setSearchResults(filtered.length > 0 ? filtered : places.slice(0, 8));
        }
      } catch {
        if (active) setSearchResults([]);
      } finally {
        if (active) setIsSearching(false);
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, open, destinationCity]);

  const activeItems: ItineraryLodgingSuggestionItem[] = useMemo(() => {
    if (!suggestions) return [];
    return suggestions[activeGroup] ?? [];
  }, [suggestions, activeGroup]);

  const handleChooseNightButton = (nightNum: number) => {
    setSelectedNight(nightNum);
    setTargetMode(nightNum);
  };

  const handleChooseApplyAllMode = () => {
    setTargetMode('all');
  };

  const handleSelectPlace = async (
    target:
      | {
          id: string;
          name: string;
          address?: string | null;
          latitude?: number;
          longitude?: number;
          ratingAvg?: number | null;
          imageUrl?: string | null;
          pricePerNight?: number | null;
        }
      | {
          placeId: string;
          name: string;
          address?: string | null;
          latitude?: number;
          longitude?: number;
          ratingAvg?: number | null;
          imageUrl?: string | null;
          pricePerNight?: number | null;
        },
  ) => {
    if (updateLodgingMutation.isPending) return;
    const placeId = 'placeId' in target ? target.placeId : target.id;
    if (!placeId) return;

    setSelectingId(placeId);

    const rawSelected = Number(selectedNight);
    const validSelected =
      Number.isFinite(rawSelected) && rawSelected >= 1
        ? Math.max(1, Math.min(clampedTotalNights, Math.trunc(rawSelected)))
        : 1;

    const isAll = targetMode === 'all';
    const fromNight = isAll ? 1 : validSelected;
    const toNight = isAll ? clampedTotalNights : validSelected;

    try {
      await updateLodgingMutation.mutateAsync({
        placeId,
        fromNight,
        toNight,
        optimisticLodging: {
          name: target.name,
          address: target.address ?? null,
          latitude:
            target.latitude != null ? Number(target.latitude) : undefined,
          longitude:
            target.longitude != null ? Number(target.longitude) : undefined,
          ratingAvg: target.ratingAvg ?? null,
          pricePerNight: target.pricePerNight ?? null,
          imageUrl: target.imageUrl ?? null,
        },
      });

      if (isAll || clampedTotalNights === 1) {
        toast.success(
          t('planner.lodging.appliedAllToast', { nights: clampedTotalNights }),
        );
      } else {
        toast.success(
          t('planner.lodging.appliedSingleToast', { night: validSelected }),
        );
      }
      onClose();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('planner.lodging.updateError'),
      );
    } finally {
      setSelectingId(null);
    }
  };

  if (!open) return null;

  const isSearchMode = searchQuery.trim().length >= 2;
  const actionButtonLabel =
    targetMode === 'all' || clampedTotalNights === 1
      ? t('planner.common.apply')
      : t('planner.common.select');

  return (
    <AppModalPortal
      open={open}
      onClose={() => {
        if (!updateLodgingMutation.isPending) onClose();
      }}
      ariaLabelledBy="lodging-picker-title"
      maxWidthClass="max-w-xl"
    >
      {/* Header */}
      <div className="px-5 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200/80 bg-white flex items-center justify-between gap-3">
        <h2
          id="lodging-picker-title"
          className="text-base sm:text-lg font-bold text-slate-900 tracking-tight"
        >
          {t('planner.lodging.dialogTitle')}
        </h2>

        <button
          type="button"
          onClick={onClose}
          disabled={updateLodgingMutation.isPending}
          aria-label={t('planner.lodging.closeDialogAria')}
          className="size-8 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-[#10243A] flex items-center justify-center transition-colors cursor-pointer"
        >
          <i className="fa-solid fa-xmark text-sm" aria-hidden="true" />
        </button>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-[#10243A]">
        {/* Sleek Night Selection Filter Pills */}
        {clampedTotalNights > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              onClick={handleChooseApplyAllMode}
              className={`h-9 px-4 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                targetMode === 'all'
                  ? 'bg-[#0194F3] text-white shadow-sm'
                  : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
              }`}
            >
              <i className="fa-solid fa-layer-group text-[11px]" aria-hidden="true" />
              <span>{t('planner.lodging.allNights')}</span>
            </button>

            {nightList.map((nightNum) => {
              const isExplicitSingleNight = targetMode === nightNum;
              const assigned = lodgingByNight.get(nightNum);

              return (
                <button
                  key={nightNum}
                  type="button"
                  onClick={() => handleChooseNightButton(nightNum)}
                  className={`h-9 px-3.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                    isExplicitSingleNight
                      ? 'bg-[#0194F3] text-white shadow-sm'
                      : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                  }`}
                  title={
                    assigned
                      ? t('planner.lodging.chosenTitle', {
                          name: getPlaceDisplayName(assigned, locale),
                        })
                      : t('planner.common.nightLabel', { n: nightNum })
                  }
                >
                  <span>{t('planner.common.nightLabel', { n: nightNum })}</span>
                  {assigned && (
                    <span
                      className={`size-1.5 rounded-full ${
                        isExplicitSingleNight ? 'bg-white' : 'bg-[#0194F3]'
                      }`}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Free search input for pre-booked hotel */}
        <div className="relative">
          <i
            className="fa-solid fa-magnifying-glass text-xs text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('planner.lodging.searchPlaceholder')}
            className="w-full h-10 pl-9 pr-8 rounded-xl border border-[#CBD5E1] bg-white text-xs font-medium text-[#10243A] placeholder:text-slate-400 focus:outline-none focus:border-[#0194F3] focus:ring-2 focus:ring-[#0194F3]/20"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('planner.lodging.clearSearchAria')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 size-6 rounded-lg text-slate-400 hover:text-slate-700 flex items-center justify-center cursor-pointer"
            >
              <i className="fa-solid fa-xmark text-xs" aria-hidden="true" />
            </button>
          )}
        </div>

        {isSearchMode ? (
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-600">
              {t('planner.lodging.searchResultsTitle', { query: searchQuery.trim() })}
            </div>
            {isSearching ? (
              <div className="space-y-2">
                {[1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="h-20 rounded-2xl bg-slate-100 animate-pulse"
                  />
                ))}
              </div>
            ) : searchResults.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-600">
                {t('planner.lodging.noSearchResults')}
              </div>
            ) : (
              <div className="space-y-2">
                {searchResults.map((place) => {
                  const isBusy = selectingId === place.id;
                  const displayName = getPlaceDisplayName(place, locale);
                  const displayAddress = getPlaceDisplayAddress(place, locale);
                  return (
                    <div
                      key={place.id}
                      className="rounded-2xl border border-[#E2E8F0] bg-white p-3 sm:p-3.5 flex items-center justify-between gap-2.5 sm:gap-3 hover:border-[#0194F3]/50 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5 sm:space-y-1">
                        <div className="text-xs sm:text-sm font-bold text-[#10243A] truncate">
                          {displayName}
                        </div>
                        {displayAddress && (
                          <div className="text-[11px] sm:text-xs text-slate-600 truncate">
                            {displayAddress}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={updateLodgingMutation.isPending}
                        onClick={() => handleSelectPlace(place)}
                        className="h-8 sm:h-9 px-3 sm:px-3.5 rounded-xl bg-[#0194F3] hover:bg-[#0084DE] disabled:opacity-50 text-white text-xs font-bold shrink-0 cursor-pointer transition-colors"
                      >
                        {isBusy ? t('planner.common.saving') : actionButtonLabel}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* 3 Curated Group Tabs */}
            <div className="grid grid-cols-3 gap-1 sm:gap-1.5 p-1 bg-[#F8FAFC] rounded-xl border border-[#E2E8F0]">
              {GROUP_TABS.map((tab) => {
                const isSelected = activeGroup === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveGroup(tab.key)}
                    className={`py-2 px-1 sm:px-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1 sm:gap-1.5 min-w-0 ${
                      isSelected
                        ? 'bg-white text-[#0194F3] shadow-2xs border border-[#D0E7FF]'
                        : 'text-slate-600 hover:text-[#10243A]'
                    }`}
                  >
                    <i className={`${tab.icon} text-[11px] shrink-0`} aria-hidden="true" />
                    <span className="sm:hidden text-[11px] whitespace-nowrap">
                      {t(`planner.lodging.groups.${tab.key}.shortLabel`)}
                    </span>
                    <span className="hidden sm:inline truncate">
                      {t(`planner.lodging.groups.${tab.key}.label`)}
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="text-xs text-slate-600">
              {t(`planner.lodging.groups.${activeGroup}.desc`)}{' '}
              {t('planner.lodging.groupDescSuffix', { day: selectedNight })}
            </p>

            {/* 4-State Resilience: Loading, Error, Empty, Data */}
            {isLoading ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="h-22 rounded-2xl bg-slate-100 animate-pulse border border-slate-200/60"
                  />
                ))}
              </div>
            ) : isError ? (
              <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4 text-center space-y-2">
                <p className="text-xs font-semibold text-rose-800">
                  {t('planner.lodging.loadError')}
                </p>
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="px-3.5 py-1.5 rounded-xl bg-white border border-rose-300 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  {t('planner.common.retry')}
                </button>
              </div>
            ) : activeItems.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-600">
                {t('planner.lodging.noSuggestions')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeItems.map((item) => {
                  const isBusy = selectingId === item.placeId;
                  const displayName = getPlaceDisplayName(item, locale);
                  const displayAddress = getPlaceDisplayAddress(item, locale);
                  return (
                    <div
                      key={item.placeId}
                      className="rounded-2xl border border-[#E2E8F0] bg-white p-3 sm:p-3.5 flex items-center justify-between gap-2.5 sm:gap-3 hover:border-[#0194F3]/50 transition-all shadow-2xs"
                    >
                      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                        <div className="size-13 sm:size-14 rounded-xl bg-slate-100 overflow-hidden shrink-0 flex items-center justify-center border border-slate-200/70">
                          {item.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.imageUrl}
                              alt={displayName}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <i
                              className="fa-solid fa-hotel text-slate-400 text-base"
                              aria-hidden="true"
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-0.5 sm:space-y-1">
                          <div className="text-xs sm:text-sm font-bold text-[#10243A] truncate">
                            {displayName}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] sm:text-xs">
                            {item.ratingAvg != null && item.ratingAvg > 0 && (
                              <span className="inline-flex items-center gap-1 font-semibold text-amber-700 tabular-nums">
                                <i
                                  className="fa-solid fa-star text-[10px] text-amber-500"
                                  aria-hidden="true"
                                />
                                <span>{item.ratingAvg.toFixed(1)}</span>
                                {item.reviewCount != null && item.reviewCount > 0 && (
                                  <span className="text-slate-400 font-normal">
                                    ({item.reviewCount})
                                  </span>
                                )}
                              </span>
                            )}
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-semibold text-[#0194F3] tabular-nums">
                              {t('planner.lodging.distanceFromCenter', { km: item.distanceKm })}
                            </span>
                            {item.pricePerNight != null && item.pricePerNight > 0 && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-semibold text-slate-700 tabular-nums">
                                  ~{formatVnd(item.pricePerNight)}{t('planner.common.perNight')}
                                </span>
                              </>
                            )}
                          </div>

                          {displayAddress && (
                            <div className="text-[11px] text-slate-500 truncate">
                              {displayAddress}
                            </div>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={updateLodgingMutation.isPending}
                        onClick={() => handleSelectPlace(item)}
                        className="h-8 sm:h-9 px-3 sm:px-3.5 rounded-xl bg-[#0194F3] hover:bg-[#0084DE] disabled:opacity-50 text-white text-xs font-bold shrink-0 cursor-pointer transition-colors shadow-[0_2px_8px_rgba(1,148,243,0.25)]"
                      >
                        {isBusy ? t('planner.common.saving') : actionButtonLabel}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </AppModalPortal>
  );
}

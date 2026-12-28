"use client";

import { Suspense, useState, useEffect, useCallback, useMemo, useTransition, useRef } from "react";
import dynamic from "next/dynamic";
import { useSearchParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Search,
  Sparkles,
  RotateCcw,
  SlidersHorizontal,
  Loader2,
  MapPin,
  ChevronLeft,
  ChevronRight,
  List,
  Map as MapIcon,
  LocateFixed,
  Clock,
  Compass,
  Navigation,
  Star,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PlaceCard } from "@/components/place/PlaceCard";
import { ExploreCardListSkeleton } from "@/components/place/ExploreListSkeleton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/common/EmptyState";
import { VietMapLoader } from "@/components/map/VietMapLoader";

const ExploreFilterModal = dynamic(
  () => import("@/components/place/ExploreFilterModal").then((m) => m.ExploreFilterModal),
  { ssr: false }
);
const PhotoContributeModal = dynamic(
  () => import("@/components/place/PhotoContributeModal").then((m) => m.PhotoContributeModal),
  { ssr: false }
);
import {
  placeService,
  type BackendTravelAreaItem,
  type GeocodedLocation,
  type SearchQueryAnalysis,
} from "@/services/place.service";
import { Place } from "@/types/place";
import { DiscoveryPlace, RadiusKm, MAP_RADIUS_OPTIONS } from "@/features/map/types";
import { hasNearbyIntent, snapToRadiusKm } from "@/features/map/lib/search-intent";
import { SUPER_CATEGORIES, type SuperCategory } from "@/config/categories";
import { DEFAULT_MAP_CENTER } from "@/features/map/map-config";
import { useGeolocation } from "@/features/map/hooks/use-geolocation";
import { parseExploreQuery, type ExploreSort } from "@/features/map/lib/explore-query";
import { useI18n } from "@/i18n";
import {
  formatNumber,
  getPlaceCategoryLabel,
  getPlaceCityLabel,
  getPlaceDisplayName,
  getPlaceOpenStatusText,
  pickLocalizedName,
} from "@/i18n";

interface ExploreSearchBarProps {
  keyword: string;
  onSearch: (query: string) => void;
  onClear: () => void;
}

function ExploreSearchBar({ keyword, onSearch, onClear }: ExploreSearchBarProps) {
  const { messages } = useI18n();
  const ex = messages.explore;
  const suggestions = Object.values(ex.suggestions);
  const [inputValue, setInputValue] = useState(keyword);
  const [prevKeyword, setPrevKeyword] = useState(keyword);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  // Synchronize input value during render if parent keyword changes externally
  if (keyword !== prevKeyword) {
    setPrevKeyword(keyword);
    setInputValue(keyword);
  }

  // Close search suggestions when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsSearchFocused(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const handleExecute = (q: string) => {
    setIsSearchFocused(false);
    onSearch(q);
  };

  return (
    <div ref={searchContainerRef} className="relative flex-1">
      <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-slate-400 pointer-events-none" />
      <Input
        value={inputValue}
        onFocus={() => setIsSearchFocused(true)}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            handleExecute(inputValue);
          }
        }}
        placeholder={ex.searchPlaceholder}
        className="h-11 pl-9 pr-12 sm:pl-10 sm:pr-20 text-sm rounded-xl bg-slate-50 border-slate-200/80 focus:bg-white focus:border-[#0194F3] font-medium"
      />
      <div className="absolute right-1.5 sm:right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
        {inputValue && (
          <button
            type="button"
            onClick={() => {
              setInputValue("");
              onClear();
            }}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
            title={ex.clearSearchTitle}
          >
            <X className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => handleExecute(inputValue)}
          className="size-8 sm:size-auto sm:px-2.5 sm:py-1 rounded-lg bg-[#0194F3] hover:bg-sky-600 text-white text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center justify-center gap-1"
          title={ex.executeSearchAria}
          aria-label={ex.executeSearchAria}
        >
          <Search className="size-3.5 sm:hidden" />
          <span className="hidden sm:inline">{ex.searchShort}</span>
        </button>
      </div>

      {/* Search Suggestions Dropdown (appears only when input is focused) */}
      {isSearchFocused && (
        <div className="absolute top-full left-0 right-0 mt-2 z-30 bg-white rounded-2xl border border-slate-200 shadow-xl p-3 space-y-2 animate-in fade-in-50 zoom-in-95 duration-150">
          <div className="flex items-center justify-between px-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <Compass className="size-3.5 text-[#0194F3]" />
              <span>{ex.suggestionsHeading}</span>
            </span>
            <button
              type="button"
              onClick={() => setIsSearchFocused(false)}
              className="text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
            >
              {ex.close}
            </button>
          </div>
          <div className="space-y-1">
            {suggestions.map((sug, idx) => (
              <button
                key={idx}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setInputValue(sug);
                  handleExecute(sug);
                }}
                className="w-full text-left px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:bg-sky-50 hover:text-[#0194F3] transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Search className="size-3.5 text-slate-400 shrink-0" />
                <span className="truncate">{sug}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface MobileMapCarouselProps {
  places: Place[];
  selectedPlaceId: string | null;
  onSelectPlace: (place: Place) => void;
  onNavigateDetail: (place: Place) => void;
  onRequestDirections?: (place: Place) => void;
}

function MobileMapCarousel({
  places,
  selectedPlaceId,
  onSelectPlace,
  onNavigateDetail,
  onRequestDirections,
}: MobileMapCarouselProps) {
  const { locale, messages } = useI18n();
  const tb = messages.explore.toolbar;
  const containerRef = useRef<HTMLDivElement>(null);
  const isProgrammaticScrollRef = useRef(false);
  const scrollTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Auto-scroll selected card to center of carousel when selectedPlaceId changes
  useEffect(() => {
    if (!selectedPlaceId) return;
    const cardEl = document.getElementById(`mobile-carousel-card-${selectedPlaceId}`);
    if (cardEl) {
      isProgrammaticScrollRef.current = true;
      cardEl.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      const timer = setTimeout(() => {
        isProgrammaticScrollRef.current = false;
      }, 450);
      return () => clearTimeout(timer);
    }
  }, [selectedPlaceId]);

  // Synchronize map marker when user swipes through cards in carousel
  const handleScroll = () => {
    if (isProgrammaticScrollRef.current) return;
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);

    scrollTimeoutRef.current = setTimeout(() => {
      const container = containerRef.current;
      if (!container) return;

      const containerCenter =
        container.getBoundingClientRect().left + container.clientWidth / 2;
      let closestPlace: Place | null = null;
      let minDistance = Infinity;

      for (const place of places) {
        const el = document.getElementById(`mobile-carousel-card-${place.id}`);
        if (el) {
          const rect = el.getBoundingClientRect();
          const cardCenter = rect.left + rect.width / 2;
          const dist = Math.abs(cardCenter - containerCenter);
          if (dist < minDistance) {
            minDistance = dist;
            closestPlace = place;
          }
        }
      }

      if (closestPlace && closestPlace.id !== selectedPlaceId) {
        onSelectPlace(closestPlace);
      }
    }, 120);
  };

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      className="flex gap-2.5 overflow-x-auto snap-x snap-mandatory px-4 py-2 scrollbar-none pointer-events-auto"
    >
      {places.map((place) => {
        const isSelected = place.id === selectedPlaceId;
        return (
          <div
            key={place.id}
            id={`mobile-carousel-card-${place.id}`}
            onClick={() => {
              if (isSelected) {
                onNavigateDetail(place);
              } else {
                onSelectPlace(place);
              }
            }}
            className={cn(
              "w-[280px] sm:w-[320px] shrink-0 snap-center rounded-2xl p-2.5 transition-all duration-200 cursor-pointer flex gap-3 items-center",
              isSelected
                ? "bg-white shadow-xl border-2 border-[#0194F3] ring-2 ring-[#0194F3]/20 scale-[1.02]"
                : "bg-white/95 backdrop-blur-md shadow-md border border-slate-200/90 hover:border-slate-300 opacity-95 hover:opacity-100"
            )}
          >
            {/* Thumbnail */}
            <div className="relative size-18 rounded-xl overflow-hidden bg-slate-100 shrink-0">
              {place.coverImage ? (
                <img
                  src={place.coverImage}
                  alt={getPlaceDisplayName(place, locale)}
                  className="size-full object-cover"
                  loading="lazy"
                />
              ) : (
                <div className="size-full flex items-center justify-center text-slate-400">
                  <MapPin className="size-5 text-[#0194F3]" />
                </div>
              )}
            </div>

            {/* Information */}
            <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5 space-y-1">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold text-[#0194F3] uppercase tracking-wider truncate">
                  {getPlaceCategoryLabel(place, locale)}
                </span>
                {typeof place.rating === "number" && place.rating > 0 && (
                  <span className="flex items-center gap-0.5 text-[11px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-md shrink-0">
                    <Star className="size-3 fill-amber-500 text-amber-500" />
                    {place.rating.toFixed(1)}
                  </span>
                )}
              </div>

              <h4 className="font-bold text-xs sm:text-sm text-slate-900 line-clamp-1">
                {getPlaceDisplayName(place, locale)}
              </h4>

              <div className="flex items-center justify-between gap-1 pt-0.5">
                <p className="text-[11px] text-slate-500 truncate flex items-center gap-1">
                  <MapPin className="size-3 shrink-0 text-slate-400" />
                  <span className="truncate">
                    {place.address || getPlaceCityLabel(place, locale) || "Vietnam"}
                  </span>
                </p>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onRequestDirections && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRequestDirections(place);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 text-[#0194F3] text-[10px] font-bold border border-sky-200 transition-colors cursor-pointer"
                      title={tb.directionsTitle}
                    >
                      <Navigation className="size-2.5" />
                      <span>{tb.directions}</span>
                    </button>
                  )}
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      onNavigateDetail(place);
                    }}
                    className="text-[10px] font-bold text-slate-600 hover:text-[#0194F3] hover:underline"
                  >
                    {tb.details} &rarr;
                  </span>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ExploreContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { locale, t, messages } = useI18n();
  const ex = messages.explore;
  const sortLabels: Record<ExploreSort, string> = {
    distance: ex.sort.distance,
    rating: ex.sort.rating,
    reviews: ex.sort.reviews,
    name: ex.sort.name,
  };
  const pageSizeLabels: Record<string, string> = {
    "12": t("explore.pageSize.perPage", { count: 12 }),
    "24": t("explore.pageSize.perPage", { count: 24 }),
    "48": t("explore.pageSize.perPage", { count: 48 }),
    all: ex.pageSize.all,
  };
  const superCategoryLabels = ex.categories as Record<string, string>;
  const parsedQuery = useMemo(() => parseExploreQuery(searchParams), [searchParams]);

  const initialSelectedId = searchParams.get("selected") || searchParams.get("placeId");
  const initialLat = searchParams.get("lat") ? Number(searchParams.get("lat")) : null;
  const initialLng = searchParams.get("lng") ? Number(searchParams.get("lng")) : null;

  // Mobile map view toggle (Airbnb-style floating toggle for mobile devices)
  const [showMobileMap, setShowMobileMap] = useState(false);

  // Selection & Interactivity for Split Map
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(initialSelectedId || null);
  const selectedPlaceIdRef = useRef(selectedPlaceId);
  const listContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selectedPlaceIdRef.current = selectedPlaceId;
  }, [selectedPlaceId]);
  const [hoveredPlaceId, setHoveredPlaceId] = useState<string | null>(null);

  // Photo Contribution Modal State
  const [contributePlace, setContributePlace] = useState<Place | null>(null);

  // Filters
  const [keyword, setKeyword] = useState<string>(parsedQuery.keyword || "");
  const [selectedAreaId, setSelectedAreaId] = useState<number | "all">(parsedQuery.areaId || "all");
  const [selectedSuperCategoryId, setSelectedSuperCategoryId] = useState<string>(parsedQuery.category || "all");
  const [selectedSort, setSelectedSort] = useState<ExploreSort>(parsedQuery.sort || "reviews");
  const clearDistanceSort = useCallback(() => {
    setSelectedSort((prev) => (prev === "distance" ? "reviews" : prev));
  }, []);

  // Multi-criteria GPS & Radius & Quality Filters
  const { coordinate: userLocation, locating, requestLocation } = useGeolocation();
  const [useGpsSearch, setUseGpsSearch] = useState(false);
  const [radiusKm, setRadiusKm] = useState<RadiusKm>(5);
  const [isRadiusOverridden, setIsRadiusOverridden] = useState(false);
  const [minRating, setMinRating] = useState<number | null>(null);
  const [selectedBudgetLevel, setSelectedBudgetLevel] = useState<string | null>(null);
  const [openNow, setOpenNow] = useState<boolean>(false);
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState(false);
  const isFirstMountRef = useRef(true);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (minRating !== null) count++;
    if (selectedBudgetLevel !== null) count++;
    if (useGpsSearch && radiusKm !== 5) count++;
    return count;
  }, [minRating, selectedBudgetLevel, useGpsSearch, radiusKm]);

  // Pagination & Data
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number | "all">(24);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [places, setPlaces] = useState<Place[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});

  // Geocoded Pin (Coordinates / Address search), Fallback & Multi-Intent Analysis
  const [geocodedLocation, setGeocodedLocation] = useState<GeocodedLocation | null>(null);
  const [isSpatialGeocoded, setIsSpatialGeocoded] = useState(false);
  const [isFallbackResult, setIsFallbackResult] = useState<boolean>(false);
  const [queryAnalysis, setQueryAnalysis] = useState<SearchQueryAnalysis | null>(null);
  const [pinNearbyCenter, setPinNearbyCenter] = useState<{
    latitude: number;
    longitude: number;
    label: string;
  } | null>(null);
  const [routeToPinRequest, setRouteToPinRequest] = useState<{
    latitude: number;
    longitude: number;
    name: string;
  } | null>(null);

  // Dynamic travel areas from backend
  const [travelAreas, setTravelAreas] = useState<BackendTravelAreaItem[]>([]);
  const [, startTransition] = useTransition();
  const lastAppliedSyncKeyRef = useRef<string>("");
  const fetchSeqRef = useRef(0);

  // Adjust state during render when URL params change (official React pattern avoiding effect cascades)
  const [prevSelectedParam, setPrevSelectedParam] = useState(initialSelectedId);
  if (initialSelectedId !== prevSelectedParam) {
    setPrevSelectedParam(initialSelectedId);
    if (initialSelectedId) {
      setSelectedPlaceId(initialSelectedId);
    }
  }

  const [prevParsedQuery, setPrevParsedQuery] = useState(parsedQuery);
  if (parsedQuery !== prevParsedQuery) {
    setPrevParsedQuery(parsedQuery);
    let filterChanged = false;

    const nextKeyword = parsedQuery.keyword || "";
    if (keyword !== nextKeyword) {
      setKeyword(nextKeyword);
      filterChanged = true;
    }

    let nextAreaId: number | "all" = "all";
    if (parsedQuery.areaId) {
      nextAreaId = parsedQuery.areaId;
    } else if (parsedQuery.areaSlug && travelAreas.length > 0) {
      const matched = travelAreas.find(
        (a) => a.slug === parsedQuery.areaSlug || String(a.id) === parsedQuery.areaSlug
      );
      if (matched) nextAreaId = matched.id;
    }
    if (selectedAreaId !== nextAreaId && (nextAreaId !== "all" || !parsedQuery.areaSlug)) {
      setSelectedAreaId(nextAreaId);
      filterChanged = true;
    }

    const nextCategory = parsedQuery.category || "all";
    if (selectedSuperCategoryId !== nextCategory) {
      setSelectedSuperCategoryId(nextCategory);
      filterChanged = true;
    }

    if (parsedQuery.sort && selectedSort !== parsedQuery.sort) {
      setSelectedSort(parsedQuery.sort);
      filterChanged = true;
    }

    if (filterChanged) {
      setPage(1);
    }
  }

  // Immediately load target place if initialSelectedId is present so map and card list have it without delay
  useEffect(() => {
    if (!initialSelectedId) return;
    const targetId = initialSelectedId;
    let active = true;

    async function loadDirectPlace() {
      try {
        const directPlace = await placeService.getPlaceById(targetId);
        if (active && directPlace) {
          setPlaces((prev) => {
            if (prev.some((p) => p.id === directPlace.id)) return prev;
            return [directPlace, ...prev];
          });
          setSelectedPlaceId(directPlace.id);
        }
      } catch (err) {
        console.warn("Could not load direct selected place:", err);
      }
    }

    loadDirectPlace();
    return () => {
      active = false;
    };
  }, [initialSelectedId]);

  // Auto scroll to selected card in split view list
  useEffect(() => {
    if (!selectedPlaceId) return;
    const cardEl = document.getElementById(`place-card-${selectedPlaceId}`);
    if (cardEl) {
      cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedPlaceId]);

  // Card click behavior: 1st click highlights on map, 2nd click enters details (direct on mobile list)
  const handlePlaceCardClick = (place: Place, e?: React.MouseEvent) => {
    const isMobileList = typeof window !== "undefined" && window.innerWidth < 1024 && !showMobileMap;
    if (isMobileList || selectedPlaceId === place.id) {
      // Đã chọn trên bản đồ hoặc đang duyệt danh sách mobile -> mở trang chi tiết
      router.push(`/places/${place.slug}`);
    } else {
      // Lần đầu click trên desktop -> hiển thị trên bản đồ trước, ngăn chặn chuyển trang
      e?.preventDefault();
      e?.stopPropagation();
      setSelectedPlaceId(place.id);
    }
  };

  // Popular Tourist Zones (Đà Lạt, Phú Quốc, Sa Pa, Hội An, Hạ Long, Nha Trang, etc.)
  const touristZones = useMemo(() => {
    return travelAreas
      .filter((a) => a.type === "ZONE")
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [travelAreas]);

  // Provinces and major administrative cities
  const provinceAreas = useMemo(() => {
    return travelAreas
      .filter((a) => a.type === "PROVINCE" || a.type === "CITY")
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [travelAreas]);

  // Find selected province name for GeoJSON boundary highlight and bounds fitting
  const selectedAreaObj = useMemo(() => {
    if (selectedAreaId === "all") return null;
    return travelAreas.find((a) => a.id === selectedAreaId) || null;
  }, [travelAreas, selectedAreaId]);

  // Keep Vietnamese name for GeoJSON province boundary matching, while displaying localized name in UI
  const selectedProvinceName = selectedAreaObj?.name || null;
  const selectedAreaDisplayName = selectedAreaObj
    ? pickLocalizedName(selectedAreaObj, locale)
    : null;

  // Find active super category config
  const activeSuperCategory: SuperCategory =
    SUPER_CATEGORIES.find((sc) => sc.id === selectedSuperCategoryId) || SUPER_CATEGORIES[0];

  // Load Travel Areas on mount
  useEffect(() => {
    let active = true;
    async function loadMeta() {
      try {
        const areas = await placeService.getTravelAreas();
        if (active && areas && areas.length > 0) {
          setTravelAreas(areas);
          if (parsedQuery.areaSlug) {
            const matched = areas.find(
              (a) => a.slug === parsedQuery.areaSlug || String(a.id) === parsedQuery.areaSlug
            );
            if (matched) {
              setSelectedAreaId(matched.id);
            }
          }
        }
      } catch (err) {
        console.warn("Could not load travel areas:", err);
      }
    }
    loadMeta();
    return () => {
      active = false;
    };
  }, [parsedQuery.areaSlug]);

  // Fetch places using unified search (with automatic NLP fallback in backend)
  const fetchPlaces = useCallback(async () => {
    // Hold off firing premature nationwide request while browser is actively acquiring GPS fix
    if (useGpsSearch && !userLocation && locating) {
      return;
    }

    const seq = ++fetchSeqRef.current;
    setLoading(true);
    const limit = pageSize === "all" ? 100 : pageSize;

    try {
      const areaId = !useGpsSearch && !pinNearbyCenter && selectedAreaId !== "all" ? selectedAreaId : undefined;
      const areaSlug =
        !useGpsSearch && !pinNearbyCenter && areaId === undefined && parsedQuery.areaSlug
          ? parsedQuery.areaSlug
          : undefined;
      const categorySlugs =
        activeSuperCategory.slugs.length > 0 ? activeSuperCategory.slugs : undefined;

      const effectiveLat = pinNearbyCenter
        ? pinNearbyCenter.latitude
        : useGpsSearch && userLocation
          ? userLocation.latitude
          : undefined;
      const effectiveLng = pinNearbyCenter
        ? pinNearbyCenter.longitude
        : useGpsSearch && userLocation
          ? userLocation.longitude
          : undefined;
      const hasKeyword = Boolean(keyword.trim());
      const effectiveRadius =
        isRadiusOverridden ||
        (!hasKeyword && (pinNearbyCenter || (useGpsSearch && userLocation)))
          ? radiusKm * 1000
          : undefined;
      const canSortByDistance = Boolean(
        pinNearbyCenter || (useGpsSearch && userLocation) || keyword.trim()
      );
      const effectiveSortBy =
        selectedSort === "distance" && !canSortByDistance ? "reviews" : selectedSort;

      const res = await placeService.searchPlaces({
        keyword: keyword.trim() || undefined,
        areaId,
        areaSlug,
        categorySlugs,
        minRating: minRating || undefined,
        budgetLevels: selectedBudgetLevel ? [selectedBudgetLevel] : undefined,
        openNow: openNow ? true : undefined,
        latitude: effectiveLat,
        longitude: effectiveLng,
        radiusMeters: effectiveRadius,
        sortBy: effectiveSortBy,
        page,
        limit,
      });

      if (seq !== fetchSeqRef.current) return;

      if (res.geocoded) {
        setGeocodedLocation(res.geocoded);
        setIsSpatialGeocoded(
          res.appliedFilters?.radiusMeters !== undefined || res.places.length === 0
        );
        if (!res.appliedFilters?.isNearbyIntent && useGpsSearch) {
          setUseGpsSearch(false);
        }
      } else if (!pinNearbyCenter) {
        setGeocodedLocation(null);
        setIsSpatialGeocoded(false);
      }
      setIsFallbackResult(Boolean(res.isFallback));
      setQueryAnalysis(res.queryAnalysis ?? null);

      if (res.appliedFilters) {
        const syncKey = `${keyword.trim()}::${res.appliedFilters.areaId ?? ""}::${res.appliedFilters.radiusMeters ?? ""}::${res.appliedFilters.isNearbyIntent ? "1" : "0"}`;
        if (lastAppliedSyncKeyRef.current !== syncKey) {
          lastAppliedSyncKeyRef.current = syncKey;
          if (
            res.appliedFilters.isNearbyIntent === true &&
            !useGpsSearch &&
            !pinNearbyCenter
          ) {
            setSelectedAreaId("all");
            setUseGpsSearch(true);
            setSelectedSort("distance");
            requestLocation();
          } else if (
            res.appliedFilters.areaId !== undefined &&
            !res.appliedFilters.isNearbyIntent
          ) {
            if (useGpsSearch) {
              setUseGpsSearch(false);
            }
            if (pinNearbyCenter) {
              setPinNearbyCenter(null);
            }
            if (res.appliedFilters.areaId !== selectedAreaId) {
              setSelectedAreaId(res.appliedFilters.areaId);
            }
          }
          if (!isRadiusOverridden && res.appliedFilters.radiusMeters !== undefined) {
            const snapped = snapToRadiusKm(res.appliedFilters.radiusMeters / 1000);
            if (snapped !== radiusKm) {
              setRadiusKm(snapped);
            }
          }
        }
      }

      let items = res.places;

      // If initialSelectedId is present and not yet in items, fetch it directly and prepend
      if (initialSelectedId && !items.some((p) => p.id === initialSelectedId || p.slug === initialSelectedId)) {
        try {
          const directPlace = await placeService.getPlaceById(initialSelectedId);
          if (seq !== fetchSeqRef.current) return;
          if (directPlace) {
            items = [directPlace, ...items.filter((p) => p.id !== directPlace.id)];
            if (selectedPlaceIdRef.current === initialSelectedId && directPlace.id !== initialSelectedId) {
              setSelectedPlaceId(directPlace.id);
            }
          }
        } catch (targetErr) {
          console.warn("Could not fetch target place by id:", targetErr);
        }
      }

      // Always place places with images at the top, and ensure the selected place stays at the very top
      items.sort((a, b) => {
        if (initialSelectedId) {
          if (a.id === initialSelectedId || a.slug === initialSelectedId) return -1;
          if (b.id === initialSelectedId || b.slug === initialSelectedId) return 1;
        }
        const aHas = Boolean(a.coverImage || (a.images && a.images.length > 0));
        const bHas = Boolean(b.coverImage || (b.images && b.images.length > 0));
        if (aHas && !bHas) return -1;
        if (!aHas && bHas) return 1;
        return 0;
      });

      const displayedItems = limit ? items.slice(0, limit) : items;
      setPlaces(displayedItems);
      setTotalCount(res.total);
      setTotalPages(res.totalPages || Math.ceil(res.total / (limit || 24)) || 1);
      if (res.categoryCounts) {
        setCategoryCounts(res.categoryCounts);
      }
    } catch (err) {
      if (seq === fetchSeqRef.current) {
        console.error("Error fetching places:", err);
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    keyword,
    selectedAreaId,
    activeSuperCategory.slugs,
    selectedSort,
    minRating,
    selectedBudgetLevel,
    openNow,
    useGpsSearch,
    userLocation,
    locating,
    pinNearbyCenter,
    radiusKm,
    isRadiusOverridden,
    page,
    pageSize,
    initialSelectedId,
    parsedQuery.areaSlug,
    requestLocation,
  ]);

  useEffect(() => {
    let ignore = false;
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false;
      fetchPlaces();
      return;
    }
    const timer = setTimeout(() => {
      if (!ignore) {
        fetchPlaces();
      }
    }, 250);

    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [fetchPlaces]);

  // Convert Places to DiscoveryPlaces for Map Pins (matches the filtered places list exactly)
  const discoveryPlaces: DiscoveryPlace[] = useMemo(() => {
    return places.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: getPlaceDisplayName(p, locale),
      category: p.category,
      categoryLabel: getPlaceCategoryLabel(p, locale),
      areaSlug: p.city || "vietnam",
      areaName: getPlaceCityLabel(p, locale),
      address: p.address,
      latitude: p.latitude,
      longitude: p.longitude,
      rating: p.rating > 0 ? p.rating : null,
      reviewCount: p.reviewCount,
      priceLevel: p.priceLevel ?? null,
      isOpenNow: p.isOpenNow ?? null,
      primaryImage: p.coverImage || null,
      images: p.images || [],
      phone: p.phone || null,
      website: p.website || null,
      openingHours: getPlaceOpenStatusText(p.isOpenNow, locale) || null,
      tags: p.tags,
      demoSimilarityScore: p.matchScore,
    }));
  }, [places, locale]);

  // Active Geocoded Pin for map marker (retains marker when searching nearby)
  const activeGeocodedPin = useMemo(() => {
    if (geocodedLocation) return geocodedLocation;
    if (pinNearbyCenter) {
      return {
        lat: pinNearbyCenter.latitude,
        lng: pinNearbyCenter.longitude,
        displayName: pinNearbyCenter.label,
      };
    }
    return null;
  }, [geocodedLocation, pinNearbyCenter]);

  // Map Center: prioritize query param lat/lng, geocoded pin, user location, first search place, or default
  const mapCenter = useMemo(() => {
    if (initialLat !== null && initialLng !== null && !isNaN(initialLat) && !isNaN(initialLng)) {
      return { latitude: initialLat, longitude: initialLng };
    }
    if (activeGeocodedPin) {
      return { latitude: activeGeocodedPin.lat, longitude: activeGeocodedPin.lng };
    }
    if (useGpsSearch && userLocation) {
      return userLocation;
    }
    if (places.length > 0 && places[0].latitude && places[0].longitude) {
      return { latitude: places[0].latitude, longitude: places[0].longitude };
    }
    return DEFAULT_MAP_CENTER;
  }, [initialLat, initialLng, places, activeGeocodedPin, useGpsSearch, userLocation]);

  // Super Category Select Handler
  const handleSelectSuperCategory = (catId: string) => {
    startTransition(() => {
      setSelectedSuperCategoryId(catId);
      setPage(1);
    });
  };


  // GPS Toggle Handler
  const handleToggleGps = () => {
    if (!useGpsSearch) {
      setUseGpsSearch(true);
      setPinNearbyCenter(null);
      setGeocodedLocation(null);
      setSelectedSort("distance");
      requestLocation();
    } else {
      setUseGpsSearch(false);
      setIsRadiusOverridden(false);
      clearDistanceSort();
    }
    setPage(1);
  };

  // Forward raw query verbatim to Backend (Single Source of Truth), running only thin GPS pre-flight in user gesture
  const handleExecuteSearch = useCallback(
    (rawQuery: string) => {
      const trimmedRaw = rawQuery.trim();
      setIsRadiusOverridden(false);
      setIsSpatialGeocoded(false);

      if (hasNearbyIntent(trimmedRaw)) {
        setSelectedAreaId("all");
        setUseGpsSearch(true);
        setPinNearbyCenter(null);
        setGeocodedLocation(null);
        setSelectedSort("distance");
        requestLocation();
        toast.info(ex.gps.toastNearbyDefault);
      } else if (!useGpsSearch && !pinNearbyCenter) {
        setGeocodedLocation(null);
        clearDistanceSort();
      }

      setKeyword(trimmedRaw);
      setPage(1);
    },
    [
      requestLocation,
      ex.gps.toastNearbyDefault,
      useGpsSearch,
      pinNearbyCenter,
      clearDistanceSort,
    ]
  );

  // Reset all filters
  const resetFilters = () => {
    setKeyword("");
    setGeocodedLocation(null);
    setIsSpatialGeocoded(false);
    setPinNearbyCenter(null);
    setRouteToPinRequest(null);
    setIsFallbackResult(false);
    setQueryAnalysis(null);
    setSelectedAreaId("all");
    setSelectedSuperCategoryId("all");
    setSelectedSort("reviews");
    setUseGpsSearch(false);
    setRadiusKm(5);
    setIsRadiusOverridden(false);
    setMinRating(null);
    setSelectedBudgetLevel(null);
    setOpenNow(false);
    setPageSize(24);
    setPage(1);
  };

  // Drop a pin by clicking directly on the map
  const handleMapClickDropPin = useCallback((coords: { lat: number; lng: number }) => {
    setPinNearbyCenter(null);
    setRouteToPinRequest(null);
    setIsRadiusOverridden(false);
    const coordsStr = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
    setKeyword(coordsStr);
    setPage(1);
  }, [setPage]);

  // Drag a pin to a new position on the map
  const handlePinDragEnd = useCallback((coords: { lat: number; lng: number }) => {
    setPinNearbyCenter(null);
    setRouteToPinRequest(null);
    setIsRadiusOverridden(false);
    const coordsStr = `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
    setKeyword(coordsStr);
    setPage(1);
  }, [setPage]);

  // Search this area when user pans/zooms map
  const handleSearchThisArea = useCallback((coords: { latitude: number; longitude: number }) => {
    setPinNearbyCenter({
      latitude: coords.latitude,
      longitude: coords.longitude,
      label: t("explore.gps.areaLabelCoords", {
        lat: coords.latitude.toFixed(3),
        lng: coords.longitude.toFixed(3),
      }),
    });
    setSelectedSort("distance");
    setPage(1);
    toast.info(ex.gps.toastSearchArea);
  }, [setPage, t, ex.gps.toastSearchArea]);

  // Clear current pin and reset nearby searches
  const handleClearPin = useCallback(() => {
    setGeocodedLocation(null);
    setIsSpatialGeocoded(false);
    setPinNearbyCenter(null);
    setRouteToPinRequest(null);
    setQueryAnalysis(null);
    setIsRadiusOverridden(false);
    setKeyword("");
    if (!useGpsSearch) {
      clearDistanceSort();
    }
    setPage(1);
  }, [setPage, useGpsSearch, clearDistanceSort]);

  const handleSelectPlace = useCallback((id: string | null) => {
    setSelectedPlaceId(id);
  }, []);

  const handleRequestCurrentLocation = useCallback(() => {
    setUseGpsSearch(true);
    setPinNearbyCenter(null);
    setGeocodedLocation(null);
    setIsRadiusOverridden(false);
    setSelectedSort("distance");
    setPage(1);
    requestLocation();
  }, [requestLocation, setPage]);

  const handleViewportChange = useCallback(() => {}, []);

  const isFiltering =
    keyword !== "" ||
    pinNearbyCenter !== null ||
    geocodedLocation !== null ||
    selectedAreaId !== "all" ||
    selectedSuperCategoryId !== "all" ||
    useGpsSearch ||
    minRating !== null ||
    selectedBudgetLevel !== null ||
    openNow;

  return (
    <div className="max-w-[1600px] mx-auto w-full px-4 py-4 sm:px-6 lg:px-6 xl:px-8 space-y-4 lg:space-y-2.5 lg:h-[calc(100vh-4.25rem)] lg:flex lg:flex-col lg:overflow-hidden">
      {/* Header Banner: Hidden on desktop to maximize map vertical height */}
      <div className="shrink-0 pb-1.5 border-b border-slate-200/80 hidden sm:block lg:hidden">
        <div className="space-y-0.5">
          <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900">
            {ex.pageTitle}
          </h1>
          <p className="text-xs text-slate-500 font-medium">
            {selectedAreaDisplayName
              ? t("explore.subtitleArea", { area: selectedAreaDisplayName })
              : ex.subtitleDefault}
          </p>
        </div>
      </div>

      {/* Main Unified Search Toolbar */}
      <div className="shrink-0 relative rounded-2xl border border-slate-200/80 bg-white p-2 sm:p-2.5 shadow-sm space-y-2">
        {/* Active Spatial Search & Instant Radius Selector Bar */}
        {(useGpsSearch || pinNearbyCenter || geocodedLocation) && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 sm:px-3.5 sm:py-2.5 rounded-xl bg-sky-50/90 border border-sky-200 text-xs text-slate-800 transition-all animate-in fade-in-50">
            <div className="flex items-center gap-2 min-w-0">
              <div className="size-7 rounded-lg bg-[#0194F3]/10 flex items-center justify-center text-[#0194F3] shrink-0">
                <LocateFixed className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                  {ex.gps.scopeLabel}
                </div>
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {pinNearbyCenter ? (
                    <span>{ex.gps.centerPrefix} <strong className="text-[#0194F3]">{pinNearbyCenter.label}</strong></span>
                  ) : geocodedLocation ? (
                    <span>{ex.gps.landmarkPrefix} <strong className="text-[#0194F3]">{geocodedLocation.displayName}</strong></span>
                  ) : userLocation ? (
                    <span>{ex.gps.gpsPrefix} <strong className="text-[#0194F3]">{radiusKm}km</strong>{ex.gps.gpsSuffix}</span>
                  ) : (
                    <span className="text-amber-600 font-medium flex items-center gap-1.5">
                      <Loader2 className="size-3 animate-spin shrink-0" />
                      {ex.gps.locating}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Instant 1-tap Radius Selector */}
            <div className="flex items-center gap-1.5 shrink-0 ml-auto sm:ml-0">
              {(useGpsSearch || pinNearbyCenter || isSpatialGeocoded) && (
                <>
                  <span className="text-[11px] font-bold text-slate-500 mr-1 hidden sm:inline">{ex.gps.radiusLabel}</span>
                  {MAP_RADIUS_OPTIONS.map((r) => {
                    const isSelected = radiusKm === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          if (!useGpsSearch && !pinNearbyCenter && geocodedLocation && places.length === 0) {
                            setPinNearbyCenter({
                              latitude: geocodedLocation.lat,
                              longitude: geocodedLocation.lng,
                              label: geocodedLocation.displayName,
                            });
                            setKeyword("");
                            setSelectedSort("distance");
                          } else {
                            setIsRadiusOverridden(true);
                          }
                          setRadiusKm(r);
                          setPage(1);
                        }}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer",
                          isSelected
                            ? "bg-[#0194F3] text-white shadow-xs"
                            : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200/80"
                        )}
                      >
                        {r}km
                      </button>
                    );
                  })}
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  if (pinNearbyCenter) setPinNearbyCenter(null);
                  if (useGpsSearch) setUseGpsSearch(false);
                  if (geocodedLocation) setGeocodedLocation(null);
                  setIsSpatialGeocoded(false);
                  setIsRadiusOverridden(false);
                  clearDistanceSort();
                  setPage(1);
                }}
                className="ml-2 text-xs font-bold text-slate-500 hover:text-rose-600 transition-colors cursor-pointer"
                title={ex.gps.cancelTitle}
              >
                {ex.gps.cancel}
              </button>
            </div>
          </div>
        )}

        {/* Search & Location Filter Bar: 2 tiers on mobile, 1 compact inline tier on desktop */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          {/* Keyword input with autocomplete: Expands freely across available desktop width */}
          <div className="flex-1 min-w-0 sm:min-w-[220px]">
            <ExploreSearchBar
              keyword={keyword}
              onSearch={handleExecuteSearch}
              onClear={handleClearPin}
            />
          </div>

          {/* Location controls (Province dropdown + GPS nearby button): Docked to right side on desktop */}
          <div className="flex items-center gap-2 sm:shrink-0 sm:ml-auto">
            {/* Province / City Select Dropdown */}
            <div className="flex-1 sm:w-44 xl:w-48 sm:flex-none">
              <Select
                value={selectedAreaId === "all" ? "all" : String(selectedAreaId)}
                onValueChange={(val) => {
                  setSelectedAreaId(val === "all" ? "all" : Number(val));
                  setUseGpsSearch(false);
                  setPinNearbyCenter(null);
                  setGeocodedLocation(null);
                  setIsSpatialGeocoded(false);
                  setIsRadiusOverridden(false);
                  clearDistanceSort();
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-10 sm:h-11 px-3 rounded-xl bg-slate-50 border-slate-200/80 text-xs sm:text-sm font-semibold text-slate-800">
                  <div className="flex items-center gap-2 truncate">
                    <MapPin className="size-4 text-[#0194F3] shrink-0" />
                    <SelectValue placeholder={ex.area.placeholder}>
                      {selectedAreaId === "all"
                        ? ex.area.all
                        : selectedAreaDisplayName || ex.area.placeholder}
                    </SelectValue>
                  </div>
                </SelectTrigger>
                <SelectContent className="max-h-80">
                  <SelectItem value="all">{ex.area.all}</SelectItem>

                  {touristZones.length > 0 && (
                    <SelectGroup>
                      <SelectLabel className="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-[#0194F3]">
                        {ex.area.zonesGroup}
                      </SelectLabel>
                      {touristZones.map((area) => (
                        <SelectItem key={area.id} value={String(area.id)}>
                          {pickLocalizedName(area, locale)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}

                  {provinceAreas.length > 0 && (
                    <SelectGroup>
                      <SelectLabel className="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        {ex.area.provincesGroup}
                      </SelectLabel>
                      {provinceAreas.map((area) => (
                        <SelectItem key={area.id} value={String(area.id)}>
                          {pickLocalizedName(area, locale)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
            </div>

            {/* GPS Button */}
            <button
              type="button"
              onClick={handleToggleGps}
              className={cn(
                "h-10 sm:h-11 px-3 sm:px-3.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-all shrink-0 cursor-pointer",
                useGpsSearch
                  ? "bg-[#0194F3] text-white border-[#0194F3] shadow-xs"
                  : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200/80"
              )}
            >
              {locating ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <LocateFixed className="size-3.5" />
              )}
              <span className="inline lg:hidden xl:inline">{useGpsSearch ? ex.gps.active : ex.gps.idle}</span>
              <span className="hidden lg:inline xl:hidden">{useGpsSearch ? ex.gps.activeShort : ex.gps.idleShort}</span>
            </button>
          </div>

          {/* Desktop-only Inline Controls */}
          <div className="hidden lg:flex items-center gap-2 shrink-0">
            <div className="h-6 w-px bg-slate-200 mx-0.5" />

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsFilterSheetOpen(true)}
              className={cn(
                "h-10 rounded-xl font-semibold text-xs gap-1.5 transition-all cursor-pointer border shadow-2xs",
                activeFilterCount > 0
                  ? "bg-[#0194F3]/10 border-[#0194F3] text-[#0194F3] hover:bg-[#0194F3]/15 font-bold"
                  : "bg-card border-border text-foreground hover:bg-muted"
              )}
            >
              <SlidersHorizontal className="size-3.5" />
              <span>{ex.toolbar.filters}</span>
              {activeFilterCount > 0 && (
                <span className="size-4.5 rounded-full bg-[#0194F3] text-white text-[10px] font-bold flex items-center justify-center">
                  {activeFilterCount}
                </span>
              )}
            </Button>

            <button
              type="button"
              onClick={() => {
                setOpenNow(!openNow);
                setPage(1);
              }}
              className={cn(
                "h-10 px-3 rounded-xl text-xs font-semibold border transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs",
                openNow
                  ? "bg-emerald-50 text-emerald-700 border-emerald-300 font-bold"
                  : "bg-card border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <Clock className="size-3.5 text-emerald-600" />
              <span>{ex.toolbar.openNow}</span>
            </button>

            {isFiltering && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-10 px-2 rounded-xl text-xs font-bold text-rose-600 hover:bg-rose-50 transition-colors flex items-center gap-1 cursor-pointer"
                title={ex.toolbar.resetAllTitle}
              >
                <RotateCcw className="size-3" />
                <span>{ex.toolbar.reset}</span>
              </button>
            )}

            <div className="flex items-center gap-1.5 ml-1">
              <span className="text-[11px] font-medium text-muted-foreground whitespace-nowrap">{ex.sort.label}</span>
              <Select
                value={selectedSort}
                onValueChange={(val) => {
                  setSelectedSort(val as ExploreSort);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-10 w-36 rounded-xl text-xs font-semibold bg-card border-border shadow-2xs text-foreground">
                  <SelectValue placeholder={ex.sort.placeholder}>
                    {sortLabels[selectedSort] || ex.sort.placeholder}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {(useGpsSearch || pinNearbyCenter || geocodedLocation) && (
                    <SelectItem value="distance">{ex.sort.distance}</SelectItem>
                  )}
                  <SelectItem value="rating">{ex.sort.rating}</SelectItem>
                  <SelectItem value="reviews">{ex.sort.reviews}</SelectItem>
                  <SelectItem value="name">{ex.sort.name}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </div>

      {/* Super Categories Bar */}
      <div className="shrink-0 flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
        {SUPER_CATEGORIES.map((cat) => {
          const isSelected = selectedSuperCategoryId === cat.id;
          const count =
            cat.id === "all"
              ? Object.values(categoryCounts).reduce((acc, c) => acc + c, 0)
              : cat.slugs.reduce((acc, s) => acc + (categoryCounts[s] || 0), 0);
          const hasLoadedCounts = Object.keys(categoryCounts).length > 0;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => handleSelectSuperCategory(cat.id)}
              className={cn(
                "inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition-all cursor-pointer shadow-2xs",
                isSelected
                  ? "bg-[#0194F3] text-white shadow-md shadow-[#0194F3]/25 hover:bg-[#007FE3]"
                  : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300"
              )}
            >
              <span>{superCategoryLabels[cat.id] ?? cat.label}</span>
              <span
                className={cn(
                  "text-[10px] rounded-full px-1.5 py-0.2 font-extrabold tabular-nums",
                  isSelected
                    ? "bg-white/20 text-white"
                    : "bg-slate-100 text-slate-500"
                )}
              >
                {hasLoadedCounts ? formatNumber(count, locale) : "..."}
              </span>
            </button>
          );
        })}
      </div>

      {/* Sub-Toolbar: Mobile only */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 pt-1 pb-2 border-b border-slate-200/70 text-xs lg:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsFilterSheetOpen(true)}
            className={cn(
              "h-9 rounded-xl font-semibold text-xs gap-2 transition-all cursor-pointer border shadow-2xs",
              activeFilterCount > 0
                ? "bg-[#0194F3]/10 border-[#0194F3] text-[#0194F3] hover:bg-[#0194F3]/15 font-bold"
                : "bg-card border-border text-foreground hover:bg-muted"
            )}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{ex.toolbar.filters}</span>
            {activeFilterCount > 0 && (
              <span className="size-5 rounded-full bg-[#0194F3] text-white text-[10px] font-bold flex items-center justify-center ml-0.5">
                {activeFilterCount}
              </span>
            )}
          </Button>

          <button
            type="button"
            onClick={() => {
              setOpenNow(!openNow);
              setPage(1);
            }}
            className={cn(
              "h-9 px-3 rounded-xl text-xs font-semibold border transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs",
              openNow
                ? "bg-emerald-50 text-emerald-700 border-emerald-300 font-bold"
                : "bg-card border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <Clock className="size-3.5 text-emerald-600" />
            <span>{ex.toolbar.openNow}</span>
          </button>

          {isFiltering && (
            <button
              type="button"
              onClick={resetFilters}
              className="h-9 px-2.5 rounded-xl text-xs font-bold text-rose-600 hover:bg-rose-50 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="size-3" />
              <span>{ex.toolbar.resetAll}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">{ex.sort.label}</span>
          <Select
            value={selectedSort}
            onValueChange={(val) => {
              setSelectedSort(val as ExploreSort);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-9 w-40 rounded-xl text-xs font-semibold bg-card border-border shadow-2xs text-foreground">
              <SelectValue placeholder={ex.sort.placeholder}>
                {sortLabels[selectedSort] || ex.sort.placeholder}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              {(useGpsSearch || pinNearbyCenter || geocodedLocation) && (
                <SelectItem value="distance">{ex.sort.distance}</SelectItem>
              )}
              <SelectItem value="rating">{ex.sort.rating}</SelectItem>
              <SelectItem value="reviews">{ex.sort.reviews}</SelectItem>
              <SelectItem value="name">{ex.sort.name}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Advanced Filter Modal (Centered Compact Dialog) */}
      {isFilterSheetOpen && (
        <ExploreFilterModal
          open={isFilterSheetOpen}
          onOpenChange={setIsFilterSheetOpen}
          minRating={minRating}
          selectedBudgetLevel={selectedBudgetLevel}
          useGpsSearch={useGpsSearch}
          radiusKm={radiusKm}
          onApplyFilters={({ minRating: r, budgetLevel: b, radiusKm: rad }) => {
            setMinRating(r);
            setSelectedBudgetLevel(b);
            if (rad !== radiusKm) {
              setIsRadiusOverridden(true);
            }
            setRadiusKm(rad);
            setPage(1);
          }}
          onResetFilters={resetFilters}
        />
      )}

      {/* ================= UNIFIED SPLIT-VIEW (AIRBNB STYLE) ================= */}
      <div className="relative lg:flex-1 lg:min-h-0">
        <div className="h-full lg:grid lg:grid-cols-[minmax(0,48%)_minmax(0,52%)] lg:gap-5 items-stretch">
          {/* Left Column: Places List or Geocoded Pin or Empty */}
          <div
            ref={listContainerRef}
            className={cn(
              "flex flex-col gap-4 lg:h-full lg:overflow-y-auto lg:pr-3 scrollbar-thin",
              showMobileMap ? "hidden lg:flex" : "flex"
            )}
          >
            {loading ? (
              <ExploreCardListSkeleton count={pageSize === 12 ? 6 : 8} />
            ) : (
              <>
                {/* Multi-Intent Disambiguation Chips when conflicting spatial intents are detected */}
                {queryAnalysis && queryAnalysis.alternativeIntents.length > 0 && (
                  <div
                    role="region"
                    aria-label={t("explore.multiIntent.switchPrompt")}
                    className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#F0F7FF] dark:bg-secondary/60 border border-[#D0E7FF] dark:border-border text-xs text-[#10243A] dark:text-foreground"
                  >
                    <span className="font-semibold">
                      {t("explore.multiIntent.showingLabel")}{" "}
                      <strong className="font-bold text-[#10243A] dark:text-foreground">
                        &ldquo;{queryAnalysis.activeQuery}&rdquo;
                      </strong>
                    </span>
                    <span className="text-[#64748B] dark:text-muted-foreground" aria-hidden="true">
                      •
                    </span>
                    <span className="font-medium text-slate-700 dark:text-muted-foreground">
                      {t("explore.multiIntent.switchPrompt")}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {queryAnalysis.alternativeIntents.map((alt) => (
                        <button
                          key={alt.query}
                          type="button"
                          onClick={() => handleExecuteSearch(alt.query)}
                          aria-label={t("explore.multiIntent.switchAria", {
                            query: alt.label,
                          })}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-card border border-[#BAE0FD] dark:border-border hover:border-[#0194F3] dark:hover:border-primary hover:bg-[#E8F4FD] dark:hover:bg-accent text-[#0194F3] dark:text-secondary-foreground font-semibold transition-colors cursor-pointer shadow-2xs"
                        >
                          {alt.isNearbyIntent ? (
                            <Navigation className="size-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <MapPin className="size-3 shrink-0" aria-hidden="true" />
                          )}
                          <span>{alt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Fallback Banner if applicable */}
                {isFallbackResult && places.length > 0 && (
                  <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs">
                    <Sparkles className="size-4 shrink-0 text-amber-600" />
                    <span>
                      {ex.toolbar.fallbackPrefix} <strong>&quot;{keyword}&quot;</strong>. {ex.toolbar.fallbackSuffix}
                    </span>
                  </div>
                )}

                {places.length > 0 ? (
                  <>
                    {/* Top Bar above Split View Cards: Count & Right-aligned Page Size Dropdown */}
                    <div className="flex items-center justify-between pb-1">
                      <span className="text-xs text-muted-foreground font-medium tabular-nums">
                        {ex.toolbar.foundPrefix} <strong className="text-foreground font-semibold">{formatNumber(totalCount, locale)}</strong> {ex.toolbar.foundSuffix}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-medium text-muted-foreground">{ex.pageSize.label}</span>
                        <Select
                          value={String(pageSize)}
                          onValueChange={(val) => {
                            setPageSize(val === "all" ? "all" : Number(val));
                            setPage(1);
                          }}
                        >
                          <SelectTrigger className="h-8.5 w-32 rounded-xl text-xs font-semibold bg-card border-border/80 shadow-2xs">
                            <SelectValue placeholder={ex.pageSize.placeholder}>
                              {pageSizeLabels[String(pageSize)] || pageSizeLabels["24"]}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent align="end">
                            <SelectItem value="12">{pageSizeLabels["12"]}</SelectItem>
                            <SelectItem value="24">{pageSizeLabels["24"]}</SelectItem>
                            <SelectItem value="48">{pageSizeLabels["48"]}</SelectItem>
                            <SelectItem value="all">{pageSizeLabels.all}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {places.map((place, index) => (
                      <div
                        key={place.id}
                        id={`place-card-${place.id}`}
                        onMouseEnter={() => setHoveredPlaceId(place.id)}
                        onMouseLeave={() => setHoveredPlaceId(null)}
                        className="transition-all rounded-2xl"
                      >
                        <PlaceCard
                          place={place}
                          priority={index < 4}
                          isSelected={selectedPlaceId === place.id}
                          onCardClick={(e, p) => handlePlaceCardClick(p, e)}
                          onContributePhoto={(p) => setContributePlace(p)}
                          userLocation={
                            pinNearbyCenter
                              ? { latitude: pinNearbyCenter.latitude, longitude: pinNearbyCenter.longitude }
                              : geocodedLocation
                                ? null
                                : useGpsSearch && userLocation
                                  ? userLocation
                                  : null
                          }
                        />
                      </div>
                    ))}
                  </div>

                  {/* Pagination Controls in Split View */}
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between pt-4 border-t border-border">
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => {
                          setPage((p) => Math.max(1, p - 1));
                          listContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                          if (typeof window !== "undefined" && window.innerWidth < 1024) {
                            window.scrollTo({ top: 250, behavior: "smooth" });
                          }
                        }}
                        className="flex items-center gap-1 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="size-3.5" />
                        <span>{ex.toolbar.prevPage}</span>
                      </button>
                      <span className="text-xs font-medium text-foreground tabular-nums">
                        {t("explore.toolbar.pageStatus", { page, total: totalPages })}
                      </span>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => {
                          setPage((p) => Math.min(totalPages, p + 1));
                          listContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                          if (typeof window !== "undefined" && window.innerWidth < 1024) {
                            window.scrollTo({ top: 250, behavior: "smooth" });
                          }
                        }}
                        className="flex items-center gap-1 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        <span>{ex.toolbar.nextPage}</span>
                        <ChevronRight className="size-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Desktop List Bottom Mini-Notice */}
                  <div className="hidden lg:block pt-6 pb-4 border-t border-slate-200/70 text-center">
                    <p className="text-[11px] text-slate-400">
                      {t("explore.toolbar.desktopFooter", { year: new Date().getFullYear() })}
                    </p>
                  </div>
                </>
              ) : (
                <EmptyState
                  title={
                    pinNearbyCenter
                      ? t("explore.empty.pinTitle", { label: pinNearbyCenter.label, radius: radiusKm })
                      : geocodedLocation
                        ? t("explore.empty.pinTitle", { label: geocodedLocation.displayName, radius: radiusKm })
                        : useGpsSearch
                          ? t("explore.empty.gpsTitle", { radius: radiusKm })
                          : ex.empty.defaultTitle
                  }
                  description={
                    pinNearbyCenter || geocodedLocation
                      ? t("explore.empty.pinDesc", { radius: radiusKm })
                      : useGpsSearch
                        ? t("explore.empty.gpsDesc", { radius: radiusKm })
                        : keyword
                          ? t("explore.empty.keywordDesc", { keyword })
                          : ex.empty.defaultDesc
                  }
                  actionLabel={
                    pinNearbyCenter || geocodedLocation
                      ? radiusKm < 20
                        ? ex.empty.increaseRadius
                        : ex.empty.clearPin
                      : useGpsSearch
                        ? ex.empty.disableGps
                        : ex.empty.clearFilters
                  }
                  onAction={
                    pinNearbyCenter || geocodedLocation
                      ? radiusKm < 20
                        ? () => {
                            setIsRadiusOverridden(true);
                            setRadiusKm(10);
                            setPage(1);
                          }
                        : handleClearPin
                      : useGpsSearch
                        ? () => setUseGpsSearch(false)
                        : resetFilters
                  }
                />
              )}
            </>
          )}
        </div>

            {/* Right Column: Map (VietMap) - Fully Stretched in Split View */}
            <div
              className={cn(
                "h-[calc(100vh-140px)] min-h-[500px] lg:h-full lg:min-h-0 rounded-2xl overflow-hidden shadow-xs border relative",
                showMobileMap ? "block" : "hidden lg:block"
              )}
            >
              <VietMapLoader
                places={discoveryPlaces}
                center={mapCenter}
                radiusKm={radiusKm}
                selectedPlaceId={selectedPlaceId}
                hoveredPlaceId={hoveredPlaceId}
                onSelectPlace={handleSelectPlace}
                onViewportChange={handleViewportChange}
                onRequestCurrentLocation={handleRequestCurrentLocation}
                locating={locating}
                selectedProvinceName={selectedProvinceName}
                userLocation={userLocation || null}
                geocodedPin={activeGeocodedPin}
                onMapClickDropPin={handleMapClickDropPin}
                routeToPinRequest={routeToPinRequest}
                onPinDragEnd={handlePinDragEnd}
                onSearchThisArea={handleSearchThisArea}
                travelAreas={travelAreas}
              />
            </div>
          </div>

          {/* Mobile Carousel Overlay (Only active in mobile map view when places exist) */}
          {showMobileMap && places.length > 0 && (
            <div className="fixed bottom-20 inset-x-0 z-40 lg:hidden pointer-events-none">
              <MobileMapCarousel
                places={places}
                selectedPlaceId={selectedPlaceId}
                onSelectPlace={(p) => setSelectedPlaceId(p.id)}
                onNavigateDetail={(p) => router.push(`/places/${p.slug}`)}
                onRequestDirections={(p) => {
                  setSelectedPlaceId(p.id);
                  setRouteToPinRequest({
                    latitude: p.latitude,
                    longitude: p.longitude,
                    name: getPlaceDisplayName(p, locale),
                  });
                }}
              />
            </div>
          )}

          {/* Mobile Floating View Switcher (Airbnb style) */}
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 lg:hidden">
            <button
              type="button"
              onClick={() => setShowMobileMap((prev) => !prev)}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-slate-900 text-white font-semibold text-xs shadow-lg hover:bg-slate-800 active:scale-95 transition-all cursor-pointer"
            >
              {showMobileMap ? (
                <>
                  <List className="size-4 text-white" />
                  <span>{ex.toolbar.viewList}</span>
                </>
              ) : (
                <>
                  <MapIcon className="size-4 text-white" />
                  <span>{ex.toolbar.viewMap}</span>
                </>
              )}
            </button>
          </div>
        </div>

      {/* Photo Contribution Modal with Admin Moderation Notice */}
      {Boolean(contributePlace) && (
        <PhotoContributeModal
          place={contributePlace}
          open={Boolean(contributePlace)}
          onOpenChange={(open) => {
            if (!open) setContributePlace(null);
          }}
        />
      )}
    </div>
  );
}

function ExploreLoadingFallback() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center justify-center py-24 space-y-3">
      <Loader2 className="size-8 animate-spin text-primary" />
      <p className="text-xs text-muted-foreground">{t("explore.loadingPage")}</p>
    </div>
  );
}

export default function ExplorePage() {
  return (
    <Suspense fallback={<ExploreLoadingFallback />}>
      <ExploreContent />
    </Suspense>
  );
}

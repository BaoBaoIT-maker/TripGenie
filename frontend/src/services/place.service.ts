import { apiClient } from "@/lib/api-client";
import { DEFAULT_MAP_CENTER } from "@/features/map/map-config";
import {
  CreatePlaceReviewPayload,
  PendingContributedPhoto,
  Place,
  PlaceCategory,
  PlaceExternalReview,
  PlaceReviewMutationResponse,
  PlaceReviewsResponse,
  PlaceTranslationFields,
  QueryPlaceReviewsParams,
  UpdatePlaceReviewPayload,
} from "@/types/place";

export interface BackendCategoryItem {
  id: number;
  name: string;
  translations?: Record<string, string> | null;
  slug: string;
  iconUrl: string | null;
  sortOrder: number;
  placeCount?: number;
}

export interface BackendTravelAreaPrimaryHub {
  id: string;
  name: string;
  translations?: Record<string, string> | null;
  hubType: string;
}

export interface BackendTravelAreaItem {
  id: number;
  name: string;
  translations?: Record<string, string> | null;
  slug: string;
  type: string;
  bbox: {
    minLat: number | null;
    maxLat: number | null;
    minLng: number | null;
    maxLng: number | null;
  };
  latitude?: number | null;
  longitude?: number | null;
  primaryHub?: BackendTravelAreaPrimaryHub | null;
}

export interface PlaceFilterParams {
  keyword?: string;
  category?: PlaceCategory | "all" | string;
  categorySlugs?: string[] | string;
  city?: string;
  areaId?: number;
  areaSlug?: string;
  minRating?: number;
  budgetLevels?: string[] | string;
  openNow?: boolean;
  featuredOnly?: boolean;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  page?: number;
  limit?: number;
  sortBy?: "rating" | "reviews" | "name" | "distance";
}

export interface GeocodedLocation {
  lat: number;
  lng: number;
  displayName: string;
}

export interface AlternativeSearchIntent {
  query: string;
  label: string;
  isNearbyIntent: boolean;
}

export interface SearchQueryAnalysis {
  activeQuery: string;
  hasMultipleIntents: boolean;
  alternativeIntents: AlternativeSearchIntent[];
}

export interface AppliedSearchFilters {
  areaId?: number;
  radiusMeters?: number;
  isNearbyIntent?: boolean;
}

export interface PaginatedPlacesResult {
  places: Place[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  geocoded?: GeocodedLocation;
  isFallback?: boolean;
  categoryCounts?: Record<string, number>;
  queryAnalysis?: SearchQueryAnalysis;
  appliedFilters?: AppliedSearchFilters;
}



function mapBudgetLevel(level?: string | null): {
  priceLevel?: 1 | 2 | 3 | 4;
  priceRangeText?: string;
} {
  switch (level) {
    case "LOW":
      return { priceLevel: 1, priceRangeText: "Dưới 50.000đ" };
    case "MEDIUM":
      return { priceLevel: 2, priceRangeText: "50.000đ - 150.000đ" };
    case "HIGH":
      return { priceLevel: 3, priceRangeText: "150.000đ - 500.000đ" };
    case "LUXURY":
      return { priceLevel: 4, priceRangeText: "Trên 500.000đ" };
    default:
      return { priceLevel: undefined, priceRangeText: undefined };
  }
}

function mapCategorySlug(slug?: string | null): {
  category: PlaceCategory;
  label: string;
} {
  if (!slug) return { category: "sightseeing", label: "Điểm tham quan" };

  switch (slug) {
    case "ca-phe":
    case "cafe":
      return { category: "cafe", label: "Quán Cafe" };
    case "nha-hang":
    case "restaurant":
      return { category: "restaurant", label: "Nhà hàng ẩm thực" };
    case "an-vat-via-he":
      return { category: "restaurant", label: "Ẩm thực đường phố" };
    case "thien-nhien":
    case "nature":
      return { category: "nature", label: "Thiên nhiên & Biển" };
    case "diem-tham-quan":
    case "sightseeing":
      return { category: "sightseeing", label: "Điểm tham quan" };
    case "di-tich-lich-su":
    case "culture":
      return { category: "culture", label: "Di tích lịch sử" };
    case "vui-choi":
    case "entertainment":
      return { category: "entertainment", label: "Vui chơi giải trí" };
    case "cho-sieu-thi":
    case "shopping":
      return { category: "entertainment", label: "Chợ & Mua sắm" };
    case "khach-san":
    case "hotel":
      return { category: "relaxation", label: "Khách sạn & Resort" };
    case "homestay":
      return { category: "relaxation", label: "Homestay nghỉ dưỡng" };
    case "bar-pub":
    case "nightlife":
      return { category: "nightlife", label: "Bar & Về đêm" };
    case "spa":
    case "relaxation":
      return { category: "relaxation", label: "Spa & Nghỉ dưỡng" };
    default:
      return { category: "sightseeing", label: "Điểm đến" };
  }
}

export interface BackendPlaceItem {
  id: string;
  name: string;
  description?: string | null;
  translations?: Record<string, PlaceTranslationFields> | null;
  address?: string | null;
  district?: string | null;
  city?: string | null;
  latitude?: number;
  longitude?: number;
  ratingAvg?: number | null;
  reviewCount?: number | null;
  imageCount?: number;
  priceLevel?: string | null;
  phone?: string | null;
  website?: string | null;
  openingHours?: Record<string, unknown> | null;
  isOpenNow?: boolean | null;
  priceRange?: unknown;
  primaryImage?: string | null;
  images?: Array<
    | string
    | {
        id?: string;
        imageUrl: string;
        caption?: string | null;
        status?: "PENDING" | "APPROVED" | "REJECTED";
      }
  >;
  tags?: string[];
  attributes?: Record<string, unknown> | null;
  category?: {
    id?: number;
    name?: string;
    translations?: Record<string, string> | null;
    slug?: string;
    iconUrl?: string | null;
  } | null;
  area?: {
    id?: number;
    name?: string;
    translations?: Record<string, string> | null;
    slug?: string;
  } | null;
  similarityScore?: number | null;
  distanceMeters?: number | null;
  sources?: Array<{ provider?: string; externalUrl?: string | null }>;
  amenities?: string[];
  externalReviews?: PlaceExternalReview[];
}

function normalizeOpeningHoursText(
  openingHours?: Record<string, unknown> | null,
): string | undefined {
  const raw =
    openingHours && typeof openingHours.rawText === "string"
      ? openingHours.rawText.trim()
      : "";
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/[·•]\s*(Xem thêm giờ|See more hours)\s*$/i, "")
    .trim();
  return cleaned || undefined;
}

export function optimizeImageUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  // If already proxied or from unsplash, return directly
  if (trimmed.includes("wsrv.nl") || trimmed.includes("unsplash.com")) {
    return trimmed;
  }

  // If from wikimedia / wikipedia, strip tracking query parameters but keep direct image URL
  if (trimmed.includes("wikimedia.org") || trimmed.includes("wikipedia.org")) {
    return trimmed.split("?")[0];
  }

  return trimmed;
}

export function mapBackendPlaceToPlace(dto: BackendPlaceItem): Place {
  const { priceLevel, priceRangeText } = mapBudgetLevel(dto.priceLevel);
  const catMapping = mapCategorySlug(dto.category?.slug);
  const rawImages = Array.isArray(dto.images) ? dto.images : [];
  const approvedRaw = rawImages.filter(
    (img) => typeof img === "string" || !img.status || img.status === "APPROVED"
  );
  const pendingContributedImages: PendingContributedPhoto[] = rawImages
    .filter(
      (img): img is { id?: string; imageUrl: string; caption?: string | null; status: "PENDING" } =>
        typeof img !== "string" && img.status === "PENDING"
    )
    .map((img, idx) => ({
      id: img.id || `pending-${idx}`,
      imageUrl: optimizeImageUrl(img.imageUrl),
      caption: img.caption ?? null,
    }))
    .filter((img) => Boolean(img.imageUrl));

  const rawPrimary =
    dto.primaryImage ||
    (approvedRaw[0]
      ? typeof approvedRaw[0] === "string"
        ? approvedRaw[0]
        : approvedRaw[0].imageUrl
      : "");
  const coverImage = optimizeImageUrl(rawPrimary);

  const imagesList =
    approvedRaw.length > 0
      ? approvedRaw
          .map((img) => optimizeImageUrl(typeof img === "string" ? img : img.imageUrl))
          .filter(Boolean)
      : coverImage
        ? [coverImage]
        : [];

  const city = dto.city || dto.area?.name || "";
  const tags: string[] = Array.isArray(dto.tags) ? dto.tags : [];

  const matchScore = dto.similarityScore
    ? Math.min(99, Math.max(50, Math.round(dto.similarityScore * 100)))
    : undefined;

  const realRating = dto.ratingAvg ? Number(dto.ratingAvg) : 0;
  const realReviews = dto.reviewCount ? Number(dto.reviewCount) : 0;
  const rawPriceRangeText =
    dto.priceRange &&
    typeof dto.priceRange === "object" &&
    !Array.isArray(dto.priceRange) &&
    typeof (dto.priceRange as { text?: unknown }).text === "string"
      ? (dto.priceRange as { text: string }).text.trim()
      : "";
  const googleMapsUrl = Array.isArray(dto.sources)
    ? dto.sources.find(
        (src) => src.provider === "google_maps" && Boolean(src.externalUrl?.trim())
      )?.externalUrl?.trim() || undefined
    : undefined;

  return {
    id: dto.id,
    slug: dto.id, // Primary routing key: UUID
    name: dto.name,
    tagline: dto.description
      ? dto.description.slice(0, 110) + (dto.description.length > 110 ? "..." : "")
      : undefined,
    description: dto.description?.trim() || "",
    translations:
      dto.translations && typeof dto.translations === "object"
        ? dto.translations
        : null,
    category: catMapping.category,
    categorySlug: dto.category?.slug || undefined,
    categoryLabel: dto.category?.name || catMapping.label,
    categoryName: dto.category?.name || undefined,
    categoryTranslations: dto.category?.translations ?? null,
    areaId: typeof dto.area?.id === "number" ? dto.area.id : undefined,
    areaSlug: dto.area?.slug || undefined,
    areaName: dto.area?.name || undefined,
    areaTranslations: dto.area?.translations ?? null,
    address: dto.address || city,
    city,
    latitude: Number(dto.latitude) || DEFAULT_MAP_CENTER.latitude,
    longitude: Number(dto.longitude) || DEFAULT_MAP_CENTER.longitude,
    rating: realRating,
    reviewCount: realReviews,
    priceLevel,
    priceRangeText: rawPriceRangeText || priceRangeText,
    images: imagesList,
    pendingContributedImages,
    coverImage,
    phone: dto.phone || undefined,
    website: dto.website || undefined,
    tags,
    matchScore,
    isOpenNow: dto.isOpenNow ?? null,
    openingHoursText: normalizeOpeningHoursText(dto.openingHours),
    amenities: Array.isArray(dto.amenities)
      ? dto.amenities.filter((item) => typeof item === "string" && item.trim().length > 0)
      : undefined,
    externalReviews: Array.isArray(dto.externalReviews)
      ? dto.externalReviews
      : undefined,
    googleMapsUrl,
    attributes:
      dto.attributes && typeof dto.attributes === "object"
        ? dto.attributes
        : undefined,
    distanceKm:
      typeof dto.distanceMeters === "number" && dto.distanceMeters >= 0
        ? Math.round(dto.distanceMeters / 100) / 10
        : undefined,
  };
}

const SEARCH_CACHE = new Map<string, { data: PaginatedPlacesResult; timestamp: number }>();
const SEARCH_CACHE_TTL_MS = 60 * 1000; // 60 seconds

export const placeService = {
  /**
   * Search places with pagination and multi-criteria filters.
   * Connects to backend GET /places/search with fallback to mock data.
   */
  async searchPlaces(params?: PlaceFilterParams): Promise<PaginatedPlacesResult> {
      const searchParams = new URLSearchParams();

      if (params?.keyword?.trim()) searchParams.set("keyword", params.keyword.trim());
      if (params?.areaId) searchParams.set("areaId", String(params.areaId));
      if (params?.areaSlug?.trim()) searchParams.set("areaSlug", params.areaSlug.trim());

      if (params?.categorySlugs) {
        const val = Array.isArray(params.categorySlugs)
          ? params.categorySlugs.join(",")
          : params.categorySlugs;
        if (val && val !== "all") searchParams.set("categorySlugs", val);
      } else if (params?.category && params.category !== "all") {
        searchParams.set("categorySlugs", params.category);
      }

      if (params?.minRating) searchParams.set("minRating", String(params.minRating));
      if (params?.sortBy) {
        const sortMap: Record<string, string> = {
          rating: "RATING", distance: "DISTANCE", reviews: "POPULARITY", name: "NAME",
        };
        const mappedSort = sortMap[params.sortBy] ?? "RATING";
        searchParams.set("sortBy", mappedSort);
        if (mappedSort === "NAME") {
          searchParams.set("sortOrder", "ASC");
        }
      }
      if (typeof params?.latitude === "number" && typeof params?.longitude === "number") {
        searchParams.set("lat", String(params.latitude));
        searchParams.set("lng", String(params.longitude));
      }
      if (params?.radiusMeters) searchParams.set("radiusMeters", String(params.radiusMeters));
      if (params?.budgetLevels) {
        const valid = ["LOW", "MEDIUM", "HIGH", "LUXURY"];
        const filtered = (Array.isArray(params.budgetLevels) ? params.budgetLevels : [params.budgetLevels])
          .filter((l) => valid.includes(l));
        if (filtered.length > 0) searchParams.set("budgetLevels", filtered.join(","));
      }
      if (typeof params?.openNow === "boolean") searchParams.set("openNow", String(params.openNow));

      const requestedLimit = params?.limit || 24;
      searchParams.set("page", String(params?.page || 1));
      searchParams.set("limit", String(requestedLimit));

      const cacheKey = searchParams.toString();
      const cached = SEARCH_CACHE.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL_MS) {
        return cached.data;
      }

      const payload = await apiClient<{
        items: BackendPlaceItem[];
        meta: { totalItems: number; page: number; limit: number; totalPages: number };
        geocoded?: GeocodedLocation;
        isFallback?: boolean;
        categoryCounts?: Record<string, number>;
        queryAnalysis?: SearchQueryAnalysis;
        appliedFilters?: AppliedSearchFilters;
      }>(`/places/search?${cacheKey}`);

      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      const items = rawItems.slice(0, requestedLimit);
      const meta = payload.meta ?? { totalItems: rawItems.length, page: params?.page || 1, limit: requestedLimit, totalPages: 1 };

      const mappedPlaces: Place[] = items.map(mapBackendPlaceToPlace);
      // Prioritize places with real images first
      mappedPlaces.sort((a, b) => {
        const aHas = Boolean(a.coverImage || a.images?.length);
        const bHas = Boolean(b.coverImage || b.images?.length);
        return aHas === bHas ? 0 : aHas ? -1 : 1;
      });

      const result: PaginatedPlacesResult = {
        places: mappedPlaces,
        total: meta.totalItems,
        page: meta.page,
        limit: meta.limit,
        totalPages: meta.totalPages,
        geocoded: payload.geocoded,
        isFallback: payload.isFallback,
        categoryCounts: payload.categoryCounts,
        queryAnalysis: payload.queryAnalysis,
        appliedFilters: payload.appliedFilters,
      };

      SEARCH_CACHE.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
  },

  /**
   * Simple list endpoint used by usePlacesQuery and PlaceSearchDialog.
   */
  async getPlaces(params?: PlaceFilterParams): Promise<Place[]> {
    const res = await this.searchPlaces(params);
    return res.places;
  },

  /**
   * Natural language AI Semantic Search using Gemini Vector Embeddings & pgvector.
   * Connects to GET /places/semantic-search
   */
  async searchSemantic(query: string, areaId?: number, limit = 12): Promise<Place[]> {
    try {
      const searchParams = new URLSearchParams({ query: query.trim(), limit: String(limit) });
      if (areaId) searchParams.set("areaId", String(areaId));

      const json = await apiClient<BackendPlaceItem[] | { data: BackendPlaceItem[] }>(
        `/places/semantic-search?${searchParams.toString()}`
      );
      const items = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
      return items.map(mapBackendPlaceToPlace);
    } catch (err) {
      console.warn("Semantic search failed or offline, fallback to keyword search:", err);
      return this.getPlaces({ keyword: query });
    }
  },

  /**
   * Fetch standard tourism categories from backend.
   */
  async getCategories(): Promise<BackendCategoryItem[]> {
    try {
      const data = await apiClient<BackendCategoryItem[]>("/places/categories");
      return Array.isArray(data) ? data : [];
    } catch (err) {
      console.warn("Failed to fetch categories, using default categories:", err);
      return [
        { id: 1, name: "Điểm tham quan", translations: { vi: "Điểm tham quan", en: "Attraction" }, slug: "diem-tham-quan", iconUrl: "landmark", sortOrder: 1 },
        { id: 2, name: "Di tích lịch sử", translations: { vi: "Di tích lịch sử", en: "Historical" }, slug: "di-tich-lich-su", iconUrl: "monument", sortOrder: 2 },
        { id: 3, name: "Thiên nhiên & Biển", translations: { vi: "Thiên nhiên & Biển", en: "Nature & Beach" }, slug: "thien-nhien", iconUrl: "mountain-sun", sortOrder: 3 },
        { id: 4, name: "Nhà hàng ẩm thực", translations: { vi: "Nhà hàng ẩm thực", en: "Restaurant" }, slug: "nha-hang", iconUrl: "utensils", sortOrder: 4 },
        { id: 5, name: "Cà phê & Tráng miệng", translations: { vi: "Cà phê & Tráng miệng", en: "Cafe & Dessert" }, slug: "ca-phe", iconUrl: "coffee", sortOrder: 5 },
        { id: 6, name: "Ẩm thực đường phố", translations: { vi: "Ẩm thực đường phố", en: "Street Food" }, slug: "an-vat-via-he", iconUrl: "bowl-food", sortOrder: 6 },
        { id: 7, name: "Vui chơi giải trí", translations: { vi: "Vui chơi giải trí", en: "Entertainment" }, slug: "vui-choi", iconUrl: "ticket", sortOrder: 7 },
        { id: 8, name: "Chợ & Mua sắm", translations: { vi: "Chợ & Mua sắm", en: "Shopping & Market" }, slug: "cho-sieu-thi", iconUrl: "bag-shopping", sortOrder: 8 },
        { id: 9, name: "Khách sạn & Resort", translations: { vi: "Khách sạn & Resort", en: "Hotel & Resort" }, slug: "khach-san", iconUrl: "hotel", sortOrder: 9 },
        { id: 10, name: "Homestay nghỉ dưỡng", translations: { vi: "Homestay nghỉ dưỡng", en: "Homestay" }, slug: "homestay", iconUrl: "house", sortOrder: 10 },
        { id: 11, name: "Bar & Cuộc sống đêm", translations: { vi: "Bar & Cuộc sống đêm", en: "Bar & Nightlife" }, slug: "bar-pub", iconUrl: "martini-glass", sortOrder: 11 },
        { id: 12, name: "Spa & Chăm sóc sức khỏe", translations: { vi: "Spa & Chăm sóc sức khỏe", en: "Spa & Wellness" }, slug: "spa", iconUrl: "spa", sortOrder: 12 },
      ];
    }
  },

  /**
   * Fetch active travel areas (Vietnam provinces & Da Nang districts).
   */
  async getTravelAreas(): Promise<BackendTravelAreaItem[]> {
    try {
      const data = await apiClient<BackendTravelAreaItem[]>("/places/travel-areas");
      return Array.isArray(data) && data.length > 0 ? data : [];
    } catch (err) {
      console.warn("Failed to fetch travel areas from backend, using defaults", err);
      return [
        { id: 5, name: "Thành phố Đà Nẵng", translations: { vi: "Thành phố Đà Nẵng", en: "Da Nang City" }, slug: "da-nang", type: "CITY", bbox: { minLat: 15.9, maxLat: 16.2, minLng: 107.9, maxLng: 108.4 } },
        { id: 1, name: "Thành phố Hà Nội", translations: { vi: "Thành phố Hà Nội", en: "Hanoi City" }, slug: "ha-noi", type: "CITY", bbox: { minLat: 20.8, maxLat: 21.4, minLng: 105.5, maxLng: 106.1 } },
        { id: 3, name: "TP. Hồ Chí Minh", translations: { vi: "TP. Hồ Chí Minh", en: "Ho Chi Minh City" }, slug: "ho-chi-minh", type: "CITY", bbox: { minLat: 10.3, maxLat: 11.2, minLng: 106.3, maxLng: 107.1 } },
      ];
    }
  },

  /**
   * Get single place by UUID or slug from the backend.
   * Propagates unexpected network/server errors so the caller can render an ErrorState;
   * returns null only when the place is not found.
   */
  async getPlaceBySlug(slug: string): Promise<Place | null> {
    const decoded = decodeURIComponent(slug);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decoded);
    if (isUuid) {
      try {
        const data = await apiClient<BackendPlaceItem>(`/places/${decoded}`);
        return mapBackendPlaceToPlace(data);
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status && status !== 404) {
          throw err;
        }
        return null;
      }
    }

    const cleanKeyword = decoded.replace(/-/g, " ").trim();
    if (!cleanKeyword) return null;

    let searchRes = await this.searchPlaces({ keyword: cleanKeyword, limit: 1 });
    if (searchRes.places.length > 0) {
      return searchRes.places[0];
    }
    const words = cleanKeyword.split(/\s+/);
    if (words.length > 2) {
      searchRes = await this.searchPlaces({ keyword: words.slice(0, 2).join(" "), limit: 1 });
      if (searchRes.places.length > 0) {
        return searchRes.places[0];
      }
    }

    return null;
  },

  async getPlaceById(id: string): Promise<Place | null> {
    return this.getPlaceBySlug(id);
  },

  /**
   * Two-tier waterfall candidate selection for Place Detail page:
   * - Tier 1: Same Category + Same Area (sorted by rating)
   * - Tier 2: Same Area fallback across categories if Tier 1 yields < limit places
   */
  async getRelatedPlaces(
    currentPlaceOrId:
      | (Partial<Pick<Place, "areaId" | "areaSlug" | "category" | "categorySlug">> & {
          id: string;
        })
      | string,
    limit = 3
  ): Promise<Place[]> {
    try {
      const target: Partial<
        Pick<Place, "areaId" | "areaSlug" | "category" | "categorySlug">
      > & { id: string } =
        typeof currentPlaceOrId === "string"
          ? { id: currentPlaceOrId }
          : currentPlaceOrId;

      const picked: Place[] = [];
      const seenIds = new Set<string>([target.id]);

      const appendUnique = (candidates: Place[]) => {
        for (const item of candidates) {
          if (picked.length >= limit) break;
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            picked.push(item);
          }
        }
      };

      const areaFilter: Pick<PlaceFilterParams, "areaId" | "areaSlug"> = {};
      if (target.areaId) {
        areaFilter.areaId = target.areaId;
      } else if (target.areaSlug) {
        areaFilter.areaSlug = target.areaSlug;
      }

      const categoryToken = target.categorySlug || target.category;

      // Tier 1: Same Category + Same Area
      if (categoryToken) {
        const tier1Res = await this.searchPlaces({
          ...areaFilter,
          categorySlugs: categoryToken,
          sortBy: "rating",
          limit: limit + 1,
        });
        appendUnique(tier1Res.places);
      }

      // Tier 2: Same Area (any category) if Tier 1 did not fill `limit`
      if (picked.length < limit && (areaFilter.areaId || areaFilter.areaSlug)) {
        const tier2Res = await this.searchPlaces({
          ...areaFilter,
          sortBy: "rating",
          limit: limit + 4,
        });
        appendUnique(tier2Res.places);
      }

      // Safety fallback when area metadata is absent or area has < limit places total
      if (picked.length < limit) {
        const fallbackRes = await this.searchPlaces({
          sortBy: "rating",
          limit: limit + 4,
        });
        appendUnique(fallbackRes.places);
      }

      return picked;
    } catch {
      return [];
    }
  },

  /**
   * User contributes a real photo for a place (strictly images only, max 10MB).
   * Stored in PENDING state until approved by an Admin.
   */
  async contributePhoto(
    placeId: string,
    file: File,
    caption?: string
  ): Promise<{
    message: string;
    image: {
      id: string;
      placeId: string;
      imageUrl: string;
      caption: string | null;
      status: string;
      createdAt: string;
    };
  }> {
    const formData = new FormData();
    formData.append("file", file);
    if (caption?.trim()) {
      formData.append("caption", caption.trim());
    }
    return apiClient(`/places/${placeId}/photos/contribute`, {
      method: "POST",
      body: formData,
    });
  },

  async getPlaceReviews(
    placeId: string,
    params?: QueryPlaceReviewsParams
  ): Promise<PlaceReviewsResponse> {
    const query = new URLSearchParams();
    if (params?.page) query.set("page", String(params.page));
    if (params?.limit) query.set("limit", String(params.limit));
    if (params?.rating) query.set("rating", String(params.rating));
    if (params?.sort) query.set("sort", params.sort);
    const qs = query.toString();
    return apiClient<PlaceReviewsResponse>(
      `/places/${placeId}/reviews${qs ? `?${qs}` : ""}`
    );
  },

  async createPlaceReview(
    placeId: string,
    payload: CreatePlaceReviewPayload
  ): Promise<PlaceReviewMutationResponse> {
    return apiClient<PlaceReviewMutationResponse>(
      `/places/${placeId}/reviews`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
  },

  async updatePlaceReview(
    placeId: string,
    reviewId: string,
    payload: UpdatePlaceReviewPayload
  ): Promise<PlaceReviewMutationResponse> {
    return apiClient<PlaceReviewMutationResponse>(
      `/places/${placeId}/reviews/${reviewId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    );
  },

  async deletePlaceReview(
    placeId: string,
    reviewId: string
  ): Promise<PlaceReviewMutationResponse> {
    return apiClient<PlaceReviewMutationResponse>(
      `/places/${placeId}/reviews/${reviewId}`,
      {
        method: "DELETE",
      }
    );
  },
};

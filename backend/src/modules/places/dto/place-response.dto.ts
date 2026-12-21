import { BudgetLevel, PlaceImageStatus } from '@prisma/client';

export class PlaceCategoryDto {
  id: number;
  name: string;
  translations?: Record<string, string> | null;
  slug: string;
  iconUrl: string | null;
}

export class PlaceAreaDto {
  id: number;
  name: string;
  translations?: Record<string, string> | null;
  slug: string;
}

export class PlaceTranslationFieldsDto {
  name?: string;
  description?: string;
  address?: string;
}

export class PlaceImageDto {
  id: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  isPrimary: boolean;
  caption: string | null;
  status?: PlaceImageStatus;
}

export class PlaceSourceDto {
  provider: string;
  externalUrl: string | null;
  sourceRating: number | null;
  sourceReviewCount: number | null;
}

export class PlaceExternalReviewDto {
  authorName: string;
  rating: number;
  comment: string;
  relativeTime: string | null;
  images: string[];
  provider: string;
}

export class PlaceItemDto {
  id: string;
  name: string;
  description: string | null;
  address: string;
  district: string | null;
  city: string | null;
  latitude: number;
  longitude: number;
  distanceMeters: number | null;
  ratingAvg: number;
  reviewCount: number;
  imageCount: number;
  priceLevel: BudgetLevel | null;
  phone: string | null;
  website: string | null;
  openingHours: Record<string, unknown> | null;
  isOpenNow: boolean | null;
  primaryImage: string | null;
  translations?: Record<string, PlaceTranslationFieldsDto> | null;
  category: PlaceCategoryDto | null;
  area: PlaceAreaDto | null;
  similarityScore?: number | null;
}

export class PlaceDetailDto extends PlaceItemDto {
  priceRange: Record<string, unknown> | null;
  tags: string[];
  attributes: Record<string, unknown>;
  images: PlaceImageDto[];
  sources: PlaceSourceDto[];
  amenities: string[];
  externalReviews: PlaceExternalReviewDto[];
}

export class PaginationMetaDto {
  totalItems: number;
  page: number;
  limit: number;
  totalPages: number;
}

export class GeocodedLocationDto {
  lat: number;
  lng: number;
  displayName: string;
}

export class AlternativeSearchIntentDto {
  query: string;
  label: string;
  isNearbyIntent: boolean;
}

export class SearchQueryAnalysisDto {
  activeQuery: string;
  hasMultipleIntents: boolean;
  alternativeIntents: AlternativeSearchIntentDto[];
}

export class AppliedSearchFiltersDto {
  areaId?: number;
  radiusMeters?: number;
  isNearbyIntent?: boolean;
}

export class PaginatedPlacesResponseDto {
  items: PlaceItemDto[];
  meta: PaginationMetaDto;
  /** Present when query was resolved via geocoding (lat/lng or address). */
  geocoded?: GeocodedLocationDto;
  /** True when items are semantic fallback results, not exact keyword matches. */
  isFallback?: boolean;
  /** Facet aggregation counts by category slug for the selected area. */
  categoryCounts?: Record<string, number>;
  /** Multi-intent analysis metadata when user query includes conflicting spatial intents. */
  queryAnalysis?: SearchQueryAnalysisDto;
  /** Backend-resolved filters so Frontend stays a thin client synced to Single-Brain analysis. */
  appliedFilters?: AppliedSearchFiltersDto;
}

export class CategoryItemDto {
  id: number;
  name: string;
  translations?: Record<string, string> | null;
  slug: string;
  iconUrl: string | null;
  sortOrder: number;
  placeCount?: number;
}

export class TravelAreaPrimaryHubDto {
  id: string;
  name: string;
  translations?: Record<string, string> | null;
  hubType: string;
}

export class TravelAreaItemDto {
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
  primaryHub?: TravelAreaPrimaryHubDto | null;
}

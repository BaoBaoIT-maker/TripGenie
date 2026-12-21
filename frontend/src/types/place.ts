export type PlaceCategory =
  | "cafe"
  | "restaurant"
  | "sightseeing"
  | "nature"
  | "entertainment"
  | "culture"
  | "nightlife"
  | "relaxation";

export type SuitableAudience =
  | "couple"
  | "family"
  | "friends"
  | "solo"
  | "kids";

export type TravelStyle =
  | "chill"
  | "checkin"
  | "foodie"
  | "nature"
  | "luxury"
  | "budget"
  | "adventure"
  | "healing";

export interface PlaceOpeningHour {
  dayOfWeek: number; // 0 - Sunday, 1 - Monday, ...
  open: string; // "07:00"
  close: string; // "22:00"
}

export const CONTRIBUTED_PHOTO_STATES = {
  UPLOADING: "uploading",
  PENDING: "pending",
  ERROR: "error",
} as const;

export type ContributedPhotoUploadState =
  (typeof CONTRIBUTED_PHOTO_STATES)[keyof typeof CONTRIBUTED_PHOTO_STATES];

export interface PendingContributedPhoto {
  id: string;
  imageUrl: string;
  caption?: string | null;
  uploadState?: ContributedPhotoUploadState;
  errorMessage?: string | null;
}

export interface PlaceAttributes {
  descriptionEn?: string;
  suggestedDuration?: string;
  whyGo?: string[];
  tips?: string[];
  [key: string]: unknown;
}

export interface PlaceTranslationFields {
  name?: string;
  description?: string;
  address?: string;
}

export interface Place {
  id: string;
  slug: string;
  name: string;
  tagline?: string;
  description: string;
  translations?: Record<string, PlaceTranslationFields> | null;
  whyGo?: string[];
  tips?: string[];
  suggestedDuration?: string;
  category: PlaceCategory;
  categorySlug?: string;
  categoryLabel: string;
  categoryName?: string;
  categoryTranslations?: Record<string, string> | null;
  areaId?: number;
  areaSlug?: string;
  areaName?: string;
  areaTranslations?: Record<string, string> | null;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  rating: number;
  reviewCount: number;
  priceLevel?: 1 | 2 | 3 | 4; // 1: < 50k, 2: 50k-150k, 3: 150k-500k, 4: > 500k
  priceRangeText?: string;
  images: string[];
  pendingContributedImages?: PendingContributedPhoto[];
  coverImage: string;
  phone?: string;
  website?: string;
  tags: string[];
  suitableFor?: SuitableAudience[];
  styles?: TravelStyle[];
  matchScore?: number; // Ví dụ: 95 (%)
  matchReason?: string;
  isOpenNow?: boolean | null;
  openingHoursText?: string;
  attributes?: PlaceAttributes;
  featured?: boolean;
  distanceKm?: number;
  amenities?: string[];
  externalReviews?: PlaceExternalReview[];
  googleMapsUrl?: string;
}

export interface PlaceExternalReview {
  authorName: string;
  rating: number;
  comment: string;
  relativeTime: string | null;
  images: string[];
  provider: string;
}

export const PLACE_REVIEW_UI_CONFIG = {
  MIN_RATING: 1,
  MAX_RATING: 5,
  MAX_COMMENT_LENGTH: 1500,
  MAX_IMAGES: 4,
  MAX_DISPLAY_TAGS: 6,
  PAGE_SIZE: 6,
  SKELETON_COUNT: 3,
  RATING_TIERS: [5, 4, 3, 2, 1] as const,
  FALLBACK_AVATAR_INITIAL: "T",
  GUEST_VIEWER_KEY: "guest",
} as const;

export type PlaceReviewSortMode = "newest" | "highest" | "lowest";

export interface PlaceReviewAuthor {
  id: string;
  fullName: string;
  username?: string | null;
  avatarUrl?: string | null;
}

export interface PlaceReviewItem {
  id: string;
  userId: string;
  placeId: string;
  rating: number;
  comment: string | null;
  images: string[];
  createdAt: string;
  updatedAt: string;
  user: PlaceReviewAuthor;
}

export interface PlaceReviewSummary {
  placeRatingAvg: number;
  placeReviewCount: number;
  communityReviewCount: number;
  communityRatingAvg: number;
  breakdown: Record<"1" | "2" | "3" | "4" | "5", number>;
}

export interface PlaceReviewsResponse {
  items: PlaceReviewItem[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  summary: PlaceReviewSummary;
  myReview: PlaceReviewItem | null;
}

export interface QueryPlaceReviewsParams {
  page?: number;
  limit?: number;
  rating?: number;
  sort?: PlaceReviewSortMode;
}

export interface CreatePlaceReviewPayload {
  rating: number;
  comment?: string | null;
  images?: string[];
}

export interface UpdatePlaceReviewPayload {
  rating?: number;
  comment?: string | null;
  images?: string[];
}

export interface PlaceReviewMutationResponse {
  review?: PlaceReviewItem;
  success?: boolean;
  id?: string;
  placeRatingAvg: number;
  placeReviewCount: number;
}

import { BudgetLevel, Prisma } from '@prisma/client';
import { SearchPlacesDto } from '../dto/search-places.dto';
import { NearbyPlacesDto } from '../dto/nearby-places.dto';

export interface SemanticQualityFilters {
  minRating?: number;
  budgetLevels?: BudgetLevel[];
}

export interface SemanticSearchRepoOptions {
  vector: number[];
  limit: number;
  areaId?: number;
  minSimilarity?: number;
  categorySlugs?: string[];
  spatial?: { lat: number; lng: number; radiusMeters: number };
  qualityFilters?: SemanticQualityFilters;
}

type Numeric = number | string | null | undefined;

/** One raw SQL row (snake_case) returned by the place queries. */
export interface PlaceRow {
  id: string;
  name: string;
  description?: string | null;
  translations?: unknown;
  address: string;
  district?: string | null;
  city?: string | null;
  latitude: Numeric;
  longitude: Numeric;
  price_level?: string | null;
  opening_hours?: unknown;
  phone?: string | null;
  website?: string | null;
  rating_avg?: Numeric;
  review_count?: Numeric;
  image_count?: Numeric;
  category_id?: number | null;
  category_name?: string | null;
  category_name_vi?: string | null;
  category_translations?: unknown;
  category_slug?: string | null;
  category_icon_url?: string | null;
  area_id?: number | null;
  area_name?: string | null;
  area_name_vi?: string | null;
  area_translations?: unknown;
  area_slug?: string | null;
  primary_image?: string | null;
  distance_meters?: Numeric;
  similarity_score?: Numeric;
  full_count?: Numeric;
}

export interface PlaceSearchResult {
  items: PlaceRow[];
  total: number;
  categoryCounts?: Record<string, number>;
}

export type PlaceDetail = Prisma.PlaceGetPayload<{
  include: {
    category: true;
    area: true;
    images: true;
    sources: {
      select: {
        provider: true;
        externalUrl: true;
        sourceRating: true;
        sourceReviewCount: true;
      };
    };
  };
}>;

export type CategoryWithCount = Prisma.CategoryGetPayload<{
  select: {
    id: true;
    name: true;
    nameVi: true;
    translations: true;
    slug: true;
    iconUrl: true;
    sortOrder: true;
    _count: { select: { places: true } };
  };
}>;

export type TravelAreaRow = Prisma.TravelAreaGetPayload<{
  select: {
    id: true;
    name: true;
    nameVi: true;
    translations: true;
    slug: true;
    type: true;
    parentId: true;
    oldNames: true;
    bboxMinLat: true;
    bboxMaxLat: true;
    bboxMinLng: true;
    bboxMaxLng: true;
    transitHubs: {
      select: {
        id: true;
        name: true;
        translations: true;
        hubType: true;
        latitude: true;
        longitude: true;
      };
    };
  };
}>;

export type PlaceForEmbedding = Prisma.PlaceGetPayload<{
  include: { category: true; area: true };
}>;

export interface IPlaceRepository {
  /**
   * Searches and filters places based on multiple dynamic criteria using PostGIS spatial indexing.
   */
  searchPlaces(filters: SearchPlacesDto): Promise<PlaceSearchResult>;

  /**
   * Resolves a landmark name to its geographic coordinates from places or travel areas.
   * When areaId is provided, scopes place lookup to that area before falling back nationwide.
   */
  findLandmarkCoords(
    name: string,
    areaId?: number,
  ): Promise<{ lat: number; lng: number; displayName: string } | null>;

  /**
   * Resolves an administrative area name or alias to its area record in travel_areas.
   */
  findAreaByName(name: string): Promise<{ id: number; name: string } | null>;

  /**
   * Finds nearby places within a specific radius from given GPS coordinates.
   */
  findNearby(dto: NearbyPlacesDto): Promise<PlaceRow[]>;

  /**
   * Finds a place by its unique UUID with full details, images, and sources.
   * When viewerId is provided, also includes the viewer's own PENDING contributed photos.
   */
  findById(id: string, viewerId?: string): Promise<PlaceDetail | null>;

  /**
   * Retrieves all active categories sorted by sortOrder.
   */
  findCategories(): Promise<CategoryWithCount[]>;

  /**
   * Retrieves all active travel areas.
   */
  findTravelAreas(): Promise<TravelAreaRow[]>;

  /**
   * Upserts a vector embedding record for a place in the place_embeddings table.
   */
  upsertPlaceEmbedding(
    placeId: string,
    contentText: string,
    embedding: number[],
    modelName: string,
  ): Promise<void>;

  /**
   * Performs cosine similarity search using pgvector (<=> operator) with optional PostGIS spatial guard.
   */
  searchSemantic(options: SemanticSearchRepoOptions): Promise<PlaceRow[]>;

  /**
   * Finds places that do not yet have an embedding in place_embeddings (or all active places when force=true).
   */
  findPlacesWithoutEmbedding(
    limit: number,
    areaId?: number,
    placeIds?: string[],
    force?: boolean,
  ): Promise<PlaceForEmbedding[]>;
}

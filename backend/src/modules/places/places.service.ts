import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import { PrismaService } from '../../database/prisma.service';
import {
  IMediaStorageProvider,
  RawUploadFile,
} from '../community/interfaces/media-storage.interface';
import { AdminEventsService } from '../admin/events/admin-events.service';
import { AdminLiveEventType } from '../admin/events/admin-events.constants';
import {
  PLACE_ENRICHMENT_CONFIG,
  PLACE_EXTERNAL_CONTENT_CONFIG,
  PLACE_PHOTO_CONTRIBUTION_CONFIG,
  PLACE_SEARCH_CONFIG,
} from './places.constants';
import {
  IPlaceRepository,
  PlaceRow,
  SemanticQualityFilters,
} from './interfaces/place-repository.interface';
import { IEmbeddingService } from './interfaces/embedding-service.interface';
import { GeoJsonService } from '../geo/services/geojson.service';
import {
  GeoJsonFeatureCollection,
  PlaceGeoInput,
} from '../geo/interfaces/geo.interface';
import {
  GeocodedLocation,
  NominatimService,
} from './services/nominatim.service';
import { SearchPlacesDto } from './dto/search-places.dto';
import { NearbyPlacesDto } from './dto/nearby-places.dto';
import {
  SemanticSearchDto,
  SyncEmbeddingsDto,
} from './dto/semantic-search.dto';
import {
  AppliedSearchFiltersDto,
  PaginatedPlacesResponseDto,
  PlaceDetailDto,
  PlaceExternalReviewDto,
  PlaceItemDto,
  CategoryItemDto,
  TravelAreaItemDto,
  SearchQueryAnalysisDto,
} from './dto/place-response.dto';
import { BudgetLevel, PlaceImageStatus, PlaceStatus } from '@prisma/client';
import {
  hasStructuralAddressCue,
  parseVietnamCoordinates,
} from '../../common/utils/string.util';
import { PlaceSortBy } from '../../common/enums/places.enum';
import {
  analyzeSearchQuery,
  buildSearchEntityGazetteer,
  resolveAreaFromGazetteer,
  stripAreaAliasFromLandmark,
  type SearchEntityGazetteer,
} from './utils/search-query-parser.util';
import { checkIsOpenNow } from '../../common/utils/opening-hours.util';
import {
  type AppLocale,
  parsePlaceTranslations,
  parseTranslationsMap,
} from '../../common/i18n/locale.util';

@Injectable()
export class PlacesService {
  private readonly logger = new Logger(PlacesService.name);

  // ponytail: in-memory Gazetteer cache (10m TTL) for ~12 categories & ~60 travel areas (~20KB RAM).
  // Ceiling: admin category/area renames take up to 10m to reflect in query parser; upgrade to Redis pub/sub invalidation if instant master-data sync is needed.
  private gazetteerCache: {
    data: SearchEntityGazetteer;
    expiresAt: number;
  } | null = null;

  constructor(
    @Inject(INJECT_TOKENS.PLACE_REPOSITORY)
    private readonly placeRepo: IPlaceRepository,
    @Inject(INJECT_TOKENS.EMBEDDING_SERVICE)
    private readonly embeddingService: IEmbeddingService,
    private readonly geoJsonService: GeoJsonService,
    private readonly nominatim: NominatimService,
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    @Inject(INJECT_TOKENS.MEDIA_STORAGE_PROVIDER)
    private readonly mediaStorage?: IMediaStorageProvider,
    @Optional()
    private readonly adminEvents?: AdminEventsService,
  ) {}

  private async getSearchGazetteer(): Promise<
    SearchEntityGazetteer | undefined
  > {
    if (this.gazetteerCache && Date.now() < this.gazetteerCache.expiresAt) {
      return this.gazetteerCache.data;
    }
    try {
      const [rawCategories, rawAreas] = await Promise.all([
        this.placeRepo.findCategories(),
        this.placeRepo.findTravelAreas(),
      ]);
      const categories = Array.isArray(rawCategories) ? rawCategories : [];
      const areas = Array.isArray(rawAreas) ? rawAreas : [];
      if (categories.length === 0 && areas.length === 0) {
        return undefined;
      }
      const data = buildSearchEntityGazetteer(categories, areas);
      this.gazetteerCache = {
        data,
        expiresAt: Date.now() + PLACE_SEARCH_CONFIG.GAZETTEER_TTL_MS,
      };
      return data;
    } catch {
      return undefined;
    }
  }

  private async resolveLandmarkCoords(
    landmarkAnchor: string,
    effectiveAreaId: number | undefined,
    gazetteer?: SearchEntityGazetteer,
  ): Promise<GeocodedLocation | null> {
    let landmark = await (effectiveAreaId !== undefined
      ? this.placeRepo.findLandmarkCoords(landmarkAnchor, effectiveAreaId)
      : this.placeRepo.findLandmarkCoords(landmarkAnchor));
    if (!landmark && effectiveAreaId !== undefined) {
      const strippedLandmark = stripAreaAliasFromLandmark(
        landmarkAnchor,
        effectiveAreaId,
        gazetteer,
      );
      if (strippedLandmark) {
        landmark = await this.placeRepo.findLandmarkCoords(
          strippedLandmark,
          effectiveAreaId,
        );
      }
    }
    if (!landmark) {
      landmark = await this.nominatim.geocode(landmarkAnchor);
    }
    return landmark;
  }

  private applyOpenNowPagination(
    rawItems: PlaceRow[],
    openNowOnly: boolean,
    page: number,
    limit: number,
    dbTotal: number,
  ): { items: PlaceItemDto[]; total: number } {
    let items: PlaceItemDto[] = rawItems.map((row) =>
      this.mapToPlaceItemDto(row),
    );
    let total = dbTotal;
    if (openNowOnly) {
      items = items.filter((item) => item.isOpenNow === true);
      total = items.length;
      items = items.slice((page - 1) * limit, page * limit);
    }
    return { items, total };
  }

  private buildSearchResponse(params: {
    items: PlaceItemDto[];
    totalItems: number;
    page: number;
    limit: number;
    totalPages: number;
    geocoded?: GeocodedLocation;
    categoryCounts?: Record<string, number>;
    queryAnalysis?: SearchQueryAnalysisDto;
    appliedFilters?: AppliedSearchFiltersDto;
    isFallback?: boolean;
  }): PaginatedPlacesResponseDto {
    return {
      items: params.items,
      meta: {
        totalItems: params.totalItems,
        page: params.page,
        limit: params.limit,
        totalPages: params.totalPages,
      },
      ...(params.isFallback ? { isFallback: true } : {}),
      ...(params.geocoded ? { geocoded: params.geocoded } : {}),
      categoryCounts: params.categoryCounts,
      ...(params.queryAnalysis ? { queryAnalysis: params.queryAnalysis } : {}),
      ...(params.appliedFilters
        ? { appliedFilters: params.appliedFilters }
        : {}),
    };
  }

  /**
   * Unified search with 3-tier fallback:
   * 1. Coordinates → reverse-geocode → single PIN (items=[])
   * 2. Address     → Nominatim geocode → single PIN (items=[])
   * 3. Keyword     → DB multi-intent query analysis → DB search → NLP semantic fallback
   *
   * Matches Google Maps: coordinates/address show a single pin.
   * Frontend adds a "Tìm quanh đây" button for user-initiated nearby search.
   */
  async searchPlaces(
    dto: SearchPlacesDto,
    locale?: AppLocale,
  ): Promise<PaginatedPlacesResponseDto> {
    const rawKeyword = dto.keyword?.trim() ?? '';
    const page = dto.page || 1;
    const limit = dto.limit || 20;

    // ── Tier 1: Coordinates intent → PIN only ──────────────────────────────────
    if (rawKeyword) {
      const coords = parseVietnamCoordinates(rawKeyword);
      if (coords) {
        const displayName = await this.nominatim.reverseGeocode(
          coords.lat,
          coords.lng,
        );
        return {
          items: [],
          meta: { totalItems: 0, page: 1, limit, totalPages: 0 },
          geocoded: {
            lat: coords.lat,
            lng: coords.lng,
            displayName: displayName ?? rawKeyword,
          },
        };
      }
    }

    // ── Tier 2: Query Understanding ("Split-Then-Judge" + DB Gazetteer) ───────
    const gazetteer =
      rawKeyword || dto.areaSlug ? await this.getSearchGazetteer() : undefined;
    const activeLocales = locale
      ? Array.from(new Set<AppLocale>([locale, 'vi', 'en']))
      : undefined;
    const analyzed = rawKeyword
      ? analyzeSearchQuery(
          rawKeyword,
          gazetteer,
          activeLocales ? { locales: activeLocales } : undefined,
        )
      : null;
    const parsed = analyzed?.primary ?? null;

    const queryAnalysis: SearchQueryAnalysisDto | undefined =
      analyzed && analyzed.alternativeIntents.length > 0
        ? {
            activeQuery: parsed?.rawQuery || rawKeyword,
            hasMultipleIntents: true,
            alternativeIntents: analyzed.alternativeIntents,
          }
        : undefined;

    let effectiveAreaId = dto.areaId;
    if (parsed?.matchedAreaId !== undefined) {
      // Explicit area resolved from the typed query overrides any stale dropdown/URL areaId.
      effectiveAreaId = parsed.matchedAreaId;
    } else if (parsed?.areaName) {
      const area = await this.placeRepo.findAreaByName(parsed.areaName);
      if (area) {
        effectiveAreaId = area.id;
      }
    }

    if (!effectiveAreaId && dto.areaSlug) {
      const gazetteerArea = resolveAreaFromGazetteer(dto.areaSlug, gazetteer);
      if (gazetteerArea) {
        effectiveAreaId = gazetteerArea.id;
      } else {
        const area = await this.placeRepo.findAreaByName(dto.areaSlug);
        if (area) {
          effectiveAreaId = area.id;
        }
      }
    }

    const effectiveCategorySlugs =
      dto.categorySlugs && dto.categorySlugs.length > 0
        ? dto.categorySlugs
        : parsed && parsed.categorySlugs.length > 0
          ? parsed.categorySlugs
          : undefined;

    const hasExplicitQueryArea =
      parsed?.matchedAreaId !== undefined || Boolean(parsed?.areaName);
    const ignoreStaleSpatial = hasExplicitQueryArea && !parsed?.isNearbyIntent;
    const isStaleGpsRadius =
      ignoreStaleSpatial && dto.lat !== undefined && dto.lng !== undefined;
    const explicitRadiusMeters = isStaleGpsRadius
      ? undefined
      : dto.radiusMeters;
    const hasExplicitGps =
      !ignoreStaleSpatial && dto.lat !== undefined && dto.lng !== undefined;

    const resolvedRadiusMeters = hasExplicitGps
      ? (explicitRadiusMeters ??
        parsed?.extractedRadiusMeters ??
        PLACE_SEARCH_CONFIG.DEFAULT_SEARCH_RADIUS_METERS)
      : (explicitRadiusMeters ?? parsed?.extractedRadiusMeters);
    const appliedFilters: AppliedSearchFiltersDto | undefined =
      effectiveAreaId !== undefined ||
      resolvedRadiusMeters !== undefined ||
      parsed?.isNearbyIntent
        ? {
            ...(effectiveAreaId !== undefined
              ? { areaId: effectiveAreaId }
              : {}),
            ...(resolvedRadiusMeters !== undefined
              ? { radiusMeters: resolvedRadiusMeters }
              : {}),
            ...(parsed?.isNearbyIntent ? { isNearbyIntent: true } : {}),
          }
        : undefined;

    const areaLandmarkOnly = Boolean(
      parsed?.matchedAreaFromAreaLandmark &&
      parsed.matchedAreaId !== undefined &&
      parsed.extractedRadiusMeters === undefined,
    );

    // ── Resolve Spatial Context (Landmark DB/Nominatim or Explicit GPS) ──────
    let effectiveGeocoded: GeocodedLocation | undefined =
      parsed?.matchedAreaCoords;
    let effectiveAppliedFilters: AppliedSearchFiltersDto | undefined =
      appliedFilters;
    let resolvedSpatial:
      | { lat: number; lng: number; radiusMeters: number; isLandmark: boolean }
      | undefined;

    if (parsed?.landmarkAnchor && !areaLandmarkOnly) {
      const landmark = await this.resolveLandmarkCoords(
        parsed.landmarkAnchor,
        effectiveAreaId,
        gazetteer,
      );
      if (landmark) {
        const effectiveRadius =
          explicitRadiusMeters ??
          parsed.extractedRadiusMeters ??
          PLACE_SEARCH_CONFIG.DEFAULT_LANDMARK_RADIUS_METERS;
        effectiveAreaId = hasExplicitQueryArea ? effectiveAreaId : undefined;
        resolvedSpatial = {
          lat: landmark.lat,
          lng: landmark.lng,
          radiusMeters: effectiveRadius,
          isLandmark: true,
        };
        effectiveGeocoded = landmark;
        effectiveAppliedFilters =
          effectiveAreaId !== undefined ||
          effectiveRadius !== undefined ||
          parsed.isNearbyIntent
            ? {
                ...(effectiveAreaId !== undefined
                  ? { areaId: effectiveAreaId }
                  : {}),
                ...(effectiveRadius !== undefined
                  ? { radiusMeters: effectiveRadius }
                  : {}),
                ...(parsed.isNearbyIntent ? { isNearbyIntent: true } : {}),
              }
            : undefined;
      }
    }

    if (!resolvedSpatial && hasExplicitGps) {
      resolvedSpatial = {
        lat: dto.lat!,
        lng: dto.lng!,
        radiusMeters:
          resolvedRadiusMeters ??
          PLACE_SEARCH_CONFIG.DEFAULT_SEARCH_RADIUS_METERS,
        isLandmark: false,
      };
    }

    // ── Step 1: Unified Lexical + Spatial SQL Search ─────────────────────────
    const hasAppliedConstraint = Boolean(
      (effectiveCategorySlugs?.length ?? 0) > 0 ||
      effectiveAreaId !== undefined ||
      parsed?.isNearbyIntent,
    );
    const effectiveKeyword = resolvedSpatial?.isLandmark
      ? parsed?.cleanedKeyword.trim() || undefined
      : parsed
        ? parsed.cleanedKeyword.trim()
          ? parsed.cleanedKeyword.trim()
          : hasAppliedConstraint
            ? undefined
            : parsed.landmarkAnchor ||
              parsed.areaName ||
              rawKeyword?.trim() ||
              undefined
        : rawKeyword?.trim() || undefined;

    const openNowOnly = dto.openNow === true;
    const searchFilters: SearchPlacesDto = {
      ...dto,
      areaId: effectiveAreaId,
      categorySlugs: effectiveCategorySlugs,
      keyword: effectiveKeyword,
      ...(resolvedSpatial
        ? {
            lat: resolvedSpatial.lat,
            lng: resolvedSpatial.lng,
            radiusMeters: resolvedSpatial.radiusMeters,
            ...(resolvedSpatial.isLandmark
              ? { sortBy: dto.sortBy || PlaceSortBy.DISTANCE }
              : {}),
          }
        : ignoreStaleSpatial
          ? { lat: undefined, lng: undefined, radiusMeters: undefined }
          : { radiusMeters: resolvedRadiusMeters ?? dto.radiusMeters }),
      page,
      limit,
    };

    const {
      items: rawItems,
      total: dbTotal,
      categoryCounts,
    } = await this.placeRepo.searchPlaces(
      openNowOnly
        ? {
            ...searchFilters,
            page: 1,
            limit: PLACE_SEARCH_CONFIG.OPEN_NOW_SCAN_LIMIT,
          }
        : searchFilters,
    );

    const step1 = this.applyOpenNowPagination(
      rawItems,
      openNowOnly,
      page,
      limit,
      dbTotal,
    );
    if (step1.items.length > 0 || (openNowOnly && step1.total > 0)) {
      return this.buildSearchResponse({
        items: step1.items,
        totalItems: step1.total,
        page,
        limit,
        totalPages: Math.ceil(step1.total / limit) || 1,
        geocoded: effectiveGeocoded,
        categoryCounts,
        queryAnalysis,
        appliedFilters: effectiveAppliedFilters,
      });
    }

    // ── Address Geocoding Fallback (language-independent structural cues; skipped when category detected) ──
    if (
      !resolvedSpatial &&
      rawKeyword &&
      (parsed?.categorySlugs.length ?? 0) === 0 &&
      hasStructuralAddressCue(rawKeyword, { allowCommaHierarchy: true })
    ) {
      const geocoded = await this.nominatim.geocode(rawKeyword);
      if (geocoded) {
        return this.buildSearchResponse({
          items: [],
          totalItems: 0,
          page: 1,
          limit,
          totalPages: 0,
          geocoded,
          categoryCounts,
          queryAnalysis,
          appliedFilters: effectiveAppliedFilters,
        });
      }
    }

    // ── Step 2: Hybrid Semantic + Spatial Search Fallback (resilient: degrades to Step 3 on failure) ──
    const semanticQuery = resolvedSpatial
      ? effectiveKeyword
        ? parsed?.semanticText || effectiveKeyword
        : undefined
      : parsed?.semanticText || effectiveKeyword || rawKeyword || undefined;

    if (semanticQuery) {
      this.logger.log(
        `Keyword "${semanticQuery}" not found in DB — falling back to semantic search`,
      );
      const semanticLimit = openNowOnly
        ? Math.min(
            PLACE_SEARCH_CONFIG.OPEN_NOW_SCAN_LIMIT,
            Math.max(
              limit * PLACE_SEARCH_CONFIG.OPEN_NOW_SEMANTIC_MULTIPLIER,
              PLACE_SEARCH_CONFIG.OPEN_NOW_SEMANTIC_MIN_SCAN,
            ),
          )
        : limit;
      const semanticSpatial = resolvedSpatial
        ? {
            lat: resolvedSpatial.lat,
            lng: resolvedSpatial.lng,
            radiusMeters: resolvedSpatial.radiusMeters,
          }
        : undefined;
      const semanticAreaId = resolvedSpatial
        ? undefined
        : (effectiveAreaId ?? dto.areaId);
      const hasQualityFilters =
        dto.minRating !== undefined ||
        (dto.budgetLevels !== undefined && dto.budgetLevels.length > 0);
      const qualityFilters: SemanticQualityFilters | undefined =
        hasQualityFilters
          ? {
              ...(dto.minRating !== undefined
                ? { minRating: dto.minRating }
                : {}),
              ...(dto.budgetLevels && dto.budgetLevels.length > 0
                ? { budgetLevels: dto.budgetLevels }
                : {}),
            }
          : undefined;

      try {
        // Embed once and reuse vector across category-scoped and category-relaxed lookups.
        const queryVector =
          await this.embeddingService.generateEmbedding(semanticQuery);
        const runSemantic = async (categorySlugs?: string[]) => {
          const raw = await this.searchSemantic({
            query: semanticQuery,
            precomputedVector: queryVector,
            areaId: semanticAreaId,
            categorySlugs,
            limit: semanticLimit,
            minSimilarity: PLACE_SEARCH_CONFIG.SEMANTIC_FALLBACK_MIN_SIMILARITY,
            ...(semanticSpatial ? { spatial: semanticSpatial } : {}),
            ...(qualityFilters ? { qualityFilters } : {}),
          });
          return openNowOnly
            ? raw.filter((item) => item.isOpenNow === true).slice(0, limit)
            : raw;
        };

        let semantic = await runSemantic(effectiveCategorySlugs);
        if (
          semantic.length === 0 &&
          (effectiveCategorySlugs?.length ?? 0) > 0 &&
          (resolvedSpatial !== undefined || semanticAreaId !== undefined)
        ) {
          semantic = await runSemantic(undefined);
        }

        if (semantic.length > 0) {
          return this.buildSearchResponse({
            items: semantic,
            totalItems: semantic.length,
            page: 1,
            limit,
            totalPages: 1,
            isFallback: true,
            geocoded: effectiveGeocoded,
            categoryCounts,
            queryAnalysis,
            appliedFilters: effectiveAppliedFilters,
          });
        }
      } catch (err) {
        this.logger.warn(
          `Semantic fallback failed for "${semanticQuery}" — degrading to SQL relaxation: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // ── Step 3: Graceful Relaxation Fallback (drop vibe/adjective keyword, keep spatial + category) ──
    if (
      effectiveKeyword &&
      (resolvedSpatial !== undefined ||
        (effectiveAreaId !== undefined &&
          (effectiveCategorySlugs?.length ?? 0) > 0))
    ) {
      const relaxedDto: SearchPlacesDto = {
        ...searchFilters,
        keyword: undefined,
      };
      const { items: relaxedRaw, total: relaxedDbTotal } =
        await this.placeRepo.searchPlaces(
          openNowOnly
            ? {
                ...relaxedDto,
                page: 1,
                limit: PLACE_SEARCH_CONFIG.OPEN_NOW_SCAN_LIMIT,
              }
            : relaxedDto,
        );
      const relaxed = this.applyOpenNowPagination(
        relaxedRaw,
        openNowOnly,
        page,
        limit,
        relaxedDbTotal,
      );
      if (relaxed.items.length > 0 || (openNowOnly && relaxed.total > 0)) {
        return this.buildSearchResponse({
          items: relaxed.items,
          totalItems: relaxed.total,
          page,
          limit,
          totalPages: Math.ceil(relaxed.total / limit) || 1,
          isFallback: true,
          geocoded: effectiveGeocoded,
          categoryCounts,
          queryAnalysis,
          appliedFilters: effectiveAppliedFilters,
        });
      }
    }

    return this.buildSearchResponse({
      items: [],
      totalItems: 0,
      page,
      limit,
      totalPages: 0,
      geocoded: effectiveGeocoded,
      categoryCounts,
      queryAnalysis,
      appliedFilters: effectiveAppliedFilters,
    });
  }

  /**
   * Search places and return RFC 7946 compliant GeoJSON FeatureCollection.
   */
  async searchPlacesGeoJson(
    dto: SearchPlacesDto,
  ): Promise<GeoJsonFeatureCollection> {
    const limit = dto.limit ?? 100;
    const { items: rawItems, total } = await this.placeRepo.searchPlaces({
      ...dto,
      limit,
    });

    const geoInputs: PlaceGeoInput[] = rawItems.map((row) => ({
      id: row.id,
      name: row.name,
      address: row.address,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      ratingAvg: row.rating_avg ? Number(row.rating_avg) : null,
      reviewCount: row.review_count ? Number(row.review_count) : null,
      priceLevel: row.price_level || null,
      category: row.category_id
        ? {
            id: row.category_id,
            name: row.category_name || '',
          }
        : null,
      area: row.area_id ? { id: row.area_id, name: row.area_name || '' } : null,
      distanceMeters:
        row.distance_meters !== null && row.distance_meters !== undefined
          ? Math.round(Number(row.distance_meters))
          : null,
    }));

    return this.geoJsonService.buildFeatureCollection(geoInputs, {
      total,
      count: geoInputs.length,
      page: dto.page || 1,
    });
  }

  /**
   * Find nearby places using GPS coordinates.
   */
  async getNearbyPlaces(dto: NearbyPlacesDto): Promise<PlaceItemDto[]> {
    const rawItems = await this.placeRepo.findNearby(dto);
    return rawItems.map((row) => this.mapToPlaceItemDto(row));
  }

  /**
   * Natural language semantic search using Gemini Vector Embeddings & pgvector.
   */
  async searchSemantic(
    dto: SemanticSearchDto & {
      spatial?: { lat: number; lng: number; radiusMeters: number };
      qualityFilters?: SemanticQualityFilters;
      precomputedVector?: number[];
    },
  ): Promise<PlaceItemDto[]> {
    let vector = dto.precomputedVector;
    if (!vector) {
      this.logger.log(
        `Generating embedding for semantic query: "${dto.query}"`,
      );
      vector = await this.embeddingService.generateEmbedding(dto.query);
    }
    const minSimilarity =
      dto.minSimilarity ?? PLACE_SEARCH_CONFIG.SEMANTIC_DEFAULT_MIN_SIMILARITY;
    const limit = dto.limit || PLACE_SEARCH_CONFIG.DEFAULT_SEMANTIC_LIMIT;

    const rawItems = await this.placeRepo.searchSemantic({
      vector,
      limit,
      areaId: dto.areaId,
      minSimilarity,
      categorySlugs: dto.categorySlugs,
      ...(dto.spatial ? { spatial: dto.spatial } : {}),
      ...(dto.qualityFilters ? { qualityFilters: dto.qualityFilters } : {}),
    });

    return rawItems.map((row) => {
      const dtoItem = this.mapToPlaceItemDto(row);
      dtoItem.similarityScore = Number(row.similarity_score) || null;
      return dtoItem;
    });
  }

  /**
   * Generates and stores vector embeddings for places without embeddings.
   */
  async syncEmbeddings(
    dto: SyncEmbeddingsDto & { placeIds?: string[] },
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    const limit = dto.limit || 50;
    const places = dto.force
      ? await this.placeRepo.findPlacesWithoutEmbedding(
          limit,
          dto.areaId,
          dto.placeIds,
          true,
        )
      : dto.placeIds?.length
        ? await this.placeRepo.findPlacesWithoutEmbedding(
            limit,
            dto.areaId,
            dto.placeIds,
          )
        : await this.placeRepo.findPlacesWithoutEmbedding(limit, dto.areaId);

    this.logger.log(`Syncing vector embeddings for ${places.length} places...`);
    let succeeded = 0;
    let failed = 0;

    if (places.length === 0) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    const batchEmbed = this.embeddingService.generateEmbeddingsBatch?.bind(
      this.embeddingService,
    );
    const modelName = this.embeddingService.getModelName();

    if (batchEmbed) {
      const batchSize = PLACE_ENRICHMENT_CONFIG.EMBEDDING_BATCH_SIZE;
      for (let i = 0; i < places.length; i += batchSize) {
        const chunk = places.slice(i, i + batchSize);
        const texts = chunk.map((p) => this.buildPlaceEmbeddingText(p));
        try {
          const vectors = await batchEmbed(texts);
          let idxCursor = 0;
          const workerCount = Math.min(
            PLACE_ENRICHMENT_CONFIG.EMBEDDING_CONCURRENCY,
            chunk.length,
          );
          await Promise.all(
            Array.from({ length: workerCount }, async () => {
              while (true) {
                const idx = idxCursor++;
                if (idx >= chunk.length) break;
                try {
                  await this.placeRepo.upsertPlaceEmbedding(
                    chunk[idx].id,
                    texts[idx],
                    vectors[idx],
                    modelName,
                  );
                  succeeded++;
                } catch (err) {
                  failed++;
                  this.logger.warn(
                    `Failed to upsert embedding for place "${chunk[idx].name}": ${err instanceof Error ? err.message : String(err)}`,
                  );
                }
              }
            }),
          );
        } catch (err) {
          failed += chunk.length;
          this.logger.warn(
            `Batch embedding failed for ${chunk.length} places: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        if (i + batchSize < places.length) {
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              PLACE_ENRICHMENT_CONFIG.EMBEDDING_BATCH_DELAY_MS,
            ),
          );
        }
      }
    } else {
      let cursor = 0;
      const workerCount = Math.min(
        PLACE_ENRICHMENT_CONFIG.EMBEDDING_CONCURRENCY,
        places.length,
      );

      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= places.length) break;
            const place = places[idx];
            try {
              const contentText = this.buildPlaceEmbeddingText(place);
              const vector =
                await this.embeddingService.generateEmbedding(contentText);
              await this.placeRepo.upsertPlaceEmbedding(
                place.id,
                contentText,
                vector,
                modelName,
              );
              succeeded++;
            } catch (err) {
              failed++;
              this.logger.warn(
                `Failed to sync embedding for place "${place.name}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }),
      );
    }

    return {
      processed: places.length,
      succeeded,
      failed,
    };
  }

  private buildPlaceEmbeddingText(
    place: Awaited<
      ReturnType<IPlaceRepository['findPlacesWithoutEmbedding']>
    >[number],
  ): string {
    const categoryName = place.category?.name || '';
    const areaName = place.area?.name || '';
    const address = place.address || '';
    const tags =
      Array.isArray(place.tags) && place.tags.length > 0
        ? `Đặc trưng: ${place.tags.join(', ')}.`
        : '';
    const desc = place.description ? `Mô tả: ${place.description}.` : '';
    const areaPart = areaName ? `Khu vực: ${areaName}.` : '';
    const placeTranslations = parsePlaceTranslations(
      (place as { translations?: unknown }).translations,
    );
    const altNames = placeTranslations
      ? Array.from(
          new Set(
            Object.values(placeTranslations)
              .map((t) => t.name)
              .filter((n): n is string => Boolean(n && n !== place.name)),
          ),
        )
      : [];
    const altNamesPart =
      altNames.length > 0 ? `Tên khác: ${altNames.join(', ')}.` : '';

    return `${place.name}. ${altNamesPart} Danh mục: ${categoryName}. Địa chỉ: ${address}. ${areaPart} ${desc} ${tags}`
      .trim()
      .replace(/\s+/g, ' ');
  }

  /**
   * Retrieve full details of a place by its UUID.
   * When viewerId is provided, includes the viewer's own PENDING contributed photos
   * while keeping primaryImage strictly from APPROVED images.
   */
  async getPlaceById(id: string, viewerId?: string): Promise<PlaceDetailDto> {
    const place = viewerId
      ? await this.placeRepo.findById(id, viewerId)
      : await this.placeRepo.findById(id);
    if (!place) {
      throw new NotFoundException(`Place with ID "${id}" not found`);
    }

    const rawImages = place.images || [];
    const approvedImages = rawImages.filter(
      (img) => !img.status || img.status === PlaceImageStatus.APPROVED,
    );
    const pendingOwnImages = rawImages.filter(
      (img) => img.status === PlaceImageStatus.PENDING,
    );
    const orderedImages = [...approvedImages, ...pendingOwnImages];

    const baseDto = this.mapToPlaceItemDto({
      id: place.id,
      name: place.name,
      description: place.description,
      translations: (place as { translations?: unknown }).translations,
      address: place.address,
      district: null,
      city: place.area?.name || null,
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
      price_level: place.priceLevel,
      opening_hours: place.openingHours,
      phone: place.phone,
      website: place.website,
      rating_avg: Number(place.ratingAvg),
      review_count: place.reviewCount,
      image_count: place.imageCount,
      category_id: place.category?.id,
      category_name: place.category?.name,
      category_translations: (
        place.category as { translations?: unknown } | null
      )?.translations,
      category_slug: place.category?.slug,
      category_icon_url: place.category?.iconUrl,
      area_id: place.area?.id,
      area_name: place.area?.name,
      area_translations: (place.area as { translations?: unknown } | null)
        ?.translations,
      area_slug: place.area?.slug,
      primary_image: approvedImages[0]?.imageUrl || null,
      distance_meters: null,
    });

    const { amenities, externalReviews } = this.extractSanitizedExternalContent(
      place.sources || [],
    );

    return {
      ...baseDto,
      priceRange: place.priceRange as Record<string, unknown> | null,
      tags: place.tags || [],
      attributes: (place.attributes as Record<string, unknown>) || {},
      images: orderedImages.map((img) => ({
        id: img.id,
        imageUrl: img.imageUrl,
        thumbnailUrl: img.thumbnailUrl,
        isPrimary: img.isPrimary,
        caption: img.caption,
        status: img.status,
      })),
      sources: (place.sources || []).map((src) => ({
        provider: src.provider,
        externalUrl: src.externalUrl,
        sourceRating: src.sourceRating,
        sourceReviewCount: src.sourceReviewCount,
      })),
      amenities,
      externalReviews,
    };
  }

  /**
   * Trust-boundary sanitizer for external crawled payload stored in `place_sources.raw_data`.
   * Validates types, clamps ratings/lengths, deduplicates amenities, and restricts image URLs
   * strictly to HTTPS Google User Content hosts before exposing them via the public API.
   */
  private extractSanitizedExternalContent(
    sources: Array<{ provider: string; rawData?: unknown }>,
  ): {
    amenities: string[];
    externalReviews: PlaceExternalReviewDto[];
  } {
    const cfg = PLACE_EXTERNAL_CONTENT_CONFIG;
    const amenities: string[] = [];
    const seenAmenities = new Set<string>();
    const externalReviews: PlaceExternalReviewDto[] = [];

    const isTrustedImageUrl = (rawUrl: unknown): rawUrl is string => {
      if (typeof rawUrl !== 'string') return false;
      try {
        const parsed = new URL(rawUrl.trim());
        return (
          parsed.protocol === 'https:' &&
          parsed.hostname.toLowerCase().endsWith(cfg.ALLOWED_IMAGE_HOST_SUFFIX)
        );
      } catch {
        return false;
      }
    };

    for (const src of sources) {
      const raw = src.rawData;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;

      if (Array.isArray(record.amenities)) {
        for (const item of record.amenities) {
          if (amenities.length >= cfg.MAX_AMENITIES) break;
          if (typeof item !== 'string') continue;
          const clean = item.trim().slice(0, cfg.MAX_AMENITY_LENGTH);
          if (!clean) continue;
          const key = clean.toLowerCase();
          if (seenAmenities.has(key)) continue;
          seenAmenities.add(key);
          amenities.push(clean);
        }
      }

      if (Array.isArray(record.externalReviews)) {
        for (const entry of record.externalReviews) {
          if (externalReviews.length >= cfg.MAX_EXTERNAL_REVIEWS) break;
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
          }
          const rev = entry as Record<string, unknown>;

          const authorName =
            typeof rev.authorName === 'string'
              ? rev.authorName.trim().slice(0, cfg.MAX_AUTHOR_NAME_LENGTH)
              : '';
          const numericRating = Number(rev.rating);
          if (!authorName || !Number.isFinite(numericRating)) continue;

          const rating = Math.min(
            cfg.MAX_RATING,
            Math.max(cfg.MIN_RATING, Math.round(numericRating)),
          );
          const comment =
            typeof rev.comment === 'string'
              ? rev.comment.trim().slice(0, cfg.MAX_COMMENT_LENGTH)
              : '';
          const relativeTime =
            typeof rev.relativeTime === 'string' && rev.relativeTime.trim()
              ? rev.relativeTime.trim().slice(0, cfg.MAX_RELATIVE_TIME_LENGTH)
              : null;
          const images = Array.isArray(rev.images)
            ? rev.images
                .filter(isTrustedImageUrl)
                .map((url) => url.trim())
                .slice(0, cfg.MAX_IMAGES_PER_EXTERNAL_REVIEW)
            : [];

          if (!comment && images.length === 0) continue;

          const provider =
            typeof rev.source === 'string' && rev.source.trim()
              ? rev.source.trim()
              : src.provider || cfg.GOOGLE_MAPS_PROVIDER;

          externalReviews.push({
            authorName,
            rating,
            comment,
            relativeTime,
            images,
            provider,
          });
        }
      }
    }

    return { amenities, externalReviews };
  }

  /**
   * List all categories for the frontend filter form.
   */
  async getCategories(): Promise<CategoryItemDto[]> {
    const categories = await this.placeRepo.findCategories();
    return categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      translations: parseTranslationsMap(cat.translations),
      slug: cat.slug,
      iconUrl: cat.iconUrl,
      sortOrder: cat.sortOrder,
      placeCount: cat._count?.places || 0,
    }));
  }

  /**
   * List all active travel areas.
   */
  async getTravelAreas(): Promise<TravelAreaItemDto[]> {
    const areas = await this.placeRepo.findTravelAreas();
    return areas.map((area) => {
      const sortedHubs = [...(area.transitHubs || [])].sort((a, b) => {
        const order: Record<string, number> = {
          AIRPORT: 1,
          BUS_TERMINAL: 2,
          TRAIN_STATION: 3,
        };
        return (order[a.hubType] ?? 99) - (order[b.hubType] ?? 99);
      });
      const primaryHub = sortedHubs[0];
      const lat =
        area.bboxMinLat !== null && area.bboxMaxLat !== null
          ? (area.bboxMinLat + area.bboxMaxLat) / 2
          : (primaryHub?.latitude ?? null);
      const lng =
        area.bboxMinLng !== null && area.bboxMaxLng !== null
          ? (area.bboxMinLng + area.bboxMaxLng) / 2
          : (primaryHub?.longitude ?? null);

      return {
        id: area.id,
        name: area.name,
        translations: parseTranslationsMap(area.translations),
        slug: area.slug,
        type: area.type,
        bbox: {
          minLat: area.bboxMinLat,
          maxLat: area.bboxMaxLat,
          minLng: area.bboxMinLng,
          maxLng: area.bboxMaxLng,
        },
        latitude: lat,
        longitude: lng,
        primaryHub: primaryHub
          ? {
              id: primaryHub.id,
              name: primaryHub.name,
              translations: parseTranslationsMap(primaryHub.translations),
              hubType: primaryHub.hubType,
            }
          : null,
      };
    });
  }

  /**
   * Private helper to map raw SQL or Prisma row to PlaceItemDto.
   */
  private mapToPlaceItemDto(row: PlaceRow): PlaceItemDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description || null,
      address: row.address,
      district: row.district || null,
      city: row.city || null,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      distanceMeters:
        row.distance_meters !== null && row.distance_meters !== undefined
          ? Math.round(Number(row.distance_meters))
          : null,
      ratingAvg: Number(row.rating_avg) || 0,
      reviewCount: Number(row.review_count) || 0,
      imageCount: Number(row.image_count) || 0,
      priceLevel: (row.price_level as BudgetLevel) || null,
      phone: row.phone || null,
      website: row.website || null,
      openingHours: (row.opening_hours as Record<string, unknown>) || null,
      isOpenNow: checkIsOpenNow(row.opening_hours),
      primaryImage: row.primary_image || null,
      translations: parsePlaceTranslations(row.translations),
      similarityScore:
        row.similarity_score !== null && row.similarity_score !== undefined
          ? Number(row.similarity_score)
          : null,
      category: row.category_id
        ? {
            id: row.category_id,
            name: row.category_name as string,
            translations: parseTranslationsMap(row.category_translations),
            slug: row.category_slug as string,
            iconUrl: row.category_icon_url ?? null,
          }
        : null,
      area: row.area_id
        ? {
            id: row.area_id,
            name: row.area_name as string,
            translations: parseTranslationsMap(row.area_translations),
            slug: row.area_slug as string,
          }
        : null,
    };
  }

  /**
   * User contributes a real photo for an active place.
   * Strictly accepts images only (rejects videos), uploads via IMediaStorageProvider,
   * and persists as PENDING until approved by an Admin.
   */
  async contributePlacePhoto(
    placeId: string,
    userId: string,
    file: RawUploadFile | undefined,
    caption?: string,
  ) {
    const cfg = PLACE_PHOTO_CONTRIBUTION_CONFIG;

    if (!file) {
      throw new BadRequestException(cfg.MESSAGES.FILE_REQUIRED);
    }

    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    if (normalizedMime.startsWith('video/')) {
      throw new BadRequestException(cfg.MESSAGES.VIDEO_REJECTED);
    }

    const isAllowedImage = (
      cfg.ALLOWED_IMAGE_MIME_TYPES as readonly string[]
    ).includes(normalizedMime);
    if (!isAllowedImage) {
      throw new BadRequestException(cfg.MESSAGES.INVALID_MIME);
    }

    if (!file.buffer || file.size <= 0) {
      throw new BadRequestException(cfg.MESSAGES.FILE_REQUIRED);
    }

    if (file.size > cfg.MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(cfg.MESSAGES.FILE_TOO_LARGE);
    }

    if (!this.prisma || !this.mediaStorage) {
      throw new ServiceUnavailableException(cfg.MESSAGES.STORAGE_UNAVAILABLE);
    }

    const place = await this.prisma.place.findFirst({
      where: {
        id: placeId,
        deletedAt: null,
        status: PlaceStatus.ACTIVE,
      },
      select: { id: true, name: true },
    });

    if (!place) {
      throw new NotFoundException(cfg.MESSAGES.PLACE_NOT_FOUND);
    }

    const [uploaded] = await this.mediaStorage.saveFiles([file], {
      folder: cfg.CLOUDINARY_FOLDER,
      imageOnly: true,
      maxFileSizeBytes: cfg.MAX_FILE_SIZE_BYTES,
      maxFiles: 1,
    });

    const trimmedCaption = caption?.trim() || null;

    const created = await this.prisma.placeImage.create({
      data: {
        placeId: place.id,
        imageUrl: uploaded.url,
        thumbnailUrl: uploaded.url,
        caption: trimmedCaption,
        source: cfg.SOURCE_TAG,
        status: PlaceImageStatus.PENDING,
        isPrimary: false,
        uploadedById: userId,
      },
      select: {
        id: true,
        placeId: true,
        imageUrl: true,
        caption: true,
        status: true,
        createdAt: true,
      },
    });

    void this.adminEvents?.emit({
      type: AdminLiveEventType.PLACE_PHOTO_SUBMITTED,
      payload: {
        imageId: created.id,
        placeId: place.id,
        placeName: place.name,
        imageUrl: created.imageUrl,
      },
      timestamp: new Date().toISOString(),
    });

    return {
      message: cfg.MESSAGES.SUCCESS,
      image: created,
    };
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import {
  IPlaceRepository,
  PlaceSearchResult,
  PlaceRow,
  PlaceDetail,
  CategoryWithCount,
  TravelAreaRow,
  PlaceForEmbedding,
  SemanticSearchRepoOptions,
} from './interfaces/place-repository.interface';
import { SearchPlacesDto } from './dto/search-places.dto';
import { NearbyPlacesDto } from './dto/nearby-places.dto';
import { PLACE_SEARCH_CONFIG } from './places.constants';
import { PlaceSortBy, SortOrder } from '../../common/enums/places.enum';
import {
  toFoldedAscii,
  toFoldedLikePattern,
  toRawLikePattern,
} from '../../common/utils/place-search-sql.util';

/** Columns shared by every place listing query. district/city come from the area and its parent. */
const PLACE_COLUMNS = `
        p.id,
        p.name,
        p.description,
        p.translations,
        p.address,
        CASE WHEN a.type::text = 'DISTRICT' THEN a.name END AS district,
        COALESCE(pa.name, a.name) AS city,
        p.latitude,
        p.longitude,
        p.price_level,
        p.opening_hours,
        p.phone,
        p.website,
        p.rating_avg,
        p.review_count,
        p.image_count,
        c.id AS category_id,
        c.name AS category_name,
        c.translations AS category_translations,
        c.slug AS category_slug,
        c.icon_url AS category_icon_url,
        a.id AS area_id,
        a.name AS area_name,
        a.translations AS area_translations,
        a.slug AS area_slug,
        (
          SELECT pi.image_url FROM place_images pi
          WHERE pi.place_id = p.id AND pi.status = 'APPROVED'
          ORDER BY pi.is_primary DESC, pi.display_order ASC, pi.created_at ASC
          LIMIT 1
        ) AS primary_image`;

const PLACE_JOINS = `
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN travel_areas a ON p.area_id = a.id
      LEFT JOIN travel_areas pa ON a.parent_id = pa.id`;

@Injectable()
export class PlacesRepository implements IPlaceRepository {
  private readonly logger = new Logger(PlacesRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async searchPlaces(filters: SearchPlacesDto): Promise<PlaceSearchResult> {
    const {
      keyword,
      areaId,
      categorySlugs,
      lat,
      lng,
      radiusMeters,
      budgetLevels,
      minRating,
      sortBy = PlaceSortBy.DISTANCE,
      sortOrder,
      page = 1,
      limit = 20,
    } = filters;

    const hasLocation = lat !== undefined && lng !== undefined;
    const conditions: string[] = [
      "p.status = 'ACTIVE'",
      'p.deleted_at IS NULL',
    ];
    const args: unknown[] = [];
    let paramIdx = 1;

    // Optional GPS location parameters
    let locLngIdx: number | null = null;
    let locLatIdx: number | null = null;
    if (hasLocation) {
      locLngIdx = paramIdx++;
      locLatIdx = paramIdx++;
      args.push(lng, lat);
    }

    // ponytail: Covers 3-level AreaType hierarchy (Province -> District -> Zone) via existing PLACE_JOINS (ceiling: 3 levels; upgrade path: WITH RECURSIVE CTE if AreaType depth exceeds 3).
    if (areaId !== undefined) {
      const areaIdx = paramIdx++;
      conditions.push(
        `(p.area_id = $${areaIdx} OR a.parent_id = $${areaIdx} OR pa.parent_id = $${areaIdx})`,
      );
      args.push(areaId);
    }

    // Filter by Categories (by slug)
    if (categorySlugs && categorySlugs.length > 0) {
      const placeholders = categorySlugs.map(() => `$${paramIdx++}`).join(', ');
      conditions.push(`c.slug IN (${placeholders})`);
      args.push(...categorySlugs);
    }

    // Filter by Budget Levels
    if (budgetLevels && budgetLevels.length > 0) {
      const placeholders = budgetLevels.map(() => `$${paramIdx++}`).join(', ');
      conditions.push(`p.price_level::text IN (${placeholders})`);
      args.push(...budgetLevels);
    }

    // Filter by minimum Rating
    if (minRating !== undefined) {
      conditions.push(`p.rating_avg >= $${paramIdx++}`);
      args.push(minRating);
    }

    // Filter by Keyword (tokenized AND across accented name, folded translations, address, description, tags)
    if (keyword && keyword.trim() !== '') {
      const trimmed = keyword.trim();
      const rawTokens = trimmed
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= PLACE_SEARCH_CONFIG.MIN_KEYWORD_TOKEN_LEN);
      const tokens = (rawTokens.length > 0 ? rawTokens : [trimmed]).slice(
        0,
        PLACE_SEARCH_CONFIG.MAX_KEYWORD_TOKENS,
      );
      // ponytail: token-level AND matching via ILIKE / place_search_names stays index-assisted up to ~50k places; upgrade path: PostgreSQL tsvector + GIN index.
      for (const token of tokens) {
        const kw = toRawLikePattern(token);
        const normKw = toFoldedLikePattern(token);
        const tagRaw = token.toLowerCase();
        const kwIdx = paramIdx++;
        const normIdx = paramIdx++;
        const tagIdx = paramIdx++;
        conditions.push(
          `(p.name ILIKE $${kwIdx} OR public.place_search_names(p.name, p.translations) ILIKE $${normIdx} OR p.address ILIKE $${kwIdx} OR p.description ILIKE $${kwIdx} OR p.tags @> ARRAY[$${tagIdx}]::text[])`,
        );
        args.push(kw, normKw, tagRaw);
      }
    }

    // Filter by Spatial Bounding Radius (PostGIS ST_DWithin)
    if (hasLocation && locLngIdx && locLatIdx) {
      const radius =
        radiusMeters || PLACE_SEARCH_CONFIG.DEFAULT_SEARCH_RADIUS_METERS;
      const radiusIdx = paramIdx++;
      conditions.push(
        `ST_DWithin(p.location, ST_SetSRID(ST_MakePoint($${locLngIdx}, $${locLatIdx}), 4326), $${radiusIdx})`,
      );
      args.push(radius);
    }

    // Sort order construction (NAME defaults to ASC A-Z when caller omits sortOrder)
    const effectiveSortOrder =
      sortOrder ??
      (sortBy === PlaceSortBy.NAME ? SortOrder.ASC : SortOrder.DESC);
    const orderDir = effectiveSortOrder === SortOrder.ASC ? 'ASC' : 'DESC';
    const hasImageOrder = '(CASE WHEN p.image_count > 0 THEN 0 ELSE 1 END) ASC';
    let orderByClause = '';

    if (sortBy === PlaceSortBy.DISTANCE && hasLocation) {
      orderByClause = `${hasImageOrder}, distance_meters ASC, p.rating_avg DESC`; // nearest first, regardless of sortOrder
    } else if (sortBy === PlaceSortBy.RATING) {
      orderByClause = `${hasImageOrder}, p.rating_avg ${orderDir}, p.review_count ${orderDir}`;
    } else if (sortBy === PlaceSortBy.POPULARITY) {
      orderByClause = `${hasImageOrder}, p.review_count ${orderDir}, p.rating_avg ${orderDir}`;
    } else if (sortBy === PlaceSortBy.NAME) {
      orderByClause = `${hasImageOrder}, p.name ${orderDir}`;
    } else {
      // Fallback
      orderByClause = hasLocation
        ? `${hasImageOrder}, distance_meters ASC`
        : `${hasImageOrder}, p.rating_avg DESC, p.created_at DESC`;
    }

    // Pagination
    const offset = (page - 1) * limit;
    const limitIdx = paramIdx++;
    const offsetIdx = paramIdx++;
    args.push(limit, offset);

    const distanceSelect =
      hasLocation && locLngIdx && locLatIdx
        ? `ST_Distance(p.location, ST_SetSRID(ST_MakePoint($${locLngIdx}, $${locLatIdx}), 4326), true) AS distance_meters`
        : `NULL AS distance_meters`;

    const sql = `
      SELECT
        ${PLACE_COLUMNS},
        ${distanceSelect},
        COUNT(*) OVER() AS full_count
      FROM places p${PLACE_JOINS}
      WHERE ${conditions.join(' AND ')}
      ORDER BY ${orderByClause}
      LIMIT $${limitIdx} OFFSET $${offsetIdx};
    `;

    const countQuery =
      areaId !== undefined
        ? this.prisma.$queryRawUnsafe<{ slug: string; count: number }[]>(
            `SELECT c.slug, COUNT(p.id)::int AS count
             FROM places p
             JOIN categories c ON p.category_id = c.id
             LEFT JOIN travel_areas a ON p.area_id = a.id
             LEFT JOIN travel_areas pa ON a.parent_id = pa.id
             WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
               AND (p.area_id = $1 OR a.parent_id = $1 OR pa.parent_id = $1)
             GROUP BY c.slug;`,
            areaId,
          )
        : this.prisma.$queryRawUnsafe<{ slug: string; count: number }[]>(
            `SELECT c.slug, COUNT(p.id)::int AS count
             FROM places p
             JOIN categories c ON p.category_id = c.id
             WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
             GROUP BY c.slug;`,
          );

    const [rows, countRows] = await Promise.all([
      this.prisma.$queryRawUnsafe<PlaceRow[]>(sql, ...args),
      countQuery,
    ]);
    const total = rows.length > 0 ? Number(rows[0].full_count) : 0;

    const categoryCounts: Record<string, number> = {};
    for (const row of countRows) {
      categoryCounts[row.slug] = Number(row.count);
    }

    return {
      items: rows,
      total,
      categoryCounts,
    };
  }

  async findLandmarkCoords(
    name: string,
    areaId?: number,
  ): Promise<{ lat: number; lng: number; displayName: string } | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const raw = toRawLikePattern(trimmed);
    const norm = toFoldedLikePattern(trimmed);
    const normExact = toFoldedAscii(trimmed);
    const prioritySlugs = [
      ...PLACE_SEARCH_CONFIG.LANDMARK_PRIORITY_CATEGORY_SLUGS,
    ];

    // 1. When areaId is specified, look up within that area hierarchy first to avoid cross-province collisions.
    if (areaId !== undefined) {
      const scopedSql = `
        SELECT p.name,
               ST_Y(p.location::geometry) as lat,
               ST_X(p.location::geometry) as lng
        FROM places p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN travel_areas a ON p.area_id = a.id
        LEFT JOIN travel_areas pa ON a.parent_id = pa.id
        WHERE p.deleted_at IS NULL
          AND p.status = 'ACTIVE'
          AND p.location IS NOT NULL
          AND (p.area_id = $3 OR a.parent_id = $3 OR pa.parent_id = $3)
          AND (p.name ILIKE $1 OR public.place_search_names(p.name, p.translations) ILIKE $2)
        ORDER BY
          CASE
            WHEN LOWER(p.name) = LOWER($4) OR public.place_search_names(p.name, p.translations) = $5 THEN 0
            ELSE 1
          END,
          CASE
            WHEN c.slug = ANY($6::text[]) THEN 0
            ELSE 1
          END,
          CASE
            WHEN p.name ILIKE $1 THEN 0
            ELSE 1
          END,
          LENGTH(p.name) ASC,
          p.rating_avg DESC
        LIMIT 1;
      `;
      const scopedRes = await this.prisma.$queryRawUnsafe<
        Array<{ name: string; lat: number | string; lng: number | string }>
      >(scopedSql, raw, norm, areaId, trimmed, normExact, prioritySlugs);
      if (
        scopedRes &&
        scopedRes.length > 0 &&
        scopedRes[0].lat &&
        scopedRes[0].lng
      ) {
        return {
          lat: Number(scopedRes[0].lat),
          lng: Number(scopedRes[0].lng),
          displayName: scopedRes[0].name,
        };
      }
    }

    // 2. Nationwide fallback in places table (Attractions, Beaches, Bridges, Famous POIs)
    const placeSql = `
      SELECT p.name,
             ST_Y(p.location::geometry) as lat,
             ST_X(p.location::geometry) as lng
      FROM places p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.deleted_at IS NULL
        AND p.status = 'ACTIVE'
        AND p.location IS NOT NULL
        AND (p.name ILIKE $1 OR public.place_search_names(p.name, p.translations) ILIKE $2)
      ORDER BY
        CASE
          WHEN LOWER(p.name) = LOWER($3) OR public.place_search_names(p.name, p.translations) = $4 THEN 0
          ELSE 1
        END,
        CASE
          WHEN c.slug = ANY($5::text[]) THEN 0
          ELSE 1
        END,
        CASE
          WHEN p.name ILIKE $1 THEN 0
          ELSE 1
        END,
        LENGTH(p.name) ASC,
        p.rating_avg DESC
      LIMIT 1;
    `;
    const placeRes = await this.prisma.$queryRawUnsafe<
      Array<{ name: string; lat: number | string; lng: number | string }>
    >(placeSql, raw, norm, trimmed, normExact, prioritySlugs);
    if (placeRes && placeRes.length > 0 && placeRes[0].lat && placeRes[0].lng) {
      return {
        lat: Number(placeRes[0].lat),
        lng: Number(placeRes[0].lng),
        displayName: placeRes[0].name,
      };
    }

    // 3. Look up in travel_areas table (Districts, Wards, Zones)
    const areaSql = `
      SELECT name,
             (bbox_min_lat + bbox_max_lat) / 2 as lat,
             (bbox_min_lng + bbox_max_lng) / 2 as lng
      FROM travel_areas
      WHERE bbox_min_lat IS NOT NULL
        AND (name ILIKE $1 OR (translations->>'en') ILIKE $1)
      LIMIT 1;
    `;
    const areaRes = await this.prisma.$queryRawUnsafe<
      Array<{ name: string; lat: number | string; lng: number | string }>
    >(areaSql, raw);
    if (areaRes && areaRes.length > 0 && areaRes[0].lat && areaRes[0].lng) {
      return {
        lat: Number(areaRes[0].lat),
        lng: Number(areaRes[0].lng),
        displayName: areaRes[0].name,
      };
    }

    return null;
  }

  async findAreaByName(
    name: string,
  ): Promise<{ id: number; name: string } | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const raw = `%${trimmed.replace(/[\\%_]/g, '\\$&')}%`;
    const norm = `%${trimmed
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()}%`;

    const areaSql = `
      SELECT id, name
      FROM travel_areas
      WHERE is_active = true
        AND (name ILIKE $1 OR (translations->>'en') ILIKE $1 OR slug ILIKE $2)
      ORDER BY
        CASE
          WHEN name ILIKE $1 OR (translations->>'en') ILIKE $1 THEN 0
          ELSE 1
        END,
        id ASC
      LIMIT 1;
    `;
    const rows = await this.prisma.$queryRawUnsafe<
      Array<{ id: number | string; name: string }>
    >(areaSql, raw, norm);
    if (rows && rows.length > 0) {
      return { id: Number(rows[0].id), name: rows[0].name };
    }
    return null;
  }

  async findNearby(dto: NearbyPlacesDto): Promise<PlaceRow[]> {
    const { lat, lng, radiusMeters = 3000, categorySlug, limit = 10 } = dto;
    const args: unknown[] = [lng, lat, radiusMeters];
    let catCondition = '';

    if (categorySlug && categorySlug.trim() !== '') {
      args.push(categorySlug.trim());
      catCondition = 'AND c.slug = $4';
    }

    args.push(limit);
    const limitIdx = args.length;

    const sql = `
      SELECT
        ${PLACE_COLUMNS},
        ST_Distance(p.location, ST_SetSRID(ST_MakePoint($1, $2), 4326), true) AS distance_meters
      FROM places p${PLACE_JOINS}
      WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
        AND ST_DWithin(p.location, ST_SetSRID(ST_MakePoint($1, $2), 4326), $3)
        ${catCondition}
      ORDER BY distance_meters ASC
      LIMIT $${limitIdx};
    `;

    return this.prisma.$queryRawUnsafe<PlaceRow[]>(sql, ...args);
  }

  async findById(id: string, viewerId?: string): Promise<PlaceDetail | null> {
    return this.prisma.place.findUnique({
      where: { id },
      include: {
        category: true,
        area: true,
        images: {
          where: viewerId
            ? {
                OR: [
                  { status: 'APPROVED' },
                  { status: 'PENDING', uploadedById: viewerId },
                ],
              }
            : { status: 'APPROVED' },
          orderBy: [
            { isPrimary: 'desc' },
            { createdAt: 'desc' },
            { displayOrder: 'asc' },
          ],
        },
        sources: {
          select: {
            provider: true,
            externalUrl: true,
            sourceRating: true,
            sourceReviewCount: true,
            rawData: true,
          },
        },
      },
    });
  }

  async findCategories(): Promise<CategoryWithCount[]> {
    return this.prisma.category.findMany({
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        name: true,
        translations: true,
        slug: true,
        iconUrl: true,
        sortOrder: true,
        _count: {
          select: { places: true },
        },
      },
    });
  }

  async findTravelAreas(): Promise<TravelAreaRow[]> {
    return this.prisma.travelArea.findMany({
      where: { isActive: true },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        name: true,
        translations: true,
        slug: true,
        type: true,
        parentId: true,
        oldNames: true,
        bboxMinLat: true,
        bboxMaxLat: true,
        bboxMinLng: true,
        bboxMaxLng: true,
        transitHubs: {
          where: { isActive: true },
          select: {
            id: true,
            name: true,
            translations: true,
            hubType: true,
            latitude: true,
            longitude: true,
          },
        },
      },
    });
  }

  async upsertPlaceEmbedding(
    placeId: string,
    contentText: string,
    embedding: number[],
    modelName: string,
  ): Promise<void> {
    const vectorString = `[${embedding.join(',')}]`;
    await this.prisma.$executeRaw`
      INSERT INTO place_embeddings (place_id, content_text, embedding, model_name, updated_at)
      VALUES (
        ${placeId}::uuid,
        ${contentText},
        ${vectorString}::vector,
        ${modelName},
        NOW()
      )
      ON CONFLICT (place_id) DO UPDATE SET
        content_text = EXCLUDED.content_text,
        embedding = EXCLUDED.embedding,
        model_name = EXCLUDED.model_name,
        updated_at = NOW();
    `;
  }

  async searchSemantic(
    options: SemanticSearchRepoOptions,
  ): Promise<PlaceRow[]> {
    const {
      vector,
      limit = PLACE_SEARCH_CONFIG.DEFAULT_SEMANTIC_LIMIT,
      areaId,
      minSimilarity = PLACE_SEARCH_CONFIG.SEMANTIC_DEFAULT_MIN_SIMILARITY,
      categorySlugs,
      spatial,
      qualityFilters,
    } = options;
    const vectorString = `[${vector.join(',')}]`;
    const args: unknown[] = [vectorString, minSimilarity, limit];

    let areaCondition = '';
    if (areaId !== undefined) {
      const areaParamIdx = args.length + 1;
      areaCondition = `AND (p.area_id = $${areaParamIdx} OR a.parent_id = $${areaParamIdx} OR pa.parent_id = $${areaParamIdx})`;
      args.push(areaId);
    }

    let catCondition = '';
    if (categorySlugs && categorySlugs.length > 0) {
      const catParamIdx = args.length + 1;
      catCondition = `AND c.slug = ANY($${catParamIdx})`;
      args.push(categorySlugs);
    }

    let spatialCondition = '';
    let distanceSelect = 'NULL AS distance_meters';
    if (spatial) {
      const lngIdx = args.length + 1;
      const latIdx = args.length + 2;
      const radiusIdx = args.length + 3;
      args.push(spatial.lng, spatial.lat, spatial.radiusMeters);
      spatialCondition = `AND ST_DWithin(p.location, ST_SetSRID(ST_MakePoint($${lngIdx}, $${latIdx}), 4326), $${radiusIdx})`;
      distanceSelect = `ST_Distance(p.location, ST_SetSRID(ST_MakePoint($${lngIdx}, $${latIdx}), 4326), true) AS distance_meters`;
    }

    let qualityCondition = '';
    if (qualityFilters?.minRating !== undefined) {
      const ratingIdx = args.length + 1;
      args.push(qualityFilters.minRating);
      qualityCondition += ` AND p.rating_avg >= $${ratingIdx}`;
    }
    if (
      qualityFilters?.budgetLevels &&
      qualityFilters.budgetLevels.length > 0
    ) {
      const budgetIdx = args.length + 1;
      args.push(qualityFilters.budgetLevels);
      qualityCondition += ` AND p.price_level::text = ANY($${budgetIdx}::text[])`;
    }

    const sql = `
      SELECT
        ${PLACE_COLUMNS},
        ${distanceSelect},
        ROUND((1 - (pe.embedding <=> $1::vector))::numeric, 4) AS similarity_score
      FROM place_embeddings pe
      JOIN places p ON pe.place_id = p.id${PLACE_JOINS}
      WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
        ${areaCondition}
        ${catCondition}
        ${spatialCondition}${qualityCondition}
        AND (1 - (pe.embedding <=> $1::vector)) >= $2
      ORDER BY pe.embedding <=> $1::vector ASC
      LIMIT $3;
    `;

    return this.prisma.$queryRawUnsafe<PlaceRow[]>(sql, ...args);
  }

  async findPlacesWithoutEmbedding(
    limit: number = 50,
    areaId?: number,
    placeIds?: string[],
    force?: boolean,
  ): Promise<PlaceForEmbedding[]> {
    return this.prisma.place.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        ...(!force ? { embedding: null } : {}),
        ...(placeIds && placeIds.length > 0 ? { id: { in: placeIds } } : {}),
        ...(areaId !== undefined
          ? {
              OR: [{ areaId }, { area: { parentId: areaId } }],
            }
          : {}),
      },
      include: {
        category: true,
        area: true,
      },
      take: limit,
      orderBy: [{ imageCount: 'desc' }, { ratingAvg: 'desc' }],
    });
  }
}

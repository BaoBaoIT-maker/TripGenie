import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { BudgetLevel, Prisma } from '@prisma/client';
import {
  AppLocale,
  DEFAULT_LOCALE,
  parsePlaceTranslations,
  parseTranslationsMap,
} from '../../../common/i18n/locale.util';
import { t } from '../../../common/i18n/t.util';
import {
  AlternativePlaceItem,
  CopilotToolExecutionResult,
  COPILOT_CONSTANTS,
  COPILOT_TOOL_NAMES,
} from './copilot.types';
import {
  parseTimeOfDay,
  formatTimeOfDay,
  timeToMinutes,
  minutesToTimeStr,
  resolveNonOverlappingTimeSlot,
  computeAdjacentMoveSchedule,
  TIME_SCHEDULING_CONSTANTS,
  type MoveDirection,
} from '../../../common/utils/time-of-day.util';
import { calculatePlaceEstimatedCost } from '../../../config/pricing.config';
import { ITINERARY_PLANNING_CONFIG } from '../../../config/itinerary-planning.config';
import { computeHaversineDistance } from '../../../common/utils/geo.util';
import {
  computeCandidatePopularityScore,
  isLodgingCategory,
  isNonTouristicNoise,
} from '../../../common/utils/brand-key.util';
import {
  findPlaceIdsBySearchNames,
  toFoldedAscii,
} from '../../../common/utils/place-search-sql.util';

interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centerLat: number;
  centerLng: number;
}

const QUERY_FILLER_REGEX =
  /\b(đi|nhé|nha|ạ|giúp tôi|cho tôi|với|nhá|nè|luôn)\b/gi;
const VENUE_PREFIX_REGEX =
  /^(quán ăn|nhà hàng|quán|tiệm|khu du lịch|điểm tham quan|địa điểm|chỗ)\s+/i;
const COMMAND_STOP_WORDS = new Set([
  'đổi',
  'sang',
  'thay',
  'bằng',
  'chỗ',
  'quán',
  'điểm',
  'ngày',
  'thêm',
  'vào',
]);
const FOOD_CATEGORY_SLUGS = new Set([
  'nha-hang',
  'ca-phe',
  'an-vat-via-he',
  'bar-pub',
]);

function normalizeVietnamese(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

@Injectable()
export class CopilotToolsService {
  private readonly logger = new Logger(CopilotToolsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fast DB query for alternative places (Hybrid model 1-click swap on Card).
   * Runs directly against Postgres without calling LLM.
   */
  async getAlternativesForActivity(
    itineraryId: string,
    activityId: string,
    limit: number = COPILOT_CONSTANTS.DEFAULT_ALTERNATIVES_LIMIT,
  ): Promise<AlternativePlaceItem[]> {
    const activity = await this.prisma.itineraryDestination.findFirst({
      where: { id: activityId, itineraryId },
      include: {
        place: {
          include: {
            category: true,
          },
        },
      },
    });

    if (!activity) {
      throw new NotFoundException('Không tìm thấy hoạt động trong lịch trình.');
    }

    const currentPlace = activity.place;
    const bbox = await this.resolveItineraryBbox(
      itineraryId,
      currentPlace.latitude,
      currentPlace.longitude,
    );

    const existingDestinations =
      await this.prisma.itineraryDestination.findMany({
        where: { itineraryId },
        select: { placeId: true },
      });
    const excludedPlaceIds = new Set(
      existingDestinations.map((d) => d.placeId),
    );

    const scanLimit = Math.max(limit * 6, ITINERARY_PLANNING_CONFIG.LIMITS.CANDIDATE_MIN);
    let rawCandidates = await this.prisma.place.findMany({
      where: {
        id: { notIn: Array.from(excludedPlaceIds) },
        deletedAt: null,
        status: 'ACTIVE',
        categoryId: currentPlace.categoryId ?? undefined,
        latitude: { gte: bbox.minLat, lte: bbox.maxLat },
        longitude: { gte: bbox.minLng, lte: bbox.maxLng },
      },
      include: {
        category: true,
        images: { where: { isPrimary: true, status: 'APPROVED' }, take: 1 },
      },
      orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
      take: scanLimit,
    });

    rawCandidates = rawCandidates.filter(
      (p) => !isLodgingCategory(p.category, p.name) && !isNonTouristicNoise(p.name),
    );

    if (rawCandidates.length < limit) {
      const more = await this.prisma.place.findMany({
        where: {
          id: {
            notIn: [
              ...Array.from(excludedPlaceIds),
              ...rawCandidates.map((c) => c.id),
            ],
          },
          deletedAt: null,
          status: 'ACTIVE',
          latitude: { gte: bbox.minLat, lte: bbox.maxLat },
          longitude: { gte: bbox.minLng, lte: bbox.maxLng },
        },
        include: {
          category: true,
          images: { where: { isPrimary: true, status: 'APPROVED' }, take: 1 },
        },
        orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
        take: scanLimit,
      });
      rawCandidates = [
        ...rawCandidates,
        ...more.filter(
          (p) =>
            !isLodgingCategory(p.category, p.name) &&
            !isNonTouristicNoise(p.name),
        ),
      ];
    }

    const candidates = rawCandidates
      .sort(
        (a, b) =>
          computeCandidatePopularityScore(b) -
          computeCandidatePopularityScore(a),
      )
      .slice(0, limit);

    return candidates.map((p) => {
      const dist = this.haversineDistance(
        currentPlace.latitude,
        currentPlace.longitude,
        p.latitude,
        p.longitude,
      );
      return {
        id: p.id,
        name: p.name,
        translations: parsePlaceTranslations(
          (p as { translations?: unknown }).translations,
        ),
        address: p.address,
        latitude: p.latitude,
        longitude: p.longitude,
        ratingAvg: Number(
          p.ratingAvg ?? COPILOT_CONSTANTS.DEFAULT_RATING_FALLBACK,
        ),
        reviewCount: p.reviewCount ?? 0,
        priceLevel: p.priceLevel ? String(p.priceLevel) : null,
        imageUrl: p.images[0]?.imageUrl ?? null,
        categoryName: p.category?.nameVi ?? p.category?.name ?? 'Địa điểm',
        categoryNameEn: p.category?.name ?? null,
        categoryTranslations: parseTranslationsMap(
          (p.category as { translations?: unknown } | null)?.translations,
        ),
        distanceKm: Math.round(dist * 10) / 10,
      };
    });
  }

  /**
   * Transactional add-activity used inside multi-step DB transactions (e.g., proposal approval).
   */
  async addActivityInTx(
    tx: Prisma.TransactionClient,
    itineraryId: string,
    dto: {
      place: {
        id: string;
        name: string;
        ratingAvg?: unknown;
        priceRange?: unknown;
        priceLevel?: string | null;
        category?: {
          name?: string | null;
          nameVi?: string | null;
          slug?: string | null;
        } | null;
      };
      dayNumber: number;
      timeSlot?: string;
      startTime?: string;
      endTime?: string;
      notes?: string;
    },
  ): Promise<void> {
    const existingInSameDay = await tx.itineraryDestination.findFirst({
      where: { itineraryId, dayNumber: dto.dayNumber, placeId: dto.place.id },
      select: { id: true },
    });
    if (existingInSameDay) {
      throw new ConflictException(
        `Địa điểm "${dto.place.name}" đã có trong Ngày ${dto.dayNumber} của lịch trình.`,
      );
    }

    const dayActivities = await tx.itineraryDestination.findMany({
      where: { itineraryId, dayNumber: dto.dayNumber },
      orderBy: [{ startTime: 'asc' }, { visitOrder: 'asc' }],
    });

    const schedule = this.resolveNewActivitySchedule(dayActivities, {
      timeSlot: dto.timeSlot,
      startTime: dto.startTime,
      endTime: dto.endTime,
    });
    if ('errorMessage' in schedule) {
      throw new BadRequestException(schedule.errorMessage);
    }

    await this.insertActivityRowTx(tx, {
      itineraryId,
      place: dto.place,
      dayNumber: dto.dayNumber,
      dayActivities,
      startTimeStr: schedule.startTimeStr,
      endTimeStr: schedule.endTimeStr,
      durationMinutes: schedule.durationMinutes,
      notes: dto.notes?.trim() || null,
    });
  }

  /**
   * Direct REST add destination to itinerary without LLM round-trip.
   */
  async addActivityDirect(
    itineraryId: string,
    dto: {
      placeId: string;
      dayNumber: number;
      timeSlot?: string;
      startTime?: string;
      endTime?: string;
      notes?: string;
    },
  ): Promise<void> {
    const res = await this.addActivity(itineraryId, {
      dayNumber: dto.dayNumber,
      placeId: dto.placeId,
      timeSlot: dto.timeSlot,
      startTime: dto.startTime,
      endTime: dto.endTime,
      notes: dto.notes,
      query: '',
      dryRun: false,
    });
    if (!res.success) {
      if (res.errorCode === 'CONFLICT')
        throw new ConflictException(res.message);
      if (res.errorCode === 'BAD_REQUEST')
        throw new BadRequestException(res.message);
      throw new NotFoundException(res.message);
    }
  }

  /**
   * Direct REST update of destination schedule, dayNumber, or notes inside transaction.
   */
  async updateActivityDirect(
    itineraryId: string,
    destinationId: string,
    dto: {
      dayNumber?: number;
      startTime?: string;
      endTime?: string;
      notes?: string;
    },
  ): Promise<void> {
    const target = await this.prisma.itineraryDestination.findFirst({
      where: { id: destinationId, itineraryId },
      include: { place: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy hoạt động trong lịch trình.');
    }

    const nextDay = dto.dayNumber ?? target.dayNumber;
    const isDayChanging = nextDay !== target.dayNumber;

    if (isDayChanging) {
      const dup = await this.prisma.itineraryDestination.findFirst({
        where: { itineraryId, dayNumber: nextDay, placeId: target.placeId },
      });
      if (dup) {
        throw new ConflictException(
          `Địa điểm "${target.place.name}" đã có trong Ngày ${nextDay}.`,
        );
      }
    }

    const resolvedStart = dto.startTime ?? formatTimeOfDay(target.startTime);
    const resolvedEnd = dto.endTime ?? formatTimeOfDay(target.endTime);

    let durationMinutes = target.estimatedDurationMinutes;
    if (resolvedStart && resolvedEnd) {
      const startMin = timeToMinutes(resolvedStart);
      const endMin = timeToMinutes(resolvedEnd);
      if (startMin == null || endMin == null || endMin <= startMin) {
        throw new BadRequestException('Giờ kết thúc phải sau giờ bắt đầu.');
      }
      durationMinutes = endMin - startMin;
    } else if (dto.startTime && !resolvedEnd) {
      const startMin = timeToMinutes(dto.startTime);
      if (startMin == null)
        throw new BadRequestException('Giờ bắt đầu không hợp lệ.');
    } else if (!resolvedStart && dto.endTime) {
      throw new BadRequestException(
        'Cần có giờ bắt đầu khi cập nhật giờ kết thúc.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      let nextOrder = target.visitOrder;
      if (isDayChanging) {
        const siblings = await tx.itineraryDestination.findMany({
          where: { itineraryId, dayNumber: nextDay },
          select: { visitOrder: true },
        });
        const maxOrder = siblings.reduce(
          (max, item) =>
            Math.max(max, item.visitOrder ? Number(item.visitOrder) : 0),
          0,
        );
        nextOrder = new Prisma.Decimal(maxOrder + 1);
      }

      await tx.itineraryDestination.update({
        where: { id: destinationId },
        data: {
          ...(dto.dayNumber !== undefined
            ? { dayNumber: nextDay, visitOrder: nextOrder }
            : {}),
          ...(dto.startTime !== undefined
            ? { startTime: parseTimeOfDay(dto.startTime) }
            : {}),
          ...(dto.endTime !== undefined
            ? { endTime: parseTimeOfDay(dto.endTime) }
            : {}),
          ...(durationMinutes !== undefined
            ? { estimatedDurationMinutes: durationMinutes }
            : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        },
      });
    });
  }

  /**
   * Direct REST delete destination without LLM round-trip.
   */
  async removeActivityDirect(
    itineraryId: string,
    destinationId: string,
  ): Promise<void> {
    const res = await this.removeActivity(itineraryId, {
      destinationId,
      placeName: '',
      dryRun: false,
    });
    if (!res.success) {
      throw new NotFoundException(res.message);
    }
  }

  /**
   * Plan A (Phương án A): Direct reorder within a day — swaps adjacent stop order
   * and deterministically shifts start/end times while preserving durations and gaps.
   */
  async moveActivityDirect(
    itineraryId: string,
    destinationId: string,
    direction: MoveDirection,
  ): Promise<void> {
    const target = await this.prisma.itineraryDestination.findFirst({
      where: { id: destinationId, itineraryId },
      select: { id: true, dayNumber: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy hoạt động trong lịch trình.');
    }

    await this.prisma.$transaction(async (tx) => {
      const sameDayRows = await tx.itineraryDestination.findMany({
        where: { itineraryId, dayNumber: target.dayNumber },
        orderBy: [{ startTime: 'asc' }, { visitOrder: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          startTime: true,
          endTime: true,
          estimatedDurationMinutes: true,
          visitOrder: true,
        },
      });

      const moveResult = computeAdjacentMoveSchedule(
        sameDayRows,
        destinationId,
        direction,
      );
      if (moveResult.status === 'NOT_FOUND') {
        throw new NotFoundException('Không tìm thấy hoạt động trong ngày.');
      }
      if (moveResult.status === 'AT_BOUNDARY') {
        throw new BadRequestException(
          direction === 'UP'
            ? 'Địa điểm này đang ở vị trí đầu tiên trong ngày.'
            : 'Địa điểm này đang ở vị trí cuối cùng trong ngày.',
        );
      }

      const previousById = new Map(sameDayRows.map((row) => [row.id, row]));
      const changedUpdates = moveResult.updates.filter((update) => {
        const prev = previousById.get(update.id);
        return (
          !prev ||
          Number(prev.visitOrder) !== update.visitOrder ||
          formatTimeOfDay(prev.startTime) !== update.startTimeStr ||
          formatTimeOfDay(prev.endTime) !== update.endTimeStr
        );
      });

      for (const update of changedUpdates) {
        await tx.itineraryDestination.update({
          where: { id: update.id },
          data: {
            visitOrder: new Prisma.Decimal(update.visitOrder),
            startTime: parseTimeOfDay(update.startTimeStr),
            endTime: parseTimeOfDay(update.endTimeStr),
            estimatedDurationMinutes: update.durationMinutes,
          },
        });
      }
    });
  }

  /**
   * Direct 1-click swap on Card (Hybrid model).
   */
  async swapActivityDirect(
    itineraryId: string,
    activityId: string,
    newPlaceId: string,
  ): Promise<void> {
    const activity = await this.prisma.itineraryDestination.findFirst({
      where: { id: activityId, itineraryId },
      include: { place: true },
    });
    if (!activity) {
      throw new NotFoundException('Không tìm thấy hoạt động trong lịch trình.');
    }

    const newPlace = await this.prisma.place.findFirst({
      where: { id: newPlaceId, deletedAt: null },
      include: { category: true },
    });
    if (!newPlace) {
      throw new NotFoundException('Không tìm thấy địa điểm thay thế.');
    }

    await this.persistActivitySwap(activityId, newPlace);
  }

  /**
   * Resolves a geographic reference landmark or zone objectively within tripBbox
   * (exact name match first, then highest reviewCount in DB) so nearby queries avoid
   * itinerary-stop coordinate bias while preventing cross-province mismatches.
   */
  private async resolveSearchAnchor(
    nearPlaceName: string,
    tripBbox: BoundingBox,
  ): Promise<{ name: string; lat: number; lng: number } | null> {
    const raw = nearPlaceName.trim();
    if (!raw) return null;
    const norm = toFoldedAscii(raw);

    const anchorIds = await findPlaceIdsBySearchNames(this.prisma, {
      anyTerms: [raw],
      bbox: tripBbox,
      limit: COPILOT_CONSTANTS.ANCHOR_CANDIDATES_LIMIT,
    });

    const placeCandidates = await this.prisma.place.findMany({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        latitude: { gte: tripBbox.minLat, lte: tripBbox.maxLat },
        longitude: { gte: tripBbox.minLng, lte: tripBbox.maxLng },
        OR: [
          { name: { contains: raw, mode: 'insensitive' } },
          ...(anchorIds.length > 0 ? [{ id: { in: anchorIds } }] : []),
        ],
      },
      select: {
        name: true,
        latitude: true,
        longitude: true,
        reviewCount: true,
      },
      orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
      take: COPILOT_CONSTANTS.ANCHOR_CANDIDATES_LIMIT,
    });

    if (placeCandidates.length > 0) {
      const exactMatch = placeCandidates.find(
        (c) => toFoldedAscii(c.name) === norm,
      );
      const chosen = exactMatch ?? placeCandidates[0];
      if (
        typeof chosen.latitude === 'number' &&
        typeof chosen.longitude === 'number'
      ) {
        return {
          name: chosen.name,
          lat: chosen.latitude,
          lng: chosen.longitude,
        };
      }
    }

    if (!this.prisma.travelArea?.findMany) {
      return null;
    }

    const areaCandidates = await this.prisma.travelArea.findMany({
      where: {
        isActive: true,
        bboxMinLat: { not: null },
        bboxMaxLat: { not: null },
        bboxMinLng: { not: null },
        bboxMaxLng: { not: null },
        OR: [
          { nameVi: { contains: raw, mode: 'insensitive' } },
          { name: { contains: raw, mode: 'insensitive' } },
          { slug: { contains: norm, mode: 'insensitive' } },
        ],
      },
      select: {
        name: true,
        nameVi: true,
        bboxMinLat: true,
        bboxMaxLat: true,
        bboxMinLng: true,
        bboxMaxLng: true,
      },
      take: COPILOT_CONSTANTS.ANCHOR_CANDIDATES_LIMIT,
    });

    const scopedAreas = areaCandidates
      .map((a) => {
        if (
          a.bboxMinLat == null ||
          a.bboxMaxLat == null ||
          a.bboxMinLng == null ||
          a.bboxMaxLng == null
        ) {
          return null;
        }
        const lat = (a.bboxMinLat + a.bboxMaxLat) / 2;
        const lng = (a.bboxMinLng + a.bboxMaxLng) / 2;
        const insideTrip =
          lat >= tripBbox.minLat &&
          lat <= tripBbox.maxLat &&
          lng >= tripBbox.minLng &&
          lng <= tripBbox.maxLng;
        if (!insideTrip) return null;
        return { name: a.nameVi || a.name, rawName: a.name, lat, lng };
      })
      .filter(
        (item): item is { name: string; rawName: string; lat: number; lng: number } =>
          item !== null,
      );

    if (scopedAreas.length === 0) return null;

    const exactArea = scopedAreas.find(
      (a) =>
        normalizeVietnamese(a.name) === norm ||
        normalizeVietnamese(a.rawName) === norm,
    );
    const chosenArea = exactArea ?? scopedAreas[0];
    return {
      name: chosenArea.name,
      lat: chosenArea.lat,
      lng: chosenArea.lng,
    };
  }

  /**
   * Tool: search_places — Read-only DB-grounded place discovery scoped to the itinerary's area
   * with optional landmark proximity (Haversine radiusKm) and minimum rating filtering.
   */
  async searchPlacesForItinerary(
    itineraryId: string,
    args: {
      query?: string;
      categorySlug?: string;
      budgetLevel?: string;
      nearPlaceName?: string;
      radiusKm?: number;
      minRating?: number;
      limit?: number;
    },
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<CopilotToolExecutionResult> {
    const rawLimit = Number.isFinite(args.limit)
      ? Number(args.limit)
      : COPILOT_CONSTANTS.DEFAULT_SEARCH_PLACES_LIMIT;
    const limit = Math.min(
      Math.max(1, Math.floor(rawLimit)),
      COPILOT_CONSTANTS.MAX_SEARCH_PLACES_LIMIT,
    );

    const minRating = Number.isFinite(args.minRating)
      ? Math.min(
          Math.max(
            Number(args.minRating),
            COPILOT_CONSTANTS.MIN_RATING_FLOOR,
          ),
          COPILOT_CONSTANTS.MAX_RATING_CEILING,
        )
      : undefined;

    const radiusKm = Number.isFinite(args.radiusKm)
      ? Math.min(
          Math.max(
            Number(args.radiusKm),
            COPILOT_CONSTANTS.MIN_NEARBY_RADIUS_KM,
          ),
          COPILOT_CONSTANTS.MAX_NEARBY_RADIUS_KM,
        )
      : COPILOT_CONSTANTS.DEFAULT_NEARBY_RADIUS_KM;

    const [tripBbox, existingDestinations] = await Promise.all([
      this.resolveItineraryBbox(itineraryId),
      this.prisma.itineraryDestination.findMany({
        where: { itineraryId },
        select: { placeId: true },
      }),
    ]);
    const existingPlaceIds = existingDestinations.map((d) => d.placeId);

    const anchorQuery = args.nearPlaceName?.trim() || '';
    let anchor: { name: string; lat: number; lng: number } | null = null;
    if (anchorQuery) {
      anchor = await this.resolveSearchAnchor(anchorQuery, tripBbox);
      if (!anchor) {
        return {
          toolName: COPILOT_TOOL_NAMES.SEARCH_PLACES,
          success: true,
          message: t(locale, 'copilot.searchAnchorNotFound', {
            anchor: anchorQuery,
          }),
          data: {
            status: 'ANCHOR_NOT_FOUND',
            anchorName: anchorQuery,
            totalMatched: 0,
            places: [],
          },
        };
      }
    }

    const searchBbox = anchor
      ? this.computeBboxAround(anchor.lat, anchor.lng, radiusKm)
      : tripBbox;

    const terms = args.query?.trim()
      ? this.extractCleanSearchTerms(args.query)
      : {
          searchQuery: '',
          corePhrase: '',
          normPhrase: '',
          keywords: [],
          normKeywords: [],
        };

    const normalizedSlug = args.categorySlug?.trim().toLowerCase() || undefined;
    const budgetRaw = args.budgetLevel?.trim().toUpperCase();
    const validBudgets = Object.values(BudgetLevel) as string[];
    const priceLevel =
      budgetRaw && validBudgets.includes(budgetRaw)
        ? (budgetRaw as BudgetLevel)
        : undefined;

    const lodgingCfg = ITINERARY_PLANNING_CONFIG.LODGING;
    const allowLodging =
      (normalizedSlug !== undefined &&
        (lodgingCfg.CATEGORY_SLUGS as readonly string[]).includes(
          normalizedSlug,
        )) ||
      (terms.normPhrase.length > 0 &&
        lodgingCfg.CATEGORY_KEYWORDS.some((kw) =>
          terms.normPhrase.includes(kw),
        ));

    const scanLimit = Math.max(
      limit * COPILOT_CONSTANTS.SEARCH_SCAN_MULTIPLIER,
      ITINERARY_PLANNING_CONFIG.LIMITS.CANDIDATE_MIN,
    );
    const matchedSearchIds = terms.corePhrase
      ? await findPlaceIdsBySearchNames(this.prisma, {
          anyTerms: [terms.corePhrase, ...terms.keywords],
          bbox: searchBbox,
          excludeIds: existingPlaceIds,
          limit: scanLimit,
        })
      : [];

    const keywordClauses: Prisma.PlaceWhereInput[] = terms.corePhrase
      ? [
          { name: { contains: terms.corePhrase, mode: 'insensitive' } },
          { description: { contains: terms.corePhrase, mode: 'insensitive' } },
          { tags: { has: terms.corePhrase.toLowerCase() } },
          ...(matchedSearchIds.length > 0
            ? [{ id: { in: matchedSearchIds } }]
            : []),
          ...terms.keywords.flatMap((kw, idx) => {
            const nk = terms.normKeywords[idx] || kw;
            return [
              { name: { contains: kw, mode: 'insensitive' as const } },
              { description: { contains: kw, mode: 'insensitive' as const } },
              { tags: { has: nk } },
            ];
          }),
        ]
      : [];

    // ponytail: Pre-scans top `scanLimit` places ordered by reviewCount inside searchBbox before
    // in-RAM keyword/distance ranking (ceiling: low-review niche places outside top scanLimit);
    // upgrade path: Postgres pg_trgm / PostGIS index if per-city POI count exceeds tens of thousands.
    const rawPlaces = await this.prisma.place.findMany({
      where: {
        ...(existingPlaceIds.length > 0
          ? { id: { notIn: existingPlaceIds } }
          : {}),
        deletedAt: null,
        status: 'ACTIVE',
        latitude: { gte: searchBbox.minLat, lte: searchBbox.maxLat },
        longitude: { gte: searchBbox.minLng, lte: searchBbox.maxLng },
        ...(normalizedSlug ? { category: { slug: normalizedSlug } } : {}),
        ...(priceLevel ? { priceLevel } : {}),
        ...(minRating !== undefined ? { ratingAvg: { gte: minRating } } : {}),
        ...(keywordClauses.length > 0 ? { OR: keywordClauses } : {}),
      },
      include: { category: true },
      orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
      take: scanLimit,
    });

    const normalizedAnchorName = anchor ? toFoldedAscii(anchor.name) : '';

    const scoredCandidates = rawPlaces
      .filter(
        (p) =>
          !isNonTouristicNoise(p.name) &&
          (allowLodging || !isLodgingCategory(p.category, p.name)),
      )
      .map((place) => {
        const keywordMatched =
          terms.normKeywords.length === 0
            ? 0
            : (() => {
                const haystack = `${toFoldedAscii(place.name)} ${toFoldedAscii(place.description || '')} ${(place.tags || []).join(' ')}`;
                return terms.normKeywords.filter((nk) =>
                  haystack.includes(nk),
                ).length;
              })();
        const popularityScore = computeCandidatePopularityScore(place);
        let distanceKm: number | undefined;
        if (
          anchor &&
          typeof place.latitude === 'number' &&
          typeof place.longitude === 'number'
        ) {
          const rawDist = this.haversineDistance(
            anchor.lat,
            anchor.lng,
            place.latitude,
            place.longitude,
          );
          distanceKm =
            Math.round(rawDist * COPILOT_CONSTANTS.DISTANCE_ROUND_FACTOR) /
            COPILOT_CONSTANTS.DISTANCE_ROUND_FACTOR;
        }
        return { place, keywordMatched, popularityScore, distanceKm };
      })
      .filter((item) => {
        if (!anchor) return true;
        if (normalizeVietnamese(item.place.name) === normalizedAnchorName) {
          return false;
        }
        return item.distanceKm !== undefined && item.distanceKm <= radiusKm;
      });

    const ranked = scoredCandidates
      .sort((a, b) => {
        if (anchor) {
          if (b.keywordMatched !== a.keywordMatched) {
            return b.keywordMatched - a.keywordMatched;
          }
          const distDiff = (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
          if (distDiff !== 0) return distDiff;
          return b.popularityScore - a.popularityScore;
        }
        const scoreA =
          a.keywordMatched * COPILOT_CONSTANTS.KEYWORD_MATCH_WEIGHT +
          a.popularityScore;
        const scoreB =
          b.keywordMatched * COPILOT_CONSTANTS.KEYWORD_MATCH_WEIGHT +
          b.popularityScore;
        return scoreB - scoreA;
      })
      .slice(0, limit);

    const places = ranked.map(({ place: p, distanceKm }) => {
      const cat =
        locale === 'en'
          ? p.category?.name || p.category?.nameVi || ''
          : p.category?.nameVi || p.category?.name || '';
      return {
        id: p.id,
        name: p.name,
        category: cat,
        address: p.address,
        rating: Number(p.ratingAvg ?? 0),
        reviewCount: p.reviewCount ?? 0,
        priceLevel: p.priceLevel ? String(p.priceLevel) : null,
        ...(distanceKm !== undefined ? { distanceKm } : {}),
        description: p.description
          ? p.description.slice(0, COPILOT_CONSTANTS.SEARCH_DESCRIPTION_MAX_CHARS)
          : undefined,
      };
    });

    return {
      toolName: COPILOT_TOOL_NAMES.SEARCH_PLACES,
      success: true,
      message:
        places.length > 0
          ? t(locale, 'copilot.searchFound', { count: places.length })
          : t(locale, 'copilot.searchNoMatch'),
      data: {
        status: places.length > 0 ? 'SUCCESS' : 'NO_MATCH',
        totalMatched: scoredCandidates.length,
        ...(anchor ? { anchorName: anchor.name, radiusKm } : {}),
        places,
      },
    };
  }

  /**
   * Tool: swap_activity — LLM Agent Function Calling.
   */
  async swapActivity(
    itineraryId: string,
    args: {
      dayNumber?: number;
      currentPlaceName?: string;
      mealOrActivityType?: string;
      query: string;
      categorySlug?: string;
      destinationId?: string;
      newPlaceId?: string;
      dryRun?: boolean;
    },
  ): Promise<CopilotToolExecutionResult> {
    const {
      dayNumber,
      currentPlaceName,
      mealOrActivityType,
      query,
      categorySlug,
      destinationId,
      newPlaceId,
      dryRun,
    } = args;

    // Direct ID swap path (when user confirms a proposal)
    if (destinationId && newPlaceId) {
      const target = await this.prisma.itineraryDestination.findFirst({
        where: { id: destinationId, itineraryId },
        include: { place: { include: { category: true } } },
      });
      const newPlace = await this.prisma.place.findUnique({
        where: { id: newPlaceId },
        include: { category: true },
      });
      if (target && newPlace) {
        if (!dryRun) {
          await this.persistActivitySwap(target.id, newPlace);
        }
        return {
          toolName: COPILOT_TOOL_NAMES.SWAP_ACTIVITY,
          success: true,
          message: `Đã đổi thành công địa điểm Ngày ${target.dayNumber} từ "${target.place.name}" sang "${newPlace.name}".`,
          data: {
            dayNumber: target.dayNumber,
            oldPlaceName: target.place.name,
            newPlaceName: newPlace.name,
            address: newPlace.address,
          },
        };
      }
    }

    // 1. Fetch all activities across the entire itinerary to enable global matching
    const allActivities = await this.prisma.itineraryDestination.findMany({
      where: { itineraryId },
      include: { place: { include: { category: true } } },
      orderBy: [{ dayNumber: 'asc' }, { visitOrder: 'asc' }],
    });

    if (allActivities.length === 0) {
      return {
        toolName: COPILOT_TOOL_NAMES.SWAP_ACTIVITY,
        success: false,
        message: 'Lịch trình hiện chưa có hoạt động nào để đổi.',
      };
    }

    const target = this.resolveTargetActivity(allActivities, {
      dayNumber,
      currentPlaceName,
      mealOrActivityType,
      query,
      categorySlug,
    });

    // 2. Resolve best replacement place in Bounding Box using shared DRY resolver
    const bbox = await this.resolveItineraryBbox(
      itineraryId,
      target.place.latitude,
      target.place.longitude,
    );
    const existingPlaceIds = allActivities.map((d) => d.placeId);

    const newPlace = await this.resolveCandidatePlace({
      query,
      bbox,
      existingPlaceIds,
      preferredCategoryId: target.place.categoryId,
      preferredCategorySlug: categorySlug || target.place.category?.slug,
      allowRevisitExisting: false,
    });

    if (!newPlace) {
      return {
        toolName: COPILOT_TOOL_NAMES.SWAP_ACTIVITY,
        success: false,
        message: `Không tìm thấy địa điểm nào phù hợp với yêu cầu "${query}" tại khu vực này.`,
      };
    }

    const resolvedDayNumber = target.dayNumber;

    if (dryRun) {
      return {
        toolName: COPILOT_TOOL_NAMES.SWAP_ACTIVITY,
        success: true,
        message: `Đề xuất đổi địa điểm Ngày ${resolvedDayNumber} từ "${target.place.name}" sang "${newPlace.name}" (${Number(newPlace.ratingAvg || COPILOT_CONSTANTS.DEFAULT_RATING_FALLBACK).toFixed(1)}★).`,
        data: {
          dayNumber: resolvedDayNumber,
          oldPlaceId: target.place.id,
          oldPlaceName: target.place.name,
          oldPlaceCoordinates: {
            latitude: Number(target.place.latitude),
            longitude: Number(target.place.longitude),
          },
          newPlaceId: newPlace.id,
          newPlaceName: newPlace.name,
          newPlaceRating: newPlace.ratingAvg,
          newPlaceCategory:
            newPlace.category?.nameVi || newPlace.category?.name,
          newPlaceAddress: newPlace.address,
          newPlaceCoordinates: {
            latitude: Number(newPlace.latitude),
            longitude: Number(newPlace.longitude),
          },
          args: {
            destinationId: target.id,
            newPlaceId: newPlace.id,
            dayNumber: resolvedDayNumber,
            query,
          },
        },
      };
    }

    await this.persistActivitySwap(target.id, newPlace);

    return {
      toolName: COPILOT_TOOL_NAMES.SWAP_ACTIVITY,
      success: true,
      message: `Đã đổi thành công địa điểm ngày ${resolvedDayNumber} từ "${target.place.name}" sang "${newPlace.name}".`,
      data: {
        dayNumber: resolvedDayNumber,
        oldPlaceName: target.place.name,
        newPlaceName: newPlace.name,
        address: newPlace.address,
      },
    };
  }

  /**
   * Tool: add_activity — LLM Agent Function Calling.
   */
  async addActivity(
    itineraryId: string,
    args: {
      dayNumber: number;
      timeSlot?: string;
      startTime?: string;
      endTime?: string;
      notes?: string;
      query: string;
      categorySlug?: string;
      placeId?: string;
      dryRun?: boolean;
    },
  ): Promise<CopilotToolExecutionResult> {
    const {
      dayNumber,
      timeSlot,
      startTime,
      endTime,
      notes,
      query,
      categorySlug,
      placeId,
      dryRun,
    } = args;

    let place = placeId
      ? await this.prisma.place.findFirst({
          where: { id: placeId, deletedAt: null },
          include: { category: true },
        })
      : null;

    if (!place && !placeId && query) {
      const bbox = await this.resolveItineraryBbox(itineraryId);
      const existingPlaceIds = (
        await this.prisma.itineraryDestination.findMany({
          where: { itineraryId },
          select: { placeId: true },
        })
      ).map((d) => d.placeId);

      place = await this.resolveCandidatePlace({
        query,
        bbox,
        existingPlaceIds,
        preferredCategorySlug: categorySlug,
        allowRevisitExisting: true,
      });
    }

    if (!place) {
      return {
        toolName: COPILOT_TOOL_NAMES.ADD_ACTIVITY,
        success: false,
        errorCode: 'NOT_FOUND',
        message: `Không tìm thấy địa điểm phù hợp để thêm vào ngày ${dayNumber}.`,
      };
    }

    const existingInSameDay = await this.prisma.itineraryDestination.findFirst({
      where: { itineraryId, dayNumber, placeId: place.id },
    });
    if (existingInSameDay) {
      return {
        toolName: COPILOT_TOOL_NAMES.ADD_ACTIVITY,
        success: false,
        errorCode: 'CONFLICT',
        message: `Địa điểm "${place.name}" đã có trong Ngày ${dayNumber} của lịch trình.`,
      };
    }

    const dayActivities = await this.prisma.itineraryDestination.findMany({
      where: { itineraryId, dayNumber },
      orderBy: [{ startTime: 'asc' }, { visitOrder: 'asc' }],
    });

    const resolved = this.resolveNewActivitySchedule(dayActivities, {
      timeSlot,
      startTime,
      endTime,
    });
    if ('errorMessage' in resolved) {
      return {
        toolName: COPILOT_TOOL_NAMES.ADD_ACTIVITY,
        success: false,
        errorCode: 'BAD_REQUEST',
        message: resolved.errorMessage,
      };
    }
    const { startTimeStr, endTimeStr, durationMinutes } = resolved;

    const isRevisit =
      (await this.prisma.itineraryDestination.findFirst({
        where: { itineraryId, placeId: place.id },
      })) !== null;

    if (dryRun) {
      return {
        toolName: COPILOT_TOOL_NAMES.ADD_ACTIVITY,
        success: true,
        message: `Đề xuất thêm "${place.name}"${isRevisit ? ' (ghé lại)' : ''} (${Number(place.ratingAvg || COPILOT_CONSTANTS.DEFAULT_RATING_FALLBACK).toFixed(1)}★) vào Ngày ${dayNumber} (${startTimeStr} - ${endTimeStr}).`,
        data: {
          dayNumber,
          placeName: place.name,
          newPlaceId: place.id,
          newPlaceName: place.name,
          newPlaceRating: place.ratingAvg,
          newPlaceCategory: place.category?.nameVi || place.category?.name,
          newPlaceAddress: place.address,
          newPlaceCoordinates: {
            latitude: Number(place.latitude),
            longitude: Number(place.longitude),
          },
          args: {
            dayNumber,
            placeId: place.id,
            query,
            timeSlot,
          },
        },
      };
    }

    const resolvedNotes = notes?.trim() || null;

    await this.prisma.$transaction((tx) =>
      this.insertActivityRowTx(tx, {
        itineraryId,
        place,
        dayNumber,
        dayActivities,
        startTimeStr,
        endTimeStr,
        durationMinutes,
        notes: resolvedNotes,
      }),
    );

    return {
      toolName: COPILOT_TOOL_NAMES.ADD_ACTIVITY,
      success: true,
      message: `Đã thêm "${place.name}"${isRevisit ? ' (ghé lại)' : ''} vào ngày ${dayNumber} (${startTimeStr} - ${endTimeStr}).`,
      data: {
        dayNumber,
        placeName: place.name,
        startTime: startTimeStr,
        endTime: endTimeStr,
      },
    };
  }

  /**
   * Tool: remove_activity — LLM Agent Function Calling.
   */
  async removeActivity(
    itineraryId: string,
    args: {
      dayNumber?: number;
      placeName: string;
      destinationId?: string;
      dryRun?: boolean;
    },
  ): Promise<CopilotToolExecutionResult> {
    const { dayNumber, placeName, destinationId, dryRun } = args;

    const matches = await this.prisma.itineraryDestination.findMany({
      where: destinationId
        ? { id: destinationId, itineraryId }
        : { itineraryId, ...(dayNumber ? { dayNumber } : {}) },
      include: { place: true },
    });

    const target = destinationId
      ? matches[0]
      : matches.find((m) =>
          normalizeVietnamese(m.place.name).includes(
            normalizeVietnamese(placeName),
          ),
        );

    if (!target) {
      return {
        toolName: COPILOT_TOOL_NAMES.REMOVE_ACTIVITY,
        success: false,
        errorCode: 'NOT_FOUND',
        message: `Không tìm thấy địa điểm "${placeName}" để xóa khỏi lịch trình.`,
      };
    }

    const effectiveDayNumber = dayNumber ?? target.dayNumber;

    if (dryRun) {
      return {
        toolName: COPILOT_TOOL_NAMES.REMOVE_ACTIVITY,
        success: true,
        message: `Đề xuất xóa hoạt động "${target.place.name}" khỏi Ngày ${effectiveDayNumber}.`,
        data: {
          dayNumber: effectiveDayNumber,
          oldPlaceName: target.place.name,
          placeName: target.place.name,
          args: {
            dayNumber: effectiveDayNumber,
            placeName: target.place.name,
            destinationId: target.id,
          },
        },
      };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.itineraryDestination.delete({
        where: { id: target.id },
      });
      await this.syncItineraryTotalPlaces(tx, itineraryId);
    });

    return {
      toolName: COPILOT_TOOL_NAMES.REMOVE_ACTIVITY,
      success: true,
      message: `Đã xóa hoạt động "${target.place.name}" khỏi ngày ${effectiveDayNumber}.`,
      data: {
        dayNumber: effectiveDayNumber,
        removedPlaceName: target.place.name,
      },
    };
  }

  private async syncItineraryTotalPlaces(
    tx: Prisma.TransactionClient,
    itineraryId: string,
  ): Promise<void> {
    const totalPlaces = await tx.itineraryDestination.count({
      where: { itineraryId },
    });
    await tx.itinerary.update({
      where: { id: itineraryId },
      data: { totalPlaces },
    });
  }

  /**
   * Tool: move_activity — LLM Agent Function Calling.
   */
  async moveActivity(
    itineraryId: string,
    args: {
      placeName: string;
      fromDay: number;
      toDay: number;
      targetTimeSlot?: string;
      destinationId?: string;
      dryRun?: boolean;
    },
  ): Promise<CopilotToolExecutionResult> {
    const { placeName, fromDay, toDay, destinationId, dryRun } = args;

    const matches = await this.prisma.itineraryDestination.findMany({
      where: { itineraryId, dayNumber: fromDay },
      include: { place: true },
    });

    const target = destinationId
      ? matches.find((m) => m.id === destinationId)
      : matches.find((m) =>
          normalizeVietnamese(m.place.name).includes(
            normalizeVietnamese(placeName),
          ),
        );

    if (!target) {
      return {
        toolName: COPILOT_TOOL_NAMES.MOVE_ACTIVITY,
        success: false,
        message: `Không tìm thấy địa điểm "${placeName}" ở ngày ${fromDay} để chuyển.`,
      };
    }

    if (dryRun) {
      return {
        toolName: COPILOT_TOOL_NAMES.MOVE_ACTIVITY,
        success: true,
        message: `Đề xuất chuyển "${target.place.name}" từ Ngày ${fromDay} sang Ngày ${toDay}.`,
        data: {
          placeName: target.place.name,
          fromDay,
          toDay,
          args: {
            placeName: target.place.name,
            fromDay,
            toDay,
            destinationId: target.id,
          },
        },
      };
    }

    const toDayDestinations = await this.prisma.itineraryDestination.findMany({
      where: { itineraryId, dayNumber: toDay },
      orderBy: [{ startTime: 'asc' }, { visitOrder: 'asc' }],
    });
    const maxOrder = toDayDestinations.reduce(
      (max, item) =>
        Math.max(max, item.visitOrder ? Number(item.visitOrder) : 0),
      0,
    );
    const nextOrder = maxOrder + 1;
    const baseMoveSlot = args.targetTimeSlot
      ? this.resolveTimeSlotRange(args.targetTimeSlot)
      : {
          start:
            formatTimeOfDay(target.startTime) ||
            COPILOT_CONSTANTS.TIME_SLOTS.AFTERNOON.start,
          end:
            formatTimeOfDay(target.endTime) ||
            COPILOT_CONSTANTS.TIME_SLOTS.AFTERNOON.end,
        };
    const {
      start: movedStartStr,
      end: movedEndStr,
      durationMinutes: movedDuration,
    } = resolveNonOverlappingTimeSlot(baseMoveSlot, toDayDestinations);

    await this.prisma.itineraryDestination.update({
      where: { id: target.id },
      data: {
        dayNumber: toDay,
        visitOrder: new Prisma.Decimal(nextOrder),
        startTime: parseTimeOfDay(movedStartStr),
        endTime: parseTimeOfDay(movedEndStr),
        estimatedDurationMinutes: movedDuration,
      },
    });

    return {
      toolName: COPILOT_TOOL_NAMES.MOVE_ACTIVITY,
      success: true,
      message: `Đã chuyển "${target.place.name}" từ ngày ${fromDay} sang ngày ${toDay}.`,
      data: {
        placeName: target.place.name,
        fromDay,
        toDay,
      },
    };
  }

  /**
   * Tool: swap_days — LLM Agent Function Calling.
   */
  async swapDays(
    itineraryId: string,
    args: {
      dayA: number;
      dayB: number;
      dryRun?: boolean;
    },
  ): Promise<CopilotToolExecutionResult> {
    const { dayA, dayB, dryRun } = args;
    if (dayA === dayB) {
      return {
        toolName: COPILOT_TOOL_NAMES.SWAP_DAYS,
        success: false,
        message: 'Ngày muốn đổi giống nhau.',
      };
    }

    if (dryRun) {
      return {
        toolName: COPILOT_TOOL_NAMES.SWAP_DAYS,
        success: true,
        message: `Đề xuất hoán đổi toàn bộ lịch trình giữa Ngày ${dayA} và Ngày ${dayB}.`,
        data: {
          dayA,
          dayB,
          args: { dayA, dayB },
        },
      };
    }

    const tempDay = COPILOT_CONSTANTS.SWAP_TEMP_DAY_NUMBER;
    await this.prisma.$transaction(async (tx) => {
      await tx.itineraryDestination.updateMany({
        where: { itineraryId, dayNumber: dayA },
        data: { dayNumber: tempDay },
      });
      await tx.itineraryDestination.updateMany({
        where: { itineraryId, dayNumber: dayB },
        data: { dayNumber: dayA },
      });
      await tx.itineraryDestination.updateMany({
        where: { itineraryId, dayNumber: tempDay },
        data: { dayNumber: dayB },
      });
    });

    return {
      toolName: COPILOT_TOOL_NAMES.SWAP_DAYS,
      success: true,
      message: `Đã hoán đổi toàn bộ lịch trình giữa Ngày ${dayA} và Ngày ${dayB}.`,
      data: { dayA, dayB },
    };
  }

  // ===========================================================================
  // PRIVATE PLACE RESOLUTION & GEOGRAPHIC HELPERS (SRP & DRY)
  // ===========================================================================

  private resolveTargetActivity<
    T extends {
      dayNumber: number;
      startTime: Date | null;
      place: {
        name: string;
        category?: {
          name: string;
          nameVi?: string | null;
          slug?: string;
        } | null;
      };
    },
  >(
    allActivities: T[],
    criteria: {
      dayNumber?: number;
      currentPlaceName?: string;
      mealOrActivityType?: string;
      query: string;
      categorySlug?: string;
    },
  ): T {
    const {
      dayNumber,
      currentPlaceName,
      mealOrActivityType,
      query,
      categorySlug,
    } = criteria;
    const isFoodSwap =
      (categorySlug ? FOOD_CATEGORY_SLUGS.has(categorySlug) : false) ||
      /sáng|trưa|tối|breakfast|lunch|dinner|cafe/i.test(
        (mealOrActivityType || '').toLowerCase(),
      ) ||
      /ăn|hải sản|cơm|bún|mì|phở|lẩu|bánh|quán|nhà hàng|cafe|cà phê|nướng/i.test(
        query.toLowerCase(),
      );

    const isFoodActivity = (a: T) =>
      (a.place.category?.slug
        ? FOOD_CATEGORY_SLUGS.has(a.place.category.slug)
        : false) ||
      /ăn|nhà hàng|ẩm thực|quán|cafe|cà phê|restaurant|food|street/i.test(
        (
          a.place.category?.nameVi ||
          a.place.category?.name ||
          ''
        ).toLowerCase(),
      );

    if (currentPlaceName) {
      const normCurrent = normalizeVietnamese(currentPlaceName);
      const exactMatch = allActivities.find((a) => {
        const normPlace = normalizeVietnamese(a.place.name);
        return (
          normPlace.includes(normCurrent) || normCurrent.includes(normPlace)
        );
      });
      if (exactMatch && (!isFoodSwap || isFoodActivity(exactMatch)))
        return exactMatch;

      const keywords = normCurrent
        .split(/[\s,()/-]+/)
        .filter((w) => w.length >= 3);
      if (keywords.length > 0) {
        const overlapMatch = allActivities.find((a) => {
          const normPlace = normalizeVietnamese(a.place.name);
          return keywords.some((kw) => normPlace.includes(kw));
        });
        if (overlapMatch && (!isFoodSwap || isFoodActivity(overlapMatch)))
          return overlapMatch;
      }
    }

    const dayMatches = dayNumber
      ? allActivities.filter((a) => a.dayNumber === dayNumber)
      : allActivities;
    const pool = dayMatches.length > 0 ? dayMatches : allActivities;

    if (mealOrActivityType) {
      const typeLow = mealOrActivityType.toLowerCase();
      const byMealType = pool.find((a) => {
        if (typeLow.includes('cafe')) {
          return (
            a.place.category?.slug === 'ca-phe' ||
            a.place.category?.name.toLowerCase().includes('cafe')
          );
        }
        const timeStr = formatTimeOfDay(a.startTime);
        if (!timeStr) return false;
        const hour = parseInt(timeStr.split(':')[0], 10);
        if (typeLow.includes('sáng') || typeLow.includes('breakfast'))
          return hour < 11;
        if (typeLow.includes('trưa') || typeLow.includes('lunch'))
          return hour >= 11 && hour < 14;
        if (typeLow.includes('tối') || typeLow.includes('dinner'))
          return hour >= 17;
        return false;
      });
      if (byMealType) return byMealType;
    }

    if (isFoodSwap) {
      const foodTarget = pool.find(isFoodActivity);
      if (foodTarget) return foodTarget;
    }

    return pool[0];
  }

  private extractCleanSearchTerms(rawQuery: string): {
    searchQuery: string;
    corePhrase: string;
    normPhrase: string;
    keywords: string[];
    normKeywords: string[];
  } {
    const cleanQuery = rawQuery
      .replace(/[.,!?]/g, ' ')
      .replace(QUERY_FILLER_REGEX, '')
      .trim();
    const searchQuery = cleanQuery || rawQuery.trim();
    const corePhrase =
      searchQuery.replace(VENUE_PREFIX_REGEX, '').trim() || searchQuery;
    const normPhrase = normalizeVietnamese(corePhrase);
    const keywords = corePhrase
      .split(/[\s,()/-]+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !COMMAND_STOP_WORDS.has(w.toLowerCase()));
    const normKeywords = keywords.map(normalizeVietnamese);

    return { searchQuery, corePhrase, normPhrase, keywords, normKeywords };
  }

  /**
   * Shared place resolution pipeline used by both `swapActivity` and `addActivity`:
   * 1. Exact/core phrase match (accented `name` + multilingual folded `place_search_names`, address, tags, category)
   * 2. Multi-keyword `AND` match on `name` or multilingual folded `place_search_names`
   * 3. Relevance-scored `OR` match with category affinity guard
   * 4. Category fallback within Bounding Box (never pollutes master `places` table with fake random records)
   */
  private async resolveCandidatePlace(params: {
    query: string;
    bbox: BoundingBox;
    existingPlaceIds: string[];
    preferredCategoryId?: number | null;
    preferredCategorySlug?: string | null;
    allowRevisitExisting: boolean;
  }) {
    const {
      query,
      bbox,
      existingPlaceIds,
      preferredCategoryId,
      preferredCategorySlug,
      allowRevisitExisting,
    } = params;

    const { searchQuery, corePhrase, normPhrase, keywords, normKeywords } =
      this.extractCleanSearchTerms(query);

    const baseWhere: Prisma.PlaceWhereInput = {
      id: { notIn: existingPlaceIds },
      deletedAt: null,
      status: 'ACTIVE',
      latitude: { gte: bbox.minLat, lte: bbox.maxLat },
      longitude: { gte: bbox.minLng, lte: bbox.maxLng },
    };

    // Stage 1: Phrase match (accented name, multilingual folded expression, address, tags, category)
    const phraseMatchIds = await findPlaceIdsBySearchNames(this.prisma, {
      anyTerms: [corePhrase],
      bbox,
      excludeIds: existingPlaceIds,
      limit: 20,
    });
    const phraseCandidates = await this.prisma.place.findMany({
      where: {
        ...baseWhere,
        OR: [
          { name: { contains: searchQuery, mode: 'insensitive' } },
          { name: { contains: corePhrase, mode: 'insensitive' } },
          ...(phraseMatchIds.length > 0
            ? [{ id: { in: phraseMatchIds } }]
            : []),
          { address: { contains: corePhrase, mode: 'insensitive' } },
          { tags: { has: corePhrase.toLowerCase() } },
          { category: { name: { contains: corePhrase, mode: 'insensitive' } } },
          {
            category: { nameVi: { contains: corePhrase, mode: 'insensitive' } },
          },
        ],
      },
      include: { category: true },
      orderBy: [{ ratingAvg: 'desc' }, { reviewCount: 'desc' }],
      take: 1,
    });
    if (phraseCandidates[0]) return phraseCandidates[0];

    // Stage 2: Strict multi-keyword AND match (supports both accented and folded multilingual names)
    if (keywords.length > 0) {
      const andMatchIds = await findPlaceIdsBySearchNames(this.prisma, {
        allTerms: keywords,
        bbox,
        excludeIds: existingPlaceIds,
        limit: 20,
      });
      const andCandidates = await this.prisma.place.findMany({
        where: {
          ...baseWhere,
          OR: [
            {
              AND: keywords.map((k) => ({
                name: { contains: k, mode: 'insensitive' },
              })),
            },
            ...(andMatchIds.length > 0
              ? [{ id: { in: andMatchIds } }]
              : []),
          ],
        },
        include: { category: true },
        orderBy: [{ ratingAvg: 'desc' }, { reviewCount: 'desc' }],
        take: 1,
      });
      if (andCandidates[0]) return andCandidates[0];

      // Stage 3: Relevance-scored OR match with category affinity guard
      // ponytail: In-memory scoring over top 20 bbox candidates (ceiling: 20 rows; upgrade path: Postgres pg_trgm similarity index if bbox pool exceeds 10k places).
      const orMatchIds = await findPlaceIdsBySearchNames(this.prisma, {
        anyTerms: keywords,
        bbox,
        excludeIds: existingPlaceIds,
        limit: COPILOT_CONSTANTS.CANDIDATE_POOL_SIZE,
      });
      const orPool = await this.prisma.place.findMany({
        where: {
          ...baseWhere,
          OR: [
            ...keywords.map((k) => ({
              name: { contains: k, mode: 'insensitive' as const },
            })),
            ...(orMatchIds.length > 0 ? [{ id: { in: orMatchIds } }] : []),
          ],
        },
        include: { category: true },
        orderBy: [{ ratingAvg: 'desc' }, { reviewCount: 'desc' }],
        take: COPILOT_CONSTANTS.CANDIDATE_POOL_SIZE,
      });

      const scored = orPool
        .map((candidate) => {
          const normCandidateName = toFoldedAscii(candidate.name);
          const matchedCount = normKeywords.filter((nk) =>
            normCandidateName.includes(nk),
          ).length;
          const sameCategory =
            (Boolean(preferredCategorySlug) &&
              candidate.category?.slug === preferredCategorySlug) ||
            (Boolean(preferredCategoryId) &&
              candidate.categoryId === preferredCategoryId);
          const score =
            matchedCount * COPILOT_CONSTANTS.KEYWORD_MATCH_WEIGHT +
            (sameCategory ? COPILOT_CONSTANTS.CATEGORY_AFFINITY_WEIGHT : 0) +
            Number(candidate.ratingAvg ?? 0);
          return { candidate, matchedCount, sameCategory, score };
        })
        .filter(
          (item) =>
            item.matchedCount >= 2 ||
            (item.matchedCount >= 1 &&
              (!preferredCategoryId && !preferredCategorySlug
                ? true
                : item.sameCategory)),
        )
        .sort((a, b) => b.score - a.score);

      if (scored[0]) return scored[0].candidate;
    }

    // Stage 4: Allow revisiting an already-scheduled place in DB when adding
    if (allowRevisitExisting) {
      const revisitIds = await findPlaceIdsBySearchNames(this.prisma, {
        anyTerms: [corePhrase],
        bbox,
        limit: 10,
      });
      const existingMatch = await this.prisma.place.findFirst({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          latitude: { gte: bbox.minLat, lte: bbox.maxLat },
          longitude: { gte: bbox.minLng, lte: bbox.maxLng },
          OR: [
            { name: { contains: corePhrase, mode: 'insensitive' } },
            ...(revisitIds.length > 0 ? [{ id: { in: revisitIds } }] : []),
            { address: { contains: corePhrase, mode: 'insensitive' } },
          ],
        },
        include: { category: true },
        orderBy: [{ ratingAvg: 'desc' }],
      });
      if (existingMatch) return existingMatch;
    }

    // Stage 5: Category fallback within Bounding Box (clean DB-grounded fallback, zero fake data creation)
    const fallbackCandidates = await this.prisma.place.findMany({
      where: {
        ...baseWhere,
        ...(preferredCategorySlug
          ? { category: { slug: preferredCategorySlug } }
          : preferredCategoryId
            ? { categoryId: preferredCategoryId }
            : {}),
      },
      include: { category: true },
      orderBy: [{ ratingAvg: 'desc' }, { reviewCount: 'desc' }],
      take: 1,
    });
    return fallbackCandidates[0] ?? null;
  }

  private resolveNewActivitySchedule(
    dayActivities: Array<{ startTime: Date | null; endTime: Date | null }>,
    opts: { timeSlot?: string; startTime?: string; endTime?: string },
  ):
    | { startTimeStr: string; endTimeStr: string; durationMinutes: number }
    | { errorMessage: string } {
    if (opts.startTime || opts.endTime) {
      const defaultDur =
        TIME_SCHEDULING_CONSTANTS.DEFAULT_ACTIVITY_DURATION_MINUTES;
      const startMin = opts.startTime ? timeToMinutes(opts.startTime) : null;
      const endMin = opts.endTime ? timeToMinutes(opts.endTime) : null;
      if (
        (opts.startTime && startMin == null) ||
        (opts.endTime && endMin == null)
      ) {
        return { errorMessage: 'Định dạng giờ không hợp lệ (HH:mm).' };
      }
      const resolvedStartMin =
        startMin ?? Math.max(0, (endMin as number) - defaultDur);
      const resolvedEndMin =
        endMin ??
        Math.min(
          TIME_SCHEDULING_CONSTANTS.MAX_CLOCK_MINUTE_OF_DAY,
          resolvedStartMin + defaultDur,
        );
      if (resolvedEndMin <= resolvedStartMin) {
        return { errorMessage: 'Giờ kết thúc phải sau giờ bắt đầu.' };
      }
      return {
        startTimeStr: minutesToTimeStr(resolvedStartMin),
        endTimeStr: minutesToTimeStr(resolvedEndMin),
        durationMinutes: resolvedEndMin - resolvedStartMin,
      };
    }

    const baseSlot = this.resolveTimeSlotRange(opts.timeSlot);
    const resolvedSlot = resolveNonOverlappingTimeSlot(baseSlot, dayActivities);
    return {
      startTimeStr: resolvedSlot.start,
      endTimeStr: resolvedSlot.end,
      durationMinutes: resolvedSlot.durationMinutes,
    };
  }

  private async insertActivityRowTx(
    tx: Prisma.TransactionClient,
    params: {
      itineraryId: string;
      place: {
        id: string;
        name: string;
        category?: {
          name?: string | null;
          nameVi?: string | null;
          slug?: string | null;
        } | null;
        priceRange?: unknown;
        priceLevel?: string | null;
      };
      dayNumber: number;
      dayActivities: Array<{ visitOrder: Prisma.Decimal | number | null }>;
      startTimeStr: string;
      endTimeStr: string;
      durationMinutes: number;
      notes: string | null;
    },
  ): Promise<void> {
    const maxOrder = params.dayActivities.reduce(
      (max, item) =>
        Math.max(max, item.visitOrder ? Number(item.visitOrder) : 0),
      0,
    );
    const { cost: estimatedCost } = calculatePlaceEstimatedCost({
      category: params.place.category,
      priceRange: params.place.priceRange,
      priceLevel: params.place.priceLevel,
      placeName: params.place.name,
    });

    await tx.itineraryDestination.create({
      data: {
        itineraryId: params.itineraryId,
        placeId: params.place.id,
        dayNumber: params.dayNumber,
        visitOrder: new Prisma.Decimal(maxOrder + 1),
        startTime: parseTimeOfDay(params.startTimeStr),
        endTime: parseTimeOfDay(params.endTimeStr),
        estimatedDurationMinutes: params.durationMinutes,
        estimatedCost: new Prisma.Decimal(estimatedCost),
        notes: params.notes,
      },
    });

    await this.syncItineraryTotalPlaces(tx, params.itineraryId);
  }

  async persistActivitySwap(
    destinationId: string,
    newPlace: {
      id: string;
      name: string;
      category?: {
        name?: string | null;
        nameVi?: string | null;
        slug?: string | null;
      } | null;
      priceRange?: unknown;
      priceLevel?: string | null;
    },
    notes?: string | null,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const { cost: newEstimatedCost } = calculatePlaceEstimatedCost({
      category: newPlace.category,
      priceRange: newPlace.priceRange,
      priceLevel: newPlace.priceLevel,
      placeName: newPlace.name,
    });

    await (tx || this.prisma).itineraryDestination.update({
      where: { id: destinationId },
      data: {
        placeId: newPlace.id,
        estimatedCost: new Prisma.Decimal(newEstimatedCost),
        ...(notes !== undefined ? { notes: notes?.trim() || null } : {}),
      },
    });
  }

  private resolveTimeSlotRange(timeSlot?: string): {
    start: string;
    end: string;
  } {
    const slot = (timeSlot || '').toLowerCase();
    const matched = COPILOT_CONSTANTS.TIME_SLOT_ALIASES.find((rule) =>
      rule.keywords.some((kw) => slot.includes(kw)),
    );
    return matched
      ? COPILOT_CONSTANTS.TIME_SLOTS[matched.slot]
      : COPILOT_CONSTANTS.TIME_SLOTS.AFTERNOON;
  }

  private async resolveItineraryBbox(
    itineraryId: string,
    fallbackLat?: number,
    fallbackLng?: number,
  ): Promise<BoundingBox> {
    if (fallbackLat && fallbackLng) {
      return this.computeBboxAround(
        fallbackLat,
        fallbackLng,
        COPILOT_CONSTANTS.DEFAULT_BOUNDING_RADIUS_KM,
      );
    }

    // 1. Check TravelArea bounding box configured in DB for this itinerary
    const itineraryWithArea = await this.prisma.itinerary.findUnique({
      where: { id: itineraryId },
      select: {
        area: {
          select: {
            bboxMinLat: true,
            bboxMaxLat: true,
            bboxMinLng: true,
            bboxMaxLng: true,
          },
        },
      },
    });
    const areaBbox = itineraryWithArea?.area;
    if (
      areaBbox?.bboxMinLat != null &&
      areaBbox?.bboxMaxLat != null &&
      areaBbox?.bboxMinLng != null &&
      areaBbox?.bboxMaxLng != null
    ) {
      return {
        minLat: areaBbox.bboxMinLat,
        maxLat: areaBbox.bboxMaxLat,
        minLng: areaBbox.bboxMinLng,
        maxLng: areaBbox.bboxMaxLng,
        centerLat: (areaBbox.bboxMinLat + areaBbox.bboxMaxLat) / 2,
        centerLng: (areaBbox.bboxMinLng + areaBbox.bboxMaxLng) / 2,
      };
    }

    // 2. Compute center from existing scheduled activities
    const activities = await this.prisma.itineraryDestination.findMany({
      where: { itineraryId },
      include: { place: { select: { latitude: true, longitude: true } } },
      take: 5,
    });

    if (activities.length > 0) {
      const avgLat =
        activities.reduce((acc, a) => acc + a.place.latitude, 0) /
        activities.length;
      const avgLng =
        activities.reduce((acc, a) => acc + a.place.longitude, 0) /
        activities.length;
      return this.computeBboxAround(
        avgLat,
        avgLng,
        COPILOT_CONSTANTS.DEFAULT_BOUNDING_RADIUS_KM,
      );
    }

    return this.computeBboxAround(
      COPILOT_CONSTANTS.DEFAULT_CENTER_LAT,
      COPILOT_CONSTANTS.DEFAULT_CENTER_LNG,
      COPILOT_CONSTANTS.DEFAULT_BOUNDING_RADIUS_KM,
    );
  }

  private computeBboxAround(
    lat: number,
    lng: number,
    radiusKm: number,
  ): BoundingBox {
    const kmPerDeg = ITINERARY_PLANNING_CONFIG.GEO.KM_PER_DEG_LAT;
    const deltaLat = radiusKm / kmPerDeg;
    const deltaLng = radiusKm / (kmPerDeg * Math.cos((lat * Math.PI) / 180));
    return {
      minLat: lat - deltaLat,
      maxLat: lat + deltaLat,
      minLng: lng - deltaLng,
      maxLng: lng + deltaLng,
      centerLat: lat,
      centerLng: lng,
    };
  }

  private haversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    return computeHaversineDistance(lat1, lon1, lat2, lon2);
  }
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { parsePlaceTranslations } from '../../../common/i18n/locale.util';
import { GeoCoord, computeCentroid } from '../../../common/utils/geo.util';
import {
  parseTimeOfDay,
  formatTimeOfDay,
} from '../../../common/utils/time-of-day.util';
import { ITINERARY_PLANNING_CONFIG } from '../../../config/itinerary-planning.config';
import { scaleBudgetBreakdownForParty } from '../../../config/pricing.config';
import { UpdateItineraryLodgingDto } from '../dto/generate-itinerary.dto';
import { ItineraryAccessService } from './itinerary-access.service';
import { TransitService } from './transit.service';
import {
  ScoredLodgingCandidate,
  buildLodgingSuggestions,
} from './lodging-selector';
import { optimizeDayRoute } from './route-optimizer/day-route-optimizer';
import {
  CachedLodgingPlace,
  DETAIL_INCLUDE,
  ItineraryDetail,
  ItineraryLodgingSuggestionItem,
  ItineraryLodgingSuggestionsResponse,
  StoredPlan,
  computeDayDateIso,
  computeRowTotalDays,
  computeScaledPartyBudget,
  computeTotalDays,
  projectItineraryDetail,
  readStoredPlan,
  resolveNightlyHotelRate,
  toLiveCostItem,
} from './itinerary-budget.util';

/**
 * Handles itinerary lodging candidate caching, multi-group suggestions, and night-range lodging updates.
 */
@Injectable()
export class ItineraryLodgingService {
  // ponytail: process-local TTL cache for city bbox lodging candidates (ceiling: single-node memory; upgrade path: Redis cache key when horizontally scaled).
  private readonly lodgingCandidateCache = new Map<
    string,
    { expiresAt: number; items: CachedLodgingPlace[] }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly transitService: TransitService,
    private readonly accessService: ItineraryAccessService,
  ) {}

  private async getCachedLodgingCandidates(bbox: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  }): Promise<CachedLodgingPlace[]> {
    const key = `${bbox.minLat.toFixed(2)}:${bbox.maxLat.toFixed(2)}:${bbox.minLng.toFixed(2)}:${bbox.maxLng.toFixed(2)}`;
    const now = Date.now();
    const hit = this.lodgingCandidateCache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.items;
    }

    const rows = await this.prisma.place.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        latitude: { gte: bbox.minLat, lte: bbox.maxLat },
        longitude: { gte: bbox.minLng, lte: bbox.maxLng },
        category: {
          slug: {
            in: [...ITINERARY_PLANNING_CONFIG.LODGING.CATEGORY_SLUGS],
          },
        },
      },
      select: {
        id: true,
        name: true,
        translations: true,
        address: true,
        latitude: true,
        longitude: true,
        ratingAvg: true,
        reviewCount: true,
        priceLevel: true,
        priceRange: true,
        category: { select: { name: true, nameVi: true, slug: true } },
      },
      orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
      take: ITINERARY_PLANNING_CONFIG.LIMITS.CANDIDATE_MAX,
    });

    const items: CachedLodgingPlace[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      translations: parsePlaceTranslations(
        (r as { translations?: unknown }).translations,
      ),
      address: r.address ?? null,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      ratingAvg:
        r.ratingAvg != null && Number(r.ratingAvg) > 0
          ? Number(r.ratingAvg)
          : null,
      reviewCount:
        r.reviewCount != null && Number(r.reviewCount) > 0
          ? Number(r.reviewCount)
          : null,
      priceLevel: r.priceLevel ?? null,
      priceRange: r.priceRange ?? null,
      category: r.category ?? null,
      imageUrl: undefined,
    }));

    const cfg = ITINERARY_PLANNING_CONFIG.LODGING;
    if (this.lodgingCandidateCache.size >= cfg.CANDIDATE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.lodgingCandidateCache.keys().next().value;
      if (oldestKey) this.lodgingCandidateCache.delete(oldestKey);
    }
    this.lodgingCandidateCache.set(key, {
      expiresAt: now + cfg.CANDIDATE_CACHE_TTL_MS,
      items,
    });

    return items;
  }

  /**
   * Returns 3 groups of lodging suggestions (nearest to day stops, best value for budget, top rated)
   * for a given night of an itinerary.
   */
  async getLodgingSuggestions(
    id: string,
    query: { night?: number; budget?: string },
    requesterId?: string,
  ): Promise<ItineraryLodgingSuggestionsResponse> {
    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        creatorId: true,
        isPublic: true,
        startDate: true,
        endDate: true,
        budgetLevel: true,
        destination: true,
        aiPreferences: true,
        area: {
          select: {
            bboxMinLat: true,
            bboxMaxLat: true,
            bboxMinLng: true,
            bboxMaxLng: true,
          },
        },
        lodgings: {
          select: { nightNumber: true, placeId: true },
        },
        destinations: {
          select: {
            dayNumber: true,
            place: { select: { latitude: true, longitude: true } },
          },
        },
        tripGroup: {
          select: {
            members: {
              select: { userId: true },
            },
          },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`Itinerary with id "${id}" not found`);
    }

    const isOwner = Boolean(requesterId && row.creatorId === requesterId);
    const isMember = Boolean(
      requesterId &&
      row.tripGroup?.members.some((m) => m.userId === requesterId),
    );
    if (!row.isPublic && !isOwner && !isMember) {
      if (!requesterId) {
        throw new UnauthorizedException(
          'Vui lòng đăng nhập để xem lịch trình riêng tư này.',
        );
      }
      throw new ForbiddenException('Lịch trình này đang ở chế độ riêng tư.');
    }

    const stored = readStoredPlan(row.aiPreferences);
    const scheduledDays =
      row.destinations.length > 0
        ? row.destinations.map((d) => d.dayNumber)
        : (stored.plannedDays ?? []).map((d) => d.dayNumber);
    const totalDays = computeTotalDays(
      row.startDate,
      row.endDate,
      scheduledDays,
    );
    const totalNights = Math.max(1, totalDays - 1);
    const nightNumber = Math.max(
      1,
      Math.min(totalNights, Math.trunc(Number(query.night) || 1)),
    );
    const effectiveBudget = query.budget || row.budgetLevel || 'MEDIUM';

    const dayStops = row.destinations.filter(
      (d) => d.dayNumber === nightNumber,
    );
    const stopSource = dayStops.length > 0 ? dayStops : row.destinations;
    let dayCentroid = computeCentroid(
      stopSource
        .filter(
          (d) =>
            Number.isFinite(Number(d.place.latitude)) &&
            Number.isFinite(Number(d.place.longitude)),
        )
        .map((d) => ({
          lat: Number(d.place.latitude),
          lng: Number(d.place.longitude),
        })),
    );

    if (!dayCentroid) {
      if (
        row.area?.bboxMinLat != null &&
        row.area?.bboxMaxLat != null &&
        row.area?.bboxMinLng != null &&
        row.area?.bboxMaxLng != null
      ) {
        dayCentroid = {
          lat: (Number(row.area.bboxMinLat) + Number(row.area.bboxMaxLat)) / 2,
          lng: (Number(row.area.bboxMinLng) + Number(row.area.bboxMaxLng)) / 2,
        };
      } else {
        const resolved = await this.transitService.resolveCityLocation(
          row.destination || '',
        );
        dayCentroid = { lat: resolved.lat, lng: resolved.lng };
      }
    }

    const bbox =
      row.area?.bboxMinLat != null &&
      row.area?.bboxMaxLat != null &&
      row.area?.bboxMinLng != null &&
      row.area?.bboxMaxLng != null
        ? {
            minLat: Number(row.area.bboxMinLat),
            maxLat: Number(row.area.bboxMaxLat),
            minLng: Number(row.area.bboxMinLng),
            maxLng: Number(row.area.bboxMaxLng),
          }
        : {
            minLat:
              dayCentroid.lat -
              ITINERARY_PLANNING_CONFIG.GEO.SUGGESTION_BBOX_EXPAND_DEG,
            maxLat:
              dayCentroid.lat +
              ITINERARY_PLANNING_CONFIG.GEO.SUGGESTION_BBOX_EXPAND_DEG,
            minLng:
              dayCentroid.lng -
              ITINERARY_PLANNING_CONFIG.GEO.SUGGESTION_BBOX_EXPAND_DEG,
            maxLng:
              dayCentroid.lng +
              ITINERARY_PLANNING_CONFIG.GEO.SUGGESTION_BBOX_EXPAND_DEG,
          };

    const currentLodging = (row.lodgings ?? []).find(
      (l) => l.nightNumber === nightNumber,
    );
    const currentPlaceId = currentLodging?.placeId ?? null;

    const candidates = await this.getCachedLodgingCandidates(bbox);

    const groups = buildLodgingSuggestions(candidates, {
      budgetLevel: effectiveBudget,
      dayCentroid,
      currentPlaceId,
    });

    const winningPlaces = [
      ...groups.nearest,
      ...groups.bestValue,
      ...groups.topRated,
    ].map((item) => item.place);
    const missingImgPlaces = Array.from(
      new Set(winningPlaces.filter((p) => p.imageUrl === undefined)),
    );

    if (missingImgPlaces.length > 0) {
      const images = await this.prisma.placeImage.findMany({
        where: {
          placeId: { in: missingImgPlaces.map((p) => p.id) },
          isPrimary: true,
        },
        select: { placeId: true, imageUrl: true, thumbnailUrl: true },
      });
      const imgByPlaceId = new Map(
        images.map((img) => [
          img.placeId,
          img.imageUrl ?? img.thumbnailUrl ?? null,
        ]),
      );
      for (const p of missingImgPlaces) {
        p.imageUrl = imgByPlaceId.get(p.id) ?? null;
      }
    }

    const mapSuggestion = (
      item: ScoredLodgingCandidate<CachedLodgingPlace>,
    ): ItineraryLodgingSuggestionItem => {
      const p = item.place;
      return {
        placeId: p.id,
        name: p.name,
        translations: p.translations ?? null,
        address: p.address,
        latitude: p.latitude,
        longitude: p.longitude,
        ratingAvg: p.ratingAvg,
        reviewCount: p.reviewCount,
        priceLevel: p.priceLevel,
        priceRange: p.priceRange,
        pricePerNight: resolveNightlyHotelRate({
          lodgingPlace: p,
          budgetLevel: effectiveBudget,
          destinationCity: row.destination,
        }),
        imageUrl: p.imageUrl ?? null,
        distanceKm: item.distanceKm,
        score: Math.round(item.score * 1000) / 1000,
      };
    };

    return {
      nightNumber,
      totalNights,
      currentPlaceId,
      nearest: groups.nearest.map(mapSuggestion),
      bestValue: groups.bestValue.map(mapSuggestion),
      topRated: groups.topRated.map(mapSuggestion),
    };
  }

  /**
   * Updates lodging for a night range [fromNight..toNight], recalculates accommodation budget,
   * and re-optimizes in-day route sequences for all affected days.
   * Allowed for itinerary OWNER and trip group EDITOR.
   */
  async updateLodging(
    id: string,
    dto: UpdateItineraryLodgingDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    await this.accessService.assertCanEdit(id, userId);

    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      include: DETAIL_INCLUDE,
    });
    if (!row) {
      throw new NotFoundException(`Itinerary with id "${id}" not found`);
    }

    const stored = readStoredPlan(row.aiPreferences);
    const totalDays = computeRowTotalDays(row, stored);
    if (totalDays <= 1) {
      throw new BadRequestException(
        'Chuyến đi trong ngày không có đêm lưu trú.',
      );
    }

    const totalNights = totalDays - 1;
    const fromNight = Math.max(1, Math.min(totalNights, dto.fromNight));
    const toNight = Math.max(
      fromNight,
      Math.min(totalNights, dto.toNight ?? totalNights),
    );

    const place = await this.prisma.place.findFirst({
      where: { id: dto.placeId, deletedAt: null },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        priceRange: true,
        priceLevel: true,
      },
    });
    if (!place) {
      throw new NotFoundException('Không tìm thấy địa điểm lưu trú đã chọn.');
    }

    await this.prisma.$transaction(async (tx) => {
      // Bulk replace lodgings in [fromNight..toNight]: delete + createMany avoids N upsert round-trips.
      const nightsInRange = Array.from(
        { length: toNight - fromNight + 1 },
        (_, i) => fromNight + i,
      );
      await tx.itineraryLodging.deleteMany({
        where: { itineraryId: id, nightNumber: { in: nightsInRange } },
      });
      await tx.itineraryLodging.createMany({
        data: nightsInRange.map((night) => ({
          itineraryId: id,
          nightNumber: night,
          placeId: place.id,
          isAutoSuggested: false,
        })),
      });

      const allLodgings = await tx.itineraryLodging.findMany({
        where: { itineraryId: id },
        include: {
          place: {
            select: {
              id: true,
              latitude: true,
              longitude: true,
              priceRange: true,
            },
          },
        },
      });
      const lodgingByNight = new Map(
        allLodgings.map((l) => [l.nightNumber, l]),
      );

      // Re-optimize affected days: nights [fromNight..toNight] anchor days [fromNight .. min(totalDays, toNight + 1)]
      const startAffectedDay = Math.max(1, fromNight);
      const endAffectedDay = Math.min(totalDays, toNight + 1);
      const destUpdates: Promise<unknown>[] = [];

      for (let d = startAffectedDay; d <= endAffectedDay; d++) {
        const dayDests = row.destinations.filter(
          (dest) => dest.dayNumber === d,
        );
        if (dayDests.length <= 1) continue;

        const startLodgingRow =
          lodgingByNight.get(d === totalDays ? totalDays - 1 : d) ??
          lodgingByNight.get(Math.max(1, d - 1));
        const endLodgingRow = d < totalDays ? lodgingByNight.get(d) : undefined;

        const startAnchor: GeoCoord | null = startLodgingRow?.place
          ? {
              lat: Number(startLodgingRow.place.latitude),
              lng: Number(startLodgingRow.place.longitude),
            }
          : null;
        const endAnchor: GeoCoord | null = endLodgingRow?.place
          ? {
              lat: Number(endLodgingRow.place.latitude),
              lng: Number(endLodgingRow.place.longitude),
            }
          : null;

        const optimizable = dayDests.map((dest, idx) => {
          const costInfo = toLiveCostItem(dest, row.budgetLevel);
          return {
            destId: dest.id,
            placeId: dest.placeId,
            placeName: dest.place.name,
            startTime: formatTimeOfDay(dest.startTime) || '08:30',
            endTime: formatTimeOfDay(dest.endTime) || '10:30',
            durationMinutes: dest.estimatedDurationMinutes || 90,
            visitOrder: idx + 1,
            latitude: Number(dest.place.latitude),
            longitude: Number(dest.place.longitude),
            isDining: costInfo.isDining,
            openingHours: dest.place.openingHours,
            category: dest.place.category,
          };
        });

        const optimized = optimizeDayRoute({
          activities: optimizable,
          startAnchor,
          endAnchor,
          dayDate: computeDayDateIso(row.startDate, d),
        });

        for (const item of optimized) {
          destUpdates.push(
            tx.itineraryDestination.update({
              where: { id: item.destId },
              data: {
                visitOrder: item.visitOrder,
                startTime: parseTimeOfDay(item.startTime),
                endTime: parseTimeOfDay(item.endTime),
                estimatedDurationMinutes: item.durationMinutes,
              },
            }),
          );
        }
      }

      if (destUpdates.length > 0) {
        await Promise.all(destUpdates);
      }

      // Recalculate 1-room accommodation sum across all nights 1..totalNights
      let newUnitAccommodation = 0;
      for (let n = 1; n <= totalNights; n++) {
        const lRow = lodgingByNight.get(n);
        newUnitAccommodation += resolveNightlyHotelRate({
          lodgingPlace: lRow?.place ?? null,
          budgetLevel: row.budgetLevel,
          destinationCity: row.destination,
        });
      }

      const updatedStored: Partial<StoredPlan> = {
        ...stored,
        baseBudgetBreakdown: stored.baseBudgetBreakdown
          ? {
              ...stored.baseBudgetBreakdown,
              accommodation: newUnitAccommodation,
            }
          : undefined,
      };

      const { unitBase } = computeScaledPartyBudget({
        stored: updatedStored,
        liveCostItems: row.destinations.map((d) =>
          toLiveCostItem(d, row.budgetLevel),
        ),
        totalDays,
        budgetLevel: row.budgetLevel,
        destination: row.destination,
        partySize: row.partySize,
        currentRowPartySize: row.partySize,
      });
      unitBase.accommodation = newUnitAccommodation;
      const rescaled = scaleBudgetBreakdownForParty(unitBase, {
        partySize: row.partySize,
        intercityMode: stored.intercityTransit?.mode,
        intracityMode: stored.intracityMode,
      });

      const updatedAiPreferences = {
        ...(typeof row.aiPreferences === 'object' && row.aiPreferences !== null
          ? row.aiPreferences
          : {}),
        baseBudgetBreakdown: unitBase,
        budgetBreakdown: rescaled,
      };

      await tx.itinerary.update({
        where: { id },
        data: {
          totalBudget: rescaled.totalEstimated,
          estimatedCost: rescaled.totalEstimated,
          aiPreferences:
            updatedAiPreferences as unknown as Prisma.InputJsonValue,
        },
      });
    });

    const refreshed = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      include: DETAIL_INCLUDE,
    });
    if (!refreshed) {
      throw new NotFoundException(`Itinerary with id "${id}" not found`);
    }
    return projectItineraryDetail(refreshed, userId);
  }
}

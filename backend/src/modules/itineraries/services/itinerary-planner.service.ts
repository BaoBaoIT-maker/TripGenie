import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { BudgetLevel, Prisma, type TravelArea } from '@prisma/client';
import { AppLocale, DEFAULT_LOCALE } from '../../../common/i18n/locale.util';
import {
  classifyActivityRole,
  isLodgingCategory,
  selectBalancedCandidatePool,
} from '../../../common/utils/brand-key.util';
import { GeoCoord, computeCentroid } from '../../../common/utils/geo.util';
import { parseTimeOfDay } from '../../../common/utils/time-of-day.util';
import {
  ActivityRole,
  ITINERARY_PLANNING_CONFIG,
  computeCandidateLimit,
} from '../../../config/itinerary-planning.config';
import {
  UnitBudgetBreakdownInput,
  calculatePlaceEstimatedCost,
  scaleBudgetBreakdownForParty,
} from '../../../config/pricing.config';
import { PrismaService } from '../../../database/prisma.service';
import { TripWeatherResponse } from '../../weather/weather.constants';
import { WeatherService } from '../../weather/weather.service';
import {
  BudgetLevelEnum,
  GenerateItineraryDto,
  TransitModeEnum,
  UpdateItineraryDto,
  UpdateItineraryLodgingDto,
  UpdateTourBriefingDto,
  getTravelPaceSpec,
} from '../dto/generate-itinerary.dto';
import { GeminiPlannerService } from './gemini-planner.service';
import { ItineraryAccessService } from './itinerary-access.service';
import {
  BudgetBreakdown,
  DETAIL_INCLUDE,
  ItineraryActivity,
  ItineraryDay,
  ItineraryDayLodging,
  ItineraryDetail,
  ItineraryLodgingSuggestionItem,
  ItineraryLodgingSuggestionsResponse,
  ItineraryMemberSummary,
  MS_PER_DAY,
  PlannedDay,
  assembleBudgetBreakdown,
  computeBottomUpActivityCosts,
  computeDayDateIso,
  computeUnitLivingExpenses,
  projectItineraryDetail,
  resolveNightlyHotelRate,
} from './itinerary-budget.util';
import { ItineraryLodgingService } from './itinerary-lodging.service';
import { ItineraryManagementService } from './itinerary-management.service';
import { selectDefaultLodging } from './lodging-selector';
import {
  clusterPlacesByDay,
  isDiningCandidate,
  toCoord,
} from './route-optimizer/day-clustering';
import {
  optimizeDayRoute,
  resolveDayTimeWindow,
} from './route-optimizer/day-route-optimizer';
import { TransitService } from './transit.service';

export {
  BudgetBreakdown,
  ItineraryActivity,
  ItineraryDay,
  ItineraryDayLodging,
  ItineraryDetail,
  ItineraryLodgingSuggestionItem,
  ItineraryLodgingSuggestionsResponse,
  ItineraryMemberSummary,
  assembleBudgetBreakdown,
  computeBottomUpActivityCosts,
  resolveNightlyHotelRate,
};

@Injectable()
export class ItineraryPlannerService {
  private readonly lodgingService: ItineraryLodgingService;
  private readonly managementService: ItineraryManagementService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly transitService: TransitService,
    private readonly geminiPlanner: GeminiPlannerService,
    private readonly accessService: ItineraryAccessService,
    @Optional() private readonly weatherService?: WeatherService,
    @Optional() lodgingService?: ItineraryLodgingService,
    @Optional() managementService?: ItineraryManagementService,
  ) {
    // Allow isolated tests calling `new ItineraryPlannerService(prisma, transit, gemini, access, weather)` without DI container.
    this.lodgingService =
      lodgingService ??
      new ItineraryLodgingService(prisma, transitService, accessService);
    this.managementService =
      managementService ??
      new ItineraryManagementService(
        prisma,
        transitService,
        accessService,
        weatherService,
      );
  }

  /**
   * Main pipeline: User Input -> DB Places -> Gemini Planner -> Save to DB -> Output
   */
  async generateItinerary(
    dto: GenerateItineraryDto,
    creatorId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<ItineraryDetail> {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);

    if (endDate < startDate) {
      throw new BadRequestException(
        'Ngày kết thúc chuyến đi không thể trước ngày bắt đầu',
      );
    }

    const dayDiff = Math.round(
      (endDate.getTime() - startDate.getTime()) / MS_PER_DAY,
    );
    const totalDays = Math.max(1, dayDiff + 1);

    if (totalDays > ITINERARY_PLANNING_CONFIG.LIMITS.AI_MAX_TRIP_DAYS) {
      throw new BadRequestException(
        `Hệ thống hỗ trợ tạo lịch trình AI tối đa ${ITINERARY_PLANNING_CONFIG.LIMITS.AI_MAX_TRIP_DAYS} ngày`,
      );
    }

    // 1. Resolve Destination TravelArea & Geographic Coordinates
    let area: TravelArea | null = null;
    if (dto.destinationAreaId) {
      area = await this.prisma.travelArea.findUnique({
        where: { id: dto.destinationAreaId },
      });
    }
    if (!area) {
      area = await this.prisma.travelArea.findFirst({
        where: {
          OR: [
            { name: { contains: dto.destinationCity, mode: 'insensitive' } },
            { nameVi: { contains: dto.destinationCity, mode: 'insensitive' } },
            {
              slug: {
                contains: dto.destinationCity
                  .toLowerCase()
                  .replace(/\s+/g, '-'),
              },
            },
          ],
        },
      });
    }

    const destCoords =
      dto.destinationLat && dto.destinationLng
        ? { lat: dto.destinationLat, lng: dto.destinationLng, areaId: area?.id }
        : await this.transitService.resolveCityLocation(dto.destinationCity);

    if (!area && destCoords.areaId) {
      area = await this.prisma.travelArea.findUnique({
        where: { id: destCoords.areaId },
      });
    }

    // Critical Guard: A country-level area (e.g. areaId === 1, type === 'COUNTRY', or parentId === null)
    // is NOT a local destination area and must never be used to expand children across all 63 provinces!
    if (area && (area.id === 1 || area.type === 'COUNTRY' || !area.parentId)) {
      area = null;
    }

    const areaId = area?.id;
    const destLat = destCoords.lat;
    const destLng = destCoords.lng;

    // 2. Compute Physical Geographic Bounding Box (Source of Truth for local places)
    let bbox: {
      minLat: number;
      maxLat: number;
      minLng: number;
      maxLng: number;
    };
    if (
      area &&
      area.bboxMinLat !== null &&
      area.bboxMaxLat !== null &&
      area.bboxMinLng !== null &&
      area.bboxMaxLng !== null &&
      area.bboxMaxLat - area.bboxMinLat <
        ITINERARY_PLANNING_CONFIG.GEO.LOCAL_AREA_MAX_LAT_SPAN_DEG
    ) {
      bbox = {
        minLat: area.bboxMinLat,
        maxLat: area.bboxMaxLat,
        minLng: area.bboxMinLng,
        maxLng: area.bboxMaxLng,
      };
    } else {
      const GEO = ITINERARY_PLANNING_CONFIG.GEO;
      const deltaLat = GEO.FALLBACK_BBOX_RADIUS_KM / GEO.KM_PER_DEG_LAT;
      const deltaLng =
        GEO.FALLBACK_BBOX_RADIUS_KM /
        (GEO.KM_PER_DEG_LAT * Math.cos((destLat * Math.PI) / 180));
      bbox = {
        minLat: destLat - deltaLat,
        maxLat: destLat + deltaLat,
        minLng: destLng - deltaLng,
        maxLng: destLng + deltaLng,
      };
    }

    // 3. Fetch candidate Places strictly within the Bounding Box
    const areaIds = area
      ? [
          area.id,
          ...(
            await this.prisma.travelArea.findMany({
              where: { parentId: area.id },
              select: { id: true },
            })
          ).map((c) => c.id),
        ]
      : [];

    const paceSpec = getTravelPaceSpec(dto.pace);
    const { candidateLimit, queryLimit } = computeCandidateLimit(
      totalDays,
      paceSpec.maxStopsPerDay,
    );

    const candidateSelect = {
      id: true,
      name: true,
      address: true,
      latitude: true,
      longitude: true,
      priceLevel: true,
      priceRange: true,
      openingHours: true,
      ratingAvg: true,
      reviewCount: true,
      category: {
        select: { name: true, nameVi: true, slug: true },
      },
      tags: true,
    } satisfies Prisma.PlaceSelect;

    const candidateWhere: Prisma.PlaceWhereInput = {
      status: 'ACTIVE',
      deletedAt: null,
      latitude: { gte: bbox.minLat, lte: bbox.maxLat },
      longitude: { gte: bbox.minLng, lte: bbox.maxLng },
      ...(areaIds.length > 0 ? { areaId: { in: areaIds } } : {}),
      ...(dto.budgetLevel === BudgetLevelEnum.LOW
        ? { priceLevel: { in: [BudgetLevel.LOW, BudgetLevel.MEDIUM] } }
        : {}),
      category: {
        slug: {
          notIn: [
            ...ITINERARY_PLANNING_CONFIG.LODGING.CATEGORY_SLUGS,
            ...ITINERARY_PLANNING_CONFIG.LODGING.EXCLUDED_CATEGORY_SLUGS,
          ],
        },
      },
    };

    const [rawActivityPlaces, lodgingCandidates] = await Promise.all([
      this.prisma.place.findMany({
        where: candidateWhere,
        select: candidateSelect,
        orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
        take: queryLimit,
      }),
      totalDays > 1
        ? this.prisma.place.findMany({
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
            select: candidateSelect,
            orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
            take: ITINERARY_PLANNING_CONFIG.LIMITS.CANDIDATE_MAX,
          })
        : Promise.resolve([]),
    ]);

    // If activity candidate count is low, expand to all non-lodging places in the destination Bounding Box
    if (
      rawActivityPlaces.length <
      ITINERARY_PLANNING_CONFIG.LIMITS.BBOX_EXPAND_THRESHOLD
    ) {
      const bboxPlaces = await this.prisma.place.findMany({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          latitude: { gte: bbox.minLat, lte: bbox.maxLat },
          longitude: { gte: bbox.minLng, lte: bbox.maxLng },
        },
        select: candidateSelect,
        orderBy: [{ reviewCount: 'desc' }, { ratingAvg: 'desc' }],
        take: queryLimit,
      });

      const existingIds = new Set(rawActivityPlaces.map((p) => p.id));
      for (const p of bboxPlaces) {
        if (
          !existingIds.has(p.id) &&
          !isLodgingCategory(p.category, p.name)
        ) {
          rawActivityPlaces.push(p);
          existingIds.add(p.id);
        }
      }
    }

    // Stratified popularity ranking + brand deduplication + balanced role quotas
    const candidatePlaces = selectBalancedCandidatePool(
      rawActivityPlaces,
      candidateLimit,
    );

    // 3 & 4. Compute Intercity Transit, User Preferences, and Trip Weather in parallel
    const partySize = Math.max(
      1,
      Math.min(20, Math.trunc(dto.partySize ?? 1)),
    );

    const [intercityTransit, userPref, tripWeather] = await Promise.all([
      this.transitService.calculateIntercityTransit({
        originCity: dto.originCity,
        originLat: dto.originLat,
        originLng: dto.originLng,
        destCity: dto.destinationCity,
        destLat,
        destLng,
        transitMode: dto.transitMode,
        departDate: dto.startDate,
        returnDate: dto.endDate,
        locale,
      }),
      creatorId
        ? this.prisma.userPreference.findUnique({
            where: { userId: creatorId },
          })
        : Promise.resolve(null),
      this.weatherService
        ? this.weatherService.getTripWeather({
            lat: destLat,
            lng: destLng,
            destination: dto.destinationCity,
            startDate: dto.startDate,
            totalDays,
            locale,
          })
        : Promise.resolve(null),
    ]);

    const budgetLevel =
      dto.budgetLevel ||
      (userPref?.budgetLevel as unknown as BudgetLevelEnum) ||
      BudgetLevelEnum.MEDIUM;

    const travelStyles =
      dto.travelStyles && dto.travelStyles.length > 0
        ? dto.travelStyles
        : userPref?.travelStyle && userPref.travelStyle.length > 0
          ? userPref.travelStyle
          : ['CULTURE', 'FOOD'];

    const fallbackCoord: GeoCoord = { lat: destLat, lng: destLng };
    const candidateCentroid =
      computeCentroid(
        candidatePlaces.map((p) => toCoord(p, fallbackCoord)),
      ) ?? fallbackCoord;

    // 4b. Select default lodging (1 hotel for all nights when totalDays > 1)
    const selectedLodging =
      totalDays > 1
        ? selectDefaultLodging(lodgingCandidates, {
            budgetLevel,
            referenceCoord: candidateCentroid,
          })
        : null;
    const lodgingCoord: GeoCoord | null = selectedLodging
      ? toCoord(selectedLodging.place, fallbackCoord)
      : null;

    // 4c. Geographic clustering into K = totalDays pools ordered from lodgingCoord
    const dayClusters = clusterPlacesByDay({
      places: candidatePlaces,
      totalDays,
      maxStopsPerDay: paceSpec.maxStopsPerDay,
      fallbackCoord,
      anchorCoord: lodgingCoord ?? candidateCentroid,
    });

    const {
      accommodation: totalHotelCost,
      localTransit: totalLocalTransitCost,
    } = computeUnitLivingExpenses(
      totalDays,
      budgetLevel,
      dto.destinationCity,
      dto.intracityMode,
      selectedLodging?.place ?? null,
    );

    // 5. Build Compact Gemini Prompt with per-day pools
    const toPlannerPlace = (p: (typeof candidatePlaces)[number]) => ({
      id: p.id,
      name: p.name,
      cat: p.category?.nameVi || p.category?.name || 'Điểm tham quan',
      rating: p.ratingAvg,
      tags: p.tags?.slice(0, 2) || [],
      isDining: isDiningCandidate(p),
      role: classifyActivityRole(p),
    });

    const placesContext = candidatePlaces.map(toPlannerPlace);
    const dayPools = dayClusters.map((dc) => ({
      dayNumber: dc.dayNumber,
      places: dc.places.map(toPlannerPlace),
    }));

    const planJson = await this.geminiPlanner.plan({
      originCity: dto.originCity,
      destCity: dto.destinationCity,
      destLat,
      destLng,
      totalDays,
      partySize,
      budgetLevel,
      pace: paceSpec.value,
      travelStyles,
      dietaryRestrictions: userPref?.dietaryRestrictions || [],
      preferredCategories: userPref?.preferredCategories || [],
      customPrompt: dto.customPrompt,
      dailyWeather: tripWeather?.days,
      lodgingName: selectedLodging?.place.name ?? null,
      places: placesContext,
      dayPools,
      locale,
    });

    // 6. Validate LLM placeIds against day pools (placeId: null strictly banned) & optimize in-day route
    const days: PlannedDay[] = [];
    const globalPlaceMap = new Map(candidatePlaces.map((p) => [p.id, p]));
    const usedPlaceIds = new Set<string>();
    const optCfg = ITINERARY_PLANNING_CONFIG.ROUTE_OPTIMIZER;
    const mismatchThreshold = optCfg.PENALTIES.MEAL_MISMATCH_METERS;
    const forbiddenThreshold = optCfg.PENALTIES.FORBIDDEN_ROLE_METERS;

    for (let d = 1; d <= totalDays; d++) {
      const dayCluster = dayClusters[d - 1];
      const dayPool = dayCluster?.places ?? candidatePlaces;
      const dayPoolMap = new Map(dayPool.map((p) => [p.id, p]));

      const dayRaw = planJson.days?.find((item) => item.dayNumber === d) || {
        dayNumber: d,
        activities: [],
      };

      const rawActivities =
        dayRaw.activities && dayRaw.activities.length > 0
          ? dayRaw.activities
          : paceSpec.fallbackSlots.map((slot) => ({
              placeId: null as string | null,
              placeName: '',
              startTime: slot.start,
              endTime: slot.end,
              durationMinutes: slot.dur,
            }));

      const validatedActivities: Array<
        PlannedDay['activities'][number] & {
          openingHours?: unknown;
          activityRole?: ActivityRole;
        }
      > = [];

      for (const act of rawActivities) {
        const slotWindow = resolveDayTimeWindow(act.startTime);
        const rolePenalties = optCfg.SLOT_ROLE_PENALTIES[slotWindow];

        const llmCandidate =
          act.placeId && !usedPlaceIds.has(act.placeId)
            ? (dayPoolMap.get(act.placeId) ?? globalPlaceMap.get(act.placeId))
            : undefined;

        let resolvedPlace =
          llmCandidate &&
          rolePenalties[classifyActivityRole(llmCandidate)] < mismatchThreshold
            ? llmCandidate
            : undefined;

        if (!resolvedPlace) {
          const isCompatible = (
            p: (typeof candidatePlaces)[number],
            maxPen: number,
          ) =>
            !usedPlaceIds.has(p.id) &&
            rolePenalties[classifyActivityRole(p)] <= maxPen;

          resolvedPlace =
            dayPool.find((p) => isCompatible(p, 0)) ??
            dayPool.find((p) => isCompatible(p, mismatchThreshold - 1)) ??
            candidatePlaces.find((p) => isCompatible(p, 0)) ??
            candidatePlaces.find((p) =>
              isCompatible(p, mismatchThreshold - 1),
            ) ??
            (llmCandidate &&
            rolePenalties[classifyActivityRole(llmCandidate)] <
              forbiddenThreshold
              ? llmCandidate
              : undefined) ??
            dayPool.find((p) => isCompatible(p, forbiddenThreshold - 1)) ??
            candidatePlaces.find((p) =>
              isCompatible(p, forbiddenThreshold - 1),
            ) ??
            dayPool.find((p) => !usedPlaceIds.has(p.id)) ??
            candidatePlaces.find((p) => !usedPlaceIds.has(p.id));
        }

        if (!resolvedPlace) {
          continue;
        }
        usedPlaceIds.add(resolvedPlace.id);

        const placeCostInfo = calculatePlaceEstimatedCost({
          category: resolvedPlace.category,
          priceRange: resolvedPlace.priceRange,
          priceLevel: resolvedPlace.priceLevel || budgetLevel,
          placeName: resolvedPlace.name,
        });

        validatedActivities.push({
          placeId: resolvedPlace.id,
          placeName: resolvedPlace.name,
          startTime: act.startTime || '08:30',
          endTime: act.endTime || '10:30',
          durationMinutes: act.durationMinutes || 90,
          visitOrder: validatedActivities.length + 1,
          latitude: Number(resolvedPlace.latitude),
          longitude: Number(resolvedPlace.longitude),
          address: resolvedPlace.address,
          estimatedCost: placeCostInfo.cost,
          isDining: placeCostInfo.isDining,
          isFree: placeCostInfo.isFree,
          openingHours: resolvedPlace.openingHours,
          activityRole: classifyActivityRole(resolvedPlace),
        });
      }

      // 7. Exhaustive branch-and-bound route optimization anchored at lodging
      const dayDateIso = computeDayDateIso(startDate, d);
      const startAnchor = totalDays > 1 ? lodgingCoord : null;
      const endAnchor = d < totalDays ? lodgingCoord : null;
      const optimizedActivities = optimizeDayRoute({
        activities: validatedActivities,
        startAnchor,
        endAnchor,
        dayDate: dayDateIso,
      }).map(({ openingHours: _oh, activityRole: _ar, ...rest }) => rest);

      days.push({
        dayNumber: d,
        activities: optimizedActivities,
      });
    }

    // Bottom-Up calculation for Tickets and Food using shared pure aggregator
    const { food: bottomUpFood, tickets: bottomUpTickets } =
      computeBottomUpActivityCosts(
        days.flatMap((d) => d.activities),
        totalDays,
        budgetLevel,
        dto.destinationCity,
      );

    const baseBudgetBreakdown: UnitBudgetBreakdownInput = {
      transitRoundTrip: intercityTransit.estimatedPriceRoundTrip,
      accommodation: totalHotelCost,
      food: bottomUpFood,
      tickets: bottomUpTickets,
      localTransit: totalLocalTransitCost,
    };
    const budgetBreakdown = scaleBudgetBreakdownForParty(baseBudgetBreakdown, {
      partySize,
      intercityMode: intercityTransit.mode,
      intracityMode: dto.intracityMode,
    });
    const { totalEstimated } = budgetBreakdown;

    // 8. Persist to Database (Itinerary, ItineraryDestination & ItineraryLodging in an Atomic Transaction)
    if (!creatorId) {
      throw new UnauthorizedException(
        'Vui lòng đăng nhập để tạo lịch trình du lịch.',
      );
    }
    const effectiveCreatorId = creatorId;

    const savedItinerary = await this.prisma.$transaction(async (tx) => {
      const itin = await tx.itinerary.create({
        data: {
          creatorId: effectiveCreatorId,
          title:
            planJson.title ||
            `Hành trình khám phá ${dto.destinationCity} ${totalDays}N${Math.max(1, totalDays - 1)}Đ`,
          description:
            planJson.description ||
            `Lịch trình AI thiết kế tự động cho chuyến đi ${dto.destinationCity}`,
          destination: dto.destinationCity,
          areaId,
          startDate,
          endDate,
          totalBudget: totalEstimated,
          estimatedCost: totalEstimated,
          budgetLevel: budgetLevel,
          isAiGenerated: true,
          isPublic: false,
          totalPlaces: days.reduce((sum, d) => sum + d.activities.length, 0),
          partySize,
          aiPreferences: {
            originCity: dto.originCity,
            transitMode: intercityTransit.mode,
            intracityMode: dto.intracityMode,
            pace: paceSpec.value,
            travelStyles,
            dietaryRestrictions: userPref?.dietaryRestrictions || [],
            intercityTransit,
            baseBudgetBreakdown,
            budgetBreakdown,
            plannedDays: days,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      const destinationsToCreate: Prisma.ItineraryDestinationCreateManyInput[] =
        [];
      for (const day of days) {
        for (const act of day.activities) {
          if (act.placeId) {
            destinationsToCreate.push({
              itineraryId: itin.id,
              placeId: act.placeId,
              dayNumber: day.dayNumber,
              visitOrder: act.visitOrder,
              startTime: parseTimeOfDay(act.startTime),
              endTime: parseTimeOfDay(act.endTime),
              estimatedDurationMinutes: act.durationMinutes,
              estimatedCost:
                act.estimatedCost != null
                  ? new Prisma.Decimal(act.estimatedCost)
                  : null,
              notes: act.notes?.trim() || null,
            });
          }
        }
      }

      if (destinationsToCreate.length > 0) {
        await tx.itineraryDestination.createMany({
          data: destinationsToCreate,
        });
      }

      if (totalDays > 1 && selectedLodging) {
        const totalNights = totalDays - 1;
        const lodgingsToCreate: Prisma.ItineraryLodgingCreateManyInput[] =
          Array.from({ length: totalNights }, (_, idx) => ({
            itineraryId: itin.id,
            nightNumber: idx + 1,
            placeId: selectedLodging.place.id,
            isAutoSuggested: true,
          }));
        await tx.itineraryLodging.createMany({
          data: lodgingsToCreate,
        });
      }

      return itin;
    });

    return this.getById(savedItinerary.id, effectiveCreatorId);
  }

  /**
   * Shared ownership assertion for itinerary mutations & Copilot actions.
   */
  async assertItineraryOwnership(id: string, userId?: string): Promise<void> {
    if (!userId) {
      throw new UnauthorizedException(
        'Vui lòng đăng nhập để thực hiện thao tác này.',
      );
    }
    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, creatorId: true },
    });
    if (!row) {
      throw new NotFoundException(
        'Không tìm thấy lịch trình hoặc lịch trình đã bị xóa.',
      );
    }
    if (row.creatorId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền chỉnh sửa lịch trình của người khác.',
      );
    }
  }

  /**
   * Retrieve an itinerary in the same shape `generateItinerary` returns.
   */
  async getById(id: string, requesterId?: string): Promise<ItineraryDetail> {
    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      include: DETAIL_INCLUDE,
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
    return projectItineraryDetail(row, requesterId);
  }

  // ---------------------------------------------------------------------------
  // Delegated operations (preserving backward-compatible public API surface)
  // ---------------------------------------------------------------------------

  listItineraries(
    userId?: string,
    scope: 'OWNED' | 'JOINED' = 'OWNED',
  ): Promise<ItineraryDetail[]> {
    return this.managementService.listItineraries(userId, scope);
  }

  deleteItinerary(
    id: string,
    requesterId?: string,
  ): Promise<{ success: boolean; id: string }> {
    return this.managementService.deleteItinerary(id, requesterId);
  }

  bulkDeleteItineraries(
    ids: string[],
    requesterId?: string,
  ): Promise<{ success: boolean; count: number }> {
    return this.managementService.bulkDeleteItineraries(ids, requesterId);
  }

  cloneItinerary(id: string, userId?: string): Promise<ItineraryDetail> {
    return this.managementService.cloneItinerary(id, userId);
  }

  updateTransitMode(
    id: string,
    newTransitMode: TransitModeEnum,
    userId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<ItineraryDetail> {
    return this.managementService.updateTransitMode(
      id,
      newTransitMode,
      userId,
      locale,
    );
  }

  updateCoverPhoto(id: string, coverPhoto: string, userId?: string) {
    return this.managementService.updateCoverPhoto(id, coverPhoto, userId);
  }

  updateTourBriefing(
    id: string,
    dto: UpdateTourBriefingDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    return this.managementService.updateTourBriefing(id, dto, userId);
  }

  updateItineraryMeta(
    id: string,
    dto: UpdateItineraryDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    return this.managementService.updateItineraryMeta(id, dto, userId);
  }

  updatePartySize(
    id: string,
    rawPartySize: number,
    userId?: string,
  ): Promise<ItineraryDetail> {
    return this.managementService.updatePartySize(id, rawPartySize, userId);
  }

  getWeatherById(
    id: string,
    requesterId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<TripWeatherResponse> {
    return this.managementService.getWeatherById(id, requesterId, locale);
  }

  getLodgingSuggestions(
    id: string,
    query: { night?: number; budget?: string },
    requesterId?: string,
  ): Promise<ItineraryLodgingSuggestionsResponse> {
    return this.lodgingService.getLodgingSuggestions(id, query, requesterId);
  }

  updateLodging(
    id: string,
    dto: UpdateItineraryLodgingDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    return this.lodgingService.updateLodging(id, dto, userId);
  }
}

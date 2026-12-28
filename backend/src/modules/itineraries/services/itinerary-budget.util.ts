import { Prisma } from '@prisma/client';
import {
  PlaceTranslationFields,
  TranslationsMap,
  parsePlaceTranslations,
  parseTranslationsMap,
} from '../../../common/i18n/locale.util';
import { computeHaversineDistance } from '../../../common/utils/geo.util';
import { formatTimeOfDay } from '../../../common/utils/time-of-day.util';
import {
  PRICING_CONFIG,
  UnitBudgetBreakdownInput,
  calculatePlaceEstimatedCost,
  getDestinationTierMultiplier,
  scaleBudgetBreakdownForParty,
} from '../../../config/pricing.config';
import { IntracityModeEnum } from '../dto/generate-itinerary.dto';
import { evaluateOpeningStatus, OpeningStatus } from './opening-hours.util';
import { TourBriefing, redactTourBriefing } from './tour-briefing.util';
import {
  IntercityTransitResult,
  computeLocalTransfer,
  formatDuration,
  formatVndCurrency,
} from './transit.service';

export const MS_PER_DAY = 86_400_000;

/** One planned day while the plan is being assembled (before persistence). */
export interface PlannedDay {
  dayNumber: number;
  activities: Array<{
    placeId: string | null;
    placeName: string;
    startTime: string; // "HH:mm"
    endTime: string; // "HH:mm"
    durationMinutes: number;
    visitOrder: number;
    notes?: string;
    latitude?: number;
    longitude?: number;
    address?: string;
    estimatedCost?: number | null;
    isDining?: boolean;
    isFree?: boolean;
  }>;
}

export interface BudgetBreakdown {
  transitRoundTrip: number;
  accommodation: number;
  food: number;
  tickets: number;
  localTransit: number;
  totalEstimated: number;
  perPersonEstimated?: number;
  partySize?: number;
}

export interface ItineraryActivity {
  id?: string;
  placeId: string;
  placeName: string;
  placeTranslations?: Record<string, PlaceTranslationFields> | null;
  startTime: string | null; // "HH:mm"
  endTime: string | null;
  durationMinutes: number | null;
  visitOrder: number;
  notes: string | null;
  latitude: number;
  longitude: number;
  address: string | null;
  imageUrl: string | null;
  thumbnailUrl?: string | null;
  categoryName: string | null;
  categoryNameEn?: string | null;
  categoryTranslations?: TranslationsMap | null;
  distanceToNextKm: number | null; // straight-line to the next stop of the same day
  durationToNextMinutes?: number | null; // realistic travel duration to next stop
  travelModeToNext?: 'WALK' | 'BIKE' | 'CAR' | null;
  ratingAvg?: number | null;
  reviewCount?: number | null;
  priceLevel?: string | null;
  priceRange?: any;
  estimatedCost?: number | null;
  openingHours?: any;
  openingStatus?: OpeningStatus | null;
}

export interface ItineraryDayLodging {
  nightNumber: number;
  isCheckOutDay?: boolean;
  isAutoSuggested: boolean;
  placeId: string;
  name: string;
  translations?: Record<string, PlaceTranslationFields> | null;
  address: string | null;
  latitude: number;
  longitude: number;
  ratingAvg: number | null;
  reviewCount: number | null;
  priceLevel: string | null;
  priceRange: unknown;
  pricePerNight: number | null;
  imageUrl: string | null;
  distanceToFirstStopKm: number | null;
}

export interface ItineraryLodgingSuggestionItem {
  placeId: string;
  name: string;
  translations?: Record<string, PlaceTranslationFields> | null;
  address: string | null;
  latitude: number;
  longitude: number;
  ratingAvg: number | null;
  reviewCount: number | null;
  priceLevel: string | null;
  priceRange: unknown;
  pricePerNight: number | null;
  imageUrl: string | null;
  distanceKm: number;
  score: number;
}

export interface ItineraryLodgingSuggestionsResponse {
  nightNumber: number;
  totalNights: number;
  currentPlaceId: string | null;
  nearest: ItineraryLodgingSuggestionItem[];
  bestValue: ItineraryLodgingSuggestionItem[];
  topRated: ItineraryLodgingSuggestionItem[];
}

export interface ItineraryDay {
  dayNumber: number;
  lodging?: ItineraryDayLodging | null;
  activities: ItineraryActivity[];
}

export interface ItineraryMemberSummary {
  userId: string;
  fullName: string | null;
  avatarUrl: string | null;
  role: 'OWNER' | 'EDITOR' | 'VIEWER';
}

/** Single response contract of POST /itineraries/generate and GET /itineraries/:id. */
export interface ItineraryDetail {
  id: string;
  creatorId?: string;
  isPublic?: boolean;
  isOwner?: boolean;
  viewerRole?: 'OWNER' | 'EDITOR' | 'VIEWER' | null;
  canEdit?: boolean;
  canManageMembers?: boolean;
  updatedAt?: string;
  title: string;
  description: string | null;
  destination: string | null;
  areaName?: string | null;
  areaTranslations?: Record<string, string> | null;
  coverPhoto?: string | null;
  startDate: string | null; // YYYY-MM-DD
  endDate: string | null;
  totalDays: number;
  partySize?: number;
  pace?: string | null;
  budgetLevel: string;
  areaBounds?: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  } | null;
  intercityTransit: IntercityTransitResult | null;
  budgetBreakdown: BudgetBreakdown | null;
  tourBriefing?: TourBriefing | null;
  days: ItineraryDay[];
  members?: ItineraryMemberSummary[];
  memberCount?: number;
}

/** What we keep inside Itinerary.aiPreferences JSON. */
export interface StoredPlan {
  originCity?: string;
  destCity?: string;
  budgetLevel?: string;
  intracityMode?: string;
  coverPhoto?: string;
  coverImage?: string;
  intercityTransit: IntercityTransitResult;
  baseBudgetBreakdown?: UnitBudgetBreakdownInput;
  budgetBreakdown: BudgetBreakdown;
  pace?: string;
  plannedDays?: PlannedDay[];
  tourBriefing?: TourBriefing | null;
}

export interface CachedLodgingPlace {
  id: string;
  name: string;
  translations?: Record<string, PlaceTranslationFields> | null;
  address: string | null;
  latitude: number;
  longitude: number;
  ratingAvg: number | null;
  reviewCount: number | null;
  priceLevel: string | null;
  priceRange: unknown;
  category: {
    name: string | null;
    slug: string | null;
  } | null;
  imageUrl?: string | null;
}

export const DETAIL_INCLUDE = {
  area: {
    select: {
      id: true,
      name: true,
      translations: true,
      bboxMinLat: true,
      bboxMaxLat: true,
      bboxMinLng: true,
      bboxMaxLng: true,
    },
  },
  destinations: {
    orderBy: [
      { dayNumber: 'asc' },
      { startTime: 'asc' },
      { visitOrder: 'asc' },
    ],
    include: {
      place: {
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
          openingHours: true,
          category: {
            select: {
              name: true,
              translations: true,
              slug: true,
            },
          },
          images: {
            where: { status: 'APPROVED' },
            orderBy: [{ isPrimary: 'desc' }, { displayOrder: 'asc' }],
            take: 1,
            select: { imageUrl: true, thumbnailUrl: true },
          },
        },
      },
    },
  },
  lodgings: {
    orderBy: [{ nightNumber: 'asc' }],
    include: {
      place: {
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
          category: {
            select: {
              name: true,
              translations: true,
              slug: true,
            },
          },
          images: {
            where: { status: 'APPROVED' },
            orderBy: [{ isPrimary: 'desc' }, { displayOrder: 'asc' }],
            take: 1,
            select: { imageUrl: true, thumbnailUrl: true },
          },
        },
      },
    },
  },
  tripGroup: {
    select: {
      id: true,
      members: {
        select: {
          userId: true,
          role: true,
          user: {
            select: {
              id: true,
              fullName: true,
              avatarUrl: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.ItineraryInclude;

export type ItineraryRow = Prisma.ItineraryGetPayload<{
  include: typeof DETAIL_INCLUDE;
}>;

export type DestinationRow = ItineraryRow['destinations'][number];

/** aiPreferences is untyped JSON in the DB; accept only an object, fields are optional. */
export function readStoredPlan(json: Prisma.JsonValue): Partial<StoredPlan> {
  return json && typeof json === 'object' && !Array.isArray(json) ? json : {};
}

/**
 * Pure bottom-up cost aggregator for itinerary activities (tickets & food).
 * Shared between initial generation (`generate`) and live detail projection (`projectItineraryDetail`)
 * so adding, removing, or swapping activities automatically keeps `budgetBreakdown` accurate.
 */
export function computeBottomUpActivityCosts(
  items: Array<{ isDining?: boolean; estimatedCost?: number | null }>,
  totalDays: number,
  budgetLevel: string | null | undefined,
  destinationCity: string | null | undefined,
): { food: number; tickets: number } {
  const levelKey = (budgetLevel ||
    'MEDIUM') as keyof typeof PRICING_CONFIG.LIVING_EXPENSES.FOOD_PER_DAY;
  const dailyFood =
    PRICING_CONFIG.LIVING_EXPENSES.FOOD_PER_DAY[levelKey] ||
    PRICING_CONFIG.LIVING_EXPENSES.FOOD_PER_DAY.MEDIUM;
  const tierMultiplier = getDestinationTierMultiplier(destinationCity || '');

  let bottomUpTickets = 0;
  let bottomUpFood = 0;
  let diningCount = 0;

  for (const act of items) {
    if (act.isDining) {
      bottomUpFood += act.estimatedCost || 0;
      diningCount++;
    } else {
      bottomUpTickets += act.estimatedCost || 0;
    }
  }

  // Safety fallback for meals: If fewer than MEALS_PER_DAY meals/day are scheduled, add baseline for remaining meals
  const mealsPerDay = PRICING_CONFIG.LIVING_EXPENSES.MEALS_PER_DAY;
  const targetMeals = Math.max(1, totalDays) * mealsPerDay;
  if (diningCount < targetMeals) {
    const missingMeals = targetMeals - diningCount;
    const baselineMealCost = Math.round(
      (dailyFood / mealsPerDay) * tierMultiplier,
    );
    bottomUpFood += missingMeals * baselineMealCost;
  }

  return { food: bottomUpFood, tickets: bottomUpTickets };
}

export function assembleBudgetBreakdown(parts: {
  transitRoundTrip: number;
  accommodation: number;
  food: number;
  tickets: number;
  localTransit: number;
}): BudgetBreakdown {
  const transitRoundTrip = parts.transitRoundTrip || 0;
  const accommodation = parts.accommodation || 0;
  const food = parts.food || 0;
  const tickets = parts.tickets || 0;
  const localTransit = parts.localTransit || 0;
  return {
    transitRoundTrip,
    accommodation,
    food,
    tickets,
    localTransit,
    totalEstimated:
      transitRoundTrip + accommodation + food + tickets + localTransit,
  };
}

export function computeDayDateIso(
  startDate: Date | null | undefined,
  dayNumber: number,
): string | null {
  if (!startDate) return null;
  const target = new Date(startDate.getTime() + (dayNumber - 1) * MS_PER_DAY);
  return target.toISOString().slice(0, 10);
}

/** Trip length = max(calendar span, highest scheduled day, 1). Single source for detail, weather and budget flows. */
export function computeTotalDays(
  startDate: Date | null | undefined,
  endDate: Date | null | undefined,
  scheduledDayNumbers: Iterable<number>,
): number {
  const spanDays =
    startDate && endDate
      ? Math.round((endDate.getTime() - startDate.getTime()) / MS_PER_DAY) + 1
      : 0;
  return Math.max(spanDays, ...scheduledDayNumbers, 1);
}

/** Single source of per-stop cost classification (dining vs ticket) used by detail view and budget updates. */
export function toLiveCostItem(
  dest: DestinationRow,
  budgetLevel: string | null,
): { isDining: boolean; estimatedCost: number } {
  const placeCostInfo = calculatePlaceEstimatedCost({
    category: dest.place.category,
    priceRange: dest.place.priceRange,
    priceLevel: dest.place.priceLevel || budgetLevel,
    placeName: dest.place.name,
  });
  return {
    isDining: placeCostInfo.isDining,
    estimatedCost:
      dest.estimatedCost != null
        ? Number(dest.estimatedCost)
        : placeCostInfo.cost,
  };
}

/** Same trip length as `projectItineraryDetail`, derived from a loaded row (scheduled stops or stored plan fallback). */
export function computeRowTotalDays(
  row: ItineraryRow,
  stored: Partial<StoredPlan>,
): number {
  const scheduled =
    row.destinations.length > 0 ? row.destinations : (stored.plannedDays ?? []);
  return computeTotalDays(
    row.startDate,
    row.endDate,
    scheduled.map((d) => d.dayNumber),
  );
}

export function resolveNightlyHotelRate(params: {
  lodgingPlace?: { priceRange?: unknown } | null;
  budgetLevel?: string | null;
  destinationCity?: string | null;
}): number {
  const range = (
    params.lodgingPlace?.priceRange &&
    typeof params.lodgingPlace.priceRange === 'object'
      ? params.lodgingPlace.priceRange
      : null
  ) as { min?: number | string | null } | null;
  const minPrice = range?.min != null ? Number(range.min) : NaN;
  if (Number.isFinite(minPrice) && minPrice > 0) {
    return Math.round(minPrice);
  }
  const levelKey = (params.budgetLevel ||
    'MEDIUM') as keyof typeof PRICING_CONFIG.LIVING_EXPENSES.HOTEL_PER_NIGHT;
  const dailyHotel =
    PRICING_CONFIG.LIVING_EXPENSES.HOTEL_PER_NIGHT[levelKey] ||
    PRICING_CONFIG.LIVING_EXPENSES.HOTEL_PER_NIGHT.MEDIUM;
  const tierMultiplier = getDestinationTierMultiplier(
    params.destinationCity || '',
  );
  return Math.round(dailyHotel * tierMultiplier);
}

export function computeUnitLivingExpenses(
  totalDays: number,
  budgetLevel?: string | null,
  destinationCity?: string | null,
  intracityMode?: string | null,
  lodgingPlace?: { priceRange?: any } | null,
): { accommodation: number; localTransit: number } {
  const nights = Math.max(1, totalDays - 1);
  const tierMultiplier = getDestinationTierMultiplier(destinationCity || '');
  const nightlyRate = resolveNightlyHotelRate({
    lodgingPlace,
    budgetLevel,
    destinationCity,
  });
  const accommodation = Math.round(nightlyRate * nights);

  let dailyLocalTransit =
    PRICING_CONFIG.INTRACITY.MOTORBIKE_RENTAL_PER_DAY +
    PRICING_CONFIG.INTRACITY.DAILY_MOTORBIKE_GAS_ALLOWANCE;
  const dailyKm = PRICING_CONFIG.INTRACITY.AVG_DAILY_KM;
  if (intracityMode === IntracityModeEnum.TAXI_CAR) {
    dailyLocalTransit = dailyKm * PRICING_CONFIG.INTRACITY.TAXI_CAR_PER_KM;
  } else if (intracityMode === IntracityModeEnum.GRAB_BIKE) {
    dailyLocalTransit = dailyKm * PRICING_CONFIG.INTRACITY.GRAB_BIKE_PER_KM;
  }
  const localTransit = Math.round(
    dailyLocalTransit * totalDays * tierMultiplier,
  );

  return { accommodation, localTransit };
}

export function computeScaledPartyBudget(params: {
  stored: Partial<StoredPlan>;
  liveCostItems: Array<{ isDining?: boolean; estimatedCost?: number | null }>;
  totalDays: number;
  budgetLevel?: string | null;
  destination?: string | null;
  partySize?: number | null;
  currentRowPartySize?: number | null;
  overrideTransitRoundTrip?: number;
  overrideIntercityMode?: string | null;
}): {
  unitBase: UnitBudgetBreakdownInput;
  scaled: BudgetBreakdown;
} {
  const currentParty =
    params.currentRowPartySize ?? PRICING_CONFIG.PARTY_SCALING.MIN_PARTY_SIZE;
  // Legacy rows have baseBudgetBreakdown unset & partySize === 1, so stored.budgetBreakdown is 1-unit base.
  const baseSource =
    params.stored.baseBudgetBreakdown ??
    (currentParty === 1 ? params.stored.budgetBreakdown : undefined);
  const fallbackLiving = baseSource
    ? null
    : computeUnitLivingExpenses(
        params.totalDays,
        params.budgetLevel,
        params.destination,
        params.stored.intracityMode,
      );
  const activityCosts =
    params.liveCostItems.length > 0
      ? computeBottomUpActivityCosts(
          params.liveCostItems,
          params.totalDays,
          params.budgetLevel,
          params.destination,
        )
      : null;

  const unitBase: UnitBudgetBreakdownInput = {
    transitRoundTrip:
      params.overrideTransitRoundTrip ??
      baseSource?.transitRoundTrip ??
      params.stored.intercityTransit?.estimatedPriceRoundTrip ??
      0,
    accommodation:
      baseSource?.accommodation ?? fallbackLiving?.accommodation ?? 0,
    food: activityCosts?.food ?? baseSource?.food ?? 0,
    tickets: activityCosts?.tickets ?? baseSource?.tickets ?? 0,
    localTransit: baseSource?.localTransit ?? fallbackLiving?.localTransit ?? 0,
  };

  const scaled = scaleBudgetBreakdownForParty(unitBase, {
    partySize: params.partySize ?? currentParty,
    intercityMode:
      params.overrideIntercityMode ?? params.stored.intercityTransit?.mode,
    intracityMode: params.stored.intracityMode,
  });

  return { unitBase, scaled };
}

/**
 * Calculates realistic travel duration and mode between stops within a day in Vietnam cities.
 * - Under 0.8 km: Walking (4.5 km/h)
 * - Above 0.8 km: Motorbike (~25 km/h) or Car (~22 km/h) with 1.25x road detour factor + traffic buffer.
 */
export function computeIntracityTransit(
  distanceKm: number | null,
  intracityMode?: string | null,
): {
  durationMinutes: number | null;
  travelMode: 'WALK' | 'BIKE' | 'CAR' | null;
} {
  if (distanceKm == null || distanceKm <= 0) {
    return { durationMinutes: null, travelMode: null };
  }
  const IC = PRICING_CONFIG.INTRACITY;
  if (distanceKm <= IC.WALK_THRESHOLD_KM) {
    return {
      durationMinutes: Math.max(
        IC.MIN_WALK_MINUTES,
        Math.round((distanceKm / IC.WALK_SPEED_KMH) * 60),
      ),
      travelMode: 'WALK',
    };
  }
  const roadKm = distanceKm * IC.ROAD_DETOUR_FACTOR;
  if (intracityMode === 'TAXI_CAR') {
    return {
      durationMinutes: Math.max(
        IC.MIN_CAR_MINUTES,
        Math.round((roadKm / IC.CAR_SPEED_KMH) * 60) +
          IC.CAR_TRAFFIC_BUFFER_MINUTES,
      ),
      travelMode: 'CAR',
    };
  }
  return {
    durationMinutes: Math.max(
      IC.MIN_BIKE_MINUTES,
      Math.round((roadKm / IC.BIKE_SPEED_KMH) * 60) +
        IC.BIKE_TRAFFIC_BUFFER_MINUTES,
    ),
    travelMode: 'BIKE',
  };
}

/**
 * Normalizes legacy stored intercityTransit snapshots so older DB itineraries
 * display accurate destination names and local transfer steps without re-generating.
 */
export function normalizeStoredTransit(
  transit: IntercityTransitResult | null | undefined,
  destination: string | null,
): IntercityTransitResult | null {
  if (!transit) return null;
  const cleanDest = destination?.trim() || transit.destName;

  // Legacy snapshots stored the airport/station hub name inside destName
  const isHubNameInDest =
    transit.destHub?.name &&
    transit.destName === transit.destHub.name &&
    cleanDest !== transit.destHub.name;
  const normalizedDestName = isHubNameInDest ? cleanDest : transit.destName;

  let routeSteps = transit.details?.routeSteps
    ? [...transit.details.routeSteps]
    : [];
  if (routeSteps.length === 0 && transit.mode === 'FLIGHT') {
    const hubName = transit.destHub?.name || `Sân bay đi ${cleanDest}`;
    const { transferKm, transferMinutes } = computeLocalTransfer(
      transit.destHub?.distanceKm,
    );
    const durM =
      transit.durationMinutes || PRICING_CONFIG.INTERCITY.FLIGHT.MINUTES_SHORT;
    routeSteps = [
      `Chặng bay chính: Khởi hành từ ${transit.originHub?.name || transit.originName} ──> ${hubName} (~${formatDuration(durM, true)}, ~${formatVndCurrency(transit.estimatedPriceOneWay || 0)}/vé)`,
      `Trung chuyển sân bay về trung tâm: Xe trung chuyển / Taxi từ ${hubName} về trung tâm ${cleanDest} (~${transferKm}km, ~${transferMinutes} phút)`,
    ];
  }

  return {
    ...transit,
    destName: normalizedDestName,
    details: {
      ...transit.details,
      routeSteps,
    },
  };
}

/** Projects a loaded Prisma ItineraryRow into the public ItineraryDetail DTO shape. */
export function projectItineraryDetail(
  row: ItineraryRow,
  requesterId?: string,
): ItineraryDetail {
  const stored = readStoredPlan(row.aiPreferences);
  const byDay = new Map<number, ItineraryActivity[]>();
  const rows = row.destinations;
  const liveCostItems: Array<{ isDining: boolean; estimatedCost: number }> = [];

  rows.forEach((dest, i) => {
    const next = rows[i + 1];
    const sameDayNext = next && next.dayNumber === dest.dayNumber ? next : null;
    const distanceToNextKm = sameDayNext
      ? Math.round(
          computeHaversineDistance(
            dest.place.latitude,
            dest.place.longitude,
            sameDayNext.place.latitude,
            sameDayNext.place.longitude,
          ) * 10,
        ) / 10
      : null;

    const transitInfo = computeIntracityTransit(
      distanceToNextKm,
      stored.intracityMode,
    );
    const image = dest.place.images[0];
    const costItem = toLiveCostItem(dest, row.budgetLevel);
    const resolvedCost = costItem.estimatedCost;
    liveCostItems.push(costItem);

    const startTimeStr = formatTimeOfDay(dest.startTime);
    const dayDate = computeDayDateIso(row.startDate, dest.dayNumber);
    const list = byDay.get(dest.dayNumber) ?? [];
    list.push({
      id: dest.id,
      placeId: dest.place.id,
      placeName: dest.place.name,
      placeTranslations: parsePlaceTranslations(
        (dest.place as { translations?: unknown }).translations,
      ),
      startTime: startTimeStr,
      endTime: formatTimeOfDay(dest.endTime),
      durationMinutes: dest.estimatedDurationMinutes,
      visitOrder: list.length + 1,
      notes: dest.notes,
      latitude: dest.place.latitude,
      longitude: dest.place.longitude,
      address: dest.place.address,
      imageUrl: image?.imageUrl ?? image?.thumbnailUrl ?? null,
      thumbnailUrl: image?.thumbnailUrl ?? null,
      categoryName: dest.place.category?.name ?? null,
      categoryTranslations: parseTranslationsMap(
        (dest.place.category as { translations?: unknown } | null)
          ?.translations,
      ),
      distanceToNextKm,
      durationToNextMinutes: transitInfo.durationMinutes,
      travelModeToNext: transitInfo.travelMode,
      ratingAvg:
        dest.place.ratingAvg != null && Number(dest.place.ratingAvg) > 0
          ? Number(dest.place.ratingAvg)
          : null,
      reviewCount:
        dest.place.reviewCount != null && Number(dest.place.reviewCount) > 0
          ? Number(dest.place.reviewCount)
          : null,
      priceLevel: dest.place.priceLevel ?? 'MEDIUM',
      priceRange: dest.place.priceRange ?? null,
      estimatedCost: resolvedCost,
      openingHours: dest.place.openingHours ?? null,
      openingStatus: evaluateOpeningStatus(
        dest.place.openingHours,
        dayDate,
        startTimeStr,
      ),
    });
    byDay.set(dest.dayNumber, list);
  });

  // If destination has 0 DB places, restore from stored.plannedDays
  if (
    byDay.size === 0 &&
    stored.plannedDays &&
    Array.isArray(stored.plannedDays)
  ) {
    for (const pd of stored.plannedDays) {
      const acts: ItineraryActivity[] = (pd.activities || []).map(
        (a, idx, arr) => {
          const nextAct = arr[idx + 1];
          let distanceToNextKm: number | null = null;
          if (
            nextAct &&
            a.latitude &&
            a.longitude &&
            nextAct.latitude &&
            nextAct.longitude
          ) {
            distanceToNextKm =
              Math.round(
                computeHaversineDistance(
                  a.latitude,
                  a.longitude,
                  nextAct.latitude,
                  nextAct.longitude,
                ) * 10,
              ) / 10;
          }
          const transitInfo = computeIntracityTransit(
            distanceToNextKm,
            stored.intracityMode,
          );

          return {
            placeId: a.placeId || `p-${pd.dayNumber}-${idx + 1}`,
            placeName: a.placeName,
            startTime: a.startTime || '08:30',
            endTime: a.endTime || '10:30',
            durationMinutes: a.durationMinutes || 90,
            visitOrder: a.visitOrder || idx + 1,
            notes: a.notes || null,
            latitude: a.latitude || 16.0544,
            longitude: a.longitude || 108.2022,
            address: a.address || null,
            imageUrl: null,
            thumbnailUrl: null,
            categoryName: 'Điểm tham quan',
            distanceToNextKm,
            durationToNextMinutes: transitInfo.durationMinutes,
            travelModeToNext: transitInfo.travelMode,
            ratingAvg: null,
            reviewCount: null,
            estimatedCost: a.estimatedCost ?? null,
            openingStatus: null,
          };
        },
      );
      byDay.set(pd.dayNumber, acts);
    }
  }

  const totalDays = computeTotalDays(row.startDate, row.endDate, byDay.keys());

  const lodgingRows = row.lodgings ?? [];
  const lodgingByNight = new Map(lodgingRows.map((l) => [l.nightNumber, l]));

  const days: ItineraryDay[] = Array.from({ length: totalDays }, (_, i) => {
    const dayNumber = i + 1;
    const dayActivities = byDay.get(dayNumber) ?? [];
    const isCheckOutDay = totalDays > 1 && dayNumber === totalDays;
    const targetNight = isCheckOutDay ? totalDays - 1 : dayNumber;
    const lodgingRow =
      totalDays > 1 ? lodgingByNight.get(targetNight) : undefined;

    let lodging: ItineraryDayLodging | null = null;
    if (lodgingRow && lodgingRow.place) {
      const lp = lodgingRow.place;
      const firstStop = dayActivities[0];
      const distanceToFirstStopKm =
        firstStop &&
        Number.isFinite(Number(lp.latitude)) &&
        Number.isFinite(Number(lp.longitude)) &&
        Number.isFinite(Number(firstStop.latitude)) &&
        Number.isFinite(Number(firstStop.longitude))
          ? Math.round(
              computeHaversineDistance(
                Number(lp.latitude),
                Number(lp.longitude),
                Number(firstStop.latitude),
                Number(firstStop.longitude),
              ) * 10,
            ) / 10
          : null;
      const img = lp.images?.[0];
      const pricePerNight = resolveNightlyHotelRate({
        lodgingPlace: lp,
        budgetLevel: row.budgetLevel,
        destinationCity: row.destination,
      });

      lodging = {
        nightNumber: lodgingRow.nightNumber,
        isCheckOutDay,
        isAutoSuggested: Boolean(lodgingRow.isAutoSuggested),
        placeId: lp.id,
        name: lp.name,
        translations: parsePlaceTranslations(
          (lp as { translations?: unknown }).translations,
        ),
        address: lp.address ?? null,
        latitude: Number(lp.latitude),
        longitude: Number(lp.longitude),
        ratingAvg:
          lp.ratingAvg != null && Number(lp.ratingAvg) > 0
            ? Number(lp.ratingAvg)
            : null,
        reviewCount:
          lp.reviewCount != null && Number(lp.reviewCount) > 0
            ? Number(lp.reviewCount)
            : null,
        priceLevel: lp.priceLevel ?? null,
        priceRange: lp.priceRange ?? null,
        pricePerNight,
        imageUrl: img?.imageUrl ?? img?.thumbnailUrl ?? null,
        distanceToFirstStopKm,
      };
    }

    return {
      dayNumber,
      lodging,
      activities: dayActivities,
    };
  });

  const isOwner = Boolean(requesterId && row.creatorId === requesterId);
  const memberRole = requesterId
    ? row.tripGroup?.members.find((m) => m.userId === requesterId)?.role
    : null;
  const isTripMember = Boolean(memberRole);
  const viewerRole: 'OWNER' | 'EDITOR' | 'VIEWER' | null = isOwner
    ? 'OWNER'
    : memberRole === 'EDITOR'
      ? 'EDITOR'
      : memberRole === 'VIEWER'
        ? 'VIEWER'
        : null;
  const canEdit = isOwner || memberRole === 'EDITOR';
  const canManageMembers = isOwner;

  const mappedMembers: ItineraryMemberSummary[] = (
    row.tripGroup?.members || []
  ).map(
    (m: {
      userId: string;
      user?: { fullName?: string | null; avatarUrl?: string | null } | null;
      role: ItineraryMemberSummary['role'];
    }) => ({
      userId: m.userId,
      fullName: m.user?.fullName ?? null,
      avatarUrl: m.user?.avatarUrl ?? null,
      role: m.role,
    }),
  );
  const memberCount = mappedMembers.length > 0 ? mappedMembers.length : 1;
  const partySize =
    row.partySize ?? PRICING_CONFIG.PARTY_SCALING.MIN_PARTY_SIZE;

  const hasBudgetData = Boolean(
    stored.baseBudgetBreakdown ||
    stored.budgetBreakdown ||
    liveCostItems.length > 0,
  );
  const liveBudgetBreakdown: BudgetBreakdown | null = hasBudgetData
    ? computeScaledPartyBudget({
        stored,
        liveCostItems,
        totalDays,
        budgetLevel: row.budgetLevel,
        destination: row.destination,
        partySize,
        currentRowPartySize: partySize,
      }).scaled
    : null;

  const areaBounds =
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
      : null;

  return {
    id: row.id,
    creatorId: row.creatorId,
    isPublic: row.isPublic,
    isOwner,
    viewerRole,
    canEdit,
    canManageMembers,
    updatedAt: row.updatedAt
      ? row.updatedAt.toISOString()
      : new Date().toISOString(),
    title: row.title,
    description: row.description,
    destination: row.destination,
    areaName: row.area?.name ?? null,
    areaTranslations: parseTranslationsMap(row.area?.translations),
    coverPhoto: stored.coverPhoto || stored.coverImage || null,
    startDate: row.startDate?.toISOString().slice(0, 10) ?? null,
    endDate: row.endDate?.toISOString().slice(0, 10) ?? null,
    totalDays,
    partySize,
    pace: stored.pace ?? null,
    budgetLevel: row.budgetLevel ?? 'MEDIUM',
    areaBounds,
    intercityTransit: normalizeStoredTransit(
      stored.intercityTransit,
      row.destination,
    ),
    budgetBreakdown: liveBudgetBreakdown,
    tourBriefing: redactTourBriefing(
      stored.tourBriefing,
      isOwner || isTripMember,
    ),
    members: mappedMembers,
    memberCount,
    days,
  };
}

/**
 * Pricing & Transit Configuration for TripGenie
 * Consolidates all travel cost benchmarks, fuel rates, transit tariffs, and safety thresholds in one place.
 * Follows AGENTS.md rule: Zero hardcoded magic numbers in business logic.
 */

import { normalizeVietnamese } from '../common/utils/string.util';
import { DEFAULT_LOCALE, type AppLocale } from '../common/i18n/locale.util';
import { t } from '../common/i18n/t.util';

export const PRICING_CONFIG = {
  // 1. Fuel & Highway Tolls
  FUEL: {
    GAS_PRICE_PER_LITER: 23_000, // Current gasoline RON95/E5 benchmark (VNĐ)
    MOTORBIKE_CONSUMPTION_PER_100KM: 2.2, // Motorbike consumption: 2.2 liters / 100km
    CAR_CONSUMPTION_PER_100KM: 7.5, // Sedan/SUV consumption: 7.5 liters / 100km
    HIGHWAY_TOLL_PER_KM: 1_100, // Average highway BOT toll in Vietnam: ~1,100 VNĐ / km
  },

  // 2. Intercity Transit Rates (Road)
  INTERCITY: {
    SLEEPER_BUS_PER_KM: 950, // Standard sleeper bus tariff: ~950 VNĐ / km
    LIMOUSINE_BUS_PER_KM: 1_400, // VIP Limousine bus tariff: ~1,400 VNĐ / km
    TRAIN_PER_KM: 850, // Train soft-seat/sleeper average: ~850 VNĐ / km
    ROAD_DETOUR_FACTOR: 1.35, // Crow-fly -> road distance multiplier for VN highways
    HIGHWAY_SHARE: 0.6, // Share of a car trip on tolled expressway
    AUTO_FLIGHT_MIN_KM: 450, // No mode chosen: farther than this defaults to FLIGHT
    FLIGHT: {
      BASE_AIRPORT_FEE: 650_000, // Fixed airport handling, passenger security, takeoff/landing overhead (VNĐ)
      RATE_PER_KM: 950, // Variable cruising flight tariff per air distance km (VNĐ / km)
      CRUISE_SPEED_KMH: 750, // Airbus A320/A321 average commercial cruise speed (km/h)
      TAXI_TAKEOFF_MINUTES: 30, // Runway taxiing, climb & descent buffer time (minutes)
      MIN_FLIGHT_MINUTES: 45, // Minimum commercial flight schedule duration (minutes)
      LONG_HAUL_KM: 800, // Above this road distance: long-haul fare/duration
      ONE_WAY_SHORT: 1_400_000, // Benchmark baseline for short route (<800km)
      ONE_WAY_LONG: 1_700_000, // Benchmark baseline for long route (>=800km)
      MINUTES_SHORT: 80,
      MINUTES_LONG: 120,
      BUDGET_MULTIPLIERS: {
        LOW: 0.8, // Budget eco / promo / carry-on only (~80% base)
        MEDIUM: 1.0, // Standard economy with checked luggage (100% base)
        HIGH: 1.7, // Flexible premium economy / early booking VNA (~170% base)
        LUXURY: 2.8, // Business class / peak flexibility (~280% base)
      },
      PEAK_MULTIPLIERS: {
        TET_PEAK: 1.6, // Lunar New Year peak window (+60%)
        SUMMER_PEAK: 1.25, // Summer peak vacation (June - July, +25%)
        WEEKEND_PEAK: 1.15, // Friday evening & Sunday peak (+15%)
        LAST_MINUTE_SURCHARGE: 1.3, // Booking within 3 days of departure (+30%)
        EARLY_BIRD_DISCOUNT: 0.9, // Booking > 30 days in advance (-10%)
      },
    },
    AVG_SPEED_KMH: {
      SLEEPER_BUS: 50,
      PERSONAL_MOTORBIKE: 40,
      PERSONAL_CAR: 65,
      TRAIN: 55,
    },
    TRANSFER: {
      BUS_PER_KM: 1_200, // Connecting shuttle/bus fare: ~1,200 VNĐ / km
      FERRY_ONE_WAY_PASSENGER: 320_000, // Superdong / Phu Quoc Express speedboat one-way ticket (VNĐ)
      FERRY_ONE_WAY_MOTORBIKE: 280_000, // Thanh Thoi ferry passenger + motorbike ticket (VNĐ)
      FERRY_MINUTES: 140, // Speedboat crossing time: ~2h20m
      MOTORBIKE_FERRY_MINUTES: 180, // Ferry crossing with motorbike: ~3h
      ISLAND_PORT_DISTANCE_KM: 45, // Typical mainland port to island sea crossing distance (km)
      ISLAND_MAINLAND_BUS_FARE: 180_000, // Connecting coach fare from railway/airport hub to ferry port (VNĐ)
      ISLAND_MAINLAND_BUS_MINUTES: 240, // Connecting coach duration to mainland ferry port (minutes)
      LOCAL_HUB_MAX_DISTANCE_KM: 45, // Satellite hub radius considered local transfer (e.g., DAD -> Hoi An ~28km)
      ISLAND_DIRECT_HUB_MAX_KM: 25, // Max distance for an airport located on the island itself (PQC, VCS)
      MIN_FLIGHT_DISTANCE_KM: 150, // Minimum road distance for commercial flights before road fallback
      DEFAULT_AIRPORT_TRANSFER_KM: 12, // Fallback distance from airport to city center (km)
      DEFAULT_RAIL_TRANSFER_KM: 80, // Fallback distance from regional train station to mountain/coastal town (km)
      MIN_TRAIN_DISTANCE_KM: 100, // Minimum mainline railway distance (km)
      TRAIN_ISLAND_LAND_RATIO: 0.65, // Share of total island route covered by mainline rail before port transfer
      OVERNIGHT_BUS_MIN_MINUTES: 360, // Duration threshold (>6h) to recommend overnight sleeper bus
      MIN_LOCAL_TRANSFER_KM: 4, // Minimum distance from urban airport/station to downtown hotel (km)
      LOCAL_TRANSFER_MINS_PER_KM: 1.3, // Minutes per km for local airport/station shuttle into center
      MIN_LOCAL_TRANSFER_MINUTES: 15, // Minimum local transfer time including pickup (minutes)
      REGIONAL_TRANSFER_MINS_PER_KM: 1.35, // Minutes per km for inter-provincial connecting limousine/bus
    },
    CARRIERS: {
      FLIGHT_DIRECT: 'Vietnam Airlines, Vietjet Air, Bamboo Airways',
      FLIGHT_LIMOUSINE: 'Vietnam Airlines, Vietjet Air + Limousine nối chặng',
      FLIGHT_FERRY: 'Vietnam Airlines, Vietjet Air + Tàu cao tốc biển đảo',
      LIMOUSINE_DIRECT: 'Xe Limousine VIP / Taxi hợp đồng trọn gói',
      TRAIN: 'Đường sắt Việt Nam (Tàu SE / Thống Nhất)',
      SLEEPER_BUS: 'Phương Trang (FUTA), Thành Bưởi, Limousine liên tỉnh',
    },
  },

  // 3. Intracity Transit Rates (Inside Destination City)
  INTRACITY: {
    AVG_DAILY_KM: 35, // Typical sightseeing mileage per day (GrabBike/Taxi billing)
    TICKETS_PER_DAY: 120_000, // Attraction tickets estimate per day (VNĐ)
    MOTORBIKE_RENTAL_PER_DAY: 130_000, // Motorbike daily rental fee: 130,000 VNĐ / day
    DAILY_MOTORBIKE_GAS_ALLOWANCE: 40_000, // Daily city touring fuel allowance: ~40,000 VNĐ / day
    GRAB_BIKE_PER_KM: 6_500, // Tech motorbike taxi (GrabBike/Be): ~6,500 VNĐ / km
    TAXI_CAR_PER_KM: 14_000, // 4-seat taxi / GrabCar: ~14,000 VNĐ / km
    WALK_THRESHOLD_KM: 0.8, // Max distance for walking between stops (km)
    WALK_SPEED_KMH: 4.5, // Average walking speed (km/h)
    BIKE_SPEED_KMH: 25, // Average urban motorbike speed (km/h)
    CAR_SPEED_KMH: 22, // Average urban car/taxi speed (km/h)
    ROAD_DETOUR_FACTOR: 1.25, // Urban street detour multiplier over straight-line distance
    MIN_WALK_MINUTES: 2, // Minimum walking duration between adjacent stops
    MIN_BIKE_MINUTES: 3, // Minimum motorbike duration between stops
    MIN_CAR_MINUTES: 4, // Minimum car/taxi duration between stops
    BIKE_TRAFFIC_BUFFER_MINUTES: 2, // Urban intersection buffer for motorbike
    CAR_TRAFFIC_BUFFER_MINUTES: 3, // Urban intersection & pickup buffer for car/taxi
  },

  // 4. Default Daily Living Expenses by Budget Level
  LIVING_EXPENSES: {
    MEALS_PER_DAY: 3,
    FOOD_PER_DAY: {
      LOW: 120_000, // 3 budget meals (street food, pho, banh mi)
      MEDIUM: 280_000, // Good local specialties & comfortable dining
      HIGH: 700_000, // Seafood feasts, fine dining, upscale cafes
      LUXURY: 1_500_000,
    },
    HOTEL_PER_NIGHT: {
      LOW: 250_000, // Hostels, budget homestays, dorms
      MEDIUM: 650_000, // 3-star boutique hotels, cozy homestays
      HIGH: 1_800_000, // 4-5 star resorts & luxury hotels
      LUXURY: 4_500_000,
    },
  },
  PARTY_SCALING: {
    MIN_PARTY_SIZE: 1,
    MAX_PARTY_SIZE: 20, // Aligned with TripGroup.maxMembers default
    HOTEL_GUESTS_PER_ROOM: 2,
    CAR_PASSENGERS: 4,
    MOTORBIKE_RIDERS: 2,
    GRAB_BIKE_RIDERS: 1,
  },
  PLACE_COST_ESTIMATES: {
    DEFAULT_PRICE_LEVEL: 'MEDIUM',
    DINING_FALLBACK_BY_LEVEL: {
      LOW: 45_000,
      MEDIUM: 85_000,
      HIGH: 250_000,
      LUXURY: 600_000,
    },
    TICKET_FALLBACK_BY_LEVEL: {
      LOW: 30_000,
      MEDIUM: 60_000,
      HIGH: 180_000,
      LUXURY: 450_000,
    },
    DINING_CATEGORY_SLUGS: ['nha-hang', 'ca-phe', 'an-vat', 'bar'],
    DINING_CATEGORY_KEYWORDS: ['ẩm thực', 'nhà hàng', 'cà phê', 'quán ăn'],
    DINING_NAME_KEYWORDS: ['quán', 'phở', 'bún', 'cơm'],
    FREE_PUBLIC_CATEGORY_SLUGS: ['thien-nhien', 'cho-sieu-thi'],
    FREE_PUBLIC_CATEGORY_KEYWORDS: ['thiên nhiên', 'biển', 'chợ'],
    FREE_PUBLIC_NAME_KEYWORDS: [
      'công viên',
      'hồ ',
      'bãi biển',
      'cầu ',
      'phố đi bộ',
    ],
  },

  // 5. Road Transit Safety Thresholds
  SAFETY_THRESHOLDS: {
    MOTORBIKE_MAX_DISTANCE_KM: 350, // Distance > 350km triggers safety warning for motorbikes
    CAR_MAX_CONTINUOUS_KM: 600, // Distance > 600km triggers fatigue/driver-swap notice
  },

  // 6. Regional Destination Tiers & Cost Multipliers
  DESTINATION_TIERS: {
    TIER_1_CITIES: [
      'hồ chí minh',
      'ho chi minh',
      'sài gòn',
      'sai gon',
      'hà nội',
      'ha noi',
      'phú quốc',
      'phu quoc',
      'côn đảo',
      'con dao',
    ],
    TIER_1_MULTIPLIER: 1.25,
    TIER_2_MULTIPLIER: 1.0,
    TIER_3_CITIES: [
      'cần thơ',
      'can tho',
      'quy nhơn',
      'quy nhon',
      'bình định',
      'phú yên',
      'tuy hòa',
      'ninh bình',
      'hà giang',
      'măng đen',
      'đồng tháp',
      'bến tre',
      'an giang',
      'châu đốc',
      'sóc trăng',
      'bạc liêu',
      'cà mau',
      'trà vinh',
      'tây ninh',
      'kon tum',
      'gia lai',
      'đắk lắk',
      'dak lak',
      'buôn ma thuột',
    ],
    TIER_3_MULTIPLIER: 0.8,
  },

  // 7. System Fallbacks, Island Identifiers & External Deep-Link Templates
  DEFAULTS: {
    FALLBACK_COORDS: { lat: 10.765, lng: 106.695 },
    ORIGIN_CITY: 'TP. Hồ Chí Minh',
    DEST_CITY: 'Đà Nẵng',
    ORIGIN_AIRPORT_CODE: 'SGN',
    MAINLAND_AIRPORT_CODE: 'DAD',
    ISLAND_AIRPORT_CODE: 'PQC',
    FERRY_PORT_NAME: 'Bến cảng tàu cao tốc đất liền',
  },
  ISLAND_KEYWORDS: [
    'phu quoc',
    'con dao',
    'cat ba',
    'ly son',
    'phu quy',
    'cu lao cham',
    'co to',
    'nam du',
    'binh ba',
    'binh hung',
  ],
  DEEP_LINKS: {
    GOOGLE_FLIGHTS_BASE:
      process.env.GOOGLE_FLIGHTS_BASE_URL ||
      'https://www.google.com/travel/flights',
    GOOGLE_MAPS_DIR_BASE:
      process.env.GOOGLE_MAPS_DIR_BASE_URL ||
      'https://www.google.com/maps/dir/?api=1',
    VEXERE_BUS_BASE:
      process.env.VEXERE_BUS_BASE_URL || 'https://vexere.com/vi-VN/ve-xe-khach',
    VEXERE_TRAIN_URL:
      process.env.VEXERE_TRAIN_URL || 'https://vexere.com/vi-VN/ve-tau-hoa',
    DSVN_URL: process.env.DSVN_URL || 'https://dsvn.vn',
  },
};

export function buildGoogleFlightsUrl(params: {
  originCode: string;
  destCode: string;
  departDate: string;
  returnDate?: string;
}): string {
  const { originCode, destCode, departDate, returnDate } = params;
  const query = `Flights to ${destCode} from ${originCode} on ${departDate}${returnDate ? ` through ${returnDate}` : ''}`;
  return `${PRICING_CONFIG.DEEP_LINKS.GOOGLE_FLIGHTS_BASE}?q=${encodeURIComponent(query)}`;
}

export function buildGoogleMapsDirUrl(params: {
  origin: string;
  destination: string;
  travelMode: 'driving' | 'two-wheeler' | 'transit' | 'walking';
}): string {
  const { origin, destination, travelMode } = params;
  return `${PRICING_CONFIG.DEEP_LINKS.GOOGLE_MAPS_DIR_BASE}&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=${travelMode}`;
}

export interface VexereBusPartner {
  slug: string;
  externalId: string;
  aliases: readonly string[];
}

export const VEXERE_BUS_PARTNERS: readonly VexereBusPartner[] = [
  {
    slug: 'sai-gon',
    externalId: '129',
    aliases: [
      'sai gon',
      'tp. ho chi minh',
      'ho chi minh',
      'ho chi minh city',
      'hcmc',
      'tphcm',
      'sg',
    ],
  },
  {
    slug: 'ha-noi',
    externalId: '124',
    aliases: ['ha noi', 'hanoi', 'hn', 'thu do'],
  },
  { slug: 'da-nang', externalId: '115', aliases: ['da nang', 'dn'] },
  { slug: 'da-lat', externalId: '137', aliases: ['da lat', 'lam dong'] },
  { slug: 'nha-trang', externalId: '139', aliases: ['nha trang', 'khanh hoa'] },
  { slug: 'vung-tau', externalId: '16', aliases: ['vung tau', 'ba ria'] },
  { slug: 'can-tho', externalId: '113', aliases: ['can tho'] },
  {
    slug: 'thua-thien-hue',
    externalId: '158',
    aliases: ['hue', 'thua thien hue'],
  },
  {
    slug: 'kien-giang',
    externalId: '138',
    aliases: ['phu quoc', 'kien giang', 'rach gia', 'ha tien'],
  },
  {
    slug: 'quang-nam',
    externalId: '147',
    aliases: ['hoi an', 'quang nam', 'tam ky'],
  },
  { slug: 'binh-dinh', externalId: '18', aliases: ['quy nhon', 'binh dinh'] },
  {
    slug: 'binh-thuan',
    externalId: '19',
    aliases: ['phan thiet', 'mui ne', 'binh thuan'],
  },
  {
    slug: 'dak-lak',
    externalId: '120',
    aliases: ['buon ma thuot', 'dak lak', 'bmt'],
  },
  { slug: 'lao-cai', externalId: '140', aliases: ['sa pa', 'sapa', 'lao cai'] },
  { slug: 'ninh-binh', externalId: '143', aliases: ['ninh binh', 'trang an'] },
  {
    slug: 'quang-binh',
    externalId: '146',
    aliases: ['dong hoi', 'quang binh', 'phong nha'],
  },
  { slug: 'hai-phong', externalId: '127', aliases: ['hai phong', 'cat ba'] },
  { slug: 'quang-ninh', externalId: '148', aliases: ['ha long', 'quang ninh'] },
  { slug: 'ca-mau', externalId: '112', aliases: ['ca mau'] },
  { slug: 'ha-tinh', externalId: '125', aliases: ['ha tinh'] },
  { slug: 'thanh-hoa', externalId: '157', aliases: ['thanh hoa', 'sam son'] },
  {
    slug: 'nghe-an',
    externalId: '142',
    aliases: ['vinh', 'nghe an', 'cua lo'],
  },
];

function normalizePartnerTerm(term: string): string {
  return normalizeVietnamese(term)
    .replace(/đ/g, 'd')
    .replace(
      /^(ga|ben tau|ben xe|cang|san bay|trung tam|tp\.?|thanh pho|tinh|huyen|quan|dao)\s+/i,
      '',
    )
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveVexereBusPartner(
  cityName?: string | null,
): VexereBusPartner | null {
  if (!cityName) return null;
  const cleaned = normalizePartnerTerm(cityName);
  if (!cleaned) return null;

  for (const partner of VEXERE_BUS_PARTNERS) {
    const slugWords = partner.slug.replace(/-/g, ' ');
    if (cleaned === slugWords || partner.aliases.includes(cleaned)) {
      return partner;
    }
  }

  for (const partner of VEXERE_BUS_PARTNERS) {
    for (const alias of partner.aliases) {
      if (!alias.includes(' ') && alias !== 'sapa') continue;
      if (
        new RegExp(`(?:^|[^a-z0-9])${escapeRegex(alias)}(?:$|[^a-z0-9])`).test(
          cleaned,
        )
      ) {
        return partner;
      }
    }
  }

  return null;
}

export function buildVexereBusUrl(params?: {
  fromSlug?: string;
  toSlug?: string;
  fromExternalId?: string;
  toExternalId?: string;
  departDateVn?: string;
}): string {
  const base = PRICING_CONFIG.DEEP_LINKS.VEXERE_BUS_BASE;
  if (
    params?.fromSlug &&
    params?.toSlug &&
    params?.fromExternalId &&
    params?.toExternalId
  ) {
    return `${base}-tu-${params.fromSlug}-di-${params.toSlug}-${params.fromExternalId}t${params.toExternalId}1.html?date=${params.departDateVn || ''}`;
  }
  return base;
}

/**
 * Resolves destination cost multiplier based on city tier.
 * Tier 1 (Metros/Islands): 1.25x
 * Tier 2 (Standard Tourism Hubs: Da Nang, Da Lat, Nha Trang, etc.): 1.0x
 * Tier 3 (Budget / Rural / Eco): 0.8x
 */
export function getDestinationTierMultiplier(cityName?: string | null): number {
  if (!cityName) return PRICING_CONFIG.DESTINATION_TIERS.TIER_2_MULTIPLIER;
  const normalized = cityName
    .toLowerCase()
    .replace(/^(tp\.|thành phố|tỉnh|huyện|quận)\s*/i, '')
    .trim();

  for (const city of PRICING_CONFIG.DESTINATION_TIERS.TIER_1_CITIES) {
    if (normalized.includes(city))
      return PRICING_CONFIG.DESTINATION_TIERS.TIER_1_MULTIPLIER;
  }
  for (const city of PRICING_CONFIG.DESTINATION_TIERS.TIER_3_CITIES) {
    if (normalized.includes(city))
      return PRICING_CONFIG.DESTINATION_TIERS.TIER_3_MULTIPLIER;
  }
  return PRICING_CONFIG.DESTINATION_TIERS.TIER_2_MULTIPLIER;
}

export interface PlaceCostEstimate {
  cost: number;
  isFree: boolean;
  isDining: boolean;
}

/**
 * Computes realistic estimated cost for a stop bottom-up from database scraped data.
 * - Attractions: if min === 0 -> 0 (Free admission). If min > 0 -> min (adult base ticket).
 * - Dining/Cafe: median of scraped menu range (min + max) / 2.
 */
export function calculatePlaceEstimatedCost(params: {
  category?: {
    name?: string | null;
    slug?: string | null;
  } | null;
  priceRange?: unknown;
  priceLevel?: string | null;
  placeName?: string | null;
}): PlaceCostEstimate {
  const cfg = PRICING_CONFIG.PLACE_COST_ESTIMATES;
  const catSlug = params.category?.slug?.toLowerCase() || '';
  const catName = (params.category?.name || '').toLowerCase();
  const placeName = (params.placeName || '').toLowerCase();
  const levelKey = (
    params.priceLevel || cfg.DEFAULT_PRICE_LEVEL
  ).toUpperCase() as keyof typeof cfg.DINING_FALLBACK_BY_LEVEL;

  const isDining =
    cfg.DINING_CATEGORY_SLUGS.some((s) => catSlug.includes(s)) ||
    cfg.DINING_CATEGORY_KEYWORDS.some((kw) => catName.includes(kw)) ||
    cfg.DINING_NAME_KEYWORDS.some((kw) => placeName.includes(kw));

  const range = (
    params.priceRange && typeof params.priceRange === 'object'
      ? params.priceRange
      : null
  ) as { min?: number | string | null; max?: number | string | null } | null;
  const min = range?.min != null ? Number(range.min) : null;
  const max = range?.max != null ? Number(range.max) : null;

  if (isDining) {
    let cost = 0;
    if (min != null && max != null && min > 0 && max > 0) {
      cost = Math.round((min + max) / 2);
    } else if (min != null && min > 0) {
      cost = min;
    } else if (max != null && max > 0) {
      cost = max;
    } else {
      cost =
        cfg.DINING_FALLBACK_BY_LEVEL[levelKey] ??
        cfg.DINING_FALLBACK_BY_LEVEL.MEDIUM;
    }
    return { cost, isFree: false, isDining: true };
  }

  // Attractions & Sightseeing
  const isNaturalOrPublic =
    cfg.FREE_PUBLIC_CATEGORY_SLUGS.some((s) => catSlug.includes(s)) ||
    cfg.FREE_PUBLIC_CATEGORY_KEYWORDS.some((kw) => catName.includes(kw)) ||
    cfg.FREE_PUBLIC_NAME_KEYWORDS.some((kw) => placeName.includes(kw));

  if (min === 0 || (min == null && isNaturalOrPublic)) {
    return { cost: 0, isFree: true, isDining: false };
  }

  if (min != null && min > 0) {
    return { cost: min, isFree: false, isDining: false };
  }

  const ticketCost =
    cfg.TICKET_FALLBACK_BY_LEVEL[levelKey] ??
    cfg.TICKET_FALLBACK_BY_LEVEL.MEDIUM;

  return { cost: ticketCost, isFree: false, isDining: false };
}

/**
 * Deterministic Safety Guard for long-distance travel.
 * Rule-based check: 0 tokens, 0ms, 100% reliable.
 */
export interface SafetyAdvisory {
  level: 'WARNING' | 'INFO';
  title: string;
  message: string;
}

export function checkTransitSafety(
  transitMode: string,
  distanceKm: number,
  locale: AppLocale = DEFAULT_LOCALE,
): SafetyAdvisory | null {
  if (
    (transitMode === 'PERSONAL_MOTORBIKE' || transitMode === 'MOTORBIKE') &&
    distanceKm > PRICING_CONFIG.SAFETY_THRESHOLDS.MOTORBIKE_MAX_DISTANCE_KM
  ) {
    return {
      level: 'WARNING',
      title: t(locale, 'transit.safety.motorbikeTitle'),
      message: t(locale, 'transit.safety.motorbikeMessage', {
        km: Math.round(distanceKm),
      }),
    };
  }

  if (
    (transitMode === 'PERSONAL_CAR' || transitMode === 'CAR') &&
    distanceKm > PRICING_CONFIG.SAFETY_THRESHOLDS.CAR_MAX_CONTINUOUS_KM
  ) {
    return {
      level: 'INFO',
      title: t(locale, 'transit.safety.carTitle'),
      message: t(locale, 'transit.safety.carMessage', {
        km: Math.round(distanceKm),
      }),
    };
  }

  return null;
}

export interface FlightPricingParams {
  airDistanceKm: number;
  budgetLevel?: string;
  departDate?: string;
}

export interface FlightPricingResult {
  baseFare: number;
  finalFare: number;
  flightDurationMinutes: number;
  multipliers: {
    budget: number;
    season: number;
    dayOfWeek: number;
    advance: number;
  };
}

/**
 * Computes flight duration in minutes based on great-circle air distance:
 * 30 mins (taxiing + climb + descent) + (airDistanceKm / 750 km/h * 60).
 */
export function calculateFlightDuration(airDistanceKm: number): number {
  const F = PRICING_CONFIG.INTERCITY.FLIGHT;
  const cruiseMinutes = Math.round((airDistanceKm / F.CRUISE_SPEED_KMH) * 60);
  return Math.max(F.MIN_FLIGHT_MINUTES, F.TAXI_TAKEOFF_MINUTES + cruiseMinutes);
}

/**
 * Computes flight fare based on continuous air distance affine function:
 * Base = Fixed airport overhead + (airDistanceKm * Rate per km).
 * Then applies contextual multipliers: Budget Tier, Seasonality (Tet/Summer), Day of week, and Advance Purchase.
 */
export function calculateFlightFare(
  params: FlightPricingParams,
): FlightPricingResult {
  const F = PRICING_CONFIG.INTERCITY.FLIGHT;
  const airDist = Math.max(1, params.airDistanceKm);
  const baseFare = Math.round(F.BASE_AIRPORT_FEE + airDist * F.RATE_PER_KM);
  const flightDurationMinutes = calculateFlightDuration(airDist);

  // 1. Budget Level Multiplier
  const levelKey = (params.budgetLevel || 'MEDIUM').toUpperCase();
  const budgetMultiplier =
    F.BUDGET_MULTIPLIERS[levelKey as keyof typeof F.BUDGET_MULTIPLIERS] ?? 1.0;

  // 2. Date-based Contextual Multipliers
  let seasonMultiplier = 1.0;
  let dayOfWeekMultiplier = 1.0;
  let advanceMultiplier = 1.0;

  if (params.departDate) {
    const d = new Date(params.departDate);
    if (!isNaN(d.getTime())) {
      const month = d.getMonth() + 1; // 1-12
      const day = d.getDate();
      const dayOfWeek = d.getDay(); // 0 is Sunday, 5 is Friday

      // Tet Lunar New Year window (mid-Jan to late-Feb)
      if ((month === 1 && day >= 15) || (month === 2 && day <= 20)) {
        seasonMultiplier = F.PEAK_MULTIPLIERS.TET_PEAK;
      } else if (month === 6 || month === 7) {
        // Summer high-season (June - July)
        seasonMultiplier = F.PEAK_MULTIPLIERS.SUMMER_PEAK;
      }

      // Weekend peak: Friday (5) or Sunday (0)
      if (dayOfWeek === 0 || dayOfWeek === 5) {
        dayOfWeekMultiplier = F.PEAK_MULTIPLIERS.WEEKEND_PEAK;
      }

      // Advance purchase lead time (days until departure)
      const now = new Date();
      const diffMs = d.getTime() - now.getTime();
      const leadTimeDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
      if (leadTimeDays >= 0 && leadTimeDays <= 3) {
        advanceMultiplier = F.PEAK_MULTIPLIERS.LAST_MINUTE_SURCHARGE;
      } else if (leadTimeDays > 30) {
        advanceMultiplier = F.PEAK_MULTIPLIERS.EARLY_BIRD_DISCOUNT;
      }
    }
  }

  const rawTotal =
    baseFare *
    budgetMultiplier *
    seasonMultiplier *
    dayOfWeekMultiplier *
    advanceMultiplier;
  // Round to nearest 10,000 VNĐ for realistic airline pricing representation
  const finalFare = Math.round(rawTotal / 10_000) * 10_000;

  return {
    baseFare,
    finalFare,
    flightDurationMinutes,
    multipliers: {
      budget: budgetMultiplier,
      season: seasonMultiplier,
      dayOfWeek: dayOfWeekMultiplier,
      advance: advanceMultiplier,
    },
  };
}

export interface UnitBudgetBreakdownInput {
  transitRoundTrip: number;
  accommodation: number;
  food: number;
  tickets: number;
  localTransit: number;
}

export interface ScaledBudgetBreakdownResult extends UnitBudgetBreakdownInput {
  totalEstimated: number;
  perPersonEstimated: number;
  partySize: number;
}

/**
 * Scales 1-person / 1-unit baseline travel expenses by partySize:
 * - food & tickets & public intercity tickets (flight/bus/train): scale 1:1 per traveler
 * - accommodation: scaled per shared room (HOTEL_GUESTS_PER_ROOM = 2)
 * - self-drive / intracity vehicles: scaled per vehicle capacity
 */
export function scaleBudgetBreakdownForParty(
  unitBase: UnitBudgetBreakdownInput,
  params: {
    partySize?: number | null;
    intercityMode?: string | null;
    intracityMode?: string | null;
  },
): ScaledBudgetBreakdownResult {
  const S = PRICING_CONFIG.PARTY_SCALING;
  const partySize = Math.max(
    S.MIN_PARTY_SIZE,
    Math.min(
      S.MAX_PARTY_SIZE,
      Math.trunc(params.partySize || S.MIN_PARTY_SIZE),
    ),
  );

  const intercityMode = (params.intercityMode || '').toUpperCase();
  const transitMultiplier =
    intercityMode === 'PERSONAL_CAR'
      ? Math.ceil(partySize / S.CAR_PASSENGERS)
      : intercityMode === 'PERSONAL_MOTORBIKE'
        ? Math.ceil(partySize / S.MOTORBIKE_RIDERS)
        : partySize;

  const intracityMode = (params.intracityMode || '').toUpperCase();
  const localTransitMultiplier =
    intracityMode === 'TAXI_CAR'
      ? Math.ceil(partySize / S.CAR_PASSENGERS)
      : intracityMode === 'GRAB_BIKE'
        ? Math.ceil(partySize / S.GRAB_BIKE_RIDERS)
        : Math.ceil(partySize / S.MOTORBIKE_RIDERS);

  const roomCount = Math.ceil(partySize / S.HOTEL_GUESTS_PER_ROOM);

  const transitRoundTrip = Math.round(
    (unitBase.transitRoundTrip || 0) * transitMultiplier,
  );
  const accommodation = Math.round((unitBase.accommodation || 0) * roomCount);
  const food = Math.round((unitBase.food || 0) * partySize);
  const tickets = Math.round((unitBase.tickets || 0) * partySize);
  const localTransit = Math.round(
    (unitBase.localTransit || 0) * localTransitMultiplier,
  );
  const totalEstimated =
    transitRoundTrip + accommodation + food + tickets + localTransit;
  const perPersonEstimated = Math.round(totalEstimated / partySize);

  return {
    transitRoundTrip,
    accommodation,
    food,
    tickets,
    localTransit,
    totalEstimated,
    perPersonEstimated,
    partySize,
  };
}

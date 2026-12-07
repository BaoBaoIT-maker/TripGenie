import { distance, point } from "@turf/turf";
import type { AppLocale } from "@/i18n";
import {
  GEOMETRIC_ROUTE_DETOUR_FACTOR,
  MAX_NEARBY_PROXIMITY_KM,
  MIN_ROUTE_DISTANCE_KM,
  OSRM_BASE_URL,
  OSRM_REQUEST_TIMEOUT_MS,
  ROUTE_ORIGIN_FALLBACK_OFFSET_DEG,
  ROUTE_STOP_ID_AREA_CENTER,
  ROUTE_STOP_ID_USER_LOCATION,
  URBAN_AVERAGE_SPEED_KMH,
  USER_LOCATION_STOP_LABEL,
} from "@/features/map/map-config";

export type RouteVehicleMode = "motorcycle" | "driving" | "walking";

export interface Coordinate {
  latitude: number;
  longitude: number;
}

export interface RouteWaypoint {
  id: string;
  name: string;
  coordinate: Coordinate;
}

export interface RouteResult {
  distanceKm: number;
  durationMinutes: number;
  geometry: GeoJSON.LineString;
  mode: RouteVehicleMode;
  origin: Coordinate;
  destination: Coordinate;
  waypoints?: Coordinate[];
  legs?: Array<{ distanceKm: number; durationMinutes: number }>;
  fallback?: boolean;
}

export interface VehicleModeConfig {
  id: RouteVehicleMode;
  label: string;
  iconClass: string;
  osrmProfile: string;
  averageSpeedKmH: number;
  googleMapsMode: string;
}

export const VEHICLE_MODES: Record<RouteVehicleMode, VehicleModeConfig> = {
  motorcycle: {
    id: "motorcycle",
    label: "Xe máy",
    iconClass: "fa-solid fa-motorcycle",
    osrmProfile: "bike", // Tận dụng ngõ hẹp, lối tắt, tránh cao tốc cấm xe máy
    averageSpeedKmH: URBAN_AVERAGE_SPEED_KMH.motorcycle,
    googleMapsMode: "two_wheeler",
  },
  driving: {
    id: "driving",
    label: "Ô tô",
    iconClass: "fa-solid fa-car",
    osrmProfile: "driving", // Tuân thủ đường 1 chiều, cấm ô tô
    averageSpeedKmH: URBAN_AVERAGE_SPEED_KMH.driving,
    googleMapsMode: "driving",
  },
  walking: {
    id: "walking",
    label: "Đi bộ",
    iconClass: "fa-solid fa-person-walking",
    osrmProfile: "foot", // Lối đi bộ, công viên, bậc thang
    averageSpeedKmH: URBAN_AVERAGE_SPEED_KMH.walking,
    googleMapsMode: "walking",
  },
};

/**
 * Tính khoảng cách đường chim bay tức thì bằng Turf.js (0ms)
 */
export function calculateDirectDistanceKm(coord1: Coordinate, coord2: Coordinate): number {
  if (
    !coord1 ||
    !coord2 ||
    isNaN(coord1.latitude) ||
    isNaN(coord1.longitude) ||
    isNaN(coord2.latitude) ||
    isNaN(coord2.longitude)
  ) {
    return 0;
  }
  const from = point([coord1.longitude, coord1.latitude]);
  const to = point([coord2.longitude, coord2.latitude]);
  return distance(from, to, { units: "kilometers" });
}

/**
 * Định dạng cự ly hiển thị (ví dụ: "850 m" hoặc "3,2 km" / "3.2 km")
 */
export function formatDistanceKm(value: number, locale: AppLocale = "vi"): string {
  if (value < 1) {
    return `${Math.round(value * 1000)} m`;
  }
  const intlLocale = locale === "en" ? "en-US" : "vi-VN";
  return `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(value)} km`;
}

/**
 * Định dạng thời gian di chuyển (ví dụ: "8 phút" / "8 min" hoặc "1 giờ 15 phút" / "1h 15m")
 */
export function formatDurationMinutes(minutes: number, locale: AppLocale = "vi"): string {
  const rounded = Math.max(1, Math.round(minutes));
  if (locale === "en") {
    if (rounded < 60) {
      return `${rounded} min`;
    }
    const hours = Math.floor(rounded / 60);
    const remainingMinutes = rounded % 60;
    if (remainingMinutes === 0) {
      return `${hours} hr`;
    }
    return `${hours}h ${remainingMinutes}m`;
  }
  if (rounded < 60) {
    return `${rounded} phút`;
  }
  const hours = Math.floor(rounded / 60);
  const remainingMinutes = rounded % 60;
  if (remainingMinutes === 0) {
    return `${hours} giờ`;
  }
  return `${hours} giờ ${remainingMinutes} phút`;
}

/**
 * Tính toán thời gian thực tế phù hợp với từng phương tiện tại Việt Nam
 */
export function computeRealisticDurationMinutes(
  distanceKm: number,
  mode: RouteVehicleMode = "motorcycle"
): number {
  if (distanceKm <= 0) return 0;
  const speedKmH = VEHICLE_MODES[mode]?.averageSpeedKmH ?? URBAN_AVERAGE_SPEED_KMH.motorcycle;
  return (distanceKm / speedKmH) * 60;
}

/**
 * Lấy ước tính thời gian cho tất cả phương tiện cùng lúc (để hiển thị dưới icon như Google Maps)
 */
export function getAllModesEstimates(
  distanceKm: number,
  locale: AppLocale = "vi"
): Record<
  RouteVehicleMode,
  { distanceKm: number; durationMinutes: number; durationText: string }
> {
  return {
    motorcycle: {
      distanceKm,
      durationMinutes: computeRealisticDurationMinutes(distanceKm, "motorcycle"),
      durationText: formatDurationMinutes(computeRealisticDurationMinutes(distanceKm, "motorcycle"), locale),
    },
    driving: {
      distanceKm,
      durationMinutes: computeRealisticDurationMinutes(distanceKm, "driving"),
      durationText: formatDurationMinutes(computeRealisticDurationMinutes(distanceKm, "driving"), locale),
    },
    walking: {
      distanceKm,
      durationMinutes: computeRealisticDurationMinutes(distanceKm, "walking"),
      durationText: formatDurationMinutes(computeRealisticDurationMinutes(distanceKm, "walking"), locale),
    },
  };
}

/**
 * Ước tính thời gian di chuyển theo khoảng cách và phương tiện
 */
export function estimateDurationMinutes(
  distanceKm: number,
  mode: RouteVehicleMode = "motorcycle"
): number {
  return computeRealisticDurationMinutes(distanceKm, mode);
}

/**
 * In-memory LRU route cache + in-flight deduplication to prevent redundant OSRM
 * requests when switching between day tabs or loading multi-day routes concurrently.
 */
const routeCache = new Map<string, RouteResult>();
const inFlightRoutes = new Map<string, Promise<RouteResult>>();
const MAX_ROUTE_CACHE_SIZE = 100;

function setBoundedRouteCache(key: string, value: RouteResult): void {
  if (routeCache.size >= MAX_ROUTE_CACHE_SIZE) {
    const oldestKey = routeCache.keys().next().value;
    if (oldestKey) routeCache.delete(oldestKey);
  }
  routeCache.set(key, value);
}

/**
 * Gọi API OSRM để lấy tuyến đường nhiều chặng (GeoJSON) theo phương tiện
 */
export async function fetchMultiStopRoute(
  points: Coordinate[],
  mode: RouteVehicleMode = "motorcycle"
): Promise<RouteResult> {
  if (!points || points.length < 2) {
    throw new Error("Tuyến đường cần ít nhất 2 điểm tọa độ");
  }

  const config = VEHICLE_MODES[mode] || VEHICLE_MODES.motorcycle;
  const profile = config.osrmProfile;

  // Format: /route/v1/{profile}/{lng1},{lat1};{lng2},{lat2};{lng3},{lat3}...
  const coordsString = points
    .map((p) => `${p.longitude},${p.latitude}`)
    .join(";");

  const cacheKey = `${profile}:${coordsString}`;
  const cached = routeCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const existingFlight = inFlightRoutes.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }

  const url = `${OSRM_BASE_URL}/${profile}/${coordsString}?overview=full&geometries=geojson`;

  const requestPromise = (async (): Promise<RouteResult> => {
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(OSRM_REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        throw new Error(`OSRM responded with status ${res.status}`);
      }

      const data = await res.json();
      if (data.code !== "Ok" || !data.routes || data.routes.length === 0) {
        throw new Error("No route found from OSRM");
      }

      const primaryRoute = data.routes[0];
      const distanceKm = primaryRoute.distance / 1000;
      const durationMinutes = computeRealisticDurationMinutes(distanceKm, mode);
      const legs = primaryRoute.legs?.map((leg: { distance: number }) => ({
        distanceKm: leg.distance / 1000,
        durationMinutes: computeRealisticDurationMinutes(leg.distance / 1000, mode),
      }));

      const result: RouteResult = {
        distanceKm,
        durationMinutes,
        geometry: primaryRoute.geometry as GeoJSON.LineString,
        mode,
        origin: points[0],
        destination: points[points.length - 1],
        waypoints: points,
        legs,
      };

      setBoundedRouteCache(cacheKey, result);
      return result;
    } catch (err) {
      console.warn("OSRM routing unavailable or timed out, generating geometric fallback route:", err);

      let totalEstimatedKm = 0;
      const fallbackLegs: Array<{ distanceKm: number; durationMinutes: number }> = [];
      for (let i = 0; i < points.length - 1; i++) {
        const segKm = calculateDirectDistanceKm(points[i], points[i + 1]) * GEOMETRIC_ROUTE_DETOUR_FACTOR;
        totalEstimatedKm += segKm;
        fallbackLegs.push({
          distanceKm: segKm,
          durationMinutes: computeRealisticDurationMinutes(segKm, mode),
        });
      }
      const durationMin = computeRealisticDurationMinutes(totalEstimatedKm, mode);

      const fallbackResult: RouteResult = {
        distanceKm: totalEstimatedKm,
        durationMinutes: durationMin,
        geometry: {
          type: "LineString",
          coordinates: points.map((p) => [p.longitude, p.latitude]),
        },
        mode,
        origin: points[0],
        destination: points[points.length - 1],
        waypoints: points,
        legs: fallbackLegs,
        fallback: true,
      };

      // Fallback geometry is intentionally NOT cached: a transient OSRM outage must not pin straight lines for the session.
      return fallbackResult;
    } finally {
      inFlightRoutes.delete(cacheKey);
    }
  })();

  inFlightRoutes.set(cacheKey, requestPromise);
  return requestPromise;
}

/**
 * Fetches OSRM road polylines for all days concurrently via Promise.all
 * instead of awaiting each day sequentially.
 */
export async function fetchDailyRouteSegments<T extends { dayNumber: number; points: Coordinate[] }>(
  days: T[],
  mode: RouteVehicleMode = "motorcycle"
): Promise<Array<{ dayNumber: number; coordinates: [number, number][] }>> {
  return Promise.all(
    days.map(async (day) => {
      if (day.points.length < 2) {
        return {
          dayNumber: day.dayNumber,
          coordinates: day.points.map((p) => [p.longitude, p.latitude] as [number, number]),
        };
      }

      try {
        const res = await fetchMultiStopRoute(day.points, mode);
        const coords = res.geometry?.coordinates as [number, number][] | undefined;
        if (coords && coords.length >= 2) {
          return { dayNumber: day.dayNumber, coordinates: coords };
        }
      } catch {
        // Fallback to direct coordinates below
      }

      return {
        dayNumber: day.dayNumber,
        coordinates: day.points.map((p) => [p.longitude, p.latitude] as [number, number]),
      };
    })
  );
}

/**
 * Gọi API OSRM cho tuyến đường 2 điểm (tương thích ngược hoàn toàn)
 */
export async function fetchRoute(
  origin: Coordinate,
  destination: Coordinate,
  mode: RouteVehicleMode = "motorcycle"
): Promise<RouteResult> {
  return fetchMultiStopRoute([origin, destination], mode);
}

/**
 * Tạo URL mở điều hướng trên Google Maps
 * Hỗ trợ 2 điểm thông thường
 */
export function getGoogleMapsDirectionsUrl(
  origin: Coordinate | null,
  destination: Coordinate,
  mode: RouteVehicleMode = "motorcycle",
  destinationName?: string
): string {
  const travelMode = VEHICLE_MODES[mode]?.googleMapsMode || "two_wheeler";
  const destQuery = destinationName
    ? encodeURIComponent(`${destinationName}`)
    : `${destination.latitude},${destination.longitude}`;

  if (origin && !isNaN(origin.latitude) && !isNaN(origin.longitude)) {
    return `https://www.google.com/maps/dir/?api=1&origin=${origin.latitude},${origin.longitude}&destination=${destQuery}&travelmode=${travelMode}`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${destQuery}&travelmode=${travelMode}`;
}

/**
 * Tạo URL mở điều hướng đa chặng trên Google Maps với tham số waypoints
 */
export function getGoogleMapsMultiStopUrl(
  stops: { coordinate: Coordinate; name?: string }[],
  mode: RouteVehicleMode = "motorcycle"
): string {
  if (!stops || stops.length === 0) return "https://www.google.com/maps";
  const travelMode = VEHICLE_MODES[mode]?.googleMapsMode || "two_wheeler";

  if (stops.length === 1) {
    const p = stops[0];
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      p.name || `${p.coordinate.latitude},${p.coordinate.longitude}`
    )}`;
  }

  const origin = stops[0];
  const destination = stops[stops.length - 1];

  // ALWAYS use exact coordinates for origin to prevent Google Maps from interpreting "Trung tâm thành phố" as HCMC or other cities!
  const originQuery = `${origin.coordinate.latitude},${origin.coordinate.longitude}`;
  const destQuery = destination.name && !destination.name.startsWith("Điểm ")
    ? encodeURIComponent(destination.name)
    : `${destination.coordinate.latitude},${destination.coordinate.longitude}`;

  let url = `https://www.google.com/maps/dir/?api=1&origin=${originQuery}&destination=${destQuery}&travelmode=${travelMode}`;
  if (stops.length > 2) {
    const waypoints = stops
      .slice(1, -1)
      .map((p) =>
        p.name
          ? encodeURIComponent(p.name)
          : `${p.coordinate.latitude},${p.coordinate.longitude}`
      )
      .join("|");
    url += `&waypoints=${waypoints}`;
  }
  return url;
}

/**
 * Checks whether a stop ID belongs to an automatically generated / synthetic origin
 * (either area center fallback or the user's live GPS location) rather than a real place.
 */
export function isSyntheticRouteOriginId(stopId: string): boolean {
  return (
    stopId === ROUTE_STOP_ID_AREA_CENTER ||
    stopId === ROUTE_STOP_ID_USER_LOCATION
  );
}

/**
 * Builds the initial 2-stop route [Origin, Target].
 * Uses user's live GPS if within maxNearbyKm (default 20km), otherwise uses the area center.
 */
export function buildInitialRouteStops(params: {
  targetStop: RouteWaypoint;
  userLocation?: Coordinate | null;
  areaCenter: Coordinate;
  areaName?: string | null;
  maxNearbyKm?: number;
}): RouteWaypoint[] {
  const {
    targetStop,
    userLocation,
    areaCenter,
    areaName,
    maxNearbyKm = MAX_NEARBY_PROXIMITY_KM,
  } = params;

  const isNearby = userLocation
    ? calculateDirectDistanceKm(userLocation, targetStop.coordinate) <= maxNearbyKm
    : false;

  if (userLocation && isNearby) {
    return [
      {
        id: ROUTE_STOP_ID_USER_LOCATION,
        name: USER_LOCATION_STOP_LABEL,
        coordinate: userLocation,
      },
      targetStop,
    ];
  }

  const labelArea = areaName || "thành phố";
  const distToTarget = calculateDirectDistanceKm(areaCenter, targetStop.coordinate);
  const originCoord: Coordinate =
    distToTarget < MIN_ROUTE_DISTANCE_KM
      ? {
          latitude: areaCenter.latitude + ROUTE_ORIGIN_FALLBACK_OFFSET_DEG,
          longitude: areaCenter.longitude,
        }
      : areaCenter;
  const originName =
    distToTarget < MIN_ROUTE_DISTANCE_KM
      ? `Khu vực trung tâm ${labelArea}`
      : `Trung tâm ${labelArea}`;

  return [
    {
      id: ROUTE_STOP_ID_AREA_CENTER,
      name: originName,
      coordinate: originCoord,
    },
    targetStop,
  ];
}

/**
 * Appends a stop to the end of an active route while preventing duplicates.
 */
export function addStopToRoute(
  stops: RouteWaypoint[],
  newStop: RouteWaypoint
): RouteWaypoint[] {
  if (stops.length === 0) return stops;
  if (stops.some((s) => s.id === newStop.id)) return stops;
  return [...stops, newStop];
}

/**
 * Sets a place as the starting origin (Stop A):
 * - If current Stop A is a synthetic origin (area center or user GPS), replaces Stop A.
 * - If current Stop A is a real user-selected place, pushes Stop A to Stop B so no selected place is lost.
 * - Deduplicates if newOrigin was already elsewhere in the route.
 */
export function setOriginInRoute(
  stops: RouteWaypoint[],
  newOrigin: RouteWaypoint
): RouteWaypoint[] {
  if (stops.length === 0) return [newOrigin];
  if (stops[0].id === newOrigin.id) return stops;

  const restWithoutNew = stops.slice(1).filter((s) => s.id !== newOrigin.id);

  if (isSyntheticRouteOriginId(stops[0].id)) {
    return [newOrigin, ...restWithoutNew];
  }

  return [newOrigin, stops[0], ...restWithoutNew];
}

/**
 * Applies the user's live GPS location as the route origin:
 * - When `force: true` (explicit user click on "Từ vị trí của tôi"), ignores the 20km limit:
 *   replaces area-center origin OR prepends before a real place origin.
 * - When `force: false` (background GPS resolution), only upgrades an area-center origin
 *   if userLocation is within `maxNearbyKm` (20km) of the destination.
 */
export function applyUserLocationToRoute(
  stops: RouteWaypoint[],
  userLocation: Coordinate,
  options?: { force?: boolean; maxNearbyKm?: number }
): { stops: RouteWaypoint[]; applied: boolean } {
  const force = options?.force ?? false;
  const maxNearbyKm = options?.maxNearbyKm ?? MAX_NEARBY_PROXIMITY_KM;

  const userStop: RouteWaypoint = {
    id: ROUTE_STOP_ID_USER_LOCATION,
    name: USER_LOCATION_STOP_LABEL,
    coordinate: userLocation,
  };

  if (force) {
    if (stops.length === 0) {
      return { stops: [userStop], applied: true };
    }
    const restWithoutUser = stops
      .slice(1)
      .filter((s) => s.id !== ROUTE_STOP_ID_USER_LOCATION);

    if (isSyntheticRouteOriginId(stops[0].id)) {
      return { stops: [userStop, ...restWithoutUser], applied: true };
    }
    return {
      stops: [userStop, stops[0], ...restWithoutUser],
      applied: true,
    };
  }

  if (stops.length < 2) return { stops, applied: false };
  if (stops[0].id !== ROUTE_STOP_ID_AREA_CENTER) return { stops, applied: false };

  const dest = stops[stops.length - 1];
  const distToDest = calculateDirectDistanceKm(userLocation, dest.coordinate);
  if (distToDest > maxNearbyKm) return { stops, applied: false };

  const updated = [...stops];
  updated[0] = userStop;
  return { stops: updated, applied: true };
}

/**
 * Removes a stop by index or by stop ID. Clears route (`[]`) if fewer than 2 stops remain.
 */
export function removeStopFromRoute(
  stops: RouteWaypoint[],
  indexOrId: number | string
): RouteWaypoint[] {
  const filtered =
    typeof indexOrId === "number"
      ? stops.filter((_, idx) => idx !== indexOrId)
      : stops.filter((s) => s.id !== indexOrId);

  return filtered.length < 2 ? [] : filtered;
}

export const routingService = {
  calculateDirectDistanceKm,
  formatDistanceKm,
  formatDurationMinutes,
  estimateDurationMinutes,
  computeRealisticDurationMinutes,
  getAllModesEstimates,
  fetchRoute,
  fetchMultiStopRoute,
  getGoogleMapsDirectionsUrl,
  getGoogleMapsMultiStopUrl,
  isSyntheticRouteOriginId,
  buildInitialRouteStops,
  addStopToRoute,
  setOriginInRoute,
  applyUserLocationToRoute,
  removeStopFromRoute,
  VEHICLE_MODES,
};

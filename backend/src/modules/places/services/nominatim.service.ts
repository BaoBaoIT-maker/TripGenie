import { Injectable, Logger } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';
import { PLACE_SEARCH_CONFIG } from '../places.constants';

export interface GeocodedLocation {
  lat: number;
  lng: number;
  displayName: string;
}

/**
 * Thin wrapper around Nominatim (OSM geocoder).
 * Free, no API key required. Rate limit: 1 req/s — adequate for user-triggered searches.
 *
 * ponytail: reuses axios (already in deps) + in-memory bounded TTL cache to avoid 429s during radius/page tweaks. No new dependency added.
 */
@Injectable()
export class NominatimService {
  private readonly logger = new Logger(NominatimService.name);
  private readonly geocodeCache = new Map<
    string,
    { location: GeocodedLocation; expiresAt: number }
  >();

  private readonly http: AxiosInstance = axios.create({
    baseURL: 'https://nominatim.openstreetmap.org',
    timeout: 6000,
    headers: {
      // Nominatim ToS requires a descriptive User-Agent
      'User-Agent': 'TripGenieApp/1.0 (contact@tripgenie.app)',
      'Accept-Language': 'vi,en',
    },
  });

  /** Address string → coordinates. Returns null when Nominatim finds nothing. */
  async geocode(query: string): Promise<GeocodedLocation | null> {
    const cacheKey = query.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!cacheKey) return null;

    const cached = this.geocodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.location;
    }
    if (cached) {
      this.geocodeCache.delete(cacheKey);
    }

    try {
      const res = await this.http.get<
        Array<{ lat: string; lon: string; display_name: string }>
      >('/search', {
        params: { q: query, format: 'json', limit: 1, countrycodes: 'vn' },
      });
      const item = res.data?.[0];
      if (!item) return null;

      const location: GeocodedLocation = {
        lat: parseFloat(item.lat),
        lng: parseFloat(item.lon),
        displayName: item.display_name,
      };
      this.cacheGeocodeResult(cacheKey, location);
      return location;
    } catch (err: unknown) {
      this.logger.warn(
        `Nominatim geocode failed for "${query}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private cacheGeocodeResult(key: string, location: GeocodedLocation): void {
    const now = Date.now();
    if (
      this.geocodeCache.size >= PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_MAX_ENTRIES
    ) {
      for (const [entryKey, entryVal] of this.geocodeCache) {
        if (entryVal.expiresAt <= now) {
          this.geocodeCache.delete(entryKey);
        }
      }
      if (
        this.geocodeCache.size >=
        PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_MAX_ENTRIES
      ) {
        const [oldestKey] = this.geocodeCache.keys();
        if (oldestKey !== undefined) {
          this.geocodeCache.delete(oldestKey);
        }
      }
    }
    this.geocodeCache.set(key, {
      location,
      expiresAt: now + PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_TTL_MS,
    });
  }

  /** Coordinates → human-readable address string. Returns null on failure. */
  async reverseGeocode(lat: number, lng: number): Promise<string | null> {
    try {
      const res = await this.http.get<{ display_name?: string }>('/reverse', {
        params: { lat, lon: lng, format: 'json' },
      });
      return res.data?.display_name || null;
    } catch (err: unknown) {
      this.logger.warn(
        `Nominatim reverse geocode failed for [${lat},${lng}]: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}

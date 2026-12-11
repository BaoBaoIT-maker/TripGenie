import { PLACE_SEARCH_CONFIG } from '../places.constants';
import { NominatimService } from './nominatim.service';

describe('NominatimService', () => {
  let service: NominatimService;
  let get: jest.Mock;

  const hit = (lat: string, lon: string, name: string) => ({
    data: [{ lat, lon, display_name: name }],
  });

  beforeEach(() => {
    service = new NominatimService();
    get = jest.fn();
    // Replace the real axios instance so no network call is ever made.
    (service as unknown as { http: { get: jest.Mock } }).http = { get };
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('geocode', () => {
    it('returns parsed numeric coordinates and restricts the query to Vietnam', async () => {
      get.mockResolvedValue(hit('16.0612', '108.2272', 'Cầu Rồng, Đà Nẵng'));

      const res = await service.geocode('Cầu Rồng Đà Nẵng');

      expect(res).toEqual({
        lat: 16.0612,
        lng: 108.2272,
        displayName: 'Cầu Rồng, Đà Nẵng',
      });
      expect(get).toHaveBeenCalledWith('/search', {
        params: {
          q: 'Cầu Rồng Đà Nẵng',
          format: 'json',
          limit: 1,
          countrycodes: 'vn',
        },
      });
    });

    it('returns null for blank queries without calling the API', async () => {
      await expect(service.geocode('   ')).resolves.toBeNull();
      expect(get).not.toHaveBeenCalled();
    });

    it('returns null when Nominatim finds nothing and does not cache the miss', async () => {
      get.mockResolvedValue({ data: [] });

      await expect(service.geocode('xyz không tồn tại')).resolves.toBeNull();
      await service.geocode('xyz không tồn tại');

      expect(get).toHaveBeenCalledTimes(2);
    });

    it('degrades to null (never throws) when the upstream call fails', async () => {
      get.mockRejectedValue(new Error('timeout of 6000ms exceeded'));

      await expect(service.geocode('Hội An')).resolves.toBeNull();
    });

    it('serves repeated queries from cache regardless of casing and whitespace (protects the 1 req/s ToS limit)', async () => {
      get.mockResolvedValue(hit('15.88', '108.33', 'Hội An'));

      const first = await service.geocode('Hội An');
      const second = await service.geocode('  hội   AN ');

      expect(second).toEqual(first);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('refetches after the cache TTL expires', async () => {
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000);
      get.mockResolvedValue(hit('15.88', '108.33', 'Hội An'));
      await service.geocode('Hội An');

      now.mockReturnValue(
        1_000 + PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_TTL_MS + 1,
      );
      await service.geocode('Hội An');

      expect(get).toHaveBeenCalledTimes(2);
    });

    it('evicts the oldest entry when the cache is full of live entries', async () => {
      const max = PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_MAX_ENTRIES;
      get.mockImplementation((_path: string, cfg: { params: { q: string } }) =>
        Promise.resolve(hit('10', '106', cfg.params.q)),
      );

      for (let i = 0; i < max; i++) await service.geocode(`place-${i}`);
      await service.geocode('overflow-place');

      const cache = (
        service as unknown as { geocodeCache: Map<string, unknown> }
      ).geocodeCache;
      expect(cache.size).toBe(max);
      expect(cache.has('place-0')).toBe(false);
      expect(cache.has('overflow-place')).toBe(true);
    });

    it('prefers purging expired entries over evicting live ones when full', async () => {
      const max = PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_MAX_ENTRIES;
      const now = jest.spyOn(Date, 'now');
      get.mockImplementation((_p: string, cfg: { params: { q: string } }) =>
        Promise.resolve(hit('10', '106', cfg.params.q)),
      );

      now.mockReturnValue(0);
      for (let i = 0; i < max; i++) await service.geocode(`old-${i}`);

      now.mockReturnValue(PLACE_SEARCH_CONFIG.NOMINATIM_CACHE_TTL_MS + 1);
      await service.geocode('fresh');

      const cache = (
        service as unknown as { geocodeCache: Map<string, unknown> }
      ).geocodeCache;
      expect([...cache.keys()]).toEqual(['fresh']);
    });
  });

  describe('reverseGeocode', () => {
    it('returns the display name for coordinates', async () => {
      get.mockResolvedValue({ data: { display_name: 'Mỹ Khê, Đà Nẵng' } });

      await expect(service.reverseGeocode(16.05, 108.25)).resolves.toBe(
        'Mỹ Khê, Đà Nẵng',
      );
      expect(get).toHaveBeenCalledWith('/reverse', {
        params: { lat: 16.05, lon: 108.25, format: 'json' },
      });
    });

    it('returns null when no address is known', async () => {
      get.mockResolvedValue({ data: {} });
      await expect(service.reverseGeocode(0, 0)).resolves.toBeNull();
    });

    it('returns null when the upstream call fails', async () => {
      get.mockRejectedValue(new Error('ECONNRESET'));
      await expect(service.reverseGeocode(16, 108)).resolves.toBeNull();
    });
  });
});

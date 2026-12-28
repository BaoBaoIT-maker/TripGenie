import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { PlacesService } from './places.service';
import { GeoJsonService } from '../geo/services/geojson.service';
import { IPlaceRepository } from './interfaces/place-repository.interface';
import { IEmbeddingService } from './interfaces/embedding-service.interface';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import { BudgetLevel } from '@prisma/client';
import { PlaceSortBy, SortOrder } from '../../common/enums/places.enum';
import { checkIsOpenNow } from '../../common/utils/opening-hours.util';
import { NominatimService } from './services/nominatim.service';

describe('PlacesService', () => {
  let service: PlacesService;
  let repository: jest.Mocked<IPlaceRepository>;
  let embeddingService: jest.Mocked<IEmbeddingService>;
  let nominatimService: { geocode: jest.Mock; reverseGeocode: jest.Mock };

  const mockRawPlaceRow = {
    id: 'a0000000-0000-0000-0000-000000000001',
    name: 'Art Coffee',
    description: 'Nice cafe with ocean view',
    address: '77 Thach Lam, Da Nang',
    district: 'Son Tra',
    city: 'Da Nang',
    latitude: 16.054,
    longitude: 108.202,
    price_level: BudgetLevel.MEDIUM,
    opening_hours: '07:00-22:00',
    phone: '+84 98 551 13 24',
    website: 'https://artcoffee.vn',
    rating_avg: 4.6,
    review_count: 25,
    image_count: 3,
    category_id: 1,
    category_name: 'Cà phê',
    category_slug: 'ca-phe',
    category_icon_url: 'https://img.tripgenie.app/icons/cafe.svg',
    area_id: 1,
    area_name: 'Đà Nẵng',
    area_slug: 'da-nang',
    primary_image: 'https://images.tripgenie.app/artcoffee-cover.jpg',
    distance_meters: 350,
    similarity_score: 0.895,
    full_count: 1,
  };

  beforeEach(async () => {
    const mockRepo: Partial<jest.Mocked<IPlaceRepository>> = {
      searchPlaces: jest.fn(),
      findLandmarkCoords: jest.fn(),
      findAreaByName: jest.fn(),
      findNearby: jest.fn(),
      findById: jest.fn(),
      findCategories: jest.fn(),
      findTravelAreas: jest.fn(),
      searchSemantic: jest.fn(),
      upsertPlaceEmbedding: jest.fn(),
      findPlacesWithoutEmbedding: jest.fn(),
    };

    const mockEmbedding: jest.Mocked<IEmbeddingService> = {
      generateEmbedding: jest
        .fn()
        .mockResolvedValue(new Array(1536).fill(0.01)),
      getModelName: jest.fn().mockReturnValue('models/gemini-embedding-2'),
    };

    const mockNominatim = {
      geocode: jest.fn(),
      reverseGeocode: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlacesService,
        GeoJsonService,
        {
          provide: NominatimService,
          useValue: mockNominatim,
        },
        {
          provide: INJECT_TOKENS.PLACE_REPOSITORY,
          useValue: mockRepo,
        },
        {
          provide: INJECT_TOKENS.EMBEDDING_SERVICE,
          useValue: mockEmbedding,
        },
      ],
    }).compile();

    service = module.get<PlacesService>(PlacesService);
    repository = module.get(INJECT_TOKENS.PLACE_REPOSITORY);
    embeddingService = module.get(INJECT_TOKENS.EMBEDDING_SERVICE);
    nominatimService = module.get(NominatimService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('searchPlaces', () => {
    it('should search places and map results to PaginatedPlacesResponseDto', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        areaId: 1,
        categorySlugs: ['ca-phe'],
        sortBy: PlaceSortBy.RATING,
        sortOrder: SortOrder.DESC,
        page: 1,
        limit: 10,
      });

      expect(repository.searchPlaces).toHaveBeenCalledTimes(1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].id).toBe(mockRawPlaceRow.id);
      expect(result.items[0].name).toBe('Art Coffee');
      expect(result.items[0].category?.slug).toBe('ca-phe');
      expect(result.items[0].area?.slug).toBe('da-nang');
      expect(result.items[0].distanceMeters).toBe(350);
      expect(result.meta.totalItems).toBe(1);
      expect(result.meta.totalPages).toBe(1);
    });

    it('should forward categoryCounts from repository when available', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
        categoryCounts: { 'ca-phe': 237, 'khach-san': 177 },
      });

      const result = await service.searchPlaces({
        areaId: 5,
      });

      expect(result.categoryCounts).toEqual({
        'ca-phe': 237,
        'khach-san': 177,
      });
    });

    it('should perform 2-stage spatial search when query contains landmark anchor', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0592,
        lng: 108.2483,
        displayName: 'Bãi biển Mỹ Khê',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'khách sạn view biển gần Mỹ Khê',
      });

      expect(repository.findLandmarkCoords).toHaveBeenCalledWith('Mỹ Khê');
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          lat: 16.0592,
          lng: 108.2483,
          categorySlugs: ['khach-san'],
          keyword: 'view biển',
          sortBy: PlaceSortBy.DISTANCE,
        }),
      );
      expect(result.geocoded).toEqual({
        lat: 16.0592,
        lng: 108.2483,
        displayName: 'Bãi biển Mỹ Khê',
      });
      expect(result.items).toHaveLength(1);
    });

    it('should resolve pure category query without forcing keyword text filter ("quán cafe")', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({ keyword: 'quán cafe' });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          categorySlugs: ['ca-phe'],
          keyword: undefined,
        }),
      );
      expect(result.items).toHaveLength(1);
    });

    it('should resolve category + administrative area query ("quán cafe ở Đà Nẵng")', async () => {
      (repository.findAreaByName as jest.Mock).mockResolvedValue({
        id: 5,
        name: 'Thành phố Đà Nẵng',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'quán cafe ở Đà Nẵng',
      });

      expect(repository.findAreaByName).toHaveBeenCalledWith('Đà Nẵng');
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 5,
          categorySlugs: ['ca-phe'],
          keyword: undefined,
        }),
      );
      expect(result.items).toHaveLength(1);
    });

    it('should resolve areaSlug directly to effectiveAreaId', async () => {
      (repository.findAreaByName as jest.Mock).mockResolvedValue({
        id: 5,
        name: 'Đà Nẵng',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        areaSlug: 'da-nang',
      });

      expect(repository.findAreaByName).toHaveBeenCalledWith('da-nang');
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 5,
        }),
      );
      expect(result.items).toHaveLength(1);
    });

    it('should enforce strict spatial guard and not fallback to semantic search when GPS coordinates return 0 places', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });

      const result = await service.searchPlaces({
        keyword: 'quán cafe quanh đây',
        lat: 10.776,
        lng: 106.7,
        radiusMeters: 5000,
      });

      expect(repository.searchPlaces).toHaveBeenCalledTimes(1);
      expect(repository.searchSemantic).not.toHaveBeenCalled();
      expect(result.items).toHaveLength(0);
      expect(result.meta.totalItems).toBe(0);
    });

    it('should filter out closed places when openNow is true', async () => {
      const closedPlaceRow = {
        ...mockRawPlaceRow,
        id: 'a0000000-0000-0000-0000-000000000002',
        opening_hours: '03:00-04:00',
      };

      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow, closedPlaceRow],
        total: 2,
      });

      const result = await service.searchPlaces({
        areaId: 1,
        openNow: true,
      });

      expect(repository.searchPlaces).toHaveBeenCalledTimes(1);
      expect(result.items.every((p) => p.isOpenNow === true)).toBe(true);
    });

    it('supports composable multi-category search with Gazetteer area resolution ("cafe và quán ăn ở Đà Nẵng")', async () => {
      repository.findCategories.mockResolvedValue([
        {
          id: 4,
          name: 'Nhà hàng',
          translations: { en: 'Restaurant', vi: 'Nhà hàng' },
          slug: 'nha-hang',
          iconUrl: null,
          sortOrder: 4,
          _count: { places: 10 },
        },
        {
          id: 5,
          name: 'Cà phê',
          translations: { en: 'Cafe', vi: 'Cà phê' },
          slug: 'ca-phe',
          iconUrl: null,
          sortOrder: 5,
          _count: { places: 10 },
        },
      ]);
      repository.findTravelAreas.mockResolvedValue([
        {
          id: 5,
          name: 'Thành phố Đà Nẵng',
          translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
          slug: 'da-nang',
          type: 'CITY',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 107.9,
          bboxMaxLng: 108.4,
          transitHubs: [],
        },
      ] as any);
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'cafe và quán ăn ở Đà Nẵng',
      });

      expect(repository.findAreaByName).not.toHaveBeenCalled();
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 5,
          categorySlugs: expect.arrayContaining(['ca-phe', 'nha-hang']),
          keyword: undefined,
        }),
      );
      expect(result.queryAnalysis).toBeUndefined();
      expect(result.items).toHaveLength(1);
    });

    it('maps "quán ăn gần hội an" directly to Hoi An travel area instead of pinning a random restaurant', async () => {
      repository.findTravelAreas.mockResolvedValue([
        {
          id: 11,
          name: 'Hội An',
          translations: { en: 'Hoi An', vi: 'Hội An' },
          slug: 'hoi-an',
          type: 'ZONE',
          parentId: 10,
          oldNames: [],
          bboxMinLat: 15.85,
          bboxMaxLat: 15.92,
          bboxMinLng: 108.3,
          bboxMaxLng: 108.38,
          transitHubs: [],
        },
      ] as any);
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'quán ăn gần hội an',
      });

      expect(repository.findLandmarkCoords).not.toHaveBeenCalled();
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 11,
          categorySlugs: ['nha-hang'],
          keyword: undefined,
        }),
      );
      expect(result.geocoded).toEqual({
        lat: 15.885,
        lng: 108.34,
        displayName: 'Hội An',
      });
    });

    it('returns clean primary search + queryAnalysis chips for conflicting spatial intents ("quán ăn gần tôi và quán ăn gần hội an")', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'quán ăn gần tôi và quán ăn gần hội an',
        lat: 16.054,
        lng: 108.202,
        radiusMeters: 5000,
      });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          lat: 16.054,
          lng: 108.202,
          categorySlugs: ['nha-hang'],
          keyword: undefined,
        }),
      );
      expect(result.queryAnalysis).toEqual({
        activeQuery: 'quán ăn gần tôi',
        hasMultipleIntents: true,
        alternativeIntents: [
          {
            query: 'quán ăn gần hội an',
            label: 'quán ăn gần hội an',
            isNearbyIntent: false,
          },
        ],
      });
    });

    it('overrides stale dropdown areaId when preposition-less query names a different area ("cafe Hội An")', async () => {
      repository.findCategories.mockResolvedValue([
        {
          id: 5,
          name: 'Cà phê',
          translations: { en: 'Cafe', vi: 'Cà phê' },
          slug: 'ca-phe',
          iconUrl: null,
          sortOrder: 5,
          _count: { places: 10 },
        },
      ]);
      repository.findTravelAreas.mockResolvedValue([
        {
          id: 1,
          name: 'Thành phố Đà Nẵng',
          translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
          slug: 'da-nang',
          type: 'CITY',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 107.9,
          bboxMaxLng: 108.4,
          transitHubs: [],
        },
        {
          id: 2,
          name: 'Hội An',
          translations: { en: 'Hoi An', vi: 'Hội An' },
          slug: 'hoi-an',
          type: 'ZONE',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.85,
          bboxMaxLat: 15.92,
          bboxMinLng: 108.3,
          bboxMaxLng: 108.38,
          transitHubs: [],
        },
      ] as any);
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      await service.searchPlaces({
        keyword: 'cafe Hội An',
        areaId: 1,
      });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 2,
          categorySlugs: ['ca-phe'],
          keyword: undefined,
        }),
      );
    });

    it('runs Hybrid GPS + pgvector search when GPS query has descriptive keywords returning 0 DB matches ("quiet seafood near me")', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });
      repository.searchSemantic.mockResolvedValue([mockRawPlaceRow]);

      const result = await service.searchPlaces({
        keyword: 'quiet seafood near me',
        lat: 16.054,
        lng: 108.202,
        radiusMeters: 3000,
      });

      expect(repository.searchSemantic).toHaveBeenCalledWith(
        expect.objectContaining({
          vector: expect.any(Array),
          limit: 20,
          areaId: undefined,
          minSimilarity: 0.25,
          categorySlugs: undefined,
          spatial: { lat: 16.054, lng: 108.202, radiusMeters: 3000 },
        }),
      );
      expect(result.isFallback).toBe(true);
      expect(result.items).toHaveLength(1);
    });

    it('skips Nominatim address lookup when category cue is present ("trà sữa đường đen") and maps place translations', async () => {
      const translatedRow = {
        ...mockRawPlaceRow,
        name: 'Cầu Rồng',
        translations: {
          en: {
            name: 'Dragon Bridge',
            description: 'Iconic fire-breathing bridge',
          },
        },
        category_translations: { en: 'Attractions', vi: 'Điểm tham quan' },
        area_translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
      };
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });
      repository.searchSemantic.mockResolvedValue([translatedRow]);

      const result = await service.searchPlaces({
        keyword: 'trà sữa đường đen',
      });

      expect(result.isFallback).toBe(true);
      expect(result.items[0].translations).toEqual({
        en: {
          name: 'Dragon Bridge',
          description: 'Iconic fire-breathing bridge',
        },
      });
      expect(result.items[0].category?.translations).toEqual({
        en: 'Attractions',
        vi: 'Điểm tham quan',
      });
    });

    it('filters semantic fallback results by isOpenNow when openNow is true', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });
      repository.searchSemantic.mockResolvedValue([
        {
          ...mockRawPlaceRow,
          id: 'open-24h',
          name: 'Open 24h Bistro',
          opening_hours: '24/7',
        },
        {
          ...mockRawPlaceRow,
          id: 'closed-spot',
          name: 'Closed Museum',
          opening_hours: { openNow: false },
        },
      ]);

      const result = await service.searchPlaces({
        keyword: 'midnight snacks',
        openNow: true,
        limit: 10,
      });

      expect(result.isFallback).toBe(true);
      expect(result.items.map((i) => i.id)).toEqual(['open-24h']);
    });

    it('ignores stale GPS lat/lng/radiusMeters when query explicitly names an area ("quán cafe ở Đà Nẵng")', async () => {
      (repository.findAreaByName as jest.Mock).mockResolvedValue({
        id: 5,
        name: 'Đà Nẵng',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      await service.searchPlaces({
        keyword: 'quán cafe ở Đà Nẵng',
        lat: 10.776,
        lng: 106.7,
        radiusMeters: 5000,
      });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: 5,
          categorySlugs: ['ca-phe'],
          lat: undefined,
          lng: undefined,
          radiusMeters: undefined,
        }),
      );
    });

    it('omits stale dropdown areaId when landmark search does not explicitly specify an area ("quán ăn gần Cầu Rồng")', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.061,
        lng: 108.227,
        displayName: 'Cầu Rồng',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'quán ăn gần Cầu Rồng',
        areaId: 1,
      });

      expect(repository.findLandmarkCoords).toHaveBeenCalledWith('Cầu Rồng', 1);
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          areaId: undefined,
          lat: 16.061,
          lng: 108.227,
          categorySlugs: ['nha-hang'],
        }),
      );
      expect(result.appliedFilters?.areaId).toBeUndefined();
    });

    it('uses extractedRadiusMeters on initial nearby query ("quán cafe quanh đây trong khoảng 20km") when dto.radiusMeters is omitted', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlaces({
        keyword: 'quán cafe quanh đây trong khoảng 20km',
        lat: 16.054,
        lng: 108.202,
      });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          lat: 16.054,
          lng: 108.202,
          radiusMeters: 20000,
          categorySlugs: ['ca-phe'],
        }),
      );
      expect(result.appliedFilters).toEqual({
        radiusMeters: 20000,
        isNearbyIntent: true,
      });
    });

    it('uses extracted 3000m on initial nearby GPS query ("quán cafe quanh đây 3km"), falls back to 5000m when omitted, and respects UI override (10000m)', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const initialRes = await service.searchPlaces({
        keyword: 'quán cafe quanh đây 3km',
        lat: 16.054,
        lng: 108.202,
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.054,
          lng: 108.202,
          radiusMeters: 3000,
          categorySlugs: ['ca-phe'],
        }),
      );
      expect(initialRes.appliedFilters).toEqual({
        radiusMeters: 3000,
        isNearbyIntent: true,
      });

      const overrideRes = await service.searchPlaces({
        keyword: 'quán cafe quanh đây 3km',
        lat: 16.054,
        lng: 108.202,
        radiusMeters: 10000,
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.054,
          lng: 108.202,
          radiusMeters: 10000,
          categorySlugs: ['ca-phe'],
        }),
      );
      expect(overrideRes.appliedFilters).toEqual({
        radiusMeters: 10000,
        isNearbyIntent: true,
      });

      const defaultRes = await service.searchPlaces({
        keyword: 'quán cafe quanh đây',
        lat: 16.054,
        lng: 108.202,
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.054,
          lng: 108.202,
          radiusMeters: 5000,
          categorySlugs: ['ca-phe'],
        }),
      );
      expect(defaultRes.appliedFilters).toEqual({
        radiusMeters: 5000,
        isNearbyIntent: true,
      });
    });

    it('preserves unresolved landmark text when falling through to Tier 3 and semantic fallback ("gần Tháp Không Tồn Tại")', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue(null);
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });
      repository.searchSemantic.mockResolvedValue([mockRawPlaceRow]);

      const result = await service.searchPlaces({
        keyword: 'gần Tháp Không Tồn Tại',
      });

      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          keyword: 'Tháp Không Tồn Tại',
        }),
      );
      expect(embeddingService.generateEmbedding).toHaveBeenCalledWith(
        'Tháp Không Tồn Tại',
      );
      expect(result.isFallback).toBe(true);
    });

    it('uses extracted query radius (2000m) for landmark when dto.radiusMeters is omitted, and respects explicit FE override (5000m)', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.061,
        lng: 108.227,
        displayName: 'Cầu Rồng',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const autoRes = await service.searchPlaces({
        keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng',
      });
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          radiusMeters: 2000,
          categorySlugs: expect.arrayContaining(['ca-phe', 'nha-hang']),
        }),
      );
      expect(autoRes.appliedFilters?.radiusMeters).toBe(2000);

      const overrideRes = await service.searchPlaces({
        keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng',
        radiusMeters: 5000,
      });
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          radiusMeters: 5000,
        }),
      );
      expect(overrideRes.appliedFilters?.radiusMeters).toBe(5000);
    });

    it('resolves comma-less compound landmark ("Cầu Rồng Đà Nẵng") via DB fallback without Nominatim and respects radius overrides (2000m -> 5000m / 1000m)', async () => {
      repository.findTravelAreas.mockResolvedValue([
        {
          id: 5,
          name: 'Đà Nẵng',
          translations: { en: 'Da Nang', vi: 'Đà Nẵng' },
          slug: 'da-nang',
          type: 'CITY',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 107.9,
          bboxMaxLng: 108.4,
          transitHubs: [],
        },
      ] as any);

      (repository.findLandmarkCoords as jest.Mock).mockImplementation(
        (name: string) =>
          Promise.resolve(
            name === 'Cầu Rồng'
              ? { lat: 16.0611, lng: 108.2277, displayName: 'Cầu Rồng' }
              : null,
          ),
      );
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const initialRes = await service.searchPlaces({
        keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng Đà Nẵng',
      });
      expect(nominatimService.geocode).not.toHaveBeenCalled();
      expect(repository.findLandmarkCoords).toHaveBeenCalledWith(
        'Cầu Rồng Đà Nẵng',
        5,
      );
      expect(repository.findLandmarkCoords).toHaveBeenCalledWith('Cầu Rồng', 5);
      expect(repository.searchPlaces).toHaveBeenCalledWith(
        expect.objectContaining({
          lat: 16.0611,
          lng: 108.2277,
          radiusMeters: 2000,
          categorySlugs: expect.arrayContaining(['ca-phe', 'nha-hang']),
        }),
      );
      expect(initialRes.appliedFilters?.radiusMeters).toBe(2000);

      const expandedRes = await service.searchPlaces({
        keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng Đà Nẵng',
        radiusMeters: 5000,
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.0611,
          lng: 108.2277,
          radiusMeters: 5000,
        }),
      );
      expect(expandedRes.appliedFilters?.radiusMeters).toBe(5000);

      const narrowedRes = await service.searchPlaces({
        keyword: 'trong bán kính 2km cafe và nhà hàng gần Cầu Rồng Đà Nẵng',
        radiusMeters: 1000,
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.0611,
          lng: 108.2277,
          radiusMeters: 1000,
        }),
      );
      expect(narrowedRes.appliedFilters?.radiusMeters).toBe(1000);
    });

    it('falls back to spatial-scoped Hybrid Semantic Search when landmark SQL returns 0 ("quán trà sữa mát mẻ gần mỹ khê")', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [],
        total: 0,
      });
      repository.searchSemantic.mockResolvedValue([mockRawPlaceRow]);

      const result = await service.searchPlaces({
        keyword: 'quán trà sữa mát mẻ gần mỹ khê',
      });

      expect(embeddingService.generateEmbedding).toHaveBeenCalledWith(
        'quán trà sữa mát mẻ',
      );
      expect(repository.searchSemantic).toHaveBeenCalledWith(
        expect.objectContaining({
          vector: expect.any(Array),
          limit: 20,
          areaId: undefined,
          minSimilarity: 0.25,
          categorySlugs: expect.arrayContaining(['ca-phe', 'an-vat-via-he']),
          spatial: { lat: 16.0566, lng: 108.2476, radiusMeters: 3000 },
        }),
      );
      expect(result.isFallback).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.geocoded).toEqual({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      expect(result.appliedFilters).toEqual({ radiusMeters: 3000 });
    });

    it('relaxes vibe keyword while keeping spatial + category when both SQL and Semantic return 0', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      repository.searchPlaces
        .mockResolvedValueOnce({ items: [], total: 0 })
        .mockResolvedValueOnce({ items: [mockRawPlaceRow], total: 1 });
      repository.searchSemantic.mockResolvedValue([]);

      const result = await service.searchPlaces({
        keyword: 'quán trà sữa mát mẻ gần mỹ khê',
      });

      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lat: 16.0566,
          lng: 108.2476,
          radiusMeters: 3000,
          categorySlugs: expect.arrayContaining(['ca-phe', 'an-vat-via-he']),
          keyword: undefined,
        }),
      );
      expect(result.isFallback).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.geocoded).toEqual({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      expect(result.appliedFilters).toEqual({ radiusMeters: 3000 });
    });

    it('filters landmark search results by openNow when openNow is true', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      repository.searchPlaces.mockResolvedValue({
        items: [
          {
            ...mockRawPlaceRow,
            id: 'open-cafe',
            name: 'Open Cafe',
            opening_hours: '24/7',
          },
          {
            ...mockRawPlaceRow,
            id: 'closed-cafe',
            name: 'Closed Cafe',
            opening_hours: { openNow: false },
          },
        ],
        total: 2,
      });

      const result = await service.searchPlaces({
        keyword: 'cafe gần mỹ khê',
        openNow: true,
        limit: 10,
      });

      expect(result.items.map((i) => i.id)).toEqual(['open-cafe']);
      expect(result.meta.totalItems).toBe(1);
    });

    it('degrades gracefully to Step 3 SQL relaxation when Gemini Embedding throws an error in Step 2', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      repository.searchPlaces
        .mockResolvedValueOnce({ items: [], total: 0 })
        .mockResolvedValueOnce({ items: [mockRawPlaceRow], total: 1 });
      embeddingService.generateEmbedding.mockRejectedValueOnce(
        new Error('Gemini quota exceeded'),
      );

      const result = await service.searchPlaces({
        keyword: 'quán trà sữa mát mẻ gần mỹ khê',
      });

      expect(result.isFallback).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.geocoded).toEqual({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      expect(repository.searchPlaces).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: undefined,
          lat: 16.0566,
          lng: 108.2476,
        }),
      );
    });

    it('generates the query embedding only ONCE when retrying Step 2 without categorySlugs', async () => {
      (repository.findLandmarkCoords as jest.Mock).mockResolvedValue({
        lat: 16.0566,
        lng: 108.2476,
        displayName: 'My Khe Beach',
      });
      repository.searchPlaces.mockResolvedValue({ items: [], total: 0 });
      repository.searchSemantic
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockRawPlaceRow]);

      const result = await service.searchPlaces({
        keyword: 'quán trà sữa mát mẻ gần mỹ khê',
      });

      expect(embeddingService.generateEmbedding).toHaveBeenCalledTimes(1);
      expect(repository.searchSemantic).toHaveBeenCalledTimes(2);
      expect(repository.searchSemantic).toHaveBeenLastCalledWith(
        expect.objectContaining({
          vector: expect.any(Array),
          categorySlugs: undefined,
          spatial: { lat: 16.0566, lng: 108.2476, radiusMeters: 3000 },
        }),
      );
      expect(result.isFallback).toBe(true);
      expect(result.items).toHaveLength(1);
    });
  });

  describe('searchSemantic', () => {
    it('should generate vector from text query and return places with similarityScore', async () => {
      repository.searchSemantic.mockResolvedValue([mockRawPlaceRow]);

      const result = await service.searchSemantic({
        query: 'quán cafe view biển yên tĩnh',
        areaId: 1,
        limit: 5,
        minSimilarity: 0.5,
      });

      expect(embeddingService.generateEmbedding).toHaveBeenCalledWith(
        'quán cafe view biển yên tĩnh',
      );
      expect(repository.searchSemantic).toHaveBeenCalledWith(
        expect.objectContaining({
          vector: expect.any(Array),
          limit: 5,
          areaId: 1,
          minSimilarity: 0.5,
          categorySlugs: undefined,
        }),
      );
      expect(result).toHaveLength(1);
      expect(result[0].similarityScore).toBe(0.895);
    });
  });

  describe('syncEmbeddings', () => {
    it('should generate and save embeddings for places missing them', async () => {
      const mockUnembeddedPlace = {
        id: 'p-1',
        name: 'Mỳ Quảng 1A',
        address: '1A Hải Phòng, Đà Nẵng',
        description: 'Mỳ quảng truyền thống ngon',
        tags: ['my-quang', 'an-sang'],
        category: { name: 'Nhà hàng' },
      };

      repository.findPlacesWithoutEmbedding.mockResolvedValue([
        mockUnembeddedPlace as never,
      ]);

      const result = await service.syncEmbeddings({ limit: 10, areaId: 1 });

      expect(repository.findPlacesWithoutEmbedding).toHaveBeenCalledWith(10, 1);
      expect(embeddingService.generateEmbedding).toHaveBeenCalledTimes(1);
      expect(repository.upsertPlaceEmbedding).toHaveBeenCalledWith(
        'p-1',
        expect.stringContaining('Mỳ Quảng 1A'),
        expect.any(Array),
        'models/gemini-embedding-2',
      );
      expect(result.processed).toBe(1);
      expect(result.succeeded).toBe(1);
      expect(result.failed).toBe(0);
    });

    it('should use generateEmbeddingsBatch when available on embeddingService', async () => {
      repository.findPlacesWithoutEmbedding.mockResolvedValue([
        {
          id: 'p-1',
          name: 'Cầu Rồng',
          address: 'Đà Nẵng',
          translations: { en: { name: 'Dragon Bridge' } },
          tags: [],
          category: { name: 'Điểm tham quan' },
        } as never,
        {
          id: 'p-2',
          name: 'Chợ Hàn',
          address: '119 Trần Phú',
          translations: { en: { name: 'Han Market' } },
          tags: [],
          category: { name: 'Mua sắm' },
        } as never,
      ]);

      embeddingService.generateEmbeddingsBatch = jest.fn().mockResolvedValue([
        [0.1, 0.2],
        [0.3, 0.4],
      ]);

      const result = await service.syncEmbeddings({ limit: 10 });

      expect(embeddingService.generateEmbeddingsBatch).toHaveBeenCalledTimes(1);
      expect(embeddingService.generateEmbeddingsBatch).toHaveBeenCalledWith([
        expect.stringContaining('Dragon Bridge'),
        expect.stringContaining('Han Market'),
      ]);
      expect(embeddingService.generateEmbedding).not.toHaveBeenCalled();
      expect(repository.upsertPlaceEmbedding).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ processed: 2, succeeded: 2, failed: 0 });
    });

    it('forwards force=true and placeIds to findPlacesWithoutEmbedding when re-embedding enriched places', async () => {
      repository.findPlacesWithoutEmbedding.mockResolvedValue([
        {
          id: 'p-1',
          name: 'Trà Sữa 52',
          address: '52 Phan Châu Trinh, Đà Nẵng',
          tags: ['trà sữa', 'giá bình dân'],
          category: { name: 'Cà phê' },
        } as never,
      ]);

      const result = await service.syncEmbeddings({
        placeIds: ['p-1'],
        limit: 1,
        areaId: 5,
        force: true,
      });

      expect(repository.findPlacesWithoutEmbedding).toHaveBeenCalledWith(
        1,
        5,
        ['p-1'],
        true,
      );
      expect(repository.upsertPlaceEmbedding).toHaveBeenCalledWith(
        'p-1',
        expect.stringContaining('trà sữa'),
        expect.any(Array),
        'models/gemini-embedding-2',
      );
      expect(result).toEqual({ processed: 1, succeeded: 1, failed: 0 });
    });
  });

  describe('getNearbyPlaces', () => {
    it('should return nearby places mapped to PlaceItemDto', async () => {
      repository.findNearby.mockResolvedValue([mockRawPlaceRow]);

      const result = await service.getNearbyPlaces({
        lat: 16.054,
        lng: 108.202,
        radiusMeters: 2000,
        categorySlug: 'ca-phe',
      });

      expect(repository.findNearby).toHaveBeenCalledWith({
        lat: 16.054,
        lng: 108.202,
        radiusMeters: 2000,
        categorySlug: 'ca-phe',
      });
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockRawPlaceRow.id);
      expect(result[0].distanceMeters).toBe(350);
    });
  });

  describe('getPlaceById', () => {
    it('should return PlaceDetailDto with images and sources', async () => {
      const mockDetailedPlace = {
        id: 'a0000000-0000-0000-0000-000000000001',
        name: 'Art Coffee',
        description: 'Nice cafe',
        address: '77 Thach Lam',
        district: 'Son Tra',
        city: 'Da Nang',
        latitude: 16.054,
        longitude: 108.202,
        priceLevel: BudgetLevel.MEDIUM,
        priceRange: { min: 25000, max: 60000 },
        openingHours: '07:00-22:00',
        phone: '+84 98 551 13 24',
        website: 'https://artcoffee.vn',
        ratingAvg: 4.6,
        reviewCount: 25,
        imageCount: 2,
        tags: ['cafe', 'wifi', 'view-bien'],
        attributes: { wifi: true, air_conditioned: true },
        category: {
          id: 1,
          name: 'Cà phê',
          slug: 'ca-phe',
          iconUrl: null,
        },
        area: {
          id: 1,
          name: 'Đà Nẵng',
          slug: 'da-nang',
        },
        images: [
          {
            id: 'img-1',
            imageUrl: 'https://img.tripgenie.app/1.jpg',
            thumbnailUrl: null,
            isPrimary: true,
            caption: 'Front view',
          },
        ],
        sources: [
          {
            provider: 'osm',
            externalUrl: 'https://osm.org/node/123',
            sourceRating: null,
            sourceReviewCount: null,
          },
        ],
      };

      repository.findById.mockResolvedValue(mockDetailedPlace as never);

      const result = await service.getPlaceById(
        'a0000000-0000-0000-0000-000000000001',
      );

      expect(repository.findById).toHaveBeenCalledWith(
        'a0000000-0000-0000-0000-000000000001',
      );
      expect(result.name).toBe('Art Coffee');
      expect(result.images).toHaveLength(1);
      expect(result.sources).toHaveLength(1);
      expect(result.tags).toContain('view-bien');
    });

    it('should throw NotFoundException if place does not exist', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.getPlaceById('a0000000-0000-0000-0000-000000000999'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getCategories', () => {
    it('should return list of categories with placeCount', async () => {
      repository.findCategories.mockResolvedValue([
        {
          id: 1,
          name: 'Cà phê',
          translations: null,
          slug: 'ca-phe',
          iconUrl: 'https://icons/cafe.svg',
          sortOrder: 1,
          _count: { places: 930 },
        },
      ]);

      const result = await service.getCategories();

      expect(repository.findCategories).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(1);
      expect(result[0].slug).toBe('ca-phe');
      expect(result[0].placeCount).toBe(930);
    });
  });

  describe('getTravelAreas', () => {
    it('should return list of travel areas with bounding box', async () => {
      repository.findTravelAreas.mockResolvedValue([
        {
          id: 1,
          name: 'Đà Nẵng',
          slug: 'da-nang',
          translations: null,
          type: 'PROVINCE',
          parentId: null,
          oldNames: [],
          bboxMinLat: 15.97,
          bboxMaxLat: 16.16,
          bboxMinLng: 107.98,
          bboxMaxLng: 108.36,
          transitHubs: [],
        },
      ]);

      const result = await service.getTravelAreas();

      expect(repository.findTravelAreas).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(1);
      expect(result[0].slug).toBe('da-nang');
      expect(result[0].bbox.minLat).toBe(15.97);
    });
  });

  describe('checkIsOpenNow', () => {
    it('should return true for 24/7', () => {
      expect(checkIsOpenNow('24/7')).toBe(true);
      expect(checkIsOpenNow(' 24/7 ')).toBe(true);
    });

    it('should return boolean for valid time range', () => {
      const res = checkIsOpenNow('00:00-23:59');
      expect(typeof res).toBe('boolean');
    });

    it('should return null for invalid or empty string', () => {
      expect(checkIsOpenNow(null)).toBeNull();
      expect(checkIsOpenNow(undefined)).toBeNull();
      expect(checkIsOpenNow('not-a-time')).toBeNull();
    });

    it('should support object with openNow or is_open boolean', () => {
      expect(checkIsOpenNow({ openNow: true })).toBe(true);
      expect(checkIsOpenNow({ is_open: false })).toBe(false);
    });
  });

  describe('searchPlacesGeoJson', () => {
    it('should return RFC 7946 FeatureCollection with correct coordinates [lng, lat]', async () => {
      repository.searchPlaces.mockResolvedValue({
        items: [mockRawPlaceRow],
        total: 1,
      });

      const result = await service.searchPlacesGeoJson({ limit: 10 });

      expect(result.type).toBe('FeatureCollection');
      expect(result.features).toHaveLength(1);
      expect(result.features[0].geometry.type).toBe('Point');
      expect(result.features[0].geometry.coordinates).toEqual([
        mockRawPlaceRow.longitude,
        mockRawPlaceRow.latitude,
      ]);
      expect(result.features[0].properties.name).toBe(mockRawPlaceRow.name);
      expect(result.features[0].properties.id).toBe(mockRawPlaceRow.id);
      expect(result.metadata).toEqual({ total: 1, count: 1, page: 1 });
    });
  });

  describe('contributePlacePhoto', () => {
    it('strictly rejects video files before touching storage or database', async () => {
      await expect(
        service.contributePlacePhoto(
          mockRawPlaceRow.id,
          'user-1',
          {
            originalname: 'clip.mp4',
            mimetype: 'video/mp4',
            size: 1024,
            buffer: Buffer.from('fake-video'),
          },
          'Video test',
        ),
      ).rejects.toThrow('Không hỗ trợ tải lên video');
    });

    it('uploads a valid image with imageOnly=true and saves as PENDING', async () => {
      const mockPrisma = {
        place: {
          findFirst: jest.fn().mockResolvedValue({
            id: mockRawPlaceRow.id,
            name: mockRawPlaceRow.name,
          }),
        },
        placeImage: {
          create: jest.fn().mockResolvedValue({
            id: 'new-img-1',
            placeId: mockRawPlaceRow.id,
            imageUrl: 'https://res.cloudinary.com/demo/image/upload/photo.jpg',
            caption: 'Mặt tiền quán',
            status: 'PENDING',
            createdAt: new Date(),
          }),
        },
      };
      const mockStorage = {
        saveFiles: jest.fn().mockResolvedValue([
          {
            url: 'https://res.cloudinary.com/demo/image/upload/photo.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 2048,
            mediaType: 'IMAGE',
          },
        ]),
      };

      const svcWithStorage = new PlacesService(
        repository,
        embeddingService,
        new GeoJsonService(),
        {
          reverseGeocode: jest.fn(),
          geocodeAddress: jest.fn(),
        } as unknown as NominatimService,
        mockPrisma as unknown as never,
        mockStorage,
      );

      const res = await svcWithStorage.contributePlacePhoto(
        mockRawPlaceRow.id,
        'user-1',
        {
          originalname: 'front.jpg',
          mimetype: 'image/jpeg',
          size: 2048,
          buffer: Buffer.from('fake-jpg'),
        },
        'Mặt tiền quán',
      );

      expect(mockStorage.saveFiles).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ imageOnly: true, maxFiles: 1 }),
      );
      expect(mockPrisma.placeImage.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'PENDING',
            uploadedById: 'user-1',
            source: 'user_contribution',
          }),
        }),
      );
      expect(res.image.status).toBe('PENDING');
    });
  });

  describe('getPlaceById external content sanitization', () => {
    const basePlaceDetail = {
      id: mockRawPlaceRow.id,
      name: mockRawPlaceRow.name,
      description: mockRawPlaceRow.description,
      translations: null,
      address: mockRawPlaceRow.address,
      latitude: mockRawPlaceRow.latitude,
      longitude: mockRawPlaceRow.longitude,
      priceLevel: mockRawPlaceRow.price_level,
      priceRange: { text: '120.000đ - 350.000đ', currency: 'VND' },
      openingHours: { rawText: 'Mở cửa cả ngày (07:00 - 22:30)' },
      phone: mockRawPlaceRow.phone,
      website: mockRawPlaceRow.website,
      ratingAvg: 4.8,
      reviewCount: 412,
      imageCount: 1,
      tags: ['quán nướng', 'hàn quốc'],
      attributes: {},
      category: {
        id: 1,
        name: 'Nhà hàng',
        translations: null,
        slug: 'nha-hang',
        iconUrl: null,
      },
      area: {
        id: 33,
        name: 'TP. Hồ Chí Minh',
        translations: null,
        slug: 'ho-chi-minh',
      },
      images: [],
    };

    it('sanitizes crawled amenities and externalReviews while stripping untrusted image hosts', async () => {
      repository.findById.mockResolvedValue({
        ...basePlaceDetail,
        sources: [
          {
            provider: 'google_maps',
            externalUrl: 'https://maps.google.com/?cid=123',
            sourceRating: 4.8,
            sourceReviewCount: 412,
            rawData: {
              amenities: [
                '  Có bàn ngoài trời ',
                'có bàn ngoài trời',
                '',
                'Thanh toán QR',
              ],
              externalReviews: [
                {
                  authorName: 'Khang Nguyễn',
                  rating: 9,
                  comment: 'Thịt nướng rất ngon!',
                  relativeTime: '2 tháng trước',
                  source: 'google_maps',
                  images: [
                    'https://lh3.googleusercontent.com/p/photo-1=w800-h600-k-no',
                    'http://lh3.googleusercontent.com/p/insecure-http',
                    'https://evil.example.com/tracker.png',
                    'javascript:alert(1)',
                  ],
                },
                {
                  authorName: 'Empty Review',
                  rating: 5,
                  comment: '   ',
                  images: ['https://evil.example.com/only-bad.png'],
                },
              ],
            },
          },
        ],
      } as unknown as Awaited<ReturnType<IPlaceRepository['findById']>>);

      const dto = await service.getPlaceById(mockRawPlaceRow.id);

      expect(dto.amenities).toEqual(['Có bàn ngoài trời', 'Thanh toán QR']);
      expect(dto.externalReviews).toEqual([
        {
          authorName: 'Khang Nguyễn',
          rating: 5,
          comment: 'Thịt nướng rất ngon!',
          relativeTime: '2 tháng trước',
          images: [
            'https://lh3.googleusercontent.com/p/photo-1=w800-h600-k-no',
          ],
          provider: 'google_maps',
        },
      ]);
      expect(
        (dto.sources[0] as unknown as Record<string, unknown>).rawData,
      ).toBeUndefined();
    });

    it('returns empty arrays safely when sources have null or malformed rawData', async () => {
      repository.findById.mockResolvedValue({
        ...basePlaceDetail,
        sources: [
          {
            provider: 'google_maps',
            externalUrl: null,
            sourceRating: null,
            sourceReviewCount: null,
            rawData: 'malformed-string',
          },
        ],
      } as unknown as Awaited<ReturnType<IPlaceRepository['findById']>>);

      const dto = await service.getPlaceById(mockRawPlaceRow.id);

      expect(dto.amenities).toEqual([]);
      expect(dto.externalReviews).toEqual([]);
    });
  });
});

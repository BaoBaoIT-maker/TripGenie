import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ItineraryLodgingService } from './itinerary-lodging.service';

describe('ItineraryLodgingService', () => {
  let prisma: any;
  let transitService: { resolveCityLocation: jest.Mock };
  let accessService: { assertCanEdit: jest.Mock };
  let service: ItineraryLodgingService;

  const makeRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'itin-1',
    creatorId: 'owner-1',
    isPublic: false,
    title: 'Đà Nẵng 3N2Đ',
    description: null,
    destination: 'Đà Nẵng',
    budgetLevel: 'MEDIUM',
    partySize: 2,
    startDate: new Date('2026-12-20T00:00:00Z'),
    endDate: new Date('2026-12-22T00:00:00Z'),
    updatedAt: new Date('2026-12-10T00:00:00Z'),
    area: {
      bboxMinLat: 15.9,
      bboxMaxLat: 16.2,
      bboxMinLng: 108.0,
      bboxMaxLng: 108.4,
    },
    lodgings: [
      { nightNumber: 1, placeId: 'hotel-1', isAutoSuggested: true },
      { nightNumber: 2, placeId: 'hotel-1', isAutoSuggested: true },
    ],
    destinations: [
      {
        id: 'dest-1',
        dayNumber: 1,
        placeId: 'p-1',
        startTime: new Date('1970-01-01T09:00:00Z'),
        endTime: new Date('1970-01-01T11:00:00Z'),
        estimatedDurationMinutes: 120,
        estimatedCost: null,
        notes: null,
        place: {
          id: 'p-1',
          name: 'Cầu Rồng',
          latitude: 16.061,
          longitude: 108.227,
          openingHours: null,
          priceRange: null,
          priceLevel: 'LOW',
          category: {
            name: 'Sight',
            nameVi: 'Tham quan',
            slug: 'diem-tham-quan',
          },
          images: [],
        },
      },
      {
        id: 'dest-2',
        dayNumber: 1,
        placeId: 'p-2',
        startTime: new Date('1970-01-01T14:00:00Z'),
        endTime: new Date('1970-01-01T16:00:00Z'),
        estimatedDurationMinutes: 120,
        estimatedCost: null,
        notes: null,
        place: {
          id: 'p-2',
          name: 'Mỹ Khê',
          latitude: 16.063,
          longitude: 108.245,
          openingHours: null,
          priceRange: null,
          priceLevel: 'LOW',
          category: {
            name: 'Sight',
            nameVi: 'Tham quan',
            slug: 'diem-tham-quan',
          },
          images: [],
        },
      },
    ],
    tripGroup: { members: [] },
    aiPreferences: {
      intercityTransit: {
        mode: 'FLIGHT',
        estimatedPriceRoundTrip: 2_000_000,
        destName: 'Đà Nẵng',
      },
      intracityMode: 'MOTORBIKE_RENTAL',
      baseBudgetBreakdown: {
        transitRoundTrip: 2_000_000,
        accommodation: 1_600_000,
        food: 500_000,
        tickets: 100_000,
        localTransit: 510_000,
      },
    },
    ...overrides,
  });

  const hotelCandidate = (
    id: string,
    name: string,
    lat: number,
    lng: number,
    price: number,
  ) => ({
    id,
    name,
    translations: null,
    address: 'Đà Nẵng',
    latitude: lat,
    longitude: lng,
    ratingAvg: 4.7,
    reviewCount: 300,
    priceLevel: 'MEDIUM',
    priceRange: { min: price },
    category: { name: 'Hotel', nameVi: 'Khách sạn', slug: 'khach-san' },
  });

  beforeEach(() => {
    const row = makeRow();
    prisma = {
      itinerary: {
        findFirst: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue(row),
      },
      place: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            hotelCandidate('hotel-1', 'Current Hotel', 16.06, 108.23, 800_000),
            hotelCandidate(
              'hotel-2',
              'Best Value Hotel',
              16.062,
              108.235,
              650_000,
            ),
            hotelCandidate(
              'hotel-3',
              'Seafront Hotel',
              16.065,
              108.245,
              950_000,
            ),
          ]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'hotel-2',
          name: 'Best Value Hotel',
          latitude: 16.062,
          longitude: 108.235,
          priceRange: { min: 650_000 },
          priceLevel: 'MEDIUM',
        }),
      },
      placeImage: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              placeId: 'hotel-2',
              imageUrl: 'https://img/h2.jpg',
              thumbnailUrl: null,
            },
          ]),
      },
      itineraryLodging: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
        findMany: jest.fn().mockResolvedValue([
          {
            nightNumber: 1,
            place: {
              id: 'hotel-2',
              latitude: 16.062,
              longitude: 108.235,
              priceRange: { min: 650_000 },
            },
          },
          {
            nightNumber: 2,
            place: {
              id: 'hotel-2',
              latitude: 16.062,
              longitude: 108.235,
              priceRange: { min: 650_000 },
            },
          },
        ]),
      },
      itineraryDestination: {
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
    };
    transitService = {
      resolveCityLocation: jest
        .fn()
        .mockResolvedValue({ lat: 16.03, lng: 108.16 }),
    };
    accessService = {
      assertCanEdit: jest.fn().mockResolvedValue(undefined),
    };

    service = new ItineraryLodgingService(
      prisma,
      transitService as never,
      accessService as never,
    );
  });

  it('enforces privacy on getLodgingSuggestions for anonymous and non-member users', async () => {
    await expect(
      service.getLodgingSuggestions('itin-1', {}, undefined),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      service.getLodgingSuggestions('itin-1', {}, 'stranger'),
    ).rejects.toThrow(ForbiddenException);
    prisma.itinerary.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.getLodgingSuggestions('missing', {}, 'owner-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns 3 suggestion groups and reuses bbox candidate cache across calls', async () => {
    const first = await service.getLodgingSuggestions(
      'itin-1',
      { night: 9 },
      'owner-1',
    );
    const second = await service.getLodgingSuggestions(
      'itin-1',
      { night: 1 },
      'owner-1',
    );

    expect(first.totalNights).toBe(2);
    expect(first.nightNumber).toBe(2); // clamped to totalNights
    expect(first.currentPlaceId).toBe('hotel-1');
    expect(first.nearest.some((h) => h.placeId === 'hotel-2')).toBe(true);
    expect(first.nearest.find((h) => h.placeId === 'hotel-2')?.imageUrl).toBe(
      'https://img/h2.jpg',
    );
    expect(second.nightNumber).toBe(1);
    expect(prisma.place.findMany).toHaveBeenCalledTimes(1); // cached on 2nd call
  });

  it('updateLodging rejects single-day trips or missing hotel and updates range + route + budget', async () => {
    prisma.itinerary.findFirst.mockResolvedValueOnce(
      makeRow({
        startDate: new Date('2026-12-20T00:00:00Z'),
        endDate: new Date('2026-12-20T00:00:00Z'),
        destinations: [],
      }),
    );
    await expect(
      service.updateLodging(
        'itin-1',
        { placeId: 'hotel-2', fromNight: 1 },
        'owner-1',
      ),
    ).rejects.toThrow(BadRequestException);

    prisma.place.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.updateLodging(
        'itin-1',
        { placeId: 'missing-hotel', fromNight: 1 },
        'owner-1',
      ),
    ).rejects.toThrow(NotFoundException);

    const updated = await service.updateLodging(
      'itin-1',
      { placeId: 'hotel-2', fromNight: 1, toNight: 2 },
      'owner-1',
    );
    expect(accessService.assertCanEdit).toHaveBeenCalledWith(
      'itin-1',
      'owner-1',
    );
    expect(prisma.itineraryLodging.deleteMany).toHaveBeenCalled();
    expect(prisma.itineraryLodging.createMany).toHaveBeenCalled();
    expect(prisma.itineraryDestination.update).toHaveBeenCalled();
    expect(prisma.itinerary.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalBudget: expect.any(Number) }),
      }),
    );
    expect(updated.id).toBe('itin-1');
  });
});

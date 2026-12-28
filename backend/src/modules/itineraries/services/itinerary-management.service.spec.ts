import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ItineraryManagementService } from './itinerary-management.service';

describe('ItineraryManagementService', () => {
  let prisma: any;
  let transitService: {
    calculateIntercityTransit: jest.Mock;
    resolveCityLocation: jest.Mock;
  };
  let accessService: {
    assertCanEdit: jest.Mock;
    assertOwner: jest.Mock;
    assertCanView: jest.Mock;
  };
  let service: ItineraryManagementService;

  const sampleRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'itin-1',
    creatorId: 'owner-1',
    title: 'Đà Nẵng 3N2Đ',
    description: 'Khám phá',
    destination: 'Đà Nẵng',
    areaId: 5,
    isPublic: false,
    budgetLevel: 'MEDIUM',
    partySize: 2,
    totalPlaces: 1,
    totalBudget: 5_000_000,
    estimatedCost: 5_000_000,
    startDate: new Date('2026-12-20T00:00:00Z'),
    endDate: new Date('2026-12-22T00:00:00Z'),
    updatedAt: new Date('2026-12-10T00:00:00Z'),
    area: null,
    destinations: [],
    lodgings: [],
    tripGroup: null,
    aiPreferences: {
      originCity: 'TP. Hồ Chí Minh',
      intracityMode: 'MOTORBIKE_RENTAL',
      intercityTransit: {
        mode: 'FLIGHT',
        estimatedPriceRoundTrip: 2_000_000,
        destName: 'Đà Nẵng',
      },
      baseBudgetBreakdown: {
        transitRoundTrip: 2_000_000,
        accommodation: 1_000_000,
        food: 500_000,
        tickets: 200_000,
        localTransit: 300_000,
      },
      tourBriefing: {
        leaderName: 'Leader',
        leaderPhone: '0900',
        meetingPoint: 'Sảnh',
        notes: '',
      },
    },
    ...overrides,
  });

  beforeEach(() => {
    const row = sampleRow();
    prisma = {
      itinerary: {
        findMany: jest.fn().mockResolvedValue([row]),
        findFirst: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        create: jest.fn().mockResolvedValue({ ...row, id: 'itin-cloned' }),
      },
      itineraryDestination: {
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      itineraryLodging: {
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      communityPost: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) =>
        Promise.resolve(cb(prisma)),
      ),
    };
    transitService = {
      calculateIntercityTransit: jest.fn().mockResolvedValue({
        mode: 'TRAIN',
        originName: 'TP.HCM',
        destName: 'Đà Nẵng',
        distanceKm: 820,
        durationMinutes: 900,
        estimatedPriceOneWay: 700_000,
        estimatedPriceRoundTrip: 1_400_000,
        deepLinks: {},
        safetyAdvisory: null,
        details: {},
      }),
      resolveCityLocation: jest
        .fn()
        .mockResolvedValue({ lat: 16.03, lng: 108.16 }),
    };
    accessService = {
      assertCanEdit: jest.fn().mockResolvedValue(undefined),
      assertOwner: jest.fn().mockResolvedValue(undefined),
      assertCanView: jest.fn().mockResolvedValue(undefined),
    };

    service = new ItineraryManagementService(
      prisma,
      transitService as never,
      accessService as never,
      undefined,
    );
  });

  it('listItineraries returns [] for anonymous and supports OWNED/JOINED scopes', async () => {
    expect(await service.listItineraries(undefined)).toEqual([]);

    const owned = await service.listItineraries('owner-1', 'OWNED');
    expect(owned).toHaveLength(1);
    expect(prisma.itinerary.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { creatorId: 'owner-1', deletedAt: null },
      }),
    );

    await service.listItineraries('member-1', 'JOINED');
    expect(prisma.itinerary.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ creatorId: { not: 'member-1' } }),
      }),
    );
  });

  it('deleteItinerary and bulkDeleteItineraries enforce auth and soft-delete', async () => {
    expect(await service.deleteItinerary('itin-1', 'owner-1')).toEqual({
      success: true,
      id: 'itin-1',
    });
    expect(accessService.assertCanEdit).toHaveBeenCalledWith(
      'itin-1',
      'owner-1',
    );

    expect(await service.bulkDeleteItineraries([], 'owner-1')).toEqual({
      success: true,
      count: 0,
    });
    await expect(
      service.bulkDeleteItineraries(['itin-1'], undefined),
    ).rejects.toThrow(UnauthorizedException);
    expect(
      await service.bulkDeleteItineraries(['itin-1', 'itin-2'], 'owner-1'),
    ).toEqual({
      success: true,
      count: 2,
    });
  });

  it('cloneItinerary validates auth/visibility, strips tourBriefing from other users, and clones children', async () => {
    await expect(service.cloneItinerary('itin-1', undefined)).rejects.toThrow(
      UnauthorizedException,
    );

    prisma.itinerary.findFirst.mockResolvedValueOnce(null);
    await expect(service.cloneItinerary('missing', 'user-2')).rejects.toThrow(
      NotFoundException,
    );

    prisma.itinerary.findFirst.mockResolvedValueOnce(
      sampleRow({ isPublic: false }),
    );
    await expect(
      service.cloneItinerary('itin-1', 'other-user'),
    ).rejects.toThrow(ForbiddenException);

    prisma.itinerary.findFirst
      .mockResolvedValueOnce(
        sampleRow({
          isPublic: true,
          destinations: [{ placeId: 'p-1', dayNumber: 1, visitOrder: 1 }],
          lodgings: [{ nightNumber: 1, placeId: 'h-1', isAutoSuggested: true }],
        }),
      )
      .mockResolvedValueOnce(
        sampleRow({ id: 'itin-cloned', creatorId: 'user-2' }),
      );

    const cloned = await service.cloneItinerary('itin-1', 'user-2');
    expect(cloned.id).toBe('itin-cloned');
    expect(prisma.itineraryDestination.createMany).toHaveBeenCalled();
    expect(prisma.itineraryLodging.createMany).toHaveBeenCalled();
    expect(prisma.communityPost.updateMany).toHaveBeenCalled();
    const createArgs = prisma.itinerary.create.mock.calls[0][0] as {
      data: { aiPreferences: Record<string, unknown>; clonedFromId: string };
    };
    expect(createArgs.data.clonedFromId).toBe('itin-1');
    expect(createArgs.data.aiPreferences.tourBriefing).toBeUndefined();
  });

  it('updateCoverPhoto and updateTourBriefing assert ownership and persist updated JSON', async () => {
    prisma.itinerary.findFirst.mockResolvedValueOnce(sampleRow());
    await expect(
      service.updateCoverPhoto('itin-1', 'https://img/cover.jpg', 'other'),
    ).rejects.toThrow(ForbiddenException);

    await service.updateCoverPhoto(
      'itin-1',
      'https://img/cover.jpg',
      'owner-1',
    );
    expect(prisma.itinerary.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiPreferences: expect.objectContaining({
            coverPhoto: 'https://img/cover.jpg',
          }),
        }),
      }),
    );

    await service.updateTourBriefing(
      'itin-1',
      { leaderName: 'Bình', leaderPhone: '0911' },
      'owner-1',
    );
    expect(prisma.itinerary.update).toHaveBeenCalled();
  });

  it('updateItineraryMeta validates inputs, handles date trim/merge, and updates transitMode', async () => {
    await expect(
      service.updateItineraryMeta('itin-1', {}, 'owner-1'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.updateItineraryMeta('itin-1', { title: '   ' }, 'owner-1'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.updateItineraryMeta(
        'itin-1',
        { startDate: '2026-12-25', endDate: '2026-12-20' },
        'owner-1',
      ),
    ).rejects.toThrow(BadRequestException);

    await service.updateItineraryMeta(
      'itin-1',
      {
        title: ' Mới ',
        startDate: '2026-12-20',
        endDate: '2026-12-21',
        dayShiftMode: 'trim',
      },
      'owner-1',
    );
    expect(prisma.itineraryDestination.deleteMany).toHaveBeenCalled();

    const modeUpdated = await service.updateTransitMode(
      'itin-1',
      'TRAIN' as never,
      'owner-1',
      'vi',
    );
    expect(transitService.calculateIntercityTransit).toHaveBeenCalled();
    expect(modeUpdated.id).toBe('itin-1');

    const weather = await service.getWeatherById('itin-1', 'owner-1', 'vi');
    expect(weather.hasForecastDays).toBe(false);
    expect(weather.days.length).toBeGreaterThan(0);
  });
});

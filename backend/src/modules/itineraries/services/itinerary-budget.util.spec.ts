import { Prisma } from '@prisma/client';
import { PRICING_CONFIG } from '../../../config/pricing.config';
import { IntracityModeEnum } from '../dto/generate-itinerary.dto';
import {
  ItineraryRow,
  assembleBudgetBreakdown,
  computeBottomUpActivityCosts,
  computeIntracityTransit,
  computeScaledPartyBudget,
  computeTotalDays,
  computeUnitLivingExpenses,
  normalizeStoredTransit,
  projectItineraryDetail,
  readStoredPlan,
  resolveNightlyHotelRate,
} from './itinerary-budget.util';

describe('itinerary-budget.util', () => {
  describe('computeBottomUpActivityCosts', () => {
    it('aggregates dining/tickets and pads missing meals up to totalDays * MEALS_PER_DAY', () => {
      const res = computeBottomUpActivityCosts(
        [
          { isDining: true, estimatedCost: 100_000 },
          { isDining: false, estimatedCost: 50_000 },
        ],
        2,
        'MEDIUM',
        'Đà Nẵng',
      );
      const mealsTarget = 2 * PRICING_CONFIG.LIVING_EXPENSES.MEALS_PER_DAY;
      const missing = mealsTarget - 1;
      const baseline = Math.round(
        PRICING_CONFIG.LIVING_EXPENSES.FOOD_PER_DAY.MEDIUM /
          PRICING_CONFIG.LIVING_EXPENSES.MEALS_PER_DAY,
      );

      expect(res.tickets).toBe(50_000);
      expect(res.food).toBe(100_000 + missing * baseline);
    });

    it('does not pad meal baseline once scheduled meals meet target', () => {
      const meals = Array.from({ length: 3 }, () => ({
        isDining: true,
        estimatedCost: 70_000,
      }));
      const res = computeBottomUpActivityCosts(meals, 1, 'MEDIUM', 'Đà Nẵng');
      expect(res).toEqual({ food: 210_000, tickets: 0 });
    });
  });

  describe('resolveNightlyHotelRate & computeUnitLivingExpenses', () => {
    it('prefers positive priceRange.min over fallback tier pricing', () => {
      expect(
        resolveNightlyHotelRate({
          lodgingPlace: { priceRange: { min: 750_000 } },
          budgetLevel: 'LOW',
          destinationCity: 'Đà Nẵng',
        }),
      ).toBe(750_000);
    });

    it('falls back to tier-scaled daily hotel rate when priceRange is absent', () => {
      const rate = resolveNightlyHotelRate({
        lodgingPlace: null,
        budgetLevel: 'MEDIUM',
        destinationCity: 'TP. Hồ Chí Minh',
      });
      expect(rate).toBe(
        Math.round(
          PRICING_CONFIG.LIVING_EXPENSES.HOTEL_PER_NIGHT.MEDIUM *
            PRICING_CONFIG.DESTINATION_TIERS.TIER_1_MULTIPLIER,
        ),
      );
    });

    it('computes unit living expenses across MOTORBIKE_RENTAL, TAXI_CAR, and GRAB_BIKE', () => {
      const moto = computeUnitLivingExpenses(
        3,
        'MEDIUM',
        'Đà Nẵng',
        IntracityModeEnum.MOTORBIKE_RENTAL,
        { priceRange: { min: 500_000 } },
      );
      const taxi = computeUnitLivingExpenses(
        3,
        'MEDIUM',
        'Đà Nẵng',
        IntracityModeEnum.TAXI_CAR,
        { priceRange: { min: 500_000 } },
      );
      const grab = computeUnitLivingExpenses(
        3,
        'MEDIUM',
        'Đà Nẵng',
        IntracityModeEnum.GRAB_BIKE,
        { priceRange: { min: 500_000 } },
      );

      expect(moto.accommodation).toBe(1_000_000);
      expect(taxi.localTransit).toBeGreaterThan(moto.localTransit);
      expect(grab.localTransit).toBeGreaterThan(moto.localTransit);
    });
  });

  describe('computeScaledPartyBudget', () => {
    it('uses baseBudgetBreakdown and overrides transitRoundTrip when switching transit modes', () => {
      const { unitBase, scaled } = computeScaledPartyBudget({
        stored: {
          intracityMode: IntracityModeEnum.MOTORBIKE_RENTAL,
          baseBudgetBreakdown: {
            transitRoundTrip: 2_000_000,
            accommodation: 1_000_000,
            food: 600_000,
            tickets: 200_000,
            localTransit: 340_000,
          },
          intercityTransit: {
            mode: 'FLIGHT',
            estimatedPriceRoundTrip: 2_000_000,
          } as never,
        },
        liveCostItems: [{ isDining: true, estimatedCost: 800_000 }],
        totalDays: 2,
        budgetLevel: 'MEDIUM',
        destination: 'Đà Nẵng',
        partySize: 2,
        currentRowPartySize: 2,
        overrideTransitRoundTrip: 1_200_000,
        overrideIntercityMode: 'TRAIN',
      });

      expect(unitBase.transitRoundTrip).toBe(1_200_000);
      expect(scaled.partySize).toBe(2);
      expect(scaled.transitRoundTrip).toBe(2_400_000);
      expect(scaled.accommodation).toBe(1_000_000);
    });
  });

  describe('computeIntracityTransit & normalizeStoredTransit', () => {
    it('selects WALK, BIKE, CAR, or null by distance threshold and mode', () => {
      expect(computeIntracityTransit(null)).toEqual({
        durationMinutes: null,
        travelMode: null,
      });
      expect(computeIntracityTransit(0.5, 'TAXI_CAR').travelMode).toBe('WALK');
      expect(computeIntracityTransit(3.0, 'MOTORBIKE_RENTAL').travelMode).toBe(
        'BIKE',
      );
      expect(computeIntracityTransit(3.0, 'TAXI_CAR').travelMode).toBe('CAR');
    });

    it('normalizes legacy hub destName and synthesizes missing FLIGHT routeSteps', () => {
      const normalized = normalizeStoredTransit(
        {
          mode: 'FLIGHT',
          originName: 'TP.HCM',
          destName: 'Sân bay Quốc tế Đà Nẵng',
          distanceKm: 819,
          durationMinutes: 78,
          estimatedPriceOneWay: 1_220_000,
          estimatedPriceRoundTrip: 2_440_000,
          originHub: { name: 'Sân bay Tân Sơn Nhất' } as never,
          destHub: { name: 'Sân bay Quốc tế Đà Nẵng', distanceKm: 4 } as never,
          deepLinks: {},
          safetyAdvisory: null,
          details: {},
        },
        'Đà Nẵng',
      );

      expect(normalized?.destName).toBe('Đà Nẵng');
      expect(normalized?.details.routeSteps).toHaveLength(2);
    });
  });

  describe('helpers & projectItineraryDetail', () => {
    it('handles assembleBudgetBreakdown, computeTotalDays, and readStoredPlan safely', () => {
      expect(
        assembleBudgetBreakdown({
          transitRoundTrip: 100,
          accommodation: 200,
          food: 300,
          tickets: 50,
          localTransit: 50,
        }).totalEstimated,
      ).toBe(700);
      expect(computeTotalDays(null, null, [1, 3])).toBe(3);
      expect(readStoredPlan(['bad'] as unknown as Prisma.JsonValue)).toEqual(
        {},
      );
    });

    it('projects DB destinations, lodgings, member roles, and plannedDays fallback', () => {
      const baseRow = {
        id: 'itin-1',
        creatorId: 'owner-1',
        title: 'Đà Nẵng 2N1Đ',
        description: 'Vui chơi',
        destination: 'Đà Nẵng',
        isPublic: false,
        budgetLevel: 'MEDIUM',
        partySize: 2,
        startDate: new Date('2026-12-20T00:00:00Z'),
        endDate: new Date('2026-12-21T00:00:00Z'),
        updatedAt: new Date('2026-12-10T00:00:00Z'),
        area: {
          id: 5,
          name: 'Da Nang',
          nameVi: 'Đà Nẵng',
          translations: null,
          bboxMinLat: 15.9,
          bboxMaxLat: 16.2,
          bboxMinLng: 108.0,
          bboxMaxLng: 108.4,
        },
        destinations: [
          {
            id: 'dest-1',
            placeId: 'p-1',
            dayNumber: 1,
            visitOrder: 1,
            startTime: new Date('1970-01-01T08:30:00Z'),
            endTime: new Date('1970-01-01T10:00:00Z'),
            estimatedDurationMinutes: 90,
            estimatedCost: new Prisma.Decimal(50_000),
            notes: 'Đi sớm',
            place: {
              id: 'p-1',
              name: 'Cầu Rồng',
              translations: null,
              address: 'Hải Châu',
              latitude: 16.061,
              longitude: 108.227,
              ratingAvg: 4.7,
              reviewCount: 500,
              priceLevel: 'LOW',
              priceRange: null,
              openingHours: null,
              category: {
                name: 'Sight',
                nameVi: 'Tham quan',
                translations: null,
                slug: 'diem-tham-quan',
              },
              images: [{ imageUrl: 'https://img/1.jpg', thumbnailUrl: null }],
            },
          },
        ],
        lodgings: [
          {
            nightNumber: 1,
            isAutoSuggested: true,
            place: {
              id: 'hotel-1',
              name: 'Sala Hotel',
              translations: null,
              address: 'Mỹ Khê',
              latitude: 16.06,
              longitude: 108.24,
              ratingAvg: 4.8,
              reviewCount: 200,
              priceLevel: 'MEDIUM',
              priceRange: { min: 900_000 },
              category: {
                name: 'Hotel',
                nameVi: 'Khách sạn',
                translations: null,
                slug: 'khach-san',
              },
              images: [],
            },
          },
        ],
        tripGroup: {
          id: 'g-1',
          members: [
            {
              userId: 'owner-1',
              role: 'OWNER',
              user: { id: 'owner-1', fullName: 'A', avatarUrl: null },
            },
            {
              userId: 'ed-1',
              role: 'EDITOR',
              user: { id: 'ed-1', fullName: 'B', avatarUrl: null },
            },
          ],
        },
        aiPreferences: {
          pace: 'BALANCED',
          intracityMode: 'MOTORBIKE_RENTAL',
          tourBriefing: {
            leaderName: 'Anh An',
            leaderPhone: '0901',
            meetingPoint: 'Sảnh',
            notes: '',
          },
          intercityTransit: {
            mode: 'FLIGHT',
            estimatedPriceRoundTrip: 2_000_000,
            destName: 'Đà Nẵng',
          },
        },
      } as unknown as ItineraryRow;

      const ownerDetail = projectItineraryDetail(baseRow, 'owner-1');
      expect(ownerDetail.isOwner).toBe(true);
      expect(ownerDetail.canManageMembers).toBe(true);
      expect(ownerDetail.days).toHaveLength(2);
      expect(ownerDetail.days[0].lodging?.pricePerNight).toBe(900_000);
      expect(ownerDetail.days[1].lodging?.isCheckOutDay).toBe(true);

      const outsiderDetail = projectItineraryDetail(
        {
          ...baseRow,
          destinations: [],
          aiPreferences: {
            ...(baseRow.aiPreferences as Record<string, unknown>),
            plannedDays: [
              {
                dayNumber: 1,
                activities: [
                  {
                    placeId: 'p-fallback',
                    placeName: 'Fallback Stop',
                    startTime: '09:00',
                    endTime: '11:00',
                    durationMinutes: 120,
                    visitOrder: 1,
                  },
                ],
              },
            ],
          },
        } as unknown as ItineraryRow,
        'stranger-1',
      );
      expect(outsiderDetail.tourBriefing).toEqual({
        leaderName: 'Anh An',
        leaderPhone: null,
        meetingPoint: 'Sảnh',
        notes: null,
      });
      expect(outsiderDetail.days[0].activities[0].placeId).toBe('p-fallback');
    });
  });
});

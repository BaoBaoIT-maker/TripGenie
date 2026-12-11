import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AppLocale, DEFAULT_LOCALE } from '../../../common/i18n/locale.util';
import { ITINERARY_PLANNING_CONFIG } from '../../../config/itinerary-planning.config';
import { PRICING_CONFIG } from '../../../config/pricing.config';
import { WEATHER_DEFAULTS } from '../../../config/weather.config';
import {
  TripWeatherResponse,
  buildWeatherGuidance,
} from '../../weather/weather.constants';
import { buildSeasonalDayWeather } from '../../weather/seasonal-climate';
import {
  WeatherService,
  resolveItineraryCoordinates,
} from '../../weather/weather.service';
import {
  TransitModeEnum,
  UpdateItineraryDto,
  UpdateTourBriefingDto,
} from '../dto/generate-itinerary.dto';
import { ItineraryAccessService } from './itinerary-access.service';
import { TransitService } from './transit.service';
import { normalizeTourBriefing } from './tour-briefing.util';
import {
  DETAIL_INCLUDE,
  ItineraryDetail,
  MS_PER_DAY,
  computeDayDateIso,
  computeRowTotalDays,
  computeScaledPartyBudget,
  computeTotalDays,
  projectItineraryDetail,
  readStoredPlan,
  toLiveCostItem,
} from './itinerary-budget.util';

/**
 * Handles itinerary lifecycle mutations, listing, cloning, metadata/budget updates,
 * transit mode switches, cover photos, tour briefings, and weather queries.
 */
@Injectable()
export class ItineraryManagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transitService: TransitService,
    private readonly accessService: ItineraryAccessService,
    @Optional() private readonly weatherService?: WeatherService,
  ) {}

  /**
   * List itineraries belonging ONLY to the currently authenticated user.
   */
  async listItineraries(
    userId?: string,
    scope: 'OWNED' | 'JOINED' = 'OWNED',
  ): Promise<ItineraryDetail[]> {
    if (!userId) {
      return [];
    }
    const where: Prisma.ItineraryWhereInput =
      scope === 'JOINED'
        ? {
            creatorId: { not: userId },
            deletedAt: null,
            tripGroup: {
              members: {
                some: { userId },
              },
            },
          }
        : {
            creatorId: userId,
            deletedAt: null,
          };

    const rows = await this.prisma.itinerary.findMany({
      where,
      include: DETAIL_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: ITINERARY_PLANNING_CONFIG.LIMITS.LIST_ITINERARIES_MAX,
    });
    return rows.map((r) => projectItineraryDetail(r, userId));
  }

  /**
   * Soft-delete an itinerary.
   */
  async deleteItinerary(
    id: string,
    requesterId?: string,
  ): Promise<{ success: boolean; id: string }> {
    await this.accessService.assertCanEdit(id, requesterId);

    await this.prisma.itinerary.update({
      where: { id },
      data: { deletedAt: new Date() },
    });

    return { success: true, id };
  }

  /**
   * Soft-delete multiple itineraries owned by the requester at once.
   */
  async bulkDeleteItineraries(
    ids: string[],
    requesterId?: string,
  ): Promise<{ success: boolean; count: number }> {
    if (!ids || ids.length === 0) {
      return { success: true, count: 0 };
    }
    if (!requesterId) {
      throw new UnauthorizedException('Vui lòng đăng nhập để xóa lịch trình.');
    }

    const result = await this.prisma.itinerary.updateMany({
      where: {
        id: { in: ids },
        creatorId: requesterId,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
      },
    });

    return { success: true, count: result.count };
  }

  /**
   * Clone an itinerary into a new independent trip.
   */
  async cloneItinerary(id: string, userId?: string): Promise<ItineraryDetail> {
    if (!userId) {
      throw new UnauthorizedException(
        'Vui lòng đăng nhập để nhân bản lịch trình.',
      );
    }

    const source = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      include: DETAIL_INCLUDE,
    });

    if (!source) {
      throw new NotFoundException('Không tìm thấy lịch trình để sao chép.');
    }

    if (!source.isPublic && source.creatorId !== userId) {
      throw new ForbiddenException(
        'Không thể sao chép lịch trình riêng tư của người khác.',
      );
    }

    const effectiveCreatorId = userId;
    const rawPrefs =
      typeof source.aiPreferences === 'object' &&
      source.aiPreferences !== null &&
      !Array.isArray(source.aiPreferences)
        ? { ...(source.aiPreferences as Record<string, unknown>) }
        : {};
    if (source.creatorId !== effectiveCreatorId) {
      delete rawPrefs.tourBriefing;
    }

    const cloned = await this.prisma.$transaction(async (tx) => {
      const newItin = await tx.itinerary.create({
        data: {
          creatorId: effectiveCreatorId,
          title: `${source.title} (Bản sao)`,
          description: source.description,
          destination: source.destination,
          areaId: source.areaId,
          startDate: source.startDate,
          endDate: source.endDate,
          totalBudget: source.totalBudget,
          budgetLevel: source.budgetLevel,
          estimatedCost: source.estimatedCost,
          isAiGenerated: false,
          aiPreferences: rawPrefs as unknown as Prisma.InputJsonValue,
          status: 'DRAFT',
          isPublic: false,
          clonedFromId: source.id,
          totalPlaces: source.totalPlaces,
          partySize:
            source.partySize ?? PRICING_CONFIG.PARTY_SCALING.MIN_PARTY_SIZE,
        },
      });

      if (source.destinations && source.destinations.length > 0) {
        await tx.itineraryDestination.createMany({
          data: source.destinations.map((d) => ({
            itineraryId: newItin.id,
            placeId: d.placeId,
            dayNumber: d.dayNumber,
            visitOrder: d.visitOrder,
            startTime: d.startTime,
            endTime: d.endTime,
            estimatedDurationMinutes: d.estimatedDurationMinutes,
            estimatedCost: d.estimatedCost,
            notes: d.notes,
          })),
        });
      }

      if (source.lodgings && source.lodgings.length > 0) {
        await tx.itineraryLodging.createMany({
          data: source.lodgings.map((l) => ({
            itineraryId: newItin.id,
            nightNumber: l.nightNumber,
            placeId: l.placeId,
            isAutoSuggested: l.isAutoSuggested,
          })),
        });
      }

      // ponytail: direct tx update of communityPost.cloneCount couples itinerary planner to community table. Upgrade to domain event (ItineraryClonedEvent) with outbox if community is ever split into a microservice.
      await tx.communityPost.updateMany({
        where: { itineraryId: source.id, deletedAt: null },
        data: { cloneCount: { increment: 1 } },
      });

      return newItin;
    });

    const row = await this.prisma.itinerary.findFirst({
      where: { id: cloned.id, deletedAt: null },
      include: DETAIL_INCLUDE,
    });
    if (!row) {
      throw new NotFoundException(`Itinerary with id "${cloned.id}" not found`);
    }
    return projectItineraryDetail(row, effectiveCreatorId);
  }

  /**
   * Update the intercity transit mode of an itinerary and recalculate budget breakdown.
   */
  async updateTransitMode(
    id: string,
    newTransitMode: TransitModeEnum,
    userId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<ItineraryDetail> {
    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      include: DETAIL_INCLUDE,
    });

    if (!row) {
      throw new NotFoundException(`Itinerary with id "${id}" not found`);
    }
    if (row.creatorId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền chỉnh sửa phương tiện của lịch trình này.',
      );
    }

    const stored = readStoredPlan(row.aiPreferences);
    const originCity = stored.originCity || PRICING_CONFIG.DEFAULTS.ORIGIN_CITY;
    const destCity =
      row.destination || stored.destCity || PRICING_CONFIG.DEFAULTS.DEST_CITY;
    const departDate =
      row.startDate?.toISOString().slice(0, 10) ||
      new Date().toISOString().slice(0, 10);
    const returnDate = row.endDate?.toISOString().slice(0, 10) || undefined;

    const intercityTransit =
      await this.transitService.calculateIntercityTransit({
        originCity,
        destCity,
        transitMode: newTransitMode,
        budgetLevel: row.budgetLevel || stored.budgetLevel,
        departDate,
        returnDate,
        locale,
      });

    const { unitBase, scaled: budgetBreakdown } = computeScaledPartyBudget({
      stored,
      liveCostItems: row.destinations.map((d) =>
        toLiveCostItem(d, row.budgetLevel),
      ),
      totalDays: computeRowTotalDays(row, stored),
      budgetLevel: row.budgetLevel,
      destination: row.destination,
      partySize: row.partySize,
      currentRowPartySize: row.partySize,
      overrideTransitRoundTrip: intercityTransit.estimatedPriceRoundTrip,
      overrideIntercityMode: intercityTransit.mode,
    });
    const { totalEstimated } = budgetBreakdown;

    const updatedAiPreferences = {
      ...(typeof row.aiPreferences === 'object' && row.aiPreferences !== null
        ? row.aiPreferences
        : {}),
      transitMode: newTransitMode,
      intercityTransit,
      baseBudgetBreakdown: unitBase,
      budgetBreakdown,
    };

    const updated = await this.prisma.itinerary.update({
      where: { id },
      data: {
        totalBudget: totalEstimated,
        estimatedCost: totalEstimated,
        aiPreferences: updatedAiPreferences as unknown as Prisma.InputJsonValue,
      },
      include: DETAIL_INCLUDE,
    });

    return projectItineraryDetail(updated, userId);
  }

  private async loadOwnedPreferences(
    id: string,
    userId: string | undefined,
    forbiddenMessage: string,
  ): Promise<Record<string, unknown>> {
    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      select: { creatorId: true, aiPreferences: true },
    });
    if (!row) {
      throw new NotFoundException(
        'Không tìm thấy lịch trình hoặc lịch trình đã bị xóa.',
      );
    }
    if (row.creatorId !== userId) {
      throw new ForbiddenException(forbiddenMessage);
    }
    return { ...readStoredPlan(row.aiPreferences) };
  }

  async updateCoverPhoto(id: string, coverPhoto: string, userId?: string) {
    const current = await this.loadOwnedPreferences(
      id,
      userId,
      'Bạn không có quyền thay đổi ảnh bìa của lịch trình này.',
    );

    const updated = await this.prisma.itinerary.update({
      where: { id },
      data: {
        aiPreferences: {
          ...current,
          coverPhoto,
          coverImage: coverPhoto,
        },
      },
      include: DETAIL_INCLUDE,
    });

    return projectItineraryDetail(updated, userId);
  }

  async updateTourBriefing(
    id: string,
    dto: UpdateTourBriefingDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    const current = await this.loadOwnedPreferences(
      id,
      userId,
      'Bạn không có quyền chỉnh sửa thông tin đoàn của lịch trình này.',
    );

    const updated = await this.prisma.itinerary.update({
      where: { id },
      data: {
        aiPreferences: {
          ...current,
          tourBriefing: normalizeTourBriefing(dto),
        } as unknown as Prisma.InputJsonValue,
      },
      include: DETAIL_INCLUDE,
    });

    return projectItineraryDetail(updated, userId);
  }

  /**
   * Update trip metadata atomically (`title`, `description`, `dates`, `partySize`).
   */
  async updateItineraryMeta(
    id: string,
    dto: UpdateItineraryDto,
    userId?: string,
  ): Promise<ItineraryDetail> {
    const hasTitle = dto.title !== undefined;
    const hasDescription = dto.description !== undefined;
    const hasPartySize = dto.partySize !== undefined;
    const hasDates = dto.startDate !== undefined || dto.endDate !== undefined;

    if (!hasTitle && !hasDescription && !hasPartySize && !hasDates) {
      throw new BadRequestException(
        'Vui lòng cung cấp ít nhất một thông tin cần cập nhật.',
      );
    }

    if (hasPartySize) {
      await this.accessService.assertOwner(id, userId);
    } else {
      await this.accessService.assertCanEdit(id, userId);
    }

    let normalizedTitle: string | undefined;
    if (hasTitle) {
      normalizedTitle = dto.title!.trim();
      if (!normalizedTitle) {
        throw new BadRequestException(
          'Tiêu đề lịch trình không được để trống.',
        );
      }
    }

    let parsedStart: Date | undefined;
    let parsedEnd: Date | undefined;
    let newSpanDays: number | undefined;

    if (hasDates) {
      if (!dto.startDate || !dto.endDate) {
        throw new BadRequestException(
          'Vui lòng cung cấp cả ngày bắt đầu và ngày kết thúc.',
        );
      }
      parsedStart = new Date(`${dto.startDate}T00:00:00.000Z`);
      parsedEnd = new Date(`${dto.endDate}T00:00:00.000Z`);
      if (isNaN(parsedStart.getTime()) || isNaN(parsedEnd.getTime())) {
        throw new BadRequestException(
          'Ngày bắt đầu hoặc ngày kết thúc không hợp lệ.',
        );
      }
      if (parsedEnd < parsedStart) {
        throw new BadRequestException(
          'Ngày kết thúc không thể trước ngày bắt đầu.',
        );
      }
      newSpanDays =
        Math.round((parsedEnd.getTime() - parsedStart.getTime()) / MS_PER_DAY) +
        1;
      if (newSpanDays > ITINERARY_PLANNING_CONFIG.LIMITS.MANUAL_MAX_TRIP_DAYS) {
        throw new BadRequestException(
          `Thời gian chuyến đi tối đa là ${ITINERARY_PLANNING_CONFIG.LIMITS.MANUAL_MAX_TRIP_DAYS} ngày.`,
        );
      }
    }

    if (newSpanDays !== undefined) {
      if (dto.dayShiftMode === 'trim') {
        await this.prisma.itineraryDestination.deleteMany({
          where: { itineraryId: id, dayNumber: { gt: newSpanDays } },
        });
      } else {
        await this.prisma.itineraryDestination.updateMany({
          where: { itineraryId: id, dayNumber: { gt: newSpanDays } },
          data: { dayNumber: newSpanDays },
        });
      }
    }

    const updateData: Prisma.ItineraryUpdateInput = {};
    if (normalizedTitle !== undefined) {
      updateData.title = normalizedTitle;
    }
    if (hasDescription) {
      const trimmedDesc = dto.description!.trim();
      updateData.description = trimmedDesc.length > 0 ? trimmedDesc : null;
    }
    if (parsedStart && parsedEnd) {
      updateData.startDate = parsedStart;
      updateData.endDate = parsedEnd;
    }

    if (hasPartySize || hasDates) {
      const row = await this.prisma.itinerary.findFirst({
        where: { id, deletedAt: null },
        include: DETAIL_INCLUDE,
      });
      if (!row) {
        throw new NotFoundException(`Itinerary with id "${id}" not found`);
      }
      const targetPartySize =
        dto.partySize ??
        row.partySize ??
        PRICING_CONFIG.PARTY_SCALING.MIN_PARTY_SIZE;
      const budgetUpdate = this.buildPartySizeUpdate(
        {
          ...row,
          startDate: parsedStart ?? row.startDate,
          endDate: parsedEnd ?? row.endDate,
        },
        targetPartySize,
      );
      Object.assign(updateData, budgetUpdate);
    }

    const updated = await this.prisma.itinerary.update({
      where: { id },
      data: updateData,
      include: DETAIL_INCLUDE,
    });

    return projectItineraryDetail(updated, userId);
  }

  async updatePartySize(
    id: string,
    rawPartySize: number,
    userId?: string,
  ): Promise<ItineraryDetail> {
    return this.updateItineraryMeta(id, { partySize: rawPartySize }, userId);
  }

  private buildPartySizeUpdate(
    row: Prisma.ItineraryGetPayload<{ include: typeof DETAIL_INCLUDE }>,
    rawPartySize: number,
  ): Prisma.ItineraryUpdateInput {
    const partySize = Math.max(
      PRICING_CONFIG.PARTY_SCALING.MIN_PARTY_SIZE,
      Math.min(
        PRICING_CONFIG.PARTY_SCALING.MAX_PARTY_SIZE,
        Math.trunc(rawPartySize),
      ),
    );
    const stored = readStoredPlan(row.aiPreferences);

    const { unitBase, scaled: budgetBreakdown } = computeScaledPartyBudget({
      stored,
      liveCostItems: row.destinations.map((d) =>
        toLiveCostItem(d, row.budgetLevel),
      ),
      totalDays: computeRowTotalDays(row, stored),
      budgetLevel: row.budgetLevel,
      destination: row.destination,
      partySize,
      currentRowPartySize: row.partySize,
    });
    const { totalEstimated } = budgetBreakdown;

    const updatedAiPreferences = {
      ...(typeof row.aiPreferences === 'object' && row.aiPreferences !== null
        ? row.aiPreferences
        : {}),
      baseBudgetBreakdown: unitBase,
      budgetBreakdown,
    };

    return {
      partySize,
      totalBudget: totalEstimated,
      estimatedCost: totalEstimated,
      aiPreferences: updatedAiPreferences as unknown as Prisma.InputJsonValue,
    };
  }

  async getWeatherById(
    id: string,
    requesterId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
  ): Promise<TripWeatherResponse> {
    await this.accessService.assertCanView(id, requesterId);

    const row = await this.prisma.itinerary.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        destination: true,
        startDate: true,
        endDate: true,
        aiPreferences: true,
        area: {
          select: {
            bboxMinLat: true,
            bboxMaxLat: true,
            bboxMinLng: true,
            bboxMaxLng: true,
          },
        },
        destinations: {
          select: {
            dayNumber: true,
            place: { select: { latitude: true, longitude: true } },
          },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`Itinerary with id "${id}" not found`);
    }

    const stored = readStoredPlan(row.aiPreferences);
    const scheduledDayNumbers = [
      ...(row.destinations || []).map((d) => d.dayNumber || 0),
      ...(stored.plannedDays || []).map((d) => d.dayNumber || 0),
    ];
    const totalDays = computeTotalDays(
      row.startDate,
      row.endDate,
      scheduledDayNumbers,
    );

    let coords = resolveItineraryCoordinates(row);
    if (!coords && row.destination) {
      try {
        const resolved = await this.transitService.resolveCityLocation(
          row.destination,
        );
        if (resolved?.lat && resolved?.lng) {
          coords = { lat: resolved.lat, lng: resolved.lng };
        }
      } catch {
        // Seasonal fallback works without coordinates
      }
    }

    if (!this.weatherService) {
      const month = (row.startDate ?? new Date()).getUTCMonth() + 1;
      const days = Array.from({ length: totalDays }, (_, i) =>
        buildSeasonalDayWeather({
          dayNumber: i + 1,
          date: computeDayDateIso(row.startDate, i + 1),
          destination: row.destination,
          month,
        }),
      );
      return {
        destination: row.destination,
        coordinates: coords,
        timezone: WEATHER_DEFAULTS.TIMEZONE,
        hasForecastDays: false,
        days,
        guidance: buildWeatherGuidance(days),
      };
    }

    return this.weatherService.getTripWeather({
      lat: coords?.lat,
      lng: coords?.lng,
      destination: row.destination,
      startDate: row.startDate,
      totalDays,
      locale,
    });
  }
}

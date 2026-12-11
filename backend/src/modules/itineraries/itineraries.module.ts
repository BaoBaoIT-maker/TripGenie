import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ItinerariesController } from './itineraries.controller';
import { TripCompanionsController } from './trip-companions.controller';
import { TripCompanionsService } from './trip-companions.service';
import { TripCompanionsRepository } from './trip-companions.repository';
import { TripProposalsService } from './trip-proposals.service';
import { TripProposalsController } from './trip-proposals.controller';
import { ItineraryPlannerService } from './services/itinerary-planner.service';
import { ItineraryLodgingService } from './services/itinerary-lodging.service';
import { ItineraryManagementService } from './services/itinerary-management.service';
import { ItineraryAccessService } from './services/itinerary-access.service';
import { TransitService } from './services/transit.service';
import { FlightTransitStrategy } from './services/transit/strategies/flight.strategy';
import { BusTransitStrategy } from './services/transit/strategies/bus.strategy';
import { TrainTransitStrategy } from './services/transit/strategies/train.strategy';
import { RoadTransitStrategy } from './services/transit/strategies/road.strategy';
import { TransitModeEnum } from './dto/generate-itinerary.dto';
import { GeminiPlannerService } from './services/gemini-planner.service';
import { ItineraryEventsService } from './events/itinerary-events.service';
import { CopilotToolsService } from './copilot/copilot-tools.service';
import { CopilotAgentService } from './copilot/copilot-agent.service';
import { CopilotSummaryProcessor } from './copilot/copilot-summary.processor';
import { COPILOT_SUMMARY_QUEUE } from './copilot/copilot.types';
import { PrismaModule } from '../../database/prisma.module';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import { WeatherModule } from '../weather/weather.module';

@Module({
  imports: [
    PrismaModule,
    WeatherModule,
    BullModule.registerQueue({
      name: COPILOT_SUMMARY_QUEUE,
    }),
  ],
  controllers: [
    ItinerariesController,
    TripCompanionsController,
    TripProposalsController,
  ],
  providers: [
    FlightTransitStrategy,
    BusTransitStrategy,
    TrainTransitStrategy,
    {
      provide: INJECT_TOKENS.TRANSIT_STRATEGIES,
      useFactory: (
        flight: FlightTransitStrategy,
        bus: BusTransitStrategy,
        train: TrainTransitStrategy,
      ) => [
        flight,
        bus,
        train,
        new RoadTransitStrategy(TransitModeEnum.PERSONAL_MOTORBIKE),
        new RoadTransitStrategy(TransitModeEnum.PERSONAL_CAR),
      ],
      inject: [FlightTransitStrategy, BusTransitStrategy, TrainTransitStrategy],
    },
    TripCompanionsRepository,
    TripCompanionsService,
    TripProposalsService,
    ItineraryEventsService,
    ItineraryAccessService,
    ItineraryLodgingService,
    ItineraryManagementService,
    ItineraryPlannerService,
    TransitService,
    GeminiPlannerService,
    CopilotToolsService,
    CopilotAgentService,
    CopilotSummaryProcessor,
  ],
  exports: [
    TripCompanionsService,
    TripCompanionsRepository,
    TripProposalsService,
    ItineraryEventsService,
    ItineraryAccessService,
    ItineraryLodgingService,
    ItineraryManagementService,
    ItineraryPlannerService,
    TransitService,
    CopilotToolsService,
    CopilotAgentService,
  ],
})
export class ItinerariesModule {}

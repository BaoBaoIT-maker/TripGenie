import { Module } from '@nestjs/common';
import { PlacesController } from './places.controller';
import { PlacesService } from './places.service';
import { PlaceReviewsService } from './services/place-reviews.service';
import { PlaceEnrichmentService } from './services/place-enrichment.service';
import { PlacesRepository } from './places.repository';
import { GeminiEmbeddingService } from './services/gemini-embedding.service';
import { NominatimService } from './services/nominatim.service';
import { GeoModule } from '../geo/geo.module';
import { PrismaModule } from '../../database/prisma.module';
import { CommunityModule } from '../community/community.module';
import { AdminModule } from '../admin/admin.module';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';

@Module({
  imports: [GeoModule, PrismaModule, CommunityModule, AdminModule],
  controllers: [PlacesController],
  providers: [
    PlacesService,
    PlaceReviewsService,
    PlaceEnrichmentService,
    NominatimService,
    {
      provide: INJECT_TOKENS.PLACE_REPOSITORY,
      useClass: PlacesRepository,
    },
    {
      provide: INJECT_TOKENS.EMBEDDING_SERVICE,
      useClass: GeminiEmbeddingService,
    },
  ],
  exports: [
    PlacesService,
    PlaceReviewsService,
    PlaceEnrichmentService,
    NominatimService,
    INJECT_TOKENS.PLACE_REPOSITORY,
    INJECT_TOKENS.EMBEDDING_SERVICE,
  ],
})
export class PlacesModule {}

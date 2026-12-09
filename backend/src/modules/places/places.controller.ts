import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '@/common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '@/common/guards/roles.guard';
import { Roles } from '@/common/decorators/roles.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RateLimit } from '@/common/decorators/rate-limit.decorator';
import { RateLimitTier } from '@/config/rate-limit.config';
import { RawUploadFile } from '../community/interfaces/media-storage.interface';
import { PLACE_PHOTO_CONTRIBUTION_CONFIG } from './places.constants';
import { ContributePlacePhotoDto } from './dto/contribute-place-photo.dto';
import {
  CreatePlaceReviewDto,
  QueryPlaceReviewsDto,
  UpdatePlaceReviewDto,
} from './dto/place-reviews.dto';
import { PlacesService } from './places.service';
import { parseLocale } from '../../common/i18n/locale.util';
import { PlaceReviewsService } from './services/place-reviews.service';
import { PlaceEnrichmentService } from './services/place-enrichment.service';
import {
  EnrichPlacesDto,
  EnrichPlacesResult,
  EnrichPlaceTagsDto,
  EnrichPlaceTagsResult,
} from './dto/enrich-places.dto';
import { SearchPlacesDto } from './dto/search-places.dto';
import { NearbyPlacesDto } from './dto/nearby-places.dto';
import {
  SemanticSearchDto,
  SyncEmbeddingsDto,
} from './dto/semantic-search.dto';
import { GeoJsonFeatureCollection } from '../geo/interfaces/geo.interface';
import {
  PaginatedPlacesResponseDto,
  PlaceDetailDto,
  PlaceItemDto,
  CategoryItemDto,
  TravelAreaItemDto,
} from './dto/place-response.dto';

@Controller('places')
export class PlacesController {
  constructor(
    private readonly placesService: PlacesService,
    private readonly placeReviewsService: PlaceReviewsService,
    private readonly placeEnrichmentService: PlaceEnrichmentService,
  ) {}

  /**
   * Search and filter places based on multi-criteria filter form.
   * Public endpoint.
   */
  @Get('search')
  @HttpCode(HttpStatus.OK)
  async searchPlaces(
    @Query() dto: SearchPlacesDto,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<PaginatedPlacesResponseDto> {
    return acceptLanguage
      ? this.placesService.searchPlaces(dto, parseLocale(acceptLanguage))
      : this.placesService.searchPlaces(dto);
  }

  /**
   * Search places and return as standard RFC 7946 GeoJSON FeatureCollection.
   * Public endpoint for interactive map rendering.
   */
  @Get('geojson')
  @HttpCode(HttpStatus.OK)
  async searchPlacesGeoJson(
    @Query() dto: SearchPlacesDto,
  ): Promise<GeoJsonFeatureCollection> {
    return this.placesService.searchPlacesGeoJson(dto);
  }

  /**
   * Natural language semantic search using Gemini Vector Embeddings & pgvector.
   * Public endpoint.
   */
  @Get('semantic-search')
  @HttpCode(HttpStatus.OK)
  async searchSemantic(
    @Query() dto: SemanticSearchDto,
  ): Promise<PlaceItemDto[]> {
    return this.placesService.searchSemantic(dto);
  }

  /**
   * Quick endpoint to find nearby places using GPS coordinates.
   * Public endpoint.
   */
  @Get('nearby')
  @HttpCode(HttpStatus.OK)
  async getNearbyPlaces(
    @Query() dto: NearbyPlacesDto,
  ): Promise<PlaceItemDto[]> {
    return this.placesService.getNearbyPlaces(dto);
  }

  /**
   * Sync and generate vector embeddings for places without embeddings.
   */
  @UseGuards(AuthGuard('jwt')) // burns Gemini quota: authenticated callers only
  @Post('sync-embeddings')
  @HttpCode(HttpStatus.OK)
  async syncEmbeddings(
    @Body() dto: SyncEmbeddingsDto,
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    return this.placesService.syncEmbeddings(dto);
  }

  /**
   * Batch-translate active places missing target locale translations via Gemini.
   * Admin-only endpoint.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Post('enrich-translations')
  @HttpCode(HttpStatus.OK)
  async enrichTranslations(
    @Body() dto: EnrichPlacesDto,
  ): Promise<EnrichPlacesResult> {
    return this.placeEnrichmentService.enrichMissingTranslations(dto);
  }

  /**
   * Batch-enrich active places with grounded semantic tags from factual metadata & reviews.
   * Admin-only endpoint.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Post('enrich-tags')
  @HttpCode(HttpStatus.OK)
  async enrichTags(
    @Body() dto: EnrichPlaceTagsDto,
  ): Promise<EnrichPlaceTagsResult> {
    return this.placeEnrichmentService.enrichMissingTags(dto);
  }

  /**
   * List all categories for the frontend filter form and navigation pills.
   * Public endpoint.
   */
  @Get('categories')
  @HttpCode(HttpStatus.OK)
  async getCategories(): Promise<CategoryItemDto[]> {
    return this.placesService.getCategories();
  }

  /**
   * List active travel areas for the destination dropdown.
   * Public endpoint.
   */
  @Get('travel-areas')
  @HttpCode(HttpStatus.OK)
  async getTravelAreas(): Promise<TravelAreaItemDto[]> {
    return this.placesService.getTravelAreas();
  }

  /**
   * Contribute a real photo for a place (images only; videos strictly rejected).
   * Stored with PENDING status until approved by Admin.
   * POST /api/v1/places/:id/photos/contribute
   */
  @Post(':id/photos/contribute')
  @UseGuards(JwtAuthGuard)
  @RateLimit({ tier: RateLimitTier.MEDIA_UPLOAD })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: PLACE_PHOTO_CONTRIBUTION_CONFIG.MAX_FILE_SIZE_BYTES,
      },
    }),
  )
  @HttpCode(HttpStatus.CREATED)
  async contributePlacePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
    @UploadedFile() file: RawUploadFile,
    @Body() dto: ContributePlacePhotoDto,
  ) {
    return this.placesService.contributePlacePhoto(
      id,
      userId,
      file,
      dto.caption,
    );
  }

  /**
   * List community reviews & rating summary for a place.
   * Public endpoint; when logged in, also returns viewer's `myReview`.
   */
  @Get(':id/reviews')
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getPlaceReviews(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: QueryPlaceReviewsDto,
    @CurrentUser('id') viewerId?: string,
  ) {
    return this.placeReviewsService.getPlaceReviews(id, query, viewerId);
  }

  /**
   * Create a review (1 review per user per place).
   */
  @Post(':id/reviews')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async createPlaceReview(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreatePlaceReviewDto,
  ) {
    return this.placeReviewsService.createReview(userId, id, dto);
  }

  /**
   * Update the current user's review on a place.
   */
  @Patch(':id/reviews/:reviewId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updatePlaceReview(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('reviewId', new ParseUUIDPipe({ version: '4' })) reviewId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdatePlaceReviewDto,
  ) {
    return this.placeReviewsService.updateReview(userId, id, reviewId, dto);
  }

  /**
   * Delete a review (strictly owner-only).
   */
  @Delete(':id/reviews/:reviewId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async deletePlaceReview(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('reviewId', new ParseUUIDPipe({ version: '4' })) reviewId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.placeReviewsService.deleteReview(userId, id, reviewId);
  }

  /**
   * Get full details of a place by its UUID.
   * Public endpoint; when logged in, also includes the viewer's own PENDING contributed photos.
   */
  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getPlaceById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('id') viewerId?: string,
  ): Promise<PlaceDetailDto> {
    return this.placesService.getPlaceById(id, viewerId);
  }
}

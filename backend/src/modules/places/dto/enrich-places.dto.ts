import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import {
  AppLocale,
  SUPPORTED_LOCALES,
} from '../../../common/i18n/locale.util';
import type { PlaceTranslationFields } from '../../../common/i18n/locale.util';
import { PLACE_ENRICHMENT_CONFIG } from '../places.constants';

export class EnrichPlacesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PLACE_ENRICHMENT_CONFIG.MAX_HTTP_LIMIT)
  limit?: number = PLACE_ENRICHMENT_CONFIG.DEFAULT_HTTP_LIMIT;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  areaId?: number;

  @IsOptional()
  @IsArray()
  @IsIn(SUPPORTED_LOCALES, { each: true })
  locales?: AppLocale[];

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  syncEmbeddings?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  dryRun?: boolean;
}

export interface EnrichPlacesBatchProgress {
  batchIndex: number;
  totalBatches: number;
  batchProcessed: number;
  batchEnriched: number;
  batchFailed: number;
  totalEnriched: number;
}

export interface EnrichPlacesOptions {
  limit?: number;
  areaId?: number;
  placeIds?: string[];
  locales?: AppLocale[];
  syncEmbeddings?: boolean;
  dryRun?: boolean;
  onBatchProgress?: (progress: EnrichPlacesBatchProgress) => void;
}

export interface EnrichedPlaceSample {
  id: string;
  name: string;
  address: string;
  translations: Record<string, PlaceTranslationFields>;
}

export interface EnrichPlacesResult {
  processed: number;
  enriched: number;
  skipped: number;
  failed: number;
  embeddings?: { processed: number; succeeded: number; failed: number };
  samples?: EnrichedPlaceSample[];
}

export class EnrichPlaceTagsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PLACE_ENRICHMENT_CONFIG.MAX_HTTP_LIMIT)
  limit?: number = PLACE_ENRICHMENT_CONFIG.DEFAULT_HTTP_LIMIT;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  areaId?: number;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  force?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  syncEmbeddings?: boolean;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  dryRun?: boolean;
}

export interface EnrichPlaceTagsOptions {
  limit?: number;
  areaId?: number;
  placeIds?: string[];
  force?: boolean;
  syncEmbeddings?: boolean;
  dryRun?: boolean;
  onBatchProgress?: (progress: EnrichPlacesBatchProgress) => void;
}

export interface EnrichedTagSample {
  id: string;
  name: string;
  address: string;
  addedTags: string[];
  tags: string[];
}

export interface EnrichPlaceTagsResult {
  processed: number;
  enriched: number;
  skipped: number;
  failed: number;
  embeddings?: { processed: number; succeeded: number; failed: number };
  samples?: EnrichedTagSample[];
}

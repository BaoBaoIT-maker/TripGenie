import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  PLACE_REVIEW_CONFIG,
  PLACE_REVIEW_VALIDATION_MESSAGES,
} from '../places.constants';

export enum PlaceReviewSortMode {
  NEWEST = 'newest',
  HIGHEST = 'highest',
  LOWEST = 'lowest',
}

export class QueryPlaceReviewsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PLACE_REVIEW_CONFIG.MAX_LIMIT)
  limit?: number = PLACE_REVIEW_CONFIG.DEFAULT_LIMIT;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PLACE_REVIEW_CONFIG.MIN_RATING)
  @Max(PLACE_REVIEW_CONFIG.MAX_RATING)
  rating?: number;

  @IsOptional()
  @IsEnum(PlaceReviewSortMode)
  sort?: PlaceReviewSortMode = PlaceReviewSortMode.NEWEST;
}

export class CreatePlaceReviewDto {
  @Type(() => Number)
  @IsInt({ message: PLACE_REVIEW_VALIDATION_MESSAGES.INVALID_RATING })
  @Min(PLACE_REVIEW_CONFIG.MIN_RATING)
  @Max(PLACE_REVIEW_CONFIG.MAX_RATING)
  rating: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(PLACE_REVIEW_CONFIG.MAX_COMMENT_LENGTH, {
    message: PLACE_REVIEW_VALIDATION_MESSAGES.COMMENT_TOO_LONG,
  })
  comment?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PLACE_REVIEW_CONFIG.MAX_IMAGES, {
    message: PLACE_REVIEW_VALIDATION_MESSAGES.TOO_MANY_IMAGES,
  })
  @IsString({ each: true })
  images?: string[];
}

export class UpdatePlaceReviewDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: PLACE_REVIEW_VALIDATION_MESSAGES.INVALID_RATING })
  @Min(PLACE_REVIEW_CONFIG.MIN_RATING)
  @Max(PLACE_REVIEW_CONFIG.MAX_RATING)
  rating?: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(PLACE_REVIEW_CONFIG.MAX_COMMENT_LENGTH, {
    message: PLACE_REVIEW_VALIDATION_MESSAGES.COMMENT_TOO_LONG,
  })
  comment?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PLACE_REVIEW_CONFIG.MAX_IMAGES, {
    message: PLACE_REVIEW_VALIDATION_MESSAGES.TOO_MANY_IMAGES,
  })
  @IsString({ each: true })
  images?: string[];
}

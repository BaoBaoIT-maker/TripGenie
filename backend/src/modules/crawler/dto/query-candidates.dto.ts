import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { CandidateImportStatus, CandidateReviewStatus } from '@prisma/client';
import { CRAWLER_LIMITS } from '../crawler.constants';

export class QueryCandidatesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = CRAWLER_LIMITS.DEFAULT_PAGE;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CRAWLER_LIMITS.MAX_PAGE_LIMIT)
  limit: number = CRAWLER_LIMITS.DEFAULT_LIMIT;

  @IsOptional()
  @IsEnum(CandidateReviewStatus)
  reviewStatus?: CandidateReviewStatus;

  @IsOptional()
  @IsEnum(CandidateImportStatus)
  importStatus?: CandidateImportStatus;

  @IsOptional()
  @IsString()
  search?: string;
}

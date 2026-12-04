import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { CandidateReviewStatus } from '@prisma/client';

export class ReviewCandidatesDto {
  @IsOptional()
  @IsBoolean()
  applyToAllPending?: boolean;

  @ValidateIf((o: ReviewCandidatesDto) => !o.applyToAllPending)
  @IsArray()
  @ArrayMinSize(1, { message: 'Cần chọn ít nhất 1 ứng viên để duyệt.' })
  @ArrayMaxSize(200, { message: 'Mỗi lần duyệt tối đa 200 ứng viên.' })
  @IsUUID('4', { each: true, message: 'ID ứng viên phải là UUID v4 hợp lệ.' })
  candidateIds?: string[];

  @IsEnum(CandidateReviewStatus, {
    message: 'Trạng thái duyệt phải là PENDING, APPROVED hoặc REJECTED.',
  })
  reviewStatus!: CandidateReviewStatus;
}

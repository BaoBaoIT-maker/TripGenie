import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsUUID,
} from 'class-validator';
import { CRAWLER_LIMITS } from '../crawler.constants';

export class ImportCandidatesDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CRAWLER_LIMITS.IMPORT_BATCH_SIZE, {
    message: 'Mỗi lần nạp tối đa 500 ứng viên.',
  })
  @IsUUID('4', { each: true, message: 'ID ứng viên phải là UUID v4 hợp lệ.' })
  candidateIds?: string[];
}

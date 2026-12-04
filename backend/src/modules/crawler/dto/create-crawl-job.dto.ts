import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  CRAWLER_LIMITS,
  CRAWLER_SUPPORTED_PROVINCES,
  CRAWLER_SUPPORTED_TOPICS,
  CrawlerTopic,
} from '../crawler.constants';

const VALID_PROVINCES = CRAWLER_SUPPORTED_PROVINCES.map((p) => p.key);

export class CreateCrawlJobDto {
  @IsNotEmpty({ message: 'Vui lòng chọn tỉnh/thành phố cần cào dữ liệu.' })
  @IsString()
  @IsIn(VALID_PROVINCES, {
    message: `Tỉnh/thành không hợp lệ. Các tỉnh hỗ trợ: ${VALID_PROVINCES.join(', ')}`,
  })
  province!: string;

  @IsOptional()
  @IsString()
  @IsIn(CRAWLER_SUPPORTED_TOPICS, {
    message: `Danh mục/chủ đề không hợp lệ. Các chủ đề hỗ trợ: ${CRAWLER_SUPPORTED_TOPICS.join(', ')}`,
  })
  topic: CrawlerTopic = 'ALL';

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số lượng địa điểm mục tiêu phải là số nguyên.' })
  @Min(CRAWLER_LIMITS.MIN_TOTAL, {
    message: `Số lượng tối thiểu là ${CRAWLER_LIMITS.MIN_TOTAL} địa điểm.`,
  })
  @Max(CRAWLER_LIMITS.MAX_TOTAL, {
    message: `Số lượng tối đa mỗi lần cào là ${CRAWLER_LIMITS.MAX_TOTAL} địa điểm.`,
  })
  targetTotal: number = CRAWLER_LIMITS.DEFAULT_TOTAL;

  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'Từ khóa tùy chỉnh không vượt quá 200 ký tự.' })
  customQuery?: string;

  @IsOptional()
  @IsBoolean()
  headless: boolean = true;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

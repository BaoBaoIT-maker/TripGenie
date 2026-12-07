import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from '../../database/prisma.module';
import { RedisModule } from '../../database/redis.module';
import { AdminModule } from '../admin/admin.module';
import { PlacesModule } from '../places/places.module';
import { CRAWLER_QUEUE_NAME } from './crawler.constants';
import { CrawlerRepository } from './crawler.repository';
import { AdminCrawlerService } from './admin-crawler.service';
import { AdminCrawlerController } from './admin-crawler.controller';

@Module({
  imports: [
    PrismaModule,
    RedisModule,
    AdminModule,
    PlacesModule,
    BullModule.registerQueue({
      name: CRAWLER_QUEUE_NAME,
    }),
  ],
  controllers: [AdminCrawlerController],
  providers: [CrawlerRepository, AdminCrawlerService],
  exports: [CrawlerRepository, AdminCrawlerService],
})
export class CrawlerModule {}

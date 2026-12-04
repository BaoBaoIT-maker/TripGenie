import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module';
import { RedisModule } from '../../database/redis.module';
import { CrawlerRepository } from './crawler.repository';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    PrismaModule,
    RedisModule,
  ],
  providers: [CrawlerRepository],
  exports: [CrawlerRepository, PrismaModule, RedisModule],
})
export class WorkerModule {}

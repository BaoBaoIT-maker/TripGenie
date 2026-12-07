import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AdminCrawlerService } from './admin-crawler.service';
import { CreateCrawlJobDto } from './dto/create-crawl-job.dto';
import { QueryCrawlJobsDto } from './dto/query-crawl-jobs.dto';
import { QueryCandidatesDto } from './dto/query-candidates.dto';
import { ReviewCandidatesDto } from './dto/review-candidates.dto';
import { ImportCandidatesDto } from './dto/import-candidates.dto';
import { Patch } from '@nestjs/common';

@Controller('admin/crawler')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminCrawlerController {
  constructor(private readonly adminCrawlerService: AdminCrawlerService) {}

  @Get('options')
  getOptions() {
    return this.adminCrawlerService.getOptions();
  }

  @Get('worker-status')
  getWorkerStatus() {
    return this.adminCrawlerService.getWorkerStatus();
  }

  @Post('worker/start')
  @HttpCode(HttpStatus.OK)
  startWorker() {
    return this.adminCrawlerService.startWorker();
  }

  @Post('jobs')
  @HttpCode(HttpStatus.CREATED)
  createJob(@Body() dto: CreateCrawlJobDto, @CurrentUser('id') userId: string) {
    return this.adminCrawlerService.createJob(dto, userId);
  }

  @Get('jobs')
  listJobs(@Query() query: QueryCrawlJobsDto) {
    return this.adminCrawlerService.listJobs(query);
  }

  @Get('jobs/:id')
  getJobById(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminCrawlerService.getJobById(id);
  }

  @Post('jobs/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelJob(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.adminCrawlerService.cancelJob(id, userId);
  }

  @Post('jobs/:id/retry')
  @HttpCode(HttpStatus.OK)
  retryJob(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.adminCrawlerService.retryJob(id, userId);
  }

  @Get('jobs/:id/logs')
  getJobLogs(@Param('id', ParseUUIDPipe) id: string) {
    return this.adminCrawlerService.getJobLogs(id);
  }

  @Get('jobs/:id/candidates')
  listCandidates(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QueryCandidatesDto,
  ) {
    return this.adminCrawlerService.listCandidates(id, query);
  }

  @Patch('jobs/:id/candidates/review')
  reviewCandidates(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewCandidatesDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.adminCrawlerService.reviewCandidates(id, dto, userId);
  }

  @Post('jobs/:id/import')
  importCandidates(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImportCandidatesDto,
  ) {
    return this.adminCrawlerService.importCandidates(id, dto);
  }
}

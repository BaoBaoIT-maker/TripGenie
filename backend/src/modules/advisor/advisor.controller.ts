import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequestLocale } from '../../common/decorators/request-locale.decorator';
import { AppLocale } from '../../common/i18n/locale.util';
import { RateLimit } from '../../common/decorators/rate-limit.decorator';
import { RateLimitTier } from '../../config/rate-limit.config';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { getAdvisorFallbackMessages } from './advisor.constants';
import { AdvisorService } from './advisor.service';
import { AdvisorChatDto } from './advisor.types';

@Controller('advisor')
export class AdvisorController {
  constructor(private readonly advisorService: AdvisorService) {}

  /**
   * POST /api/v1/advisor/chat
   * Executes the Agentic RAG AI Travel Advisor conversation turn.
   */
  @UseGuards(JwtAuthGuard)
  @RateLimit({ tier: RateLimitTier.AI_CHAT })
  @Post('chat')
  @HttpCode(HttpStatus.OK)
  async chat(
    @Body() dto: AdvisorChatDto,
    @CurrentUser('id') userId: string,
    @RequestLocale() locale: AppLocale,
  ) {
    return this.advisorService.chat(dto, userId, locale);
  }

  /**
   * POST /api/v1/advisor/chat/stream
   * Streams Agentic RAG tool statuses, discovered places, and text deltas over SSE.
   */
  @UseGuards(JwtAuthGuard)
  @RateLimit({ tier: RateLimitTier.AI_CHAT })
  @Post('chat/stream')
  @HttpCode(HttpStatus.OK)
  async chatStream(
    @Body() dto: AdvisorChatDto,
    @CurrentUser('id') userId: string,
    @RequestLocale() locale: AppLocale,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const abortController = new AbortController();
    const handleClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', handleClose);

    const writeEvent = (event: { type: string }) => {
      if (res.writableEnded || abortController.signal.aborted) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await this.advisorService.chat(dto, userId, locale, {
        onEvent: writeEvent,
        signal: abortController.signal,
      });
    } catch (err) {
      if (!res.writableEnded && !abortController.signal.aborted) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : getAdvisorFallbackMessages(locale).NETWORK_ERROR;
        writeEvent({ type: 'error', message } as { type: string; message: string });
      }
    } finally {
      res.off('close', handleClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  /**
   * GET /api/v1/advisor/sessions
   * Lists recent general AI Advisor sessions for the authenticated user.
   */
  @UseGuards(OptionalJwtAuthGuard)
  @Get('sessions')
  async getSessions(@CurrentUser('id') userId?: string) {
    return this.advisorService.getUserSessions(userId);
  }

  /**
   * GET /api/v1/advisor/sessions/:id/messages
   * Retrieves chronological messages (with places) for a specific session.
   */
  @UseGuards(JwtAuthGuard)
  @Get('sessions/:id/messages')
  async getSessionMessages(
    @Param('id', ParseUUIDPipe) sessionId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.advisorService.getSessionMessages(sessionId, userId);
  }

  /**
   * DELETE /api/v1/advisor/sessions/:id
   * Deletes a chat session and all its associated messages.
   */
  @UseGuards(JwtAuthGuard)
  @Delete('sessions/:id')
  async deleteSession(
    @Param('id', ParseUUIDPipe) sessionId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.advisorService.deleteSession(sessionId, userId);
  }
}

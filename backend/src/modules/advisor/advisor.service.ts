import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import axios, { AxiosInstance } from 'axios';
import { PrismaService } from '../../database/prisma.service';
import {
  buildAlternatingGeminiContents,
  GeminiContent,
  GeminiPart,
} from '../../common/utils/gemini-contents.util';
import { AppLocale, DEFAULT_LOCALE } from '../../common/i18n/locale.util';
import { CopilotAgentService } from '../itineraries/copilot/copilot-agent.service';
import { AdvisorToolsService } from './advisor-tools.service';
import {
  ADVISOR_CONSTANTS,
  ADVISOR_FUNCTION_DECLARATIONS,
  AdvisorToolName,
  getAdvisorFallbackMessages,
  getAdvisorSystemPrompt,
  getFormattedCurrentTemporalContext,
} from './advisor.constants';
import {
  AdvisorChatDto,
  AdvisorChatResponse,
  AdvisorChatStreamOptions,
  AdvisorMessageHistoryItem,
  AdvisorPlaceSummary,
  AdvisorSessionSummary,
} from './advisor.types';

interface PersistedAdvisorMetadata {
  places?: AdvisorPlaceSummary[];
}

interface CachedAdvisorAnswer {
  reply: string;
  places: AdvisorPlaceSummary[];
  expiresAt: number;
}

@Injectable()
export class AdvisorService {
  private readonly logger = new Logger(AdvisorService.name);
  private readonly apiKey: string;
  private readonly modelName: string;
  private readonly baseUrl: string;
  private readonly httpClient: AxiosInstance;

  // ponytail: Bounded in-memory LRU Map for context-free initial queries (ceiling: single Render container RAM ~200KB for 100 entries; upgrade path: Redis cache when upgraded to paid Redis tier).
  private readonly initialQueryCache = new Map<string, CachedAdvisorAnswer>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly advisorTools: AdvisorToolsService,
    @Optional()
    private readonly copilotAgent?: CopilotAgentService,
  ) {
    this.apiKey = this.configService.get<string>('GEMINI_API_KEY', '');
    this.modelName = this.configService.get<string>(
      'GEMINI_MODEL',
      ADVISOR_CONSTANTS.DEFAULT_MODEL,
    );
    this.baseUrl = this.configService.get<string>(
      'GEMINI_BASE_URL',
      ADVISOR_CONSTANTS.GEMINI_BASE_URL,
    );
    this.httpClient = axios.create({
      timeout: ADVISOR_CONSTANTS.API_TIMEOUT_MS,
    });
  }

  /**
   * Executes the Agentic RAG multi-turn ReAct conversation loop with Circuit Breaker protection,
   * Observation Masking, Bounded LRU Cache for initial queries, and BullMQ Delta Summarization.
   */
  async chat(
    dto: AdvisorChatDto,
    userId?: string,
    locale: AppLocale = DEFAULT_LOCALE,
    streamOpts?: AdvisorChatStreamOptions,
  ): Promise<AdvisorChatResponse> {
    const emit = streamOpts?.onEvent;
    const signal = streamOpts?.signal;
    const cleanMessage = dto.message.trim();
    const fallbackMessages = getAdvisorFallbackMessages(locale);
    const session = await this.resolveSession(
      cleanMessage,
      userId,
      dto.sessionId,
    );

    emit?.({ type: 'session', sessionId: session.id });

    if (!this.apiKey) {
      this.logger.warn('GEMINI_API_KEY is missing in AdvisorService.');
      emit?.({ type: 'delta', text: fallbackMessages.MISSING_API_KEY });
      emit?.({
        type: 'done',
        sessionId: session.id,
        reply: fallbackMessages.MISSING_API_KEY,
        places: [],
      });
      return {
        sessionId: session.id,
        reply: fallbackMessages.MISSING_API_KEY,
        places: [],
      };
    }

    // 1. Load sliding-window history before executing the turn
    const recentRows = await this.prisma.aiChatMessage.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: 'desc' },
      take: ADVISOR_CONSTANTS.SLIDING_WINDOW_SIZE,
    });
    const historyRows = recentRows.reverse();

    const isInitialTurn = historyRows.length === 0 && !session.summary;
    const cachedHit = isInitialTurn
      ? this.getCachedInitialAnswer(cleanMessage, locale)
      : undefined;

    let finalReply = '';
    let places: AdvisorPlaceSummary[] = [];
    const executedToolCalls: Array<{
      name: string;
      args: Record<string, unknown>;
    }> = [];
    let wasAborted = false;
    let hadNetworkError = false;

    if (cachedHit) {
      this.logger.debug(
        `[Advisor LRU Cache Hit] Serving initial query from RAM for session ${session.id}`,
      );
      finalReply = cachedHit.reply;
      places = cachedHit.places;
      if (places.length > 0) {
        emit?.({ type: 'places', places });
      }
      if (finalReply) {
        emit?.({ type: 'delta', text: finalReply });
      }
    } else {
      // 2. Build temporal-anchored System Prompt (with long-term session.summary) & conversation contents
      const { currentDate, dayOfWeek } = getFormattedCurrentTemporalContext(
        new Date(),
        locale,
      );
      const systemInstruction = getAdvisorSystemPrompt(
        currentDate,
        dayOfWeek,
        session.summary,
        locale,
      );
      const contents: GeminiContent[] = this.buildGeminiContents(
        historyRows,
        cleanMessage,
      );

      const modelPath = this.modelName.startsWith('models/')
        ? this.modelName
        : `models/${this.modelName}`;
      const url = `${this.baseUrl}/${modelPath}:generateContent?key=${this.apiKey}`;
      const streamUrl = `${this.baseUrl}/${modelPath}:streamGenerateContent?alt=sse&key=${this.apiKey}`;

      const collectedPlacesMap = new Map<string, AdvisorPlaceSummary>();
      let turnCount = 0;
      let streamedTurnText = '';

      const invokeGeminiTurn = async (
        payload: unknown,
      ): Promise<GeminiPart[]> => {
        if (emit) {
          streamedTurnText = '';
          return this.streamGeminiWithRetry(
            streamUrl,
            payload,
            (delta) => {
              streamedTurnText += delta;
              emit({ type: 'delta', text: delta });
            },
            signal,
          );
        }
        const response = await this.postGeminiWithRetry(url, payload);
        return response.data?.candidates?.[0]?.content?.parts || [];
      };

      try {
        while (turnCount < ADVISOR_CONSTANTS.MAX_TOOL_TURNS) {
          if (signal?.aborted) {
            wasAborted = true;
            break;
          }

          emit?.({ type: 'status', step: 'thinking' });

          const candidateParts = await invokeGeminiTurn({
            contents,
            systemInstruction: {
              parts: [{ text: systemInstruction }],
            },
            tools: [{ functionDeclarations: ADVISOR_FUNCTION_DECLARATIONS }],
            generationConfig: {
              temperature: ADVISOR_CONSTANTS.TEMPERATURE,
            },
          });

          const functionCallParts = candidateParts.filter(
            (part) => part.functionCall && part.functionCall.name,
          );

          // Early break when Gemini produces a final text answer without tool calls
          if (functionCallParts.length === 0) {
            finalReply = (
              emit
                ? streamedTurnText ||
                  candidateParts.map((part) => part.text || '').join('\n')
                : candidateParts.map((part) => part.text || '').join('\n')
            ).trim();
            break;
          }

          // Append the model's functionCall request turn to contents (preserving thoughtSignature)
          contents.push({
            role: 'model',
            parts: candidateParts,
          });

          emit?.({
            type: 'status',
            step: 'tool',
            toolName: functionCallParts[0].functionCall!.name as AdvisorToolName,
          });

          // Execute all requested tool calls concurrently via Promise.all
          const currentTurnNumber = turnCount + 1;
          const toolExecutions = await Promise.all(
            functionCallParts.map(async (part) => {
              const call = part.functionCall!;
              const args = call.args || {};
              this.logger.log(
                `[Advisor Turn ${currentTurnNumber}] Executing tool "${call.name}" with args: ${JSON.stringify(args)}`,
              );
              const outcome = await this.advisorTools.executeTool(
                call.name,
                args,
              );
              return { callName: call.name, args, outcome };
            }),
          );

          const functionResponseParts: GeminiPart[] = [];
          let addedNewPlace = false;
          for (const { callName, args, outcome } of toolExecutions) {
            executedToolCalls.push({ name: callName, args });

            for (const place of outcome.discoveredPlaces) {
              collectedPlacesMap.set(place.id, place);
              addedNewPlace = true;
            }

            functionResponseParts.push({
              functionResponse: {
                name: callName,
                response: outcome.toolResponsePayload,
              },
            });
          }

          if (addedNewPlace && collectedPlacesMap.size > 0) {
            emit?.({
              type: 'places',
              places: Array.from(collectedPlacesMap.values()),
            });
          }

          // Feed functionResponse back to Gemini for the next reasoning step
          contents.push({
            role: 'user',
            parts: functionResponseParts,
          });

          turnCount++;
        }

        // Circuit Breaker: If MAX_TOOL_TURNS was reached and Gemini still hasn't produced text,
        // force a final synthesis call WITHOUT tool declarations.
        if (
          !wasAborted &&
          !signal?.aborted &&
          !finalReply &&
          turnCount >= ADVISOR_CONSTANTS.MAX_TOOL_TURNS
        ) {
          this.logger.warn(
            `Advisor Circuit Breaker triggered after ${turnCount} tool turns for session ${session.id}. Forcing final synthesis.`,
          );
          emit?.({ type: 'status', step: 'thinking' });
          const synthesisParts = await invokeGeminiTurn({
            contents,
            systemInstruction: {
              parts: [{ text: systemInstruction }],
            },
            generationConfig: {
              temperature: ADVISOR_CONSTANTS.TEMPERATURE,
            },
          });

          const textFromParts = (
            emit
              ? streamedTurnText ||
                synthesisParts.map((part) => part.text || '').join('\n')
              : synthesisParts.map((part) => part.text || '').join('\n')
          ).trim();
          finalReply =
            textFromParts || fallbackMessages.CIRCUIT_BREAKER_TRIGGERED;
          if (!streamedTurnText && emit) {
            emit({ type: 'delta', text: finalReply });
          }
        }

        if (!wasAborted && !signal?.aborted && !finalReply) {
          finalReply = fallbackMessages.CIRCUIT_BREAKER_TRIGGERED;
          emit?.({ type: 'delta', text: finalReply });
        }
      } catch (error) {
        if (signal?.aborted || this.isAbortError(error)) {
          wasAborted = true;
          finalReply = streamedTurnText.trim();
        } else {
          hadNetworkError = true;
          const err = error as Error;
          this.logger.error(
            `Advisor Gemini API Error: ${err.message}`,
            err.stack,
          );
          const partialReply = streamedTurnText.trim();
          // Preserve partial streamed text if received before the drop; never overwrite buffer with fallback error
          finalReply = partialReply || fallbackMessages.NETWORK_ERROR;
          emit?.({ type: 'error', message: fallbackMessages.NETWORK_ERROR });
        }
      }

      places = Array.from(collectedPlacesMap.values());

      if (wasAborted) {
        this.logger.debug(
          `Advisor stream aborted by client for session ${session.id}.`,
        );
        return {
          sessionId: session.id,
          reply: finalReply,
          places,
        };
      }

      if (isInitialTurn && !hadNetworkError && finalReply) {
        this.setCachedInitialAnswer(cleanMessage, locale, {
          reply: finalReply,
          places,
          expiresAt: Date.now() + ADVISOR_CONSTANTS.LRU_CACHE_TTL_MS,
        });
      }
    }

    const metadataPayload: PersistedAdvisorMetadata = {
      places: places.length > 0 ? places : undefined,
    };

    // 3. Atomically persist USER message, AGENT response, and session messageCount (Single DRY exit path)
    await this.prisma.$transaction([
      this.prisma.aiChatMessage.create({
        data: {
          sessionId: session.id,
          sender: 'USER',
          content: cleanMessage,
        },
      }),
      this.prisma.aiChatMessage.create({
        data: {
          sessionId: session.id,
          sender: 'AGENT',
          content: finalReply,
          modelName: this.modelName,
          toolCalls:
            executedToolCalls.length > 0
              ? (JSON.parse(
                  JSON.stringify(executedToolCalls),
                ) as Prisma.InputJsonValue)
              : undefined,
          toolResults:
            places.length > 0
              ? (JSON.parse(
                  JSON.stringify(metadataPayload),
                ) as Prisma.InputJsonValue)
              : undefined,
        },
      }),
      this.prisma.aiChatSession.update({
        where: { id: session.id },
        data: {
          messageCount: { increment: 2 },
        },
      }),
    ]);

    // 4. Reuse existing CopilotAgentService BullMQ delta-summarization engine when threshold is reached (AGENTS.md Rung 2)
    if (
      this.copilotAgent &&
      session.messageCount + 2 >= ADVISOR_CONSTANTS.SUMMARIZATION_THRESHOLD
    ) {
      this.copilotAgent
        .enqueueSessionSummarization(session.id)
        .catch((err: Error) =>
          this.logger.warn(
            `Advisor background summarization warning: ${err.message}`,
          ),
        );
    }

    if (!hadNetworkError) {
      emit?.({
        type: 'done',
        sessionId: session.id,
        reply: finalReply,
        places,
      });
    }

    return {
      sessionId: session.id,
      reply: finalReply,
      places,
    };
  }

  /**
   * Lists recent general AI Advisor sessions (linkedItineraryId IS NULL) for the user.
   */
  async getUserSessions(userId?: string): Promise<AdvisorSessionSummary[]> {
    if (!userId) {
      return [];
    }

    const sessions = await this.prisma.aiChatSession.findMany({
      where: {
        userId,
        linkedItineraryId: null,
        NOT: { contextCity: ADVISOR_CONSTANTS.GUEST_SESSION_MARKER },
      },
      orderBy: { createdAt: 'desc' },
      take: ADVISOR_CONSTANTS.MAX_SESSIONS_LIST,
    });

    return sessions.map((s) => ({
      id: s.id,
      title: s.title || ADVISOR_CONSTANTS.DEFAULT_SESSION_TITLE,
      messageCount: s.messageCount,
      updatedAt: s.createdAt,
    }));
  }

  /**
   * Retrieves chronological message history (including saved place cards) for a session.
   */
  async getSessionMessages(
    sessionId: string,
    userId?: string,
  ): Promise<AdvisorMessageHistoryItem[]> {
    const session = await this.prisma.aiChatSession.findFirst({
      where: {
        id: sessionId,
        linkedItineraryId: null,
      },
    });

    if (!session) {
      throw new NotFoundException('Không tìm thấy phiên trò chuyện.');
    }

    this.assertSessionOwnership(session, userId);

    const messages = await this.prisma.aiChatMessage.findMany({
      where: { sessionId: session.id },
      orderBy: { createdAt: 'asc' },
      take: ADVISOR_CONSTANTS.MAX_HISTORY_MESSAGES,
    });

    return messages.map((msg) => {
      const metadata = (msg.toolResults || {}) as PersistedAdvisorMetadata;
      return {
        id: msg.id,
        sender: msg.sender === 'USER' ? 'user' : 'agent',
        content: msg.content || '',
        places: Array.isArray(metadata.places) ? metadata.places : undefined,
        createdAt: msg.createdAt,
      };
    });
  }

  /**
   * Deletes an Advisor chat session and its cascaded messages.
   */
  async deleteSession(
    sessionId: string,
    userId?: string,
  ): Promise<{ deleted: boolean }> {
    const session = await this.prisma.aiChatSession.findFirst({
      where: {
        id: sessionId,
        linkedItineraryId: null,
      },
    });

    if (!session) {
      throw new NotFoundException('Không tìm thấy phiên trò chuyện để xóa.');
    }

    this.assertSessionOwnership(session, userId);

    await this.prisma.aiChatSession.delete({
      where: { id: session.id },
    });

    return { deleted: true };
  }

  private assertSessionOwnership(
    session: { userId: string; contextCity?: string | null },
    userId?: string,
  ): void {
    const isGuestSession =
      session.contextCity === ADVISOR_CONSTANTS.GUEST_SESSION_MARKER;
    if (!isGuestSession && session.userId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập phiên trò chuyện này.',
      );
    }
  }

  private async resolveSession(
    firstMessage: string,
    userId?: string,
    sessionId?: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException(
        'Vui lòng đăng nhập để trò chuyện với Cố Vấn AI.',
      );
    }

    if (sessionId) {
      const existing = await this.prisma.aiChatSession.findFirst({
        where: {
          id: sessionId,
          linkedItineraryId: null,
        },
      });
      if (existing) {
        if (existing.userId !== userId) {
          throw new ForbiddenException(
            'Bạn không có quyền truy cập phiên trò chuyện này.',
          );
        }
        return existing;
      }
    }

    const maxLen = ADVISOR_CONSTANTS.SESSION_TITLE_MAX_LENGTH;
    const derivedTitle =
      firstMessage.length > maxLen
        ? `${firstMessage.slice(0, maxLen - 3)}...`
        : firstMessage || ADVISOR_CONSTANTS.DEFAULT_SESSION_TITLE;

    return this.prisma.aiChatSession.create({
      data: {
        userId,
        linkedItineraryId: null,
        title: derivedTitle,
        contextCity: ADVISOR_CONSTANTS.DEFAULT_CONTEXT_CITY,
      },
    });
  }

  /**
   * Builds Gemini conversation history with Observation Masking & strict role alternation.
   */
  private buildGeminiContents(
    history: Array<{
      sender: string;
      content: string | null;
      toolResults?: Prisma.JsonValue;
    }>,
    currentMessage: string,
  ): GeminiContent[] {
    return buildAlternatingGeminiContents(history, currentMessage, (row) => {
      const text = row.content || '';
      if (row.sender === 'AGENT' && row.toolResults) {
        const meta = row.toolResults as PersistedAdvisorMetadata;
        if (Array.isArray(meta.places) && meta.places.length > 0) {
          const placeRefs = meta.places
            .map((p) => `${p.name} (placeId: ${p.id})`)
            .join(', ');
          return `${text}\n[Mã địa điểm đã gợi ý: ${placeRefs}]`;
        }
      }
      return text;
    });
  }

  private normalizeCacheKey(message: string, locale: AppLocale): string {
    return `${locale}:${message
      .toLowerCase()
      .replace(/[?!.,;:\s]+/g, ' ')
      .trim()}`;
  }

  private getCachedInitialAnswer(
    message: string,
    locale: AppLocale,
  ): CachedAdvisorAnswer | undefined {
    const key = this.normalizeCacheKey(message, locale);
    const entry = this.initialQueryCache.get(key);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.initialQueryCache.delete(key);
      return undefined;
    }

    // Refresh insertion order for true LRU behavior
    this.initialQueryCache.delete(key);
    this.initialQueryCache.set(key, entry);
    return entry;
  }

  private setCachedInitialAnswer(
    message: string,
    locale: AppLocale,
    value: CachedAdvisorAnswer,
  ): void {
    const key = this.normalizeCacheKey(message, locale);
    if (this.initialQueryCache.has(key)) {
      this.initialQueryCache.delete(key);
    } else if (
      this.initialQueryCache.size >= ADVISOR_CONSTANTS.LRU_CACHE_MAX_ENTRIES
    ) {
      const oldestKey = this.initialQueryCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.initialQueryCache.delete(oldestKey);
      }
    }
    this.initialQueryCache.set(key, value);
  }

  private async withGeminiRetry<T>(
    label: string,
    execute: () => Promise<T>,
    canRetryAfterError: () => boolean = () => true,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= ADVISOR_CONSTANTS.MAX_RETRIES; attempt++) {
      try {
        return await execute();
      } catch (err) {
        lastError = err;
        const canRetry =
          attempt < ADVISOR_CONSTANTS.MAX_RETRIES &&
          canRetryAfterError() &&
          this.isRetryableGeminiError(err);
        if (!canRetry) {
          throw err;
        }
        const delayMs =
          ADVISOR_CONSTANTS.RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        this.logger.warn(
          `${label} (attempt ${attempt + 1}), retrying in ${delayMs}ms...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw lastError;
  }

  private async streamGeminiWithRetry(
    url: string,
    body: unknown,
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<GeminiPart[]> {
    let emittedAny = false;
    return this.withGeminiRetry(
      'Transient Gemini stream error',
      async () => {
        const response = await this.httpClient.post(url, body, {
          responseType: 'stream',
          signal,
        });
        const stream = response.data as AsyncIterable<Buffer | string>;
        const accumulatedParts: GeminiPart[] = [];
        let buffer = '';

        const processLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) return;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') return;

          let parsed: {
            candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
          };
          try {
            parsed = JSON.parse(jsonStr) as {
              candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
            };
          } catch {
            return;
          }

          const parts = parsed.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            if (part.functionCall) {
              accumulatedParts.push(part);
              continue;
            }
            if (part.text) {
              emittedAny = true;
              onDelta(part.text);
              const last = accumulatedParts[accumulatedParts.length - 1];
              if (last && typeof last.text === 'string' && !last.functionCall) {
                last.text += part.text;
              } else {
                accumulatedParts.push({ text: part.text });
              }
            } else if (part.thoughtSignature) {
              accumulatedParts.push(part);
            }
          }
        };

        for await (const chunk of stream) {
          if (signal?.aborted) break;
          buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line);
          }
        }
        if (buffer.trim() && !signal?.aborted) {
          processLine(buffer);
        }

        return accumulatedParts;
      },
      () => !emittedAny && !signal?.aborted,
    );
  }

  private isAbortError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const maybe = err as { name?: string; code?: string };
    return (
      maybe.name === 'CanceledError' ||
      maybe.name === 'AbortError' ||
      maybe.code === 'ERR_CANCELED'
    );
  }

  private postGeminiWithRetry(url: string, body: unknown) {
    return this.withGeminiRetry('Transient Gemini error', () =>
      this.httpClient.post(url, body),
    );
  }

  private isRetryableGeminiError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const maybeAxios = err as {
      response?: { status?: number };
      status?: number;
      code?: string;
    };
    const status = maybeAxios.response?.status ?? maybeAxios.status;
    if (
      typeof status === 'number' &&
      ADVISOR_CONSTANTS.RETRYABLE_HTTP_STATUSES.includes(status)
    ) {
      return true;
    }
    return (
      maybeAxios.code === 'ECONNABORTED' ||
      maybeAxios.code === 'ETIMEDOUT' ||
      maybeAxios.code === 'ECONNRESET'
    );
  }
}

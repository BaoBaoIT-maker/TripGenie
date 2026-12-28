import {
  Injectable,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { IEmbeddingService } from '../interfaces/embedding-service.interface';
import {
  PLACE_ENRICHMENT_CONFIG,
  PLACE_SEARCH_CONFIG,
} from '../places.constants';

@Injectable()
export class GeminiEmbeddingService implements IEmbeddingService {
  private readonly logger = new Logger(GeminiEmbeddingService.name);
  private readonly apiKey: string;
  private readonly modelName: string;
  private readonly httpClient: AxiosInstance;
  private readonly targetDimensions = 1536; // Matches PostgreSQL VECTOR(1536) schema

  // ponytail: single-instance LRU cache (200 entries) for recurring search query embeddings (~1.2MB RAM).
  // Ceiling: not shared across replicas; upgrade to Redis vector cache when running multi-instance horizontal scaling.
  private readonly queryCache = new Map<string, number[]>();

  constructor(private readonly configService: ConfigService) {
    this.apiKey = this.configService.get<string>('GEMINI_API_KEY', '');
    this.modelName = this.configService.get<string>(
      'GEMINI_EMBEDDING_MODEL',
      'models/gemini-embedding-2',
    );

    this.httpClient = axios.create({
      timeout: PLACE_SEARCH_CONFIG.EMBEDDING_TIMEOUT_MS,
    });
  }

  getModelName(): string {
    return this.modelName;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    if (!text || text.trim() === '') {
      throw new Error('Input text for embedding cannot be empty');
    }

    const cleanText = text.trim();
    const cacheKey = cleanText.toLowerCase();
    const cached = this.queryCache.get(cacheKey);
    if (cached) {
      // Refresh LRU recency order
      this.queryCache.delete(cacheKey);
      this.queryCache.set(cacheKey, cached);
      return cached;
    }

    const url = `${PLACE_ENRICHMENT_CONFIG.GEMINI_BASE_URL}/${this.modelName}:embedContent?key=${this.apiKey}`;

    try {
      const response = await this.httpClient.post<{
        embedding?: { values?: number[] };
      }>(url, {
        model: this.modelName,
        content: {
          parts: [{ text: cleanText }],
        },
        outputDimensionality: this.targetDimensions,
      });

      const values = response.data?.embedding?.values;
      if (!values || !Array.isArray(values) || values.length === 0) {
        throw new Error('Gemini API returned empty embedding vector');
      }

      if (
        this.queryCache.size >= PLACE_SEARCH_CONFIG.EMBEDDING_CACHE_MAX_SIZE
      ) {
        const [oldestKey] = this.queryCache.keys();
        if (oldestKey !== undefined) {
          this.queryCache.delete(oldestKey);
        }
      }
      this.queryCache.set(cacheKey, values);

      return values;
    } catch (error: unknown) {
      const httpErr = error as {
        response?: { status?: number; data?: { error?: { message?: string } } };
        message?: string;
      };
      const status = httpErr.response?.status;
      const details =
        httpErr.response?.data?.error?.message || httpErr.message || '';
      this.logger.error(
        `Failed to generate embedding (status: ${status}): ${details}`,
      );
      throw new InternalServerErrorException(
        `Gemini Embedding error: ${details}`,
      );
    }
  }

  /**
   * Generates embeddings in bulk via Gemini `:batchEmbedContents` with 429 retry-after backoff.
   */
  async generateEmbeddingsBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const cleanTexts = texts.map((t) => {
      const trimmed = t.trim();
      if (!trimmed) {
        throw new Error('Input text for embedding cannot be empty');
      }
      return trimmed;
    });

    const url = `${PLACE_ENRICHMENT_CONFIG.GEMINI_BASE_URL}/${this.modelName}:batchEmbedContents?key=${this.apiKey}`;
    const body = {
      requests: cleanTexts.map((text) => ({
        model: this.modelName,
        content: { parts: [{ text }] },
        outputDimensionality: this.targetDimensions,
      })),
    };

    for (
      let attempt = 0;
      attempt <= PLACE_ENRICHMENT_CONFIG.MAX_RETRIES;
      attempt++
    ) {
      try {
        const response = await this.httpClient.post<{
          embeddings?: Array<{ values?: number[] }>;
        }>(url, body, {
          timeout: PLACE_ENRICHMENT_CONFIG.REQUEST_TIMEOUT_MS,
        });
        const embeddings = response.data?.embeddings;
        if (
          !Array.isArray(embeddings) ||
          embeddings.length !== cleanTexts.length
        ) {
          throw new Error(
            `Gemini batchEmbedContents returned ${Array.isArray(embeddings) ? embeddings.length : 0}/${cleanTexts.length} vectors`,
          );
        }
        return embeddings.map((item, idx) => {
          if (!Array.isArray(item.values) || item.values.length === 0) {
            throw new Error(`Empty embedding vector at batch index ${idx}`);
          }
          return item.values;
        });
      } catch (error: unknown) {
        const httpErr = error as {
          response?: {
            status?: number;
            data?: { error?: { message?: string } };
          };
          message?: string;
        };
        const status = httpErr.response?.status;
        const details =
          httpErr.response?.data?.error?.message || httpErr.message || '';
        const retryable =
          status === 429 || (typeof status === 'number' && status >= 500);
        if (!retryable || attempt >= PLACE_ENRICHMENT_CONFIG.MAX_RETRIES) {
          this.logger.error(
            `Failed batchEmbedContents (${cleanTexts.length} items, status: ${status}): ${details}`,
          );
          throw new InternalServerErrorException(
            `Gemini Embedding batch error: ${details}`,
          );
        }
        const retryMatch = /retry in (\d+(?:\.\d+)?)s/i.exec(details);
        const delayMs = retryMatch
          ? Math.min(Math.ceil(Number(retryMatch[1]) * 1000) + 1000, 65_000)
          : PLACE_ENRICHMENT_CONFIG.RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        this.logger.warn(
          `batchEmbedContents hit ${status}, retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1}/${PLACE_ENRICHMENT_CONFIG.MAX_RETRIES})`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    throw new InternalServerErrorException(
      'Gemini Embedding batch exhausted retries',
    );
  }
}

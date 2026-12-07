import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import {
  AppLocale,
  DEFAULT_LOCALE,
  PlaceTranslationFields,
  SUPPORTED_LOCALES,
  isPlainRecord,
  parsePlaceTranslations,
} from '../../../common/i18n/locale.util';
import { PlacesService } from '../places.service';
import { PLACE_ENRICHMENT_CONFIG } from '../places.constants';
import {
  EnrichPlacesOptions,
  EnrichPlacesResult,
  EnrichedPlaceSample,
} from '../dto/enrich-places.dto';

interface CandidatePlaceRow {
  id: string;
  name: string;
  description: string | null;
  address: string;
  translations: unknown;
  category_name: string | null;
  area_name: string | null;
}

@Injectable()
export class PlaceEnrichmentService {
  private readonly logger = new Logger(PlaceEnrichmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly placesService: PlacesService,
  ) {}

  /**
   * Batch-translates active places missing target locale entries via Gemini structured JSON,
   * preserving existing locales and relying on `place_search_names` expression GIN indexing.
   *
   * ponytail: bounded worker-pool concurrency (`BATCH_CONCURRENCY`) keeps Gemini RPM predictable
   * without queueing infrastructure; upgrade path: dispatch chunks via BullMQ `CrawlJobType.PLACE_SYNC`
   * if scale exceeds 20k places.
   */
  async enrichMissingTranslations(
    options: EnrichPlacesOptions = {},
  ): Promise<EnrichPlacesResult> {
    const targetLocales = this.resolveTargetLocales(options.locales);
    if (targetLocales.length === 0) {
      return { processed: 0, enriched: 0, skipped: 0, failed: 0 };
    }

    const defaultLimit =
      options.placeIds && options.placeIds.length > 0
        ? options.placeIds.length
        : PLACE_ENRICHMENT_CONFIG.DEFAULT_HTTP_LIMIT;
    const limit = Math.max(1, Math.trunc(options.limit ?? defaultLimit));
    const candidates = await this.findCandidates(
      targetLocales,
      limit,
      options.areaId,
      options.placeIds,
    );

    if (candidates.length === 0) {
      return { processed: 0, enriched: 0, skipped: 0, failed: 0, samples: [] };
    }

    const apiKey = this.configService.get<string>('GEMINI_API_KEY', '').trim();
    if (!apiKey || apiKey === 'mock_key') {
      throw new ServiceUnavailableException(
        'GEMINI_API_KEY is not configured for place translation enrichment.',
      );
    }

    const batchSize = PLACE_ENRICHMENT_CONFIG.DEFAULT_BATCH_SIZE;
    const batches: CandidatePlaceRow[][] = [];
    for (let i = 0; i < candidates.length; i += batchSize) {
      batches.push(candidates.slice(i, i + batchSize));
    }

    const totalBatches = batches.length;
    const workerCount = Math.min(
      PLACE_ENRICHMENT_CONFIG.BATCH_CONCURRENCY,
      totalBatches,
    );

    let cursor = 0;
    let enriched = 0;
    let failed = 0;
    const samples: EnrichedPlaceSample[] = [];

    const runWorker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= totalBatches) break;

        const batchIndex = idx + 1;
        const batch = batches[idx];
        let batchEnriched = 0;
        let batchFailed = 0;

        try {
          const translatedMap = await this.translateBatchWithRetry(
            batch,
            targetLocales,
            apiKey,
          );

          const pendingUpdates: Array<{
            row: CandidatePlaceRow;
            merged: Record<string, PlaceTranslationFields>;
          }> = [];

          for (const row of batch) {
            const existing = parsePlaceTranslations(row.translations) ?? {};
            const rawCandidate = translatedMap.get(row.id);
            if (!rawCandidate) {
              batchFailed++;
              continue;
            }

            const sanitized = parsePlaceTranslations(rawCandidate);
            const filteredPatch: Record<string, PlaceTranslationFields> = {};
            for (const loc of targetLocales) {
              if (sanitized?.[loc]) {
                filteredPatch[loc] = sanitized[loc];
              }
            }

            if (Object.keys(filteredPatch).length === 0) {
              batchFailed++;
              continue;
            }

            const merged = { ...existing, ...filteredPatch };
            pendingUpdates.push({ row, merged });
          }

          if (pendingUpdates.length > 0 && !options.dryRun) {
            await this.prisma.$transaction(
              pendingUpdates.map(({ row, merged }) =>
                this.prisma.place.update({
                  where: { id: row.id },
                  data: {
                    translations: merged as unknown as Prisma.InputJsonValue,
                  },
                }),
              ),
            );
          }

          batchEnriched = pendingUpdates.length;
          enriched += batchEnriched;
          failed += batchFailed;

          for (const { row, merged } of pendingUpdates) {
            if (samples.length < PLACE_ENRICHMENT_CONFIG.MAX_SAMPLE_ITEMS) {
              samples.push({
                id: row.id,
                name: row.name,
                address: row.address,
                translations: merged,
              });
            }
          }
        } catch (err) {
          batchFailed = batch.length;
          failed += batch.length;
          this.logger.warn(
            `Place enrichment batch ${batchIndex}/${totalBatches} failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        options.onBatchProgress?.({
          batchIndex,
          totalBatches,
          batchProcessed: batch.length,
          batchEnriched,
          batchFailed,
          totalEnriched: enriched,
        });

        if (cursor < totalBatches) {
          await this.sleep(PLACE_ENRICHMENT_CONFIG.BATCH_DELAY_MS);
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    const skipped = Math.max(0, candidates.length - enriched - failed);

    let embeddings:
      | { processed: number; succeeded: number; failed: number }
      | undefined;
    if (options.syncEmbeddings && !options.dryRun && enriched > 0) {
      embeddings = await this.placesService.syncEmbeddings({
        limit: enriched,
        areaId: options.areaId,
      });
    }

    return {
      processed: candidates.length,
      enriched,
      skipped,
      failed,
      ...(embeddings ? { embeddings } : {}),
      samples,
    };
  }

  private resolveTargetLocales(requested?: AppLocale[]): AppLocale[] {
    const source =
      requested && requested.length > 0
        ? requested
        : [...PLACE_ENRICHMENT_CONFIG.TARGET_LOCALES];
    const unique = new Set<AppLocale>();
    for (const loc of source) {
      if (
        loc !== DEFAULT_LOCALE &&
        (SUPPORTED_LOCALES as readonly string[]).includes(loc)
      ) {
        unique.add(loc);
      }
    }
    return Array.from(unique);
  }

  private async findCandidates(
    targetLocales: AppLocale[],
    limit: number,
    areaId?: number,
    placeIds?: string[],
  ): Promise<CandidatePlaceRow[]> {
    const missingChecks = targetLocales.map(
      (loc) => Prisma.sql`NOT (p.translations ? ${loc})`,
    );
    const missingCondition = Prisma.sql`(p.translations IS NULL OR ${Prisma.join(missingChecks, ' OR ')})`;
    const areaFilter = areaId
      ? Prisma.sql`AND p.area_id = ${areaId}`
      : Prisma.empty;
    const placeFilter =
      placeIds && placeIds.length > 0
        ? Prisma.sql`AND p.id = ANY(${placeIds}::uuid[])`
        : Prisma.empty;

    return this.prisma.$queryRaw<CandidatePlaceRow[]>(Prisma.sql`
      SELECT
        p.id,
        p.name,
        p.description,
        p.address,
        p.translations,
        COALESCE(c.name_vi, c.name) AS category_name,
        COALESCE(ta.name_vi, ta.name) AS area_name
      FROM places p
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN travel_areas ta ON ta.id = p.area_id
      WHERE p.status = 'ACTIVE'
        AND p.deleted_at IS NULL
        AND ${missingCondition}
        ${areaFilter}
        ${placeFilter}
      ORDER BY p.review_count DESC NULLS LAST, p.created_at DESC
      LIMIT ${limit}
    `);
  }

  private async translateBatchWithRetry(
    batch: CandidatePlaceRow[],
    targetLocales: AppLocale[],
    apiKey: string,
  ): Promise<Map<string, unknown>> {
    let lastError: unknown;

    for (
      let attempt = 0;
      attempt <= PLACE_ENRICHMENT_CONFIG.MAX_RETRIES;
      attempt++
    ) {
      try {
        return await this.callGeminiBatch(batch, targetLocales, apiKey);
      } catch (err) {
        lastError = err;
        const canRetry =
          attempt < PLACE_ENRICHMENT_CONFIG.MAX_RETRIES &&
          this.isRetryableError(err);
        if (!canRetry) {
          throw err;
        }
        const delayMs =
          PLACE_ENRICHMENT_CONFIG.RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        await this.sleep(delayMs);
      }
    }

    throw lastError;
  }

  private async callGeminiBatch(
    batch: CandidatePlaceRow[],
    targetLocales: AppLocale[],
    apiKey: string,
  ): Promise<Map<string, unknown>> {
    const model =
      this.configService
        .get<string>('GEMINI_MODEL', PLACE_ENRICHMENT_CONFIG.DEFAULT_GEMINI_MODEL)
        .trim() || PLACE_ENRICHMENT_CONFIG.DEFAULT_GEMINI_MODEL;
    const modelPath = model.startsWith('models/') ? model : `models/${model}`;
    const url = `${PLACE_ENRICHMENT_CONFIG.GEMINI_BASE_URL}/${modelPath}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const prompt = this.buildPrompt(batch, targetLocales);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(PLACE_ENRICHMENT_CONFIG.REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      const err = new Error(
        `Gemini API returned ${response.status}: ${errorBody.slice(0, 300)}`,
      ) as Error & { status?: number };
      err.status = response.status;
      throw err;
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    if (!rawText.trim()) {
      throw new Error('Gemini returned empty translation payload.');
    }

    return this.parseGeminiBatchResponse(rawText);
  }

  private buildPrompt(
    batch: CandidatePlaceRow[],
    targetLocales: AppLocale[],
  ): string {
    const localeSpecs = targetLocales
      .map(
        (loc) =>
          `${loc} (${PLACE_ENRICHMENT_CONFIG.LOCALE_LABELS[loc] ?? loc})`,
      )
      .join(', ');

    const payload = batch.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category_name ?? undefined,
      area: row.area_name ?? undefined,
      address: row.address,
      description: row.description?.trim() || undefined,
    }));

    return [
      `You are a Vietnam travel localization editor. Translate the following travel places into: ${localeSpecs}.`,
      'Return ONLY a valid JSON array matching this exact schema:',
      '[{"id":"<uuid>","translations":{"<locale>":{"name":"...","description":"...","address":"..."}}}]',
      'Rules:',
      '1. Proper brand, restaurant, cafe, or shop names (e.g. "Bánh mì xíu mại A Hảo", "Phở Bằng", "Quán Bà Mua"): preserve the proper Vietnamese brand name cleanly; only translate generic descriptors when helpful (e.g. "Bánh Mì Xíu Mại A Hảo" or keep brand + clarify).',
      '2. Famous landmarks, bridges, beaches, pagodas, markets, museums, parks (e.g. "Cầu Rồng", "Bãi biển Mỹ Khê", "Chợ Bến Thành", "Chùa Linh Ứng"): translate into standard international English names ("Dragon Bridge", "My Khe Beach", "Ben Thanh Market", "Linh Ung Pagoda").',
      '3. description: concise, natural travel-guide translation preserving meaning. Omit the "description" key if the input has no description.',
      '4. address: clean international-readable Vietnam street address (remove diacritics on Vietnamese proper street names and localize administrative words: Phường -> Ward, Quận -> District, Huyện -> District, Tỉnh -> Province, Thành phố -> City, Việt Nam -> Vietnam).',
      '5. Include every input item id once.',
      `Input places JSON:\n${JSON.stringify(payload)}`,
    ].join('\n');
  }

  private parseGeminiBatchResponse(rawText: string): Map<string, unknown> {
    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed: unknown = JSON.parse(cleaned);
    let items: unknown[];

    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (
      isPlainRecord(parsed) &&
      (Array.isArray(parsed.items) ||
        Array.isArray(parsed.places) ||
        Array.isArray(parsed.results))
    ) {
      items = (parsed.items ?? parsed.places ?? parsed.results) as unknown[];
    } else {
      throw new Error('Unexpected Gemini JSON structure (expected array).');
    }

    const result = new Map<string, unknown>();
    for (const item of items) {
      if (!isPlainRecord(item) || typeof item.id !== 'string') continue;
      if (isPlainRecord(item.translations)) {
        result.set(item.id.trim(), item.translations);
      }
    }
    return result;
  }

  private isRetryableError(err: unknown): boolean {
    if (err && typeof err === 'object') {
      const maybeStatus = (err as { status?: number }).status;
      if (
        maybeStatus === 429 ||
        (typeof maybeStatus === 'number' && maybeStatus >= 500)
      ) {
        return true;
      }
      const name = (err as { name?: string }).name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        return true;
      }
    }
    return false;
  }

  protected sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

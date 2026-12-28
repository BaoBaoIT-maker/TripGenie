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
  EnrichPlacesBatchProgress,
  EnrichPlacesOptions,
  EnrichPlacesResult,
  EnrichedPlaceSample,
  EnrichPlaceTagsOptions,
  EnrichPlaceTagsResult,
  EnrichedTagSample,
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

interface CandidateTagPlaceRow {
  id: string;
  name: string;
  address: string;
  price_level: string | null;
  opening_hours: unknown;
  tags: string[] | null;
  category_name: string | null;
  area_name: string | null;
  review_comments: unknown;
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

    const apiKey = this.requireGeminiApiKey();
    const samples: EnrichedPlaceSample[] = [];

    const { enriched, failed } = await this.runBatchedWorkers(
      candidates,
      'Place translation enrichment',
      async (batch) => {
        const translatedMap = await this.translateBatchWithRetry(
          batch,
          targetLocales,
          apiKey,
        );

        const pendingUpdates: Array<{
          row: CandidatePlaceRow;
          merged: Record<string, PlaceTranslationFields>;
        }> = [];
        let batchFailed = 0;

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
          const ids = pendingUpdates.map(({ row }) => row.id);
          const payloads = pendingUpdates.map(({ merged }) =>
            JSON.stringify(merged),
          );
          await this.prisma.$executeRaw`
            UPDATE places AS p
            SET translations = u.translations::jsonb,
                updated_at = NOW()
            FROM UNNEST(${ids}::uuid[], ${payloads}::text[]) AS u(id, translations)
            WHERE p.id = u.id
          `;
        }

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

        return { batchEnriched: pendingUpdates.length, batchFailed };
      },
      options.onBatchProgress,
    );

    const skipped = Math.max(0, candidates.length - enriched - failed);

    let embeddings:
      { processed: number; succeeded: number; failed: number } | undefined;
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

  /**
   * Batch-enriches active places with grounded semantic tags extracted strictly from
   * factual metadata (name, category, address, price level, opening hours) and real user reviews,
   * then optionally forces re-embedding so vector search reflects the enriched tags.
   */
  async enrichMissingTags(
    options: EnrichPlaceTagsOptions = {},
  ): Promise<EnrichPlaceTagsResult> {
    const defaultLimit =
      options.placeIds && options.placeIds.length > 0
        ? options.placeIds.length
        : PLACE_ENRICHMENT_CONFIG.DEFAULT_HTTP_LIMIT;
    const limit = Math.max(1, Math.trunc(options.limit ?? defaultLimit));
    const candidates = await this.findTagCandidates(
      limit,
      options.areaId,
      options.placeIds,
      options.force,
    );

    if (candidates.length === 0) {
      return { processed: 0, enriched: 0, skipped: 0, failed: 0, samples: [] };
    }

    const apiKey = this.requireGeminiApiKey();
    const samples: EnrichedTagSample[] = [];
    const updatedPlaceIds: string[] = [];
    let skipped = 0;

    const { enriched, failed } = await this.runBatchedWorkers(
      candidates,
      'Place tag enrichment',
      async (batch) => {
        const tagMap = await this.extractTagsBatchWithRetry(batch, apiKey);
        const pendingUpdates: Array<{
          row: CandidateTagPlaceRow;
          addedTags: string[];
          mergedTags: string[];
        }> = [];
        let batchFailed = 0;

        for (const row of batch) {
          if (!tagMap.has(row.id)) {
            batchFailed++;
            continue;
          }

          const { addedTags, mergedTags } = this.sanitizeAndMergeTags(
            row.tags,
            tagMap.get(row.id),
          );
          if (addedTags.length === 0) {
            skipped++;
            continue;
          }

          pendingUpdates.push({ row, addedTags, mergedTags });
        }

        if (pendingUpdates.length > 0 && !options.dryRun) {
          const ids = pendingUpdates.map(({ row }) => row.id);
          const tagPayloads = pendingUpdates.map(({ mergedTags }) =>
            JSON.stringify(mergedTags),
          );
          await this.prisma.$executeRaw`
            UPDATE places AS p
            SET tags = ARRAY(SELECT jsonb_array_elements_text(u.tags_json::jsonb)),
                updated_at = NOW()
            FROM UNNEST(${ids}::uuid[], ${tagPayloads}::text[]) AS u(id, tags_json)
            WHERE p.id = u.id
          `;
          for (const { row } of pendingUpdates) {
            updatedPlaceIds.push(row.id);
          }
        }

        for (const { row, addedTags, mergedTags } of pendingUpdates) {
          if (samples.length < PLACE_ENRICHMENT_CONFIG.MAX_SAMPLE_ITEMS) {
            samples.push({
              id: row.id,
              name: row.name,
              address: row.address,
              addedTags,
              tags: mergedTags,
            });
          }
        }

        return { batchEnriched: pendingUpdates.length, batchFailed };
      },
      options.onBatchProgress,
    );

    let embeddings:
      { processed: number; succeeded: number; failed: number } | undefined;
    if (
      options.syncEmbeddings &&
      !options.dryRun &&
      updatedPlaceIds.length > 0
    ) {
      embeddings = await this.placesService.syncEmbeddings({
        placeIds: updatedPlaceIds,
        limit: updatedPlaceIds.length,
        areaId: options.areaId,
        force: true,
      });
    }

    return {
      processed: candidates.length,
      enriched,
      skipped:
        skipped + Math.max(0, candidates.length - enriched - failed - skipped),
      failed,
      ...(embeddings ? { embeddings } : {}),
      samples,
    };
  }

  private requireGeminiApiKey(): string {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY', '').trim();
    if (!apiKey || apiKey === 'mock_key') {
      throw new ServiceUnavailableException(
        'GEMINI_API_KEY is not configured for place enrichment.',
      );
    }
    return apiKey;
  }

  private async runBatchedWorkers<T>(
    candidates: T[],
    jobLabel: string,
    processBatch: (
      batch: T[],
    ) => Promise<{ batchEnriched: number; batchFailed: number }>,
    onBatchProgress?: (progress: EnrichPlacesBatchProgress) => void,
  ): Promise<{ enriched: number; failed: number }> {
    const batchSize = PLACE_ENRICHMENT_CONFIG.DEFAULT_BATCH_SIZE;
    const batches: T[][] = [];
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

    const runWorker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= totalBatches) break;

        const batchIndex = idx + 1;
        const batch = batches[idx];
        let batchEnriched = 0;
        let batchFailed = 0;

        try {
          const res = await processBatch(batch);
          batchEnriched = res.batchEnriched;
          batchFailed = res.batchFailed;
          enriched += batchEnriched;
          failed += batchFailed;
        } catch (err) {
          batchFailed = batch.length;
          failed += batch.length;
          this.logger.warn(
            `${jobLabel} batch ${batchIndex}/${totalBatches} failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }

        onBatchProgress?.({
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
    return { enriched, failed };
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
        c.name AS category_name,
        ta.name AS area_name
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

  private async findTagCandidates(
    limit: number,
    areaId?: number,
    placeIds?: string[],
    force?: boolean,
  ): Promise<CandidateTagPlaceRow[]> {
    const tagMissingCondition = force
      ? Prisma.empty
      : Prisma.sql`AND COALESCE(cardinality(p.tags), 0) <= ${PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MIN_EXISTING_TAGS}`;
    const areaFilter = areaId
      ? Prisma.sql`AND p.area_id = ${areaId}`
      : Prisma.empty;
    const placeFilter =
      placeIds && placeIds.length > 0
        ? Prisma.sql`AND p.id = ANY(${placeIds}::uuid[])`
        : Prisma.empty;

    return this.prisma.$queryRaw<CandidateTagPlaceRow[]>(Prisma.sql`
      SELECT
        p.id,
        p.name,
        p.address,
        p.price_level::text AS price_level,
        p.opening_hours,
        p.tags,
        c.name AS category_name,
        ta.name AS area_name,
        COALESCE(
          (
            SELECT json_agg(r.comment ORDER BY r.created_at DESC)
            FROM (
              SELECT pr.comment, pr.created_at
              FROM place_reviews pr
              WHERE pr.place_id = p.id
                AND pr.comment IS NOT NULL
                AND BTRIM(pr.comment) <> ''
              ORDER BY pr.created_at DESC
              LIMIT ${PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_REVIEWS_PER_PLACE}
            ) r
          ),
          '[]'::json
        ) AS review_comments
      FROM places p
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN travel_areas ta ON ta.id = p.area_id
      WHERE p.status = 'ACTIVE'
        AND p.deleted_at IS NULL
        ${tagMissingCondition}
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
    const parsed = await this.callGeminiJsonWithRetry(
      this.buildPrompt(batch, targetLocales),
      apiKey,
    );
    const items = this.extractGeminiItems(parsed);
    const result = new Map<string, unknown>();
    for (const item of items) {
      if (!isPlainRecord(item) || typeof item.id !== 'string') continue;
      if (isPlainRecord(item.translations)) {
        result.set(item.id.trim(), item.translations);
      }
    }
    return result;
  }

  private async extractTagsBatchWithRetry(
    batch: CandidateTagPlaceRow[],
    apiKey: string,
  ): Promise<Map<string, unknown>> {
    const parsed = await this.callGeminiJsonWithRetry(
      this.buildTagPrompt(batch),
      apiKey,
    );
    const items = this.extractGeminiItems(parsed);
    const result = new Map<string, unknown>();
    for (const item of items) {
      if (!isPlainRecord(item) || typeof item.id !== 'string') continue;
      if (Array.isArray(item.tags)) {
        result.set(item.id.trim(), item.tags);
      }
    }
    return result;
  }

  private async callGeminiJsonWithRetry(
    prompt: string,
    apiKey: string,
  ): Promise<unknown> {
    let lastError: unknown;

    for (
      let attempt = 0;
      attempt <= PLACE_ENRICHMENT_CONFIG.MAX_RETRIES;
      attempt++
    ) {
      try {
        return await this.callGeminiJson(prompt, apiKey);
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

  private async callGeminiJson(
    prompt: string,
    apiKey: string,
  ): Promise<unknown> {
    const model =
      this.configService
        .get<string>(
          'GEMINI_MODEL',
          PLACE_ENRICHMENT_CONFIG.DEFAULT_GEMINI_MODEL,
        )
        .trim() || PLACE_ENRICHMENT_CONFIG.DEFAULT_GEMINI_MODEL;
    const modelPath = model.startsWith('models/') ? model : `models/${model}`;
    const url = `${PLACE_ENRICHMENT_CONFIG.GEMINI_BASE_URL}/${modelPath}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(PLACE_ENRICHMENT_CONFIG.REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: PLACE_ENRICHMENT_CONFIG.GEMINI_TEMPERATURE,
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
      throw new Error('Gemini returned empty JSON payload.');
    }

    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    return JSON.parse(cleaned);
  }

  private extractGeminiItems(parsed: unknown): unknown[] {
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (
      isPlainRecord(parsed) &&
      (Array.isArray(parsed.items) ||
        Array.isArray(parsed.places) ||
        Array.isArray(parsed.results))
    ) {
      return (parsed.items ?? parsed.places ?? parsed.results) as unknown[];
    }
    throw new Error('Unexpected Gemini JSON structure (expected array).');
  }

  private buildTagPrompt(batch: CandidateTagPlaceRow[]): string {
    const payload = batch.map((row) => {
      const rawReviews = Array.isArray(row.review_comments)
        ? row.review_comments
            .filter(
              (c): c is string => typeof c === 'string' && c.trim().length > 0,
            )
            .slice(
              0,
              PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_REVIEWS_PER_PLACE,
            )
            .map((c) =>
              c
                .trim()
                .replace(/\s+/g, ' ')
                .slice(
                  0,
                  PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_REVIEW_CHARS,
                ),
            )
        : [];
      return {
        id: row.id,
        name: row.name,
        category: row.category_name ?? undefined,
        area: row.area_name ?? undefined,
        address: row.address,
        priceLevel: row.price_level ?? undefined,
        openingHours: row.opening_hours ?? undefined,
        existingTags: row.tags ?? [],
        reviews: rawReviews.length > 0 ? rawReviews : undefined,
      };
    });

    return [
      'You are a travel search tagger for Vietnam places.',
      `Extract ${PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MIN_TAGS_PER_PLACE} to ${PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_TAGS_PER_PLACE} short, high-signal Vietnamese search tags per place.`,
      'Return ONLY a valid JSON array matching this exact schema:',
      '[{"id":"<uuid>","tags":["tag1","tag2"]}]',
      'STRICT GROUNDING RULES:',
      '1. NEVER repeat the proper place/brand name or administrative district/ward/city name in tags (those are already indexed via name and address).',
      '2. ONLY infer tags directly supported by name, category, address, priceLevel, openingHours, or reviews. For well-known Vietnam landmarks/markets/beaches, include well-established factual type/experience tags (e.g. "chợ truyền thống", "đặc sản địa phương", "cáp treo", "khu du lịch", "núi đá", "hang động", "du lịch tâm linh").',
      '3. NEVER hallucinate or guess ungrounded amenities or vibes for ordinary shops/restaurants (e.g. do NOT invent "mát mẻ", "yên tĩnh", "view biển", "có hồ bơi", "wifi mạnh" unless explicitly evidenced in name, address/location, or reviews).',
      '4. Normalize foreign descriptive words in the name into Vietnamese equivalents and include specific sub-types/dishes evident in the name (e.g. "Seafood" -> "hải sản", "Bakery" -> "tiệm bánh", "Coffee/Cafe" -> "cà phê", "Tea/Boba" -> "trà", "trà sữa", "Resort" -> "nghỉ dưỡng", "bánh mì", "phở", "rooftop", "sân vườn", "cocktail").',
      '5. Map factual attributes when clear: priceLevel LOW -> "giá bình dân", HIGH/LUXURY -> "cao cấp"; 24/7 or late night hours -> "mở cửa 24/7" / "đêm khuya".',
      `6. Keep each tag concise (1-4 words, <= ${PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_TAG_LEN} chars), lowercase Vietnamese, without duplicating existingTags.`,
      '7. Include every input item id once.',
      `Input places JSON:\n${JSON.stringify(payload)}`,
    ].join('\n');
  }

  private sanitizeAndMergeTags(
    existingTags: string[] | null,
    candidateTags: unknown,
  ): { addedTags: string[]; mergedTags: string[] } {
    const existing = Array.isArray(existingTags)
      ? existingTags
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim().replace(/\s+/g, ' '))
          .filter(Boolean)
      : [];
    const seenLower = new Set(existing.map((t) => t.toLowerCase()));
    const addedTags: string[] = [];

    if (Array.isArray(candidateTags)) {
      for (const raw of candidateTags) {
        if (typeof raw !== 'string') continue;
        const clean = raw.trim().replace(/\s+/g, ' ').toLowerCase();
        if (
          !clean ||
          clean.length > PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_TAG_LEN
        ) {
          continue;
        }
        if (seenLower.has(clean)) continue;
        seenLower.add(clean);
        addedTags.push(clean);
        if (
          addedTags.length >=
          PLACE_ENRICHMENT_CONFIG.TAG_ENRICHMENT_MAX_TAGS_PER_PLACE
        ) {
          break;
        }
      }
    }

    return {
      addedTags,
      mergedTags: [...existing, ...addedTags],
    };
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

import { Injectable, Logger, Inject } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { INJECT_TOKENS } from '../../common/constants/inject-tokens';
import { IEmbeddingService } from '../places/interfaces/embedding-service.interface';
import {
  EmbeddedChunkData,
  IngestionResult,
  KNOWLEDGE_CONSTANTS,
  KnowledgeSearchResult,
  SearchChunksOptions,
} from './knowledge.constants';
import { IKnowledgeRepository } from './knowledge.repository';
import { createSemanticChunks, parseFrontmatter } from './markdown-chunker';

@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(
    @Inject(INJECT_TOKENS.KNOWLEDGE_REPOSITORY)
    private readonly knowledgeRepo: IKnowledgeRepository,
    @Inject(INJECT_TOKENS.EMBEDDING_SERVICE)
    private readonly embeddingService: IEmbeddingService,
  ) {}

  /**
   * Scans and ingests all Markdown files from the knowledge directory.
   * Idempotent: Skips unchanged files where DB content matches file content.
   */
  async ingestAll(customDir?: string): Promise<IngestionResult[]> {
    const knowledgeDir =
      customDir ??
      path.resolve(process.cwd(), KNOWLEDGE_CONSTANTS.DEFAULT_KNOWLEDGE_DIR);

    if (!fs.existsSync(knowledgeDir)) {
      this.logger.warn(`Knowledge directory not found at: ${knowledgeDir}`);
      return [];
    }

    const files = fs
      .readdirSync(knowledgeDir)
      .filter((file) => file.endsWith('.md'))
      .sort();

    this.logger.log(
      `Found ${files.length} knowledge markdown files to ingest.`,
    );
    const results: IngestionResult[] = [];

    for (const file of files) {
      const filePath = path.join(knowledgeDir, file);
      try {
        const res = await this.ingestFile(filePath);
        results.push(res);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        this.logger.error(`Error ingesting file ${file}: ${message}`, stack);
        results.push({
          filename: file,
          status: 'failed',
          reason: message,
        });
      }
    }

    return results;
  }

  /**
   * Ingests a single markdown file into knowledge base.
   */
  async ingestFile(filePath: string): Promise<IngestionResult> {
    const filename = path.basename(filePath);
    const rawContent = fs.readFileSync(filePath, 'utf-8');
    const relativeSourceUrl = path
      .relative(process.cwd(), filePath)
      .replace(/\\/g, '/');

    const { frontmatter, body } = parseFrontmatter(rawContent);

    // 1. Idempotency Check: Ponytail Rung 1 & 6 (String equality in RAM)
    const existingDoc =
      await this.knowledgeRepo.findDocumentBySourceUrl(relativeSourceUrl);

    if (existingDoc && existingDoc.content === rawContent) {
      this.logger.log(`[SKIP] Unchanged: ${filename}`);
      return {
        filename,
        status: 'skipped',
        title: existingDoc.title,
      };
    }

    this.logger.log(
      `[INGESTING] Processing ${filename}: "${frontmatter.title}"...`,
    );

    // 2. Resolve Area ID from area_slug
    let areaId: number | null = null;
    if (frontmatter.area_slug) {
      areaId = await this.knowledgeRepo.findAreaIdBySlug(frontmatter.area_slug);
    }

    // 3. Semantic Heading Chunking (Pure utility)
    const chunks = createSemanticChunks(frontmatter.title, body);

    if (chunks.length === 0) {
      throw new Error(`Document ${filename} produced 0 chunks.`);
    }

    // 4. Generate Embeddings for each chunk (prefer batch API when available)
    this.logger.log(
      `Generating embeddings for ${chunks.length} chunks of "${filename}"...`,
    );
    const embeddedChunks: EmbeddedChunkData[] = [];
    const batchEmbed = this.embeddingService.generateEmbeddingsBatch?.bind(
      this.embeddingService,
    );

    if (batchEmbed) {
      const batchSize = KNOWLEDGE_CONSTANTS.INGEST_BATCH_SIZE;
      for (let start = 0; start < chunks.length; start += batchSize) {
        const batch = chunks.slice(start, start + batchSize);
        const vectors = await batchEmbed(batch.map((c) => c.content));
        for (let offset = 0; offset < batch.length; offset++) {
          embeddedChunks.push({
            index: start + offset,
            content: batch[offset].content,
            breadcrumbs: batch[offset].breadcrumbs,
            vector: vectors[offset],
          });
        }
      }
    } else {
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const vector = await this.embeddingService.generateEmbedding(
          chunk.content,
        );
        embeddedChunks.push({
          index: i,
          content: chunk.content,
          breadcrumbs: chunk.breadcrumbs,
          vector,
        });

        // Gentle rate-limiting delay between chunks when falling back to single calls
        if (i < chunks.length - 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, KNOWLEDGE_CONSTANTS.INGEST_FALLBACK_DELAY_MS),
          );
        }
      }
    }

    // 5. Delegate persistence to Repository (DIP Principle)
    const savedDoc = await this.knowledgeRepo.upsertDocumentWithChunks(
      {
        title: frontmatter.title,
        sourceUrl: relativeSourceUrl,
        content: rawContent,
        areaId,
      },
      embeddedChunks,
    );

    this.logger.log(
      `[SUCCESS] Ingested ${filename} -> ${savedDoc.chunkCount} chunks saved.`,
    );

    return {
      filename,
      status: 'ingested',
      title: savedDoc.title,
      chunkCount: savedDoc.chunkCount,
    };
  }

  /**
   * Queries knowledge chunks using Hybrid pgvector + Lexical similarity (<=> + word_similarity).
   * Degrades gracefully to PostgreSQL lexical search if embedding generation fails (e.g., 429 quota).
   */
  async searchKnowledge(
    query: string,
    options?: SearchChunksOptions,
  ): Promise<KnowledgeSearchResult[]> {
    try {
      const queryVector = await this.embeddingService.generateEmbedding(query);
      return await this.knowledgeRepo.searchSimilarChunks(queryVector, {
        ...options,
        queryText: options?.queryText ?? query,
      });
    } catch (err) {
      if (this.knowledgeRepo.searchChunksByLexical) {
        this.logger.warn(
          `Embedding failed for knowledge query — degrading to PostgreSQL lexical search: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return this.knowledgeRepo.searchChunksByLexical(query, options);
      }
      throw err;
    }
  }
}

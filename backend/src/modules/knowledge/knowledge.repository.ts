import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import {
  EmbeddedChunkData,
  KNOWLEDGE_CONSTANTS,
  KnowledgeAreaInfo,
  KnowledgeSearchResult,
  SearchChunksOptions,
  UpsertKnowledgeDocumentData,
} from './knowledge.constants';

export interface IKnowledgeRepository {
  findDocumentBySourceUrl(sourceUrl: string): Promise<{
    id: string;
    title: string;
    content: string;
  } | null>;

  upsertDocumentWithChunks(
    docData: UpsertKnowledgeDocumentData,
    chunks: EmbeddedChunkData[],
  ): Promise<{ id: string; title: string; chunkCount: number }>;

  searchSimilarChunks(
    vector: number[],
    options?: SearchChunksOptions,
  ): Promise<KnowledgeSearchResult[]>;

  searchChunksByLexical?(
    queryText: string,
    options?: SearchChunksOptions,
  ): Promise<KnowledgeSearchResult[]>;

  findAreaIdBySlug(slug: string): Promise<number | null>;

  findAreaBySlug?(slug: string): Promise<KnowledgeAreaInfo | null>;
}

@Injectable()
export class KnowledgeRepository implements IKnowledgeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findDocumentBySourceUrl(sourceUrl: string) {
    return this.prisma.knowledgeDocument.findFirst({
      where: { sourceUrl },
      select: { id: true, title: true, content: true },
    });
  }

  async findAreaIdBySlug(slug: string): Promise<number | null> {
    const area = await this.prisma.travelArea.findUnique({
      where: { slug },
      select: { id: true },
    });
    return area?.id ?? null;
  }

  async findAreaBySlug(slug: string): Promise<KnowledgeAreaInfo | null> {
    return this.prisma.travelArea.findUnique({
      where: { slug },
      select: {
        id: true,
        slug: true,
        name: true,
        bboxMinLat: true,
        bboxMaxLat: true,
        bboxMinLng: true,
        bboxMaxLng: true,
      },
    });
  }

  /**
   * Atomic: document row (with its raw content) and all chunks commit together,
   * so a stored document always has a complete chunk set (no separate "processed" flag needed).
   */
  async upsertDocumentWithChunks(
    docData: UpsertKnowledgeDocumentData,
    chunks: EmbeddedChunkData[],
  ): Promise<{ id: string; title: string; chunkCount: number }> {
    return this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.knowledgeDocument.findFirst({
          where: { sourceUrl: docData.sourceUrl },
          select: { id: true },
        });

        let docId: string;

        if (existing) {
          docId = existing.id;
          await tx.knowledgeDocument.update({
            where: { id: docId },
            data: {
              title: docData.title,
              content: docData.content,
              areaId: docData.areaId,
            },
          });

          await tx.$executeRaw`DELETE FROM knowledge_chunks WHERE document_id = ${docId}::uuid;`;
        } else {
          const created = await tx.knowledgeDocument.create({
            data: {
              title: docData.title,
              sourceUrl: docData.sourceUrl,
              content: docData.content,
              areaId: docData.areaId,
            },
          });
          docId = created.id;
        }

        // Batch-insert all embedded chunks in 1 SQL round-trip for Unsupported("vector(1536)")
        if (chunks.length > 0) {
          const indices = chunks.map((item) => item.index);
          const contents = chunks.map((item) => item.content);
          const vectors = chunks.map((item) => `[${item.vector.join(',')}]`);
          const breadcrumbsList = chunks.map((item) => item.breadcrumbs);

          await tx.$executeRaw`
            INSERT INTO knowledge_chunks (
              document_id, chunk_index, content, embedding, breadcrumbs, created_at
            )
            SELECT
              ${docId}::uuid,
              u.chunk_index,
              u.content,
              u.vec::vector,
              u.breadcrumbs,
              NOW()
            FROM UNNEST(
              ${indices}::int[],
              ${contents}::text[],
              ${vectors}::text[],
              ${breadcrumbsList}::text[]
            ) AS u(chunk_index, content, vec, breadcrumbs);
          `;
        }

        return {
          id: docId,
          title: docData.title,
          chunkCount: chunks.length,
        };
      },
      { timeout: KNOWLEDGE_CONSTANTS.INGEST_TRANSACTION_TIMEOUT_MS },
    );
  }

  async searchSimilarChunks(
    vector: number[],
    options?: SearchChunksOptions,
  ): Promise<KnowledgeSearchResult[]> {
    const queryText = options?.queryText?.trim();
    const vectorString = `[${vector.join(',')}]`;
    const args: unknown[] = [
      vectorString,
      options?.minSimilarity ?? KNOWLEDGE_CONSTANTS.DEFAULT_MIN_SIMILARITY,
      options?.limit ?? KNOWLEDGE_CONSTANTS.DEFAULT_CHUNK_LIMIT,
    ];

    const areaCondition = this.buildAreaCondition(args, options?.areaId);

    let scoreExpression = `(1 - (c.embedding <=> $1::vector))`;
    if (queryText) {
      const queryParamIndex = args.length + 1;
      args.push(queryText);
      // Hybrid score combines dense vector cosine similarity with accent-folded pg_trgm word_similarity
      scoreExpression = `LEAST(1.0, (1 - (c.embedding <=> $1::vector)) + (public.word_similarity(public.immutable_unaccent_lower($${queryParamIndex}), public.immutable_unaccent_lower(c.content)) * ${KNOWLEDGE_CONSTANTS.HYBRID_LEXICAL_BOOST}))`;
    }

    return this.executeChunkQuery(
      scoreExpression,
      `c.embedding IS NOT NULL ${areaCondition}`,
      args,
    );
  }

  async searchChunksByLexical(
    queryText: string,
    options?: SearchChunksOptions,
  ): Promise<KnowledgeSearchResult[]> {
    const cleanQuery = queryText.trim();
    if (!cleanQuery) return [];

    const args: unknown[] = [
      cleanQuery,
      options?.minSimilarity ?? KNOWLEDGE_CONSTANTS.DEFAULT_MIN_SIMILARITY,
      options?.limit ?? KNOWLEDGE_CONSTANTS.DEFAULT_CHUNK_LIMIT,
    ];

    const areaCondition = this.buildAreaCondition(args, options?.areaId);
    const scoreExpression = `GREATEST(public.word_similarity(public.immutable_unaccent_lower($1), public.immutable_unaccent_lower(c.content)), public.word_similarity(public.immutable_unaccent_lower($1), public.immutable_unaccent_lower(c.breadcrumbs)))`;

    return this.executeChunkQuery(
      scoreExpression,
      `1=1 ${areaCondition}`,
      args,
    );
  }

  private buildAreaCondition(args: unknown[], areaId?: number): string {
    if (areaId === undefined) return '';
    const areaParamIndex = args.length + 1;
    args.push(areaId);
    return `AND (d.area_id = $${areaParamIndex} OR d.area_id IS NULL OR d.area_id IN (SELECT id FROM travel_areas WHERE slug = '${KNOWLEDGE_CONSTANTS.NATIONWIDE_AREA_SLUG}' OR type = 'COUNTRY'))`;
  }

  private async executeChunkQuery(
    scoreExpression: string,
    baseFilter: string,
    args: unknown[],
  ): Promise<KnowledgeSearchResult[]> {
    const sql = `
      SELECT
        c.id AS chunk_id,
        c.document_id,
        c.chunk_index,
        c.content,
        c.breadcrumbs,
        d.title AS document_title,
        d.area_id,
        ROUND((${scoreExpression})::numeric, 4) AS similarity_score
      FROM knowledge_chunks c
      JOIN knowledge_documents d ON c.document_id = d.id
      WHERE ${baseFilter}
        AND (${scoreExpression}) >= $2
      ORDER BY (${scoreExpression}) DESC
      LIMIT $3;
    `;

    return this.prisma.$queryRawUnsafe<KnowledgeSearchResult[]>(sql, ...args);
  }
}

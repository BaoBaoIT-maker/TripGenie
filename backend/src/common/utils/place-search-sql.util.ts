import { Prisma } from '@prisma/client';
import { normalizeVietnamese } from './string.util';

export interface PlaceSearchNamesFilter {
  anyTerms?: readonly string[];
  allTerms?: readonly string[];
  bbox?: { minLat: number; maxLat: number; minLng: number; maxLng: number };
  includeDeleted?: boolean;
  onlyActive?: boolean;
  excludeIds?: readonly string[];
  limit?: number;
}

const DEFAULT_PLACE_SEARCH_MATCH_LIMIT = 500;

/** Escapes LIKE/ILIKE wildcard characters (`\`, `%`, `_`). */
export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}

/** Folds Vietnamese/Latin diacritics (including đ/Đ -> d) to lowercase ASCII for search comparison. */
export function toFoldedAscii(term: string): string {
  return normalizeVietnamese(term).replace(/đ/g, 'd').replace(/\s+/g, ' ');
}

/** Builds a parameterized raw ILIKE pattern (`%term%`). */
export function toRawLikePattern(term: string): string {
  return `%${escapeSqlLike(term.trim())}%`;
}

/** Builds a parameterized folded ASCII ILIKE pattern (`%ascii%`). */
export function toFoldedLikePattern(term: string): string {
  return `%${escapeSqlLike(toFoldedAscii(term.trim()))}%`;
}

/**
 * Resolves matching `places.id` rows using PostgreSQL Expression GIN Index
 * `public.place_search_names(p.name, p.translations)` without storing derived columns on `places`.
 * Returns `[]` safely when terms fold to empty or when `$queryRaw` is absent in mocked Prisma units.
 */
export async function findPlaceIdsBySearchNames(
  prisma: { $queryRaw?: <T = unknown>(query: Prisma.Sql) => Promise<T> },
  filter: PlaceSearchNamesFilter,
): Promise<string[]> {
  if (typeof prisma.$queryRaw !== 'function') {
    return [];
  }

  const anyPatterns = (filter.anyTerms ?? [])
    .map((t) => toFoldedAscii(t))
    .filter((t) => t.length > 0)
    .map((t) => `%${escapeSqlLike(t)}%`);

  const allPatterns = (filter.allTerms ?? [])
    .map((t) => toFoldedAscii(t))
    .filter((t) => t.length > 0)
    .map((t) => `%${escapeSqlLike(t)}%`);

  if (anyPatterns.length === 0 && allPatterns.length === 0) {
    return [];
  }

  const conditions: Prisma.Sql[] = [];

  if (!filter.includeDeleted) {
    conditions.push(Prisma.sql`p.deleted_at IS NULL`);
  }

  if (filter.onlyActive !== false) {
    conditions.push(Prisma.sql`p.status = 'ACTIVE'`);
  }

  if (filter.bbox) {
    conditions.push(
      Prisma.sql`p.latitude BETWEEN ${filter.bbox.minLat} AND ${filter.bbox.maxLat}`,
      Prisma.sql`p.longitude BETWEEN ${filter.bbox.minLng} AND ${filter.bbox.maxLng}`,
    );
  }

  if (filter.excludeIds && filter.excludeIds.length > 0) {
    const uuidParams = filter.excludeIds.map((id) => Prisma.sql`${id}::uuid`);
    conditions.push(Prisma.sql`p.id NOT IN (${Prisma.join(uuidParams)})`);
  }

  if (anyPatterns.length > 0) {
    const orParts = anyPatterns.map(
      (pat) =>
        Prisma.sql`public.place_search_names(p.name, p.translations) ILIKE ${pat}`,
    );
    conditions.push(Prisma.sql`(${Prisma.join(orParts, ' OR ')})`);
  }

  if (allPatterns.length > 0) {
    const andParts = allPatterns.map(
      (pat) =>
        Prisma.sql`public.place_search_names(p.name, p.translations) ILIKE ${pat}`,
    );
    conditions.push(Prisma.sql`(${Prisma.join(andParts, ' AND ')})`);
  }

  const limit = Math.max(
    1,
    Math.trunc(filter.limit ?? DEFAULT_PLACE_SEARCH_MATCH_LIMIT),
  );

  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p.id
    FROM places p
    WHERE ${Prisma.join(conditions, ' AND ')}
    LIMIT ${limit}
  `);

  return rows.map((r) => r.id);
}

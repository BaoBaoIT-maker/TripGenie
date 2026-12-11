import { parseTranslationsMap } from '../../../common/i18n/locale.util';
import {
  CategoryWithCount,
  TravelAreaRow,
} from '../interfaces/place-repository.interface';
import {
  CATEGORY_EXTRA_ALIASES,
  LOCALE_SEARCH_GRAMMAR,
  PLACE_SEARCH_CONFIG,
} from '../places.constants';
import {
  buildNormalizedSpanIndex,
  CJK_CHAR_REGEX,
  type CompiledPhrase,
  compilePhrase,
  dedupeLongestFirst,
  normalizeSearchText,
} from './unicode-span.util';

export interface GazetteerCoords {
  lat: number;
  lng: number;
  displayName: string;
}

export interface GazetteerAreaEntry {
  id: number;
  slug: string;
  parentId: number | null;
  displayName: string;
  coords?: GazetteerCoords;
  aliases: string[];
  rawNamesLower: string[];
}

export interface CompiledAreaAlias {
  alias: string;
  area: GazetteerAreaEntry;
  compiled: CompiledPhrase;
}

export interface CompiledCategoryAlias {
  alias: string;
  slugs: string[];
  rawFormsLower: string[];
  compiled: CompiledPhrase;
}

export interface SearchEntityGazetteer {
  areaAliases: CompiledAreaAlias[];
  areasById: Map<number, GazetteerAreaEntry>;
  categoryAliases: CompiledCategoryAlias[];
}

const ALL_AREA_PREFIXES = dedupeLongestFirst(
  Object.values(LOCALE_SEARCH_GRAMMAR).flatMap((g) => g.areaPrefixes),
);
const ALL_AREA_SUFFIXES = dedupeLongestFirst(
  Object.values(LOCALE_SEARCH_GRAMMAR).flatMap((g) => g.areaSuffixes),
);

const DIACRITIC_CHECK_REGEX = /[\u0300-\u036fđ]/i;

function dedupeCategoryAliases(
  entries: Array<{ alias: string; rawAlias?: string; slugs: readonly string[] }>,
): CompiledCategoryAlias[] {
  const byAlias = new Map<
    string,
    { slugs: Set<string>; rawForms: Set<string> }
  >();
  for (const entry of entries) {
    const cleanAlias = normalizeSearchText(entry.alias);
    if (!cleanAlias) continue;
    let bucket = byAlias.get(cleanAlias);
    if (!bucket) {
      bucket = { slugs: new Set<string>(), rawForms: new Set<string>() };
      byAlias.set(cleanAlias, bucket);
    }
    for (const slug of entry.slugs) {
      if (slug) bucket.slugs.add(slug);
    }
    const rawCandidate = (entry.rawAlias ?? entry.alias)
      .normalize('NFC')
      .toLowerCase()
      .trim();
    if (
      rawCandidate &&
      DIACRITIC_CHECK_REGEX.test(rawCandidate.normalize('NFD'))
    ) {
      bucket.rawForms.add(rawCandidate);
    }
  }
  return Array.from(byAlias.entries())
    .sort((a, b) => b[0].length - a[0].length)
    .map(([alias, bucket]) => ({
      alias,
      slugs: Array.from(bucket.slugs),
      rawFormsLower: Array.from(bucket.rawForms),
      compiled: compilePhrase(alias),
    }));
}

export const DEFAULT_CATEGORY_ALIASES = dedupeCategoryAliases(
  CATEGORY_EXTRA_ALIASES.flatMap((rule) =>
    Object.values(rule.aliasesByLocale)
      .flat()
      .map((rawAlias) => ({ alias: rawAlias, rawAlias, slugs: rule.slugs })),
  ),
);

function expandAreaAliases(rawNames: string[]): string[] {
  const set = new Set<string>();
  const addAlias = (candidate: string) => {
    const norm = normalizeSearchText(candidate);
    if (!norm) return;
    if (
      !CJK_CHAR_REGEX.test(norm) &&
      norm.length < PLACE_SEARCH_CONFIG.MIN_GAZETTEER_LATIN_TOKEN_LEN
    ) {
      return;
    }
    set.add(norm);
  };

  for (const raw of rawNames) {
    if (!raw) continue;
    addAlias(raw);
    const norm = normalizeSearchText(raw);
    for (const prefix of ALL_AREA_PREFIXES) {
      if (norm.startsWith(`${prefix} `)) {
        addAlias(norm.slice(prefix.length + 1));
      }
    }
    for (const suffix of ALL_AREA_SUFFIXES) {
      if (norm.endsWith(` ${suffix}`)) {
        addAlias(norm.slice(0, -(suffix.length + 1)));
      }
    }
  }
  return Array.from(set);
}

/**
 * Builds an in-memory Entity Gazetteer with pre-compiled word-boundary regexes
 * from DB categories & travel areas (incl. JSONB translations).
 */
export function buildSearchEntityGazetteer(
  categories: CategoryWithCount[] = [],
  areas: TravelAreaRow[] = [],
): SearchEntityGazetteer {
  const catEntries: Array<{
    alias: string;
    rawAlias?: string;
    slugs: readonly string[];
  }> = DEFAULT_CATEGORY_ALIASES.flatMap(({ alias, rawFormsLower, slugs }) => [
    { alias, slugs },
    ...rawFormsLower.map((rawAlias) => ({ alias, rawAlias, slugs })),
  ]);

  for (const cat of categories) {
    const translations = parseTranslationsMap(cat.translations);
    const rawLabels = [
      cat.name,
      cat.nameVi ?? '',
      cat.slug.replace(/-/g, ' '),
      ...(translations ? Object.values(translations) : []),
    ];
    for (const label of rawLabels) {
      const norm = normalizeSearchText(label);
      if (!norm) continue;
      if (
        !CJK_CHAR_REGEX.test(norm) &&
        norm.length < PLACE_SEARCH_CONFIG.MIN_GAZETTEER_LATIN_TOKEN_LEN
      ) {
        continue;
      }
      catEntries.push({ alias: norm, rawAlias: label, slugs: [cat.slug] });
    }
  }

  const areasById = new Map<number, GazetteerAreaEntry>();
  const rawAreaAliases: Array<{ alias: string; area: GazetteerAreaEntry }> = [];

  for (const area of areas) {
    if (area.slug === 'viet-nam') continue;
    const translations = parseTranslationsMap(area.translations);
    const displayName = area.nameVi || area.name;
    const hasBbox =
      area.bboxMinLat != null &&
      area.bboxMaxLat != null &&
      area.bboxMinLng != null &&
      area.bboxMaxLng != null;

    const coords: GazetteerCoords | undefined = hasBbox
      ? {
          lat: (area.bboxMinLat! + area.bboxMaxLat!) / 2,
          lng: (area.bboxMinLng! + area.bboxMaxLng!) / 2,
          displayName,
        }
      : undefined;

    const rawNameCandidates = [
      area.name,
      area.nameVi ?? '',
      area.slug.replace(/-/g, ' '),
      ...(translations ? Object.values(translations) : []),
      ...(Array.isArray(area.oldNames) ? area.oldNames : []),
    ];
    const aliases = expandAreaAliases(rawNameCandidates);
    const rawNamesLower = Array.from(
      new Set(
        rawNameCandidates
          .map((n) => n.normalize('NFC').toLowerCase().trim())
          .filter(Boolean),
      ),
    );

    const entry: GazetteerAreaEntry = {
      id: area.id,
      slug: area.slug,
      parentId: area.parentId ?? null,
      displayName,
      coords,
      aliases,
      rawNamesLower,
    };
    areasById.set(area.id, entry);
    for (const alias of aliases) {
      rawAreaAliases.push({ alias, area: entry });
    }
  }

  rawAreaAliases.sort((a, b) => b.alias.length - a.alias.length);
  const areaAliases: CompiledAreaAlias[] = rawAreaAliases.map((entry) => ({
    ...entry,
    compiled: compilePhrase(entry.alias),
  }));

  return {
    areaAliases,
    areasById,
    categoryAliases: dedupeCategoryAliases(catEntries),
  };
}

function isToneCompatible(
  originalMatchedSlice: string,
  rawFormsLower: readonly string[],
): boolean {
  if (rawFormsLower.length === 0) return true;
  const clean = originalMatchedSlice.normalize('NFC').toLowerCase().trim();
  if (!clean || !DIACRITIC_CHECK_REGEX.test(clean.normalize('NFD'))) {
    return true;
  }
  return rawFormsLower.some((raw) => raw.includes(clean));
}

/**
 * Ensures an accented input slice (e.g. "Huệ" in "Nguyễn Huệ") does not falsely match
 * an area with a different tone ("Huế"), while unaccented ASCII input ("hue") still matches fuzzily.
 */
export function isToneCompatibleWithArea(
  originalMatchedSlice: string,
  area: GazetteerAreaEntry,
): boolean {
  return isToneCompatible(originalMatchedSlice, area.rawNamesLower);
}

/**
 * Ensures accented words with different Vietnamese tones (e.g. "chỗ" / "chó" vs "chợ")
 * do not falsely trigger a category alias when diacritics are present.
 */
export function isToneCompatibleWithCategory(
  originalMatchedSlice: string,
  entry: CompiledCategoryAlias,
): boolean {
  return isToneCompatible(originalMatchedSlice, entry.rawFormsLower);
}

export function resolveAreaFromGazetteer(
  name: string,
  gazetteer?: SearchEntityGazetteer,
  options: { exactOnly?: boolean } = {},
): GazetteerAreaEntry | null {
  if (!gazetteer || !name) return null;
  const idx = buildNormalizedSpanIndex(name);
  const norm = idx.norm.replace(/\s+/g, ' ').trim();
  if (!norm) return null;

  for (const { alias, area } of gazetteer.areaAliases) {
    if (alias === norm && isToneCompatibleWithArea(name, area)) return area;
  }
  if (options.exactOnly) return null;

  // Match contained areas strictly at token boundaries + tone compatibility ("Nguyễn Huệ" != "Huế").
  for (const { alias, area, compiled } of gazetteer.areaAliases) {
    if (!norm.includes(alias)) continue;
    for (const m of idx.norm.matchAll(compiled.regex)) {
      const matchIndex = m.index ?? 0;
      const matchedStr = m[0];
      const leadingDelim = !compiled.isCjk
        ? matchedStr.match(/^[\s,.;:!?()|+\-]+/)
        : null;
      const normStart = matchIndex + (leadingDelim ? leadingDelim[0].length : 0);
      const normEnd = matchIndex + matchedStr.length;
      if (normEnd > normStart && normStart < idx.origStart.length) {
        const origSlice = name.slice(
          idx.origStart[normStart],
          idx.origEnd[normEnd - 1],
        );
        if (isToneCompatibleWithArea(origSlice, area)) return area;
      }
    }
  }
  return null;
}

export function isDescendantArea(
  childAreaId: number,
  ancestorAreaId: number,
  gazetteer?: SearchEntityGazetteer,
): boolean {
  if (!gazetteer || childAreaId === ancestorAreaId) return false;
  let current = gazetteer.areasById.get(childAreaId);
  let hops = 0;
  while (
    current?.parentId != null &&
    hops < PLACE_SEARCH_CONFIG.MAX_AREA_HIERARCHY_HOPS
  ) {
    if (current.parentId === ancestorAreaId) return true;
    current = gazetteer.areasById.get(current.parentId);
    hops++;
  }
  return false;
}

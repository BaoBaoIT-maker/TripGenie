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
  CJK_CHAR_REGEX,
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
}

export interface SearchEntityGazetteer {
  areaAliases: Array<{ alias: string; area: GazetteerAreaEntry }>;
  areasById: Map<number, GazetteerAreaEntry>;
  categoryAliases: Array<{ alias: string; slug: string }>;
}

const ALL_AREA_PREFIXES = dedupeLongestFirst(
  Object.values(LOCALE_SEARCH_GRAMMAR).flatMap((g) => g.areaPrefixes),
);
const ALL_AREA_SUFFIXES = dedupeLongestFirst(
  Object.values(LOCALE_SEARCH_GRAMMAR).flatMap((g) => g.areaSuffixes),
);

function dedupeCategoryAliases(
  entries: Array<{ alias: string; slug: string }>,
): Array<{ alias: string; slug: string }> {
  const seen = new Set<string>();
  const unique: Array<{ alias: string; slug: string }> = [];
  for (const entry of entries) {
    const key = `${entry.slug}::${entry.alias}`;
    if (!entry.alias || seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique.sort((a, b) => b.alias.length - a.alias.length);
}

export const DEFAULT_CATEGORY_ALIASES = dedupeCategoryAliases(
  CATEGORY_EXTRA_ALIASES.flatMap(({ slug, aliases }) =>
    aliases.map((alias) => ({ alias, slug })),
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
 * Builds an in-memory Entity Gazetteer from DB categories & travel areas (incl. JSONB translations).
 */
export function buildSearchEntityGazetteer(
  categories: CategoryWithCount[] = [],
  areas: TravelAreaRow[] = [],
): SearchEntityGazetteer {
  const catAliases: Array<{ alias: string; slug: string }> = [
    ...DEFAULT_CATEGORY_ALIASES,
  ];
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
      catAliases.push({ alias: norm, slug: cat.slug });
    }
  }

  const areasById = new Map<number, GazetteerAreaEntry>();
  const areaAliases: Array<{ alias: string; area: GazetteerAreaEntry }> = [];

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

    const aliases = expandAreaAliases([
      area.name,
      area.nameVi ?? '',
      area.slug.replace(/-/g, ' '),
      ...(translations ? Object.values(translations) : []),
      ...(Array.isArray(area.oldNames) ? area.oldNames : []),
    ]);

    const entry: GazetteerAreaEntry = {
      id: area.id,
      slug: area.slug,
      parentId: area.parentId ?? null,
      displayName,
      coords,
      aliases,
    };
    areasById.set(area.id, entry);
    for (const alias of aliases) {
      areaAliases.push({ alias, area: entry });
    }
  }

  areaAliases.sort((a, b) => b.alias.length - a.alias.length);

  return {
    areaAliases,
    areasById,
    categoryAliases: dedupeCategoryAliases(catAliases),
  };
}

export function resolveAreaFromGazetteer(
  name: string,
  gazetteer?: SearchEntityGazetteer,
  options: { exactOnly?: boolean } = {},
): GazetteerAreaEntry | null {
  if (!gazetteer || !name) return null;
  const norm = normalizeSearchText(name);
  if (!norm) return null;

  for (const { alias, area } of gazetteer.areaAliases) {
    if (alias === norm) return area;
  }
  if (options.exactOnly) return null;

  for (const { alias, area } of gazetteer.areaAliases) {
    if (norm.includes(alias) || alias.includes(norm)) return area;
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

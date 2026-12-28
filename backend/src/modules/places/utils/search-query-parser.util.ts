import type { AppLocale } from '../../../common/i18n/locale.util';
import {
  type DistanceUnitKind,
  LOCALE_SEARCH_GRAMMAR,
  PLACE_SEARCH_CONFIG,
} from '../places.constants';
import {
  buildNormalizedSpanIndex,
  type CompiledPhrase,
  compilePhrase,
  dedupeLongestFirst,
  escapeRegex,
  normalizeFullWidthPunct,
  normalizeSearchText,
  type NormalizedSpanIndex,
  splitAtLastConnector,
  stripCompiledPhrase,
  stripOriginalRanges,
} from './unicode-span.util';
import {
  buildSearchEntityGazetteer,
  DEFAULT_CATEGORY_ALIASES,
  type GazetteerAreaEntry,
  type GazetteerCoords,
  isDescendantArea,
  isToneCompatibleWithArea,
  isToneCompatibleWithCategory,
  resolveAreaFromGazetteer,
  type SearchEntityGazetteer,
} from './search-gazetteer.util';

// Re-export SRP sibling helpers so existing imports stay backwards-compatible.
export {
  buildSearchEntityGazetteer,
  isDescendantArea,
  normalizeSearchText,
  resolveAreaFromGazetteer,
  type GazetteerAreaEntry,
  type GazetteerCoords,
  type SearchEntityGazetteer,
};

export interface ParsedPlaceSearchQuery {
  rawQuery: string;
  cleanedKeyword: string;
  semanticText?: string;
  categorySlug?: string;
  categorySlugs: string[];
  landmarkAnchor?: string;
  areaName?: string;
  matchedAreaId?: number;
  matchedAreaCoords?: GazetteerCoords;
  matchedAreaFromAreaLandmark?: boolean;
  extractedRadiusMeters?: number;
  isNearbyIntent: boolean;
}

export interface AlternativeSearchIntent {
  query: string;
  label: string;
  isNearbyIntent: boolean;
}

export interface AnalyzedPlaceSearchQuery {
  primary: ParsedPlaceSearchQuery;
  alternativeIntents: AlternativeSearchIntent[];
}

export interface AnalyzeSearchQueryOptions {
  locales?: readonly AppLocale[];
}

export interface CompiledLocaleGrammar {
  nearbyPhrases: string[];
  nearbyEntries: CompiledPhrase[];
  conjunctions: string[];
  landmarkConnectors: string[];
  areaConnectors: string[];
  stopWords: string[];
  stopWordEntries: CompiledPhrase[];
  categoryGenericNounEntries: CompiledPhrase[];
  distanceUnits: Readonly<Record<string, DistanceUnitKind>>;
  distanceRegex: RegExp | null;
  bareDistanceRegex: RegExp | null;
  clauseDelimiterRegex: RegExp;
}

const DEFAULT_GRAMMAR_LOCALES = Object.keys(
  LOCALE_SEARCH_GRAMMAR,
) as AppLocale[];

const compiledGrammarCache = new Map<string, CompiledLocaleGrammar>();

/**
 * Compiles and caches prepositional search grammar strictly for the specified active locales.
 * Pre-compiles phrase regexes once so query parsing runs with zero per-request regex compilation.
 */
export function compileLocaleGrammar(
  locales?: readonly AppLocale[],
): CompiledLocaleGrammar {
  const requested = (
    locales && locales.length > 0 ? locales : DEFAULT_GRAMMAR_LOCALES
  ).filter((loc): loc is AppLocale => loc in LOCALE_SEARCH_GRAMMAR);

  const activeLocales =
    requested.length > 0 ? requested : DEFAULT_GRAMMAR_LOCALES;
  const cacheKey = Array.from(new Set(activeLocales)).sort().join(',');
  const cached = compiledGrammarCache.get(cacheKey);
  if (cached) return cached;

  const grammars = Array.from(new Set(activeLocales)).map(
    (loc) => LOCALE_SEARCH_GRAMMAR[loc],
  );

  const nearbyPhrases = dedupeLongestFirst(
    grammars.flatMap((g) => g.nearbyPhrases),
  );
  const conjunctions = dedupeLongestFirst(
    grammars.flatMap((g) => g.conjunctions),
  );
  const landmarkConnectors = dedupeLongestFirst(
    grammars.flatMap((g) => g.landmarkConnectors),
  );
  const areaConnectors = dedupeLongestFirst(
    grammars.flatMap((g) => g.areaConnectors),
  );
  const stopWords = dedupeLongestFirst(grammars.flatMap((g) => g.stopWords));
  const categoryGenericNouns = dedupeLongestFirst(
    grammars.flatMap((g) => g.categoryGenericNouns),
  );
  const distancePrefixes = dedupeLongestFirst(
    grammars.flatMap((g) => g.distancePrefixes),
  );
  const bareUnitKeys = dedupeLongestFirst(
    grammars.flatMap((g) => g.bareDistanceUnits),
  );

  const distanceUnits: Record<string, DistanceUnitKind> = {};
  for (const g of grammars) {
    for (const [unit, kind] of Object.entries(g.distanceUnits)) {
      const clean = unit.trim().toLowerCase();
      if (clean) distanceUnits[clean] = kind;
    }
  }
  const sortedUnitKeys = dedupeLongestFirst(Object.keys(distanceUnits));

  const escapedDistancePrefixes = distancePrefixes
    .map((p) => escapeRegex(p).replace(/\s+/g, '\\s+'))
    .join('|');
  const distanceRegex =
    distancePrefixes.length > 0 && sortedUnitKeys.length > 0
      ? new RegExp(
          `(?<=^|[\\s,.;:!?()])(?:(?:${escapedDistancePrefixes})\\s+)+(\\d+(?:\\.\\d+)?)\\s*(${sortedUnitKeys.map(escapeRegex).join('|')})(?=$|[\\s,.;:!?()])`,
          'i',
        )
      : null;
  const bareDistanceRegex =
    bareUnitKeys.length > 0
      ? new RegExp(
          `(?<=^|[\\s,.;:!?()])(\\d+(?:\\.\\d+)?)\\s*(${bareUnitKeys.map(escapeRegex).join('|')})(?=$|[\\s,.;:!?()])`,
          'i',
        )
      : null;

  // Split on `;`, `|`, newlines, commas, spaced slash ` / `, or conjunctions (`và`, `hoặc`, `hay`, `and`, `or`).
  // Intentionally avoids hyphen `-` and unspaced slash `/` so names like "Bà Nà - Núi Chúa" & "Bar/Pub" stay intact.
  const conjAlt = conjunctions
    .map((c) => escapeRegex(c).replace(/\s+/g, '\\s+'))
    .join('|');
  const delimiterPattern = conjAlt
    ? `(?:\\s*[;|\\n]+\\s*|\\s*,\\s*|\\s+\\/\\s+|\\s+(?:${conjAlt})\\s+)`
    : `(?:\\s*[;|\\n]+\\s*|\\s*,\\s*|\\s+\\/\\s+)`;

  const compiled: CompiledLocaleGrammar = {
    nearbyPhrases,
    nearbyEntries: nearbyPhrases.map(compilePhrase),
    conjunctions,
    landmarkConnectors,
    areaConnectors,
    stopWords,
    stopWordEntries: stopWords.map(compilePhrase),
    categoryGenericNounEntries: categoryGenericNouns.map(compilePhrase),
    distanceUnits,
    distanceRegex,
    bareDistanceRegex,
    clauseDelimiterRegex: new RegExp(delimiterPattern, 'gi'),
  };

  compiledGrammarCache.set(cacheKey, compiled);
  return compiled;
}

function isNearbyPhraseOnly(
  text: string,
  grammar: CompiledLocaleGrammar,
): boolean {
  const norm = normalizeSearchText(text);
  return grammar.nearbyEntries.some(
    (entry) => norm.includes(entry.phrase) && entry.testRegex.test(norm),
  );
}

function stripConnectorStopWords(
  text: string,
  grammar: CompiledLocaleGrammar,
): string {
  let working = text.replace(/^[\s,;|\-/]+|[\s,;|\-/]+$/g, '').trim();
  let spanIdx: NormalizedSpanIndex | undefined;
  for (const stopEntry of grammar.stopWordEntries) {
    const res = stripCompiledPhrase(working, stopEntry, spanIdx);
    working = res.remaining;
    spanIdx = res.nextIdx;
  }
  return working
    .replace(/^[\s,;|\-/]+|[\s,;|\-/]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDistanceMeters(
  rawVal: number,
  unitKind: DistanceUnitKind,
): number | undefined {
  if (Number.isNaN(rawVal) || rawVal <= 0) return undefined;
  let meters = rawVal * PLACE_SEARCH_CONFIG.METERS_PER_KM;
  if (unitKind === 'm') {
    meters = rawVal;
  } else if (unitKind === 'mile') {
    meters = rawVal * PLACE_SEARCH_CONFIG.METERS_PER_MILE;
  }
  return Math.min(
    Math.max(Math.round(meters), PLACE_SEARCH_CONFIG.MIN_RADIUS_METERS),
    PLACE_SEARCH_CONFIG.MAX_RADIUS_METERS,
  );
}

function extractBareDistance(
  text: string,
  grammar: CompiledLocaleGrammar,
  existingIdx?: NormalizedSpanIndex,
): {
  radiusMeters: number;
  remaining: string;
  matched: boolean;
} {
  if (!grammar.bareDistanceRegex || !text.trim()) {
    return { radiusMeters: 0, remaining: text, matched: false };
  }
  const idx = existingIdx ?? buildNormalizedSpanIndex(text);
  const match = idx.norm.match(grammar.bareDistanceRegex);
  if (!match || match.index === undefined) {
    return { radiusMeters: 0, remaining: text, matched: false };
  }

  const rawVal = parseFloat(match[1]);
  const unitToken = (match[2] || '').toLowerCase();
  const unitKind = grammar.distanceUnits[unitToken] ?? 'km';
  if (
    unitKind === 'm' &&
    rawVal < PLACE_SEARCH_CONFIG.MIN_BARE_METER_DISTANCE
  ) {
    return { radiusMeters: 0, remaining: text, matched: false };
  }

  const radiusMeters = resolveDistanceMeters(rawVal, unitKind);
  if (radiusMeters === undefined) {
    return { radiusMeters: 0, remaining: text, matched: false };
  }

  const startNorm = match.index;
  const endNorm = startNorm + match[0].length;
  if (endNorm <= startNorm || startNorm >= idx.origStart.length) {
    return { radiusMeters: 0, remaining: text, matched: false };
  }

  const remaining = stripOriginalRanges(text, [
    [idx.origStart[startNorm], idx.origEnd[endNorm - 1]],
  ]);
  return { radiusMeters, remaining, matched: true };
}

function parseSingleClause(
  rawClause: string,
  grammar: CompiledLocaleGrammar,
  gazetteer?: SearchEntityGazetteer,
): ParsedPlaceSearchQuery {
  let working = normalizeFullWidthPunct(rawClause || '').trim();
  let extractedRadiusMeters: number | undefined;
  let isNearbyIntent = false;
  let landmarkAnchor: string | undefined;
  let areaName: string | undefined;
  let matchedAreaId: number | undefined;
  let matchedAreaCoords: GazetteerCoords | undefined;
  let matchedAreaFromAreaLandmark = false;

  // Lazy span index shared across all phrase passes and invalidated only on string mutation.
  let spanIdx: NormalizedSpanIndex | undefined = working
    ? buildNormalizedSpanIndex(working)
    : undefined;

  // 1. Extract Distance / Radius from locale grammar config
  if (grammar.distanceRegex && spanIdx) {
    const distMatch = spanIdx.norm.match(grammar.distanceRegex);
    if (distMatch && distMatch.index !== undefined) {
      const rawVal = parseFloat(distMatch[1]);
      const unitToken = (distMatch[2] || '').toLowerCase();
      const unitKind = grammar.distanceUnits[unitToken] ?? 'km';
      extractedRadiusMeters = resolveDistanceMeters(rawVal, unitKind);

      const startNorm = distMatch.index;
      const endNorm = startNorm + distMatch[0].length;
      if (endNorm > startNorm && startNorm < spanIdx.origStart.length) {
        working = stripOriginalRanges(working, [
          [spanIdx.origStart[startNorm], spanIdx.origEnd[endNorm - 1]],
        ]);
        spanIdx = undefined;
      }
    }
  }

  // 2. Detect Nearby Device Intent
  for (const nearbyEntry of grammar.nearbyEntries) {
    const stripped = stripCompiledPhrase(working, nearbyEntry, spanIdx);
    working = stripped.remaining;
    spanIdx = stripped.nextIdx;
    if (stripped.matched) {
      isNearbyIntent = true;
    }
  }

  // 3. Extract Administrative Area ("ở/tại/in/at <Area>") — including nested trailing landmark & leading area clauses
  const areaSplit = splitAtLastConnector(working, grammar.areaConnectors);
  if (
    areaSplit &&
    areaSplit.after &&
    !isNearbyPhraseOnly(areaSplit.after, grammar)
  ) {
    const nestedLandmark = splitAtLastConnector(
      areaSplit.after,
      grammar.landmarkConnectors,
    );
    if (
      nestedLandmark &&
      nestedLandmark.before &&
      nestedLandmark.after &&
      !isNearbyPhraseOnly(nestedLandmark.after, grammar)
    ) {
      areaName = nestedLandmark.before;
      landmarkAnchor = nestedLandmark.after;
      working = areaSplit.before;
      spanIdx = undefined;
    } else if (!areaSplit.before && gazetteer) {
      // Handle leading area clauses ("ở Đà Nẵng quán cafe") by stripping only the matched leading area alias.
      const afterIdx = buildNormalizedSpanIndex(areaSplit.after);
      let matchedLeading = false;
      for (const entry of gazetteer.areaAliases) {
        if (!afterIdx.norm.startsWith(entry.alias)) continue;
        const stripped = stripCompiledPhrase(
          areaSplit.after,
          entry.compiled,
          afterIdx,
        );
        if (
          stripped.matched &&
          isToneCompatibleWithArea(stripped.matchedOrig ?? '', entry.area)
        ) {
          areaName = entry.area.displayName;
          matchedAreaId = entry.area.id;
          matchedAreaCoords = entry.area.coords;
          working = stripped.remaining;
          spanIdx = undefined;
          matchedLeading = true;
          break;
        }
      }
      if (!matchedLeading) {
        areaName = areaSplit.after;
        working = areaSplit.before;
        spanIdx = undefined;
      }
    } else {
      areaName = areaSplit.after;
      working = areaSplit.before;
      spanIdx = undefined;
    }
    if (matchedAreaId === undefined && areaName) {
      const areaEntry = resolveAreaFromGazetteer(areaName, gazetteer);
      if (areaEntry) {
        matchedAreaId = areaEntry.id;
        matchedAreaCoords = areaEntry.coords;
      }
    }
  }

  // 4. Extract Landmark Anchor ("gần/near <Landmark>") — including leading landmark clauses ("gần Cầu Rồng")
  if (!landmarkAnchor) {
    const landmarkSplit = splitAtLastConnector(
      working,
      grammar.landmarkConnectors,
    );
    if (
      landmarkSplit &&
      landmarkSplit.after &&
      !isNearbyPhraseOnly(landmarkSplit.after, grammar)
    ) {
      landmarkAnchor = landmarkSplit.after;
      working = landmarkSplit.before;
      spanIdx = undefined;
      const exactLandmarkArea = resolveAreaFromGazetteer(
        landmarkAnchor,
        gazetteer,
        { exactOnly: true },
      );
      if (exactLandmarkArea && matchedAreaId === undefined) {
        matchedAreaId = exactLandmarkArea.id;
        matchedAreaCoords = exactLandmarkArea.coords;
        matchedAreaFromAreaLandmark = true;
      } else if (matchedAreaId === undefined) {
        const enclosingArea = resolveAreaFromGazetteer(
          landmarkAnchor,
          gazetteer,
        );
        if (enclosingArea) {
          matchedAreaId = enclosingArea.id;
        }
      }
    }
  }

  // 4.5. Extract bare distance ("3km", "500m") only in explicit spatial context (nearby or landmark)
  if (
    extractedRadiusMeters === undefined &&
    (isNearbyIntent || Boolean(landmarkAnchor))
  ) {
    const bareInWorking = extractBareDistance(working, grammar, spanIdx);
    if (bareInWorking.matched) {
      extractedRadiusMeters = bareInWorking.radiusMeters;
      working = bareInWorking.remaining;
      spanIdx = undefined;
    } else if (landmarkAnchor) {
      const bareInAnchor = extractBareDistance(landmarkAnchor, grammar);
      const trimmedAnchor = bareInAnchor.remaining.trim();
      if (bareInAnchor.matched && trimmedAnchor) {
        extractedRadiusMeters = bareInAnchor.radiusMeters;
        landmarkAnchor = trimmedAnchor;
      }
    }
  }

  // 5. Fallback Gazetteer match when user omits prepositions (e.g., "cafe đà nẵng", "ホイアン カフェ")
  if (gazetteer && matchedAreaId === undefined && !landmarkAnchor) {
    for (const entry of gazetteer.areaAliases) {
      const stripped = stripCompiledPhrase(working, entry.compiled, spanIdx);
      spanIdx = stripped.nextIdx;
      if (
        stripped.matched &&
        isToneCompatibleWithArea(stripped.matchedOrig ?? '', entry.area)
      ) {
        areaName = entry.area.displayName;
        matchedAreaId = entry.area.id;
        matchedAreaCoords = entry.area.coords;
        working = stripped.remaining;
        spanIdx = undefined;
        break;
      }
    }
  }

  // Capture full semantic intent text (including category nouns + adjectives) before stripping category aliases.
  const rawSemanticText = stripConnectorStopWords(working, grammar);
  const semanticText = rawSemanticText || undefined;

  // 6. Extract ALL Category Slugs while keeping hyphenated proper titles ("Bà Nà - Núi Chúa") intact
  const isHyphenatedProperTitle =
    matchedAreaId === undefined &&
    !landmarkAnchor &&
    !isNearbyIntent &&
    /\p{Lu}[^\s-]*\s+-\s+\p{Lu}/u.test(working);

  const categoryAliases =
    gazetteer?.categoryAliases ?? DEFAULT_CATEGORY_ALIASES;
  const matchedSlugs = new Set<string>();
  if (!isHyphenatedProperTitle) {
    for (const entry of categoryAliases) {
      const stripped = stripCompiledPhrase(working, entry.compiled, spanIdx);
      spanIdx = stripped.nextIdx;
      if (
        stripped.matched &&
        isToneCompatibleWithCategory(stripped.matchedOrig ?? '', entry)
      ) {
        working = stripped.remaining;
        spanIdx = undefined;
        for (const slug of entry.slugs) {
          matchedSlugs.add(slug);
        }
      }
    }
  }
  const categorySlugs = Array.from(matchedSlugs);

  // 7. Strip generic type nouns ("quán", "tiệm", "places") once a category was extracted, then clean connector stop words
  if (categorySlugs.length > 0) {
    for (const nounEntry of grammar.categoryGenericNounEntries) {
      const res = stripCompiledPhrase(working, nounEntry, spanIdx);
      working = res.remaining;
      spanIdx = res.nextIdx;
    }
  }
  const cleanedKeyword = stripConnectorStopWords(working, grammar);

  return {
    rawQuery: rawClause.trim(),
    cleanedKeyword,
    semanticText,
    categorySlug: categorySlugs[0],
    categorySlugs,
    landmarkAnchor,
    areaName,
    matchedAreaId,
    matchedAreaCoords,
    matchedAreaFromAreaLandmark,
    extractedRadiusMeters,
    isNearbyIntent,
  };
}

interface RawSplitSegment {
  text: string;
  delimiterType: 'strong' | 'comma' | 'conjunction' | null;
}

function splitCandidateClauses(
  rawQuery: string,
  grammar: CompiledLocaleGrammar,
): RawSplitSegment[] {
  const normalizedPunct = normalizeFullWidthPunct(rawQuery).trim();
  if (!normalizedPunct) return [];

  const idx = buildNormalizedSpanIndex(normalizedPunct);
  const segments: RawSplitSegment[] = [];
  let lastOrigPos = 0;

  for (const m of idx.norm.matchAll(grammar.clauseDelimiterRegex)) {
    const normStart = m.index ?? 0;
    const normEnd = normStart + m[0].length;
    if (normStart >= idx.origStart.length || normEnd <= normStart) continue;

    const origDelimStart = idx.origStart[normStart];
    const origDelimEnd = idx.origEnd[normEnd - 1];
    const slice = normalizedPunct.slice(lastOrigPos, origDelimStart).trim();

    let delimiterType: RawSplitSegment['delimiterType'] = 'conjunction';
    if (m[0].includes(',')) {
      delimiterType = 'comma';
    } else if (/[;|\n/]/.test(m[0])) {
      delimiterType = 'strong';
    }

    if (slice) {
      segments.push({ text: slice, delimiterType });
    }
    lastOrigPos = origDelimEnd;
  }

  const tail = normalizedPunct.slice(lastOrigPos).trim();
  if (tail) {
    segments.push({ text: tail, delimiterType: null });
  }

  return segments.length > 0
    ? segments
    : [{ text: normalizedPunct, delimiterType: null }];
}

function getSpatialSignature(parsed: ParsedPlaceSearchQuery): string | null {
  if (parsed.isNearbyIntent) return 'nearby';
  if (parsed.landmarkAnchor && !parsed.matchedAreaFromAreaLandmark) {
    const areaPart = parsed.matchedAreaId ? `@${parsed.matchedAreaId}` : '';
    return `landmark:${normalizeSearchText(parsed.landmarkAnchor)}${areaPart}`;
  }
  if (parsed.matchedAreaId !== undefined) return `area:${parsed.matchedAreaId}`;
  if (parsed.areaName)
    return `areaName:${normalizeSearchText(parsed.areaName)}`;
  if (parsed.landmarkAnchor) {
    return `landmark:${normalizeSearchText(parsed.landmarkAnchor)}`;
  }
  return null;
}

function extractTargetPrefix(
  clauseText: string,
  grammar: CompiledLocaleGrammar,
): string {
  const connectors = [...grammar.landmarkConnectors, ...grammar.areaConnectors];
  const landmarkOrAreaSplit = splitAtLastConnector(clauseText, connectors);
  if (landmarkOrAreaSplit?.before) {
    return stripConnectorStopWords(landmarkOrAreaSplit.before, grammar);
  }
  let working = clauseText;
  let spanIdx: NormalizedSpanIndex | undefined;
  for (const nearbyEntry of grammar.nearbyEntries) {
    const res = stripCompiledPhrase(working, nearbyEntry, spanIdx);
    working = res.remaining;
    spanIdx = res.nextIdx;
  }
  return stripConnectorStopWords(working, grammar);
}

interface ClauseNode {
  parsed: ParsedPlaceSearchQuery;
  delimiterType: RawSplitSegment['delimiterType'];
}

function reduceHierarchicalClauses(
  nodes: ClauseNode[],
  gazetteer?: SearchEntityGazetteer,
): ClauseNode[] {
  const reduced: ClauseNode[] = [];

  for (const curr of nodes) {
    const prev = reduced[reduced.length - 1];
    if (!prev || prev.delimiterType !== 'comma') {
      reduced.push(curr);
      continue;
    }

    const c = curr.parsed;
    const p = prev.parsed;
    const isPureRadius =
      c.extractedRadiusMeters !== undefined &&
      c.categorySlugs.length === 0 &&
      !c.cleanedKeyword &&
      !c.isNearbyIntent &&
      !c.landmarkAnchor &&
      !c.areaName &&
      c.matchedAreaId === undefined;
    const isPureLocation =
      !isPureRadius &&
      c.categorySlugs.length === 0 &&
      !c.isNearbyIntent &&
      !c.landmarkAnchor;
    const isPureLandmark =
      Boolean(c.landmarkAnchor) &&
      c.categorySlugs.length === 0 &&
      !c.cleanedKeyword &&
      !c.isNearbyIntent;

    // 1. Trailing pure radius modifier after comma (e.g. "quán ăn gần Cầu Rồng, bán kính 3km")
    if (isPureRadius) {
      prev.parsed = {
        ...p,
        rawQuery: `${p.rawQuery}, ${c.rawQuery}`,
        extractedRadiusMeters:
          p.extractedRadiusMeters ?? c.extractedRadiusMeters,
      };
      prev.delimiterType = curr.delimiterType;
      continue;
    }

    // 2. Landmark + comma + Area/District chain (e.g. "nhà hàng gần Cầu Rồng, Hải Châu, Đà Nẵng")
    const firstHasUnresolvedAreaLandmark =
      Boolean(p.landmarkAnchor) && p.matchedAreaId === undefined;
    const secondResolvesArea =
      c.matchedAreaId !== undefined ||
      (isPureLocation &&
        c.rawQuery.split(/\s+/).length <=
          PLACE_SEARCH_CONFIG.MAX_COMMA_LOCATION_WORDS);

    if (
      firstHasUnresolvedAreaLandmark &&
      isPureLocation &&
      secondResolvesArea
    ) {
      const mergedAreaName = c.areaName || c.rawQuery.trim();
      const mergedAreaEntry =
        (c.matchedAreaId !== undefined
          ? gazetteer?.areasById.get(c.matchedAreaId)
          : undefined) ?? resolveAreaFromGazetteer(mergedAreaName, gazetteer);

      prev.parsed = {
        ...p,
        rawQuery: `${p.rawQuery}, ${c.rawQuery}`,
        areaName: mergedAreaEntry?.displayName || mergedAreaName,
        matchedAreaId: mergedAreaEntry?.id ?? c.matchedAreaId,
        matchedAreaCoords: mergedAreaEntry?.coords ?? c.matchedAreaCoords,
        extractedRadiusMeters:
          p.extractedRadiusMeters ?? c.extractedRadiusMeters,
      };
      prev.delimiterType = curr.delimiterType;
      continue;
    }

    // 3. Child Area + comma + Parent Area (e.g. "cafe ở Hội An, Quảng Nam")
    if (
      p.matchedAreaId !== undefined &&
      c.matchedAreaId !== undefined &&
      isPureLocation &&
      isDescendantArea(p.matchedAreaId, c.matchedAreaId, gazetteer)
    ) {
      prev.parsed = {
        ...p,
        rawQuery: `${p.rawQuery}, ${c.rawQuery}`,
        extractedRadiusMeters:
          p.extractedRadiusMeters ?? c.extractedRadiusMeters,
      };
      prev.delimiterType = curr.delimiterType;
      continue;
    }

    // 4. Area + comma + Landmark (e.g. "quán cafe ở Đà Nẵng, gần Cầu Rồng")
    if (
      (p.areaName || p.matchedAreaId !== undefined) &&
      !p.landmarkAnchor &&
      isPureLandmark
    ) {
      prev.parsed = {
        ...p,
        rawQuery: `${p.rawQuery}, ${c.rawQuery}`,
        landmarkAnchor: c.landmarkAnchor,
        matchedAreaFromAreaLandmark:
          p.matchedAreaId !== undefined ? false : c.matchedAreaFromAreaLandmark,
        extractedRadiusMeters:
          p.extractedRadiusMeters ?? c.extractedRadiusMeters,
      };
      prev.delimiterType = curr.delimiterType;
      continue;
    }

    reduced.push(curr);
  }

  return reduced;
}

function mergeClauseGroup(
  clauses: ParsedPlaceSearchQuery[],
  rawQuery: string,
  grammar: CompiledLocaleGrammar,
): ParsedPlaceSearchQuery {
  const mergedSlugs = new Set<string>();
  const keywordParts: string[] = [];
  const semanticParts: string[] = [];
  let isNearbyIntent = false;
  let landmarkAnchor: string | undefined;
  let areaName: string | undefined;
  let matchedAreaId: number | undefined;
  let matchedAreaCoords: GazetteerCoords | undefined;
  let matchedAreaFromAreaLandmark = false;
  let extractedRadiusMeters: number | undefined;

  for (const seg of clauses) {
    for (const slug of seg.categorySlugs) mergedSlugs.add(slug);
    if (seg.cleanedKeyword) keywordParts.push(seg.cleanedKeyword);
    if (seg.semanticText) semanticParts.push(seg.semanticText);
    if (seg.isNearbyIntent) isNearbyIntent = true;
    if (!landmarkAnchor && seg.landmarkAnchor) {
      landmarkAnchor = seg.landmarkAnchor;
      matchedAreaFromAreaLandmark = Boolean(seg.matchedAreaFromAreaLandmark);
    }
    if (!areaName && seg.areaName) areaName = seg.areaName;
    if (matchedAreaId === undefined && seg.matchedAreaId !== undefined) {
      matchedAreaId = seg.matchedAreaId;
      matchedAreaCoords = seg.matchedAreaCoords;
    }
    if (
      extractedRadiusMeters === undefined &&
      seg.extractedRadiusMeters !== undefined
    ) {
      extractedRadiusMeters = seg.extractedRadiusMeters;
    }
  }

  const categorySlugs = Array.from(mergedSlugs);
  const cleanedKeyword = stripConnectorStopWords(
    keywordParts.join(' '),
    grammar,
  );
  const mergedSemanticText = stripConnectorStopWords(
    semanticParts.join(' '),
    grammar,
  );

  return {
    rawQuery,
    cleanedKeyword,
    semanticText: mergedSemanticText || undefined,
    categorySlug: categorySlugs[0],
    categorySlugs,
    landmarkAnchor,
    areaName,
    matchedAreaId,
    matchedAreaCoords,
    matchedAreaFromAreaLandmark,
    extractedRadiusMeters,
    isNearbyIntent,
  };
}

/**
 * Multi-intent query analyzer using "Split-Then-Judge" strategy (`First-Clause Wins` on conflicts).
 */
export function analyzeSearchQuery(
  rawQuery: string,
  gazetteer?: SearchEntityGazetteer,
  options: AnalyzeSearchQueryOptions = {},
): AnalyzedPlaceSearchQuery {
  const grammar = compileLocaleGrammar(options.locales);
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) {
    return {
      primary: parseSingleClause('', grammar, gazetteer),
      alternativeIntents: [],
    };
  }

  const segments = splitCandidateClauses(trimmed, grammar);
  if (segments.length <= 1) {
    return {
      primary: parseSingleClause(trimmed, grammar, gazetteer),
      alternativeIntents: [],
    };
  }

  const parsedNodes: ClauseNode[] = segments.map((seg) => ({
    parsed: parseSingleClause(seg.text, grammar, gazetteer),
    delimiterType: seg.delimiterType,
  }));

  // 1. Hierarchical Stack Reduction ("Landmark, District, City", "Area, Landmark", "Child, Parent")
  const reduced = reduceHierarchicalClauses(parsedNodes, gazetteer);
  if (reduced.length === 1) {
    return {
      primary: { ...reduced[0].parsed, rawQuery: trimmed },
      alternativeIntents: [],
    };
  }

  // 2. Evaluate spatial signatures across reduced clauses
  const distinctSignatures = new Set<string>();
  for (const node of reduced) {
    const sig = getSpatialSignature(node.parsed);
    if (sig) distinctSignatures.add(sig);
  }

  const hasStrongSeparateClauses =
    reduced.slice(0, -1).some((node) => node.delimiterType === 'strong') &&
    reduced.filter(
      (n) =>
        Boolean(getSpatialSignature(n.parsed)) ||
        Boolean(n.parsed.cleanedKeyword),
    ).length >= 2;

  // Conflicting Spatial Intents -> Group leading non-spatial prefix + First-Clause Wins + Alternative Chips
  if (distinctSignatures.size >= 2 || hasStrongSeparateClauses) {
    let firstSpatialIdx = reduced.findIndex(
      (n) => getSpatialSignature(n.parsed) !== null,
    );
    if (firstSpatialIdx < 0) firstSpatialIdx = 0;

    // Only fold leading non-spatial prefix clauses when not separated by strong delimiters (`;`, `|`, etc.)
    let groupStartIdx = 0;
    for (let i = 0; i < firstSpatialIdx; i++) {
      if (reduced[i].delimiterType === 'strong') {
        groupStartIdx = i + 1;
      }
    }

    const canFoldLeadingPrefix =
      firstSpatialIdx > groupStartIdx &&
      !hasStrongSeparateClausesFrom(reduced, groupStartIdx, firstSpatialIdx);

    const primaryEndIdx = canFoldLeadingPrefix ? firstSpatialIdx : 0;
    const primarySlice = reduced
      .slice(0, primaryEndIdx + 1)
      .map((n) => n.parsed);
    const primary =
      primarySlice.length === 1
        ? primarySlice[0]
        : mergeClauseGroup(
            primarySlice,
            primarySlice.map((p) => p.rawQuery).join(' '),
            grammar,
          );

    const primaryTarget = extractTargetPrefix(primary.rawQuery, grammar);
    const seenAltQueries = new Set<string>([
      normalizeSearchText(primary.rawQuery),
    ]);
    const alternativeIntents: AlternativeSearchIntent[] = [];

    for (let i = primaryEndIdx + 1; i < reduced.length; i++) {
      const seg = reduced[i].parsed;
      if (!getSpatialSignature(seg) && !hasStrongSeparateClauses) continue;

      const needsTargetInheritance =
        seg.categorySlugs.length === 0 &&
        !seg.cleanedKeyword &&
        Boolean(primaryTarget);
      const effectiveAltQuery = needsTargetInheritance
        ? `${primaryTarget} ${seg.rawQuery}`.trim()
        : seg.rawQuery;

      const normAlt = normalizeSearchText(effectiveAltQuery);
      if (!normAlt || seenAltQueries.has(normAlt)) continue;
      seenAltQueries.add(normAlt);

      alternativeIntents.push({
        query: effectiveAltQuery,
        label: effectiveAltQuery,
        isNearbyIntent: seg.isNearbyIntent,
      });

      if (
        alternativeIntents.length >= PLACE_SEARCH_CONFIG.MAX_ALTERNATIVE_INTENTS
      ) {
        break;
      }
    }

    return { primary, alternativeIntents };
  }

  // 3. Composable Multi-Intent (0 or 1 shared spatial intent -> merge all categories & constraints)
  return {
    primary: mergeClauseGroup(
      reduced.map((n) => n.parsed),
      trimmed,
      grammar,
    ),
    alternativeIntents: [],
  };
}

function hasStrongSeparateClausesFrom(
  nodes: ClauseNode[],
  startIdx: number,
  endIdx: number,
): boolean {
  for (let i = startIdx; i < endIdx; i++) {
    if (nodes[i]?.delimiterType === 'strong') return true;
  }
  return false;
}

/**
 * Strips a matched enclosing area alias from a compound landmark string
 * (e.g. "Cầu Rồng Đà Nẵng" -> "Cầu Rồng") so DB landmark lookups succeed
 * when the user omits a comma before the area name.
 */
export function stripAreaAliasFromLandmark(
  landmarkAnchor: string,
  areaId: number,
  gazetteer?: SearchEntityGazetteer,
): string | null {
  const original = landmarkAnchor.trim();
  if (!original || !gazetteer) return null;

  let spanIdx: NormalizedSpanIndex | undefined;
  for (const entry of gazetteer.areaAliases) {
    if (entry.area.id !== areaId) continue;
    const stripped = stripCompiledPhrase(original, entry.compiled, spanIdx);
    spanIdx = stripped.nextIdx;
    if (
      stripped.matched &&
      isToneCompatibleWithArea(stripped.matchedOrig ?? '', entry.area)
    ) {
      const cleaned = stripped.remaining
        .replace(/^[\s,;|\-/]+|[\s,;|\-/]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return cleaned && cleaned !== original ? cleaned : null;
    }
  }
  return null;
}

/** Backwards-compatible single-result wrapper returning the primary parsed intent. */
export function parseSearchQuery(
  rawQuery: string,
  gazetteer?: SearchEntityGazetteer,
  options?: AnalyzeSearchQueryOptions,
): ParsedPlaceSearchQuery {
  return analyzeSearchQuery(rawQuery, gazetteer, options).primary;
}

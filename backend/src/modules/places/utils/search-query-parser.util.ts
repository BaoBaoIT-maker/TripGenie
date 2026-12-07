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
  distanceUnits: Readonly<Record<string, DistanceUnitKind>>;
  distanceRegex: RegExp | null;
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
  const distancePrefixes = dedupeLongestFirst(
    grammars.flatMap((g) => g.distancePrefixes),
  );

  const distanceUnits: Record<string, DistanceUnitKind> = {};
  for (const g of grammars) {
    for (const [unit, kind] of Object.entries(g.distanceUnits)) {
      const clean = unit.trim().toLowerCase();
      if (clean) distanceUnits[clean] = kind;
    }
  }
  const sortedUnitKeys = dedupeLongestFirst(Object.keys(distanceUnits));

  const distanceRegex =
    distancePrefixes.length > 0 && sortedUnitKeys.length > 0
      ? new RegExp(
          `(?<=^|[\\s,.;:!?()])(?:${distancePrefixes.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|')})\\s+(\\d+(?:\\.\\d+)?)\\s*(${sortedUnitKeys.map(escapeRegex).join('|')})(?=$|[\\s,.;:!?()])`,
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
    distanceUnits,
    distanceRegex,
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
  let working = text.replace(/^[\s,;|\-\/]+|[\s,;|\-\/]+$/g, '').trim();
  let spanIdx: NormalizedSpanIndex | undefined;
  for (const stopEntry of grammar.stopWordEntries) {
    const res = stripCompiledPhrase(working, stopEntry, spanIdx);
    working = res.remaining;
    spanIdx = res.nextIdx;
  }
  return working
    .replace(/^[\s,;|\-\/]+|[\s,;|\-\/]+$/g, '')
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

function parseSingleClause(
  rawClause: string,
  grammar: CompiledLocaleGrammar,
  gazetteer?: SearchEntityGazetteer,
  options: { allowPrefixlessLandmark?: boolean } = {},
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

  // 3. Extract Administrative Area ("ở/tại/in/at <Area>") — including nested trailing landmark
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
    } else {
      areaName = areaSplit.after;
    }
    working = areaSplit.before;
    spanIdx = undefined;
    const areaEntry = resolveAreaFromGazetteer(areaName, gazetteer);
    if (areaEntry) {
      matchedAreaId = areaEntry.id;
      matchedAreaCoords = areaEntry.coords;
    }
  }

  // 4. Extract Landmark Anchor ("gần/near <Landmark>")
  if (!landmarkAnchor) {
    const landmarkSplit = splitAtLastConnector(
      working,
      grammar.landmarkConnectors,
    );
    if (
      landmarkSplit &&
      landmarkSplit.after &&
      (landmarkSplit.before || options.allowPrefixlessLandmark) &&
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
      working = stripped.remaining;
      spanIdx = stripped.nextIdx;
      if (stripped.matched) {
        matchedSlugs.add(entry.slug);
      }
    }
  }
  const categorySlugs = Array.from(matchedSlugs);

  // 7. Clean leftover connector stop words & stray punctuation
  const cleanedKeyword = stripConnectorStopWords(working, grammar);

  return {
    rawQuery: rawClause.trim(),
    cleanedKeyword,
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
    } else if (/[;|\n\/]/.test(m[0])) {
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

function getSpatialSignature(
  parsed: ParsedPlaceSearchQuery,
): string | null {
  if (parsed.isNearbyIntent) return 'nearby';
  if (parsed.landmarkAnchor && !parsed.matchedAreaFromAreaLandmark) {
    const areaPart = parsed.matchedAreaId ? `@${parsed.matchedAreaId}` : '';
    return `landmark:${normalizeSearchText(parsed.landmarkAnchor)}${areaPart}`;
  }
  if (parsed.matchedAreaId !== undefined) return `area:${parsed.matchedAreaId}`;
  if (parsed.areaName) return `areaName:${normalizeSearchText(parsed.areaName)}`;
  if (parsed.landmarkAnchor) {
    return `landmark:${normalizeSearchText(parsed.landmarkAnchor)}`;
  }
  return null;
}

function extractTargetPrefix(
  clauseText: string,
  grammar: CompiledLocaleGrammar,
): string {
  const connectors = [
    ...grammar.landmarkConnectors,
    ...grammar.areaConnectors,
  ];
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

  const parsedSegments = segments.map((seg, index) =>
    parseSingleClause(seg.text, grammar, gazetteer, {
      allowPrefixlessLandmark: index > 0,
    }),
  );

  // 1. Hierarchical Refinement (e.g., "quán ăn gần Cầu Rồng, Đà Nẵng" or "cafe ở Hội An, Quảng Nam")
  if (segments.length === 2) {
    const first = parsedSegments[0];
    const second = parsedSegments[1];
    const isComma = segments[0].delimiterType === 'comma';
    const secondIsPureLocation =
      second.categorySlugs.length === 0 &&
      !second.isNearbyIntent &&
      !second.landmarkAnchor;

    const firstHasOnlyLandmark =
      Boolean(first.landmarkAnchor) &&
      !first.areaName &&
      first.matchedAreaId === undefined;
    const secondResolvesArea =
      second.matchedAreaId !== undefined ||
      (isComma &&
        secondIsPureLocation &&
        second.rawQuery.split(/\s+/).length <=
          PLACE_SEARCH_CONFIG.MAX_COMMA_LOCATION_WORDS);

    if (
      isComma &&
      firstHasOnlyLandmark &&
      secondIsPureLocation &&
      secondResolvesArea
    ) {
      const mergedAreaName = second.areaName || second.rawQuery.trim();
      const mergedAreaEntry =
        (second.matchedAreaId !== undefined
          ? gazetteer?.areasById.get(second.matchedAreaId)
          : undefined) ?? resolveAreaFromGazetteer(mergedAreaName, gazetteer);

      return {
        primary: {
          ...first,
          rawQuery: trimmed,
          areaName: mergedAreaEntry?.displayName || mergedAreaName,
          matchedAreaId: mergedAreaEntry?.id ?? second.matchedAreaId,
          matchedAreaCoords:
            mergedAreaEntry?.coords ?? second.matchedAreaCoords,
        },
        alternativeIntents: [],
      };
    }

    if (
      first.matchedAreaId !== undefined &&
      second.matchedAreaId !== undefined &&
      secondIsPureLocation &&
      isDescendantArea(first.matchedAreaId, second.matchedAreaId, gazetteer)
    ) {
      return {
        primary: { ...first, rawQuery: trimmed },
        alternativeIntents: [],
      };
    }
  }

  // 2. Evaluate spatial signatures across all clauses
  const distinctSignatures = new Set<string>();
  for (const seg of parsedSegments) {
    const sig = getSpatialSignature(seg);
    if (sig) distinctSignatures.add(sig);
  }

  const hasStrongSeparateClauses =
    segments[0].delimiterType === 'strong' &&
    parsedSegments.filter(
      (s) => Boolean(getSpatialSignature(s)) || Boolean(s.cleanedKeyword),
    ).length >= 2;

  // Conflicting Spatial Intents -> First-Clause Wins + Alternative Intent Chips (with ellipsis inheritance)
  if (distinctSignatures.size >= 2 || hasStrongSeparateClauses) {
    const primary = parsedSegments[0];
    const primaryTarget = extractTargetPrefix(primary.rawQuery, grammar);
    const seenAltQueries = new Set<string>([
      normalizeSearchText(primary.rawQuery),
    ]);
    const alternativeIntents: AlternativeSearchIntent[] = [];

    for (let i = 1; i < parsedSegments.length; i++) {
      const seg = parsedSegments[i];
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

  // 3. Composable Multi-Intent (0 or 1 shared spatial intent -> merge categories & constraints)
  const mergedSlugs = new Set<string>();
  const keywordParts: string[] = [];
  let isNearbyIntent = false;
  let landmarkAnchor: string | undefined;
  let areaName: string | undefined;
  let matchedAreaId: number | undefined;
  let matchedAreaCoords: GazetteerCoords | undefined;
  let matchedAreaFromAreaLandmark = false;
  let extractedRadiusMeters: number | undefined;

  for (const seg of parsedSegments) {
    for (const slug of seg.categorySlugs) mergedSlugs.add(slug);
    if (seg.cleanedKeyword) keywordParts.push(seg.cleanedKeyword);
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

  return {
    primary: {
      rawQuery: trimmed,
      cleanedKeyword,
      categorySlug: categorySlugs[0],
      categorySlugs,
      landmarkAnchor,
      areaName,
      matchedAreaId,
      matchedAreaCoords,
      matchedAreaFromAreaLandmark,
      extractedRadiusMeters,
      isNearbyIntent,
    },
    alternativeIntents: [],
  };
}

/** Backwards-compatible single-result wrapper returning the primary parsed intent. */
export function parseSearchQuery(
  rawQuery: string,
  gazetteer?: SearchEntityGazetteer,
  options?: AnalyzeSearchQueryOptions,
): ParsedPlaceSearchQuery {
  return analyzeSearchQuery(rawQuery, gazetteer, options).primary;
}

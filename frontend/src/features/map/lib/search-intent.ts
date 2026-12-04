import {
  DEFAULT_MAX_RADIUS_KM,
  KM_PER_MILE,
  MAX_COMMA_LOCATION_WORDS,
  MIN_AREA_MATCH_LEN,
  RADIUS_SNAP_THRESHOLDS,
  SEARCH_PREFLIGHT_GRAMMAR,
} from "../map-config";
import type { RadiusKm } from "../types";

export interface ParsedSearchIntent {
  rawQuery: string;
  cleanedKeyword: string;
  isNearbyIntent: boolean;
  hasMultipleSpatialClauses: boolean;
  extractedRadiusKm?: RadiusKm;
  anchorLandmark?: string;
  areaName?: string;
}

export interface MatchableTravelArea {
  name: string;
  nameVi?: string | null;
  slug: string;
  translations?: Record<string, string> | null;
}

/**
 * Snaps any numeric distance (in km) to the closest supported system RadiusKm.
 */
export function snapToRadiusKm(val: number): RadiusKm {
  for (const { maxKm, radius } of RADIUS_SNAP_THRESHOLDS) {
    if (val <= maxKm) return radius;
  }
  return DEFAULT_MAX_RADIUS_KM;
}

function dedupeLongestFirst(items: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    const clean = item.trim();
    if (clean) seen.add(clean);
  }
  return Array.from(seen).sort((a, b) => b.length - a.length);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeFullWidthPunct(text: string): string {
  return text
    .replace(/[，、]/g, ",")
    .replace(/；/g, ";")
    .replace(/｜/g, "|");
}

export function normalizeIntentText(text: string): string {
  return normalizeFullWidthPunct(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const GRAMMAR_VALUES = Object.values(SEARCH_PREFLIGHT_GRAMMAR);
const NEARBY_PHRASES = dedupeLongestFirst(
  GRAMMAR_VALUES.flatMap((g) => g.nearbyPhrases),
);
const LANDMARK_CONNECTORS = dedupeLongestFirst(
  GRAMMAR_VALUES.flatMap((g) => g.landmarkConnectors),
);
const AREA_CONNECTORS = dedupeLongestFirst(
  GRAMMAR_VALUES.flatMap((g) => g.areaConnectors),
);
const CONJUNCTIONS = dedupeLongestFirst(
  GRAMMAR_VALUES.flatMap((g) => g.conjunctions),
);
const DISTANCE_PREFIXES = dedupeLongestFirst(
  GRAMMAR_VALUES.flatMap((g) => g.distancePrefixes),
);
const DISTANCE_UNITS = GRAMMAR_VALUES.reduce<Record<string, "km" | "m" | "mile">>(
  (acc, g) => ({ ...acc, ...g.distanceUnits }),
  {},
);
const SORTED_DISTANCE_UNITS = dedupeLongestFirst(Object.keys(DISTANCE_UNITS));

const DISTANCE_PATTERN = new RegExp(
  `(?<=^|[\\s,.;:!?()])(?:${DISTANCE_PREFIXES.map((p) => escapeRegex(p).replace(/\s+/g, "\\s+")).join("|")})\\s+(\\d+(?:\\.\\d+)?)\\s*(${SORTED_DISTANCE_UNITS.map(escapeRegex).join("|")})(?=$|[\\s,.;:!?()])`,
  "i",
);

const CLAUSE_SPLIT_REGEX = new RegExp(
  `(?:\\s*[;|\\n]+\\s*|\\s*,\\s*|\\s+\\/\\s+|\\s+(?:${CONJUNCTIONS.map((c) => escapeRegex(c).replace(/\s+/g, "\\s+")).join("|")})\\s+)`,
  "gi",
);

function buildNormalizedSpanIndex(originalText: string): {
  norm: string;
  origStart: number[];
  origEnd: number[];
} {
  const normChars: string[] = [];
  const origStart: number[] = [];
  const origEnd: number[] = [];

  for (let i = 0; i < originalText.length; ) {
    const cp = originalText.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const rawChar = originalText.slice(i, i + step);
    const mapped = normalizeFullWidthPunct(rawChar)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLowerCase();

    for (let j = 0; j < mapped.length; j++) {
      normChars.push(mapped[j]);
      origStart.push(i);
      origEnd.push(i + step);
    }
    i += step;
  }

  return { norm: normChars.join(""), origStart, origEnd };
}

function stripRanges(text: string, ranges: Array<[number, number]>): string {
  if (ranges.length === 0) return text;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  const parts: string[] = [];
  for (const [start, end] of sorted) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(" ");
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join("").replace(/\s+/g, " ").trim();
}

function stripPhrase(
  originalText: string,
  phrase: string,
): { matched: boolean; remaining: string } {
  const idx = buildNormalizedSpanIndex(originalText);
  const escaped = escapeRegex(phrase).replace(/\s+/g, "\\s+");
  const regex = new RegExp(
    `(?:^|[\\s,.;:!?()|+\\-]+)${escaped}(?=$|[\\s,.;:!?()|+\\-]+)`,
    "gi",
  );
  const ranges: Array<[number, number]> = [];

  for (const m of idx.norm.matchAll(regex)) {
    const matchIndex = m.index ?? 0;
    const leadingDelim = m[0].match(/^[\s,.;:!?()|+\-]+/);
    const offset = leadingDelim ? leadingDelim[0].length : 0;
    const normStart = matchIndex + offset;
    const normEnd = matchIndex + m[0].length;
    if (normEnd > normStart && normStart < idx.origStart.length) {
      ranges.push([idx.origStart[normStart], idx.origEnd[normEnd - 1]]);
    }
  }

  if (ranges.length === 0) return { matched: false, remaining: originalText };
  return { matched: true, remaining: stripRanges(originalText, ranges) };
}

function splitAtLastConnector(
  originalText: string,
  connectors: readonly string[],
): { before: string; after: string } | null {
  const idx = buildNormalizedSpanIndex(originalText);
  const alt = connectors
    .map((c) => escapeRegex(c).replace(/\s+/g, "\\s+"))
    .join("|");
  const match = idx.norm.match(new RegExp(`(?:^|\\s)(${alt})\\s+([^,;]+)$`, "i"));
  if (!match || match.index === undefined) return null;

  const connectorText = match[1];
  const afterGroup = match[2];
  const normConnectorStart =
    match.index + match[0].toLowerCase().indexOf(connectorText.toLowerCase());
  const normAfterStart = idx.norm.length - afterGroup.length;

  return {
    before: originalText
      .slice(0, normConnectorStart > 0 ? idx.origStart[normConnectorStart] : 0)
      .trim(),
    after: originalText
      .slice(
        normAfterStart < idx.origStart.length
          ? idx.origStart[normAfterStart]
          : originalText.length,
      )
      .trim(),
  };
}

function isNearbyOnly(text: string): boolean {
  const norm = normalizeIntentText(text);
  return NEARBY_PHRASES.some((p) => {
    const escaped = escapeRegex(p).replace(/\s+/g, "\\s+");
    return new RegExp(`(?:^|[\\s,.;:!?()])${escaped}(?=$|[\\s,.;:!?()])`, "i").test(
      norm,
    );
  });
}

function parseSingleIntentClause(
  clause: string,
  allowPrefixlessLandmark = false,
): Omit<ParsedSearchIntent, "hasMultipleSpatialClauses"> {
  let working = normalizeFullWidthPunct(clause || "").trim();
  let extractedRadiusKm: RadiusKm | undefined;
  let isNearbyIntent = false;
  let anchorLandmark: string | undefined;
  let areaName: string | undefined;

  // 1. Distance / Radius
  const distSpanIdx = buildNormalizedSpanIndex(working);
  const distMatch = distSpanIdx.norm.match(DISTANCE_PATTERN);
  if (distMatch && distMatch.index !== undefined) {
    const rawVal = parseFloat(distMatch[1]);
    const unitKind = DISTANCE_UNITS[(distMatch[2] || "").toLowerCase()] ?? "km";
    let kmVal = rawVal;
    if (unitKind === "m") kmVal = rawVal / 1000;
    else if (unitKind === "mile") kmVal = rawVal * KM_PER_MILE;

    if (!Number.isNaN(kmVal) && kmVal > 0) {
      extractedRadiusKm = snapToRadiusKm(kmVal);
    }
    const endNorm = distMatch.index + distMatch[0].length;
    if (endNorm > distMatch.index && distMatch.index < distSpanIdx.origStart.length) {
      working = stripRanges(working, [
        [distSpanIdx.origStart[distMatch.index], distSpanIdx.origEnd[endNorm - 1]],
      ]);
    }
  }

  // 2. Nearby device intent BEFORE Area/Landmark
  for (const phrase of NEARBY_PHRASES) {
    const stripped = stripPhrase(working, phrase);
    if (stripped.matched) {
      isNearbyIntent = true;
      working = stripped.remaining;
    }
  }

  // 3. Administrative Area ("ở/tại/in/at")
  const areaSplit = splitAtLastConnector(working, AREA_CONNECTORS);
  if (areaSplit && areaSplit.after && !isNearbyOnly(areaSplit.after)) {
    const nestedLandmark = splitAtLastConnector(
      areaSplit.after,
      LANDMARK_CONNECTORS,
    );
    if (
      nestedLandmark &&
      nestedLandmark.before &&
      nestedLandmark.after &&
      !isNearbyOnly(nestedLandmark.after)
    ) {
      areaName = nestedLandmark.before;
      anchorLandmark = nestedLandmark.after;
    } else {
      areaName = areaSplit.after;
    }
    working = areaSplit.before;
  }

  // 4. Landmark Anchor ("gần/quanh/near ...")
  if (!anchorLandmark) {
    const anchorSplit = splitAtLastConnector(working, LANDMARK_CONNECTORS);
    if (
      anchorSplit &&
      anchorSplit.after &&
      (anchorSplit.before || allowPrefixlessLandmark) &&
      !isNearbyOnly(anchorSplit.after)
    ) {
      anchorLandmark = anchorSplit.after;
      working = anchorSplit.before;
    }
  }

  return {
    rawQuery: clause,
    cleanedKeyword: working.replace(/\s+/g, " ").trim(),
    isNearbyIntent,
    extractedRadiusKm,
    anchorLandmark,
    areaName,
  };
}

function splitPreFlightClauses(rawQuery: string): Array<{
  text: string;
  isComma: boolean;
}> {
  const normalizedPunct = normalizeFullWidthPunct(rawQuery).trim();
  if (!normalizedPunct) return [];
  const idx = buildNormalizedSpanIndex(normalizedPunct);
  const segments: Array<{ text: string; isComma: boolean }> = [];
  let lastOrigPos = 0;

  for (const m of idx.norm.matchAll(CLAUSE_SPLIT_REGEX)) {
    const normStart = m.index ?? 0;
    const normEnd = normStart + m[0].length;
    if (normStart >= idx.origStart.length || normEnd <= normStart) continue;
    const origStart = idx.origStart[normStart];
    const origEnd = idx.origEnd[normEnd - 1];
    const slice = normalizedPunct.slice(lastOrigPos, origStart).trim();
    if (slice) segments.push({ text: slice, isComma: m[0].includes(",") });
    lastOrigPos = origEnd;
  }
  const tail = normalizedPunct.slice(lastOrigPos).trim();
  if (tail) segments.push({ text: tail, isComma: false });
  return segments;
}

/**
 * Matches a travel area mentioned inside a query (longest alias first, word-boundary safe)
 * so preposition-less searches like "cafe Hội An" synchronize the Frontend area dropdown cleanly.
 */
export function findMatchingTravelArea<T extends MatchableTravelArea>(
  queryText: string,
  areas: readonly T[],
  options: { firstClauseOnly?: boolean } = {},
): T | undefined {
  if (!queryText || areas.length === 0) return undefined;
  const targetText = options.firstClauseOnly
    ? (splitPreFlightClauses(queryText)[0]?.text ?? queryText)
    : queryText;
  const normQuery = normalizeIntentText(targetText);
  if (!normQuery) return undefined;

  const candidates: Array<{ alias: string; area: T }> = [];
  for (const area of areas) {
    if (area.slug === "viet-nam") continue;
    const rawNames = [
      area.nameVi || "",
      area.name,
      area.slug.replace(/-/g, " "),
      ...(area.translations ? Object.values(area.translations) : []),
    ];
    for (const raw of rawNames) {
      const alias = normalizeIntentText(raw);
      if (alias.length >= MIN_AREA_MATCH_LEN) {
        candidates.push({ alias, area });
      }
    }
  }

  candidates.sort((a, b) => b.alias.length - a.alias.length);
  for (const { alias, area } of candidates) {
    const escaped = escapeRegex(alias).replace(/\s+/g, "\\s+");
    const regex = new RegExp(
      `(?:^|[\\s,.;:!?()|+\\-])${escaped}(?=$|[\\s,.;:!?()|+\\-])`,
      "i",
    );
    if (regex.test(normQuery)) {
      return area;
    }
  }
  return undefined;
}

/**
 * Parses user search query for pre-flight Frontend UX (GPS permission trigger, radius sync,
 * and detecting conflicting spatial clauses using First-Clause Wins).
 */
export function parseSearchIntent(rawQuery: string): ParsedSearchIntent {
  const trimmed = (rawQuery || "").trim();
  const segments = splitPreFlightClauses(trimmed);
  if (segments.length <= 1) {
    return {
      ...parseSingleIntentClause(trimmed),
      hasMultipleSpatialClauses: false,
    };
  }

  const parsedSegments = segments.map((s, i) =>
    parseSingleIntentClause(s.text, i > 0),
  );

  // Hierarchical refinement ("quán ăn gần Cầu Rồng, Đà Nẵng") -> single query
  if (
    segments.length === 2 &&
    segments[0].isComma &&
    parsedSegments[0].anchorLandmark &&
    !parsedSegments[0].areaName &&
    !parsedSegments[1].isNearbyIntent &&
    !parsedSegments[1].anchorLandmark &&
    !parsedSegments[1].areaName &&
    parsedSegments[1].cleanedKeyword.split(/\s+/).filter(Boolean).length <=
      MAX_COMMA_LOCATION_WORDS
  ) {
    return {
      ...parsedSegments[0],
      rawQuery: trimmed,
      areaName: parsedSegments[1].cleanedKeyword || undefined,
      hasMultipleSpatialClauses: false,
    };
  }

  const spatialSignatures = new Set<string>();
  for (const seg of parsedSegments) {
    if (seg.isNearbyIntent) spatialSignatures.add("nearby");
    else if (seg.anchorLandmark)
      spatialSignatures.add(`landmark:${normalizeIntentText(seg.anchorLandmark)}`);
    else if (seg.areaName)
      spatialSignatures.add(`area:${normalizeIntentText(seg.areaName)}`);
  }

  if (spatialSignatures.size >= 2) {
    return {
      ...parsedSegments[0],
      rawQuery: trimmed,
      hasMultipleSpatialClauses: true,
    };
  }

  return {
    ...parseSingleIntentClause(trimmed),
    hasMultipleSpatialClauses: false,
  };
}

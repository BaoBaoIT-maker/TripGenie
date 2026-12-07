export const CJK_CHAR_REGEX =
  /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;

const LATIN_DELIM_LEFT = '(?:^|[\\s,.;:!?()|+\\-])';
const LATIN_DELIM_RIGHT = '(?=$|[\\s,.;:!?()|+\\-])';

export interface NormalizedSpanIndex {
  norm: string;
  origStart: number[];
  origEnd: number[];
}

export interface CompiledPhrase {
  phrase: string;
  regex: RegExp;
  testRegex: RegExp;
  isCjk: boolean;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function dedupeLongestFirst(items: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const item of items) {
    const clean = item.trim();
    if (clean) unique.add(clean);
  }
  return Array.from(unique).sort((a, b) => b.length - a.length);
}

export function normalizeFullWidthPunct(text: string): string {
  return text
    .replace(/[，、]/g, ',')
    .replace(/；/g, ';')
    .replace(/｜/g, '|');
}

export function normalizeSearchText(input: string): string {
  if (!input) return '';
  return normalizeFullWidthPunct(input)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds an index mapping each character of the NFD-folded lowercase string back to its
 * exact `[start, end)` range in `originalText`, preserving original diacritics when stripping spans.
 */
export function buildNormalizedSpanIndex(
  originalText: string,
): NormalizedSpanIndex {
  const normChars: string[] = [];
  const origStart: number[] = [];
  const origEnd: number[] = [];

  for (let i = 0; i < originalText.length; ) {
    const cp = originalText.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const rawChar = originalText.slice(i, i + step);
    const mapped = normalizeFullWidthPunct(rawChar)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase();

    for (let j = 0; j < mapped.length; j++) {
      normChars.push(mapped[j]);
      origStart.push(i);
      origEnd.push(i + step);
    }
    i += step;
  }

  return { norm: normChars.join(''), origStart, origEnd };
}

export function buildPhraseRegex(phrase: string, global = false): RegExp {
  const escaped = escapeRegex(phrase).replace(/\s+/g, '\\s+');
  const pattern = CJK_CHAR_REGEX.test(phrase)
    ? escaped
    : `${LATIN_DELIM_LEFT}${escaped}${LATIN_DELIM_RIGHT}`;
  return new RegExp(pattern, global ? 'gi' : 'i');
}

export function compilePhrase(phrase: string): CompiledPhrase {
  return {
    phrase,
    regex: buildPhraseRegex(phrase, true),
    testRegex: buildPhraseRegex(phrase, false),
    isCjk: CJK_CHAR_REGEX.test(phrase),
  };
}

export function stripOriginalRanges(
  text: string,
  ranges: Array<[number, number]>,
): string {
  if (ranges.length === 0) return text;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  const parts: string[] = [];
  for (const [start, end] of sorted) {
    if (start > cursor) {
      parts.push(text.slice(cursor, start));
    }
    parts.push(' ');
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/**
 * Strips a pre-compiled phrase using an optional pre-computed span index.
 * Returns `nextIdx` intact when unmatched so callers avoid redundant NFD normalization in loops.
 */
export function stripCompiledPhrase(
  originalText: string,
  compiled: CompiledPhrase,
  existingIdx?: NormalizedSpanIndex,
): {
  matched: boolean;
  remaining: string;
  matchedOrig?: string;
  nextIdx?: NormalizedSpanIndex;
} {
  if (!originalText || !compiled.phrase) {
    return { matched: false, remaining: originalText, nextIdx: existingIdx };
  }
  const idx = existingIdx ?? buildNormalizedSpanIndex(originalText);
  if (!idx.norm.includes(compiled.phrase)) {
    return { matched: false, remaining: originalText, nextIdx: idx };
  }

  const ranges: Array<[number, number]> = [];
  for (const m of idx.norm.matchAll(compiled.regex)) {
    const matchIndex = m.index ?? 0;
    const matchedStr = m[0];
    const leadingDelimMatch = !compiled.isCjk
      ? matchedStr.match(/^[\s,.;:!?()|+\-]+/)
      : null;
    const offset = leadingDelimMatch ? leadingDelimMatch[0].length : 0;
    const normStart = matchIndex + offset;
    const normEnd = matchIndex + matchedStr.length;
    if (normEnd > normStart && normStart < idx.origStart.length) {
      ranges.push([idx.origStart[normStart], idx.origEnd[normEnd - 1]]);
    }
  }

  if (ranges.length === 0) {
    return { matched: false, remaining: originalText, nextIdx: idx };
  }
  const [firstStart, firstEnd] = ranges[0];
  return {
    matched: true,
    matchedOrig: originalText.slice(firstStart, firstEnd),
    remaining: stripOriginalRanges(originalText, ranges),
    nextIdx: undefined,
  };
}

export function stripNormalizedPhrase(
  originalText: string,
  phrase: string,
): { matched: boolean; remaining: string } {
  const res = stripCompiledPhrase(originalText, compilePhrase(phrase));
  return { matched: res.matched, remaining: res.remaining };
}

export function splitAtLastConnector(
  originalText: string,
  connectors: readonly string[],
): { before: string; after: string } | null {
  if (connectors.length === 0) return null;
  const idx = buildNormalizedSpanIndex(originalText);
  const joinedConnectors = connectors
    .map((c) => escapeRegex(c).replace(/\s+/g, '\\s+'))
    .join('|');
  const connectorRegex = new RegExp(
    `(?:^|\\s)(${joinedConnectors})\\s+([^,;]+)$`,
    'i',
  );
  const match = idx.norm.match(connectorRegex);
  if (!match || match.index === undefined) return null;

  const fullNormStart = match.index;
  const connectorText = match[1];
  const afterGroup = match[2];
  const connectorStartInMatch = match[0]
    .toLowerCase()
    .indexOf(connectorText.toLowerCase());
  const normConnectorStart = fullNormStart + connectorStartInMatch;
  const normAfterStart = idx.norm.length - afterGroup.length;

  const origBeforeEnd =
    normConnectorStart > 0 ? idx.origStart[normConnectorStart] : 0;
  const origAfterStart =
    normAfterStart < idx.origStart.length
      ? idx.origStart[normAfterStart]
      : originalText.length;

  return {
    before: originalText.slice(0, origBeforeEnd).trim(),
    after: originalText.slice(origAfterStart).trim(),
  };
}

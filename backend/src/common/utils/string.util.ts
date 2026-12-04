/**
 * Vietnamese string normalization utility.
 * Extracted from OsmProvider for reuse across the codebase.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const unorm = require('unorm') as typeof import('unorm');

/**
 * Strips Vietnamese diacritics and lowercases a string.
 * Used for fuzzy deduplication matching.
 *
 * @example
 * normalizeVietnamese('Nhà Hàng Bờ Biển') => 'nha hang bo bien'
 */
export function normalizeVietnamese(str: string): string {
  if (!str) return '';
  return unorm
    .nfd(str)
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export type SearchIntent = 'coordinates' | 'address' | 'keyword';

const VIETNAM_BOUNDS = {
  MIN_LAT: 8,
  MAX_LAT: 24,
  MIN_LNG: 102,
  MAX_LNG: 110,
} as const;

const ADDRESS_ACCENTED_HINTS = [
  'phường',
  'quận',
  'huyện',
  'xã',
  'đường',
  'phố',
  'hẻm',
  'ngõ',
  'thành phố',
  'tỉnh',
] as const;

const ADDRESS_ASCII_HINTS = [
  'street',
  'ward',
  'district',
  'avenue',
  'road',
  'boulevard',
  'lane',
  'alley',
] as const;

const ADDRESS_DISTRICT_NUMBER_PATTERN = 'quan\\s+\\d+';

const escapeWordPattern = (word: string) =>
  word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

const ADDRESS_ACCENTED_HINT_PATTERN = new RegExp(
  `(?:^|[\\s,.;:!?()]+)(${ADDRESS_ACCENTED_HINTS.map(escapeWordPattern).join('|')})(?=$|[\\s,.;:!?()]+)`,
  'iu',
);

const ADDRESS_ASCII_HINT_PATTERN = new RegExp(
  `(?:^|[\\s,.;:!?()]+)(${[ADDRESS_DISTRICT_NUMBER_PATTERN, ...ADDRESS_ASCII_HINTS.map(escapeWordPattern)].join('|')})(?=$|[\\s,.;:!?()]+)`,
  'i',
);

/**
 * Classifies a search query into coordinates, address, or keyword intent.
 * Coordinates → reverse-geocode then nearby search.
 * Address     → forward-geocode then nearby search.
 * Keyword     → DB keyword search with NLP fallback.
 *
 * ponytail: regex heuristics — distinguishes exact accented Vietnamese admin nouns
 * (e.g. "quận" vs "quán", "phố" vs "phở") so category phrases never trip address geocoding.
 * Upgrade path: replace with an ML classifier if false-positive rate grows.
 */
export function detectSearchIntent(query: string): SearchIntent {
  const q = query.trim();

  // Two decimal numbers separated by comma or whitespace, within Vietnam bounds
  const m = q.match(/^(-?\d{1,2}\.?\d*)[,\s]+(-?\d{2,3}\.?\d*)$/);
  if (m) {
    const lat = parseFloat(m[1]);
    const lng = parseFloat(m[2]);
    if (
      lat >= VIETNAM_BOUNDS.MIN_LAT &&
      lat <= VIETNAM_BOUNDS.MAX_LAT &&
      lng >= VIETNAM_BOUNDS.MIN_LNG &&
      lng <= VIETNAM_BOUNDS.MAX_LNG
    ) {
      return 'coordinates';
    }
  }

  // Street-number addresses or unambiguous accented/ASCII administrative keywords
  const norm = normalizeVietnamese(q).replace(/đ/g, 'd');
  if (
    /^\d+[a-z]?(?:\/\d+)?\s+\S/i.test(norm) ||
    ADDRESS_ACCENTED_HINT_PATTERN.test(q) ||
    ADDRESS_ASCII_HINT_PATTERN.test(norm)
  ) {
    return 'address';
  }

  return 'keyword';
}

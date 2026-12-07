/**
 * Vietnamese string normalization & language-independent search intent utilities.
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

const STREET_NUMBER_PATTERN = /^\d+[a-z]?(?:\/\d+)?\s+\S/i;
const HYPHENATED_BLOCK_ADDRESS_PATTERN = /(?:^|\s)\d+-\d+(?:-\d+)?(?=$|\s|,)/;
const MAX_ADDRESS_SEGMENT_WORDS = 6;

/**
 * Parses decimal coordinate pairs (`lat, lng` or `lat lng`) inside Vietnam bounds.
 */
export function parseVietnamCoordinates(
  query: string,
): { lat: number; lng: number } | null {
  const q = query.trim();
  const m = q.match(/^(-?\d{1,2}\.?\d*)[,\s]+(-?\d{2,3}\.?\d*)$/);
  if (!m) return null;

  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  if (
    lat >= VIETNAM_BOUNDS.MIN_LAT &&
    lat <= VIETNAM_BOUNDS.MAX_LAT &&
    lng >= VIETNAM_BOUNDS.MIN_LNG &&
    lng <= VIETNAM_BOUNDS.MAX_LNG
  ) {
    return { lat, lng };
  }
  return null;
}

/**
 * Language-independent structural check for physical street addresses across any country.
 * Avoids brittle per-language keyword regexes (e.g. "đường", "street", "rue", "通り"):
 * - Matches leading street numbers ("123 Bạch Đằng", "221B Baker St") or block numbers ("1-2-3 Shibuya").
 * - Optionally matches comma-separated hierarchical addresses ("duong bach dang, da nang", "Rue de Rivoli, Paris")
 *   when callers already verified no place category was detected.
 */
export function hasStructuralAddressCue(
  query: string,
  options: { allowCommaHierarchy?: boolean } = {},
): boolean {
  const q = query.trim();
  if (!q) return false;

  const norm = normalizeVietnamese(q).replace(/đ/g, 'd');
  if (
    STREET_NUMBER_PATTERN.test(norm) ||
    HYPHENATED_BLOCK_ADDRESS_PATTERN.test(norm)
  ) {
    return true;
  }

  if (options.allowCommaHierarchy) {
    const parts = q
      .split(/[,，]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (
      parts.length >= 2 &&
      parts.every((p) => p.split(/\s+/).length <= MAX_ADDRESS_SEGMENT_WORDS)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Classifies a search query into coordinates, address, or keyword intent.
 * Coordinates → reverse-geocode then nearby search.
 * Address     → forward-geocode then nearby search.
 * Keyword     → DB keyword search with NLP fallback.
 */
export function detectSearchIntent(query: string): SearchIntent {
  if (parseVietnamCoordinates(query)) {
    return 'coordinates';
  }
  if (hasStructuralAddressCue(query)) {
    return 'address';
  }
  return 'keyword';
}

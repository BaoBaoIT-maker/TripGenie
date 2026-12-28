export const SUPPORTED_LOCALES = ['vi', 'en'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'vi';
export type TranslationsMap = Record<string, string>;
export type TranslationsPatch = Record<string, string | null | undefined>;

export function isSupportedLocale(value: string): value is AppLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Parses an HTTP `Accept-Language` header (or raw locale code) into a supported AppLocale.
 * Honors primary language tags (e.g. `en`, `en-US,en;q=0.9`, `vi-VN`) and safely falls back to `vi`.
 */
export function parseLocale(
  raw: string | string[] | null | undefined,
): AppLocale {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== 'string') return DEFAULT_LOCALE;

  const primary = value.split(',')[0]?.trim().toLowerCase() ?? '';
  if (primary === 'en' || primary.startsWith('en-')) return 'en';
  if (primary === 'vi' || primary.startsWith('vi-')) return 'vi';

  return DEFAULT_LOCALE;
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Extracts a clean string-only translations map from a Prisma JSONB field. */
export function parseTranslationsMap(raw: unknown): TranslationsMap | null {
  if (!isPlainRecord(raw)) return null;
  const result: TranslationsMap = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.trim()) {
      result[k] = v.trim();
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Merges a partial locale patch into an existing JSONB translations map while keeping
 * `DEFAULT_LOCALE` synchronized with the canonical column when provided.
 */
export function mergeTranslationsMap(
  existing: unknown,
  patch: TranslationsPatch | null | undefined,
  defaultLocaleValue?: string | null,
): TranslationsMap | null {
  const next: TranslationsMap = { ...(parseTranslationsMap(existing) ?? {}) };

  if (isPlainRecord(patch)) {
    for (const loc of SUPPORTED_LOCALES) {
      if (!Object.prototype.hasOwnProperty.call(patch, loc)) continue;
      const val = patch[loc];
      if (val === undefined) continue;
      const trimmed = typeof val === 'string' ? val.trim() : '';
      if (!trimmed) {
        delete next[loc];
      } else {
        next[loc] = trimmed;
      }
    }
  }

  if (defaultLocaleValue !== undefined) {
    const trimmedDefault = defaultLocaleValue?.trim() ?? '';
    if (trimmedDefault) {
      next[DEFAULT_LOCALE] = trimmedDefault;
    } else {
      delete next[DEFAULT_LOCALE];
    }
  }

  return Object.keys(next).length > 0 ? next : null;
}

/**
 * Resolves a localized label from a JSONB translations map with graceful fallback:
 * translations[locale] -> (for non-vi locales: translations.en) -> fallback.
 */
export function resolveLocalizedText(
  fallback: string,
  translations: unknown,
  locale: AppLocale = DEFAULT_LOCALE,
): string {
  const map = parseTranslationsMap(translations);
  if (map) {
    const exact = map[locale];
    if (exact) return exact;
    if (locale !== 'vi' && map.en) return map.en;
  }
  return fallback;
}

export interface PlaceTranslationFields {
  name?: string;
  description?: string;
  address?: string;
}

/** Sanitizes a place's localized `{ [locale]: { name?, description?, address? } }` JSONB map. */
export function parsePlaceTranslations(
  raw: unknown,
): Record<string, PlaceTranslationFields> | null {
  if (!isPlainRecord(raw)) return null;
  const result: Record<string, PlaceTranslationFields> = {};
  for (const [localeKey, entry] of Object.entries(raw)) {
    const loc = localeKey.trim();
    if (!loc || !isPlainRecord(entry)) continue;
    const fields: PlaceTranslationFields = {};
    if (typeof entry.name === 'string' && entry.name.trim()) {
      fields.name = entry.name.trim();
    }
    if (typeof entry.description === 'string' && entry.description.trim()) {
      fields.description = entry.description.trim();
    }
    if (typeof entry.address === 'string' && entry.address.trim()) {
      fields.address = entry.address.trim();
    }
    if (Object.keys(fields).length > 0) {
      result[loc] = fields;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

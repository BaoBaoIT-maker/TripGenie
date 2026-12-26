import {
  DEFAULT_MAX_RADIUS_KM,
  NEARBY_PREFLIGHT_CONFIG,
  RADIUS_SNAP_THRESHOLDS,
} from "../map-config";
import type { RadiusKm } from "../types";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeIntentText(text: string): string {
  return text
    .replace(/[，、]/g, ",")
    .replace(/；/g, ";")
    .replace(/｜/g, "|")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const CONJUNCTION_ALT = [...NEARBY_PREFLIGHT_CONFIG.conjunctions]
  .sort((a, b) => b.length - a.length)
  .map((c) => escapeRegex(c).replace(/\s+/g, "\\s+"))
  .join("|");

const FIRST_CLAUSE_DELIMITER_REGEX = new RegExp(
  `(?:\\s*[;|\\n]+\\s*|\\s*,\\s*|\\s+\\/\\s+|\\s+(?:${CONJUNCTION_ALT})\\s+)`,
  "i",
);

const NEARBY_PHRASE_REGEXES = Array.from(
  new Set(Object.values(NEARBY_PREFLIGHT_CONFIG.phrasesByLocale).flat()),
)
  .sort((a, b) => b.length - a.length)
  .map((phrase) => {
    const escaped = escapeRegex(phrase).replace(/\s+/g, "\\s+");
    return new RegExp(`(?:^|[\\s,.;:!?()|+\\-])${escaped}(?=$|[\\s,.;:!?()|+\\-])`, "i");
  });

const SPATIAL_CONNECTOR_ALT = [...NEARBY_PREFLIGHT_CONFIG.spatialConnectors]
  .sort((a, b) => b.length - a.length)
  .map((c) => escapeRegex(c).replace(/\s+/g, "\\s+"))
  .join("|");

const SPATIAL_CONNECTOR_REGEX = new RegExp(
  `(?:^|[\\s,.;:!?()|+\\-])(?:${SPATIAL_CONNECTOR_ALT})\\s+\\S`,
  "i",
);

/**
 * Snaps any numeric distance (in km) to the closest supported system RadiusKm.
 */
export function snapToRadiusKm(val: number): RadiusKm {
  for (const { maxKm, radius } of RADIUS_SNAP_THRESHOLDS) {
    if (val <= maxKm) return radius;
  }
  return DEFAULT_MAX_RADIUS_KM;
}

// ponytail: thin GPS-only pre-flight on FE so navigator.geolocation fires inside the submit user gesture (Safari/iOS & single round-trip); all full NLP query parsing lives exclusively on Backend.
export function hasNearbyIntent(rawQuery: string): boolean {
  const norm = normalizeIntentText(rawQuery || "");
  if (!norm) return false;
  const clauses = norm
    .split(FIRST_CLAUSE_DELIMITER_REGEX)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    if (NEARBY_PHRASE_REGEXES.some((regex) => regex.test(clause))) {
      return true;
    }
    // Stop at the first non-nearby spatial clause (e.g. "ở Đà Nẵng", "gần Cầu Rồng") to match Backend First-Clause Wins.
    if (SPATIAL_CONNECTOR_REGEX.test(clause)) {
      return false;
    }
  }
  return false;
}

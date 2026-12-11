"use client";

import { useState, useEffect } from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_METADATA,
  SUPPORTED_LOCALES,
  type Locale,
} from "@/i18n/config";
import { COMMUNITY_UI_CONSTANTS } from "@/services/community.service";

export function buildInitialLocaleMap(
  defaultValue: string | null | undefined,
  translations?: Record<string, string> | null,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const loc of SUPPORTED_LOCALES) {
    if (loc === DEFAULT_LOCALE) {
      result[loc] =
        defaultValue?.trim() || translations?.[loc]?.trim() || "";
    } else {
      result[loc] = translations?.[loc]?.trim() || "";
    }
  }
  return result;
}

export function buildTranslationsPatch(
  map: Record<string, string>,
): Record<string, string | null> {
  const patch: Record<string, string | null> = {};
  for (const loc of SUPPORTED_LOCALES) {
    const trimmed = (map[loc] ?? "").trim();
    patch[loc] = trimmed.length > 0 ? trimmed : null;
  }
  return patch;
}

export interface LocalizedGroupFieldsLabels {
  languageLabel: string;
  optionalTag: string;
  nameLabel: string;
  namePlaceholder: string;
  subtitleLabel: string;
  subtitlePlaceholder: string;
}

interface LocalizedGroupFieldsProps {
  idPrefix: string;
  resetKey?: string | number | boolean;
  nameTranslations: Record<string, string>;
  subtitleTranslations: Record<string, string>;
  onChangeNameTranslations: (next: Record<string, string>) => void;
  onChangeSubtitleTranslations: (next: Record<string, string>) => void;
  labels: LocalizedGroupFieldsLabels;
}

/**
 * Data-driven locale-tabbed group metadata inputs driven by `SUPPORTED_LOCALES`
 * so adding new locales never requires modal layout or prop changes.
 */
export function LocalizedGroupFields({
  idPrefix,
  resetKey,
  nameTranslations,
  subtitleTranslations,
  onChangeNameTranslations,
  onChangeSubtitleTranslations,
  labels,
}: LocalizedGroupFieldsProps) {
  const [activeLocale, setActiveLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    setActiveLocale(DEFAULT_LOCALE);
  }

  const isDefaultLocale = activeLocale === DEFAULT_LOCALE;
  const activeMeta = LOCALE_METADATA[activeLocale];
  const currentName = nameTranslations[activeLocale] ?? "";
  const currentSubtitle = subtitleTranslations[activeLocale] ?? "";
  const defaultNameHint = (nameTranslations[DEFAULT_LOCALE] ?? "").trim();
  const defaultSubtitleHint = (
    subtitleTranslations[DEFAULT_LOCALE] ?? ""
  ).trim();

  return (
    <div className="space-y-3">
      {/* Compact Locale Switcher Tablist */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-[#64748B]">
          {labels.languageLabel}
        </span>
        <div
          role="tablist"
          aria-label={labels.languageLabel}
          className="inline-flex items-center gap-1 p-0.5 rounded-[10px] bg-[#F1F5F9] border border-[#E2E8F0]"
        >
          {SUPPORTED_LOCALES.map((loc) => {
            const meta = LOCALE_METADATA[loc];
            const isSelected = loc === activeLocale;
            const isFilled = Boolean(nameTranslations[loc]?.trim());
            const isRequiredLoc = loc === DEFAULT_LOCALE;

            return (
              <button
                key={loc}
                id={`${idPrefix}-tab-${loc}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`${idPrefix}-tabpanel`}
                aria-label={meta.displayLabel}
                onClick={() => setActiveLocale(loc)}
                className={`h-7 px-2.5 rounded-[8px] text-[11px] font-bold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                  isSelected
                    ? "bg-white text-[#0194F3] shadow-2xs"
                    : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                <span>{meta.shortLabel}</span>
                {isRequiredLoc ? (
                  <span className="text-rose-500" aria-hidden="true">
                    *
                  </span>
                ) : (
                  isFilled && (
                    <span
                      className="size-1.5 rounded-full bg-emerald-500"
                      aria-hidden="true"
                    />
                  )
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Localized Name & Subtitle Panel */}
      <div
        id={`${idPrefix}-tabpanel`}
        role="tabpanel"
        aria-labelledby={`${idPrefix}-tab-${activeLocale}`}
        className="space-y-3"
      >
        {/* Localized Name Input */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${idPrefix}-name-input`}
              className="block text-xs font-extrabold text-[#0F172A]"
            >
              {labels.nameLabel} ({activeMeta.shortLabel}){" "}
              {isDefaultLocale && <span className="text-rose-500">*</span>}
            </label>
            {!isDefaultLocale && (
              <span className="text-[10px] font-semibold text-[#64748B] bg-[#F1F5F9] px-1.5 py-0.5 rounded-md">
                {labels.optionalTag}
              </span>
            )}
          </div>
          <input
            id={`${idPrefix}-name-input`}
            type="text"
            required={isDefaultLocale}
            maxLength={COMMUNITY_UI_CONSTANTS.MAX_GROUP_NAME_LENGTH}
            value={currentName}
            onChange={(e) =>
              onChangeNameTranslations({
                ...nameTranslations,
                [activeLocale]: e.target.value,
              })
            }
            placeholder={
              !isDefaultLocale && defaultNameHint
                ? defaultNameHint
                : labels.namePlaceholder
            }
            className="w-full h-10 px-3.5 rounded-[12px] border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] focus:outline-none focus:border-[#0194F3] focus:bg-white transition-colors"
          />
        </div>

        {/* Localized Subtitle Input */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${idPrefix}-subtitle-input`}
              className="block text-xs font-extrabold text-[#0F172A]"
            >
              {labels.subtitleLabel} ({activeMeta.shortLabel})
            </label>
            {!isDefaultLocale && (
              <span className="text-[10px] font-semibold text-[#64748B] bg-[#F1F5F9] px-1.5 py-0.5 rounded-md">
                {labels.optionalTag}
              </span>
            )}
          </div>
          <input
            id={`${idPrefix}-subtitle-input`}
            type="text"
            maxLength={COMMUNITY_UI_CONSTANTS.MAX_GROUP_SUBTITLE_LENGTH}
            value={currentSubtitle}
            onChange={(e) =>
              onChangeSubtitleTranslations({
                ...subtitleTranslations,
                [activeLocale]: e.target.value,
              })
            }
            placeholder={
              !isDefaultLocale && defaultSubtitleHint
                ? defaultSubtitleHint
                : labels.subtitlePlaceholder
            }
            className="w-full h-10 px-3.5 rounded-[12px] border border-[#E2E8F0] bg-[#F8FAFC] text-xs text-[#0F172A] focus:outline-none focus:border-[#0194F3] focus:bg-white transition-colors"
          />
        </div>
      </div>
    </div>
  );
}

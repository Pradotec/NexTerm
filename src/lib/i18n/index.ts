// Small, typed, in-repo i18n layer. `en` is the base; `fr` must mirror its keys
// (enforced by tsc). Components read strings through `useT()` (re-renders on a
// language change); non-React code (toasts, menu builders) uses the standalone
// `t()`.

import { useMemo } from "react";
import { create } from "zustand";
import { en, type MessageKey } from "./en";
import { fr } from "./fr";

export type { MessageKey };

/** The resolved, concrete UI language. */
export type Language = "en" | "fr";
/** The user-facing setting: "system" picks the language from the OS/browser. */
export type LanguageSetting = "system" | "en" | "fr";

const CATALOGS: Record<Language, Record<MessageKey, string>> = { en, fr };

/**
 * Resolves the active language from the setting. For "system" we read
 * `navigator.language`: anything starting with "fr" → French, else English.
 * In jsdom/tests `navigator.language` is English, so "system" → English there,
 * which keeps the existing text-based tests green.
 */
export function resolveLanguage(setting: LanguageSetting): Language {
  if (setting === "en" || setting === "fr") return setting;
  const nav = typeof navigator !== "undefined" ? navigator.language : "en";
  return typeof nav === "string" && nav.toLowerCase().startsWith("fr") ? "fr" : "en";
}

interface I18nState {
  lang: Language;
  /** Apply a language setting live (re-renders every `useT()` consumer). */
  setLanguage: (setting: LanguageSetting) => void;
}

export const useI18n = create<I18nState>((set) => ({
  lang: resolveLanguage("system"),
  setLanguage: (setting) => {
    const lang = resolveLanguage(setting);
    if (typeof document !== "undefined") document.documentElement.lang = lang;
    set({ lang });
  },
}));

export type TVars = Record<string, string | number>;

/** Which plural form index to use. English: only 1 is singular. French: 0 and 1. */
function pluralIndex(lang: Language, n: number): 0 | 1 {
  if (lang === "fr") return Math.abs(n) >= 2 ? 1 : 0;
  return n === 1 ? 0 : 1;
}

function format(lang: Language, template: string, vars?: TVars): string {
  let out = template;
  // Plural: "one form|other form", selected when a numeric `count` var is given.
  if (vars && typeof vars.count === "number" && out.includes("|")) {
    const forms = out.split("|");
    out = forms[pluralIndex(lang, vars.count)] ?? forms[0];
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
  return out;
}

export function translate(lang: Language, key: MessageKey, vars?: TVars): string {
  const msg = CATALOGS[lang]?.[key] ?? en[key] ?? key;
  return format(lang, msg, vars);
}

export type TFunction = (key: MessageKey, vars?: TVars) => string;

/** React hook: a `t` bound to the current language that re-renders on change. */
export function useT(): TFunction {
  const lang = useI18n((s) => s.lang);
  return useMemo<TFunction>(() => (key, vars) => translate(lang, key, vars), [lang]);
}

/** Non-reactive translate, for code outside React (toasts, menu builders). */
export function t(key: MessageKey, vars?: TVars): string {
  return translate(useI18n.getState().lang, key, vars);
}

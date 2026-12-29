import { useSyncExternalStore } from "react";
import type english from "./locales/en.json";

// Keep autonyms recognizable even when the selected language is unfamiliar.
export const languages = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  "pt-BR": "Português (Brasil)",
  ru: "Русский",
} as const;

export type Locale = keyof typeof languages;
export type Preference = "auto" | Locale;
export type Message = keyof typeof english;
type Dictionary = Record<Message, string>;

// Only the active dictionary is loaded. No network service or worker import is needed.
const catalogs = {
  "zh-TW": () => import("./locales/zh-TW.json"),
  en: () => import("./locales/en.json"),
  ja: () => import("./locales/ja.json"),
  ko: () => import("./locales/ko.json"),
  es: () => import("./locales/es.json"),
  fr: () => import("./locales/fr.json"),
  de: () => import("./locales/de.json"),
  "pt-BR": () => import("./locales/pt-BR.json"),
  ru: () => import("./locales/ru.json"),
} satisfies Record<Exclude<Locale, "zh-CN">, () => Promise<{ default: Dictionary }>>;

export function browserLocale(tag: string): Locale {
  const [base = "", ...parts] = tag.trim().toLowerCase().replaceAll("_", "-").split("-");
  if (base === "zh") {
    if (parts.includes("hans")) return "zh-CN";
    return parts.some((part) => ["hant", "tw", "hk", "mo"].includes(part)) ? "zh-TW" : "zh-CN";
  }
  if (base === "pt") return "pt-BR";
  return Object.hasOwn(languages, base) ? (base as Locale) : "en";
}

const preferenceKey = "apiMock.language";
const listeners = new Set<() => void>();
let snapshot: { preference: Preference; locale: Locale } = { preference: "auto", locale: "zh-CN" };
let dictionary: Dictionary | undefined;
let generation = 0;

function storedPreference(): Preference {
  try {
    const value = localStorage.getItem(preferenceKey);
    if (value && Object.hasOwn(languages, value)) return value as Locale;
  } catch {
    // The appearance menu can still change the language for this page.
  }
  return "auto";
}

async function activate(preference: Preference) {
  const request = ++generation;
  let locale = preference === "auto" ? browserLocale(navigator.language) : preference;
  let next: Dictionary | undefined;
  if (locale !== "zh-CN") {
    try {
      next = (await catalogs[locale]()).default;
    } catch {
      // A stale unpacked extension may have lost its previous chunk during an
      // update. Keep the built-in UI available so the user can still reload it.
      locale = "zh-CN";
    }
  }
  // Ignore a slower import if another panel or a subsequent choice superseded it.
  if (request !== generation) return;
  dictionary = next;
  snapshot = { preference, locale };
  document.documentElement.lang = locale;
  listeners.forEach((notify) => notify());
}

export async function initializeLanguage() {
  window.addEventListener("storage", (event) => {
    if (event.key === preferenceKey || event.key === null) void activate(storedPreference());
  });
  window.addEventListener("languagechange", () => {
    if (snapshot.preference === "auto") void activate("auto");
  });
  await activate(storedPreference());
}

export function setLanguage(preference: Preference) {
  void activate(preference);
  try {
    if (preference === "auto") localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, preference);
    return true;
  } catch {
    return false;
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
export const currentLocale = () => snapshot.locale;

// Only format display metrics. The JSON editor and wire values remain byte-for-byte unchanged.
const decimals = new Map<string, Intl.NumberFormat>();
export function formatDecimal(value: number, digits: 1 | 2 = 1) {
  const locale = currentLocale();
  const key = locale + digits;
  let format = decimals.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    decimals.set(key, format);
  }
  return format.format(value);
}

export function t(key: Message, ...args: unknown[]): string {
  const value = dictionary?.[key] ?? key;
  return args.length ? value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) : value;
}

// Only pass application-owned labels or diagnostics here, never request/response data.
export function uiLabel(value: string): string {
  return dictionary && Object.hasOwn(dictionary, value) ? dictionary[value as Message] : value;
}

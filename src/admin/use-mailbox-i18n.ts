import { computed, ref } from "vue";
import type { MailboxKey, MailboxLocaleCode, MailboxShortKey } from "./i18n.ts";
import {
  loadMailboxDict,
  MAILBOX_NAV_LABELS,
  type MailboxDictionary,
  resolveMailboxLocaleCode,
} from "./locale-loader.ts";

const fallbackLocale = ref<string>("en");
let externalLocale: { readonly value: string } | null = null;
const loadedDicts = ref<Partial<Record<MailboxLocaleCode, MailboxDictionary>>>({});
const inFlight = new Map<MailboxLocaleCode, Promise<MailboxDictionary>>();

export function setMailboxLocaleSource(locale: { readonly value: string }): void {
  externalLocale = locale;
}

export function registerMailboxDict(locale: string, dict: MailboxDictionary): void {
  const code = resolveMailboxLocaleCode(locale);
  if (loadedDicts.value[code] === dict) return;
  loadedDicts.value = { ...loadedDicts.value, [code]: dict };
}

export function preloadMailboxLocale(locale?: string): Promise<MailboxDictionary> {
  const code = resolveMailboxLocaleCode(locale ?? externalLocale?.value ?? fallbackLocale.value);
  const existing = loadedDicts.value[code];
  if (existing) return Promise.resolve(existing);
  const pending = inFlight.get(code);
  if (pending) return pending;

  const task = loadMailboxDict(code)
    .then((dict) => {
      registerMailboxDict(code, dict);
      return dict;
    })
    .finally(() => {
      inFlight.delete(code);
    });
  inFlight.set(code, task);
  return task;
}

export function useMailboxI18n() {
  const locale = computed(() =>
    resolveMailboxLocaleCode(externalLocale?.value ?? fallbackLocale.value),
  );
  if (!loadedDicts.value[locale.value]) {
    void preloadMailboxLocale(locale.value);
  }

  function t(key: MailboxKey, params?: Record<string, string | number>): string {
    const code = locale.value;
    const dict = loadedDicts.value[code];
    if (!dict) {
      void preloadMailboxLocale(code);
    }
    const shortKey = (
      key.startsWith("plugin.mailbox.") ? key.slice("plugin.mailbox.".length) : key
    ) as MailboxShortKey;
    let text =
      dict?.[shortKey] ??
      loadedDicts.value.en?.[shortKey] ??
      (shortKey === "nav" ? MAILBOX_NAV_LABELS[code] : "");
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return text;
  }

  return { locale, t };
}

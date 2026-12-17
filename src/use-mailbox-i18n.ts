import { computed, ref } from "vue";
import { MAILBOX_MESSAGES } from "./i18n.ts";

type LocaleCode = keyof typeof MAILBOX_MESSAGES;

const fallbackLocale = ref<string>("en");
let externalLocale: { readonly value: string } | null = null;

export function setMailboxLocaleSource(locale: { readonly value: string }): void {
  externalLocale = locale;
}

function resolveLocaleCode(raw: string): LocaleCode {
  if (raw in MAILBOX_MESSAGES) return raw as LocaleCode;
  if (raw.startsWith("zh-TW") || raw.startsWith("zh-HK")) return "zh-TW";
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("ja")) return "ja";
  return "en";
}

export function useMailboxI18n() {
  const locale = computed(() => resolveLocaleCode(externalLocale?.value ?? fallbackLocale.value));

  function t(key: string, params?: Record<string, string | number>): string {
    const dict = MAILBOX_MESSAGES[locale.value].plugin.mailbox as Record<string, string>;
    const shortKey = key.startsWith("plugin.mailbox.") ? key.slice("plugin.mailbox.".length) : key;
    let text = dict[shortKey] ?? MAILBOX_MESSAGES.en.plugin.mailbox[shortKey as keyof typeof MAILBOX_MESSAGES.en.plugin.mailbox] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return text;
  }

  return { locale, t };
}

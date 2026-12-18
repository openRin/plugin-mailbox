import { computed, ref } from "vue";
import {
  MAILBOX_MESSAGES,
  type MailboxKey,
  type MailboxLocaleCode,
  type MailboxShortKey,
} from "./i18n.ts";

const fallbackLocale = ref<string>("en");
let externalLocale: { readonly value: string } | null = null;

export function setMailboxLocaleSource(locale: { readonly value: string }): void {
  externalLocale = locale;
}

function resolveLocaleCode(raw: string): MailboxLocaleCode {
  if (raw in MAILBOX_MESSAGES) return raw as MailboxLocaleCode;
  if (raw.startsWith("zh-TW") || raw.startsWith("zh-HK")) return "zh-TW";
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("ja")) return "ja";
  return "en";
}

export function useMailboxI18n() {
  const locale = computed(() => resolveLocaleCode(externalLocale?.value ?? fallbackLocale.value));

  function t(key: MailboxKey, params?: Record<string, string | number>): string {
    const dict = MAILBOX_MESSAGES[locale.value].plugin.mailbox;
    const shortKey = (
      key.startsWith("plugin.mailbox.") ? key.slice("plugin.mailbox.".length) : key
    ) as MailboxShortKey;
    let text: string = dict[shortKey] ?? MAILBOX_MESSAGES.en.plugin.mailbox[shortKey];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return text;
  }

  return { locale, t };
}

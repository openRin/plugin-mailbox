import type { MailboxLocaleCode, MailboxShortKey } from "./i18n.ts";

export type MailboxDictionary = Readonly<Record<MailboxShortKey, string>>;

export const MAILBOX_NAV_LABELS: Readonly<Record<MailboxLocaleCode, string>> = {
  "zh-CN": "邮箱收件箱",
  "zh-TW": "信箱收件匣",
  en: "Mailbox",
  ja: "メールボックス",
};

export function resolveMailboxLocaleCode(raw: string): MailboxLocaleCode {
  if (raw === "zh-CN" || raw === "zh-TW" || raw === "en" || raw === "ja") return raw;
  if (raw.startsWith("zh-TW") || raw.startsWith("zh-HK")) return "zh-TW";
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("ja")) return "ja";
  return "en";
}

export async function loadMailboxDict(locale: string): Promise<MailboxDictionary> {
  switch (resolveMailboxLocaleCode(locale)) {
    case "zh-TW":
      return (await import("../i18n/dictionaries/zh-TW.ts")).mailboxZhTW.plugin.mailbox;
    case "en":
      return (await import("../i18n/dictionaries/en.ts")).mailboxEn.plugin.mailbox;
    case "ja":
      return (await import("../i18n/dictionaries/ja.ts")).mailboxJa.plugin.mailbox;
    default:
      return (await import("../i18n/dictionaries/zh-CN.ts")).mailboxZhCN.plugin.mailbox;
  }
}

export async function loadMailboxLocale(
  locale: string,
): Promise<{ plugin: { mailbox: MailboxDictionary } }> {
  const dict = await loadMailboxDict(locale);
  return { plugin: { mailbox: dict } };
}

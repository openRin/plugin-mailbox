import { MAILBOX_EN } from "./locales/en.ts";
import { MAILBOX_JA } from "./locales/ja.ts";
import { MAILBOX_ZH_CN } from "./locales/zh-cn.ts";
import { MAILBOX_ZH_TW } from "./locales/zh-tw.ts";

export type MailboxShortKey = keyof typeof MAILBOX_EN;
export type MailboxKey = MailboxShortKey | `plugin.mailbox.${MailboxShortKey}`;

type ExactKeyParity<Ref extends Record<string, string>, Target extends Record<string, string>> = [
  Exclude<keyof Ref, keyof Target>,
  Exclude<keyof Target, keyof Ref>,
] extends [never, never]
  ? true
  : {
      readonly missing: Exclude<keyof Ref, keyof Target>;
      readonly extra: Exclude<keyof Target, keyof Ref>;
    };

type AssertTrue<T extends true> = T;

type _AssertZhCnParity = AssertTrue<ExactKeyParity<typeof MAILBOX_EN, typeof MAILBOX_ZH_CN>>;
type _AssertZhTwParity = AssertTrue<ExactKeyParity<typeof MAILBOX_EN, typeof MAILBOX_ZH_TW>>;
type _AssertJaParity = AssertTrue<ExactKeyParity<typeof MAILBOX_EN, typeof MAILBOX_JA>>;

export const MAILBOX_MESSAGES = {
  "zh-CN": { plugin: { mailbox: MAILBOX_ZH_CN } },
  "zh-TW": { plugin: { mailbox: MAILBOX_ZH_TW } },
  en: { plugin: { mailbox: MAILBOX_EN } },
  ja: { plugin: { mailbox: MAILBOX_JA } },
} as const satisfies Record<
  "zh-CN" | "zh-TW" | "en" | "ja",
  { readonly plugin: { readonly mailbox: Record<MailboxShortKey, string> } }
>;

export type MailboxLocaleCode = keyof typeof MAILBOX_MESSAGES;

// Keep parity assertion types referenced under strict unused-local checks.
export type _MailboxI18nParityChecked = [_AssertZhCnParity, _AssertZhTwParity, _AssertJaParity];

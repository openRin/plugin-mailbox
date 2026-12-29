import { mailboxEn } from "../i18n/dictionaries/en.ts";
import { mailboxJa } from "../i18n/dictionaries/ja.ts";
import { mailboxZhCN } from "../i18n/dictionaries/zh-CN.ts";
import { mailboxZhTW } from "../i18n/dictionaries/zh-TW.ts";

const MAILBOX_EN = mailboxEn.plugin.mailbox;
const MAILBOX_ZH_CN = mailboxZhCN.plugin.mailbox;
const MAILBOX_ZH_TW = mailboxZhTW.plugin.mailbox;
const MAILBOX_JA = mailboxJa.plugin.mailbox;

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
  "zh-CN": mailboxZhCN,
  "zh-TW": mailboxZhTW,
  en: mailboxEn,
  ja: mailboxJa,
} as const satisfies Record<
  "zh-CN" | "zh-TW" | "en" | "ja",
  { readonly plugin: { readonly mailbox: Record<MailboxShortKey, string> } }
>;

export type MailboxLocaleCode = keyof typeof MAILBOX_MESSAGES;

// Keep parity assertion types referenced under strict unused-local checks.
export type _MailboxI18nParityChecked = [_AssertZhCnParity, _AssertZhTwParity, _AssertJaParity];

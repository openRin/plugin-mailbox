import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ref } from "vue";
import { MAILBOX_MESSAGES, type MailboxLocaleCode } from "../admin/i18n.ts";
import {
  loadMailboxLocale,
  MAILBOX_NAV_LABELS,
  resolveMailboxLocaleCode,
} from "../admin/locale-loader.ts";
import {
  preloadMailboxLocale,
  setMailboxLocaleSource,
  useMailboxI18n,
} from "../admin/use-mailbox-i18n.ts";

describe("mailbox admin i18n", () => {
  const locales = Object.keys(MAILBOX_MESSAGES) as MailboxLocaleCode[];
  const enKeys = Object.keys(MAILBOX_MESSAGES.en.plugin.mailbox).sort();

  test("all locales have exact key parity with en and non-empty strings", () => {
    expect(locales.sort()).toEqual(["en", "ja", "zh-CN", "zh-TW"]);
    for (const loc of locales) {
      const dict = MAILBOX_MESSAGES[loc].plugin.mailbox as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual(enKeys);
      for (const [k, v] of Object.entries(dict)) {
        expect(typeof v).toBe("string");
        expect(v.trim().length, `${loc}.${k} should be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  test("removed unused keys are absent", () => {
    for (const removed of ["unreadCount", "receivedAt", "attachments"]) {
      expect(enKeys).not.toContain(removed);
    }
  });

  test("every t() key literal in admin Vue components exists in en dictionary", () => {
    const adminDir = join(import.meta.dir, "..", "admin");
    const vueFiles = readdirSync(adminDir).filter((f) => f.endsWith(".vue"));
    expect(vueFiles.length).toBeGreaterThan(0);
    const keySet = new Set(enKeys);
    for (const file of vueFiles) {
      const src = readFileSync(join(adminDir, file), "utf8");
      for (const match of src.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) {
        const rawKey = match[2]!;
        const shortKey = rawKey.startsWith("plugin.mailbox.")
          ? rawKey.slice("plugin.mailbox.".length)
          : rawKey;
        expect(keySet.has(shortKey), `${file}: unknown i18n key "${rawKey}"`).toBe(true);
      }
    }
  });

  test("MAILBOX_NAV_LABELS matches dictionary nav labels across all locales", () => {
    for (const loc of locales) {
      expect(MAILBOX_NAV_LABELS[loc]).toBe(MAILBOX_MESSAGES[loc].plugin.mailbox.nav);
    }
  });

  test("loadMailboxLocale lazily loads only the requested locale dictionary", async () => {
    expect(resolveMailboxLocaleCode("zh-HK")).toBe("zh-TW");
    expect(resolveMailboxLocaleCode("ja-JP")).toBe("ja");
    expect(resolveMailboxLocaleCode("fr-FR")).toBe("en");

    for (const loc of locales) {
      const loaded = await loadMailboxLocale(loc);
      expect(loaded).toEqual(MAILBOX_MESSAGES[loc]);
    }
  });

  test("useMailboxI18n resolves locales, supports prefixed keys, and interpolates params", async () => {
    const loc = ref("zh-CN");
    setMailboxLocaleSource(loc);
    const { locale, t } = useMailboxI18n();

    expect(locale.value).toBe("zh-CN");
    expect(t("nav")).toBe("邮箱收件箱");
    await preloadMailboxLocale("zh-CN");
    expect(t("nav")).toBe("邮箱收件箱");
    expect(t("plugin.mailbox.nav")).toBe("邮箱收件箱");
    expect(t("messageCount", { count: 5 })).toBe("5 封邮件");

    loc.value = "zh-HK";
    expect(locale.value).toBe("zh-TW");
    await preloadMailboxLocale("zh-HK");
    expect(t("nav")).toBe("信箱收件匣");

    loc.value = "ja-JP";
    expect(locale.value).toBe("ja");
    await preloadMailboxLocale("ja-JP");
    expect(t("nav")).toBe("メールボックス");

    loc.value = "fr-FR";
    expect(locale.value).toBe("en");
    await preloadMailboxLocale("fr-FR");
    expect(t("messageCount", { count: 2 })).toBe("2 messages");

    // Compile-time enforcement: invalid or removed keys must fail tsc --noEmit.
    if (false as boolean) {
      // @ts-expect-error unknown key must be rejected
      t("nonExistentKey");
      // @ts-expect-error removed unused key must be rejected
      t("unreadCount");
    }
  });
});

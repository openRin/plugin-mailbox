import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Mail } from "lucide-vue-next";
import { MAILBOX_MESSAGES } from "./admin/i18n.ts";
import "./admin/mailbox.less";
import { setMailboxLocaleSource } from "./admin/use-mailbox-i18n.ts";

function flattenMessages(
  obj: Record<string, unknown>,
  prefix = "",
  out: Record<string, string> = {},
): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      out[key] = v;
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenMessages(v as Record<string, unknown>, key, out);
    }
  }
  return out;
}

export const mailboxAdminPlugin = defineAdminPlugin({
  id: "mailbox",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    setMailboxLocaleSource(admin.locale);
    for (const [locale, messages] of Object.entries(MAILBOX_MESSAGES)) {
      ctx.onDispose(admin.addMessages(locale, flattenMessages(messages as Record<string, unknown>)));
    }
    ctx.onDispose(
      admin.addRoute({
        path: "/mailbox",
        name: "mailbox",
        component: () => import("./admin/MailboxPage.vue"),
        meta: { titleKey: "plugin.mailbox.nav", adminOnly: true, wide: true, flush: true, skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "mailbox",
        labelKey: "plugin.mailbox.nav",
        to: "/mailbox",
        icon: Mail,
        section: "system",
        order: 28,
        adminOnly: true,
        featureId: "mailbox",
      }),
    );
  },
});

export default mailboxAdminPlugin;

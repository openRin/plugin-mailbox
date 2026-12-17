import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Mail } from "lucide-vue-next";
import { MAILBOX_MESSAGES } from "./i18n.ts";
import "./mailbox.less";
import { setMailboxLocaleSource } from "./use-mailbox-i18n.ts";

export const mailboxAdminPlugin = defineAdminPlugin({
  id: "mailbox",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    setMailboxLocaleSource(admin.locale);
    for (const [locale, messages] of Object.entries(MAILBOX_MESSAGES)) {
      ctx.onDispose(admin.addMessages(locale, messages));
    }
    ctx.onDispose(
      admin.addRoute({
        path: "/mailbox",
        name: "mailbox",
        component: () => import("./MailboxPage.vue"),
        meta: { titleKey: "plugin.mailbox.nav", adminOnly: true, skeleton: "list" },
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

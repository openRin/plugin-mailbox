import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Mail } from "lucide-vue-next";
import { loadMailboxDict, MAILBOX_NAV_LABELS } from "./admin/locale-loader.ts";
import { registerMailboxDict, setMailboxLocaleSource } from "./admin/use-mailbox-i18n.ts";

type AdminLocaleLoader = (
  locale: string,
) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;

interface AdminWithLocaleLoader {
  addLocaleLoader?: (loader: AdminLocaleLoader) => () => void;
}

export const mailboxAdminPlugin = defineAdminPlugin({
  id: "mailbox",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    setMailboxLocaleSource(admin.locale);

    for (const [locale, nav] of Object.entries(MAILBOX_NAV_LABELS)) {
      ctx.onDispose(admin.addMessages(locale, { "plugin.mailbox.nav": nav }));
    }

    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    const loadMailboxLocale = async (
      locale: string,
    ): Promise<Record<string, unknown> | undefined> => {
      const dict = await loadMailboxDict(locale);
      if (disposed) return;
      registerMailboxDict(locale, dict);
      return { plugin: { mailbox: dict } };
    };

    const loaderCapable = admin as typeof admin & AdminWithLocaleLoader;
    if (typeof loaderCapable.addLocaleLoader === "function") {
      ctx.onDispose(loaderCapable.addLocaleLoader(loadMailboxLocale));
    } else {
      const initialLocale = admin.locale.value;
      void loadMailboxLocale(initialLocale).then((messages) => {
        if (disposed || !messages) return;
        ctx.onDispose(admin.addMessages(initialLocale, messages));
      });
    }

    ctx.onDispose(
      admin.addRoute({
        path: "/mailbox",
        name: "mailbox",
        component: () => import("./admin/MailboxPage.vue"),
        meta: {
          titleKey: "plugin.mailbox.nav",
          adminOnly: true,
          wide: true,
          flush: true,
          skeleton: "list",
        },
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

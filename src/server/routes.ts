import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { QueueService } from "@openrin/plugin-kernel/server";
import { ensureMailboxTables } from "../migrations.ts";
import { getRequestUser } from "./routes-helpers.ts";
import { registerMailboxManagementRoutes } from "./routes-mailboxes.ts";
import { registerMessageRoutes } from "./routes-messages.ts";

export interface MailboxRoutesOptions {
  fetchFn?: typeof fetch;
  getQueue?: () => QueueService | undefined;
}

export function createMailboxRoutes(
  getDb: () => RinD1Database,
  options?: MailboxRoutesOptions,
): Router {
  const app = new Router();

  app.use("*", async (c, next) => {
    c.header("X-Rin-Cache-Scope", "none");
    const user = getRequestUser(c);
    if (!user) {
      return c.json({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401);
    }
    if (user.role !== "admin") {
      return c.json({ error: { code: "FORBIDDEN", message: "Admin permission required" } }, 403);
    }
    await ensureMailboxTables(getDb());
    await next();
  });

  registerMailboxManagementRoutes(app, getDb, options);
  registerMessageRoutes(app, getDb, options?.getQueue);

  return app;
}

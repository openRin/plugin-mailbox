import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { ensureMailboxTables, MAILBOX_MIGRATIONS } from "./migrations.ts";
import { normalizeEmailAddress } from "./mime-decode.ts";
import { parseInboundEmail } from "./mime-parser.ts";
import { createMailboxRoutes } from "./routes.ts";

export const mailboxServerPlugin = defineServerPlugin({
  id: "mailbox",
  name: "Mailbox",
  version: "1.0.0",
  defaultEnabled: true,
  inject: ["db", "router", "email"],
  migrations: MAILBOX_MIGRATIONS,
  ownedTables: ["plugin_mailbox_mailboxes", "plugin_mailbox_messages"],
  apply(ctx) {
    const dbService = ctx.require("db");
    const router = ctx.require("router");
    const email = ctx.require("email");

    ctx.onDispose(router.route("/v1/admin/mailbox", createMailboxRoutes(() => dbService.raw) as never));

    ctx.onDispose(
      email.register("mailbox:receive", async ({ db, message }) => {
        await ensureMailboxTables(db);
        const recipient = normalizeEmailAddress(message.to);
        if (!recipient) {
          message.setReject("Invalid recipient address");
          return;
        }
        const mailbox = await db
          .prepare("SELECT id, enabled FROM plugin_mailbox_mailboxes WHERE address = ? LIMIT 1")
          .bind(recipient)
          .first<{ id: number; enabled: number }>();
        if (!mailbox || mailbox.enabled !== 1) {
          message.setReject("Mailbox does not exist or is disabled");
          return;
        }

        const parsed = await parseInboundEmail(message);
        const nowIso = new Date().toISOString();
        await db
          .prepare(
            `INSERT INTO plugin_mailbox_messages (
              mailbox_id, message_id, from_address, from_name, to_address,
              cc_json, reply_to, subject, snippet, text_body, html_body,
              headers_json, attachments_json, raw_size, is_read, received_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          )
          .bind(
            mailbox.id,
            parsed.messageId,
            parsed.fromAddress,
            parsed.fromName,
            parsed.toAddress,
            JSON.stringify(parsed.cc),
            parsed.replyTo,
            parsed.subject,
            parsed.snippet,
            parsed.textBody,
            parsed.htmlBody,
            JSON.stringify(parsed.headers),
            JSON.stringify(parsed.attachments),
            parsed.rawSize,
            nowIso,
          )
          .run();
      }),
    );
  },
});

export default mailboxServerPlugin;

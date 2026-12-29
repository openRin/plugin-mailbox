import { defineServerPlugin, type QueueService } from "@openrin/plugin-kernel/server";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";
import { MAILBOX_MIGRATIONS } from "./migrations.ts";
import { prepareSaveMessageAttachments } from "./server/attachments.ts";
import {
  deleteMessagesChunked,
  MAILBOX_BATCH_DELETE_TASK,
  normalizeBatchDeleteIds,
} from "./server/batch-delete.ts";
import { normalizeEmailAddress } from "./server/mime-decode.ts";
import { parseInboundEmail } from "./server/mime-parser.ts";
import { createMailboxRoutes } from "./server/routes.ts";
import { withMailboxSchema, withMissingSchemaFallback } from "./server/routes-helpers.ts";
import {
  prepareInboundTelemetryStatements,
  recordInboundTelemetry,
} from "./server/routing-check.ts";

export const mailboxServerPlugin = defineServerPlugin({
  id: "mailbox",
  name: "Mailbox",
  version: "1.0.0",
  defaultEnabled: true,
  inject: { required: ["db", "router", "email"], optional: ["queue", "cache"] },
  migrations: MAILBOX_MIGRATIONS,
  ownedTables: [
    "plugin_mailbox_mailboxes",
    "plugin_mailbox_messages",
    "plugin_mailbox_meta",
    "plugin_mailbox_attachments",
  ],
  apply(ctx) {
    const dbService = ctx.require("db");
    const router = ctx.require("router");
    const email = ctx.require("email");

    let queueService: QueueService | undefined =
      typeof ctx.service === "function" ? ctx.service("queue") : undefined;

    const registerQueueHandler = (
      queue: QueueService,
      onDispose: (fn: () => void | Promise<void>) => void,
    ) => {
      onDispose(
        queue.register(MAILBOX_BATCH_DELETE_TASK, async (data, qCtx) => {
          const ids = normalizeBatchDeleteIds(data.ids);
          if (ids.length === 0) return;
          try {
            await withMailboxSchema(qCtx.db, () => deleteMessagesChunked(qCtx.db, qCtx.env, ids));
          } catch (err) {
            if (isD1ReadOnlyOrQuotaError(err)) {
              console.warn(
                "[mailbox] D1 write quota or read-only error during batch delete; acking:",
                err,
              );
              return;
            }
            throw err;
          }
        }),
      );
    };

    if (queueService) {
      registerQueueHandler(queueService, (fn) => ctx.onDispose(fn));
    } else if (typeof ctx.inject === "function") {
      ctx.inject(["queue"], (qCtx) => {
        const queue = qCtx.require("queue");
        queueService = queue;
        registerQueueHandler(queue, (fn) => qCtx.onDispose(fn));
        qCtx.onDispose(() => {
          if (queueService === queue) queueService = undefined;
        });
      });
    }

    ctx.onDispose(
      router.route(
        "/v1/admin/mailbox",
        createMailboxRoutes(() => dbService.raw, { getQueue: () => queueService }) as never,
      ),
    );

    if (typeof ctx.inject === "function") {
      ctx.inject(["cache"], (cacheCtx) => {
        const cache = cacheCtx.require("cache") as unknown as {
          registerTableProvenance?: (rule: {
            tablePrefix?: string;
            ignore?: boolean;
            privateFallback?: boolean;
          }) => () => void;
        };
        if (cache.registerTableProvenance) {
          cacheCtx.onDispose(
            cache.registerTableProvenance({
              tablePrefix: "plugin_mailbox_",
              ignore: true,
              privateFallback: true,
            }),
          );
        }
      });
    }

    ctx.onDispose(
      email.register("mailbox:receive", async ({ db, env, message }) => {
        const nowIso = new Date().toISOString();
        const recipient = normalizeEmailAddress(message.to);
        const domain = recipient.split("@")[1] ?? "";
        if (!recipient) {
          await recordInboundTelemetry(db, {
            to: message.to,
            domain: "",
            status: "rejected_invalid",
            nowIso,
          }).catch(() => {});
          message.setReject("Invalid recipient address");
          return;
        }
        const mailbox = await withMissingSchemaFallback(
          () =>
            db
              .prepare("SELECT id, enabled FROM plugin_mailbox_mailboxes WHERE address = ? LIMIT 1")
              .bind(recipient)
              .first<{ id: number; enabled: number }>(),
          null,
        );
        if (!mailbox) {
          await recordInboundTelemetry(db, {
            to: recipient,
            domain,
            status: "rejected_unknown",
            nowIso,
          }).catch(() => {});
          message.setReject("Mailbox does not exist or is disabled");
          return;
        }
        if (mailbox.enabled !== 1) {
          await recordInboundTelemetry(db, {
            to: recipient,
            domain,
            status: "rejected_disabled",
            nowIso,
          }).catch(() => {});
          message.setReject("Mailbox does not exist or is disabled");
          return;
        }

        const parsed = await parseInboundEmail(message);
        const attachmentMeta = parsed.attachments.map((att) => ({
          filename: att.filename,
          contentType: att.contentType,
          size: att.size,
        }));
        const inserted = await withMailboxSchema(db, () =>
          db
            .prepare(
              `INSERT INTO plugin_mailbox_messages (
                mailbox_id, message_id, from_address, from_name, to_address,
                cc_json, reply_to, subject, snippet, text_body, html_body,
                headers_json, attachments_json, raw_size, is_read, received_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
              RETURNING id`,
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
              JSON.stringify(attachmentMeta),
              parsed.rawSize,
              nowIso,
            )
            .first<{ id: number }>(),
        );

        const attStmts =
          inserted?.id && parsed.attachments.length > 0
            ? await prepareSaveMessageAttachments(
                db,
                (env ?? {}) as Record<string, unknown>,
                inserted.id,
                parsed.attachments,
              )
            : [];
        if (attStmts.length > 0) {
          const telemetryStmts = prepareInboundTelemetryStatements(db, {
            to: recipient,
            domain,
            status: "accepted",
            nowIso,
          });
          await withMailboxSchema(db, () => db.batch([...attStmts, ...telemetryStmts]));
        } else {
          await recordInboundTelemetry(db, {
            to: recipient,
            domain,
            status: "accepted",
            nowIso,
          }).catch(() => {});
        }
      }),
    );
  },
});

export default mailboxServerPlugin;

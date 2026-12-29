import { type RinD1Database, v } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { QueueService } from "@openrin/plugin-kernel/server";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";
import {
  type AttachmentMetaRow,
  buildContentDisposition,
  cleanupAttachmentsR2ByMessage,
  isSafeInlineContentType,
  loadAttachmentBinary,
  mapMessageAttachmentRows,
  prepareReadMessageAttachmentsMeta,
} from "./attachments.ts";
import {
  chunkArray,
  deleteMessagesChunked,
  hasTaskQueueBinding,
  MAILBOX_BATCH_DELETE_TASK,
  MAX_BATCH_DELETE_IDS,
  SYNC_BATCH_DELETE_LIMIT,
} from "./batch-delete.ts";
import {
  type MessageRow,
  markD1WriteQuotaDegraded,
  parseId,
  respondD1WriteQuota,
  toMessageDetailDto,
  toMessageListDto,
  withMailboxSchema,
  withMissingSchemaFallback,
} from "./routes-helpers.ts";

const UpdateMessageSchema = v.object({
  isRead: v.boolean(),
});

const BatchDeleteMessagesSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(MAX_BATCH_DELETE_IDS),
  ),
});

export function registerMessageRoutes(
  app: Router,
  getDb: () => RinD1Database,
  getQueue?: () => QueueService | undefined,
): void {
  app.get("/mailboxes/:id/messages", async (c) => {
    const mailboxId = parseId(c.req.param("id"));
    if (!mailboxId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    }
    const q = (c.req.query("q") ?? "").trim();
    const unreadOnly = c.req.query("unreadOnly") === "1";
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(c.req.query("limit") ?? "30", 10) || 30),
    );
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "0", 10) || 0);

    const conditions = ["mailbox_id = ?"];
    const args: unknown[] = [mailboxId];
    if (unreadOnly) conditions.push("is_read = 0");
    if (q) {
      conditions.push(
        "(subject LIKE ? OR from_address LIKE ? OR from_name LIKE ? OR snippet LIKE ?)",
      );
      const pat = `%${q}%`;
      args.push(pat, pat, pat, pat);
    }
    const whereSql = conditions.join(" AND ");
    const db = getDb();
    const [countRes, listRes] = await withMissingSchemaFallback(
      () =>
        db.batch<unknown>([
          db
            .prepare(`SELECT COUNT(*) AS total FROM plugin_mailbox_messages WHERE ${whereSql}`)
            .bind(...args),
          db
            .prepare(
              `SELECT id, mailbox_id, from_address, from_name, to_address, subject, snippet,
                      attachments_json, raw_size, is_read, received_at
               FROM plugin_mailbox_messages
               WHERE ${whereSql}
               ORDER BY received_at DESC, id DESC
               LIMIT ? OFFSET ?`,
            )
            .bind(...args, limit, offset),
        ]),
      [{ results: [{ total: 0 }] }, { results: [] }],
    );
    const countRow = (countRes?.results?.[0] ?? null) as { total: number } | null;
    const listRows = (listRes?.results ?? []) as MessageRow[];
    return c.json({
      items: listRows.map(toMessageListDto),
      total: Number(countRow?.total ?? 0),
    });
  });

  app.post("/mailboxes/:id/mark-all-read", async (c) => {
    const mailboxId = parseId(c.req.param("id"));
    if (!mailboxId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    }
    const db = getDb();
    try {
      await withMailboxSchema(db, () =>
        db
          .prepare(
            "UPDATE plugin_mailbox_messages SET is_read = 1 WHERE mailbox_id = ? AND is_read = 0",
          )
          .bind(mailboxId)
          .run(),
      );
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) return respondD1WriteQuota(c);
      throw err;
    }
    return c.json({ ok: true });
  });

  app.get("/messages/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid message id" } }, 400);
    const db = getDb();
    const shouldMarkRead = c.req.query("markRead") !== "0";
    const readStmts = [
      db.prepare("SELECT * FROM plugin_mailbox_messages WHERE id = ? LIMIT 1").bind(id),
      prepareReadMessageAttachmentsMeta(db, id),
    ];
    const stmts = shouldMarkRead
      ? [
          ...readStmts,
          db
            .prepare("UPDATE plugin_mailbox_messages SET is_read = 1 WHERE id = ? AND is_read = 0")
            .bind(id),
        ]
      : readStmts;
    const emptyReadResult: [{ results: unknown[] }, { results: unknown[] }] = [
      { results: [] },
      { results: [] },
    ];
    let msgRes: { results?: unknown[] } | undefined;
    let attRes: { results?: unknown[] } | undefined;
    let readMarkSkipped = false;
    try {
      [msgRes, attRes] = await withMissingSchemaFallback(
        () => db.batch<unknown>(stmts),
        emptyReadResult,
      );
    } catch (err) {
      if (!shouldMarkRead || !isD1ReadOnlyOrQuotaError(err)) {
        throw err;
      }
      console.warn(
        "[mailbox] D1 write unavailable; serving message read-only without marking read:",
        err,
      );
      [msgRes, attRes] = await withMissingSchemaFallback(
        () => db.batch<unknown>(readStmts),
        emptyReadResult,
      );
      if (msgRes?.results?.length) {
        readMarkSkipped = true;
        markD1WriteQuotaDegraded(c);
      }
    }
    const row = (msgRes?.results?.[0] ?? null) as MessageRow | null;
    if (!row) return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);

    if (shouldMarkRead && !readMarkSkipped && row.is_read === 0) {
      row.is_read = 1;
    }
    const attachments = mapMessageAttachmentRows(
      (attRes?.results ?? []) as AttachmentMetaRow[],
      row.attachments_json,
    );
    return c.json({
      item: toMessageDetailDto(row, attachments),
      ...(readMarkSkipped ? { readMarkSkipped: true } : {}),
    });
  });

  app.get("/messages/:id/attachments/:attId", async (c) => {
    const messageId = parseId(c.req.param("id"));
    const attId = parseId(c.req.param("attId"));
    if (!messageId || !attId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid attachment id" } }, 400);
    }
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    const file = await withMissingSchemaFallback(
      () => loadAttachmentBinary(db, env, messageId, attId),
      null,
    );
    if (!file) {
      return c.json({ error: { code: "NOT_FOUND", message: "Attachment not found" } }, 404);
    }
    const wantInline = c.req.query("inline") === "1" && isSafeInlineContentType(file.contentType);
    const bodyBytes = new Uint8Array(file.bytes).buffer;
    return new Response(bodyBytes, {
      status: 200,
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": buildContentDisposition(file.filename, wantInline),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=300",
      },
    });
  });

  app.patch("/messages/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid message id" } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = v.safeParse(UpdateMessageSchema, body);
    if (!parsed.success) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "Invalid payload" } }, 400);
    }
    const db = getDb();
    let updated: { id: number; is_read: number } | null;
    try {
      updated = await withMailboxSchema(db, () =>
        db
          .prepare(
            "UPDATE plugin_mailbox_messages SET is_read = ? WHERE id = ? RETURNING id, is_read",
          )
          .bind(parsed.output.isRead ? 1 : 0, id)
          .first<{ id: number; is_read: number }>(),
      );
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) return respondD1WriteQuota(c);
      throw err;
    }
    if (!updated)
      return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);
    return c.json({ ok: true, isRead: updated.is_read === 1 });
  });

  app.post("/messages/batch-delete", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = v.safeParse(BatchDeleteMessagesSchema, body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.issues[0]?.message ?? "Invalid payload",
          },
        },
        400,
      );
    }
    const uniqueIds = [...new Set(parsed.output.ids)];
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    const queue = getQueue?.();

    if (uniqueIds.length > SYNC_BATCH_DELETE_LIMIT && queue && hasTaskQueueBinding(env)) {
      for (const chunk of chunkArray(uniqueIds, SYNC_BATCH_DELETE_LIMIT)) {
        await queue.enqueue(env, c.executionCtx, {
          type: MAILBOX_BATCH_DELETE_TASK,
          data: { ids: chunk },
        });
      }
      return c.json(
        {
          ok: true,
          mode: "queue" as const,
          queuedCount: uniqueIds.length,
          deletedCount: 0,
        },
        202,
      );
    }

    let deletedCount: number;
    try {
      deletedCount = await withMailboxSchema(db, () => deleteMessagesChunked(db, env, uniqueIds));
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) return respondD1WriteQuota(c);
      throw err;
    }
    return c.json({ ok: true, mode: "sync" as const, deletedCount });
  });

  app.delete("/messages/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid message id" } }, 400);
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    let removed: { id: number } | null;
    try {
      await withMailboxSchema(db, () => cleanupAttachmentsR2ByMessage(db, env, id));
      removed = await withMailboxSchema(db, () =>
        db
          .prepare("DELETE FROM plugin_mailbox_messages WHERE id = ? RETURNING id")
          .bind(id)
          .first<{ id: number }>(),
      );
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) return respondD1WriteQuota(c);
      throw err;
    }
    if (!removed)
      return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);
    return c.json({ ok: true });
  });
}

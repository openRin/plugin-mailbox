import { type RinD1Database, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  buildContentDisposition,
  cleanupAttachmentsR2ByMailbox,
  cleanupAttachmentsR2ByMessage,
  cleanupAttachmentsR2ByMessages,
  isSafeInlineContentType,
  loadAttachmentBinary,
  readMessageAttachments,
} from "./attachments.ts";
import { ensureMailboxTables } from "../migrations.ts";
import { normalizeEmailAddress, parseAddressHeader } from "./mime-decode.ts";
import { checkEmailRoutingStatus, readInboundTelemetry } from "./routing-check.ts";
import {
  MAILBOX_COLOR_IDS,
  MAILBOX_ICON_IDS,
  type MailboxAttachmentDTO,
  type MailboxColorId,
  type MailboxIconId,
  type MailboxMessageDetailDTO,
  type MailboxMessageListItemDTO,
  type MailboxSummaryDTO,
} from "./types.ts";

const CreateMailboxSchema = v.object({
  address: v.pipe(v.string(), v.trim(), v.minLength(3), v.maxLength(254)),
  label: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80)), ""),
  icon: v.optional(v.picklist(MAILBOX_ICON_IDS), ""),
  color: v.optional(v.picklist(MAILBOX_COLOR_IDS), ""),
  enabled: v.optional(v.boolean(), true),
});

const UpdateMailboxSchema = v.object({
  label: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80))),
  icon: v.optional(v.picklist(MAILBOX_ICON_IDS)),
  color: v.optional(v.picklist(MAILBOX_COLOR_IDS)),
  enabled: v.optional(v.boolean()),
});

const UpdateMessageSchema = v.object({
  isRead: v.boolean(),
});

const BatchDeleteMessagesSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
});

interface MailboxRow {
  id: number;
  address: string;
  label: string;
  icon?: string;
  color?: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  total_count?: number;
  unread_count?: number;
  last_received_at?: string | null;
}

interface MessageRow {
  id: number;
  mailbox_id: number;
  message_id?: string;
  from_address: string;
  from_name: string;
  to_address: string;
  cc_json?: string;
  reply_to?: string;
  subject: string;
  snippet: string;
  text_body?: string;
  html_body?: string;
  headers_json?: string;
  attachments_json: string;
  raw_size: number;
  is_read: number;
  received_at: string;
}

function safeJson<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseId(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function getRequestUser(c: { get: (k: string) => unknown }): { role?: string } | null {
  const user = c.get("user");
  return user && typeof user === "object" ? (user as { role?: string }) : null;
}

function deriveSuggestedDomain(env: Record<string, unknown>, reqUrl: string): string | null {
  const rawOrigin = typeof env.SITE_ORIGIN === "string" ? env.SITE_ORIGIN.trim() : "";
  for (const candidate of [rawOrigin, reqUrl]) {
    if (!candidate) continue;
    try {
      const host = new URL(candidate).hostname.toLowerCase();
      if (host && host !== "localhost" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
        return host;
      }
    } catch {
      // Ignore invalid URL
    }
  }
  return null;
}

function toMailboxDto(row: MailboxRow): MailboxSummaryDTO {
  const icon = (MAILBOX_ICON_IDS as readonly string[]).includes(row.icon ?? "")
    ? ((row.icon ?? "") as MailboxIconId)
    : "";
  const color = (MAILBOX_COLOR_IDS as readonly string[]).includes(row.color ?? "")
    ? ((row.color ?? "") as MailboxColorId)
    : "";
  return {
    id: row.id,
    address: row.address,
    label: row.label,
    icon,
    color,
    enabled: row.enabled === 1,
    totalCount: Number(row.total_count ?? 0),
    unreadCount: Number(row.unread_count ?? 0),
    lastReceivedAt: row.last_received_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessageListDto(row: MessageRow): MailboxMessageListItemDTO {
  const attachments = safeJson<MailboxAttachmentDTO[]>(row.attachments_json, []);
  return {
    id: row.id,
    mailboxId: row.mailbox_id,
    fromAddress: row.from_address,
    fromName: row.from_name,
    toAddress: row.to_address,
    subject: row.subject,
    snippet: row.snippet,
    isRead: row.is_read === 1,
    hasAttachments: attachments.length > 0,
    attachmentCount: attachments.length,
    rawSize: Number(row.raw_size ?? 0),
    receivedAt: row.received_at,
  };
}

function toMessageDetailDto(
  row: MessageRow,
  attachments: MailboxAttachmentDTO[],
): MailboxMessageDetailDTO {
  const headers = safeJson<Record<string, string>>(row.headers_json, {});
  const dto = toMessageListDto(row);
  if (headers.from) {
    const parsedFrom = parseAddressHeader(headers.from);
    const cleanAddr = normalizeEmailAddress(parsedFrom.address);
    if (cleanAddr) {
      dto.fromAddress = cleanAddr;
    }
    if (!dto.fromName && parsedFrom.name) {
      dto.fromName = parsedFrom.name;
    }
  }
  return {
    ...dto,
    messageId: row.message_id ?? "",
    cc: safeJson<string[]>(row.cc_json, []),
    replyTo: row.reply_to ?? "",
    textBody: row.text_body ?? "",
    htmlBody: row.html_body ?? "",
    headers,
    attachments,
  };
}

export function createMailboxRoutes(
  getDb: () => RinD1Database,
  options?: { fetchFn?: typeof fetch },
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

  app.get("/mailboxes", async (c) => {
    const db = getDb();
    const [res, telemetry] = await Promise.all([
      db
        .prepare(
          `SELECT m.*,
            COUNT(msg.id) AS total_count,
            COALESCE(SUM(CASE WHEN msg.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
            MAX(msg.received_at) AS last_received_at
           FROM plugin_mailbox_mailboxes m
           LEFT JOIN plugin_mailbox_messages msg ON msg.mailbox_id = m.id
           GROUP BY m.id
           ORDER BY m.created_at ASC, m.id ASC`,
        )
        .all<MailboxRow>(),
      readInboundTelemetry(db),
    ]);
    const env = (c.env ?? {}) as Record<string, unknown>;
    return c.json({
      items: (res.results ?? []).map(toMailboxDto),
      suggestedDomain: deriveSuggestedDomain(env, c.req.url),
      telemetry,
    });
  });

  app.get("/routing-status", async (c) => {
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    const mbRes = await db
      .prepare("SELECT address, enabled FROM plugin_mailbox_mailboxes ORDER BY id ASC")
      .all<{ address: string; enabled: number }>();
    const rows = mbRes.results ?? [];
    const mailboxDomains = rows
      .map((r) => r.address.split("@")[1]?.trim().toLowerCase() ?? "")
      .filter(Boolean);
    const suggested = deriveSuggestedDomain(env, c.req.url);
    const domains = mailboxDomains.length > 0 ? mailboxDomains : suggested ? [suggested] : [];
    const enabledCount = rows.filter((r) => r.enabled === 1).length;
    const status = await checkEmailRoutingStatus(
      db,
      env,
      domains,
      { total: rows.length, enabled: enabledCount },
      options?.fetchFn,
    );
    return c.json(status);
  });

  app.post("/mailboxes", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = v.safeParse(CreateMailboxSchema, body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.issues[0]?.message ?? "Invalid input" } },
        400,
      );
    }
    const address = normalizeEmailAddress(parsed.output.address);
    if (!address) {
      return c.json({ error: { code: "VALIDATION_ERROR", message: "Invalid email address" } }, 400);
    }
    const db = getDb();
    const existing = await db
      .prepare("SELECT id FROM plugin_mailbox_mailboxes WHERE address = ? LIMIT 1")
      .bind(address)
      .first<{ id: number }>();
    if (existing) {
      return c.json({ error: { code: "CONFLICT", message: "Mailbox address already exists" } }, 409);
    }
    const nowIso = new Date().toISOString();
    const inserted = await db
      .prepare(
        `INSERT INTO plugin_mailbox_mailboxes (address, label, icon, color, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .bind(
        address,
        parsed.output.label,
        parsed.output.icon,
        parsed.output.color,
        parsed.output.enabled ? 1 : 0,
        nowIso,
        nowIso,
      )
      .first<MailboxRow>();
    return c.json({ item: toMailboxDto(inserted!) }, 201);
  });

  app.patch("/mailboxes/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = v.safeParse(UpdateMailboxSchema, body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.issues[0]?.message ?? "Invalid input" } },
        400,
      );
    }
    const db = getDb();
    const existing = await db
      .prepare("SELECT * FROM plugin_mailbox_mailboxes WHERE id = ? LIMIT 1")
      .bind(id)
      .first<MailboxRow>();
    if (!existing) {
      return c.json({ error: { code: "NOT_FOUND", message: "Mailbox not found" } }, 404);
    }
    const nextLabel = parsed.output.label ?? existing.label;
    const nextIcon = parsed.output.icon ?? existing.icon ?? "";
    const nextColor = parsed.output.color ?? existing.color ?? "";
    const nextEnabled =
      parsed.output.enabled !== undefined ? (parsed.output.enabled ? 1 : 0) : existing.enabled;
    const nowIso = new Date().toISOString();
    const updated = await db
      .prepare(
        "UPDATE plugin_mailbox_mailboxes SET label = ?, icon = ?, color = ?, enabled = ?, updated_at = ? WHERE id = ? RETURNING *",
      )
      .bind(nextLabel, nextIcon, nextColor, nextEnabled, nowIso, id)
      .first<MailboxRow>();
    return c.json({ item: toMailboxDto(updated!) });
  });

  app.delete("/mailboxes/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    await cleanupAttachmentsR2ByMailbox(db, env, id);
    await db.prepare("DELETE FROM plugin_mailbox_messages WHERE mailbox_id = ?").bind(id).run();
    const removed = await db
      .prepare("DELETE FROM plugin_mailbox_mailboxes WHERE id = ? RETURNING id")
      .bind(id)
      .first<{ id: number }>();
    if (!removed) {
      return c.json({ error: { code: "NOT_FOUND", message: "Mailbox not found" } }, 404);
    }
    return c.json({ ok: true });
  });

  app.get("/mailboxes/:id/messages", async (c) => {
    const mailboxId = parseId(c.req.param("id"));
    if (!mailboxId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    }
    const q = (c.req.query("q") ?? "").trim();
    const unreadOnly = c.req.query("unreadOnly") === "1";
    const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query("limit") ?? "30", 10) || 30));
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "0", 10) || 0);

    const conditions = ["mailbox_id = ?"];
    const args: unknown[] = [mailboxId];
    if (unreadOnly) conditions.push("is_read = 0");
    if (q) {
      conditions.push("(subject LIKE ? OR from_address LIKE ? OR from_name LIKE ? OR snippet LIKE ?)");
      const pat = `%${q}%`;
      args.push(pat, pat, pat, pat);
    }
    const whereSql = conditions.join(" AND ");
    const db = getDb();
    const [countRow, listRes] = await Promise.all([
      db
        .prepare(`SELECT COUNT(*) AS total FROM plugin_mailbox_messages WHERE ${whereSql}`)
        .bind(...args)
        .first<{ total: number }>(),
      db
        .prepare(
          `SELECT id, mailbox_id, from_address, from_name, to_address, subject, snippet,
                  attachments_json, raw_size, is_read, received_at
           FROM plugin_mailbox_messages
           WHERE ${whereSql}
           ORDER BY received_at DESC, id DESC
           LIMIT ? OFFSET ?`,
        )
        .bind(...args, limit, offset)
        .all<MessageRow>(),
    ]);
    return c.json({
      items: (listRes.results ?? []).map(toMessageListDto),
      total: Number(countRow?.total ?? 0),
    });
  });

  app.post("/mailboxes/:id/mark-all-read", async (c) => {
    const mailboxId = parseId(c.req.param("id"));
    if (!mailboxId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid mailbox id" } }, 400);
    }
    await getDb()
      .prepare("UPDATE plugin_mailbox_messages SET is_read = 1 WHERE mailbox_id = ? AND is_read = 0")
      .bind(mailboxId)
      .run();
    return c.json({ ok: true });
  });

  app.get("/messages/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid message id" } }, 400);
    const db = getDb();
    const row = await db
      .prepare("SELECT * FROM plugin_mailbox_messages WHERE id = ? LIMIT 1")
      .bind(id)
      .first<MessageRow>();
    if (!row) return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);

    if (row.is_read === 0 && c.req.query("markRead") !== "0") {
      await db.prepare("UPDATE plugin_mailbox_messages SET is_read = 1 WHERE id = ?").bind(id).run();
      row.is_read = 1;
    }
    const attachments = await readMessageAttachments(db, row.id, row.attachments_json);
    return c.json({ item: toMessageDetailDto(row, attachments) });
  });

  app.get("/messages/:id/attachments/:attId", async (c) => {
    const messageId = parseId(c.req.param("id"));
    const attId = parseId(c.req.param("attId"));
    if (!messageId || !attId) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid attachment id" } }, 400);
    }
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    const file = await loadAttachmentBinary(db, env, messageId, attId);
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
        "X-Rin-Cache-Scope": "none",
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
    const updated = await getDb()
      .prepare("UPDATE plugin_mailbox_messages SET is_read = ? WHERE id = ? RETURNING id, is_read")
      .bind(parsed.output.isRead ? 1 : 0, id)
      .first<{ id: number; is_read: number }>();
    if (!updated) return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);
    return c.json({ ok: true, isRead: updated.is_read === 1 });
  });

  app.post("/messages/batch-delete", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = v.safeParse(BatchDeleteMessagesSchema, body);
    if (!parsed.success) {
      return c.json(
        { error: { code: "VALIDATION_ERROR", message: parsed.issues[0]?.message ?? "Invalid payload" } },
        400,
      );
    }
    const uniqueIds = [...new Set(parsed.output.ids)];
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    await cleanupAttachmentsR2ByMessages(db, env, uniqueIds);
    const placeholders = uniqueIds.map(() => "?").join(", ");
    const removed = await db
      .prepare(`DELETE FROM plugin_mailbox_messages WHERE id IN (${placeholders}) RETURNING id`)
      .bind(...uniqueIds)
      .all<{ id: number }>();
    return c.json({ ok: true, deletedCount: (removed.results ?? []).length });
  });

  app.delete("/messages/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return c.json({ error: { code: "BAD_REQUEST", message: "Invalid message id" } }, 400);
    const db = getDb();
    const env = (c.env ?? {}) as Record<string, unknown>;
    await cleanupAttachmentsR2ByMessage(db, env, id);
    const removed = await db
      .prepare("DELETE FROM plugin_mailbox_messages WHERE id = ? RETURNING id")
      .bind(id)
      .first<{ id: number }>();
    if (!removed) return c.json({ error: { code: "NOT_FOUND", message: "Message not found" } }, 404);
    return c.json({ ok: true });
  });

  return app;
}

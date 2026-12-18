import { type RinD1Database, v } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { cleanupAttachmentsR2ByMailbox } from "./attachments.ts";
import { normalizeEmailAddress } from "./mime-decode.ts";
import {
  deriveSuggestedDomain,
  type MailboxRow,
  parseId,
  toMailboxDto,
} from "./routes-helpers.ts";
import { checkEmailRoutingStatus, readInboundTelemetry } from "./routing-check.ts";
import { MAILBOX_COLOR_IDS, MAILBOX_ICON_IDS } from "./types.ts";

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

export function registerMailboxManagementRoutes(
  app: Router,
  getDb: () => RinD1Database,
  options?: { fetchFn?: typeof fetch },
): void {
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
}

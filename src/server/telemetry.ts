import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { chunkArray, D1_IN_CLAUSE_CHUNK_SIZE } from "./attachment-helpers.ts";
import type { MailboxInboundStatus, MailboxInboundTelemetryDTO } from "./types.ts";

const META_KEYS = [
  "last_inbound_at",
  "last_inbound_to",
  "last_inbound_domain",
  "last_inbound_status",
  "total_inbound_count",
] as const;

export interface InboundMetaRow {
  key: string;
  value: string;
}

export interface InboundTelemetryFallback {
  totalCount: number;
  lastReceivedAt: string | null;
}

export function prepareInboundMetaQuery(db: RinD1Database): RinD1PreparedStatement {
  return db
    .prepare(
      `SELECT key, value FROM plugin_mailbox_meta WHERE key IN (${META_KEYS.map(() => "?").join(", ")})`,
    )
    .bind(...META_KEYS);
}

export function prepareInboundTelemetryStatements(
  db: RinD1Database,
  opts: { to: string; domain: string; status: MailboxInboundStatus; nowIso: string },
): RinD1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO plugin_mailbox_meta (key, value, updated_at)
         VALUES ('last_inbound_at', ?, ?),
                ('last_inbound_to', ?, ?),
                ('last_inbound_domain', ?, ?),
                ('last_inbound_status', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(
        opts.nowIso,
        opts.nowIso,
        opts.to,
        opts.nowIso,
        opts.domain,
        opts.nowIso,
        opts.status,
        opts.nowIso,
      ),
    db
      .prepare(
        `INSERT INTO plugin_mailbox_meta (key, value, updated_at)
         VALUES ('total_inbound_count', '1', ?)
         ON CONFLICT(key) DO UPDATE SET
           value = CAST(CAST(COALESCE(NULLIF(plugin_mailbox_meta.value, ''), '0') AS INTEGER) + 1 AS TEXT),
           updated_at = excluded.updated_at`,
      )
      .bind(opts.nowIso),
  ];
}

export async function recordInboundTelemetry(
  db: RinD1Database,
  opts: { to: string; domain: string; status: MailboxInboundStatus; nowIso: string },
): Promise<void> {
  const stmts = prepareInboundTelemetryStatements(db, opts);
  if (typeof db.batch === "function") {
    await db.batch(stmts);
  } else {
    for (const stmt of stmts) {
      await stmt.run();
    }
  }
}

export function deriveMailboxTelemetryFallback(
  rows: readonly { total_count?: number; last_received_at?: string | null }[],
): InboundTelemetryFallback {
  let totalCount = 0;
  let lastReceivedAt: string | null = null;
  for (const row of rows) {
    totalCount += Number(row.total_count ?? 0);
    const ts = row.last_received_at;
    if (ts && (!lastReceivedAt || ts > lastReceivedAt)) lastReceivedAt = ts;
  }
  return { totalCount, lastReceivedAt };
}

function hasInboundMetaSignal(metaRows: readonly InboundMetaRow[]): boolean {
  let hasAt = false;
  let hasCount = false;
  for (const row of metaRows) {
    if (row.key === "last_inbound_at" && row.value) hasAt = true;
    if (row.key === "total_inbound_count" && (Number.parseInt(row.value, 10) || 0) > 0) {
      hasCount = true;
    }
  }
  return hasAt || hasCount;
}

export function buildInboundTelemetry(
  metaRows: readonly InboundMetaRow[],
  fallback?: InboundTelemetryFallback,
): MailboxInboundTelemetryDTO {
  const map = new Map(metaRows.map((r) => [r.key, r.value]));
  const metaCount = Number.parseInt(map.get("total_inbound_count") ?? "0", 10) || 0;
  const fallbackCount = Number(fallback?.totalCount ?? 0);
  const totalInboundCount = Math.max(metaCount, fallbackCount);
  const lastInboundAt = map.get("last_inbound_at") || fallback?.lastReceivedAt || null;
  const rawStatus = map.get("last_inbound_status");
  const lastInboundStatus =
    rawStatus === "accepted" ||
    rawStatus === "rejected_unknown" ||
    rawStatus === "rejected_disabled" ||
    rawStatus === "rejected_invalid"
      ? rawStatus
      : fallbackCount > 0
        ? "accepted"
        : null;

  return {
    lastInboundAt,
    lastInboundTo: map.get("last_inbound_to") ?? "",
    lastInboundDomain: map.get("last_inbound_domain") ?? "",
    lastInboundStatus,
    totalInboundCount,
    hasReceivedAny: totalInboundCount > 0 || Boolean(lastInboundAt),
  };
}

async function readLegacyMessageFallback(
  db: RinD1Database,
  mailboxIds: readonly number[],
): Promise<InboundTelemetryFallback> {
  if (mailboxIds.length === 0) return { totalCount: 0, lastReceivedAt: null };
  const stmts = mailboxIds.map((id) =>
    db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                (SELECT received_at FROM plugin_mailbox_messages
                 WHERE mailbox_id = ? ORDER BY received_at DESC, id DESC LIMIT 1) AS latest
         FROM plugin_mailbox_messages WHERE mailbox_id = ?`,
      )
      .bind(id, id),
  );
  let totalCount = 0;
  let lastReceivedAt: string | null = null;
  for (const chunk of chunkArray(stmts, D1_IN_CLAUSE_CHUNK_SIZE)) {
    const results = await db.batch<{ cnt: number; latest: string | null }>(chunk);
    for (const res of results) {
      const row = res.results?.[0];
      totalCount += Number(row?.cnt ?? 0);
      if (row?.latest && (!lastReceivedAt || row.latest > lastReceivedAt)) {
        lastReceivedAt = row.latest;
      }
    }
  }
  return { totalCount, lastReceivedAt };
}

export async function readInboundTelemetry(
  db: RinD1Database,
  preloaded?: { metaRows: readonly InboundMetaRow[]; mailboxIds: readonly number[] },
): Promise<MailboxInboundTelemetryDTO> {
  let metaRows: readonly InboundMetaRow[];
  let mailboxIds: readonly number[];
  if (preloaded) {
    metaRows = preloaded.metaRows;
    mailboxIds = preloaded.mailboxIds;
  } else {
    const [metaRes, mbRes] = await db.batch<unknown>([
      prepareInboundMetaQuery(db),
      db.prepare("SELECT id FROM plugin_mailbox_mailboxes ORDER BY id ASC"),
    ]);
    metaRows = (metaRes?.results ?? []) as InboundMetaRow[];
    mailboxIds = ((mbRes?.results ?? []) as Array<{ id: number }>).map((r) => r.id);
  }
  const fallback = hasInboundMetaSignal(metaRows)
    ? undefined
    : await readLegacyMessageFallback(db, mailboxIds);
  return buildInboundTelemetry(metaRows, fallback);
}

import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { createKernel } from "@openrin/plugin-kernel";
import { ensureMailboxTables } from "../src/migrations.ts";
import { cleanupAttachmentsR2ByMessages } from "../src/server/attachments.ts";
import { deleteMessagesChunked } from "../src/server/batch-delete.ts";
import mailboxServerPlugin from "../src/server.ts";

const MAILBOX_COUNT = 50;
const HOT_MAILBOX_ID = 1;
const HOT_MAILBOX_MESSAGES = 25_000;
const TOTAL_MESSAGES = 50_000;
const TOTAL_UNREAD = 500;
const HOT_MAILBOX_UNREAD = 350;
const TOTAL_ATTACHMENTS = 10_000;
const BATCH_DELETE_SIZE = 500;
const MAX_SCENARIO_MS = 100;
const MAX_TOTAL_MS = 30_000;
const PAYLOAD_50KB_B64 = "QWJj".repeat((50 * 1024) / 4); // 51,200 ASCII bytes (50 KB)
const DIRTY_SUBJECTS = [
  "Weekly Digest <script>alert(1)</script>",
  "发票通知 📧 日本語テスト العربية",
  "100%_discount [a-z] ' OR 1=1 --",
  "<img src=x onerror=alert(2)> Status update",
  "Re: Quarterly report — Q4 2026 🚀",
] as const;

interface CapturedQuery {
  sql: string;
  plan: string[];
}
interface StatementMeta {
  __sql: string;
  __args: unknown[];
}
interface ScenarioRow {
  scenario: string;
  rtts: number;
  queries: number;
  latencyMs: number;
  base64Bytes: number;
  tempBTree: number;
  indexStatus: string;
  status: "PASS" | "FAIL";
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function base64WireBytes(rows: unknown[]): number {
  let bytes = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
      if (k.toLowerCase() !== "content_base64") continue;
      bytes += typeof v === "string" ? v.length : v instanceof Uint8Array ? v.byteLength : 0;
    }
  }
  return bytes;
}

function explainQuery(sqlite: Database, sql: string, args: unknown[]): string[] {
  if (/^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(sql)) return [];
  try {
    return (
      sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as Array<{
        detail: string;
      }>
    ).map((r) => r.detail);
  } catch {
    return [];
  }
}

function createInstrumentedD1(sqlite: Database) {
  let rtts = 0;
  let queries = 0;
  let base64Bytes = 0;
  let ddlCount = 0;
  const captured: CapturedQuery[] = [];

  const record = (sql: string, args: unknown[], rows: unknown[]) => {
    queries += 1;
    if (/^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(sql)) ddlCount += 1;
    base64Bytes += base64WireBytes(rows);
    captured.push({ sql, plan: explainQuery(sqlite, sql, args) });
  };
  const execAll = <T>(sql: string, args: unknown[]): T[] => {
    const rows = sqlite.prepare(sql).all(...(args as never[])) as T[];
    record(sql, args, rows);
    return rows;
  };
  const makeStmt = (sql: string, args: unknown[] = []): RinD1PreparedStatement & StatementMeta => ({
    __sql: sql,
    __args: args,
    bind: (...nextArgs: unknown[]) => makeStmt(sql, nextArgs),
    async first<T = Record<string, unknown>>() {
      rtts += 1;
      const row = (sqlite.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
      record(sql, args, row ? [row] : []);
      return row;
    },
    async all<T = Record<string, unknown>>() {
      rtts += 1;
      return { results: execAll<T>(sql, args), success: true };
    },
    async run() {
      rtts += 1;
      sqlite.prepare(sql).run(...(args as never[]));
      record(sql, args, []);
      return { success: true };
    },
  });
  const db = {
    prepare: (sql: string) => makeStmt(sql),
    async batch<T = Record<string, unknown>>(stmts: RinD1PreparedStatement[]) {
      rtts += 1;
      return stmts.map((stmt) => {
        const meta = stmt as unknown as StatementMeta;
        return { results: execAll<T>(meta.__sql, meta.__args), success: true };
      });
    },
  } as unknown as RinD1Database;

  return {
    db,
    reset() {
      rtts = 0;
      queries = 0;
      base64Bytes = 0;
      ddlCount = 0;
      captured.length = 0;
    },
    snapshot: () => ({ rtts, queries, base64Bytes, ddlCount, captured: [...captured] }),
  };
}

function skewedCounts(count: number, total: number, rng: () => number): number[] {
  const weights = Array.from({ length: count }, (_, i) => 1 / (i + 1) ** 1.15 + rng() * 0.02);
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = weights.map((w) => Math.max(1, Math.floor((w / sum) * total)));
  let diff = total - out.reduce((a, b) => a + b, 0);
  for (let i = 0; diff !== 0; i += 1) {
    const idx = i % count;
    if (diff > 0) {
      out[idx]! += 1;
      diff -= 1;
    } else if (out[idx]! > 1) {
      out[idx]! -= 1;
      diff += 1;
    }
  }
  return out;
}

function seedDataset(sqlite: Database) {
  const t0 = performance.now();
  const rng = createRng(20261219);
  const msgCounts = [
    HOT_MAILBOX_MESSAGES,
    ...skewedCounts(MAILBOX_COUNT - 1, TOTAL_MESSAGES - HOT_MAILBOX_MESSAGES, rng),
  ];
  const unreadCounts = [
    HOT_MAILBOX_UNREAD,
    ...skewedCounts(MAILBOX_COUNT - 1, TOTAL_UNREAD - HOT_MAILBOX_UNREAD, rng),
  ];
  for (let i = 1; i < MAILBOX_COUNT; i += 1) {
    if (unreadCounts[i]! > msgCounts[i]!) {
      unreadCounts[i + 1 < MAILBOX_COUNT ? i + 1 : 0]! += unreadCounts[i]! - msgCounts[i]!;
      unreadCounts[i] = msgCounts[i]!;
    }
  }

  const baseEpoch = Date.parse("2026-01-01T00:00:00.000Z");
  const insMb = sqlite.prepare(
    "INSERT INTO plugin_mailbox_mailboxes (address, label, icon, color, enabled, created_at, updated_at) VALUES (?, ?, '', '', 1, ?, ?)",
  );
  const insMsg = sqlite.prepare(
    "INSERT INTO plugin_mailbox_messages (mailbox_id, message_id, from_address, from_name, to_address, subject, snippet, text_body, html_body, attachments_json, raw_size, is_read, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '[]', ?, ?, ?)",
  );
  const insAtt = sqlite.prepare(
    "INSERT INTO plugin_mailbox_attachments (message_id, filename, content_type, content_id, disposition, size, storage_key, content_base64, created_at) VALUES (?, ?, ?, '', 'attachment', ?, ?, ?, ?)",
  );
  const insMeta = sqlite.prepare(
    "INSERT OR REPLACE INTO plugin_mailbox_meta (key, value, updated_at) VALUES (?, ?, ?)",
  );

  const r2Keys = new Set<string>();
  const batchDeleteIds: number[] = [];
  const expectedDeletedR2Keys: string[] = [];
  let targetB64MsgId = 0;
  let globalMsgId = 0;
  let attCount = 0;

  sqlite.transaction(() => {
    for (let m = 0; m < MAILBOX_COUNT; m += 1) {
      const addr =
        m === 0 ? "hot@stress.example" : `box-${String(m + 1).padStart(2, "0")}@stress.example`;
      const ts = new Date(baseEpoch + m * 1000).toISOString();
      insMb.run(addr, m === 0 ? "Hot Inbox" : `Box ${m + 1}`, ts, ts);
    }
    for (let m = 0; m < MAILBOX_COUNT; m += 1) {
      const mbId = m + 1;
      const toAddr =
        m === 0 ? "hot@stress.example" : `box-${String(m + 1).padStart(2, "0")}@stress.example`;
      for (let j = 0; j < msgCounts[m]!; j += 1) {
        globalMsgId += 1;
        const isRead = j >= unreadCounts[m]! ? 1 : 0;
        const ts = new Date(baseEpoch + globalMsgId * 600_000).toISOString();
        const subject = `${DIRTY_SUBJECTS[globalMsgId % DIRTY_SUBJECTS.length]} #${globalMsgId}`;
        insMsg.run(
          mbId,
          `<msg-${globalMsgId}@stress.example>`,
          `sender-${globalMsgId % 200}@external.example`,
          `Sender ${globalMsgId % 200}`,
          toAddr,
          subject,
          `Snippet ${globalMsgId}`,
          `Body ${globalMsgId}`,
          1024 + (globalMsgId % 4096),
          isRead,
          ts,
        );
        if (attCount < TOTAL_ATTACHMENTS && globalMsgId % 5 === 0) {
          attCount += 1;
          const useR2 = attCount % 2 === 1;
          const key = useR2 ? `mailbox/att/${globalMsgId}/0-file.bin` : "";
          insAtt.run(
            globalMsgId,
            `file-${attCount}.bin`,
            "application/octet-stream",
            useR2 ? 128_000 : 38_400,
            key,
            useR2 ? "" : PAYLOAD_50KB_B64,
            ts,
          );
          if (useR2) r2Keys.add(key);
          if (!useR2 && mbId === HOT_MAILBOX_ID && isRead === 0 && targetB64MsgId === 0)
            targetB64MsgId = globalMsgId;
          if (mbId > 1 && batchDeleteIds.length < BATCH_DELETE_SIZE) {
            batchDeleteIds.push(globalMsgId);
            if (useR2) expectedDeletedR2Keys.push(key);
          }
        } else if (mbId > 1 && globalMsgId % 7 === 0 && batchDeleteIds.length < BATCH_DELETE_SIZE) {
          batchDeleteIds.push(globalMsgId);
        }
      }
    }
    const latestTs = new Date(baseEpoch + globalMsgId * 600_000).toISOString();
    insMeta.run("inbound_total_count", String(TOTAL_MESSAGES), latestTs);
    insMeta.run("last_inbound_at", latestTs, latestTs);
    insMeta.run("last_inbound_status", "accepted", latestTs);
  })();
  sqlite.exec("ANALYZE;");
  return {
    seedMs: performance.now() - t0,
    targetB64MsgId,
    batchDeleteIds,
    expectedDeletedR2Keys,
    r2Keys,
  };
}

function createApp(db: RinD1Database) {
  const app = new Router<{ Variables: { user?: { role: string } | null } }>();
  app.use("*", async (c, next) => {
    c.set("user", { role: "admin" });
    await next();
  });
  const services = new Map<string, unknown>([
    ["db", { raw: db, kv: () => {}, tableName: (_p: string, n: string) => n }],
    [
      "router",
      {
        route: (p: string, s: Router) => {
          app.route(p, s as never);
          return () => {};
        },
        lazy: () => () => {},
        use: () => () => {},
      },
    ],
    ["email", { register: () => () => {} }],
  ]);
  mailboxServerPlugin.apply(
    {
      id: "mailbox",
      config: {},
      require: (k: string) => services.get(k) as never,
      events: createKernel().events,
      onDispose: () => {},
    } as never,
    {},
  );
  return (path: string, init: RequestInit = {}) =>
    app.fetch(new Request(`https://rin.example${path}`, init), {});
}

async function main() {
  const suiteStart = performance.now();
  const sqlite = new Database(":memory:");
  sqlite.exec(
    "PRAGMA synchronous=OFF; PRAGMA journal_mode=MEMORY; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON;",
  );
  const tracker = createInstrumentedD1(sqlite);
  await ensureMailboxTables(tracker.db);
  const seed = seedDataset(sqlite);
  assert(
    seed.targetB64MsgId > 0 && seed.batchDeleteIds.length === BATCH_DELETE_SIZE,
    "seed invariants",
  );
  const counts = sqlite
    .prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread FROM plugin_mailbox_messages",
    )
    .get() as { total: number; unread: number };
  assert(
    counts.total === TOTAL_MESSAGES && counts.unread === TOTAL_UNREAD,
    `seeded total=${counts.total} unread=${counts.unread}`,
  );
  assert(
    (sqlite.prepare("SELECT COUNT(*) AS c FROM plugin_mailbox_attachments").get() as { c: number })
      .c === TOTAL_ATTACHMENTS,
    "seeded attachments",
  );

  const call = createApp(tracker.db);
  const results: ScenarioRow[] = [];
  const tempCount = (qs: CapturedQuery[]) =>
    qs.flatMap((q) => q.plan).filter((d) => /TEMP B-TREE/i.test(d)).length;
  const planText = (qs: CapturedQuery[]) => qs.flatMap((q) => q.plan).join(" | ");
  const addRow = (
    scenario: string,
    snap: ReturnType<typeof tracker.snapshot>,
    latencyMs: number,
    indexStatus: string,
  ) => {
    results.push({
      scenario,
      rtts: snap.rtts,
      queries: snap.queries,
      latencyMs,
      base64Bytes: snap.base64Bytes,
      tempBTree: tempCount(snap.captured),
      indexStatus,
      status: "PASS",
    });
  };

  // 1. GET /mailboxes
  tracker.reset();
  let t0 = performance.now();
  const r1 = await call("/v1/admin/mailbox/mailboxes");
  let ms = performance.now() - t0;
  let snap = tracker.snapshot();
  const j1 = (await r1.json()) as { items: Array<{ totalCount: number; unreadCount: number }> };
  assert(r1.status === 200 && snap.rtts === 1 && snap.ddlCount === 0, "GET /mailboxes 1 RTT");
  assert(
    j1.items.length === MAILBOX_COUNT &&
      j1.items.reduce((a, b) => a + b.totalCount, 0) === TOTAL_MESSAGES &&
      j1.items.reduce((a, b) => a + b.unreadCount, 0) === TOTAL_UNREAD,
    "counts",
  );
  assert(
    j1.items[0]!.totalCount === HOT_MAILBOX_MESSAGES &&
      j1.items[0]!.unreadCount === HOT_MAILBOX_UNREAD,
    "hot mailbox counts",
  );
  assert(
    planText(snap.captured).includes(
      "COVERING INDEX plugin_mailbox_messages_mailbox_received_read_idx",
    ),
    "covering idx",
  );
  assert(ms < MAX_SCENARIO_MS, `GET /mailboxes ${ms.toFixed(2)}ms`);
  addRow("GET /mailboxes", snap, ms, "COVERING mailbox_received_read_idx");

  // 2. GET /mailboxes/:hotId/messages?unreadOnly=1&limit=20
  tracker.reset();
  t0 = performance.now();
  const r2 = await call(
    `/v1/admin/mailbox/mailboxes/${HOT_MAILBOX_ID}/messages?unreadOnly=1&limit=20`,
  );
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  const j2 = (await r2.json()) as { total: number; items: Array<{ isRead: boolean }> };
  assert(r2.status === 200 && snap.rtts === 1 && snap.ddlCount === 0, "GET unread 1 RTT");
  assert(
    j2.total === HOT_MAILBOX_UNREAD && j2.items.length === 20 && j2.items.every((m) => !m.isRead),
    "unread items",
  );
  assert(
    planText(snap.captured).includes("plugin_mailbox_messages_unread_received_idx") &&
      tempCount(snap.captured) === 0,
    "partial unread idx, 0 temp B-tree",
  );
  assert(ms < MAX_SCENARIO_MS, `GET unread ${ms.toFixed(2)}ms`);
  addRow("GET /mailboxes/:hot/messages?unreadOnly=1", snap, ms, "PARTIAL unread_received_idx");

  // 3. GET /messages/:id (50 KB inline content_base64)
  tracker.reset();
  t0 = performance.now();
  const r3 = await call(`/v1/admin/mailbox/messages/${seed.targetB64MsgId}`);
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  const j3 = (await r3.json()) as {
    item: { isRead: boolean; attachments: Array<Record<string, unknown>> };
  };
  assert(r3.status === 200 && snap.rtts === 1 && snap.ddlCount === 0, "GET message 1 RTT");
  assert(
    snap.base64Bytes === 0 &&
      j3.item.attachments[0]?.downloadable === true &&
      !("content_base64" in j3.item.attachments[0]!),
    "0 B base64 wire",
  );
  assert(
    j3.item.isRead &&
      (
        sqlite
          .prepare("SELECT is_read FROM plugin_mailbox_messages WHERE id = ?")
          .get(seed.targetB64MsgId) as { is_read: number }
      ).is_read === 1,
    "atomic markRead",
  );
  assert(
    planText(snap.captured).includes("plugin_mailbox_attachments_msg_idx"),
    "attachments_msg_idx",
  );
  assert(ms < MAX_SCENARIO_MS, `GET message ${ms.toFixed(2)}ms`);
  addRow("GET /messages/:id (50KB b64 att)", snap, ms, "PK + attachments_msg_idx");

  // 4. POST /mailboxes & PATCH /mailboxes/:id
  tracker.reset();
  t0 = performance.now();
  const r4a = await call("/v1/admin/mailbox/mailboxes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: "new-stress@stress.example", label: "Stress" }),
  });
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  assert(
    r4a.status === 201 &&
      snap.rtts === 1 &&
      /ON CONFLICT\(address\) DO NOTHING\s+RETURNING \*/.test(snap.captured[0]!.sql) &&
      ms < MAX_SCENARIO_MS,
    "POST /mailboxes",
  );
  const createdId = ((await r4a.json()) as { item: { id: number } }).item.id;
  addRow("POST /mailboxes", snap, ms, "ON CONFLICT RETURNING *");

  tracker.reset();
  t0 = performance.now();
  const r4b = await call(`/v1/admin/mailbox/mailboxes/${createdId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ icon: "star", color: "amber" }),
  });
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  assert(
    r4b.status === 200 &&
      snap.rtts === 1 &&
      snap.captured[0]!.sql.includes("COALESCE(?, label)") &&
      snap.captured[0]!.sql.includes("RETURNING *") &&
      ms < MAX_SCENARIO_MS,
    "PATCH /mailboxes/:id",
  );
  addRow("PATCH /mailboxes/:id", snap, ms, "COALESCE RETURNING *");

  // 5. cleanupAttachmentsR2ByMessages & deleteMessagesChunked (500 IDs)
  const r2Bucket = {
    async get() {
      return null;
    },
    async put() {},
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) seed.r2Keys.delete(k);
    },
  };
  tracker.reset();
  t0 = performance.now();
  await cleanupAttachmentsR2ByMessages(tracker.db, { MEDIA_BUCKET: r2Bucket }, seed.batchDeleteIds);
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  assert(
    snap.rtts === 1 &&
      snap.queries === 7 &&
      planText(snap.captured).includes("COVERING INDEX plugin_mailbox_attachments_r2_key_idx"),
    "R2 cleanup batch",
  );
  assert(
    seed.expectedDeletedR2Keys.every((k) => !seed.r2Keys.has(k)),
    "R2 keys deleted",
  );
  addRow("cleanupAttachmentsR2ByMessages (500)", snap, ms, "COVERING attachments_r2_key_idx");

  tracker.reset();
  t0 = performance.now();
  const deleted = await deleteMessagesChunked(tracker.db, {}, seed.batchDeleteIds);
  ms = performance.now() - t0;
  snap = tracker.snapshot();
  const remaining = (
    sqlite.prepare("SELECT COUNT(*) AS c FROM plugin_mailbox_messages").get() as { c: number }
  ).c;
  assert(
    deleted === BATCH_DELETE_SIZE &&
      remaining === TOTAL_MESSAGES - BATCH_DELETE_SIZE &&
      snap.rtts === 1 &&
      snap.queries === 7,
    "delete batch",
  );
  addRow("deleteMessagesChunked (500)", snap, ms, "PK batch DELETE (7 chunks)");

  const totalMs = performance.now() - suiteStart;
  assert(
    totalMs < MAX_TOTAL_MS,
    `Total runtime ${totalMs.toFixed(1)}ms exceeded ${MAX_TOTAL_MS}ms`,
  );
  const summary = [
    "### Plugin Mailbox Large-Scale SQL Stress Test",
    "",
    "- Dataset: **50** mailboxes (1 hot = 25,000 msgs), **50,000** messages (500 unread), **10,000** attachments (5k R2 + 5k inline 50 KB)",
    `- Seed time: **${seed.seedMs.toFixed(1)} ms** | Total runtime: **${totalMs.toFixed(1)} ms**`,
    "",
    "| Scenario | RTTs | Queries | Latency (ms) | base64 Wire (B) | Temp B-Tree | Index / Plan | Status |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- | :---: |",
    ...results.map(
      (r) =>
        `| ${r.scenario} | ${r.rtts} | ${r.queries} | ${r.latencyMs.toFixed(2)} | ${r.base64Bytes} | ${r.tempBTree} | ${r.indexStatus} | ${r.status} |`,
    ),
    "",
  ].join("\n");
  console.log(summary);
  const summaryArg = process.argv.find((a) => a.startsWith("--summary="));
  if (summaryArg) writeFileSync(summaryArg.slice("--summary=".length), summary, "utf8");
}

await main();

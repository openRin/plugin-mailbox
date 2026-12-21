import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { createKernel } from "@openrin/plugin-kernel";
import type { EmailHandlerContext, InboundEmailMessage } from "@openrin/plugin-kernel/server";
import { ensureMailboxTables, MAILBOX_MIGRATIONS } from "../migrations.ts";
import { cleanupAttachmentsR2ByMessages } from "../server/attachments.ts";
import { deleteMessagesChunked } from "../server/batch-delete.ts";
import { readInboundTelemetry } from "../server/routing-check.ts";
import mailboxServerPlugin from "../server.ts";

interface RecordedRpc {
  kind: "first" | "all" | "run" | "batch";
  sqls: string[];
}

function createRpcTracker(sqlite: Database) {
  const rpcs: RecordedRpc[] = [];

  const wrap = (sql: string, args: unknown[] = []): RinD1PreparedStatement & { __sql: string } => ({
    __sql: sql,
    bind(...nextArgs: unknown[]) {
      return wrap(sql, nextArgs);
    },
    async first<T = Record<string, unknown>>() {
      rpcs.push({ kind: "first", sqls: [sql] });
      return (sqlite.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      rpcs.push({ kind: "all", sqls: [sql] });
      return { results: sqlite.prepare(sql).all(...(args as never[])) as T[], success: true };
    },
    async run() {
      rpcs.push({ kind: "run", sqls: [sql] });
      sqlite.prepare(sql).run(...(args as never[]));
      return { success: true };
    },
  });

  const db = {
    prepare(sql: string) {
      return wrap(sql);
    },
    async batch<T = Record<string, unknown>>(stmts: RinD1PreparedStatement[]) {
      const sqls = stmts.map((s) => (s as { __sql?: string }).__sql ?? "<unknown>");
      rpcs.push({ kind: "batch", sqls });
      const out = [];
      for (const s of stmts) {
        const sql = (s as { __sql?: string }).__sql ?? "";
        const res = await s.all<T>();
        // Pop the inner all() record so only the outer batch RPC is counted
        if (rpcs.at(-1)?.kind === "all" && rpcs.at(-1)?.sqls[0] === sql) {
          rpcs.pop();
        }
        out.push(res);
      }
      return out;
    },
  } as unknown as RinD1Database;

  return {
    db,
    rpcs,
    reset: () => {
      rpcs.length = 0;
    },
    ddlCount: () =>
      rpcs.flatMap((r) => r.sqls).filter((q) => /^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(q))
        .length,
  };
}

function queryPlanDetails(sqlite: Database, sql: string, params: unknown[] = []): string[] {
  const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail);
}

function listIndexes(sqlite: Database): string[] {
  const rows = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'plugin_mailbox_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function makeRawEmailWithAttachments(to: string): InboundEmailMessage {
  const raw = [
    "From: Sender <sender@example.com>",
    `To: ${to}`,
    "Subject: Batch test",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hello with attachments",
    "--b1",
    'Content-Type: text/plain; name="a.txt"',
    'Content-Disposition: attachment; filename="a.txt"',
    "Content-Transfer-Encoding: base64",
    "",
    "YWJjZA==",
    "--b1",
    'Content-Type: text/plain; name="b.txt"',
    'Content-Disposition: attachment; filename="b.txt"',
    "Content-Transfer-Encoding: base64",
    "",
    "ZWZnaA==",
    "--b1--",
  ].join("\r\n");
  const bytes = new TextEncoder().encode(raw);
  return {
    from: "sender@example.com",
    to,
    headers: new Headers({ from: "Sender <sender@example.com>", subject: "Batch test" }),
    raw: new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(bytes);
        ctrl.close();
      },
    }),
    rawSize: bytes.byteLength,
    setReject() {},
    async forward() {},
  };
}

function setupApp(sqlite: Database, withGlobalOnError = false) {
  let activeDb = createRpcTracker(sqlite);
  const app = new Router<{ Variables: { user?: { role: string } | null } }>();
  if (withGlobalOnError) {
    app.onError((err, c) => c.json({ error: { code: "INTERNAL", message: err.message } }, 500));
  }
  app.use("*", async (c, next) => {
    c.set("user", { role: "admin" });
    await next();
  });

  const emailHandlers = new Map<string, (ctx: EmailHandlerContext) => Promise<void> | void>();
  const services = new Map<string, unknown>([
    [
      "db",
      {
        get raw() {
          return activeDb.db;
        },
        kv: () => {},
        tableName: (_p: string, n: string) => n,
      },
    ],
    [
      "router",
      {
        route: (prefix: string, sub: Router) => {
          app.route(prefix, sub as never);
          return () => {};
        },
        lazy: () => () => {},
        use: () => () => {},
      },
    ],
    [
      "email",
      {
        register: (id: string, fn: (ctx: EmailHandlerContext) => Promise<void> | void) => {
          emailHandlers.set(id, fn);
          return () => emailHandlers.delete(id);
        },
      },
    ],
  ]);

  mailboxServerPlugin.apply(
    {
      id: "mailbox",
      config: {},
      require: (key: string) => services.get(key) as never,
      events: createKernel().events,
      onDispose: () => {},
    } as never,
    {},
  );

  const call = (path: string, init: RequestInit = {}, env: Record<string, unknown> = {}) =>
    app.fetch(new Request(`https://rin.example${path}`, init), env);

  const receive = async (msg: InboundEmailMessage, env: Record<string, unknown> = {}) => {
    for (const fn of emailHandlers.values()) {
      await fn({ db: activeDb.db, env, message: msg, execCtx: {} });
    }
  };

  const swapFreshProxy = () => {
    activeDb = createRpcTracker(sqlite);
    return activeDb;
  };

  return {
    get tracker() {
      return activeDb;
    },
    swapFreshProxy,
    call,
    receive,
  };
}

describe("@openrin/plugin-mailbox SQL indexes & RTT optimizations", () => {
  test("fixes 0001 migration off-by-one and 0004 matches ensureMailboxTables indexes exactly", async () => {
    expect(MAILBOX_MIGRATIONS.map((m) => m.name)).toEqual([
      "0001_init_mailbox.sql",
      "0002_mailbox_icon_and_meta.sql",
      "0003_mailbox_attachments.sql",
      "0004_mailbox_index_optimization.sql",
    ]);

    const m1 = MAILBOX_MIGRATIONS[0]!.sql;
    expect(m1).toContain("plugin_mailbox_messages_mailbox_read_idx");
    expect(m1).toContain("plugin_mailbox_messages_mailbox_received_idx");
    expect(m1).not.toContain("plugin_mailbox_attachments");

    const m3 = MAILBOX_MIGRATIONS[2]!.sql;
    expect(m3).toContain("plugin_mailbox_attachments");
    expect(m3).toContain("plugin_mailbox_attachments_msg_idx");

    const m4 = MAILBOX_MIGRATIONS[3]!.sql;
    expect(m4).toContain("DROP INDEX IF EXISTS plugin_mailbox_messages_mailbox_read_idx");
    expect(m4).toContain("DROP INDEX IF EXISTS plugin_mailbox_messages_mailbox_received_idx");
    expect(m4).toContain("plugin_mailbox_messages_mailbox_received_read_idx");
    expect(m4).toContain("plugin_mailbox_messages_unread_received_idx");
    expect(m4).toContain("plugin_mailbox_attachments_r2_key_idx");

    const migratedSqlite = new Database(":memory:");
    for (const mig of MAILBOX_MIGRATIONS) {
      migratedSqlite.exec(mig.sql);
    }
    const ensuredSqlite = new Database(":memory:");
    await ensureMailboxTables(createRpcTracker(ensuredSqlite).db);

    const expectedIndexes = [
      "plugin_mailbox_attachments_msg_idx",
      "plugin_mailbox_attachments_r2_key_idx",
      "plugin_mailbox_messages_mailbox_received_read_idx",
      "plugin_mailbox_messages_unread_received_idx",
    ];
    expect(listIndexes(migratedSqlite)).toEqual(expectedIndexes);
    expect(listIndexes(ensuredSqlite)).toEqual(expectedIndexes);
  });

  test("EXPLAIN QUERY PLAN uses covering, partial unread, and partial R2 key indexes with 0 temp B-tree", async () => {
    const sqlite = new Database(":memory:");
    await ensureMailboxTables(createRpcTracker(sqlite).db);

    // 1. GET /mailboxes aggregate join uses covering index on plugin_mailbox_messages
    const mbPlan = queryPlanDetails(
      sqlite,
      `SELECT m.*,
         COUNT(msg.id) AS total_count,
         COALESCE(SUM(CASE WHEN msg.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
         MAX(msg.received_at) AS last_received_at
       FROM plugin_mailbox_mailboxes m
       LEFT JOIN plugin_mailbox_messages msg ON msg.mailbox_id = m.id
       GROUP BY m.id
       ORDER BY m.created_at ASC, m.id ASC`,
    ).join(" | ");
    expect(mbPlan).toContain("COVERING INDEX plugin_mailbox_messages_mailbox_received_read_idx");

    // 2. Unread message list uses partial unread index with 0 temp B-tree
    const unreadPlan = queryPlanDetails(
      sqlite,
      `SELECT id, mailbox_id, from_address, from_name, to_address, subject, snippet,
              attachments_json, raw_size, is_read, received_at
       FROM plugin_mailbox_messages
       WHERE mailbox_id = ? AND is_read = 0
       ORDER BY received_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [1, 30, 0],
    ).join(" | ");
    expect(unreadPlan).toContain("USING INDEX plugin_mailbox_messages_unread_received_idx");
    expect(unreadPlan).not.toContain("TEMP B-TREE");

    // 3. R2 attachment cleanup uses covering partial R2 key index
    const r2Plan = queryPlanDetails(
      sqlite,
      "SELECT storage_key FROM plugin_mailbox_attachments WHERE message_id IN (?, ?) AND storage_key != ''",
      [1, 2],
    ).join(" | ");
    expect(r2Plan).toContain("COVERING INDEX plugin_mailbox_attachments_r2_key_idx");

    // 4. Per-mailbox legacy telemetry fallback uses covering index probe
    const fallbackPlan = queryPlanDetails(
      sqlite,
      `SELECT COUNT(*) AS cnt,
              (SELECT received_at FROM plugin_mailbox_messages
               WHERE mailbox_id = ? ORDER BY received_at DESC, id DESC LIMIT 1) AS latest
       FROM plugin_mailbox_messages WHERE mailbox_id = ?`,
      [1, 1],
    ).join(" | ");
    expect(fallbackPlan).toContain(
      "COVERING INDEX plugin_mailbox_messages_mailbox_received_read_idx",
    );
    expect(fallbackPlan).not.toContain("TEMP B-TREE");
  });

  test("batches RTTs across mailbox CRUD, listing, routing-status, detail read, and inbound email", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const harness = setupApp(sqlite, true);

    // Cold-start request on empty DB with parent onError lazily bootstraps schema and succeeds
    const coldCreate = await harness.call("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "alpha@rin.example", label: "Alpha" }),
    });
    expect(coldCreate.status).toBe(201);
    const created = (await coldCreate.json()) as { item: { id: number; address: string } };
    const mbId = created.item.id;

    // Warm POST /mailboxes on fresh DB proxy: 1 atomic RTT, 0 DDL
    let t = harness.swapFreshProxy();
    const dupRes = await harness.call("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "alpha@rin.example", label: "Dup" }),
    });
    expect(dupRes.status).toBe(409);
    expect(t.ddlCount()).toBe(0);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.sqls[0]).toMatch(/ON CONFLICT\(address\) DO NOTHING\s+RETURNING \*/);

    // Warm PATCH /mailboxes/:id: 1 atomic RTT preserving omitted fields and allowing ""
    t = harness.swapFreshProxy();
    const patchRes = await harness.call(`/v1/admin/mailbox/mailboxes/${mbId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ icon: "star", color: "amber" }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toMatchObject({
      item: { id: mbId, label: "Alpha", icon: "star", color: "amber", enabled: true },
    });
    expect(t.ddlCount()).toBe(0);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.sqls[0]).toContain("COALESCE(?, label)");

    // Clear label explicitly with ""
    t = harness.swapFreshProxy();
    const clearLabelRes = await harness.call(`/v1/admin/mailbox/mailboxes/${mbId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "" }),
    });
    expect(clearLabelRes.status).toBe(200);
    expect(((await clearLabelRes.json()) as { item: { label: string } }).item.label).toBe("");
    expect(t.rpcs).toHaveLength(1);

    // PATCH missing mailbox -> 404 in 1 RTT
    t = harness.swapFreshProxy();
    const missingPatch = await harness.call("/v1/admin/mailbox/mailboxes/9999", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(missingPatch.status).toBe(404);
    expect(t.rpcs).toHaveLength(1);

    // Inbound email with 2 attachments batches 2 INSERTs + 2 telemetry stmts into 1 db.batch of 4
    t = harness.swapFreshProxy();
    await harness.receive(makeRawEmailWithAttachments("alpha@rin.example"));
    expect(t.ddlCount()).toBe(0);
    expect(t.rpcs).toHaveLength(3); // 1 mailbox lookup + 1 message INSERT + 1 batch(att+telemetry)
    expect(t.rpcs[2]!.kind).toBe("batch");
    expect(t.rpcs[2]!.sqls).toHaveLength(4);

    // GET /mailboxes: 1 db.batch([mailboxes, meta]), 0 full-table MAX(received_at) scan
    t = harness.swapFreshProxy();
    const mbListRes = await harness.call("/v1/admin/mailbox/mailboxes");
    expect(mbListRes.status).toBe(200);
    const mbListJson = (await mbListRes.json()) as {
      items: Array<{ totalCount: number; unreadCount: number }>;
      telemetry: { totalInboundCount: number; hasReceivedAny: boolean };
    };
    expect(mbListJson.items[0]?.totalCount).toBe(1);
    expect(mbListJson.items[0]?.unreadCount).toBe(1);
    expect(mbListJson.telemetry.totalInboundCount).toBe(1);
    expect(t.ddlCount()).toBe(0);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(2);
    expect(t.rpcs[0]!.sqls.some((s) => /SELECT\s+MAX\(received_at\)/i.test(s))).toBe(false);

    // Standalone readInboundTelemetry with populated meta: 1 db.batch RTT, 0 fallback query
    t = harness.swapFreshProxy();
    const telemetry = await readInboundTelemetry(t.db);
    expect(telemetry.hasReceivedAny).toBe(true);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(2);

    // GET /routing-status with populated meta: 1 db.batch([mailboxes, meta]) RTT, 0 fallback query
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ Answer: [{ type: 15, data: "10 route1.mx.cloudflare.net." }] }),
        {
          status: 200,
        },
      )) as unknown as typeof fetch;
    try {
      t = harness.swapFreshProxy();
      const routingRes = await harness.call("/v1/admin/mailbox/routing-status");
      expect(routingRes.status).toBe(200);
      expect(((await routingRes.json()) as { state: string }).state).toBe("connected");
      expect(t.ddlCount()).toBe(0);
      expect(t.rpcs).toHaveLength(1);
      expect(t.rpcs[0]!.kind).toBe("batch");
      expect(t.rpcs[0]!.sqls).toHaveLength(2);
    } finally {
      globalThis.fetch = origFetch;
    }

    // GET /mailboxes/:id/messages: 1 db.batch([count, list]) RTT
    t = harness.swapFreshProxy();
    const msgsRes = await harness.call(`/v1/admin/mailbox/mailboxes/${mbId}/messages?unreadOnly=1`);
    expect(msgsRes.status).toBe(200);
    const msgId = ((await msgsRes.json()) as { items: Array<{ id: number }> }).items[0]!.id;
    expect(t.ddlCount()).toBe(0);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(2);

    // GET /messages/:id?markRead=0: 1 db.batch of 2 (no UPDATE), no content_base64 transfer
    t = harness.swapFreshProxy();
    const peekRes = await harness.call(`/v1/admin/mailbox/messages/${msgId}?markRead=0`);
    expect(peekRes.status).toBe(200);
    const peekJson = (await peekRes.json()) as {
      item: { isRead: boolean; attachments: Array<Record<string, unknown>> };
    };
    expect(peekJson.item.isRead).toBe(false);
    expect(peekJson.item.attachments).toHaveLength(2);
    expect(peekJson.item.attachments[0]!.downloadable).toBe(true);
    expect("content_base64" in peekJson.item.attachments[0]!).toBe(false);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(2);
    expect(t.rpcs[0]!.sqls[1]).toContain("AS downloadable");
    expect(t.rpcs[0]!.sqls[1]).not.toMatch(/,\s*content_base64\b/i);

    // GET /messages/:id (default markRead): 1 db.batch of 3 (includes conditional UPDATE is_read = 0)
    t = harness.swapFreshProxy();
    const readRes = await harness.call(`/v1/admin/mailbox/messages/${msgId}`);
    expect(readRes.status).toBe(200);
    expect(((await readRes.json()) as { item: { isRead: boolean } }).item.isRead).toBe(true);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(3);
    expect(t.rpcs[0]!.sqls[2]).toContain("AND is_read = 0");

    // DELETE /mailboxes/:id chunks message ids (<=80) and batches final message + mailbox DELETEs
    t = harness.swapFreshProxy();
    const delRes = await harness.call(`/v1/admin/mailbox/mailboxes/${mbId}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(t.rpcs).toHaveLength(2);
    expect(t.rpcs[0]!.kind).toBe("all");
    expect(t.rpcs[0]!.sqls[0]).toContain("LIMIT ?");
    expect(t.rpcs[1]!.kind).toBe("batch");
    expect(t.rpcs[1]!.sqls).toHaveLength(2);
  });

  test("readInboundTelemetry runs indexed per-mailbox fallback only when meta lacks both signals", async () => {
    const sqlite = new Database(":memory:");
    await ensureMailboxTables(createRpcTracker(sqlite).db);
    sqlite
      .prepare(
        "INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES ('a@x.com', '', 1)",
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO plugin_mailbox_messages (mailbox_id, from_address, to_address, subject, received_at)
         VALUES (1, 's@x.com', 'a@x.com', 'Legacy', '2026-12-01T00:00:00Z')`,
      )
      .run();

    const t = createRpcTracker(sqlite);
    const telemetry = await readInboundTelemetry(t.db);
    expect(telemetry.totalInboundCount).toBe(1);
    expect(telemetry.lastInboundAt).toBe("2026-12-01T00:00:00Z");
    expect(telemetry.lastInboundStatus).toBe("accepted");
    // 1 batch for [meta, mailboxes] + 1 batch for per-mailbox indexed fallback
    expect(t.rpcs).toHaveLength(2);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[1]!.kind).toBe("batch");
    expect(t.rpcs[1]!.sqls[0]).toContain("WHERE mailbox_id = ?");
  });

  test("cleanupAttachmentsR2ByMessages and deleteMessagesChunked batch all chunks in 1 db.batch each", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    await ensureMailboxTables(createRpcTracker(sqlite).db);
    sqlite
      .prepare(
        "INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES ('bulk@x.com', '', 1)",
      )
      .run();
    const insertMsg = sqlite.prepare(
      "INSERT INTO plugin_mailbox_messages (mailbox_id, from_address, to_address, subject) VALUES (1, 's@x.com', 'bulk@x.com', ?)",
    );
    const insertAtt = sqlite.prepare(
      "INSERT INTO plugin_mailbox_attachments (message_id, filename, content_type, size, storage_key) VALUES (?, 'f.bin', 'application/octet-stream', 1, ?)",
    );
    const ids: number[] = [];
    const r2Keys = new Set<string>();
    for (let i = 1; i <= 165; i += 1) {
      const id = Number(insertMsg.run(`M${i}`).lastInsertRowid);
      ids.push(id);
      const key = `mailbox/att/${id}/0-f.bin`;
      insertAtt.run(id, key);
      r2Keys.add(key);
    }
    const r2 = {
      async get() {
        return null;
      },
      async put() {},
      async delete(keys: string | string[]) {
        for (const k of Array.isArray(keys) ? keys : [keys]) r2Keys.delete(k);
      },
    };

    const t = createRpcTracker(sqlite);
    await cleanupAttachmentsR2ByMessages(t.db, { MEDIA_BUCKET: r2 }, ids);
    expect(r2Keys.size).toBe(0);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(3); // 80 + 80 + 5

    t.reset();
    const deleted = await deleteMessagesChunked(t.db, {}, ids);
    expect(deleted).toBe(165);
    expect(t.rpcs).toHaveLength(1);
    expect(t.rpcs[0]!.kind).toBe("batch");
    expect(t.rpcs[0]!.sqls).toHaveLength(3); // 80 + 80 + 5
  });
});

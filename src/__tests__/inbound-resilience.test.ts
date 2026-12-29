import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { createKernel } from "@openrin/plugin-kernel";
import type {
  EmailHandlerContext,
  InboundEmailMessage,
  QueueService,
  QueueTaskContext,
} from "@openrin/plugin-kernel/server";
import { ensureMailboxTables } from "../migrations.ts";
import { MAILBOX_BATCH_DELETE_TASK } from "../server/batch-delete.ts";
import { isMissingSchemaError, isTransientD1Error, runD1WithRetry } from "../server/d1-retry.ts";
import { recordInboundTelemetry } from "../server/routing-check.ts";
import mailboxServerPlugin from "../server.ts";

interface RecordedDb {
  db: RinD1Database;
  queries: string[];
  batchSizes: number[];
  ddlCount: () => number;
  reset: () => void;
}

function createTrackedD1(
  sqlite: Database,
  opts: {
    beforePrepare?: (sql: string, mode: "first" | "all" | "run" | "batch") => void | Promise<void>;
    withBatch?: boolean;
  } = {},
): RecordedDb {
  const queries: string[] = [];
  const batchSizes: number[] = [];

  const wrapStmt = (sql: string, args: unknown[] = []): RinD1PreparedStatement => {
    const runFirst = async <T = Record<string, unknown>>() => {
      queries.push(sql);
      await opts.beforePrepare?.(sql, "first");
      const stmt = sqlite.prepare(sql);
      return (stmt.get(...(args as never[])) as T | undefined) ?? null;
    };
    const runAll = async <T = Record<string, unknown>>() => {
      queries.push(sql);
      await opts.beforePrepare?.(sql, "all");
      const stmt = sqlite.prepare(sql);
      return { results: stmt.all(...(args as never[])) as T[], success: true };
    };
    const runExec = async () => {
      queries.push(sql);
      await opts.beforePrepare?.(sql, "run");
      const stmt = sqlite.prepare(sql);
      stmt.run(...(args as never[]));
      return { success: true };
    };
    return {
      bind(...nextArgs: unknown[]) {
        return wrapStmt(sql, nextArgs);
      },
      first: runFirst,
      all: runAll,
      run: runExec,
    };
  };

  const base: Partial<RinD1Database> = {
    prepare(sql: string) {
      return wrapStmt(sql);
    },
  };

  if (opts.withBatch !== false) {
    base.batch = async <T = Record<string, unknown>>(stmts: RinD1PreparedStatement[]) => {
      batchSizes.push(stmts.length);
      await opts.beforePrepare?.("<BATCH>", "batch");
      const out = [];
      for (const s of stmts) {
        out.push(await s.all<T>());
      }
      return out;
    };
  }

  return {
    db: base as RinD1Database,
    queries,
    batchSizes,
    ddlCount: () => queries.filter((q) => /^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(q)).length,
    reset: () => {
      queries.length = 0;
      batchSizes.length = 0;
    },
  };
}

function makeMessage(
  to: string,
  subject = "Burst Test",
): InboundEmailMessage & {
  rejectedReason: string | null;
} {
  const raw = `From: npm <support@npmjs.com>\r\nTo: ${to}\r\nSubject: ${subject}\r\n\r\nPublished!`;
  const bytes = new TextEncoder().encode(raw);
  const msg = {
    from: "bounce@us-west-2.amazonses.com",
    to,
    headers: new Headers({ from: "npm <support@npmjs.com>", subject }),
    raw: new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(bytes);
        ctrl.close();
      },
    }),
    rawSize: bytes.byteLength,
    rejectedReason: null as string | null,
    setReject(reason: string) {
      msg.rejectedReason = reason;
    },
    async forward() {},
  };
  return msg;
}

function createReceiveHandler(dbForService: RinD1Database) {
  let handler: ((ctx: EmailHandlerContext) => Promise<void> | void) | undefined;
  const services = new Map<string, unknown>([
    ["db", { raw: dbForService, kv: () => {}, tableName: (_p: string, n: string) => n }],
    ["router", { route: () => () => {}, lazy: () => () => {}, use: () => () => {} }],
    [
      "email",
      {
        register: (_id: string, fn: (ctx: EmailHandlerContext) => Promise<void> | void) => {
          handler = fn;
          return () => {
            handler = undefined;
          };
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

  if (!handler) throw new Error("mailbox:receive handler was not registered");
  return handler;
}

describe("@openrin/plugin-mailbox inbound D1 resilience", () => {
  test("hot-path inbound email executes 0 DDL statements across fresh DB proxy instances", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const seedDb = createTrackedD1(sqlite);
    await ensureMailboxTables(seedDb.db);
    sqlite
      .prepare("INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES (?, ?, 1)")
      .run("i@xeu.life", "Main");

    const receive = createReceiveHandler(seedDb.db);

    for (let i = 0; i < 3; i += 1) {
      // Simulate Cloudflare Workers creating a fresh env.DB proxy per invocation
      const freshProxy = createTrackedD1(sqlite);
      const msg = makeMessage("i@xeu.life", `Notify #${i + 1}`);
      await receive({ db: freshProxy.db, env: {}, message: msg, execCtx: {} });
      expect(msg.rejectedReason).toBeNull();
      expect(freshProxy.ddlCount()).toBe(0);
      // Telemetry executed in a single db.batch of 2 statements (multi-row upsert + atomic increment)
      expect(freshProxy.batchSizes).toEqual([2]);
    }

    const row = sqlite
      .prepare("SELECT value FROM plugin_mailbox_meta WHERE key = 'total_inbound_count'")
      .get() as { value: string };
    expect(row.value).toBe("3");
    const count = sqlite.prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages").get() as {
      cnt: number;
    };
    expect(count.cnt).toBe(3);
  });

  test("cold-start unknown recipient performs zero DDL and rejects cleanly", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const tracked = createTrackedD1(sqlite);
    const receive = createReceiveHandler(tracked.db);

    const msg = makeMessage("missing@xeu.life", "Cold start");
    await receive({ db: tracked.db, env: {}, message: msg, execCtx: {} });

    expect(msg.rejectedReason).toBe("Mailbox does not exist or is disabled");
    expect(tracked.ddlCount()).toBe(0);

    // Subsequent inbound email on the same cold DB also uses 0 DDL statements
    tracked.reset();
    const msg2 = makeMessage("missing@xeu.life", "Second");
    await receive({ db: tracked.db, env: {}, message: msg2, execCtx: {} });
    expect(msg2.rejectedReason).toBe("Mailbox does not exist or is disabled");
    expect(tracked.ddlCount()).toBe(0);
  });

  test("bootstraps and retries INSERT if messages table is missing on write", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE plugin_mailbox_mailboxes (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        address TEXT NOT NULL UNIQUE,
        label TEXT DEFAULT '' NOT NULL,
        icon TEXT DEFAULT '' NOT NULL,
        color TEXT DEFAULT '' NOT NULL,
        enabled INTEGER DEFAULT 1 NOT NULL,
        created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
        updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
      );
      INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES ('i@xeu.life', 'Main', 1);
    `);

    const tracked = createTrackedD1(sqlite);
    const receive = createReceiveHandler(tracked.db);

    const msg = makeMessage("i@xeu.life", "Partial schema");
    await receive({ db: tracked.db, env: {}, message: msg, execCtx: {} });
    expect(msg.rejectedReason).toBeNull();
    expect(tracked.ddlCount()).toBe(11);

    const inserted = sqlite.prepare("SELECT subject FROM plugin_mailbox_messages").get() as {
      subject: string;
    } | null;
    expect(inserted?.subject).toBe("Partial schema");
  });

  test("retries transient D1 errors with jittered backoff and skips permanent errors", async () => {
    expect(isMissingSchemaError(new Error("no such table: plugin_mailbox_mailboxes"))).toBe(true);
    expect(isMissingSchemaError(new Error("no such column: icon"))).toBe(true);
    expect(isMissingSchemaError(new Error("SQLITE_BUSY"))).toBe(false);

    expect(isTransientD1Error(new Error("D1_ERROR: D1 DB is overloaded. Requests queued"))).toBe(
      true,
    );
    expect(isTransientD1Error(new Error("SQLITE_BUSY: database is locked"))).toBe(true);
    expect(isTransientD1Error(new Error("D1_ERROR: network connection lost"))).toBe(true);
    expect(isTransientD1Error(new Error("D1_ERROR: UNIQUE constraint failed: foo.bar"))).toBe(
      false,
    );
    expect(isTransientD1Error(new Error('D1_ERROR: near "SELEC": syntax error'))).toBe(false);
    expect(isTransientD1Error(new Error("D1_ERROR: no such table: foo"))).toBe(false);

    const delays: number[] = [];
    let transientAttempts = 0;
    const result = await runD1WithRetry(
      async () => {
        transientAttempts += 1;
        if (transientAttempts < 3) {
          throw new Error("D1_ERROR: database is overloaded, try again");
        }
        return "ok";
      },
      {
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    expect(result).toBe("ok");
    expect(transientAttempts).toBe(3);
    expect(delays).toHaveLength(2);
    for (const ms of delays) {
      expect(ms).toBeGreaterThanOrEqual(100);
      expect(ms).toBeLessThanOrEqual(300);
    }

    // Permanent and D1 quota / read-only errors must fail immediately without retry
    for (const err of [
      new Error("D1_ERROR: UNIQUE constraint failed: plugin_mailbox_mailboxes.address"),
      new Error("D1_ERROR: syntax error near VALUES"),
      new Error("no such table: plugin_mailbox_mailboxes"),
      new Error("D1_ERROR: daily row write limit exceeded"),
      new Error("D1_ERROR: exceeded free tier storage limit"),
      new Error("attempt to write a readonly database"),
      new Error("SQLITE_READONLY"),
      new Error("database is read-only"),
      new Error("query failed", {
        cause: new Error("wrapped", {
          cause: new Error("D1_ERROR: daily row read limit exceeded"),
        }),
      }),
    ]) {
      expect(isTransientD1Error(err)).toBe(false);
      let attempts = 0;
      await expect(
        runD1WithRetry(
          async () => {
            attempts += 1;
            throw err;
          },
          { sleep: async () => {} },
        ),
      ).rejects.toThrow();
      expect(attempts).toBe(1);
    }
  });

  test("recordInboundTelemetry runs in a single db.batch and atomically increments count", async () => {
    const sqlite = new Database(":memory:");
    const tracked = createTrackedD1(sqlite);
    await ensureMailboxTables(tracked.db);
    tracked.reset();

    await recordInboundTelemetry(tracked.db, {
      to: "a@xeu.life",
      domain: "xeu.life",
      status: "accepted",
      nowIso: "2026-12-19T00:00:01Z",
    });
    expect(tracked.batchSizes).toEqual([2]);
    expect(tracked.queries.filter((q) => /^\s*SELECT\b/i.test(q))).toHaveLength(0);

    await recordInboundTelemetry(tracked.db, {
      to: "b@xeu.life",
      domain: "xeu.life",
      status: "rejected_disabled",
      nowIso: "2026-12-19T00:00:02Z",
    });
    expect(tracked.batchSizes).toEqual([2, 2]);

    const readMap = () =>
      new Map(
        (
          sqlite.prepare("SELECT key, value FROM plugin_mailbox_meta").all() as Array<{
            key: string;
            value: string;
          }>
        ).map((r) => [r.key, r.value]),
      );

    const map1 = readMap();
    expect(map1.get("total_inbound_count")).toBe("2");
    expect(map1.get("last_inbound_to")).toBe("b@xeu.life");
    expect(map1.get("last_inbound_status")).toBe("rejected_disabled");

    // Empty value fallback increments cleanly to 1
    sqlite
      .prepare("UPDATE plugin_mailbox_meta SET value = '' WHERE key = 'total_inbound_count'")
      .run();
    // Mock DB without batch falls back to sequential statements
    const noBatchDb = createTrackedD1(sqlite, { withBatch: false });
    await recordInboundTelemetry(noBatchDb.db, {
      to: "c@xeu.life",
      domain: "xeu.life",
      status: "accepted",
      nowIso: "2026-12-19T00:00:03Z",
    });
    expect(noBatchDb.batchSizes).toEqual([]);
    expect(readMap().get("total_inbound_count")).toBe("1");
  });

  test("concurrent ensureMailboxTables(sameDb) calls coalesce into a single bootstrap", async () => {
    const sqlite = new Database(":memory:");
    let batchCalls = 0;
    let pragmaCalls = 0;
    const tracked = createTrackedD1(sqlite, {
      beforePrepare: async (sql, mode) => {
        if (mode === "batch") {
          batchCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
        } else if (/^PRAGMA/i.test(sql)) {
          pragmaCalls += 1;
        }
      },
    });

    await Promise.all([
      ensureMailboxTables(tracked.db),
      ensureMailboxTables(tracked.db),
      ensureMailboxTables(tracked.db),
      ensureMailboxTables(tracked.db),
    ]);

    expect(batchCalls).toBe(1);
    expect(pragmaCalls).toBe(1);
    expect(tracked.batchSizes).toEqual([10]);

    // If an attempt rejects, a later retry is allowed (in-flight promise cleared)
    let shouldFail = true;
    const flakyDb = createTrackedD1(new Database(":memory:"), {
      beforePrepare: async (_sql, mode) => {
        if (mode === "batch" && shouldFail) {
          shouldFail = false;
          throw new Error("SQLITE_BUSY");
        }
      },
    });
    await expect(ensureMailboxTables(flakyDb.db)).rejects.toThrow("SQLITE_BUSY");
    await ensureMailboxTables(flakyDb.db);
    expect(flakyDb.batchSizes).toEqual([10, 10]);
  });

  test("queue batch-delete executes 0 DDL statements on a fresh DB proxy when tables exist", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const seedDb = createTrackedD1(sqlite);
    await ensureMailboxTables(seedDb.db);
    sqlite
      .prepare("INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES (?, ?, 1)")
      .run("q@xeu.life", "Queue");
    const mbId = (
      sqlite.prepare("SELECT id FROM plugin_mailbox_mailboxes LIMIT 1").get() as { id: number }
    ).id;
    const msgId = Number(
      sqlite
        .prepare(
          "INSERT INTO plugin_mailbox_messages (mailbox_id, from_address, to_address, subject) VALUES (?, 'a@b.c', 'q@xeu.life', 'S')",
        )
        .run(mbId).lastInsertRowid,
    );

    let queueHandler:
      | ((data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>)
      | undefined;
    const queueService: QueueService = {
      register(taskType, fn) {
        if (taskType === MAILBOX_BATCH_DELETE_TASK) queueHandler = fn;
        return () => {};
      },
      async enqueue() {
        return "queue";
      },
      async enqueueBatch() {
        return "queue";
      },
    };
    const services = new Map<string, unknown>([
      ["db", { raw: seedDb.db, kv: () => {}, tableName: (_p: string, n: string) => n }],
      ["router", { route: () => () => {}, lazy: () => () => {}, use: () => () => {} }],
      ["email", { register: () => () => {} }],
      ["queue", queueService],
    ]);
    mailboxServerPlugin.apply(
      {
        id: "mailbox",
        config: {},
        require: (key: string) => services.get(key) as never,
        service: (key: string) => services.get(key) as never,
        events: createKernel().events,
        onDispose: () => {},
      } as never,
      {},
    );
    expect(queueHandler).toBeDefined();

    const freshQueueDb = createTrackedD1(sqlite);
    await queueHandler!(
      { ids: [msgId] },
      {
        db: freshQueueDb.db,
        env: {},
        attempts: 1,
        isFinalAttempt: false,
      },
    );
    expect(freshQueueDb.ddlCount()).toBe(0);
    const remaining = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages")
      .get() as { cnt: number };
    expect(remaining.cnt).toBe(0);
  });

  test("queue batch-delete acks cleanly on D1 quota or read-only errors and rethrows other errors", async () => {
    const quotaDb = {
      prepare() {
        const stmt = {
          bind: () => stmt,
          async first() {
            throw new Error("D1_ERROR: daily row write limit exceeded");
          },
          async all() {
            throw new Error("D1_ERROR: daily row write limit exceeded");
          },
          async run() {
            throw new Error("D1_ERROR: daily row write limit exceeded");
          },
        };
        return stmt;
      },
      async batch() {
        throw new Error("D1_ERROR: daily row write limit exceeded");
      },
    } as unknown as RinD1Database;

    const brokenDb = {
      prepare() {
        const stmt = {
          bind: () => stmt,
          async first() {
            throw new Error("D1_ERROR: unexpected schema corruption");
          },
          async all() {
            throw new Error("D1_ERROR: unexpected schema corruption");
          },
          async run() {
            throw new Error("D1_ERROR: unexpected schema corruption");
          },
        };
        return stmt;
      },
      async batch() {
        throw new Error("D1_ERROR: unexpected schema corruption");
      },
    } as unknown as RinD1Database;

    let queueHandler:
      | ((data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>)
      | undefined;
    const queueService: QueueService = {
      register(taskType, fn) {
        if (taskType === MAILBOX_BATCH_DELETE_TASK) queueHandler = fn;
        return () => {};
      },
      async enqueue() {
        return "queue";
      },
      async enqueueBatch() {
        return "queue";
      },
    };
    const services = new Map<string, unknown>([
      ["db", { raw: quotaDb, kv: () => {}, tableName: (_p: string, n: string) => n }],
      ["router", { route: () => () => {}, lazy: () => () => {}, use: () => () => {} }],
      ["email", { register: () => () => {} }],
      ["queue", queueService],
    ]);
    mailboxServerPlugin.apply(
      {
        id: "mailbox",
        config: {},
        require: (key: string) => services.get(key) as never,
        service: (key: string) => services.get(key) as never,
        events: createKernel().events,
        onDispose: () => {},
      } as never,
      {},
    );
    expect(queueHandler).toBeDefined();

    const warnings: unknown[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      await expect(
        queueHandler!(
          { ids: [1, 2] },
          { db: quotaDb, env: {}, attempts: 1, isFinalAttempt: false },
        ),
      ).resolves.toBeUndefined();
      expect(warnings.length).toBe(1);

      await expect(
        queueHandler!(
          { ids: [1, 2] },
          { db: brokenDb, env: {}, attempts: 1, isFinalAttempt: false },
        ),
      ).rejects.toThrow("unexpected schema corruption");
    } finally {
      console.warn = origWarn;
    }
  });
});

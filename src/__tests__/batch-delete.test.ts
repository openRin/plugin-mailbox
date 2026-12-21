import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { createKernel } from "@openrin/plugin-kernel";
import type { QueueService, QueueTaskContext } from "@openrin/plugin-kernel/server";
import type { R2BucketLike } from "../server/attachment-helpers.ts";
import { MAILBOX_BATCH_DELETE_TASK } from "../server/batch-delete.ts";
import mailboxServerPlugin from "../server.ts";

function createStrictD1(sqlite: Database) {
  let maxBoundParams = 0;
  const boundCounts: number[] = [];

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          if (args.length > 100) {
            throw new Error(`D1_ERROR: too many SQL variables (${args.length} > 100)`);
          }
          boundCounts.push(args.length);
          if (args.length > maxBoundParams) maxBoundParams = args.length;
          return {
            async first<T = Record<string, unknown>>() {
              return (sqlite.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
            },
            async all<T = Record<string, unknown>>() {
              return {
                results: sqlite.prepare(sql).all(...(args as never[])) as T[],
                success: true,
              };
            },
            async run() {
              sqlite.prepare(sql).run(...(args as never[]));
              return { success: true };
            },
          };
        },
        async first<T = Record<string, unknown>>() {
          return (sqlite.prepare(sql).get() as T | undefined) ?? null;
        },
        async all<T = Record<string, unknown>>() {
          return { results: sqlite.prepare(sql).all() as T[], success: true };
        },
        async run() {
          sqlite.prepare(sql).run();
          return { success: true };
        },
      };
    },
    async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
  } as unknown as RinD1Database;

  return {
    db,
    getMaxBoundParams: () => maxBoundParams,
    getBoundCounts: () => [...boundCounts],
    resetStats: () => {
      maxBoundParams = 0;
      boundCounts.length = 0;
    },
  };
}

function createStrictR2() {
  const store = new Set<string>();
  const deleteBatchSizes: number[] = [];

  const bucket: R2BucketLike = {
    async get() {
      return null;
    },
    async put(key: string) {
      store.add(key);
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.length > 1000) {
        throw new Error(`R2_ERROR: too many keys in batch delete (${list.length} > 1000)`);
      }
      deleteBatchSizes.push(list.length);
      for (const k of list) store.delete(k);
    },
  };

  return { bucket, store, deleteBatchSizes };
}

function setupHarness(options: { withQueueService?: boolean } = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const d1 = createStrictD1(sqlite);
  const app = new Router<{ Variables: { user?: { role: string } | null } }>();

  app.use("*", async (c, next) => {
    c.set("user", { role: "admin" });
    await next();
  });

  const queueHandlers = new Map<
    string,
    (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>
  >();
  const enqueuedTasks: Array<{ type: string; data: Record<string, unknown> }> = [];

  const queueService: QueueService = {
    register(taskType, handler) {
      queueHandlers.set(taskType, handler);
      return () => {
        queueHandlers.delete(taskType);
      };
    },
    async enqueue(env, _execCtx, task) {
      const binding = env.TASK_QUEUE as { send?: (body: unknown) => Promise<void> } | undefined;
      if (!binding || typeof binding.send !== "function") {
        throw new Error("TASK_QUEUE binding missing");
      }
      await binding.send(task);
      enqueuedTasks.push(task);
      return "queue";
    },
    async enqueueBatch() {
      return "queue";
    },
  };

  const services = new Map<string, unknown>([
    [
      "db",
      {
        raw: d1.db,
        kv: () => {
          throw new Error("unused");
        },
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
        register: () => () => {},
      },
    ],
  ]);

  if (options.withQueueService !== false) {
    services.set("queue", queueService);
  }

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

  const callApi = (path: string, init: RequestInit = {}, env: Record<string, unknown> = {}) =>
    app.fetch(new Request(`https://rin.example${path}`, init), env);

  return { sqlite, d1, callApi, queueHandlers, enqueuedTasks };
}

function seedMessages(
  sqlite: Database,
  mailboxId: number,
  count: number,
  attachmentsPerMessage = 0,
  r2Store?: Set<string>,
): number[] {
  const insertMsg = sqlite.prepare(
    `INSERT INTO plugin_mailbox_messages (mailbox_id, from_address, to_address, subject)
     VALUES (?, 'sender@example.com', 'inbox@rin.example', ?)`,
  );
  const insertAtt = sqlite.prepare(
    `INSERT INTO plugin_mailbox_attachments (message_id, filename, content_type, size, storage_key)
     VALUES (?, ?, 'application/octet-stream', 10, ?)`,
  );
  const ids: number[] = [];
  for (let i = 1; i <= count; i += 1) {
    const res = insertMsg.run(mailboxId, `Message #${i}`);
    const msgId = Number(res.lastInsertRowid);
    ids.push(msgId);
    for (let a = 0; a < attachmentsPerMessage; a += 1) {
      const key = `mailbox/att/${msgId}/${a}-file.bin`;
      insertAtt.run(msgId, `file-${a}.bin`, key);
      r2Store?.add(key);
    }
  }
  return ids;
}

describe("@openrin/plugin-mailbox batch-delete chunking & TASK_QUEUE offload", () => {
  test("deletes 165 messages synchronously when TASK_QUEUE is absent, chunking D1 <= 80 and R2 <= 500", async () => {
    const { sqlite, d1, callApi } = setupHarness({ withQueueService: false });
    const r2 = createStrictR2();

    const createRes = await callApi("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "inbox@rin.example" }),
    });
    const mbId = ((await createRes.json()) as { item: { id: number } }).item.id;

    // 165 messages * 4 attachments = 660 R2 keys (> 500 R2 chunk size, > 100 D1 param limit)
    const ids = seedMessages(sqlite, mbId, 165, 4, r2.store);
    expect(r2.store.size).toBe(660);
    d1.resetStats();

    const delRes = await callApi(
      "/v1/admin/mailbox/messages/batch-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...ids, ids[0]!, ids[1]!] }),
      },
      { MEDIA_BUCKET: r2.bucket },
    );

    expect(delRes.status).toBe(200);
    const body = (await delRes.json()) as { ok: boolean; mode: string; deletedCount: number };
    expect(body).toEqual({ ok: true, mode: "sync", deletedCount: 165 });

    // Every D1 statement stayed <= 80 bound parameters
    expect(d1.getMaxBoundParams()).toBeLessThanOrEqual(80);
    // R2 delete was chunked into [500, 160]
    expect(r2.deleteBatchSizes).toEqual([500, 160]);
    expect(r2.store.size).toBe(0);

    const remainingMsgs = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages")
      .get() as { cnt: number };
    const remainingAtts = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_attachments")
      .get() as { cnt: number };
    expect(remainingMsgs.cnt).toBe(0);
    expect(remainingAtts.cnt).toBe(0);
  });

  test("offloads >80 messages (150) to TASK_QUEUE as 80+70 chunks, returns 202, and queue handler deletes all", async () => {
    const { sqlite, d1, callApi, queueHandlers, enqueuedTasks } = setupHarness({
      withQueueService: true,
    });
    const r2 = createStrictR2();
    const sentPayloads: unknown[] = [];
    const env: Record<string, unknown> = {
      MEDIA_BUCKET: r2.bucket,
      TASK_QUEUE: {
        async send(body: unknown) {
          sentPayloads.push(body);
        },
      },
    };

    const createRes = await callApi(
      "/v1/admin/mailbox/mailboxes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "queued@rin.example" }),
      },
      env,
    );
    const mbId = ((await createRes.json()) as { item: { id: number } }).item.id;

    const ids = seedMessages(sqlite, mbId, 150, 2, r2.store);
    expect(r2.store.size).toBe(300);
    d1.resetStats();

    const res = await callApi(
      "/v1/admin/mailbox/messages/batch-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      },
      env,
    );

    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      ok: boolean;
      mode: string;
      queuedCount: number;
      deletedCount: number;
    };
    expect(body).toEqual({ ok: true, mode: "queue", queuedCount: 150, deletedCount: 0 });
    expect(enqueuedTasks).toHaveLength(2);
    expect(sentPayloads).toHaveLength(2);
    expect(enqueuedTasks[0]!.type).toBe(MAILBOX_BATCH_DELETE_TASK);
    expect((enqueuedTasks[0]!.data.ids as number[]).length).toBe(80);
    expect(enqueuedTasks[1]!.type).toBe(MAILBOX_BATCH_DELETE_TASK);
    expect((enqueuedTasks[1]!.data.ids as number[]).length).toBe(70);

    // Still present until queue worker processes chunks
    const beforeCount = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages")
      .get() as { cnt: number };
    expect(beforeCount.cnt).toBe(150);

    // Execute registered queue handler for each chunk
    const handler = queueHandlers.get(MAILBOX_BATCH_DELETE_TASK);
    expect(handler).toBeDefined();
    for (const task of enqueuedTasks) {
      await handler!(task.data, {
        db: d1.db,
        env,
        attempts: 1,
        isFinalAttempt: false,
      });
    }

    expect(d1.getMaxBoundParams()).toBeLessThanOrEqual(80);
    expect(r2.store.size).toBe(0);
    const afterCount = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages")
      .get() as { cnt: number };
    expect(afterCount.cnt).toBe(0);
  });

  test("executes <=80 messages synchronously even when TASK_QUEUE is bound, and enforces max 1000 IDs", async () => {
    const { sqlite, callApi, enqueuedTasks } = setupHarness({ withQueueService: true });
    const env: Record<string, unknown> = {
      TASK_QUEUE: {
        async send() {},
      },
    };

    const createRes = await callApi(
      "/v1/admin/mailbox/mailboxes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "sync80@rin.example" }),
      },
      env,
    );
    const mbId = ((await createRes.json()) as { item: { id: number } }).item.id;

    // 80 messages -> sync 200
    const ids80 = seedMessages(sqlite, mbId, 80);
    const syncRes = await callApi(
      "/v1/admin/mailbox/messages/batch-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids80 }),
      },
      env,
    );
    expect(syncRes.status).toBe(200);
    expect(await syncRes.json()).toEqual({ ok: true, mode: "sync", deletedCount: 80 });
    expect(enqueuedTasks).toHaveLength(0);

    // 1001 IDs -> 400 validation error
    const tooManyRes = await callApi(
      "/v1/admin/mailbox/messages/batch-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: Array.from({ length: 1001 }, (_, i) => i + 1) }),
      },
      env,
    );
    expect(tooManyRes.status).toBe(400);

    // 1000 IDs -> accepted & queued in 13 chunks (12 * 80 + 40)
    const maxRes = await callApi(
      "/v1/admin/mailbox/messages/batch-delete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: Array.from({ length: 1000 }, (_, i) => i + 1) }),
      },
      env,
    );
    expect(maxRes.status).toBe(202);
    expect(await maxRes.json()).toEqual({
      ok: true,
      mode: "queue",
      queuedCount: 1000,
      deletedCount: 0,
    });
    expect(enqueuedTasks).toHaveLength(13);
    expect((enqueuedTasks[12]!.data.ids as number[]).length).toBe(40);
  });

  test("chunks R2 attachment cleanup <=500 keys when deleting an entire mailbox", async () => {
    const { sqlite, callApi } = setupHarness();
    const r2 = createStrictR2();
    const env: Record<string, unknown> = { MEDIA_BUCKET: r2.bucket };

    const createRes = await callApi(
      "/v1/admin/mailbox/mailboxes",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "bigmb@rin.example" }),
      },
      env,
    );
    const mbId = ((await createRes.json()) as { item: { id: number } }).item.id;

    // 1 message with 550 R2 attachments -> R2 delete chunks [500, 50]
    seedMessages(sqlite, mbId, 1, 550, r2.store);
    expect(r2.store.size).toBe(550);

    const delRes = await callApi(`/v1/admin/mailbox/mailboxes/${mbId}`, { method: "DELETE" }, env);
    expect(delRes.status).toBe(200);
    expect(r2.deleteBatchSizes).toEqual([500, 50]);
    expect(r2.store.size).toBe(0);
  });

  test("chunks cascade deletes when deleting a mailbox with >160 messages (<=80 D1 params) and logs R2 errors", async () => {
    const { sqlite, d1, callApi } = setupHarness();
    const failedChunks: number[] = [];
    const loggedErrors: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      loggedErrors.push(args);
    };
    try {
      const store = new Set<string>();
      let calls = 0;
      const flakyR2: R2BucketLike = {
        async get() {
          return null;
        },
        async put(key: string) {
          store.add(key);
        },
        async delete(keys: string | string[]) {
          calls += 1;
          const list = Array.isArray(keys) ? keys : [keys];
          if (calls === 1) {
            failedChunks.push(list.length);
            throw new Error("R2 transient failure");
          }
          for (const k of list) store.delete(k);
        },
      };
      const env: Record<string, unknown> = { MEDIA_BUCKET: flakyR2 };

      const createRes = await callApi(
        "/v1/admin/mailbox/mailboxes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: "cascade@rin.example" }),
        },
        env,
      );
      const mbId = ((await createRes.json()) as { item: { id: number } }).item.id;

      // 170 messages -> 3 chunks (80 + 80 + 10)
      seedMessages(sqlite, mbId, 170, 1, store);
      d1.resetStats();

      const delRes = await callApi(
        `/v1/admin/mailbox/mailboxes/${mbId}`,
        { method: "DELETE" },
        env,
      );
      expect(delRes.status).toBe(200);
      expect(d1.getMaxBoundParams()).toBeLessThanOrEqual(80);
      expect(failedChunks).toHaveLength(1);
      expect(loggedErrors.length).toBeGreaterThanOrEqual(1);
      expect(String(loggedErrors[0]?.[0])).toContain("Failed to delete");

      const remainingMsgs = sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_messages")
        .get() as { cnt: number };
      const remainingAtts = sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM plugin_mailbox_attachments")
        .get() as { cnt: number };
      expect(remainingMsgs.cnt).toBe(0);
      expect(remainingAtts.cnt).toBe(0);
    } finally {
      console.error = originalError;
    }
  });
});

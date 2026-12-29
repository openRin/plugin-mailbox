import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { createKernel } from "@openrin/plugin-kernel";
import type { EmailHandlerContext, InboundEmailMessage } from "@openrin/plugin-kernel/server";
import { ensureMailboxTables } from "../migrations.ts";
import { decodeRfc2047, normalizeEmailAddress } from "../server/mime-decode.ts";
import { parseInboundEmail } from "../server/mime-parser.ts";
import { createMailboxRoutes } from "../server/routes.ts";
import mailboxServerPlugin from "../server.ts";

function createTestD1(sqlite: Database): RinD1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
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
}

function makeRawEmailMessage(opts: {
  from?: string;
  to: string;
  headers?: Record<string, string>;
  raw: string;
}): InboundEmailMessage & { rejectedReason: string | null } {
  const bytes = new TextEncoder().encode(opts.raw);
  const headers = new Headers(opts.headers ?? {});
  const msg = {
    from: opts.from ?? "sender@example.com",
    to: opts.to,
    headers,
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

function setupPluginHarness() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const db = createTestD1(sqlite);
  const app = new Router<{ Variables: { user?: { role: string } | null } }>();
  const emailHandlers = new Map<string, (ctx: EmailHandlerContext) => Promise<void> | void>();

  let currentUser: { role: string } | null = null;
  app.use("*", async (c, next) => {
    c.set("user", currentUser);
    await next();
  });

  const services = new Map<string, unknown>([
    [
      "db",
      {
        raw: db,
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
        register: (id: string, handler: (ctx: EmailHandlerContext) => Promise<void> | void) => {
          emailHandlers.set(id, handler);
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

  const callApi = (
    path: string,
    init: RequestInit = {},
    role: "admin" | "author" | null = "admin",
  ) => {
    currentUser = role ? { role } : null;
    return app.fetch(new Request(`https://rin.example${path}`, init), {});
  };

  const receiveEmail = async (message: InboundEmailMessage) => {
    for (const handler of emailHandlers.values()) {
      await handler({ db, env: {}, message, execCtx: {} });
    }
  };

  return { callApi, receiveEmail };
}

describe("@openrin/plugin-mailbox", () => {
  test("normalizes addresses, decodes RFC-2047 headers, and parses multipart MIME safely", async () => {
    expect(normalizeEmailAddress("Alice <Alice@Example.COM>")).toBe("alice@example.com");
    expect(normalizeEmailAddress("invalid-email")).toBe("");
    expect(decodeRfc2047("=?UTF-8?B?5L2g5aW95LiW55WM?=")).toBe("你好世界");

    const multipartRaw = [
      'From: "=?UTF-8?B?5byg5LiJ?=" <zhang@example.com>',
      "To: Contact <contact@rin.example>",
      "Subject: =?UTF-8?B?5rWL6K+V6YKu5Lu2?=",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Hello =E4=B8=96=E7=95=8C",
      "--inner",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Hello <b>World</b></p><script>alert(1)</script><img src="x" onerror="alert(2)">',
      "--inner--",
      "--outer",
      'Content-Type: application/pdf; name="invoice.pdf"',
      'Content-Disposition: attachment; filename="invoice.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0xLjQK",
      "--outer--",
    ].join("\r\n");

    const msg = makeRawEmailMessage({
      from: "zhang@example.com",
      to: "Contact <contact@rin.example>",
      headers: {
        from: '"=?UTF-8?B?5byg5LiJ?=" <zhang@example.com>',
        subject: "=?UTF-8?B?5rWL6K+V6YKu5Lu2?=",
        "message-id": "<msg-1@example.com>",
      },
      raw: multipartRaw,
    });

    const parsed = await parseInboundEmail(msg);
    expect(parsed.fromName).toBe("张三");
    expect(parsed.fromAddress).toBe("zhang@example.com");
    expect(parsed.toAddress).toBe("contact@rin.example");
    expect(parsed.subject).toBe("测试邮件");
    expect(parsed.textBody).toBe("Hello 世界");
    expect(parsed.htmlBody).toContain("<p>Hello <b>World</b></p>");
    expect(parsed.htmlBody).not.toContain("<script>");
    expect(parsed.htmlBody).not.toContain("onerror");
    expect(parsed.attachments).toMatchObject([
      {
        filename: "invoice.pdf",
        contentType: "application/pdf",
        size: 9,
        disposition: "attachment",
      },
    ]);
    expect(new TextDecoder().decode(parsed.attachments[0]!.bytes)).toBe("%PDF-1.4\n");
  });

  test("rejects inbound email without enabled mailbox, enforces admin-only API, and supports 2-panel workflow", async () => {
    const { callApi, receiveEmail } = setupPluginHarness();

    // 1. Auth guard: 401 when unauthenticated, 403 for non-admin
    expect((await callApi("/v1/admin/mailbox/mailboxes", {}, null)).status).toBe(401);
    expect((await callApi("/v1/admin/mailbox/mailboxes", {}, "author")).status).toBe(403);

    // 2. No mailbox exists yet -> incoming email is rejected
    const rejectedMsg = makeRawEmailMessage({
      to: "contact@rin.example",
      headers: { subject: "Should reject" },
      raw: "Subject: Should reject\r\n\r\nHi",
    });
    await receiveEmail(rejectedMsg);
    expect(rejectedMsg.rejectedReason).toBe("Mailbox does not exist or is disabled");

    // 3. Create mailbox as admin
    const createRes = await callApi("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "Contact@Rin.Example", label: "Main Inbox" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { item: { id: number; address: string } };
    expect(created.item.address).toBe("contact@rin.example");

    // 4. Receive inbound email for enabled mailbox
    const acceptedMsg = makeRawEmailMessage({
      from: "alice@sender.test",
      to: "Rin <contact@rin.example>",
      headers: { subject: "Welcome to Rin", "message-id": "<w1@sender.test>" },
      raw: "Subject: Welcome to Rin\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello from Cloudflare!",
    });
    await receiveEmail(acceptedMsg);
    expect(acceptedMsg.rejectedReason).toBeNull();

    // 5. Mailbox list shows unreadCount = 1
    const listRes = await callApi("/v1/admin/mailbox/mailboxes");
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; unreadCount: number; totalCount: number }>;
    };
    expect(listJson.items[0]?.unreadCount).toBe(1);
    expect(listJson.items[0]?.totalCount).toBe(1);

    // 6. Message list + search + detail auto-mark-read
    const msgsRes = await callApi(
      `/v1/admin/mailbox/mailboxes/${created.item.id}/messages?q=Cloudflare`,
    );
    const msgsJson = (await msgsRes.json()) as {
      total: number;
      items: Array<{ id: number; isRead: boolean; subject: string }>;
    };
    expect(msgsJson.total).toBe(1);
    expect(msgsJson.items[0]?.isRead).toBe(false);

    const detailRes = await callApi(`/v1/admin/mailbox/messages/${msgsJson.items[0]!.id}`);
    const detailJson = (await detailRes.json()) as {
      item: { isRead: boolean; textBody: string };
    };
    expect(detailJson.item.isRead).toBe(true);
    expect(detailJson.item.textBody).toBe("Hello from Cloudflare!");

    // 7. Pausing mailbox rejects new incoming mail
    await callApi(`/v1/admin/mailbox/mailboxes/${created.item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    const pausedMsg = makeRawEmailMessage({
      to: "contact@rin.example",
      raw: "Subject: Paused\r\n\r\nNo",
    });
    await receiveEmail(pausedMsg);
    expect(pausedMsg.rejectedReason).toBe("Mailbox does not exist or is disabled");

    // 8. Deleting mailbox removes messages cleanly
    const delRes = await callApi(`/v1/admin/mailbox/mailboxes/${created.item.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
  });

  test("supports custom mailbox icons/colors, v1->v3 DB upgrade, and routing diagnostics", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    // Simulate a v1 database without icon/color/meta/attachments
    sqlite.exec(`
      CREATE TABLE plugin_mailbox_mailboxes (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        address TEXT NOT NULL UNIQUE,
        label TEXT DEFAULT '' NOT NULL,
        enabled INTEGER DEFAULT 1 NOT NULL,
        created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
        updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
      );
      CREATE TABLE plugin_mailbox_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        mailbox_id INTEGER NOT NULL REFERENCES plugin_mailbox_mailboxes(id) ON DELETE CASCADE,
        message_id TEXT DEFAULT '' NOT NULL,
        from_address TEXT NOT NULL,
        from_name TEXT DEFAULT '' NOT NULL,
        to_address TEXT NOT NULL,
        cc_json TEXT DEFAULT '[]' NOT NULL,
        reply_to TEXT DEFAULT '' NOT NULL,
        subject TEXT DEFAULT '' NOT NULL,
        snippet TEXT DEFAULT '' NOT NULL,
        text_body TEXT DEFAULT '' NOT NULL,
        html_body TEXT DEFAULT '' NOT NULL,
        headers_json TEXT DEFAULT '{}' NOT NULL,
        attachments_json TEXT DEFAULT '[]' NOT NULL,
        raw_size INTEGER DEFAULT 0 NOT NULL,
        is_read INTEGER DEFAULT 0 NOT NULL,
        received_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
      );
      INSERT INTO plugin_mailbox_mailboxes (address, label, enabled) VALUES ('legacy@xeu.life', 'Legacy', 1);
    `);

    const db = createTestD1(sqlite);
    await ensureMailboxTables(db);

    let dohRecords = ["mail.other.com"];
    let cfRules: Array<{ enabled: boolean; actions: Array<{ type: string; value: string[] }> }> =
      [];
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) {
        return new Response(
          JSON.stringify({ Answer: dohRecords.map((r) => ({ type: 15, data: `10 ${r}.` })) }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/zones?name=")) {
        return new Response(JSON.stringify({ success: true, result: [{ id: "zone-1" }] }), {
          status: 200,
        });
      }
      if (url.endsWith("/email/routing")) {
        return new Response(JSON.stringify({ success: true, result: { enabled: true } }), {
          status: 200,
        });
      }
      if (url.endsWith("/email/routing/rules")) {
        return new Response(JSON.stringify({ success: true, result: cfRules }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const app = new Router<{ Variables: { user?: { role: string } | null } }>();
    app.use("*", async (c, next) => {
      c.set("user", { role: "admin" });
      await next();
    });
    app.route("/v1/admin/mailbox", createMailboxRoutes(() => db, { fetchFn: mockFetch }) as never);

    // 1. Legacy mailbox upgraded with empty icon/color
    const listRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/mailboxes"),
      {},
    );
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; icon: string; color: string }>;
    };
    expect(listJson.items[0]?.icon).toBe("");
    expect(listJson.items[0]?.color).toBe("");

    // 2. Create with custom icon/color, reject invalid icon
    const badRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/mailboxes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "bad@xeu.life", icon: "not-an-icon" }),
      }),
      {},
    );
    expect(badRes.status).toBe(400);

    const customRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/mailboxes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "vip@xeu.life", icon: "star", color: "amber" }),
      }),
      {},
    );
    expect(customRes.status).toBe(201);
    const customJson = (await customRes.json()) as {
      item: { id: number; icon: string; color: string };
    };
    expect(customJson.item.icon).toBe("star");
    expect(customJson.item.color).toBe("amber");

    // 3. Diagnostics: mx_missing when non-Cloudflare MX
    let diag = (await (
      await app.fetch(new Request("https://rin.example/v1/admin/mailbox/routing-status"), {})
    ).json()) as { state: string; workerTargets: string[] };
    expect(diag.state).toBe("mx_missing");

    // 4. Diagnostics: no_worker_rule when CF_API_TOKEN present & no worker rules
    dohRecords = ["route1.mx.cloudflare.net"];
    diag = (await (
      await app.fetch(new Request("https://rin.example/v1/admin/mailbox/routing-status"), {
        CF_API_TOKEN: "tok",
      })
    ).json()) as { state: string; workerTargets: string[] };
    expect(diag.state).toBe("no_worker_rule");

    // 5. Diagnostics: unverified when MX is Cloudflare & worker rule exists, but 0 inbound emails received
    cfRules = [{ enabled: true, actions: [{ type: "worker", value: ["rin-next"] }] }];
    diag = (await (
      await app.fetch(new Request("https://rin.example/v1/admin/mailbox/routing-status"), {
        CF_API_TOKEN: "tok",
      })
    ).json()) as { state: string; workerTargets: string[] };
    expect(diag.state).toBe("unverified");
    expect(diag.workerTargets).toEqual(["rin-next"]);

    // 6. Diagnostics: connected after inbound email telemetry is recorded
    await db
      .prepare(
        "INSERT INTO plugin_mailbox_meta (key, value) VALUES ('total_inbound_count', '1'), ('last_inbound_at', '2026-12-17T16:00:00Z'), ('last_inbound_status', 'accepted')",
      )
      .run();
    diag = (await (
      await app.fetch(new Request("https://rin.example/v1/admin/mailbox/routing-status"), {
        CF_API_TOKEN: "tok",
      })
    ).json()) as { state: string; workerTargets: string[] };
    expect(diag.state).toBe("connected");

    // 7. Diagnostics: no_enabled_mailbox when all paused
    await app.fetch(
      new Request(`https://rin.example/v1/admin/mailbox/mailboxes/${listJson.items[0]!.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      }),
      {},
    );
    await app.fetch(
      new Request(`https://rin.example/v1/admin/mailbox/mailboxes/${customJson.item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      }),
      {},
    );
    diag = (await (
      await app.fetch(new Request("https://rin.example/v1/admin/mailbox/routing-status"), {})
    ).json()) as { state: string; workerTargets: string[] };
    expect(diag.state).toBe("no_enabled_mailbox");
  });

  test("stores, serves, previews, and cleans up D1 & R2 attachments including inline cid images", async () => {
    const { callApi, receiveEmail } = setupPluginHarness();
    await callApi("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "att@rin.example" }),
    });

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngBase64 = btoa(String.fromCharCode(...pngBytes));
    const rawEmail = [
      "From: Sender <sender@example.com>",
      "To: att@rin.example",
      "Subject: Attachments & Inline Image",
      'Content-Type: multipart/mixed; boundary="mix"',
      "",
      "--mix",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>See inline: <img src="cid:logo-1" /></p>',
      "--mix",
      'Content-Type: image/png; name="logo.png"',
      'Content-Disposition: inline; filename="logo.png"',
      "Content-ID: <logo-1>",
      "Content-Transfer-Encoding: base64",
      "",
      pngBase64,
      "--mix",
      "Content-Type: application/pdf",
      "Content-Disposition: attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0xLjQK",
      "--mix--",
    ].join("\r\n");

    await receiveEmail(
      makeRawEmailMessage({
        to: "att@rin.example",
        headers: { subject: "Attachments & Inline Image" },
        raw: rawEmail,
      }),
    );

    // Routing telemetry records accepted inbound email
    const mbListJson = (await (await callApi("/v1/admin/mailbox/mailboxes")).json()) as {
      items: Array<{ id: number }>;
      telemetry: { hasReceivedAny: boolean; lastInboundStatus: string };
    };
    expect(mbListJson.telemetry.hasReceivedAny).toBe(true);
    expect(mbListJson.telemetry.lastInboundStatus).toBe("accepted");

    const mbId = mbListJson.items[0]!.id;
    const msgsRes = await callApi(`/v1/admin/mailbox/mailboxes/${mbId}/messages`);
    const msgId = ((await msgsRes.json()) as { items: Array<{ id: number }> }).items[0]!.id;

    const detailRes = await callApi(`/v1/admin/mailbox/messages/${msgId}`);
    const detailJson = (await detailRes.json()) as {
      item: {
        htmlBody: string;
        attachments: Array<{
          id: number;
          filename: string;
          contentType: string;
          contentId?: string;
          disposition: string;
          downloadable: boolean;
          isImage: boolean;
        }>;
      };
    };
    expect(detailJson.item.htmlBody).toContain('src="cid:logo-1"');
    expect(detailJson.item.attachments).toHaveLength(2);
    const [imgAtt, pdfAtt] = detailJson.item.attachments;
    expect(imgAtt!.isImage).toBe(true);
    expect(imgAtt!.downloadable).toBe(true);
    expect(imgAtt!.contentId).toBe("logo-1");
    expect(imgAtt!.disposition).toBe("inline");
    expect(pdfAtt!.filename).toBe("测试.pdf");
    expect(pdfAtt!.isImage).toBe(false);
    expect(pdfAtt!.downloadable).toBe(true);

    // Inline image endpoint
    const inlineRes = await callApi(
      `/v1/admin/mailbox/messages/${msgId}/attachments/${imgAtt!.id}?inline=1`,
    );
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("Content-Type")).toBe("image/png");
    expect(inlineRes.headers.get("Content-Disposition")?.startsWith("inline;")).toBe(true);
    expect(inlineRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(inlineRes.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await inlineRes.arrayBuffer())).toEqual(pngBytes);

    // Download PDF endpoint
    const dlRes = await callApi(
      `/v1/admin/mailbox/messages/${msgId}/attachments/${pdfAtt!.id}?download=1`,
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("Content-Disposition")).toContain(
      "filename*=UTF-8''%E6%B5%8B%E8%AF%95.pdf",
    );
    expect(await dlRes.text()).toBe("%PDF-1.4\n");
  });

  test("prefers From header over SMTP envelope VERP bounce address", async () => {
    const sesMsg = makeRawEmailMessage({
      from: "010101a284d424ef-715cd748-d45a-4d2f-8352-42797612b4e7-000000@us-west-2.amazonses.com",
      to: "i@xeu.life",
      headers: {
        from: "npm <support@npmjs.com>",
        subject: "Successfully published @openrin/ui@1.0.1-alpha8",
      },
      raw: "Subject: Published\r\n\r\nHi xeu!",
    });

    const parsed = await parseInboundEmail(sesMsg);
    expect(parsed.fromName).toBe("npm");
    expect(parsed.fromAddress).toBe("support@npmjs.com");
  });

  test("batch deletes multiple messages and cascades attachments", async () => {
    const { callApi, receiveEmail } = setupPluginHarness();
    await callApi("/v1/admin/mailbox/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "batch@rin.example" }),
    });

    for (const subj of ["Msg 1", "Msg 2", "Msg 3"]) {
      await receiveEmail(
        makeRawEmailMessage({
          to: "batch@rin.example",
          headers: { subject: subj },
          raw: `Subject: ${subj}\r\n\r\nBody`,
        }),
      );
    }

    const listRes = await callApi("/v1/admin/mailbox/mailboxes");
    const mbId = ((await listRes.json()) as { items: Array<{ id: number }> }).items[0]!.id;
    const msgsRes = await callApi(`/v1/admin/mailbox/mailboxes/${mbId}/messages`);
    const msgs = ((await msgsRes.json()) as { items: Array<{ id: number }> }).items;
    expect(msgs).toHaveLength(3);

    // Reject empty array
    const emptyRes = await callApi("/v1/admin/mailbox/messages/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [] }),
    });
    expect(emptyRes.status).toBe(400);

    // Batch delete first two
    const delRes = await callApi("/v1/admin/mailbox/messages/batch-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [msgs[0]!.id, msgs[1]!.id] }),
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { ok: boolean; deletedCount: number };
    expect(delJson.deletedCount).toBe(2);

    const remainingRes = await callApi(`/v1/admin/mailbox/mailboxes/${mbId}/messages`);
    const remaining = ((await remainingRes.json()) as { items: Array<{ id: number }> }).items;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(msgs[2]!.id);
  });

  test("registers plugin_mailbox_* ignore provenance rule via optional cache service and disposes cleanly", () => {
    const registered: Array<{
      tablePrefix?: string;
      ignore?: boolean;
      privateFallback?: boolean;
    }> = [];
    let disposed = 0;
    const childDisposers: Array<() => void> = [];
    const parentDisposers: Array<() => void> = [];
    const services: Record<string, unknown> = {
      db: { raw: {} },
      router: { route: () => () => {} },
      email: { register: () => () => {} },
      cache: {
        registerTableProvenance: (rule: {
          tablePrefix?: string;
          ignore?: boolean;
          privateFallback?: boolean;
        }) => {
          registered.push(rule);
          return () => {
            disposed += 1;
          };
        },
      },
    };
    const fakeCtx = {
      require: (name: string) => services[name],
      service: (name: string) => services[name],
      onDispose: (fn: () => void) => {
        parentDisposers.push(fn);
      },
      inject: (deps: string[], fn: (childCtx: unknown) => void) => {
        if (deps.every((d) => d in services)) {
          fn({
            require: (name: string) => services[name],
            onDispose: (d: () => void) => {
              childDisposers.push(d);
            },
          });
        }
      },
    };

    mailboxServerPlugin.apply(fakeCtx as never, {} as never);
    expect(registered).toEqual([
      { tablePrefix: "plugin_mailbox_", ignore: true, privateFallback: true },
    ]);
    expect(disposed).toBe(0);
    for (const d of childDisposers) d();
    expect(disposed).toBe(1);
  });

  test("GET /messages/:id serves message read-only when D1 write quota prevents mark-read", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const db = createTestD1(sqlite);
    const { ensureMailboxTables } = await import("../migrations.ts");
    await ensureMailboxTables(db);
    await db
      .prepare(
        "INSERT INTO plugin_mailbox_mailboxes (address, label, enabled, created_at, updated_at) VALUES ('ro@rin.example', 'RO', 1, '2026-12-22T00:00:00Z', '2026-12-22T00:00:00Z')",
      )
      .run();
    const mbRow = await db
      .prepare("SELECT id FROM plugin_mailbox_mailboxes WHERE address = 'ro@rin.example' LIMIT 1")
      .first<{ id: number }>();
    await db
      .prepare(
        "INSERT INTO plugin_mailbox_messages (mailbox_id, message_id, from_address, from_name, to_address, cc_json, reply_to, subject, snippet, text_body, html_body, headers_json, attachments_json, raw_size, is_read, received_at) VALUES (?, 'm1', 'a@example.com', 'Alice', 'ro@rin.example', '[]', '', 'Readonly check', 'Still readable!', 'Still readable!', '<p>Still readable!</p>', '{}', '[]', 100, 0, '2026-12-22T00:00:00Z')",
      )
      .bind(mbRow!.id)
      .run();
    const msgRow = await db
      .prepare("SELECT id FROM plugin_mailbox_messages WHERE message_id = 'm1' LIMIT 1")
      .first<{ id: number }>();
    const msgId = msgRow!.id;

    const readOnlyDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isUpdate = /^\s*UPDATE\b/i.test(sql);
        const wrap = (stmt: unknown): unknown => {
          const s = stmt as {
            bind: (...args: unknown[]) => unknown;
            first: () => Promise<unknown>;
            all: () => Promise<unknown>;
            run: () => Promise<unknown>;
          };
          return {
            _raw: s,
            _isUpdate: isUpdate,
            bind: (...args: unknown[]) => wrap(s.bind(...args)),
            first: () => s.first(),
            all: () => s.all(),
            run: () => {
              if (isUpdate) throw new Error("D1_ERROR: daily row write limit exceeded");
              return s.run();
            },
          };
        };
        return wrap(inner);
      },
      async batch(stmts: Array<{ _raw: unknown; _isUpdate?: boolean }>) {
        if (stmts.some((s) => s._isUpdate)) {
          throw new Error("D1_ERROR: daily row write limit exceeded");
        }
        return db.batch(stmts.map((s) => s._raw) as never);
      },
    };

    const { Router } = await import("@openrin/contracts");
    const { createMailboxRoutes } = await import("../server/routes.ts");
    const app = new Router();
    app.use("*", async (c, next) => {
      (c as unknown as { set: (k: string, v: unknown) => void }).set("user", {
        id: 1,
        role: "admin",
      });
      await next();
    });
    app.route("/v1/admin/mailbox", createMailboxRoutes(() => readOnlyDb as never) as never);

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const res = await app.fetch(
        new Request(`https://rin.example/v1/admin/mailbox/messages/${msgId}`),
        {},
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      const json = (await res.json()) as {
        item: { subject: string; textBody: string; isRead: boolean };
        readMarkSkipped?: boolean;
      };
      expect(json.item.subject).toBe("Readonly check");
      expect(json.item.textBody).toContain("Still readable!");
      expect(json.item.isRead).toBe(false);
      expect(json.readMarkSkipped).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  test("all GET routes return empty/default/404 with 0 DDL/PRAGMA on cold read-only D1", async () => {
    const sqlite = new Database(":memory:");
    const recordedSql: string[] = [];
    const coldReadOnlyDb = {
      prepare(sql: string) {
        const recordAndRejectIfWrite = () => {
          recordedSql.push(sql);
          if (/^\s*(?:CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE)\b/i.test(sql)) {
            throw new Error(`Unexpected write/DDL on cold read-only D1: ${sql}`);
          }
        };
        const wrap = (args: unknown[] = []): unknown => ({
          _sql: sql,
          _args: args,
          bind: (...nextArgs: unknown[]) => wrap(nextArgs),
          async first() {
            recordAndRejectIfWrite();
            return (sqlite.prepare(sql).get(...(args as never[])) as unknown) ?? null;
          },
          async all() {
            recordAndRejectIfWrite();
            return { results: sqlite.prepare(sql).all(...(args as never[])), success: true };
          },
          async run() {
            recordAndRejectIfWrite();
            return { success: true };
          },
        });
        return wrap();
      },
      async batch(stmts: Array<{ _sql: string; all: () => Promise<unknown> }>) {
        const out = [];
        for (const s of stmts) {
          out.push(await s.all());
        }
        return out;
      },
    } as unknown as RinD1Database;

    const fetchFn = (async () =>
      new Response(JSON.stringify({ Answer: [] }), { status: 200 })) as unknown as typeof fetch;
    const app = new Router<{ Variables: { user?: { role: string } | null } }>();
    app.use("*", async (c, next) => {
      c.set("user", { role: "admin" });
      await next();
    });
    app.route("/v1/admin/mailbox", createMailboxRoutes(() => coldReadOnlyDb, { fetchFn }) as never);

    const ddlSql = () =>
      recordedSql.filter((sql) => /^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(sql));

    // 1. GET /mailboxes
    const mbRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/mailboxes"),
      {},
    );
    expect(mbRes.status).toBe(200);
    const mbJson = (await mbRes.json()) as {
      items: unknown[];
      telemetry: { hasReceivedAny: boolean; totalInboundCount: number };
    };
    expect(mbJson.items).toEqual([]);
    expect(mbJson.telemetry.hasReceivedAny).toBe(false);
    expect(mbJson.telemetry.totalInboundCount).toBe(0);

    // 2. GET /routing-status (localhost -> no external DNS/API dependency)
    const routingRes = await app.fetch(
      new Request("http://localhost/v1/admin/mailbox/routing-status"),
      {},
    );
    expect(routingRes.status).toBe(200);
    const routingJson = (await routingRes.json()) as {
      state: string;
      domains: unknown[];
      enabledMailboxCount: number;
      totalMailboxCount: number;
      telemetry: { hasReceivedAny: boolean; totalInboundCount: number };
    };
    expect(routingJson.state).toBe("unverified");
    expect(routingJson.domains).toEqual([]);
    expect(routingJson.enabledMailboxCount).toBe(0);
    expect(routingJson.totalMailboxCount).toBe(0);
    expect(routingJson.telemetry.hasReceivedAny).toBe(false);
    expect(routingJson.telemetry.totalInboundCount).toBe(0);

    // 3. GET /mailboxes/:id/messages
    const msgsRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/mailboxes/1/messages"),
      {},
    );
    expect(msgsRes.status).toBe(200);
    const msgsJson = (await msgsRes.json()) as { items: unknown[]; total: number };
    expect(msgsJson).toEqual({ items: [], total: 0 });

    // 4. GET /messages/:id (default markRead and markRead=0)
    const detailRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/messages/1"),
      {},
    );
    expect(detailRes.status).toBe(404);
    expect(detailRes.headers.get("X-Rin-Degraded")).toBeNull();

    const peekRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/messages/1?markRead=0"),
      {},
    );
    expect(peekRes.status).toBe(404);

    // 5. GET /messages/:id/attachments/:attId
    const attRes = await app.fetch(
      new Request("https://rin.example/v1/admin/mailbox/messages/1/attachments/1"),
      {},
    );
    expect(attRes.status).toBe(404);

    expect(recordedSql.length).toBeGreaterThan(0);
    expect(ddlSql()).toEqual([]);
  });

  test("GET /messages/:id returns 404 without X-Rin-Degraded when cold D1 rejects write before missing-schema error", async () => {
    const sqlite = new Database(":memory:");
    const recordedSql: string[] = [];
    const coldBatchReadonlyDb = {
      prepare(sql: string) {
        const isUpdate = /^\s*UPDATE\b/i.test(sql);
        const wrap = (args: unknown[] = []): unknown => ({
          _sql: sql,
          _isUpdate: isUpdate,
          bind: (...nextArgs: unknown[]) => wrap(nextArgs),
          async first() {
            recordedSql.push(sql);
            return (sqlite.prepare(sql).get(...(args as never[])) as unknown) ?? null;
          },
          async all() {
            recordedSql.push(sql);
            return { results: sqlite.prepare(sql).all(...(args as never[])), success: true };
          },
          async run() {
            recordedSql.push(sql);
            return { success: true };
          },
        });
        return wrap();
      },
      async batch(
        stmts: Array<{ _sql: string; _isUpdate?: boolean; all: () => Promise<unknown> }>,
      ) {
        if (stmts.some((s) => s._isUpdate)) {
          throw new Error("SQLITE_READONLY: attempt to write a readonly database");
        }
        const out = [];
        for (const s of stmts) out.push(await s.all());
        return out;
      },
    } as unknown as RinD1Database;

    const app = new Router<{ Variables: { user?: { role: string } | null } }>();
    app.use("*", async (c, next) => {
      c.set("user", { role: "admin" });
      await next();
    });
    app.route("/v1/admin/mailbox", createMailboxRoutes(() => coldBatchReadonlyDb) as never);

    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const res = await app.fetch(
        new Request("https://rin.example/v1/admin/mailbox/messages/1"),
        {},
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("X-Rin-Degraded")).toBeNull();
      expect(recordedSql.filter((sql) => /^\s*(?:CREATE|ALTER|DROP|PRAGMA)\b/i.test(sql))).toEqual(
        [],
      );
    } finally {
      console.warn = origWarn;
    }
  });

  test("write routes return 503 with X-Rin-Degraded and X-Rin-Skip-D1-Bookmark on D1 quota/read-only errors", async () => {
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

    const app = new Router<{ Variables: { user?: { role: string } | null } }>();
    app.use("*", async (c, next) => {
      c.set("user", { role: "admin" });
      await next();
    });
    app.route("/v1/admin/mailbox", createMailboxRoutes(() => quotaDb) as never);

    const requests = [
      new Request("https://rin.example/v1/admin/mailbox/mailboxes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "new@example.com" }),
      }),
      new Request("https://rin.example/v1/admin/mailbox/mailboxes/1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Updated" }),
      }),
      new Request("https://rin.example/v1/admin/mailbox/mailboxes/1", {
        method: "DELETE",
      }),
      new Request("https://rin.example/v1/admin/mailbox/mailboxes/1/mark-all-read", {
        method: "POST",
      }),
      new Request("https://rin.example/v1/admin/mailbox/messages/1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isRead: true }),
      }),
      new Request("https://rin.example/v1/admin/mailbox/messages/batch-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [1, 2] }),
      }),
      new Request("https://rin.example/v1/admin/mailbox/messages/1", {
        method: "DELETE",
      }),
    ];

    for (const req of requests) {
      const res = await app.fetch(req, {});
      expect(res.status, `${req.method} ${req.url}`).toBe(503);
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      expect(res.headers.get("X-Rin-Skip-D1-Bookmark")).toBe("1");
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("SERVICE_UNAVAILABLE");
    }
  });
});

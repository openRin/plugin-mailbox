import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { createKernel } from "@openrin/plugin-kernel";
import type {
  EmailHandlerContext,
  InboundEmailMessage,
} from "@openrin/plugin-kernel/server";
import { decodeRfc2047, normalizeEmailAddress } from "../mime-decode.ts";
import { parseInboundEmail } from "../mime-parser.ts";
import mailboxServerPlugin from "../server.ts";

function createTestD1(sqlite: Database): RinD1Database {
  return {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args: unknown[]) {
          return {
            async first<T = Record<string, unknown>>() {
              return (stmt.get(...(args as never[])) as T | undefined) ?? null;
            },
            async all<T = Record<string, unknown>>() {
              return { results: stmt.all(...(args as never[])) as T[], success: true };
            },
            async run() {
              stmt.run(...(args as never[]));
              return { success: true };
            },
          };
        },
        async first<T = Record<string, unknown>>() {
          return (stmt.get() as T | undefined) ?? null;
        },
        async all<T = Record<string, unknown>>() {
          return { results: stmt.all() as T[], success: true };
        },
        async run() {
          stmt.run();
          return { success: true };
        },
      };
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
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

  const callApi = (path: string, init: RequestInit = {}, role: "admin" | "author" | null = "admin") => {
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
    expect(parsed.attachments).toEqual([
      { filename: "invoice.pdf", contentType: "application/pdf", size: 9 },
    ]);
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
    expect(createRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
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
    const msgsRes = await callApi(`/v1/admin/mailbox/mailboxes/${created.item.id}/messages?q=Cloudflare`);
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
});

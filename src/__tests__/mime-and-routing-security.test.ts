import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import { ensureMailboxTables } from "../migrations.ts";
import { isSafeInlineContentType } from "../server/attachment-helpers.ts";
import { buildEmailSnippet, MAX_MIME_PARTS, parseInboundEmail } from "../server/mime-parser.ts";
import { checkEmailRoutingStatus } from "../server/routing-check.ts";

function makeRawEmailMessage(
  raw: string,
  headers: Record<string, string> = {},
): InboundEmailMessage {
  const bytes = new TextEncoder().encode(raw);
  return {
    from: "sender@example.com",
    to: "inbox@rin.example",
    headers: new Headers(headers),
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

function createTrackedResponse(
  body: string,
  init: ResponseInit,
): { response: Response; wasCancelled: () => boolean } {
  let cancelled = false;
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(bytes);
      ctrl.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, init),
    wasCancelled: () => cancelled,
  };
}

describe("MIME parser security hardening", () => {
  test("fails closed when sanitizeRenderedHtml throws (never falls back to regex sanitizer)", async () => {
    const originalRewriter = (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter;
    (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter = class BrokenRewriter {
      onDocument() {
        throw new Error("HTMLRewriter unavailable");
      }
    };
    try {
      const rawHtmlOnly = [
        "Content-Type: text/html; charset=utf-8",
        "",
        '<p>Safe?</p><script>alert(1)</script><img src="x" onerror="alert(2)">',
      ].join("\r\n");

      const parsedHtmlOnly = await parseInboundEmail(makeRawEmailMessage(rawHtmlOnly));
      expect(parsedHtmlOnly.htmlBody).toBe("");
      expect(parsedHtmlOnly.snippet).toBe("");

      const rawMultipart = [
        'Content-Type: multipart/alternative; boundary="b"',
        "",
        "--b",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Plain fallback",
        "--b",
        "Content-Type: text/html; charset=utf-8",
        "",
        "<svg onload=alert(1)></svg><p>HTML</p>",
        "--b--",
      ].join("\r\n");

      const parsedMultipart = await parseInboundEmail(makeRawEmailMessage(rawMultipart));
      expect(parsedMultipart.htmlBody).toBe("");
      expect(parsedMultipart.textBody).toBe("Plain fallback");
      expect(parsedMultipart.snippet).toBe("Plain fallback");
    } finally {
      (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter = originalRewriter;
    }
  });

  test("preserves validated cid: inline image src references while blocking XSS", async () => {
    const html = [
      '<p>Logo: <img src="cid:logo-1" alt="Logo" onerror="alert(1)"></p>',
      '<p>Outlook: <img src="CID:image001.png@01D8ABCD.12345678"></p>',
      '<p>Dup: <img src="cid:logo-1"></p>',
      '<p>Bad scheme: <img src="cid:javascript:alert(1)"></p>',
      '<p>Bad chars: <img src="cid:bad/path?x=1"></p>',
      '<p>Bad tag: <a href="cid:logo-1">link</a></p>',
      '<p>Bad img js: <img src="javascript:alert(2)"></p>',
      "<script>var x = '<img src=\"cid:in-script\">';</script>",
    ].join("\n");

    const parsed = await parseInboundEmail(
      makeRawEmailMessage(`Content-Type: text/html; charset=utf-8\r\n\r\n${html}`),
    );

    expect(parsed.htmlBody).toContain('src="cid:logo-1"');
    expect(parsed.htmlBody).toContain('src="cid:image001.png@01D8ABCD.12345678"');
    expect(parsed.htmlBody).not.toContain("cid-placeholder.invalid");
    expect(parsed.htmlBody).not.toContain("onerror");
    expect(parsed.htmlBody).not.toContain("javascript:");
    expect(parsed.htmlBody).not.toContain("cid:bad/path");
    expect(parsed.htmlBody).not.toContain('href="cid:logo-1"');
    expect(parsed.htmlBody).not.toContain("<script");
    expect(parsed.htmlBody).not.toContain("cid:in-script");
  });

  test("caps total walked MIME parts at MAX_MIME_PARTS (128)", async () => {
    const totalChildren = MAX_MIME_PARTS + 80;
    const chunks = ['Content-Type: multipart/mixed; boundary="many"', ""];
    for (let i = 0; i < totalChildren; i += 1) {
      chunks.push("--many", "Content-Type: text/plain; charset=utf-8", "", `part-${i}`);
    }
    chunks.push("--many--");

    const parsed = await parseInboundEmail(makeRawEmailMessage(chunks.join("\r\n")));
    const parts = parsed.textBody ? parsed.textBody.split("\n\n") : [];
    // Root multipart entity counts as 1, so at most MAX_MIME_PARTS - 1 leaf parts are parsed.
    expect(parts.length).toBe(MAX_MIME_PARTS - 1);
    expect(parts[0]).toBe("part-0");
    expect(parts[parts.length - 1]).toBe(`part-${MAX_MIME_PARTS - 2}`);
  });

  test("strips HTML/script/style in linear time without backtracking on pathological input", () => {
    const malicious = [
      `<div>Before</div>${"<script ".repeat(10_000)}`,
      `<div>Before</div><script>${"x".repeat(50_000)}`,
      `<div>Before</div><style>${"a{color:red}".repeat(5_000)}`,
      `<div>Before</div>${"<a>".repeat(20_000)}`,
      `<div>Before</div><script></scriptx>${"a".repeat(20_000)}`,
    ];

    for (const sample of malicious) {
      const started = performance.now();
      const snippet = buildEmailSnippet("", sample);
      const elapsed = performance.now() - started;
      expect(snippet).toBe("Before");
      expect(elapsed).toBeLessThan(100);
    }

    // Unicode characters whose lowercase expands (Turkish dotted capital I) must not skew tag stripping
    expect(
      buildEmailSnippet(
        "",
        "İstanbul <SCRIPT>alert(1)</SCRIPT > <STYLE>.a{}</STYLE> <styles>ok</styles>",
      ),
    ).toBe("İstanbul ok");
  });
});

describe("routing-check hardening", () => {
  test("encodes zoneId and cancels unused response bodies on !res.ok branches", async () => {
    const sqlite = new Database(":memory:");
    const db = createTestD1(sqlite);
    await ensureMailboxTables(db);

    const weirdZoneId = "zone/123?foo=bar#baz";
    const seenUrls: string[] = [];
    const trackedBodies: Array<{ label: string; wasCancelled: () => boolean }> = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);

      if (url.includes("cloudflare-dns.com")) {
        const t = createTrackedResponse("rate limited", { status: 429 });
        trackedBodies.push({ label: "doh", wasCancelled: t.wasCancelled });
        return t.response;
      }
      if (url.includes("/zones?name=")) {
        const t = createTrackedResponse("unauthorized", { status: 401 });
        trackedBodies.push({ label: "zones", wasCancelled: t.wasCancelled });
        return t.response;
      }
      if (url.endsWith("/email/routing")) {
        const t = createTrackedResponse("forbidden", { status: 403 });
        trackedBodies.push({ label: "settings", wasCancelled: t.wasCancelled });
        return t.response;
      }
      if (url.endsWith("/email/routing/rules")) {
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ enabled: true, actions: [{ type: "worker", value: ["rin-worker"] }] }],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const status = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok", CF_ZONE_ID: weirdZoneId },
      ["rin.example"],
      { total: 1, enabled: 1 },
      mockFetch,
    );

    const encoded = encodeURIComponent(weirdZoneId);
    expect(seenUrls).toContain(
      `https://api.cloudflare.com/client/v4/zones/${encoded}/email/routing`,
    );
    expect(seenUrls).toContain(
      `https://api.cloudflare.com/client/v4/zones/${encoded}/email/routing/rules`,
    );
    expect(status.cfApiChecked).toBe(true);
    expect(status.workerTargets).toEqual(["rin-worker"]);
    for (const entry of trackedBodies) {
      expect(entry.wasCancelled()).toBe(true);
    }

    // Also verify the branch where both settingsRes and rulesRes fail (!ok && !ok)
    const bothFailTracked: Array<{ label: string; wasCancelled: () => boolean }> = [];
    const mockFetchBothFail: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) {
        return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
      }
      if (url.includes("/zones?name=")) {
        return new Response(JSON.stringify({ success: true, result: [{ id: weirdZoneId }] }), {
          status: 200,
        });
      }
      const t = createTrackedResponse("error", { status: 500 });
      bothFailTracked.push({ label: url, wasCancelled: t.wasCancelled });
      return t.response;
    }) as typeof fetch;

    const failStatus = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok" },
      ["rin.example"],
      { total: 1, enabled: 1 },
      mockFetchBothFail,
    );
    expect(failStatus.cfApiChecked).toBe(false);
    expect(bothFailTracked).toHaveLength(2);
    for (const entry of bothFailTracked) {
      expect(entry.wasCancelled()).toBe(true);
    }
  });

  test("guards CF_ZONE_ID fallback across multiple domains and mismatched zone lookups", async () => {
    const sqlite = new Database(":memory:");
    const db = createTestD1(sqlite);
    await ensureMailboxTables(db);

    const routingUrls: string[] = [];
    const mockFetchMulti: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 15, data: "10 route1.mx.cloudflare.net." }] }),
          { status: 200 },
        );
      }
      if (url.includes("/zones?name=")) {
        return new Response("unauthorized", { status: 401 });
      }
      routingUrls.push(url);
      return new Response(JSON.stringify({ success: true, result: { enabled: true } }), {
        status: 200,
      });
    }) as typeof fetch;

    const multiStatus = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok", CF_ZONE_ID: "single-zone-id" },
      ["alpha.example", "beta.example"],
      { total: 2, enabled: 2 },
      mockFetchMulti,
    );
    expect(multiStatus.cfApiChecked).toBe(false);
    expect(routingUrls).toHaveLength(0);

    // Single domain where /zones?name= returns 200 empty result must NOT fall back to CF_ZONE_ID
    const mockFetchEmpty: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 15, data: "10 route1.mx.cloudflare.net." }] }),
          { status: 200 },
        );
      }
      if (url.includes("/zones?name=")) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      routingUrls.push(url);
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const emptyStatus = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok", CF_ZONE_ID: "other-zone-id" },
      ["missing.example"],
      { total: 1, enabled: 1 },
      mockFetchEmpty,
    );
    expect(emptyStatus.cfApiChecked).toBe(false);
    expect(routingUrls).toHaveLength(0);

    // Single domain where /zones?name= returns a mismatched zone name must be rejected
    const mockFetchMismatch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) {
        return new Response(
          JSON.stringify({ Answer: [{ type: 15, data: "10 route1.mx.cloudflare.net." }] }),
          { status: 200 },
        );
      }
      if (url.includes("/zones?name=")) {
        return new Response(
          JSON.stringify({ success: true, result: [{ id: "wrong-id", name: "other.example" }] }),
          { status: 200 },
        );
      }
      routingUrls.push(url);
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const mismatchStatus = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok", CF_ZONE_ID: "fallback-id" },
      ["expected.example"],
      { total: 1, enabled: 1 },
      mockFetchMismatch,
    );
    expect(mismatchStatus.cfApiChecked).toBe(false);
    expect(routingUrls).toHaveLength(0);
  });

  test("rejects 3xx redirects with redirect: 'manual' in routing checks", async () => {
    const sqlite = new Database(":memory:");
    const db = createTestD1(sqlite);
    await ensureMailboxTables(db);
    const redirects: Array<{ url: string; redirect?: RequestRedirect }> = [];
    const tracked: Array<() => boolean> = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      redirects.push({ url: String(input), redirect: init?.redirect });
      const t = createTrackedResponse("", {
        status: 302,
        headers: { Location: "https://internal.invalid/secret" },
      });
      tracked.push(t.wasCancelled);
      return t.response;
    }) as typeof fetch;

    const status = await checkEmailRoutingStatus(
      db,
      { CF_API_TOKEN: "tok" },
      ["rin.example"],
      { total: 1, enabled: 1 },
      mockFetch,
    );
    expect(status.cfApiChecked).toBe(false);
    expect(redirects.length).toBeGreaterThan(0);
    for (const r of redirects) expect(r.redirect).toBe("manual");
    for (const wasCancelled of tracked) expect(wasCancelled()).toBe(true);
  });

  test("disallows SVG inline preview and normalizes malformed MIME types", async () => {
    expect(isSafeInlineContentType("image/svg+xml")).toBe(false);
    expect(isSafeInlineContentType("image/png")).toBe(true);

    const rawMalformed = [
      'Content-Type: multipart/mixed; boundary="m"',
      "",
      "--m",
      "Content-Type: bad mime/type!!; charset=utf-8",
      'Content-Disposition: attachment; filename="bad.bin"',
      "",
      "payload",
      "--m--",
    ].join("\r\n");
    const parsed = await parseInboundEmail(makeRawEmailMessage(rawMalformed));
    expect(parsed.attachments[0]?.contentType).toBe("application/octet-stream");
  });
});

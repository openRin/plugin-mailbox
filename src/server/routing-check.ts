import type { RinD1Database } from "@openrin/contracts";
import type {
  MailboxDomainDiagnosticDTO,
  MailboxInboundStatus,
  MailboxInboundTelemetryDTO,
  MailboxRoutingStatusDTO,
  RoutingOverallState,
} from "./types.ts";

const META_KEYS = [
  "last_inbound_at",
  "last_inbound_to",
  "last_inbound_domain",
  "last_inbound_status",
  "total_inbound_count",
] as const;

interface MetaRow {
  key: string;
  value: string;
}

interface CfApiEnvelope<T> {
  success?: boolean;
  result?: T;
}

interface CfEmailRule {
  enabled?: boolean;
  actions?: Array<{ type?: string; value?: string[] }>;
}

function prepareUpsertMeta(db: RinD1Database, key: string, value: string, nowIso: string) {
  return db
    .prepare(
      `INSERT INTO plugin_mailbox_meta (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, nowIso);
}

export async function recordInboundTelemetry(
  db: RinD1Database,
  opts: { to: string; domain: string; status: MailboxInboundStatus; nowIso: string },
): Promise<void> {
  const stmts = [
    prepareUpsertMeta(db, "last_inbound_at", opts.nowIso, opts.nowIso),
    prepareUpsertMeta(db, "last_inbound_to", opts.to, opts.nowIso),
    prepareUpsertMeta(db, "last_inbound_domain", opts.domain, opts.nowIso),
    prepareUpsertMeta(db, "last_inbound_status", opts.status, opts.nowIso),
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

  if (typeof db.batch === "function") {
    await db.batch(stmts);
  } else {
    for (const stmt of stmts) {
      await stmt.run();
    }
  }
}

export async function readInboundTelemetry(db: RinD1Database): Promise<MailboxInboundTelemetryDTO> {
  const [metaRes, msgFallback] = await Promise.all([
    db
      .prepare(
        `SELECT key, value FROM plugin_mailbox_meta WHERE key IN (${META_KEYS.map(() => "?").join(", ")})`,
      )
      .bind(...META_KEYS)
      .all<MetaRow>(),
    db
      .prepare("SELECT MAX(received_at) AS latest, COUNT(*) AS cnt FROM plugin_mailbox_messages")
      .first<{ latest: string | null; cnt: number }>(),
  ]);

  const map = new Map((metaRes.results ?? []).map((r) => [r.key, r.value]));
  const metaCount = Number.parseInt(map.get("total_inbound_count") ?? "0", 10) || 0;
  const fallbackCount = Number(msgFallback?.cnt ?? 0);
  const totalInboundCount = Math.max(metaCount, fallbackCount);
  const lastInboundAt = map.get("last_inbound_at") || msgFallback?.latest || null;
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

function normalizeMxData(raw: string): string {
  const parts = raw.trim().split(/\s+/);
  const host = parts.length >= 2 ? parts[parts.length - 1]! : parts[0] ?? "";
  return host.replace(/\.+$/, "").toLowerCase();
}

async function checkDomainMx(
  domain: string,
  fetchFn: typeof fetch,
): Promise<{ mxStatus: "ok" | "missing" | "error"; mxRecords: string[]; error?: string }> {
  try {
    const res = await fetchFn(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
      {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!res.ok) {
      return { mxStatus: "error", mxRecords: [], error: `DoH HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      Answer?: Array<{ type?: number; data?: string }>;
    };
    const mxRecords = (json.Answer ?? [])
      .filter((a) => a.type === 15 && typeof a.data === "string")
      .map((a) => normalizeMxData(a.data!))
      .filter(Boolean);
    const hasCfMx = mxRecords.some((host) => host.endsWith(".mx.cloudflare.net"));
    return {
      mxStatus: hasCfMx ? "ok" : "missing",
      mxRecords,
    };
  } catch (err) {
    return {
      mxStatus: "error",
      mxRecords: [],
      error: err instanceof Error ? err.message : "DNS check failed",
    };
  }
}

async function checkCloudflareApiRouting(
  domain: string,
  env: Record<string, unknown>,
  fetchFn: typeof fetch,
): Promise<{ checked: boolean; cfRoutingEnabled?: boolean; cfWorkerTargets?: string[] }> {
  const token = typeof env.CF_API_TOKEN === "string" ? env.CF_API_TOKEN.trim() : "";
  if (!token) return { checked: false };

  const headers = { Authorization: `Bearer ${token}` };
  try {
    let zoneId = "";
    const envZoneId = typeof env.CF_ZONE_ID === "string" ? env.CF_ZONE_ID.trim() : "";
    const zonesRes = await fetchFn(
      `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(domain)}`,
      { headers, signal: AbortSignal.timeout(3000) },
    );
    if (zonesRes.ok) {
      const zonesJson = (await zonesRes.json()) as CfApiEnvelope<Array<{ id?: string }>>;
      zoneId = zonesJson.result?.[0]?.id ?? "";
    }
    if (!zoneId && envZoneId) {
      zoneId = envZoneId;
    }
    if (!zoneId) return { checked: false };

    const [settingsRes, rulesRes] = await Promise.all([
      fetchFn(`https://api.cloudflare.com/client/v4/zones/${zoneId}/email/routing`, {
        headers,
        signal: AbortSignal.timeout(3000),
      }),
      fetchFn(`https://api.cloudflare.com/client/v4/zones/${zoneId}/email/routing/rules`, {
        headers,
        signal: AbortSignal.timeout(3000),
      }),
    ]);

    if (!settingsRes.ok && !rulesRes.ok) return { checked: false };

    const settingsJson = settingsRes.ok
      ? ((await settingsRes.json()) as CfApiEnvelope<{ enabled?: boolean }>)
      : null;
    const rulesJson = rulesRes.ok
      ? ((await rulesRes.json()) as CfApiEnvelope<CfEmailRule[]>)
      : null;

    const workerTargets = new Set<string>();
    for (const rule of rulesJson?.result ?? []) {
      if (rule.enabled === false) continue;
      for (const action of rule.actions ?? []) {
        if (action.type === "worker") {
          for (const target of action.value ?? []) {
            if (target) workerTargets.add(target);
          }
        }
      }
    }

    return {
      checked: true,
      cfRoutingEnabled: settingsJson?.result?.enabled,
      cfWorkerTargets: [...workerTargets],
    };
  } catch {
    return { checked: false };
  }
}

export async function checkEmailRoutingStatus(
  db: RinD1Database,
  env: Record<string, unknown>,
  rawDomains: readonly string[],
  counts: { total: number; enabled: number },
  fetchFn: typeof fetch = fetch,
): Promise<MailboxRoutingStatusDTO> {
  const uniqueDomains = [...new Set(rawDomains.map((d) => d.trim().toLowerCase()).filter(Boolean))].slice(
    0,
    5,
  );
  const [telemetry, domainResults] = await Promise.all([
    readInboundTelemetry(db),
    Promise.all(
      uniqueDomains.map(async (domain): Promise<MailboxDomainDiagnosticDTO> => {
        const [mx, cf] = await Promise.all([
          checkDomainMx(domain, fetchFn),
          checkCloudflareApiRouting(domain, env, fetchFn),
        ]);
        return {
          domain,
          mxStatus: mx.mxStatus,
          mxRecords: mx.mxRecords,
          ...(mx.error ? { error: mx.error } : {}),
          ...(cf.checked
            ? {
                cfRoutingEnabled: cf.cfRoutingEnabled,
                cfWorkerTargets: cf.cfWorkerTargets ?? [],
              }
            : {}),
        };
      }),
    ),
  ]);

  const cfCheckedDomains = domainResults.filter((d) => d.cfWorkerTargets !== undefined);
  const cfApiChecked = cfCheckedDomains.length > 0;
  const workerTargets = [
    ...new Set(cfCheckedDomains.flatMap((d) => d.cfWorkerTargets ?? [])),
  ];

  let state: RoutingOverallState;
  if (domainResults.some((d) => d.mxStatus === "missing")) {
    state = "mx_missing";
  } else if (
    cfApiChecked &&
    (cfCheckedDomains.some((d) => d.cfRoutingEnabled === false) || workerTargets.length === 0)
  ) {
    state = "no_worker_rule";
  } else if (counts.total > 0 && counts.enabled === 0) {
    state = "no_enabled_mailbox";
  } else if (telemetry.hasReceivedAny) {
    state = "connected";
  } else if (
    domainResults.some((d) => d.mxStatus === "error") &&
    !domainResults.some((d) => d.mxStatus === "ok")
  ) {
    state = "check_failed";
  } else {
    state = "unverified";
  }

  return {
    state,
    domains: domainResults,
    telemetry,
    cfApiChecked,
    workerTargets,
    enabledMailboxCount: counts.enabled,
    totalMailboxCount: counts.total,
    checkedAt: new Date().toISOString(),
  };
}

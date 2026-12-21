import type { RinD1Database } from "@openrin/contracts";
import { type InboundMetaRow, readInboundTelemetry } from "./telemetry.ts";
import type {
  MailboxDomainDiagnosticDTO,
  MailboxRoutingStatusDTO,
  RoutingOverallState,
} from "./types.ts";

export {
  buildInboundTelemetry,
  deriveMailboxTelemetryFallback,
  type InboundMetaRow,
  type InboundTelemetryFallback,
  prepareInboundMetaQuery,
  prepareInboundTelemetryStatements,
  readInboundTelemetry,
  recordInboundTelemetry,
} from "./telemetry.ts";

interface CfApiEnvelope<T> {
  success?: boolean;
  result?: T;
}

interface CfEmailRule {
  enabled?: boolean;
  actions?: Array<{ type?: string; value?: string[] }>;
}

function normalizeMxData(raw: string): string {
  const parts = raw.trim().split(/\s+/);
  const host = parts.length >= 2 ? parts[parts.length - 1]! : (parts[0] ?? "");
  return host.replace(/\.+$/, "").toLowerCase();
}

async function cancelResponseBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => {
    // Best-effort stream cleanup after rejecting or completing the response.
  });
}

const MAX_ROUTING_JSON_BYTES = 256 * 1024;

async function readBoundedJson<T>(res: Response): Promise<T> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.json()) as T;
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_ROUTING_JSON_BYTES) {
      await reader.cancel().catch(() => {
        // Best-effort cancellation when response exceeds byte cap.
      });
      throw new Error(`Routing API response exceeded ${MAX_ROUTING_JSON_BYTES} bytes`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged)) as T;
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
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      },
    );
    if (res.status >= 300 && res.status < 400) {
      await cancelResponseBody(res);
      return { mxStatus: "error", mxRecords: [], error: `DoH unexpected redirect (${res.status})` };
    }
    if (!res.ok) {
      await cancelResponseBody(res);
      return { mxStatus: "error", mxRecords: [], error: `DoH HTTP ${res.status}` };
    }
    const json = await readBoundedJson<{
      Answer?: Array<{ type?: number; data?: string }>;
    }>(res);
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
  allowEnvZoneFallback: boolean,
): Promise<{ checked: boolean; cfRoutingEnabled?: boolean; cfWorkerTargets?: string[] }> {
  const token = typeof env.CF_API_TOKEN === "string" ? env.CF_API_TOKEN.trim() : "";
  if (!token) return { checked: false };

  const headers = { Authorization: `Bearer ${token}` };
  try {
    let zoneId = "";
    let zonesLookupMatched = false;
    const envZoneId = typeof env.CF_ZONE_ID === "string" ? env.CF_ZONE_ID.trim() : "";
    const zonesRes = await fetchFn(
      `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(domain)}`,
      { headers, redirect: "manual", signal: AbortSignal.timeout(3000) },
    );
    if (zonesRes.status >= 300 && zonesRes.status < 400) {
      await cancelResponseBody(zonesRes);
    } else if (zonesRes.ok) {
      zonesLookupMatched = true;
      const zonesJson =
        await readBoundedJson<CfApiEnvelope<Array<{ id?: string; name?: string }>>>(zonesRes);
      const firstZone = zonesJson.result?.[0];
      if (
        firstZone?.id &&
        (!firstZone.name || firstZone.name.trim().toLowerCase() === domain.toLowerCase())
      ) {
        zoneId = firstZone.id;
      }
    } else {
      await cancelResponseBody(zonesRes);
    }
    if (!zoneId && envZoneId && allowEnvZoneFallback && !zonesLookupMatched) {
      zoneId = envZoneId;
    }
    if (!zoneId) return { checked: false };

    const encodedZoneId = encodeURIComponent(zoneId);
    const [settingsRes, rulesRes] = await Promise.all([
      fetchFn(`https://api.cloudflare.com/client/v4/zones/${encodedZoneId}/email/routing`, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      }),
      fetchFn(`https://api.cloudflare.com/client/v4/zones/${encodedZoneId}/email/routing/rules`, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      }),
    ]);

    const settingsOk = settingsRes.ok && !(settingsRes.status >= 300 && settingsRes.status < 400);
    const rulesOk = rulesRes.ok && !(rulesRes.status >= 300 && rulesRes.status < 400);
    if (!settingsOk && !rulesOk) {
      await Promise.all([cancelResponseBody(settingsRes), cancelResponseBody(rulesRes)]);
      return { checked: false };
    }

    const [settingsJson, rulesJson] = await Promise.all([
      settingsOk
        ? readBoundedJson<CfApiEnvelope<{ enabled?: boolean }>>(settingsRes)
        : cancelResponseBody(settingsRes).then(() => null),
      rulesOk
        ? readBoundedJson<CfApiEnvelope<CfEmailRule[]>>(rulesRes)
        : cancelResponseBody(rulesRes).then(() => null),
    ]);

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
  preloaded?: { metaRows: readonly InboundMetaRow[]; mailboxIds: readonly number[] },
): Promise<MailboxRoutingStatusDTO> {
  const uniqueDomains = [
    ...new Set(rawDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)),
  ].slice(0, 5);
  const allowEnvZoneFallback = uniqueDomains.length === 1;
  const [telemetry, domainResults] = await Promise.all([
    readInboundTelemetry(db, preloaded),
    Promise.all(
      uniqueDomains.map(async (domain): Promise<MailboxDomainDiagnosticDTO> => {
        const [mx, cf] = await Promise.all([
          checkDomainMx(domain, fetchFn),
          checkCloudflareApiRouting(domain, env, fetchFn, allowEnvZoneFallback),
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
  const workerTargets = [...new Set(cfCheckedDomains.flatMap((d) => d.cfWorkerTargets ?? []))];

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

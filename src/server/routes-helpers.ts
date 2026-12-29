import type { RinD1Database } from "@openrin/contracts";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { ensureMailboxTables } from "../migrations.ts";
import { isMissingSchemaError, runD1WithRetry, runWithSchemaBootstrap } from "./d1-retry.ts";
import { normalizeEmailAddress, parseAddressHeader } from "./mime-decode.ts";
import {
  MAILBOX_COLOR_IDS,
  MAILBOX_ICON_IDS,
  type MailboxAttachmentDTO,
  type MailboxColorId,
  type MailboxIconId,
  type MailboxMessageDetailDTO,
  type MailboxMessageListItemDTO,
  type MailboxSummaryDTO,
} from "./types.ts";

export const D1_DEGRADED_HEADER = "X-Rin-Degraded";
export const D1_DEGRADED_WRITE_QUOTA = "d1-write-quota";

export function markD1WriteQuotaDegraded(c: {
  header: (name: string, value: string) => void;
}): void {
  c.header(D1_DEGRADED_HEADER, D1_DEGRADED_WRITE_QUOTA);
  skipD1Bookmark(c);
}

export function respondD1WriteQuota(c: {
  header: (name: string, value: string) => void;
  json: (data: unknown, status: 503) => Response;
}): Response {
  markD1WriteQuotaDegraded(c);
  return c.json(
    {
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "Database write quota exceeded; try again later",
      },
    },
    503,
  );
}

export interface MailboxRow {
  id: number;
  address: string;
  label: string;
  icon?: string;
  color?: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  total_count?: number;
  unread_count?: number;
  last_received_at?: string | null;
}

export interface MessageRow {
  id: number;
  mailbox_id: number;
  message_id?: string;
  from_address: string;
  from_name: string;
  to_address: string;
  cc_json?: string;
  reply_to?: string;
  subject: string;
  snippet: string;
  text_body?: string;
  html_body?: string;
  headers_json?: string;
  attachments_json: string;
  raw_size: number;
  is_read: number;
  received_at: string;
}

export function safeJson<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseId(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function withMailboxSchema<T>(db: RinD1Database, fn: () => Promise<T>): Promise<T> {
  return runWithSchemaBootstrap(db, fn, ensureMailboxTables);
}

export async function withMissingSchemaFallback<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await runD1WithRetry(fn);
  } catch (err) {
    if (isMissingSchemaError(err)) return fallback;
    throw err;
  }
}

export function getRequestUser(c: { get: (k: string) => unknown }): { role?: string } | null {
  const user = c.get("user");
  return user && typeof user === "object" ? (user as { role?: string }) : null;
}

export function deriveSuggestedDomain(env: Record<string, unknown>, reqUrl: string): string | null {
  const rawOrigin = typeof env.SITE_ORIGIN === "string" ? env.SITE_ORIGIN.trim() : "";
  for (const candidate of [rawOrigin, reqUrl]) {
    if (!candidate) continue;
    try {
      const host = new URL(candidate).hostname.toLowerCase();
      if (host && host !== "localhost" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
        return host;
      }
    } catch {
      // Ignore invalid URL
    }
  }
  return null;
}

export function toMailboxDto(row: MailboxRow): MailboxSummaryDTO {
  const icon = (MAILBOX_ICON_IDS as readonly string[]).includes(row.icon ?? "")
    ? ((row.icon ?? "") as MailboxIconId)
    : "";
  const color = (MAILBOX_COLOR_IDS as readonly string[]).includes(row.color ?? "")
    ? ((row.color ?? "") as MailboxColorId)
    : "";
  return {
    id: row.id,
    address: row.address,
    label: row.label,
    icon,
    color,
    enabled: row.enabled === 1,
    totalCount: Number(row.total_count ?? 0),
    unreadCount: Number(row.unread_count ?? 0),
    lastReceivedAt: row.last_received_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toMessageListDto(row: MessageRow): MailboxMessageListItemDTO {
  const attachments = safeJson<MailboxAttachmentDTO[]>(row.attachments_json, []);
  return {
    id: row.id,
    mailboxId: row.mailbox_id,
    fromAddress: row.from_address,
    fromName: row.from_name,
    toAddress: row.to_address,
    subject: row.subject,
    snippet: row.snippet,
    isRead: row.is_read === 1,
    hasAttachments: attachments.length > 0,
    attachmentCount: attachments.length,
    rawSize: Number(row.raw_size ?? 0),
    receivedAt: row.received_at,
  };
}

export function toMessageDetailDto(
  row: MessageRow,
  attachments: MailboxAttachmentDTO[],
): MailboxMessageDetailDTO {
  const headers = safeJson<Record<string, string>>(row.headers_json, {});
  const dto = toMessageListDto(row);
  if (headers.from) {
    const parsedFrom = parseAddressHeader(headers.from);
    const cleanAddr = normalizeEmailAddress(parsedFrom.address);
    if (cleanAddr) {
      dto.fromAddress = cleanAddr;
    }
    if (!dto.fromName && parsedFrom.name) {
      dto.fromName = parsedFrom.name;
    }
  }
  return {
    ...dto,
    messageId: row.message_id ?? "",
    cc: safeJson<string[]>(row.cc_json, []),
    replyTo: row.reply_to ?? "",
    textBody: row.text_body ?? "",
    htmlBody: row.html_body ?? "",
    headers,
    attachments,
  };
}

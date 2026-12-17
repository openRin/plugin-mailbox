import type { RinD1Database } from "@openrin/contracts";
import { decodeBase64ToBytes } from "./mime-decode.ts";
import type { ParsedAttachment } from "./mime-parser.ts";
import type { MailboxAttachmentDTO } from "./types.ts";

export const MAX_D1_ATTACHMENT_BYTES = 700 * 1024;
export const MAX_R2_ATTACHMENT_BYTES = 8 * 1024 * 1024;

interface R2BucketLike {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

interface AttachmentRow {
  id: number;
  filename: string;
  content_type: string;
  content_id: string;
  disposition: string;
  size: number;
  storage_key: string;
  content_base64: string;
}

const PREFERRED_R2_BINDINGS = ["MEDIA_BUCKET", "R2_BUCKET", "R2"] as const;
const IGNORED_BINDINGS = new Set(["DB", "ASSETS", "SITE_BUCKET", "MIRROR_BUCKET"]);

const SAFE_INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "application/pdf",
]);

function isR2BucketLike(value: unknown): value is R2BucketLike {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.get === "function" &&
    typeof obj.put === "function" &&
    typeof obj.delete === "function" &&
    typeof obj.getWithMetadata !== "function"
  );
}

export function resolveOptionalR2(env: Record<string, unknown>): R2BucketLike | null {
  for (const name of PREFERRED_R2_BINDINGS) {
    if (isR2BucketLike(env[name])) return env[name];
  }
  for (const [name, value] of Object.entries(env)) {
    if (IGNORED_BINDINGS.has(name)) continue;
    if (isR2BucketLike(value)) return value;
  }
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function isImageContentType(contentType: string): boolean {
  return contentType.trim().toLowerCase().startsWith("image/");
}

export function isSafeInlineContentType(contentType: string): boolean {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return SAFE_INLINE_TYPES.has(mime);
}

function sanitizeKeySegment(name: string): string {
  return (
    name
      .replace(/[^\w.-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64) || "file"
  );
}

export function buildContentDisposition(filename: string, inline: boolean): string {
  const mode = inline ? "inline" : "attachment";
  const asciiFallback =
    filename
      .replace(/[\r\n"\\]/g, "_")
      .replace(/[^\x20-\x7E]/g, "_")
      .trim() || "attachment";
  const encoded = encodeURIComponent(filename).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export async function saveMessageAttachments(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageId: number,
  attachments: readonly ParsedAttachment[],
): Promise<void> {
  if (attachments.length === 0) return;
  const r2 = resolveOptionalR2(env);
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < attachments.length; idx += 1) {
    const att = attachments[idx]!;
    let storageKey = "";
    let contentBase64 = "";

    if (r2 && att.bytes.byteLength <= MAX_R2_ATTACHMENT_BYTES) {
      const key = `mailbox/att/${messageId}/${idx}-${sanitizeKeySegment(att.filename)}`;
      try {
        await r2.put(key, att.bytes, { httpMetadata: { contentType: att.contentType } });
        storageKey = key;
      } catch {
        // Fallback to D1 below if small enough
      }
    }

    if (!storageKey && att.bytes.byteLength <= MAX_D1_ATTACHMENT_BYTES) {
      contentBase64 = bytesToBase64(att.bytes);
    }

    await db
      .prepare(
        `INSERT INTO plugin_mailbox_attachments (
          message_id, filename, content_type, content_id, disposition, size,
          storage_key, content_base64, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        messageId,
        att.filename,
        att.contentType,
        att.contentId,
        att.disposition,
        att.size,
        storageKey,
        contentBase64,
        nowIso,
      )
      .run();
  }
}

export async function readMessageAttachments(
  db: RinD1Database,
  messageId: number,
  fallbackJson: string,
): Promise<MailboxAttachmentDTO[]> {
  const res = await db
    .prepare(
      `SELECT id, filename, content_type, content_id, disposition, size, storage_key, content_base64
       FROM plugin_mailbox_attachments
       WHERE message_id = ?
       ORDER BY id ASC`,
    )
    .bind(messageId)
    .all<AttachmentRow>();

  const rows = res.results ?? [];
  if (rows.length > 0) {
    return rows.map((row) => ({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      ...(row.content_id ? { contentId: row.content_id } : {}),
      disposition: row.disposition === "inline" ? "inline" : "attachment",
      size: Number(row.size ?? 0),
      downloadable: Boolean(row.storage_key || row.content_base64),
      isImage: isImageContentType(row.content_type),
    }));
  }

  try {
    const legacy = JSON.parse(fallbackJson || "[]") as Array<{
      filename?: string;
      contentType?: string;
      size?: number;
    }>;
    if (!Array.isArray(legacy)) return [];
    return legacy.map((att) => {
      const contentType = att.contentType || "application/octet-stream";
      return {
        filename: att.filename || "attachment",
        contentType,
        size: Number(att.size ?? 0),
        downloadable: false,
        isImage: isImageContentType(contentType),
      };
    });
  } catch {
    return [];
  }
}

export async function loadAttachmentBinary(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageId: number,
  attachmentId: number,
): Promise<{ filename: string; contentType: string; bytes: Uint8Array } | null> {
  const row = await db
    .prepare(
      `SELECT id, filename, content_type, storage_key, content_base64
       FROM plugin_mailbox_attachments
       WHERE id = ? AND message_id = ?
       LIMIT 1`,
    )
    .bind(attachmentId, messageId)
    .first<AttachmentRow>();

  if (!row) return null;

  if (row.storage_key) {
    const r2 = resolveOptionalR2(env);
    if (r2) {
      const obj = await r2.get(row.storage_key).catch(() => null);
      if (obj) {
        const buf = await obj.arrayBuffer();
        return {
          filename: row.filename,
          contentType: row.content_type || "application/octet-stream",
          bytes: new Uint8Array(buf),
        };
      }
    }
  }

  if (row.content_base64) {
    return {
      filename: row.filename,
      contentType: row.content_type || "application/octet-stream",
      bytes: decodeBase64ToBytes(row.content_base64),
    };
  }

  return null;
}

export async function cleanupAttachmentsR2ByMessage(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageId: number,
): Promise<void> {
  return cleanupAttachmentsR2ByMessages(db, env, [messageId]);
}

export async function cleanupAttachmentsR2ByMessages(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageIds: readonly number[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const r2 = resolveOptionalR2(env);
  if (!r2) return;
  const placeholders = messageIds.map(() => "?").join(", ");
  const res = await db
    .prepare(
      `SELECT storage_key FROM plugin_mailbox_attachments WHERE message_id IN (${placeholders}) AND storage_key != ''`,
    )
    .bind(...messageIds)
    .all<{ storage_key: string }>();
  const keys = (res.results ?? []).map((r) => r.storage_key).filter(Boolean);
  if (keys.length > 0) {
    await r2.delete(keys).catch(() => {});
  }
}

export async function cleanupAttachmentsR2ByMailbox(
  db: RinD1Database,
  env: Record<string, unknown>,
  mailboxId: number,
): Promise<void> {
  const r2 = resolveOptionalR2(env);
  if (!r2) return;
  const res = await db
    .prepare(
      `SELECT a.storage_key
       FROM plugin_mailbox_attachments a
       JOIN plugin_mailbox_messages m ON m.id = a.message_id
       WHERE m.mailbox_id = ? AND a.storage_key != ''`,
    )
    .bind(mailboxId)
    .all<{ storage_key: string }>();
  const keys = (res.results ?? []).map((r) => r.storage_key).filter(Boolean);
  if (keys.length > 0) {
    await r2.delete(keys).catch(() => {});
  }
}

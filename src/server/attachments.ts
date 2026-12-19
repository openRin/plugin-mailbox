import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import {
  bytesToBase64,
  chunkArray,
  D1_IN_CLAUSE_CHUNK_SIZE,
  deleteR2KeysChunked,
  isImageContentType,
  MAX_D1_ATTACHMENT_BYTES,
  MAX_R2_ATTACHMENT_BYTES,
  resolveOptionalR2,
  sanitizeKeySegment,
} from "./attachment-helpers.ts";
import { decodeBase64ToBytes } from "./mime-decode.ts";
import type { ParsedAttachment } from "./mime-parser.ts";
import type { MailboxAttachmentDTO } from "./types.ts";

export {
  buildContentDisposition,
  bytesToBase64,
  isImageContentType,
  isSafeInlineContentType,
  MAX_D1_ATTACHMENT_BYTES,
  MAX_R2_ATTACHMENT_BYTES,
  resolveOptionalR2,
} from "./attachment-helpers.ts";

export interface AttachmentMetaRow {
  id: number;
  filename: string;
  content_type: string;
  content_id: string;
  disposition: string;
  size: number;
  downloadable: number;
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

export async function prepareSaveMessageAttachments(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageId: number,
  attachments: readonly ParsedAttachment[],
): Promise<RinD1PreparedStatement[]> {
  if (attachments.length === 0) return [];
  const r2 = resolveOptionalR2(env);
  const nowIso = new Date().toISOString();
  const stmts: RinD1PreparedStatement[] = [];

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

    stmts.push(
      db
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
        ),
    );
  }
  return stmts;
}

export async function saveMessageAttachments(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageId: number,
  attachments: readonly ParsedAttachment[],
): Promise<void> {
  const stmts = await prepareSaveMessageAttachments(db, env, messageId, attachments);
  if (stmts.length === 0) return;
  await db.batch(stmts);
}

export function prepareReadMessageAttachmentsMeta(
  db: RinD1Database,
  messageId: number,
): RinD1PreparedStatement {
  return db
    .prepare(
      `SELECT id, filename, content_type, content_id, disposition, size,
              (storage_key != '' OR content_base64 != '') AS downloadable
       FROM plugin_mailbox_attachments
       WHERE message_id = ?
       ORDER BY id ASC`,
    )
    .bind(messageId);
}

export function mapMessageAttachmentRows(
  rows: readonly AttachmentMetaRow[],
  fallbackJson: string,
): MailboxAttachmentDTO[] {
  if (rows.length > 0) {
    return rows.map((row) => ({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      ...(row.content_id ? { contentId: row.content_id } : {}),
      disposition: row.disposition === "inline" ? "inline" : "attachment",
      size: Number(row.size ?? 0),
      downloadable: Boolean(row.downloadable),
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

export async function readMessageAttachments(
  db: RinD1Database,
  messageId: number,
  fallbackJson: string,
): Promise<MailboxAttachmentDTO[]> {
  const res = await prepareReadMessageAttachmentsMeta(db, messageId).all<AttachmentMetaRow>();
  return mapMessageAttachmentRows(res.results ?? [], fallbackJson);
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
  const stmts = chunkArray(messageIds, D1_IN_CLAUSE_CHUNK_SIZE).map((idChunk) => {
    const placeholders = idChunk.map(() => "?").join(", ");
    return db
      .prepare(
        `SELECT storage_key FROM plugin_mailbox_attachments WHERE message_id IN (${placeholders}) AND storage_key != ''`,
      )
      .bind(...idChunk);
  });
  const results = await db.batch<{ storage_key: string }>(stmts);
  const keys: string[] = [];
  for (const res of results) {
    for (const row of res.results ?? []) {
      if (row.storage_key) keys.push(row.storage_key);
    }
  }
  await deleteR2KeysChunked(r2, keys);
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
  await deleteR2KeysChunked(r2, keys);
}

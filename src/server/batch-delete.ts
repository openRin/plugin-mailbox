import type { RinD1Database } from "@openrin/contracts";
import { chunkArray, D1_IN_CLAUSE_CHUNK_SIZE } from "./attachment-helpers.ts";
import { cleanupAttachmentsR2ByMessages } from "./attachments.ts";

export { chunkArray, D1_IN_CLAUSE_CHUNK_SIZE } from "./attachment-helpers.ts";

export const SYNC_BATCH_DELETE_LIMIT = 80;
export const MAX_BATCH_DELETE_IDS = 1000;
export const MAILBOX_BATCH_DELETE_TASK = "mailbox:batch-delete";

const PREFERRED_QUEUE_BINDINGS = ["TASK_QUEUE", "RIN_QUEUE", "QUEUE"] as const;

export function normalizeBatchDeleteIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (typeof item === "number" && Number.isSafeInteger(item) && item >= 1) {
      seen.add(item);
    }
  }
  return [...seen];
}

export function hasTaskQueueBinding(env: Record<string, unknown>): boolean {
  for (const name of PREFERRED_QUEUE_BINDINGS) {
    const candidate = env[name];
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as { send?: unknown }).send === "function"
    ) {
      return true;
    }
  }
  return false;
}

export async function deleteMessagesChunked(
  db: RinD1Database,
  env: Record<string, unknown>,
  messageIds: readonly number[],
): Promise<number> {
  const uniqueIds = normalizeBatchDeleteIds(messageIds);
  if (uniqueIds.length === 0) return 0;

  await cleanupAttachmentsR2ByMessages(db, env, uniqueIds);

  const stmts = chunkArray(uniqueIds, D1_IN_CLAUSE_CHUNK_SIZE).map((idChunk) => {
    const placeholders = idChunk.map(() => "?").join(", ");
    return db
      .prepare(`DELETE FROM plugin_mailbox_messages WHERE id IN (${placeholders}) RETURNING id`)
      .bind(...idChunk);
  });
  const results = await db.batch<{ id: number }>(stmts);
  let deletedCount = 0;
  for (const removed of results) {
    deletedCount += (removed.results ?? []).length;
  }
  return deletedCount;
}

export async function deleteMailboxCascadeChunked(
  db: RinD1Database,
  env: Record<string, unknown>,
  mailboxId: number,
): Promise<boolean> {
  for (;;) {
    const idRows = await db
      .prepare("SELECT id FROM plugin_mailbox_messages WHERE mailbox_id = ? LIMIT ?")
      .bind(mailboxId, D1_IN_CLAUSE_CHUNK_SIZE)
      .all<{ id: number }>();
    const ids = normalizeBatchDeleteIds((idRows.results ?? []).map((row) => row.id));

    if (ids.length < D1_IN_CLAUSE_CHUNK_SIZE) {
      if (ids.length > 0) {
        await cleanupAttachmentsR2ByMessages(db, env, ids);
      }
      const stmts = [
        ...(ids.length > 0
          ? [
              db
                .prepare(
                  `DELETE FROM plugin_mailbox_messages WHERE id IN (${ids.map(() => "?").join(", ")})`,
                )
                .bind(...ids),
            ]
          : []),
        db
          .prepare("DELETE FROM plugin_mailbox_mailboxes WHERE id = ? RETURNING id")
          .bind(mailboxId),
      ];
      const results = await db.batch<{ id: number }>(stmts);
      const delMailboxRes = results[results.length - 1];
      return (delMailboxRes?.results?.length ?? 0) > 0;
    }

    const deleted = await deleteMessagesChunked(db, env, ids);
    if (deleted === 0) {
      const removed = await db
        .prepare("DELETE FROM plugin_mailbox_mailboxes WHERE id = ? RETURNING id")
        .bind(mailboxId)
        .first<{ id: number }>();
      return Boolean(removed);
    }
  }
}

import type { RinD1Database } from "@openrin/contracts";
import type { PluginMigration } from "@openrin/plugin-kernel/server";

const MAILBOX_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  label TEXT DEFAULT '' NOT NULL,
  icon TEXT DEFAULT '' NOT NULL,
  color TEXT DEFAULT '' NOT NULL,
  enabled INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_messages (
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
)`,
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT DEFAULT '' NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  message_id INTEGER NOT NULL REFERENCES plugin_mailbox_messages(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  content_id TEXT DEFAULT '' NOT NULL,
  disposition TEXT DEFAULT 'attachment' NOT NULL,
  size INTEGER DEFAULT 0 NOT NULL,
  storage_key TEXT DEFAULT '' NOT NULL,
  content_base64 TEXT DEFAULT '' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_mailbox_received_read_idx ON plugin_mailbox_messages (mailbox_id, received_at DESC, id DESC, is_read)",
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_unread_received_idx ON plugin_mailbox_messages (mailbox_id, received_at DESC, id DESC) WHERE is_read = 0",
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_attachments_msg_idx ON plugin_mailbox_attachments (message_id, id)",
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_attachments_r2_key_idx ON plugin_mailbox_attachments (message_id, storage_key) WHERE storage_key != ''",
] as const;

const LEGACY_INDEX_DROP_STATEMENTS = [
  "DROP INDEX IF EXISTS plugin_mailbox_messages_mailbox_read_idx",
  "DROP INDEX IF EXISTS plugin_mailbox_messages_mailbox_received_idx",
] as const;

const ENSURE_SCHEMA_STATEMENTS = [
  MAILBOX_SCHEMA_STATEMENTS[0],
  MAILBOX_SCHEMA_STATEMENTS[1],
  MAILBOX_SCHEMA_STATEMENTS[2],
  MAILBOX_SCHEMA_STATEMENTS[3],
  ...LEGACY_INDEX_DROP_STATEMENTS,
  MAILBOX_SCHEMA_STATEMENTS[4],
  MAILBOX_SCHEMA_STATEMENTS[5],
  MAILBOX_SCHEMA_STATEMENTS[6],
  MAILBOX_SCHEMA_STATEMENTS[7],
] as const;

const V1_LEGACY_INDEX_STATEMENTS = [
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_mailbox_received_idx ON plugin_mailbox_messages (mailbox_id, received_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_mailbox_read_idx ON plugin_mailbox_messages (mailbox_id, is_read)",
] as const;

const V1_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  label TEXT DEFAULT '' NOT NULL,
  enabled INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
)`,
  MAILBOX_SCHEMA_STATEMENTS[1],
  V1_LEGACY_INDEX_STATEMENTS[0],
  V1_LEGACY_INDEX_STATEMENTS[1],
] as const;

const V2_MIGRATION_STATEMENTS = [
  "ALTER TABLE plugin_mailbox_mailboxes ADD COLUMN icon TEXT DEFAULT '' NOT NULL",
  "ALTER TABLE plugin_mailbox_mailboxes ADD COLUMN color TEXT DEFAULT '' NOT NULL",
  MAILBOX_SCHEMA_STATEMENTS[2],
] as const;

const V3_MIGRATION_STATEMENTS = [
  MAILBOX_SCHEMA_STATEMENTS[3],
  MAILBOX_SCHEMA_STATEMENTS[6],
] as const;

const V4_INDEX_OPTIMIZATION_STATEMENTS = [
  ...LEGACY_INDEX_DROP_STATEMENTS,
  MAILBOX_SCHEMA_STATEMENTS[4],
  MAILBOX_SCHEMA_STATEMENTS[5],
  MAILBOX_SCHEMA_STATEMENTS[7],
] as const;

export const MAILBOX_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_mailbox.sql",
    ownedTables: ["plugin_mailbox_mailboxes", "plugin_mailbox_messages"],
    sql: `${V1_SCHEMA_STATEMENTS.join(";\n")};`,
  },
  {
    name: "0002_mailbox_icon_and_meta.sql",
    ownedTables: ["plugin_mailbox_mailboxes", "plugin_mailbox_meta"],
    sql: `${V2_MIGRATION_STATEMENTS.join(";\n")};`,
  },
  {
    name: "0003_mailbox_attachments.sql",
    ownedTables: ["plugin_mailbox_attachments"],
    sql: `${V3_MIGRATION_STATEMENTS.join(";\n")};`,
  },
  {
    name: "0004_mailbox_index_optimization.sql",
    ownedTables: ["plugin_mailbox_messages", "plugin_mailbox_attachments"],
    sql: `${V4_INDEX_OPTIMIZATION_STATEMENTS.join(";\n")};`,
  },
];

const ensuredDbs = new WeakSet<object>();
const inFlightEnsures = new WeakMap<object, Promise<void>>();

async function runEnsureMailboxTables(db: RinD1Database): Promise<void> {
  if (typeof db.batch === "function") {
    await db.batch(ENSURE_SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of ENSURE_SCHEMA_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
  const colsRes = await db
    .prepare("PRAGMA table_info(plugin_mailbox_mailboxes)")
    .all<{ name: string }>();
  const colNames = new Set((colsRes.results ?? []).map((c) => c.name));
  if (!colNames.has("icon")) {
    await db
      .prepare("ALTER TABLE plugin_mailbox_mailboxes ADD COLUMN icon TEXT DEFAULT '' NOT NULL")
      .run();
  }
  if (!colNames.has("color")) {
    await db
      .prepare("ALTER TABLE plugin_mailbox_mailboxes ADD COLUMN color TEXT DEFAULT '' NOT NULL")
      .run();
  }
  ensuredDbs.add(db);
}

export async function ensureMailboxTables(db: RinD1Database): Promise<void> {
  if (ensuredDbs.has(db)) return;
  const existing = inFlightEnsures.get(db);
  if (existing) return existing;

  const task = runEnsureMailboxTables(db).finally(() => {
    inFlightEnsures.delete(db);
  });
  inFlightEnsures.set(db, task);
  return task;
}

export default MAILBOX_MIGRATIONS;

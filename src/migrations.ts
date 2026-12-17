import type { RinD1Database } from "@openrin/contracts";
import type { PluginMigration } from "@openrin/plugin-kernel/server";

const MAILBOX_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS plugin_mailbox_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  label TEXT DEFAULT '' NOT NULL,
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
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_mailbox_received_idx ON plugin_mailbox_messages (mailbox_id, received_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS plugin_mailbox_messages_mailbox_read_idx ON plugin_mailbox_messages (mailbox_id, is_read)",
] as const;

export const MAILBOX_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_mailbox.sql",
    ownedTables: ["plugin_mailbox_mailboxes", "plugin_mailbox_messages"],
    sql: `${MAILBOX_SCHEMA_STATEMENTS.join(";\n")};`,
  },
];

const ensuredDbs = new WeakSet<object>();

export async function ensureMailboxTables(db: RinD1Database): Promise<void> {
  if (ensuredDbs.has(db)) return;
  for (const sql of MAILBOX_SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  ensuredDbs.add(db);
}

export default MAILBOX_MIGRATIONS;

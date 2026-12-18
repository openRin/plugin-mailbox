# Mailbox Plugin

`mailbox` (`@openrin/plugin-mailbox`, repo `openRin/plugin-mailbox`) is the official Cloudflare Email Routing receiver and admin-only three-panel inbox plugin for Rin. It hooks directly into the Rin Worker's `email()` handler (`services: ["email"]`), parses raw MIME messages natively on Cloudflare Workers, sanitizes HTML bodies, tiers attachments across R2 and D1, and diagnoses DNS MX and Email Routing rules.

## Architecture & Directory Layout

```text
plugin-mailbox/
├── rin.plugin.json
├── package.json
├── README.md
├── docs/
│   ├── zh_CN/index.md
│   └── en_US/index.md
└── src/
    ├── server.ts                    # Server entry: /v1/admin/mailbox routes & email.register("mailbox:receive")
    ├── admin.ts                     # Admin entry: i18n messages, /mailbox route & sidebar nav item
    ├── migrations.ts                # 3 versioned D1 migrations + idempotent ensureMailboxTables()
    ├── server/
    │   ├── routes.ts                # Admin REST endpoints for mailboxes, messages, attachments & diagnostics
    │   ├── batch-delete.ts          # Chunked D1/R2 batch delete & TASK_QUEUE background offload helpers
    │   ├── mime-parser.ts           # Workers-native multipart MIME parser, cid mapping & HTML sanitization
    │   ├── mime-decode.ts           # RFC-2047/RFC-2231 decoding, Base64/QP & email normalization
    │   ├── attachments.ts           # R2/D1 tiered attachment storage, safe inline serving & R2 cleanup
    │   ├── routing-check.ts         # DoH MX lookup, inbound telemetry & Cloudflare API routing audit
    │   └── types.ts                 # Icon/color enums & complete DTO contracts
    └── admin/
        ├── MailboxPage.vue          # Three-panel flat inbox layout (wide + flush)
        ├── MailboxSidebar.vue       # Pane 1: mailboxes, custom icons/colors & unread counters
        ├── MessageListPane.vue      # Pane 2: search, unread filter & batch-delete list
        ├── EmailDetailPanel.vue     # Pane 3: sandboxed HTML/Text/Headers viewer & attachment lightbox
        ├── MailboxFormDialog.vue    # Create/edit mailbox dialog
        ├── MailboxSetupDialog.vue   # Cloudflare Email Routing setup & diagnostics dialog
        ├── MailboxStatusBanner.vue  # Routing health status banner
        ├── api.ts                   # Admin API client
        └── i18n.ts                  # Built-in translations (en, zh-CN, zh-TW, ja)
```

### Attachment Storage & Safe Delivery (`server/attachments.ts`)

- **Automatic R2 detection**: Checks `MEDIA_BUCKET`, `R2_BUCKET`, `R2`, and any other non-reserved R2 binding (ignoring `DB`, `ASSETS`, `SITE_BUCKET`, and `MIRROR_BUCKET`).
- **Tiered limits**:
  - With R2 bound: attachments `<= 8 MB` (`MAX_R2_ATTACHMENT_BYTES`) are stored at `mailbox/att/<messageId>/<idx>-<filename>`.
  - Without R2 (or on R2 write failure): attachments `<= 700 KB` (`MAX_D1_ATTACHMENT_BYTES`) are stored as Base64 in `plugin_mailbox_attachments.content_base64`.
- **Sandboxed serving**: `GET /messages/:id/attachments/:attId` always responds with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: private, max-age=300`. Inline rendering (`?inline=1`) is allowed only for safe image MIME types and `application/pdf`.
- **Cascading R2 cleanup**: Deleting a single message, batch-deleting messages, or deleting a mailbox chunks D1 queries (`<= 80` bound parameters) and R2 deletes (`<= 500` keys per call) before removing rows.

## Manifest & Capabilities

| Field | Value |
| --- | --- |
| `manifestVersion` | `2` |
| `id` | `mailbox` |
| `kind` | `plugin` |
| `defaultEnabled` | `true` |
| `server` | `./src/server.ts` |
| `admin` | `./src/admin.ts` |
| `migrations` | `./src/migrations.ts` |
| `ownedTables` | `["plugin_mailbox_mailboxes", "plugin_mailbox_messages", "plugin_mailbox_meta", "plugin_mailbox_attachments"]` |
| `serverCapabilities.routes` | `["/v1/admin/mailbox"]` |
| `serverCapabilities.services` | `["email", "queue"]` |

Server dependencies: `inject: { required: ["db", "router", "email"], optional: ["queue"] }`.

## HTTP API & Email Handler Contracts

### Cloudflare Email Handler (`mailbox:receive`)

`src/server.ts` registers `email.register("mailbox:receive", ...)`:

1. Ensures schema exists via `ensureMailboxTables(db)`.
2. Normalizes `message.to` and looks up `plugin_mailbox_mailboxes`:
   - Invalid address -> records `rejected_invalid` telemetry and calls `message.setReject("Invalid recipient address")`.
   - Unknown mailbox -> records `rejected_unknown` telemetry and calls `message.setReject("Mailbox does not exist or is disabled")`.
   - Disabled mailbox (`enabled !== 1`) -> records `rejected_disabled` telemetry and rejects.
3. Parses the raw MIME message via `parseInboundEmail(message)`, inserts into `plugin_mailbox_messages` and `plugin_mailbox_attachments` (plus optional R2), and records `accepted` telemetry.

### Admin HTTP API

Mounted at `/api/v1/admin/mailbox`, restricted strictly to `user.role === "admin"`, with `X-Rin-Cache-Scope: none`:

| Method & Path | Description |
| --- | --- |
| `GET /api/v1/admin/mailbox/mailboxes` | Lists mailboxes with `totalCount`, `unreadCount`, `lastReceivedAt`, plus `suggestedDomain` and inbound `telemetry`. |
| `GET /api/v1/admin/mailbox/routing-status` | Checks up to 5 domains via Cloudflare DoH MX (`*.mx.cloudflare.net`) and optional Cloudflare API (`CF_API_TOKEN` / `CF_ZONE_ID`), returning overall state (`connected`, `unverified`, `mx_missing`, `no_worker_rule`, `no_enabled_mailbox`, or `check_failed`). |
| `POST /api/v1/admin/mailbox/mailboxes` | Creates a mailbox with `address`, `label`, `icon` (15 preset icons), `color` (7 tones), and `enabled`. Returns `409 CONFLICT` on duplicate address. |
| `PATCH /api/v1/admin/mailbox/mailboxes/:id` | Updates label, icon, color, or enabled toggle. |
| `DELETE /api/v1/admin/mailbox/mailboxes/:id` | Deletes a mailbox, its messages, and its R2 attachments. |
| `GET /api/v1/admin/mailbox/mailboxes/:id/messages` | Paginated message list supporting `?q=` (subject/from/snippet search), `?unreadOnly=1`, `?limit=` (1–100, default 30), and `?offset=`. |
| `POST /api/v1/admin/mailbox/mailboxes/:id/mark-all-read` | Marks all unread messages in a mailbox as read. |
| `GET /api/v1/admin/mailbox/messages/:id` | Fetches full message detail and attachment metadata; automatically marks read unless `?markRead=0`. |
| `GET /api/v1/admin/mailbox/messages/:id/attachments/:attId` | Streams attachment binary; supports `?inline=1` for safe images and PDFs. |
| `PATCH /api/v1/admin/mailbox/messages/:id` | Toggles read state (`{ isRead: boolean }`). |
| `POST /api/v1/admin/mailbox/messages/batch-delete` | Deletes up to 1000 messages (`{ ids: number[] }`) with chunked D1/R2 cleanup; executes synchronously (`200`) for `<= 80` messages (or when `TASK_QUEUE` is absent), or offloads 80-item `mailbox:batch-delete` chunks to `TASK_QUEUE` (`202`). |
| `DELETE /api/v1/admin/mailbox/messages/:id` | Deletes a single message and cleans up R2 attachments. |

## Database Tables & Migrations

Defined in `src/migrations.ts` (`0001_init_mailbox.sql`, `0002_mailbox_icon_and_meta.sql`, `0003_mailbox_attachments.sql`):

| Table | Key Columns & Indexes | Purpose |
| --- | --- | --- |
| `plugin_mailbox_mailboxes` | `id`, `address` (UNIQUE), `label`, `icon`, `color`, `enabled`, `created_at`, `updated_at` | Configured receiving addresses. |
| `plugin_mailbox_messages` | `id`, `mailbox_id` (FK CASCADE), `message_id`, `from_address`, `from_name`, `to_address`, `cc_json`, `reply_to`, `subject`, `snippet`, `text_body`, `html_body`, `headers_json`, `attachments_json`, `raw_size`, `is_read`, `received_at` | Parsed inbound emails; indexed on `(mailbox_id, received_at DESC, id DESC)` and `(mailbox_id, is_read)`. |
| `plugin_mailbox_meta` | `key` (PK), `value`, `updated_at` | Inbound telemetry (`last_inbound_at`, `last_inbound_to`, `last_inbound_domain`, `last_inbound_status`, `total_inbound_count`). |
| `plugin_mailbox_attachments` | `id`, `message_id` (FK CASCADE), `filename`, `content_type`, `content_id`, `disposition`, `size`, `storage_key`, `content_base64`, `created_at` | Attachment metadata & D1 fallback payloads; indexed on `(message_id, id)`. |

## Installation & Local Development

1. Add the plugin to `RIN_PLUGINS` (or `rin.config.ts`):

```bash
RIN_PLUGINS="openRin/plugin-mailbox#main"
```

2. In **Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules**, route target addresses (or Catch-All) using **Send to a Worker** pointed at your Rin Worker (for example, route `contact@blog.example.com` to Worker `my-rin-blog`).
3. Optional configuration:
   - `CF_API_TOKEN` (Zone Read + Email Routing Rules Read) and `CF_ZONE_ID` to enable Cloudflare API rule verification in the diagnostics panel.
   - An R2 binding (such as `MEDIA_BUCKET`) to raise attachment storage from 700 KB (D1) to 8 MB (R2).
4. Open **Admin -> System -> Mailbox** (`/admin/mailbox`, e.g. `https://blog.example.com/admin/mailbox`) and create at least one enabled mailbox (such as `contact@blog.example.com`) to start receiving mail.

### Local Verification

```bash
bun install
bun run check
bun run test
```

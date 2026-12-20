# Mailbox Plugin

`mailbox` (`@openrin/plugin-mailbox`) is the official Cloudflare Email Routing receiver and admin-only three-panel inbox plugin for Rin. It parses raw MIME messages natively on Cloudflare Workers, sanitizes HTML bodies, tiers attachments across R2 and D1, and diagnoses DNS MX and Email Routing rules.

- **Three-panel admin inbox**: Manage multiple custom mailboxes (icons, colors, unread counters), search/filter unread messages, batch-delete, and inspect sandboxed HTML/text/raw headers.
- **Tiered attachment limits**:
  - With an R2 bucket bound (e.g., `MEDIA_BUCKET`): up to **8 MB** per attachment;
  - Without R2 (or on R2 fallback to D1): up to **700 KB** per attachment.
- **Routing diagnostics**: Built-in DoH MX verification plus optional Cloudflare API rule inspection.

## Preview

![Mailbox three-panel admin inbox showing mailbox list, message search, HTML preview, and attachments](/screenshots/plugin-mailbox-inbox.webp)

## Installation & Setup

### 1. Install the Plugin

- **One-click in Admin**: Open **Admin → Modules**, find `openRin/plugin-mailbox` in the community catalog, install, and redeploy;
- **Or via environment variable** (`RIN_PLUGINS` / `rin.config.ts`):

```bash
RIN_PLUGINS="openRin/plugin-mailbox#main"
```

### 2. Configure Cloudflare Email Routing

In **Cloudflare Dashboard → Email → Email Routing → Routing Rules**, route target addresses (or Catch-All) using **Send to a Worker** pointed at your Rin Worker (e.g., route `contact@blog.example.com` to Worker `my-rin-blog`).

### 3. Optional Configuration & First Mailbox

| Option | Purpose |
| :--- | :--- |
| `CF_API_TOKEN` | Optional env var (`Zone Read` + `Email Routing Rules Read`) enabling Cloudflare API rule verification |
| `CF_ZONE_ID` | Optional env var paired with `CF_API_TOKEN` to specify the target DNS zone ID |
| R2 binding (e.g. `MEDIA_BUCKET`) | Optional storage binding raising the attachment limit from 700 KB (D1) to 8 MB (R2) |

> [!TIP]
> After deploying, open **Admin → System → Mailbox** (`/admin/mailbox`) and create at least one enabled mailbox (such as `contact@blog.example.com`) to start receiving email.

<details>
<summary>Developer Reference: Manifest, Email Handler, 12 Admin API Routes & 4-Table DB Schema</summary>

### Manifest & Capabilities (`rin.plugin.json`)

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

### Cloudflare Email Handler (`mailbox:receive`)

`src/server.ts` registers `email.register("mailbox:receive", ...)`:

1. Ensures schema exists via `ensureMailboxTables(db)`.
2. Normalizes `message.to` and looks up `plugin_mailbox_mailboxes`:
   - Invalid address → records `rejected_invalid` telemetry and rejects;
   - Unknown mailbox → records `rejected_unknown` telemetry and rejects;
   - Disabled mailbox (`enabled !== 1`) → records `rejected_disabled` telemetry and rejects.
3. Parses MIME via `parseInboundEmail(message)`, inserts into `plugin_mailbox_messages` and `plugin_mailbox_attachments` (plus optional R2), and records `accepted` telemetry.

### Attachment Storage & Sandboxed Delivery

- **Automatic R2 detection**: Checks `MEDIA_BUCKET`, `R2_BUCKET`, `R2`, and any other non-reserved R2 binding (ignoring `DB`, `ASSETS`, `SITE_BUCKET`, and `MIRROR_BUCKET`).
- **Storage layout**: R2 keys use `mailbox/att/<messageId>/<idx>-<filename>` (`<= 8 MB`); D1 fallback stores Base64 in `plugin_mailbox_attachments.content_base64` (`<= 700 KB`).
- **Sandboxed headers**: `GET /messages/:id/attachments/:attId` always responds with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: private, max-age=300`. Inline preview (`?inline=1`) is limited to safe image MIME types and `application/pdf`.
- **Cascading R2 cleanup**: Single, batch, and mailbox deletions chunk D1 queries (`<= 80` params) and R2 deletes (`<= 500` keys per call).

### Admin HTTP API (12 Routes)

Mounted at `/api/v1/admin/mailbox`, restricted strictly to `user.role === "admin"`, with `X-Rin-Cache-Scope: none`:

| Method & Path | Description |
| --- | --- |
| `GET /api/v1/admin/mailbox/mailboxes` | Lists mailboxes with `totalCount`, `unreadCount`, `lastReceivedAt`, plus `suggestedDomain` and inbound `telemetry`. |
| `GET /api/v1/admin/mailbox/routing-status` | Checks up to 5 domains via Cloudflare DoH MX (`*.mx.cloudflare.net`) and optional Cloudflare API (`CF_API_TOKEN` / `CF_ZONE_ID`), returning `connected`, `unverified`, `mx_missing`, `no_worker_rule`, `no_enabled_mailbox`, or `check_failed`. |
| `POST /api/v1/admin/mailbox/mailboxes` | Creates a mailbox with `address`, `label`, `icon` (15 presets), `color` (7 tones), and `enabled`. Returns `409 CONFLICT` on duplicate address. |
| `PATCH /api/v1/admin/mailbox/mailboxes/:id` | Updates label, icon, color, or enabled toggle. |
| `DELETE /api/v1/admin/mailbox/mailboxes/:id` | Deletes a mailbox, its messages, and its R2 attachments. |
| `GET /api/v1/admin/mailbox/mailboxes/:id/messages` | Paginated message list supporting `?q=`, `?unreadOnly=1`, `?limit=` (1–100, default 30), and `?offset=`. |
| `POST /api/v1/admin/mailbox/mailboxes/:id/mark-all-read` | Marks all unread messages in a mailbox as read. |
| `GET /api/v1/admin/mailbox/messages/:id` | Fetches full message detail and attachment metadata; automatically marks read unless `?markRead=0`. |
| `GET /api/v1/admin/mailbox/messages/:id/attachments/:attId` | Streams attachment binary; supports `?inline=1` for safe images and PDFs. |
| `PATCH /api/v1/admin/mailbox/messages/:id` | Toggles read state (`{ isRead: boolean }`). |
| `POST /api/v1/admin/mailbox/messages/batch-delete` | Deletes up to 1000 messages (`{ ids: number[] }`); executes synchronously (`200`) for `<= 80` messages (or when `TASK_QUEUE` is absent), or offloads 80-item `mailbox:batch-delete` chunks to `TASK_QUEUE` (`202`). |
| `DELETE /api/v1/admin/mailbox/messages/:id` | Deletes a single message and cleans up R2 attachments. |

### Database Tables & Migrations (4 Tables)

Defined in `src/migrations.ts` (`0001_init_mailbox.sql`, `0002_mailbox_icon_and_meta.sql`, `0003_mailbox_attachments.sql`):

| Table | Key Columns & Indexes | Purpose |
| --- | --- | --- |
| `plugin_mailbox_mailboxes` | `id`, `address` (UNIQUE), `label`, `icon`, `color`, `enabled`, `created_at`, `updated_at` | Configured receiving addresses. |
| `plugin_mailbox_messages` | `id`, `mailbox_id` (FK CASCADE), `message_id`, `from_address`, `from_name`, `to_address`, `cc_json`, `reply_to`, `subject`, `snippet`, `text_body`, `html_body`, `headers_json`, `attachments_json`, `raw_size`, `is_read`, `received_at` | Parsed inbound emails; indexed on `(mailbox_id, received_at DESC, id DESC)` and `(mailbox_id, is_read)`. |
| `plugin_mailbox_meta` | `key` (PK), `value`, `updated_at` | Inbound telemetry (`last_inbound_at`, `last_inbound_to`, `last_inbound_domain`, `last_inbound_status`, `total_inbound_count`). |
| `plugin_mailbox_attachments` | `id`, `message_id` (FK CASCADE), `filename`, `content_type`, `content_id`, `disposition`, `size`, `storage_key`, `content_base64`, `created_at` | Attachment metadata & D1 fallback payloads; indexed on `(message_id, id)`. |

### Local Verification

```bash
bun install
bun run check
bun run test
```

</details>

# Mailbox 收件箱插件

`mailbox`（`@openrin/plugin-mailbox`）是 OpenRin 官方的 Cloudflare Email Routing 邮件接收与管理员专用三栏收件箱插件。它在边缘原生解析 MIME 邮件、清洗 HTML 正文、分级存储附件，并提供域名 MX 与 Email Routing 规则诊断。

- **管理员三栏扁平收件箱**：自定义多个收件邮箱（图标/色板/未读计数）、全文搜索、仅看未读、批量删除与沙箱邮件预览。
- **附件分级存储上限**：
  - 绑定 R2 存储桶（如 `MEDIA_BUCKET`）时：单个附件支持最大 **8 MB**；
  - 未绑定 R2（或写入失败回退 D1）时：单个附件支持最大 **700 KB**。
- **路由健康诊断**：内置 DoH MX 查询与可选 Cloudflare API 规则核验，一键定位收信异常。

## 界面预览

![Mailbox 三栏收件箱后台界面，展示邮箱列表、邮件检索与 HTML 正文及附件预览](/screenshots/plugin-mailbox-inbox.webp)

## 安装与配置

### 1. 安装插件

- **管理后台一键安装**：前往 **管理后台 → 模块** 的社区插件列表，点击安装 `openRin/plugin-mailbox` 并触发构建部署；
- **或通过环境变量安装**（`RIN_PLUGINS` / `rin.config.ts`）：

```bash
RIN_PLUGINS="openRin/plugin-mailbox#main"
```

### 2. 配置 Cloudflare Email Routing

部署完成后，前往 **Cloudflare Dashboard → Email → Email Routing → Routing Rules**，将目标地址或 Catch-All 规则设置为 **Send to a Worker**，并指向你的 Rin Worker（例如将 `contact@blog.example.com` 路由到 Worker `my-rin-blog`）。

### 3. 可选配置与启用收信

| 配置项 | 说明 |
| :--- | :--- |
| `CF_API_TOKEN` | 可选环境变量（需 `Zone Read` + `Email Routing Rules Read` 权限），开启后台 Cloudflare API 精确规则检测 |
| `CF_ZONE_ID` | 可选环境变量，配合 `CF_API_TOKEN` 指定要核验的域名 Zone ID |
| R2 存储桶绑定（如 `MEDIA_BUCKET`） | 可选绑定，将附件存储上限从 700 KB 提升至 8 MB |

> [!TIP]
> 部署后进入管理后台「系统 → 邮箱收件箱」（`/admin/mailbox`），创建至少一个启用状态的邮箱地址（例如 `contact@blog.example.com`）即可开始收信。

<details>
<summary>开发者参考：清单、Email Handler、12 条管理端 API 与 4 张数据库表</summary>

### 清单与能力声明（`rin.plugin.json`）

| 字段 | 值 |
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

服务端依赖声明：`inject: { required: ["db", "router", "email"], optional: ["queue"] }`。

### Cloudflare Email Handler（`mailbox:receive`）

`src/server.ts` 通过 `email.register("mailbox:receive", ...)` 处理入站邮件：

1. 调用 `ensureMailboxTables(db)` 确保表结构就绪。
2. 规范化收件人 `message.to` 并查询 `plugin_mailbox_mailboxes`：
   - 地址非法 → 记录遥测 `rejected_invalid` 并拒收；
   - 邮箱不存在 → 记录遥测 `rejected_unknown` 并拒收；
   - 邮箱已暂停（`enabled !== 1`）→ 记录遥测 `rejected_disabled` 并拒收。
3. 校验通过后解析 MIME 邮件，写入 `plugin_mailbox_messages`、`plugin_mailbox_attachments`（及可选 R2），最后记录遥测 `accepted`。

### 附件存储与安全预览策略

- **自动探测 R2**：依次检查 `MEDIA_BUCKET`、`R2_BUCKET`、`R2` 及其余非保留 R2 绑定（排除 `DB`、`ASSETS`、`SITE_BUCKET`、`MIRROR_BUCKET`）。
- **R2 路径**：`mailbox/att/<messageId>/<idx>-<filename>`（`<= 8 MB`）；回退 D1 时以 Base64 写入 `plugin_mailbox_attachments.content_base64`（`<= 700 KB`）。
- **安全下载与内联头**：`GET /messages/:id/attachments/:attId` 始终返回 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox` 与 `Cache-Control: private, max-age=300`；仅 `?inline=1` 且 MIME 位于安全图片/PDF 白名单时允许内联预览。
- **级联清理**：删除单封邮件、批量删除或删除邮箱时，按 D1 参数上限（每批 `<= 80`）与 R2 批量上限（每批 `<= 500`）分块清理 R2 对象。

### 管理端 HTTP API（12 条路由）

所有路由挂载于 `/api/v1/admin/mailbox`，强制校验 `user.role === "admin"` 并设置 `X-Rin-Cache-Scope: none`：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/admin/mailbox/mailboxes` | 返回所有邮箱（含 `totalCount`、`unreadCount`、`lastReceivedAt`）、建议域名 `suggestedDomain` 与入站遥测 `telemetry`。 |
| `GET /api/v1/admin/mailbox/routing-status` | 对最多 5 个邮箱域名并发执行 DoH MX 查询（验证 `*.mx.cloudflare.net`）及可选 Cloudflare API 规则检查，返回 `connected` \| `unverified` \| `mx_missing` \| `no_worker_rule` \| `no_enabled_mailbox` \| `check_failed`。 |
| `POST /api/v1/admin/mailbox/mailboxes` | 新建邮箱，支持 `address`、`label`、`icon`（15 种预设）、`color`（7 种色板）与 `enabled`。重复地址返回 `409 CONFLICT`。 |
| `PATCH /api/v1/admin/mailbox/mailboxes/:id` | 更新邮箱标签、图标、颜色或启停状态。 |
| `DELETE /api/v1/admin/mailbox/mailboxes/:id` | 删除邮箱并级联清理所属邮件与 R2 附件。 |
| `GET /api/v1/admin/mailbox/mailboxes/:id/messages` | 分页查询邮件，支持 `?q=`、`?unreadOnly=1`、`?limit=`（1–100，默认 30）、`?offset=`。 |
| `POST /api/v1/admin/mailbox/mailboxes/:id/mark-all-read` | 将指定邮箱全部未读邮件标为已读。 |
| `GET /api/v1/admin/mailbox/messages/:id` | 获取邮件详情与附件清单；默认自动标记已读（传入 `?markRead=0` 可保持未读）。 |
| `GET /api/v1/admin/mailbox/messages/:id/attachments/:attId` | 下载附件二进制；传入 `?inline=1` 可安全内联预览图片或 PDF。 |
| `PATCH /api/v1/admin/mailbox/messages/:id` | 更新单封邮件已读状态（`{ isRead: boolean }`）。 |
| `POST /api/v1/admin/mailbox/messages/batch-delete` | 批量删除最多 1000 封邮件（`{ ids: number[] }`）；`<= 80` 封（或未绑定 `TASK_QUEUE`）同步执行返回 `200`，超过 80 封且已绑定 `TASK_QUEUE` 时按 80 封分片投递 `mailbox:batch-delete` 任务并返回 `202`。 |
| `DELETE /api/v1/admin/mailbox/messages/:id` | 删除单封邮件并清理 R2 附件。 |

### 数据库表与迁移（4 张表）

迁移文件：`src/migrations.ts`（`0001_init_mailbox.sql`、`0002_mailbox_icon_and_meta.sql`、`0003_mailbox_attachments.sql`）：

| 表名 | 核心字段与索引 | 说明 |
| --- | --- | --- |
| `plugin_mailbox_mailboxes` | `id`, `address` (UNIQUE), `label`, `icon`, `color`, `enabled`, `created_at`, `updated_at` | 管理员配置的收件地址清单。 |
| `plugin_mailbox_messages` | `id`, `mailbox_id` (FK CASCADE), `message_id`, `from_address`, `from_name`, `to_address`, `cc_json`, `reply_to`, `subject`, `snippet`, `text_body`, `html_body`, `headers_json`, `attachments_json`, `raw_size`, `is_read`, `received_at` | 邮件主体表，索引 `(mailbox_id, received_at DESC, id DESC)` 与 `(mailbox_id, is_read)`。 |
| `plugin_mailbox_meta` | `key` (PK), `value`, `updated_at` | 入站遥测键值表（`last_inbound_at`、`last_inbound_to`、`last_inbound_domain`、`last_inbound_status`、`total_inbound_count`）。 |
| `plugin_mailbox_attachments` | `id`, `message_id` (FK CASCADE), `filename`, `content_type`, `content_id`, `disposition`, `size`, `storage_key`, `content_base64`, `created_at` | 附件元数据与小文件载荷表，索引 `(message_id, id)`。 |

### 本地开发与测试

```bash
bun install
bun run check
bun run test
```

</details>

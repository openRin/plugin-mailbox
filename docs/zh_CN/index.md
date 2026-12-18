# Mailbox 收件箱插件

`mailbox`（包名 `@openrin/plugin-mailbox`，仓库 `openRin/plugin-mailbox`）是 OpenRin 官方的 Cloudflare Email Routing 邮件接收与管理员专用三栏扁平化收件箱插件。它直接接入 Rin Worker 的 `email()` 事件处理器（`services: ["email"]`），在边缘原生解析 MIME 邮件、清洗 HTML 正文、自动分级存储附件（优先 R2，小附件自动回退 D1），并提供域名 MX 与 Cloudflare Email Routing 规则诊断。

## 架构与目录结构

```text
plugin-mailbox/
├── rin.plugin.json
├── package.json
├── README.md
├── docs/
│   ├── zh_CN/index.md
│   └── en_US/index.md
└── src/
    ├── server.ts                    # 服务端入口：挂载 /v1/admin/mailbox 与 email.register("mailbox:receive")
    ├── admin.ts                     # 管理端入口：注入多语言词条、/mailbox 路由与侧边栏导航
    ├── migrations.ts                # 3 个版本化 D1 迁移及幂等自愈函数 ensureMailboxTables
    ├── server/
    │   ├── routes.ts                # 邮箱、邮件、附件与路由诊断全部管理员 HTTP 路由
    │   ├── batch-delete.ts          # D1/R2 分块批量删除与 TASK_QUEUE 后台卸载辅助函数
    │   ├── mime-parser.ts           # Workers 原生 MIME 多部分解析、cid 关联与 HTML 清洗
    │   ├── mime-decode.ts           # RFC-2047/RFC-2231 头部解码、Base64/Quoted-Printable 与邮箱规范化
    │   ├── attachments.ts           # R2/D1 双后端附件读写、安全内联预览与级联清理
    │   ├── routing-check.ts         # DoH MX 记录检查、入站遥测统计与 Cloudflare API 路由校验
    │   └── types.ts                 # 图标/色板枚举与完整 DTO 类型
    └── admin/
        ├── MailboxPage.vue          # 三栏扁平化收件箱主视图（wide + flush 布局）
        ├── MailboxSidebar.vue       # 第一栏：自定义邮箱列表、图标/配色与未读计数
        ├── MessageListPane.vue      # 第二栏：搜索、仅看未读过滤与批量删除邮件列表
        ├── EmailDetailPanel.vue     # 第三栏：沙箱 HTML / 纯文本 / 原始头部切换与附件预览灯箱
        ├── MailboxFormDialog.vue    # 新建/编辑邮箱弹窗
        ├── MailboxSetupDialog.vue   # Cloudflare Email Routing 配置向导与诊断弹窗
        ├── MailboxStatusBanner.vue  # 顶部路由健康状态提示条
        ├── api.ts                   # 管理端 API 封装
        └── i18n.ts                  # 多语言词条（en / zh-CN / zh-TW / ja）
```

### 附件存储与安全预览策略（`server/attachments.ts`）

- **自动探测 R2**：依次检查 `MEDIA_BUCKET`、`R2_BUCKET`、`R2` 及其余非保留 R2 绑定（排除 `DB`、`ASSETS`、`SITE_BUCKET`、`MIRROR_BUCKET`）。
- **分级阈值**：
  - 绑定了 R2 时，体积 `<= 8 MB`（`MAX_R2_ATTACHMENT_BYTES`）写入 R2，键名为 `mailbox/att/<messageId>/<idx>-<filename>`；
  - 未绑定 R2 或 R2 写入失败时，体积 `<= 700 KB`（`MAX_D1_ATTACHMENT_BYTES`）以 Base64 存入 `plugin_mailbox_attachments.content_base64`。
- **安全下载与内联头**：`GET /messages/:id/attachments/:attId` 始终附加 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox` 与 `Cache-Control: private, max-age=300`；仅当 `?inline=1` 且 MIME 位于安全图片/PDF 白名单时使用 `inline` 处置方式。
- **级联清理**：删除单封邮件、批量删除或删除整个邮箱时，按 D1 参数上限（每批 `<= 80`）与 R2 批量删除上限（每批 `<= 500`）自动分块清理对应 R2 附件对象。

## 清单与能力声明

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

## HTTP API 与 Email Handler 契约

### Cloudflare Email Handler（`mailbox:receive`）

`src/server.ts` 通过 `email.register("mailbox:receive", ...)` 接收所有路由至 Rin Worker 的入站邮件：

1. 调用 `ensureMailboxTables(db)` 保障表结构就绪。
2. 规范化收件人地址 `message.to` 并在 `plugin_mailbox_mailboxes` 中查询匹配邮箱：
   - 地址非法 → 记录遥测 `rejected_invalid`，调用 `message.setReject("Invalid recipient address")`。
   - 邮箱不存在 → 记录遥测 `rejected_unknown`，调用 `message.setReject("Mailbox does not exist or is disabled")`。
   - 邮箱已暂停（`enabled !== 1`）→ 记录遥测 `rejected_disabled`，调用 `message.setReject(...)`。
3. 校验通过后执行 `parseInboundEmail(message)`，写入 `plugin_mailbox_messages` 与 `plugin_mailbox_attachments`（及可选 R2），最后记录遥测 `accepted`。

### 管理端 HTTP API

所有路由均挂载于 `/api/v1/admin/mailbox`，强制校验 `user.role === "admin"` 并设置 `X-Rin-Cache-Scope: none`：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/admin/mailbox/mailboxes` | 返回所有邮箱（含 `totalCount`、`unreadCount`、`lastReceivedAt`）、建议域名 `suggestedDomain` 与入站遥测 `telemetry`。 |
| `GET /api/v1/admin/mailbox/routing-status` | 对最多 5 个邮箱域名并发执行 Cloudflare DoH MX 查询（验证 `*.mx.cloudflare.net`）及可选 Cloudflare API（`CF_API_TOKEN` / `CF_ZONE_ID`）规则检查，返回综合状态 `connected` \| `unverified` \| `mx_missing` \| `no_worker_rule` \| `no_enabled_mailbox` \| `check_failed`。 |
| `POST /api/v1/admin/mailbox/mailboxes` | 新建邮箱，支持 `address`、`label`、`icon`（15 种预设图标）、`color`（7 种色板）与 `enabled`。重复地址返回 `409 CONFLICT`。 |
| `PATCH /api/v1/admin/mailbox/mailboxes/:id` | 更新邮箱标签、图标、颜色或启停状态。 |
| `DELETE /api/v1/admin/mailbox/mailboxes/:id` | 删除邮箱并级联清理所属邮件与 R2 附件。 |
| `GET /api/v1/admin/mailbox/mailboxes/:id/messages` | 分页查询邮件，支持 `?q=`（模糊匹配主题/发件人/摘要）、`?unreadOnly=1`、`?limit=`（1–100，默认 30）、`?offset=`。 |
| `POST /api/v1/admin/mailbox/mailboxes/:id/mark-all-read` | 将指定邮箱全部未读邮件标为已读。 |
| `GET /api/v1/admin/mailbox/messages/:id` | 获取邮件详情与附件清单；默认自动标记已读（传入 `?markRead=0` 可保持未读）。 |
| `GET /api/v1/admin/mailbox/messages/:id/attachments/:attId` | 下载附件二进制；传入 `?inline=1` 可安全内联预览图片或 PDF。 |
| `PATCH /api/v1/admin/mailbox/messages/:id` | 更新单封邮件已读状态（`{ isRead: boolean }`）。 |
| `POST /api/v1/admin/mailbox/messages/batch-delete` | 批量删除最多 1000 封邮件（`{ ids: number[] }`）并分块清理 R2 附件；`<= 80` 封（或未绑定 `TASK_QUEUE`）同步执行返回 `200`，超过 80 封且已绑定 `TASK_QUEUE` 时按 80 封分片投递 `mailbox:batch-delete` 队列任务并返回 `202`。 |
| `DELETE /api/v1/admin/mailbox/messages/:id` | 删除单封邮件并清理 R2 附件。 |

## 数据库表与迁移

迁移文件：`src/migrations.ts`（`0001_init_mailbox.sql`、`0002_mailbox_icon_and_meta.sql`、`0003_mailbox_attachments.sql`）：

| 表名 | 核心字段与索引 | 说明 |
| --- | --- | --- |
| `plugin_mailbox_mailboxes` | `id`, `address` (UNIQUE), `label`, `icon`, `color`, `enabled`, `created_at`, `updated_at` | 管理员配置的收件地址清单。 |
| `plugin_mailbox_messages` | `id`, `mailbox_id` (FK CASCADE), `message_id`, `from_address`, `from_name`, `to_address`, `cc_json`, `reply_to`, `subject`, `snippet`, `text_body`, `html_body`, `headers_json`, `attachments_json`, `raw_size`, `is_read`, `received_at` | 邮件主体表，建有 `(mailbox_id, received_at DESC, id DESC)` 与 `(mailbox_id, is_read)` 索引。 |
| `plugin_mailbox_meta` | `key` (PK), `value`, `updated_at` | 入站遥测键值表（`last_inbound_at`、`last_inbound_to`、`last_inbound_domain`、`last_inbound_status`、`total_inbound_count`）。 |
| `plugin_mailbox_attachments` | `id`, `message_id` (FK CASCADE), `filename`, `content_type`, `content_id`, `disposition`, `size`, `storage_key`, `content_base64`, `created_at` | 附件元数据与小文件载荷表，建有 `(message_id, id)` 索引。 |

## 安装、配置与本地开发

1. 在构建环境变量 `RIN_PLUGINS` 中加入插件（或在 `rin.config.ts` 中配置）：

```bash
RIN_PLUGINS="openRin/plugin-mailbox#main"
```

2. 部署后前往 **Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules**，将指定地址或 Catch-All 规则设置为 **Send to a Worker** 并指向你的 Rin Worker（例如将 `contact@blog.example.com` 路由到 Worker `my-rin-blog`）。
3. 可选环境变量：
   - `CF_API_TOKEN`（含 Zone Read + Email Routing Rules Read 权限）与 `CF_ZONE_ID`：开启后台路由状态中的 Cloudflare API 精确规则检测。
   - 绑定 R2 存储桶（如 `MEDIA_BUCKET`）可将附件存储上限从 700 KB 提升至 8 MB。
4. 进入管理后台「系统 -> 邮箱收件箱」（`/admin/mailbox`，例如 `https://blog.example.com/admin/mailbox`），创建至少一个启用状态的邮箱地址（如 `contact@blog.example.com`）即可开始收信。

### 本地开发与测试

```bash
bun install
bun run check
bun run test
```

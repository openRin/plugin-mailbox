# @openrin/plugin-mailbox

Cloudflare Email Routing receiver and admin-only three-panel flat inbox browser plugin for [Rin](https://github.com/openRin/Rin).

## Features

- **Cloudflare Email Routing Receiver**: Hooks into Rin Worker's `email()` handler (`services: ["email"]`) via `mailbox:receive` and parses raw MIME messages natively on Cloudflare Workers (UTF-8/RFC-2047/RFC-2231 headers, Base64/Quoted-Printable, multipart `text/plain` & `text/html`, inline `cid:` images, downloadable attachments, and HTML sanitization).
- **Tiered Attachment Storage & Preview**: Automatically stores attachments in optional R2 (`<= 8 MB`, probing `MEDIA_BUCKET` / `R2_BUCKET` / `R2`) or falls back to D1 (`<= 700 KB`), served with sandboxed CSP headers, direct downloads, and an inline image/PDF preview lightbox.
- **Routing Diagnostics**: Checks domain MX records (`*.mx.cloudflare.net`) via DoH, inbound `email()` telemetry, and optional Cloudflare API rules (`CF_API_TOKEN` / `CF_ZONE_ID`) to flag misconfigured domains.
- **Admin-Only Three-Panel Flat Inbox**:
  - Column 1: customizable mailbox list (15 preset icons, 7 flat colors, unread counters, pause/enable, copy, delete).
  - Column 2: searchable, unread-filterable message list with batch delete.
  - Column 3: dedicated reading pane with sandboxed HTML/Text/Headers tabs and attachment preview.

## Preview

<a href="https://docs.openrin.org/screenshots/plugin-mailbox-inbox.webp"><img src="https://docs.openrin.org/screenshots/plugin-mailbox-inbox-1440w.webp" alt="Mailbox three-panel admin inbox showing mailbox list, message search, HTML preview, and attachments" /></a>

## Installation

Add to `RIN_PLUGINS` in your Rin deployment environment:

```bash
RIN_PLUGINS="openRin/plugin-mailbox#main"
```

Then configure **Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules** (or Catch-All) to **Send to a Worker** targeting your Rin Worker, and create at least one mailbox in **Admin -> System -> Mailbox** (`/mailbox`).

## Documentation

- [中文开发文档](./docs/zh_CN/index.md)
- [English Developer Docs](./docs/en_US/index.md)

## Development

```bash
bun install
bun run check
bun run test
```

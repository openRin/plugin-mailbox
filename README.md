# @openrin/plugin-mailbox

Cloudflare Email Routing receiver and admin-only three-panel flat inbox browser plugin for [Rin](https://github.com/openRin/Rin).

## Features

- **Cloudflare Email Routing Receiver**: Hooks into Rin Worker's `email()` handler (`services: ["email"]`) and parses raw MIME messages natively on Cloudflare Workers (UTF-8/RFC-2047/RFC-2231 headers, Base64/Quoted-Printable, multipart `text/plain` & `text/html`, inline `cid:` images, downloadable attachments, and HTML sanitization).
- **Attachment Storage & Image Preview**: Automatically stores attachments in optional R2 (`<= 8 MB`) or D1 (`<= 700 KB`), with direct download links, thumbnail previews, and an inline image lightbox.
- **Routing Diagnostics**: Checks domain MX records (`*.mx.cloudflare.net`), inbound `email()` telemetry, and optional Cloudflare API routing rules to alert when a domain isn't routed to this Worker.
- **Admin-Only Three-Panel Flat Inbox**:
  - Column 1: customizable mailbox list (optional Lucide/initial icons & flat colors, unread counters, pause/enable, copy, delete).
  - Column 2: searchable, unread-filterable 3-line message list.
  - Column 3: dedicated reading pane with independent scrolling and sandboxed HTML/Text/Headers preview.

## Installation

Add to `RIN_PLUGINS` in your Rin deployment environment:

```bash
RIN_PLUGINS="openrin/plugin-mailbox"
```

Then configure **Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules** (or Catch-All) to **Send to a Worker** targeting your Rin Worker, and create at least one mailbox in **Admin -> Mailbox**.

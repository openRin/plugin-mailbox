# @openrin/plugin-mailbox

Cloudflare Email Routing receiver and admin-only two-panel inbox browser plugin for [Rin](https://github.com/openRin/Rin).

## Features

- **Cloudflare Email Routing Receiver**: Hooks into Rin Worker's `email()` handler (`services: ["email"]`) and parses raw MIME messages natively on Cloudflare Workers (UTF-8/RFC-2047 headers, Base64/Quoted-Printable, multipart `text/plain` & `text/html`, attachment metadata, and HTML sanitization).
- **Allowlist Enforcement**: Incoming emails are rejected unless a matching enabled mailbox address has been created in the Admin UI.
- **Admin-Only Two-Panel Inbox**:
  - Left panel: mailbox list with unread counters, pause/enable toggle, copy address, and delete.
  - Right panel: searchable, unread-filterable message list and sandboxed HTML/Text/Headers email preview.

## Installation

Add to `RIN_PLUGINS` in your Rin deployment environment:

```bash
RIN_PLUGINS="openrin/plugin-mailbox"
```

Then configure **Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules** (or Catch-All) to **Send to a Worker** targeting your Rin Worker, and create at least one mailbox in **Admin -> Mailbox**.

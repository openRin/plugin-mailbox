import type {
  MailboxColorId,
  MailboxIconId,
  MailboxInboundTelemetryDTO,
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxRoutingStatusDTO,
  MailboxSummaryDTO,
} from "../server/types.ts";

const BASE = "/api/v1/admin/mailbox";

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",
    cache: "no-store",
    headers,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const err = (await res.json()) as { error?: { message?: string } };
      if (err?.error?.message) message = err.error.message;
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const mailboxApi = {
  listMailboxes: () =>
    requestJson<{
      items: MailboxSummaryDTO[];
      suggestedDomain: string | null;
      telemetry?: MailboxInboundTelemetryDTO;
    }>("/mailboxes"),

  getRoutingStatus: () => requestJson<MailboxRoutingStatusDTO>("/routing-status"),

  createMailbox: (payload: {
    address: string;
    label?: string;
    icon?: MailboxIconId;
    color?: MailboxColorId;
    enabled?: boolean;
  }) =>
    requestJson<{ item: MailboxSummaryDTO }>("/mailboxes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateMailbox: (
    id: number,
    payload: {
      label?: string;
      icon?: MailboxIconId;
      color?: MailboxColorId;
      enabled?: boolean;
    },
  ) =>
    requestJson<{ item: MailboxSummaryDTO }>(`/mailboxes/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteMailbox: (id: number) =>
    requestJson<{ ok: boolean }>(`/mailboxes/${id}`, { method: "DELETE" }),

  listMessages: (
    mailboxId: number,
    params: { q?: string; unreadOnly?: boolean; limit?: number; offset?: number } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set("q", params.q.trim());
    if (params.unreadOnly) sp.set("unreadOnly", "1");
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return requestJson<{ items: MailboxMessageListItemDTO[]; total: number }>(
      `/mailboxes/${mailboxId}/messages${qs ? `?${qs}` : ""}`,
    );
  },

  markAllRead: (mailboxId: number) =>
    requestJson<{ ok: boolean }>(`/mailboxes/${mailboxId}/mark-all-read`, { method: "POST" }),

  getMessage: (id: number, markRead = true) =>
    requestJson<{ item: MailboxMessageDetailDTO }>(
      `/messages/${id}${markRead ? "" : "?markRead=0"}`,
    ),

  setMessageRead: (id: number, isRead: boolean) =>
    requestJson<{ ok: boolean; isRead: boolean }>(`/messages/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ isRead }),
    }),

  deleteMessage: (id: number) =>
    requestJson<{ ok: boolean }>(`/messages/${id}`, { method: "DELETE" }),

  batchDeleteMessages: (ids: number[]) =>
    requestJson<{
      ok: boolean;
      mode?: "sync" | "queue";
      deletedCount: number;
      queuedCount?: number;
    }>("/messages/batch-delete", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),

  getAttachmentUrl: (
    messageId: number,
    attachmentId: number,
    mode: "download" | "inline" = "download",
  ): string => `${BASE}/messages/${messageId}/attachments/${attachmentId}?${mode}=1`,

  fetchAttachmentDataUrl: async (
    messageId: number,
    attachmentId: number,
    contentType: string,
  ): Promise<string | null> => {
    try {
      const res = await fetch(
        `${BASE}/messages/${messageId}/attachments/${attachmentId}?inline=1`,
        {
          credentials: "include",
          cache: "force-cache",
        },
      );
      if (!res.ok) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      const chunkSize = 8192;
      let bin = "";
      for (let i = 0; i < bytes.length; i += chunkSize) {
        bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
      }
      const safeMime = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType.trim())
        ? contentType.trim().toLowerCase()
        : "application/octet-stream";
      return `data:${safeMime};base64,${btoa(bin)}`;
    } catch {
      return null;
    }
  },
};

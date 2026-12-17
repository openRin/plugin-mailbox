import type {
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxSummaryDTO,
} from "./types.ts";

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
    requestJson<{ items: MailboxSummaryDTO[]; suggestedDomain: string | null }>("/mailboxes"),

  createMailbox: (payload: { address: string; label?: string; enabled?: boolean }) =>
    requestJson<{ item: MailboxSummaryDTO }>("/mailboxes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateMailbox: (id: number, payload: { label?: string; enabled?: boolean }) =>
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
};

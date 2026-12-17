export const MAILBOX_ICON_IDS = [
  "",
  "letter",
  "user",
  "headset",
  "briefcase",
  "plane",
  "shield",
  "bell",
  "code",
  "globe",
  "credit-card",
  "shopping-bag",
  "heart",
  "star",
  "bot",
  "inbox",
] as const;

export type MailboxIconId = (typeof MAILBOX_ICON_IDS)[number];

export const MAILBOX_COLOR_IDS = [
  "",
  "neutral",
  "blue",
  "emerald",
  "amber",
  "rose",
  "violet",
  "cyan",
] as const;

export type MailboxColorId = (typeof MAILBOX_COLOR_IDS)[number];

export interface MailboxSummaryDTO {
  id: number;
  address: string;
  label: string;
  icon: MailboxIconId;
  color: MailboxColorId;
  enabled: boolean;
  totalCount: number;
  unreadCount: number;
  lastReceivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MailboxAttachmentDTO {
  id?: number;
  filename: string;
  contentType: string;
  contentId?: string;
  disposition?: "attachment" | "inline";
  size: number;
  downloadable: boolean;
  isImage: boolean;
}

export interface MailboxMessageListItemDTO {
  id: number;
  mailboxId: number;
  fromAddress: string;
  fromName: string;
  toAddress: string;
  subject: string;
  snippet: string;
  isRead: boolean;
  hasAttachments: boolean;
  attachmentCount: number;
  rawSize: number;
  receivedAt: string;
}

export interface MailboxMessageDetailDTO extends MailboxMessageListItemDTO {
  messageId: string;
  cc: string[];
  replyTo: string;
  textBody: string;
  htmlBody: string;
  headers: Record<string, string>;
  attachments: MailboxAttachmentDTO[];
}

export type MailboxInboundStatus =
  | "accepted"
  | "rejected_unknown"
  | "rejected_disabled"
  | "rejected_invalid";

export interface MailboxInboundTelemetryDTO {
  lastInboundAt: string | null;
  lastInboundTo: string;
  lastInboundDomain: string;
  lastInboundStatus: MailboxInboundStatus | null;
  totalInboundCount: number;
  hasReceivedAny: boolean;
}

export interface MailboxDomainDiagnosticDTO {
  domain: string;
  mxStatus: "ok" | "missing" | "error";
  mxRecords: string[];
  cfRoutingEnabled?: boolean;
  cfWorkerTargets?: string[];
  error?: string;
}

export type RoutingOverallState =
  | "connected"
  | "unverified"
  | "mx_missing"
  | "no_worker_rule"
  | "no_enabled_mailbox"
  | "check_failed";

export interface MailboxRoutingStatusDTO {
  state: RoutingOverallState;
  domains: MailboxDomainDiagnosticDTO[];
  telemetry: MailboxInboundTelemetryDTO;
  cfApiChecked: boolean;
  workerTargets: string[];
  enabledMailboxCount: number;
  totalMailboxCount: number;
  checkedAt: string;
}

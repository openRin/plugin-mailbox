export interface MailboxSummaryDTO {
  id: number;
  address: string;
  label: string;
  enabled: boolean;
  totalCount: number;
  unreadCount: number;
  lastReceivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MailboxAttachmentDTO {
  filename: string;
  contentType: string;
  size: number;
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

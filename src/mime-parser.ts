import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import {
  decodeBase64ToBytes,
  decodeBytesWithCharset,
  decodeQuotedPrintableToBytes,
  decodeRfc2047,
  normalizeEmailAddress,
  parseAddressHeader,
  parseAddressList,
} from "./mime-decode.ts";

const MAX_PARSE_BYTES = 10 * 1024 * 1024;
const MAX_MULTIPART_DEPTH = 8;
const MAX_ATTACHMENTS = 24;

export interface ParsedAttachmentMeta {
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedAttachment extends ParsedAttachmentMeta {
  contentId: string;
  disposition: "attachment" | "inline";
  bytes: Uint8Array;
}

export interface ParsedInboundEmail {
  messageId: string;
  fromAddress: string;
  fromName: string;
  toAddress: string;
  cc: string[];
  replyTo: string;
  subject: string;
  snippet: string;
  textBody: string;
  htmlBody: string;
  headers: Record<string, string>;
  attachments: ParsedAttachment[];
  rawSize: number;
}

interface MimePartAccumulator {
  textBodies: string[];
  htmlBodies: string[];
  attachments: ParsedAttachment[];
}

function parseHeadersBlock(rawHeaders: string): Map<string, string> {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, " ");
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!map.has(key)) map.set(key, val);
  }
  return map;
}

function extractHeaderParam(headerValue: string, paramName: string): string {
  const re = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, "i");
  const match = headerValue.match(re);
  return (match?.[1] ?? match?.[2] ?? "").trim();
}

function decodeRfc2231Param(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  const parts = trimmed.match(/^([^']*)'[^']*'(.*)$/);
  if (!parts) return "";
  const charset = parts[1] || "utf-8";
  const encoded = parts[2] ?? "";
  try {
    const bytes: number[] = [];
    for (let i = 0; i < encoded.length; i += 1) {
      if (encoded[i] === "%" && i + 2 < encoded.length) {
        const hex = encoded.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(Number.parseInt(hex, 16));
          i += 2;
          continue;
        }
      }
      bytes.push(encoded.charCodeAt(i) & 0xff);
    }
    return decodeBytesWithCharset(new Uint8Array(bytes), charset);
  } catch {
    return encoded;
  }
}

function extractFilename(dispositionRaw: string, contentTypeRaw: string): string {
  const extDisp = extractHeaderParam(dispositionRaw, "filename\\*");
  if (extDisp) {
    const decoded = decodeRfc2231Param(extDisp);
    if (decoded) return decoded;
  }
  const extCt = extractHeaderParam(contentTypeRaw, "name\\*");
  if (extCt) {
    const decoded = decodeRfc2231Param(extCt);
    if (decoded) return decoded;
  }
  return decodeRfc2047(
    extractHeaderParam(dispositionRaw, "filename") ||
      extractHeaderParam(contentTypeRaw, "name"),
  );
}

function splitHeaderAndBody(rawText: string): { rawHeaders: string; body: string } {
  const crlfIdx = rawText.indexOf("\r\n\r\n");
  const lfIdx = rawText.indexOf("\n\n");
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    return { rawHeaders: rawText.slice(0, crlfIdx), body: rawText.slice(crlfIdx + 4) };
  }
  if (lfIdx !== -1) {
    return { rawHeaders: rawText.slice(0, lfIdx), body: rawText.slice(lfIdx + 2) };
  }
  return { rawHeaders: rawText, body: "" };
}

function decodeBodyBytes(body: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === "base64") return decodeBase64ToBytes(body);
  if (enc === "quoted-printable") return decodeQuotedPrintableToBytes(body, false);
  return new TextEncoder().encode(body);
}

function walkMimeEntity(
  rawEntity: string,
  acc: MimePartAccumulator,
  depth = 0,
): void {
  if (depth > MAX_MULTIPART_DEPTH) return;
  const { rawHeaders, body } = splitHeaderAndBody(rawEntity);
  const headers = parseHeadersBlock(rawHeaders);
  const contentTypeRaw = headers.get("content-type") ?? "text/plain; charset=utf-8";
  const mimeType = (contentTypeRaw.split(";")[0] ?? "text/plain").trim().toLowerCase();
  const dispositionRaw = headers.get("content-disposition") ?? "";
  const disposition = (dispositionRaw.split(";")[0] ?? "").trim().toLowerCase();
  const transferEncoding = headers.get("content-transfer-encoding") ?? "";

  if (mimeType.startsWith("multipart/")) {
    const boundary = extractHeaderParam(contentTypeRaw, "boundary");
    if (!boundary) return;
    const segments = body.split(`--${boundary}`);
    for (let i = 1; i < segments.length; i += 1) {
      const seg = segments[i]!;
      if (seg.startsWith("--")) break;
      const trimmed = seg.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (trimmed) walkMimeEntity(trimmed, acc, depth + 1);
    }
    return;
  }

  const filename = extractFilename(dispositionRaw, contentTypeRaw);
  const contentId = (headers.get("content-id") ?? "").trim().replace(/^<|>$/g, "");
  const effectiveDisposition: "attachment" | "inline" =
    disposition === "inline" || (Boolean(contentId) && disposition !== "attachment")
      ? "inline"
      : "attachment";
  const bytes = decodeBodyBytes(body, transferEncoding);

  if (
    disposition === "attachment" ||
    disposition === "inline" ||
    (filename && mimeType !== "text/plain" && mimeType !== "text/html") ||
    (contentId && mimeType !== "text/plain" && mimeType !== "text/html")
  ) {
    if (acc.attachments.length < MAX_ATTACHMENTS) {
      acc.attachments.push({
        filename: filename || (contentId ? `inline-${acc.attachments.length + 1}` : "attachment"),
        contentType: mimeType,
        contentId,
        disposition: effectiveDisposition,
        size: bytes.byteLength,
        bytes,
      });
    }
    return;
  }

  const charset = extractHeaderParam(contentTypeRaw, "charset") || "utf-8";
  if (mimeType === "text/plain") {
    acc.textBodies.push(decodeBytesWithCharset(bytes, charset));
  } else if (mimeType === "text/html") {
    acc.htmlBodies.push(decodeBytesWithCharset(bytes, charset));
  } else if (acc.attachments.length < MAX_ATTACHMENTS) {
    acc.attachments.push({
      filename: filename || `part-${acc.attachments.length + 1}`,
      contentType: mimeType,
      contentId,
      disposition: effectiveDisposition,
      size: bytes.byteLength,
      bytes,
    });
  }
}

function fallbackStripUnsafeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<(?:iframe|object|embed|form)[\s\S]*?>[\s\S]*?<\/(?:iframe|object|embed|form)>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(?:"javascript:[^"]*"|'javascript:[^']*')/gi, '$1="#"');
}

async function sanitizeEmailHtml(html: string): Promise<string> {
  if (!html.trim()) return "";
  try {
    return await sanitizeRenderedHtml(fallbackStripUnsafeHtml(html));
  } catch {
    return fallbackStripUnsafeHtml(html);
  }
}

export function buildEmailSnippet(textBody: string, htmlBody: string): string {
  const source = textBody.trim()
    ? textBody
    : htmlBody
        .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ");
  const collapsed = source.replace(/\s+/g, " ").trim();
  return collapsed.length > 220 ? `${collapsed.slice(0, 217)}...` : collapsed;
}

export async function parseInboundEmail(message: InboundEmailMessage): Promise<ParsedInboundEmail> {
  const fromHeader = parseAddressHeader(message.headers.get("from") || message.from);
  const fromAddress =
    normalizeEmailAddress(fromHeader.address) ||
    normalizeEmailAddress(message.from) ||
    fromHeader.address ||
    message.from;
  const toAddress = normalizeEmailAddress(message.to) || message.to;
  const subject = decodeRfc2047(message.headers.get("subject") ?? "").trim();
  const messageId = (message.headers.get("message-id") ?? "").trim();
  const replyTo = decodeRfc2047(message.headers.get("reply-to") ?? "").trim();
  const cc = parseAddressList(message.headers.get("cc") ?? "");

  const headersObj: Record<string, string> = {};
  message.headers.forEach((value, key) => {
    headersObj[key] = decodeRfc2047(value);
  });

  const acc: MimePartAccumulator = { textBodies: [], htmlBodies: [], attachments: [] };
  if (message.rawSize <= MAX_PARSE_BYTES) {
    const buf = await new Response(message.raw).arrayBuffer();
    const rawText = new TextDecoder("latin1").decode(buf);
    walkMimeEntity(rawText, acc, 0);
  }

  const textBody = acc.textBodies.join("\n\n").trim();
  const htmlBody = await sanitizeEmailHtml(acc.htmlBodies.join("\n"));
  const snippet = buildEmailSnippet(textBody, htmlBody);

  return {
    messageId,
    fromAddress,
    fromName: fromHeader.name,
    toAddress,
    cc,
    replyTo,
    subject,
    snippet,
    textBody,
    htmlBody,
    headers: headersObj,
    attachments: acc.attachments,
    rawSize: message.rawSize || 0,
  };
}

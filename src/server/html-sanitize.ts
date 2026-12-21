import { sanitizeRenderedHtml } from "@openrin/markdown/edge";

const SAFE_CID_TOKEN_RE = /^[A-Za-z0-9._%+@=-]{1,200}$/;
const MAX_CID_PLACEHOLDERS = 64;

function isTagBoundary(code: number): boolean {
  return Number.isNaN(code) || code <= 32 || code === 62 || code === 47;
}

function matchesAsciiInsensitive(str: string, pos: number, target: string): boolean {
  if (pos + target.length > str.length) return false;
  for (let i = 0; i < target.length; i += 1) {
    const code = str.charCodeAt(pos + i);
    const lower = code >= 65 && code <= 90 ? code + 32 : code;
    if (lower !== target.charCodeAt(i)) return false;
  }
  return true;
}

function skipRawTextBlock(html: string, tagName: "script" | "style", openEnd: number): number {
  const closeToken = `</${tagName}`;
  let searchPos = openEnd;
  while (searchPos < html.length) {
    const closeIdx = html.indexOf("<", searchPos);
    if (closeIdx === -1) return html.length;
    const afterName = closeIdx + closeToken.length;
    if (
      matchesAsciiInsensitive(html, closeIdx, closeToken) &&
      isTagBoundary(html.charCodeAt(afterName))
    ) {
      const closeGt = html.indexOf(">", afterName);
      return closeGt === -1 ? html.length : closeGt + 1;
    }
    searchPos = closeIdx + 1;
  }
  return html.length;
}

function stripHtmlToText(html: string): string {
  const len = html.length;
  const parts: string[] = [];
  let i = 0;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      parts.push(html.slice(i));
      break;
    }
    if (lt > i) parts.push(html.slice(i, lt));
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) break;
    if (matchesAsciiInsensitive(html, lt, "<script") && isTagBoundary(html.charCodeAt(lt + 7))) {
      i = skipRawTextBlock(html, "script", gt + 1);
    } else if (
      matchesAsciiInsensitive(html, lt, "<style") &&
      isTagBoundary(html.charCodeAt(lt + 6))
    ) {
      i = skipRawTextBlock(html, "style", gt + 1);
    } else {
      i = gt + 1;
    }
    parts.push(" ");
  }
  return parts.join("");
}

function extractValidCidToken(rawSrc: string): string | null {
  const trimmed = rawSrc.trim();
  if (trimmed.length <= 4) return null;
  if (!matchesAsciiInsensitive(trimmed, 0, "cid:")) return null;
  const token = trimmed.slice(4);
  return SAFE_CID_TOKEN_RE.test(token) ? token : null;
}

export async function sanitizeEmailHtml(html: string): Promise<string> {
  if (!html.trim()) return "";
  try {
    if (!/cid:/i.test(html)) {
      return await sanitizeRenderedHtml(html);
    }

    const HTMLRewriterCtor = (globalThis as { HTMLRewriter?: new () => HTMLRewriter }).HTMLRewriter;
    if (typeof HTMLRewriterCtor !== "function") {
      return "";
    }

    const nonce = crypto.randomUUID().replace(/-/g, "");
    const cidByPlaceholder = new Map<string, string>();
    const placeholderByCid = new Map<string, string>();

    const prepared = await new HTMLRewriterCtor()
      .on("img", {
        element(el) {
          const rawSrc = el.getAttribute("src");
          if (!rawSrc) return;
          const token = extractValidCidToken(rawSrc);
          if (!token) return;
          let placeholder = placeholderByCid.get(token);
          if (!placeholder) {
            if (placeholderByCid.size >= MAX_CID_PLACEHOLDERS) {
              el.removeAttribute("src");
              return;
            }
            placeholder = `https://cid-placeholder.invalid/${nonce}/${placeholderByCid.size}`;
            placeholderByCid.set(token, placeholder);
            cidByPlaceholder.set(placeholder, token);
          }
          el.setAttribute("src", placeholder);
        },
      })
      .transform(new Response(html))
      .text();

    const sanitized = await sanitizeRenderedHtml(prepared);
    if (cidByPlaceholder.size === 0) {
      return sanitized;
    }

    return await new HTMLRewriterCtor()
      .on("img", {
        element(el) {
          const src = el.getAttribute("src");
          if (!src) return;
          const token = cidByPlaceholder.get(src);
          if (token) {
            el.setAttribute("src", `cid:${token}`);
          }
        },
      })
      .transform(new Response(sanitized))
      .text();
  } catch {
    return "";
  }
}

export function buildEmailSnippet(textBody: string, htmlBody: string): string {
  const source = textBody.trim() ? textBody : stripHtmlToText(htmlBody);
  const collapsed = source.replace(/\s+/g, " ").trim();
  return collapsed.length > 220 ? `${collapsed.slice(0, 217)}...` : collapsed;
}

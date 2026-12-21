const EMAIL_ADDRESS_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export interface ParsedEmailAddress {
  name: string;
  address: string;
}

export function normalizeEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/<([^<>]+)>/);
  const candidate = (angleMatch?.[1] ?? trimmed).trim().toLowerCase();
  return EMAIL_ADDRESS_RE.test(candidate) ? candidate : "";
}

export function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const normalized = (charset ?? "utf-8")
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
  try {
    return new TextDecoder(normalized || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

export function decodeBase64ToBytes(raw: string): Uint8Array {
  const clean = raw.replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

export function decodeQuotedPrintableToBytes(raw: string, underscoreAsSpace = false): Uint8Array {
  const input = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (underscoreAsSpace && ch === "_") {
      out.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < input.length) {
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const encoded = new TextEncoder().encode(ch);
    for (const byte of encoded) out.push(byte);
  }
  return new Uint8Array(out);
}

export function decodeRfc2047(raw: string): string {
  if (!raw.includes("=?")) return raw;
  const collapsed = raw.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_full, charset: string, encoding: string, text: string) => {
      const bytes =
        encoding.toUpperCase() === "B"
          ? decodeBase64ToBytes(text)
          : decodeQuotedPrintableToBytes(text, true);
      return decodeBytesWithCharset(bytes, charset);
    },
  );
}

export function parseAddressHeader(raw: string): ParsedEmailAddress {
  const decoded = decodeRfc2047(raw).trim();
  const angleIdx = decoded.lastIndexOf("<");
  const closeIdx = decoded.lastIndexOf(">");
  if (angleIdx !== -1 && closeIdx > angleIdx) {
    const addr = normalizeEmailAddress(decoded.slice(angleIdx + 1, closeIdx));
    const name = decoded
      .slice(0, angleIdx)
      .trim()
      .replace(/^["']|["']$/g, "");
    return { name, address: addr || decoded };
  }
  const addr = normalizeEmailAddress(decoded);
  return { name: "", address: addr || decoded };
}

export function parseAddressList(raw: string): string[] {
  if (!raw.trim()) return [];
  const items: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (const ch of raw) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === "," && !inQuotes) {
      const parsed = parseAddressHeader(cur);
      if (parsed.address)
        items.push(parsed.name ? `${parsed.name} <${parsed.address}>` : parsed.address);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) {
    const parsed = parseAddressHeader(cur);
    if (parsed.address)
      items.push(parsed.name ? `${parsed.name} <${parsed.address}>` : parsed.address);
  }
  return items;
}

export const MAX_D1_ATTACHMENT_BYTES = 700 * 1024;
export const MAX_R2_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const D1_IN_CLAUSE_CHUNK_SIZE = 80;
export const R2_DELETE_CHUNK_SIZE = 500;

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) return [];
  const step = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += step) {
    chunks.push(items.slice(i, i + step));
  }
  return chunks;
}

export interface R2BucketLike {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export async function deleteR2KeysChunked(
  r2: R2BucketLike,
  keys: readonly string[],
): Promise<void> {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  if (uniqueKeys.length === 0) return;
  for (const chunk of chunkArray(uniqueKeys, R2_DELETE_CHUNK_SIZE)) {
    try {
      await r2.delete(chunk);
    } catch (err) {
      console.error(
        `[plugin-mailbox] Failed to delete ${chunk.length} R2 attachment object(s):`,
        err,
      );
    }
  }
}

const PREFERRED_R2_BINDINGS = ["MEDIA_BUCKET", "R2_BUCKET", "R2"] as const;
const IGNORED_BINDINGS = new Set(["DB", "ASSETS", "SITE_BUCKET", "MIRROR_BUCKET"]);

const SAFE_INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "application/pdf",
]);

function isR2BucketLike(value: unknown): value is R2BucketLike {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.get === "function" &&
    typeof obj.put === "function" &&
    typeof obj.delete === "function" &&
    typeof obj.getWithMetadata !== "function"
  );
}

export function resolveOptionalR2(env: Record<string, unknown>): R2BucketLike | null {
  for (const name of PREFERRED_R2_BINDINGS) {
    if (isR2BucketLike(env[name])) return env[name];
  }
  for (const [name, value] of Object.entries(env)) {
    if (IGNORED_BINDINGS.has(name)) continue;
    if (isR2BucketLike(value)) return value;
  }
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function isImageContentType(contentType: string): boolean {
  return contentType.trim().toLowerCase().startsWith("image/");
}

export function isSafeInlineContentType(contentType: string): boolean {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return SAFE_INLINE_TYPES.has(mime);
}

export function sanitizeKeySegment(name: string): string {
  return (
    name
      .replace(/[^\w.-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64) || "file"
  );
}

export function buildContentDisposition(filename: string, inline: boolean): string {
  const mode = inline ? "inline" : "attachment";
  const asciiFallback =
    filename
      .replace(/[\r\n"\\]/g, "_")
      .replace(/[^\x20-\x7E]/g, "_")
      .trim() || "attachment";
  const encoded = encodeURIComponent(filename).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

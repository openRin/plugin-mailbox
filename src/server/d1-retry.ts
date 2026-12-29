import type { RinD1Database } from "@openrin/contracts";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";

const MISSING_SCHEMA_RE = /no such table|no such column/i;
const PERMANENT_D1_ERROR_RE =
  /syntax error|UNIQUE constraint|FOREIGN KEY constraint|NOT NULL constraint|CHECK constraint|no such table|no such column|daily row.*limit|exceeded.*(?:quota|limit)|storage limit|free tier|attempt to write a readonly database|SQLITE_READONLY|database is read-only/i;
const TRANSIENT_D1_ERROR_RE =
  /D1_ERROR.*(?:overload|busy|locked|timeout|reset|internal|too many|try again)|SQLITE_BUSY|SQLITE_LOCKED|network connection lost|internal error/i;

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error) return `${err.message} ${cause.message}`;
    if (typeof cause === "string" && cause) return `${err.message} ${cause}`;
    return err.message;
  }
  return String(err ?? "");
}

export function isMissingSchemaError(err: unknown): boolean {
  return MISSING_SCHEMA_RE.test(extractErrorMessage(err));
}

export function isTransientD1Error(err: unknown): boolean {
  if (isD1ReadOnlyOrQuotaError(err)) return false;
  const message = extractErrorMessage(err);
  if (PERMANENT_D1_ERROR_RE.test(message)) return false;
  return TRANSIENT_D1_ERROR_RE.test(message);
}

export interface D1RetryOptions {
  maxRetries?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function runD1WithRetry<T>(
  fn: () => Promise<T>,
  opts: D1RetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 2;
  const minDelayMs = opts.minDelayMs ?? 100;
  const maxDelayMs = opts.maxDelayMs ?? 300;
  const sleep = opts.sleep ?? defaultSleep;

  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientD1Error(err)) {
        throw err;
      }
      attempt += 1;
      const span = Math.max(0, maxDelayMs - minDelayMs);
      const delayMs = minDelayMs + Math.floor(Math.random() * (span + 1));
      await sleep(delayMs);
    }
  }
}

export async function runWithSchemaBootstrap<T>(
  db: RinD1Database,
  fn: () => Promise<T>,
  ensureSchema: (targetDb: RinD1Database) => Promise<void>,
): Promise<T> {
  try {
    return await runD1WithRetry(fn);
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    await ensureSchema(db);
    return await runD1WithRetry(fn);
  }
}

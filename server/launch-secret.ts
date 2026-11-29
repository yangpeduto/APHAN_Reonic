/**
 * Per-launch shared secret between the local Vite frontend proxy and the local Node.js API server.
 *
 * - Never exposed to the browser, HTML, JS bundle, or HTTP response bodies.
 * - Generated via `crypto.randomBytes(32)` (64 lowercase hex chars) and verified with
 *   `crypto.timingSafeEqual`.
 * - Persisted owner-only (mode 0600) under `.cache/launch-secret/port-<PORT>.key` via the
 *   symlink-safe `openSafeCache` layer so a separately started `npm run dev` / `npm run preview`
 *   process running as the same OS user can read the secret of an already-running `npm run server`.
 */
import crypto from 'node:crypto';
import { openSafeCache } from './safe-cache.ts';

export const LAUNCH_SECRET_HEADER = 'x-aphan-launch';
export const LAUNCH_SECRET_ENV = 'APHAN_LAUNCH_SECRET';
export const LAUNCH_SECRET_PATTERN = /^[0-9a-f]{64}$/;

const LAUNCH_CACHE_NAME = 'launch-secret';
const LAUNCH_ENTRY_PATTERN = /^port-\d{1,5}\.key$/;

export function isValidLaunchSecretFormat(value: unknown): value is string {
  return typeof value === 'string' && LAUNCH_SECRET_PATTERN.test(value.trim());
}

export function generateLaunchSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Constant-time verification of the `X-Aphan-Launch` header against the server's launch secret.
 * Rejects missing, duplicated (array), malformed, or mismatched values.
 */
export function verifyLaunchSecret(
  providedHeader: string | string[] | undefined,
  expectedSecret: string,
): boolean {
  if (typeof providedHeader !== 'string') return false;
  const candidate = providedHeader.trim();
  const expected = expectedSecret.trim();
  if (!LAUNCH_SECRET_PATTERN.test(candidate) || !LAUNCH_SECRET_PATTERN.test(expected)) {
    return false;
  }
  const candidateBuf = Buffer.from(candidate, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  return (
    candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)
  );
}

/** Opaque rate-limit subject fingerprint of a verified launch secret (never stores the secret itself). */
export function hashLaunchSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 32);
}

function launchEntryName(port: number): string | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `port-${port}.key`;
}

/**
 * Persists the launch secret for `port` inside `.cache/launch-secret/port-<port>.key`
 * with mode 0600 using the symlink-safe `openSafeCache` layer.
 */
export function persistLaunchSecretForPort(
  port: number,
  secret: string,
  rootDir?: string,
): boolean {
  const fileName = launchEntryName(port);
  if (!fileName || !isValidLaunchSecretFormat(secret)) return false;
  const cache = openSafeCache(LAUNCH_CACHE_NAME, {
    entryPattern: LAUNCH_ENTRY_PATTERN,
    maxEntries: 16,
    rootDir,
  });
  if (!cache) return false;
  cache.write(fileName, `${secret.trim()}\n`);
  return true;
}

/**
 * Reads the persisted launch secret for `port` via `openSafeCache` (O_NOFOLLOW + owner-only checks).
 */
export function readLaunchSecretForPort(port: number, rootDir?: string): string | null {
  const fileName = launchEntryName(port);
  if (!fileName) return null;
  const cache = openSafeCache(LAUNCH_CACHE_NAME, {
    entryPattern: LAUNCH_ENTRY_PATTERN,
    maxEntries: 16,
    rootDir,
  });
  if (!cache) return null;
  const raw = cache.read(fileName);
  if (!raw) return null;
  const candidate = raw.toString('utf8').trim();
  return isValidLaunchSecretFormat(candidate) ? candidate : null;
}

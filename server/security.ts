/**
 * Small, dependency-free safety layer for the local API server.
 *
 * - Authenticated per-process HttpOnly/SameSite=Strict cookie sessions (`crypto.randomBytes` + `timingSafeEqual`).
 * - Per-session AND global fixed-window rate limits for cost-bearing routes (never trusting `X-Forwarded-For`).
 * - Bounded rate-limit and session maps so rotating keys cannot exhaust RAM.
 * - Input caps so a single request cannot trigger hundreds of model calls or TypeError 500s.
 * - Hardened HTTP response headers & secret-redacted server logs.
 */
import crypto from 'node:crypto';
import type http from 'node:http';

export const LIMITS = {
  maxPhotosPerVisit: 40,
  maxPhotoBase64Chars: 8 * 1024 * 1024, // ~6 MB per image
  maxTotalPhotoBase64Chars: 24 * 1024 * 1024, // ~18 MB total inline base64
  maxAudioBase64Chars: 6 * 1024 * 1024, // ~4.5 MB audio note
  maxVideoBytes: 96 * 1024 * 1024, // raw upload (Content-Type: video/*), streamed to a temp file
  maxVideoBase64Chars: 4 * 1024 * 1024, // ~3 MB short clip inside JSON (larger clips use raw upload)
  maxTranscriptSegments: 600,
  maxSegmentChars: 4000,
  maxNoteChars: 2000,
  maxWarningChars: 500,
  maxLabelChars: 500, // Reonic templates contain checklist labels > 120 chars (h360Offer: 132)
  maxIdChars: 120,
  allowedImageMime: /^image\/(jpeg|png|webp|heic|heif)$/i,
  allowedAudioMime: /^audio\/(webm|wav|x-wav|ogg|mp4|mpeg|mp3)$/i,
  allowedVideoMime: /^video\/(mp4|quicktime|webm)$/i,
  allowedSttLanguages: ['de', 'en', 'fr', 'es', 'pt', 'any'] as const,
};

const MAX_BUCKETS = 4096;
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export type RouteRateLimit = {
  perSession: number;
  global: number;
  windowMs: number;
};

export type GlobalRateLimit = {
  global: number;
  windowMs: number;
};

function pruneBucketsIfNeeded(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
  if (buckets.size >= MAX_BUCKETS) {
    for (const k of buckets.keys()) {
      if (!k.endsWith('|global')) {
        buckets.delete(k);
        break;
      }
    }
    if (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
  }
}

function wouldExceedBucket(key: string, max: number, now: number): boolean {
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) return false;
  return b.count >= max;
}

function incrementBucket(key: string, windowMs: number, now: number): void {
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    if (!b) pruneBucketsIfNeeded(now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  b.count += 1;
}

/** Fixed-window limiter keyed by an arbitrary bucket key. Returns true if allowed. */
export function allowRequest(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now(),
): boolean {
  if (wouldExceedBucket(key, max, now)) return false;
  incrementBucket(key, windowMs, now);
  return true;
}

/**
 * Dual-layer rate limiter: enforces BOTH a per-session (or per-subject) limit AND a global
 * ceiling across all callers. Checks both limits before incrementing either bucket so one
 * throttled session cannot drain the global budget for other sessions.
 */
export function allowScopedRequest(
  route: string,
  subjectKey: string,
  limit: RouteRateLimit,
  now = Date.now(),
): boolean {
  const subjectBucketKey = `${route}|subject:${subjectKey}`;
  const globalBucketKey = `${route}|global`;
  if (
    wouldExceedBucket(subjectBucketKey, limit.perSession, now) ||
    wouldExceedBucket(globalBucketKey, limit.global, now)
  ) {
    return false;
  }
  incrementBucket(subjectBucketKey, limit.windowMs, now);
  incrementBucket(globalBucketKey, limit.windowMs, now);
  return true;
}

/** Read-only check whether either the subject or global rate-limit bucket is already exhausted. */
export function isScopedRateLimitExhausted(
  route: string,
  subjectKey: string,
  limit: RouteRateLimit,
  now = Date.now(),
): boolean {
  const subjectBucketKey = `${route}|subject:${subjectKey}`;
  const globalBucketKey = `${route}|global`;
  return (
    wouldExceedBucket(subjectBucketKey, limit.perSession, now) ||
    wouldExceedBucket(globalBucketKey, limit.global, now)
  );
}

/** Pure global fixed-window limiter (used for unauthenticated endpoints without IP bucketing). */
export function allowGlobalRequest(
  route: string,
  limit: GlobalRateLimit,
  now = Date.now(),
): boolean {
  const globalBucketKey = `${route}|global`;
  if (wouldExceedBucket(globalBucketKey, limit.global, now)) {
    return false;
  }
  incrementBucket(globalBucketKey, limit.windowMs, now);
  return true;
}

/** Read-only check whether a pure global rate-limit bucket is already exhausted. */
export function isGlobalRateLimitExhausted(
  route: string,
  limit: GlobalRateLimit,
  now = Date.now(),
): boolean {
  return wouldExceedBucket(`${route}|global`, limit.global, now);
}

export function resetRateLimits(): void {
  buckets.clear();
}

/**
 * Rate-limit subject identifier strictly keyed on an authenticated session ID.
 * Never falls back to socket peer IPs and never trusts `X-Forwarded-For`.
 */
export function sessionRateLimitKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/** Route → per-session (or per-token) + global caps. Every cost-bearing or state-changing POST route MUST be listed here. */
export const ROUTE_LIMITS: Record<string, RouteRateLimit> = {
  '/api/analyze': { perSession: 30, global: 90, windowMs: 10 * 60_000 },
  '/api/eval/run': { perSession: 6, global: 18, windowMs: 60 * 60_000 },
  '/api/customer-request': { perSession: 10, global: 20, windowMs: 60 * 60_000 },
  '/api/customer-request/verify': { perSession: 10, global: 120, windowMs: 10 * 60_000 },
  '/api/customer-request/upload': { perSession: 6, global: 80, windowMs: 10 * 60_000 },
  '/api/voice-note': { perSession: 30, global: 90, windowMs: 10 * 60_000 },
  '/api/voice-live-turn': { perSession: 120, global: 360, windowMs: 10 * 60_000 },
  // ~3 pieces per second while someone speaks (live speech-to-text during speech)
  '/api/voice-stt-stream': { perSession: 4000, global: 12_000, windowMs: 10 * 60_000 },
  '/api/voice-live-turn-batch': { perSession: 60, global: 180, windowMs: 10 * 60_000 },
  // Background re-check of the whole conversation: one call every ~45 s while recording.
  '/api/voice-review': { perSession: 40, global: 120, windowMs: 10 * 60_000 },
  '/api/live-frame': { perSession: 300, global: 900, windowMs: 10 * 60_000 }, // one still every ~2.5 s while the live check runs
  '/api/video-ingest': { perSession: 10, global: 30, windowMs: 10 * 60_000 },
  '/api/voice-warning': { perSession: 30, global: 90, windowMs: 10 * 60_000 },
};

/** Rate-limited GET routes (launch-secret-keyed session bootstrap + per-session analytics queries). */
export const GET_ROUTE_LIMITS: Record<string, RouteRateLimit> = {
  '/api/session': { perSession: 30, global: 120, windowMs: 10 * 60_000 },
  '/api/eval/history': { perSession: 30, global: 90, windowMs: 10 * 60_000 },
  '/api/analytics/summary': { perSession: 30, global: 90, windowMs: 10 * 60_000 },
};

/**
 * Pure global ceilings for unauthenticated routes and invalid-credential buckets
 * (no socket-IP bucketing so callers behind a shared proxy do not collapse into IP buckets).
 */
export const GLOBAL_ROUTE_LIMITS: Record<string, GlobalRateLimit> = {
  'GET:/api/health': { global: 240, windowMs: 10 * 60_000 },
  'GET:/api/session:invalid': { global: 30, windowMs: 10 * 60_000 },
  '/api/customer-request/verify:invalid': { global: 10, windowMs: 10 * 60_000 },
  '/api/customer-request/upload:invalid': { global: 8, windowMs: 10 * 60_000 },
};

/** Maximum distinct `visitId`s a single authenticated session may register per hour. */
export const MAX_VISITS_PER_SESSION_PER_HOUR = 5;
const VISIT_REGISTRATION_WINDOW_MS = 60 * 60_000;
const MAX_TRACKED_VISIT_SESSIONS = 1024;

type SessionVisitRecord = {
  visitIds: Set<string>;
  newCount: number;
  windowResetAt: number;
};

const sessionRegisteredVisits = new Map<string, SessionVisitRecord>();

function pruneSessionVisitsIfNeeded(now: number): void {
  if (sessionRegisteredVisits.size < MAX_TRACKED_VISIT_SESSIONS) return;
  for (const [sid, rec] of sessionRegisteredVisits) {
    if (rec.windowResetAt <= now) sessionRegisteredVisits.delete(sid);
  }
  while (sessionRegisteredVisits.size >= MAX_TRACKED_VISIT_SESSIONS) {
    const oldest = sessionRegisteredVisits.keys().next().value;
    if (oldest === undefined) break;
    sessionRegisteredVisits.delete(oldest);
  }
}

/**
 * Binds a `visitId` to an authenticated `sessionId` (called after `/api/analyze` succeeds or via
 * explicit server registration). Re-registering an already registered `visitId` in the same session
 * is idempotent; registering more than `MAX_VISITS_PER_SESSION_PER_HOUR` distinct visits in one hour
 * is rejected so callers cannot rotate `visitId` to bypass per-visit quotas.
 */
export function registerSessionVisit(
  sessionId: string,
  visitId: string,
  now = Date.now(),
): { registered: boolean; visitId: string; isNew: boolean; limitExceeded: boolean } {
  const cleanSession = sessionId.trim().slice(0, LIMITS.maxIdChars);
  const cleanVisit = visitId.trim().slice(0, LIMITS.maxIdChars);
  if (!cleanSession || !cleanVisit) {
    return { registered: false, visitId: '', isNew: false, limitExceeded: false };
  }

  let record = sessionRegisteredVisits.get(cleanSession);
  if (!record || record.windowResetAt <= now) {
    if (!record) pruneSessionVisitsIfNeeded(now);
    record = {
      visitIds: new Set<string>(),
      newCount: 0,
      windowResetAt: now + VISIT_REGISTRATION_WINDOW_MS,
    };
    sessionRegisteredVisits.set(cleanSession, record);
  }

  if (record.visitIds.has(cleanVisit)) {
    return { registered: true, visitId: cleanVisit, isNew: false, limitExceeded: false };
  }
  if (record.newCount >= MAX_VISITS_PER_SESSION_PER_HOUR) {
    return { registered: false, visitId: cleanVisit, isNew: false, limitExceeded: true };
  }
  record.visitIds.add(cleanVisit);
  record.newCount += 1;
  return { registered: true, visitId: cleanVisit, isNew: true, limitExceeded: false };
}

/** Returns true ONLY if `visitId` was server-registered for `sessionId` within the active window. */
export function isSessionVisitRegistered(
  sessionId: string,
  visitId: string,
  now = Date.now(),
): boolean {
  const cleanSession = sessionId.trim().slice(0, LIMITS.maxIdChars);
  const cleanVisit = visitId.trim().slice(0, LIMITS.maxIdChars);
  if (!cleanSession || !cleanVisit) return false;
  const record = sessionRegisteredVisits.get(cleanSession);
  if (!record) return false;
  if (record.windowResetAt <= now) {
    sessionRegisteredVisits.delete(cleanSession);
    return false;
  }
  return record.visitIds.has(cleanVisit);
}

/** Test helper: clears all session-bound visit registrations. */
export function resetSessionVisits(): void {
  sessionRegisteredVisits.clear();
}

export const SESSION_COOKIE_NAME = 'aphan_session';
const SESSION_TTL_MS = 12 * 60 * 60_000; // 12 hours
const MAX_ACTIVE_SESSIONS = 512;
const SESSION_TOKEN_PATTERN = /^[0-9a-f]{32}\.[0-9a-f]{64}$/;

export type AuthenticatedSession = {
  sessionId: string;
  expiresAt: number;
};

export type IssuedSession = AuthenticatedSession & {
  token: string;
};

export type SessionManager = {
  issue(now?: number): IssuedSession;
  verifyToken(token: string | undefined | null, now?: number): AuthenticatedSession | null;
  authenticateRequest(req: http.IncomingMessage, now?: number): AuthenticatedSession | null;
  buildSetCookieHeader(token: string, secure?: boolean): string;
};

/** Extracts a single cookie value from an HTTP `Cookie` header without regex backtracking. */
export function parseCookieValue(
  cookieHeader: string | string[] | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

/**
 * Per-server session manager backed by a 256-bit cryptographic signing secret (`crypto.randomBytes`).
 * Tokens carry `<sessionId>.<hmac-sha256>` and are verified in constant time (`crypto.timingSafeEqual`)
 * against both the signing secret and a bounded in-memory active session registry.
 */
export function createSessionManager(secret?: Buffer): SessionManager {
  const signingSecret = secret ? Buffer.from(secret) : crypto.randomBytes(32);
  const activeSessions = new Map<string, { mac: Buffer; expiresAt: number }>();

  function signSessionId(sessionId: string): Buffer {
    return crypto.createHmac('sha256', signingSecret).update(sessionId).digest();
  }

  function pruneSessions(now: number): void {
    for (const [id, entry] of activeSessions) {
      if (entry.expiresAt <= now) activeSessions.delete(id);
    }
    while (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldest = activeSessions.keys().next().value;
      if (oldest === undefined) break;
      activeSessions.delete(oldest);
    }
  }

  function issue(now = Date.now()): IssuedSession {
    pruneSessions(now);
    const sessionId = crypto.randomBytes(16).toString('hex');
    const mac = signSessionId(sessionId);
    const expiresAt = now + SESSION_TTL_MS;
    activeSessions.set(sessionId, { mac, expiresAt });
    return {
      sessionId,
      token: `${sessionId}.${mac.toString('hex')}`,
      expiresAt,
    };
  }

  function verifyToken(
    token: string | undefined | null,
    now = Date.now(),
  ): AuthenticatedSession | null {
    if (typeof token !== 'string' || !SESSION_TOKEN_PATTERN.test(token)) return null;
    const dot = token.indexOf('.');
    const sessionId = token.slice(0, dot);
    const providedHex = token.slice(dot + 1);
    const providedMac = Buffer.from(providedHex, 'hex');
    const expectedMac = signSessionId(sessionId);
    if (
      providedMac.length !== expectedMac.length ||
      !crypto.timingSafeEqual(providedMac, expectedMac)
    ) {
      return null;
    }
    const record = activeSessions.get(sessionId);
    if (!record) return null;
    if (record.expiresAt <= now) {
      activeSessions.delete(sessionId);
      return null;
    }
    if (
      providedMac.length !== record.mac.length ||
      !crypto.timingSafeEqual(providedMac, record.mac)
    ) {
      return null;
    }
    return { sessionId, expiresAt: record.expiresAt };
  }

  function authenticateRequest(
    req: http.IncomingMessage,
    now = Date.now(),
  ): AuthenticatedSession | null {
    const cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
    return verifyToken(cookieToken, now);
  }

  function buildSetCookieHeader(token: string, secure = false): string {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }

  return { issue, verifyToken, authenticateRequest, buildSetCookieHeader };
}

export class InputError extends Error {}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

/**
 * The API is a local, single-user service bound to 127.0.0.1 (Vite proxies `/api`). It has no
 * login, so it must only answer requests that really target the loopback interface: a foreign
 * `Host` header means DNS rebinding (an external page that resolved its own name to 127.0.0.1).
 */
export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return LOOPBACK_HOSTS.has(hostnameOf(hostHeader));
}

export const PUBLIC_ORIGIN_ENV = 'APHAN_PUBLIC_ORIGIN';
export const ACCESS_CODE_ENV = 'APHAN_ACCESS_CODE';
export const ACCESS_CODE_HEADER = 'x-aphan-access';
const MIN_ACCESS_CODE_LENGTH = 12;

/**
 * Optional public deployment (e.g. one container on Render). Off unless BOTH
 * `APHAN_PUBLIC_ORIGIN` (an exact https origin) and `APHAN_ACCESS_CODE` (>= 12 chars) are set.
 * Without a valid access code the public mode stays off, so a public host can never run with an
 * unauthenticated session bootstrap. Plain http is only accepted for a loopback origin (local test).
 */
export function getPublicDeployment(): { origin: string; host: string; accessCode: string } | null {
  const rawOrigin = process.env[PUBLIC_ORIGIN_ENV]?.trim();
  const accessCode = process.env[ACCESS_CODE_ENV]?.trim();
  if (!rawOrigin || !accessCode || accessCode.length < MIN_ACCESS_CODE_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return null;
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = parsed.protocol === 'http:' && isLoopbackHost(parsed.host);
  if (!isHttps && !isLocalHttp) return null;
  if (parsed.username || parsed.password || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    return null;
  }
  return { origin: parsed.origin, host: parsed.host.toLowerCase(), accessCode };
}

/** Host guard: loopback always; additionally the exact configured public host in public mode. */
export function isAllowedHost(hostHeader: string | undefined): boolean {
  if (isLoopbackHost(hostHeader)) return true;
  const pub = getPublicDeployment();
  if (!pub || !hostHeader) return false;
  return hostHeader.trim().toLowerCase() === pub.host;
}

/** Constant-time check of the public demo access code (`X-Aphan-Access`). */
export function verifyAccessCode(headerValue: string | string[] | undefined): boolean {
  const pub = getPublicDeployment();
  if (!pub) return false;
  const provided = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof provided !== 'string' || !provided) return false;
  const a = crypto.createHash('sha256').update(provided.trim()).digest();
  const b = crypto.createHash('sha256').update(pub.accessCode).digest();
  return crypto.timingSafeEqual(a, b);
}

function parseValidPort(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

/**
 * Returns the exact set of loopback ports allowed for browser `Origin` / `Referer` headers:
 * `API_PORT` (default 8787), Vite dev (`VITE_PORT`, default 5173), Vite preview (`VITE_PREVIEW_PORT`,
 * default 4173), optional `ALLOWED_ORIGIN_PORTS` (comma-separated), plus any explicitly bound server ports.
 */
export function getAllowedOriginPorts(extraPorts?: Iterable<number>): Set<number> {
  const ports = new Set<number>([
    parseValidPort(process.env.API_PORT) ?? 8787,
    parseValidPort(process.env.VITE_PORT) ?? 5173,
    parseValidPort(process.env.VITE_PREVIEW_PORT) ?? 4173,
  ]);
  const extraEnv = process.env.ALLOWED_ORIGIN_PORTS;
  if (extraEnv) {
    for (const part of extraEnv.split(',')) {
      const p = parseValidPort(part);
      if (p !== null) ports.add(p);
    }
  }
  if (extraPorts) {
    for (const p of extraPorts) {
      if (Number.isInteger(p) && p >= 1 && p <= 65535) ports.add(p);
    }
  }
  return ports;
}

/**
 * Validates that an `Origin` or `Referer` URL points strictly to an HTTP(S) loopback host
 * on one of our own configured application ports (prevents cross-port localhost CSRF).
 */
export function isLoopbackOrigin(rawOrigin: string, allowedPorts?: ReadonlySet<number>): boolean {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Public mode: the exact configured public origin (scheme + host + port) is our own page.
  const pub = getPublicDeployment();
  if (pub && parsed.origin === pub.origin) return true;
  if (!isLoopbackHost(parsed.host)) return false;
  const effectivePort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  const permitted = allowedPorts ?? getAllowedOriginPorts();
  return permitted.has(effectivePort);
}

/**
 * Fail-closed origin and Fetch-Metadata guard applied to API requests.
 * Rejects `Sec-Fetch-Site` values other than `same-origin`/`none` and any foreign, `null`,
 * or foreign-port localhost `Origin` / `Referer` header.
 */
export function checkRequestOrigin(
  headers: {
    'sec-fetch-site'?: string | string[];
    origin?: string | string[];
    referer?: string | string[];
  },
  allowedPorts?: ReadonlySet<number>,
): string | null {
  const site = String(headers['sec-fetch-site'] ?? '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    return 'Cross-Site-Anfrage blockiert.';
  }
  if (headers.origin !== undefined) {
    const origin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
    if (!isLoopbackOrigin(origin, allowedPorts)) {
      return 'Cross-Site-Anfrage blockiert.';
    }
  }
  if (headers.referer !== undefined) {
    const referer = Array.isArray(headers.referer) ? headers.referer[0] : headers.referer;
    if (referer && !isLoopbackOrigin(referer, allowedPorts)) {
      return 'Cross-Site-Anfrage blockiert.';
    }
  }
  return null;
}

/**
 * Guard for `GET /api/session`: requires loopback origin on an allowed port / fetch-metadata
 * AND rejects `no-cors` subresource requests (such as cross-site `<img>` or `<script>` tags).
 */
export function checkSessionBootstrapRequest(
  headers: {
    'sec-fetch-site'?: string | string[];
    'sec-fetch-mode'?: string | string[];
    origin?: string | string[];
    referer?: string | string[];
  },
  allowedPorts?: ReadonlySet<number>,
): string | null {
  const originError = checkRequestOrigin(headers, allowedPorts);
  if (originError) return originError;
  const mode = String(headers['sec-fetch-mode'] ?? '').toLowerCase();
  if (mode === 'no-cors') {
    return 'Cross-Site-Anfrage blockiert.';
  }
  return null;
}

/**
 * Fail-closed CSRF guard for state-changing requests. Returns an error message or null.
 * - Browsers send `Sec-Fetch-Site`: only `same-origin` (our own page via the Vite proxy) and
 *   `none` (user-initiated) are accepted; `cross-site` *and* `same-site` are rejected.
 * - An `Origin` or `Referer` header, when present, must point at a loopback host on an allowed port.
 * - The body type must be JSON or a raw video upload. Both force a CORS preflight for any
 *   cross-origin caller, which this server never approves (no CORS headers are sent).
 */
export function checkStateChangingRequest(
  headers: {
    'sec-fetch-site'?: string | string[];
    origin?: string | string[];
    referer?: string | string[];
    'content-type'?: string | string[];
  },
  allowedPorts?: ReadonlySet<number>,
): string | null {
  const originError = checkRequestOrigin(headers, allowedPorts);
  if (originError) return originError;
  const contentType = baseMimeType(String(headers['content-type'] ?? ''));
  if (contentType !== 'application/json' && !contentType.startsWith('video/')) {
    return 'Content-Type application/json erforderlich.';
  }
  return null;
}

/** Detects the real image type from magic bytes (never trust the declared MIME type). */
export function sniffImageMime(
  buf: Buffer,
): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12).toLowerCase();
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return null;
}

function shortString(v: unknown, max: number, name: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new InputError(`${name} muss Text sein.`);
  if (v.length > max) throw new InputError(`${name} ist zu lang.`);
  return v;
}

/** Shortens over-long context text at a word boundary instead of rejecting the request. */
function clampText(v: string, max: number): string {
  if (v.length <= max) return v;
  const cut = v.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function requiredString(v: unknown, max: number, name: string): string {
  if (typeof v !== 'string' || !v.trim()) {
    throw new InputError(`${name} ist erforderlich.`);
  }
  if (v.length > max) {
    throw new InputError(`${name} ist zu lang.`);
  }
  return v.trim();
}

export const ALLOWED_QUALITY_ISSUES = new Set([
  'too_dark',
  'blurry',
  'glare',
  'low_resolution',
  'obstructed',
  'closed_cover',
] as const);

export type ValidatedPhotoQuality = {
  sharpness: number;
  brightness: number;
  status?: 'good' | 'warn';
  issues?: string[];
  glareRatio?: number;
};

/**
 * Strictly validates client-supplied `photo.quality` metadata and discards unknown fields.
 * Rejects non-finite numbers, out-of-range metrics, invalid status values, or malformed `issues`.
 */
export function validatePhotoQuality(raw: unknown): ValidatedPhotoQuality | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InputError('photo.quality muss ein Objekt sein.');
  }
  const q = raw as Record<string, unknown>;
  if (
    typeof q.sharpness !== 'number' ||
    !Number.isFinite(q.sharpness) ||
    q.sharpness < 0 ||
    q.sharpness > 100
  ) {
    throw new InputError('photo.quality.sharpness muss eine Zahl zwischen 0 und 100 sein.');
  }
  if (
    typeof q.brightness !== 'number' ||
    !Number.isFinite(q.brightness) ||
    q.brightness < 0 ||
    q.brightness > 255
  ) {
    throw new InputError('photo.quality.brightness muss eine Zahl zwischen 0 und 255 sein.');
  }

  let status: 'good' | 'warn' | undefined;
  if (q.status !== undefined) {
    if (q.status !== 'good' && q.status !== 'warn') {
      throw new InputError('photo.quality.status muss "good" oder "warn" sein.');
    }
    status = q.status;
  }

  let issues: string[] | undefined;
  if (q.issues !== undefined) {
    if (!Array.isArray(q.issues) || q.issues.length > 8) {
      throw new InputError('photo.quality.issues muss eine Liste mit max. 8 Einträgen sein.');
    }
    const cleanIssues: string[] = [];
    for (const item of q.issues) {
      if (
        typeof item !== 'string' ||
        !ALLOWED_QUALITY_ISSUES.has(
          item as
            'too_dark' | 'blurry' | 'glare' | 'low_resolution' | 'obstructed' | 'closed_cover',
        )
      ) {
        throw new InputError('photo.quality.issues enthält einen ungültigen Wert.');
      }
      if (!cleanIssues.includes(item)) cleanIssues.push(item);
    }
    issues = cleanIssues;
  }

  let glareRatio: number | undefined;
  if (q.glareRatio !== undefined) {
    if (
      typeof q.glareRatio !== 'number' ||
      !Number.isFinite(q.glareRatio) ||
      q.glareRatio < 0 ||
      q.glareRatio > 1
    ) {
      throw new InputError('photo.quality.glareRatio muss eine Zahl zwischen 0 und 1 sein.');
    }
    glareRatio = q.glareRatio;
  }

  return {
    sharpness: q.sharpness,
    brightness: q.brightness,
    ...(status !== undefined ? { status } : {}),
    ...(issues !== undefined ? { issues } : {}),
    ...(glareRatio !== undefined ? { glareRatio } : {}),
  };
}

/** Validates the /api/analyze body. Throws InputError on bad input. */
export function validateAnalyzeBody(body: Record<string, unknown>): void {
  shortString(body.visitId, LIMITS.maxIdChars, 'visitId');
  shortString(body.schemaId, LIMITS.maxIdChars, 'schemaId');
  shortString(body.testCaseId, LIMITS.maxIdChars, 'testCaseId');
  shortString(body.reonicTranscriptFile, LIMITS.maxIdChars, 'reonicTranscriptFile');
  shortString(body.note, LIMITS.maxNoteChars, 'note');

  const photos = body.photos ?? [];
  const reonicPhotos = body.reonicPhotoFiles ?? [];
  if (!Array.isArray(photos) || !Array.isArray(reonicPhotos)) {
    throw new InputError('photos und reonicPhotoFiles müssen Listen sein.');
  }
  if (photos.length + reonicPhotos.length > LIMITS.maxPhotosPerVisit) {
    throw new InputError(`Höchstens ${LIMITS.maxPhotosPerVisit} Fotos pro Besuch.`);
  }
  for (const f of reonicPhotos) requiredString(f, LIMITS.maxIdChars, 'reonicPhotoFiles[]');

  let totalBase64 = 0;
  for (const p of photos as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') throw new InputError('Ungültiges Foto.');
    requiredString(p.id, LIMITS.maxIdChars, 'photo.id');
    requiredString(p.fileName, LIMITS.maxIdChars, 'photo.fileName');
    shortString(p.visualCaptionHint, LIMITS.maxNoteChars, 'photo.visualCaptionHint');
    if (p.quality !== undefined) {
      p.quality = validatePhotoQuality(p.quality);
    }
    if (typeof p.mimeType !== 'string' || !LIMITS.allowedImageMime.test(p.mimeType)) {
      throw new InputError('Nur JPEG, PNG, WebP oder HEIC erlaubt.');
    }
    if (typeof p.base64Data !== 'string' || !p.base64Data.trim()) {
      throw new InputError('Foto ohne gültige Bilddaten (base64Data) wird nicht akzeptiert.');
    }
    if (p.base64Data.length > LIMITS.maxPhotoBase64Chars) {
      throw new InputError('Foto zu groß (max. ca. 6 MB).');
    }
    const cleanBase64 = p.base64Data.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    if (
      cleanBase64.length < 16 ||
      cleanBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)
    ) {
      throw new InputError('Foto enthält kein gültiges Base64.');
    }
    const buf = Buffer.from(cleanBase64, 'base64');
    if (buf.length < 12) {
      throw new InputError('Foto-Bilddaten sind zu kurz oder beschädigt.');
    }
    const sniffed = sniffImageMime(buf);
    const declared =
      p.mimeType.toLowerCase() === 'image/heif' ? 'image/heic' : p.mimeType.toLowerCase();
    if (!sniffed || sniffed !== declared) {
      throw new InputError('Foto-Bilddaten passen nicht zum angegebenen mimeType.');
    }
    totalBase64 += p.base64Data.length;
    if (totalBase64 > LIMITS.maxTotalPhotoBase64Chars) {
      throw new InputError('Gesamtgröße aller Fotos zu hoch (max. ca. 18 MB).');
    }
  }

  const transcript = body.transcript ?? [];
  if (!Array.isArray(transcript)) throw new InputError('transcript muss eine Liste sein.');
  if (transcript.length > LIMITS.maxTranscriptSegments) {
    throw new InputError('Transkript hat zu viele Segmente.');
  }
  for (const s of transcript as Record<string, unknown>[]) {
    if (!s || typeof s !== 'object') throw new InputError('Ungültiges Transkript-Segment.');
    shortString(s.id, LIMITS.maxIdChars, 'segment.id');
    // Empty text is allowed here and dropped by `dropEmptyTranscriptSegments` (e.g. silent voice note).
    if (typeof s.text !== 'string') throw new InputError('segment.text muss Text sein.');
    if (s.text.length > LIMITS.maxSegmentChars) throw new InputError('segment.text ist zu lang.');
  }
}

/**
 * Validates the combined photo list AFTER server-side loaders (`testCaseId`, `reonicPhotoFiles`)
 * have been merged with client-uploaded `photos`, so server-loaded images count toward `LIMITS`.
 */
export function validateCombinedPhotos(photos: readonly { base64Data?: string }[]): void {
  if (photos.length > LIMITS.maxPhotosPerVisit) {
    throw new InputError(`Höchstens ${LIMITS.maxPhotosPerVisit} Fotos pro Besuch.`);
  }
  let totalBase64 = 0;
  for (const p of photos) {
    if (p.base64Data !== undefined) {
      if (typeof p.base64Data !== 'string' || p.base64Data.length > LIMITS.maxPhotoBase64Chars) {
        throw new InputError('Foto zu groß (max. ca. 6 MB).');
      }
      totalBase64 += p.base64Data.length;
      if (totalBase64 > LIMITS.maxTotalPhotoBase64Chars) {
        throw new InputError('Gesamtgröße aller Fotos zu hoch (max. ca. 18 MB).');
      }
    }
  }
}

/** A segment without words is not evidence: it never reaches the analysis. */
export function dropEmptyTranscriptSegments<T extends { text: string }>(segments: T[]): T[] {
  return segments.filter((s) => typeof s.text === 'string' && s.text.trim().length > 0);
}

/** `audio/webm;codecs=opus` (what MediaRecorder reports) → `audio/webm`. */
export function baseMimeType(raw: string): string {
  return raw.split(';')[0].trim().toLowerCase();
}

export type SttLanguageCode = (typeof LIMITS.allowedSttLanguages)[number];

function sttLanguage(v: unknown): SttLanguageCode | undefined {
  const raw = shortString(v, 8, 'language');
  if (!raw) return undefined;
  const lang = raw.trim().toLowerCase() as SttLanguageCode;
  if (!LIMITS.allowedSttLanguages.includes(lang)) {
    throw new InputError('language muss de, en, fr, es, pt oder any sein.');
  }
  return lang;
}

export function validateVoiceNoteBody(body: Record<string, unknown>): {
  audioBase64?: string;
  mimeType?: string;
  fallbackText?: string;
  language?: SttLanguageCode;
} {
  const audioBase64 = shortString(body.audioBase64, LIMITS.maxAudioBase64Chars, 'audioBase64');
  const rawMime = shortString(body.mimeType, 64, 'mimeType');
  const mimeType = rawMime ? baseMimeType(rawMime) : undefined;
  if (mimeType && !LIMITS.allowedAudioMime.test(mimeType)) {
    throw new InputError('Nicht unterstütztes Audioformat.');
  }
  const fallbackText = shortString(body.fallbackText, LIMITS.maxNoteChars, 'fallbackText');
  return { audioBase64, mimeType, fallbackText, language: sttLanguage(body.language) };
}

/** Validates MIME type of a video upload (JSON or raw body). Returns the base type. */
export function validateVideoMime(raw: unknown): string {
  const mimeType = baseMimeType(requiredString(raw, 64, 'mimeType'));
  if (!LIMITS.allowedVideoMime.test(mimeType)) {
    throw new InputError('Nur MP4, MOV oder WebM erlaubt.');
  }
  return mimeType;
}

/** Validates the text fields of a video upload (JSON body or query string of a raw upload). */
export function validateVideoMeta(meta: Record<string, unknown>): {
  id?: string;
  fileName?: string;
  language?: SttLanguageCode;
} {
  return {
    id: shortString(meta.id, LIMITS.maxIdChars, 'id'),
    fileName: shortString(meta.fileName, LIMITS.maxIdChars, 'fileName'),
    language: sttLanguage(meta.language),
  };
}

/** Validates the JSON variant of `/api/video-ingest`: `{ mimeType, base64Data, id?, fileName?, language? }`. */
export function validateVideoIngestBody(body: Record<string, unknown>): {
  mimeType: string;
  base64Data: string;
  id?: string;
  fileName?: string;
  language?: SttLanguageCode;
} {
  const mimeType = validateVideoMime(body.mimeType);
  if (typeof body.base64Data !== 'string' || !body.base64Data) {
    throw new InputError('base64Data ist erforderlich.');
  }
  if (body.base64Data.length > LIMITS.maxVideoBase64Chars) {
    throw new InputError('Video zu groß (max. ca. 3 MB als base64, sonst Roh-Upload nutzen).');
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(body.base64Data.slice(0, 4096))) {
    throw new InputError('base64Data ist kein gültiges base64.');
  }
  return { mimeType, base64Data: body.base64Data, ...validateVideoMeta(body) };
}

export function validateVoiceWarningBody(body: Record<string, unknown>): { text?: string } {
  const text = shortString(body.text, LIMITS.maxWarningChars, 'text');
  return { text };
}

function parseOptionalActiveQuestion(
  raw: unknown,
): { itemId: string; label: string; question: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object') throw new InputError('activeQuestion muss ein Objekt sein.');
  const q = raw as Record<string, unknown>;
  const itemId = shortString(q.itemId, LIMITS.maxIdChars, 'activeQuestion.itemId');
  const label = shortString(q.label, LIMITS.maxLabelChars, 'activeQuestion.label');
  const question = shortString(q.question, LIMITS.maxLabelChars, 'activeQuestion.question');
  if (!itemId || !question) return undefined;
  return { itemId, label: label || question, question };
}

function parseOptionalRecordingMode(
  raw: unknown,
): 'solo_notes' | 'conversation' | 'two_party' | undefined {
  const mode = shortString(raw, 24, 'recordingMode');
  return mode === 'solo_notes' || mode === 'conversation' || mode === 'two_party'
    ? mode
    : undefined;
}

export function validateVoiceLiveTurnBody(body: Record<string, unknown>): {
  visitId: string;
  audioBase64?: string;
  mimeType?: string;
  segmentText?: string;
  startSeconds: number;
  recordingMode?: 'solo_notes' | 'conversation' | 'two_party';
  checklistItems: {
    id: string;
    label: string;
    zoneId?: string;
    status: 'filled' | 'missing' | 'conflict' | 'needs_human';
    value: string[];
    hasPhotoEvidence?: boolean;
    requiresPhoto?: boolean;
    photoProposal?: string;
    humanEdited?: boolean;
    pendingAudioEvidenceAtSeconds?: number;
  }[];
  recentSegments: { timestamp: string; speaker: string; text: string }[];
  activeQuestion?: { itemId: string; label: string; question: string };
  /** Two-phase NDJSON answer (deterministic early line, then the LLM-verified line). */
  stream: boolean;
  /** Optional: id of the speech-to-text stream opened during speech (`/api/voice-stt-stream`). */
  sttStreamId?: string;
} {
  const visitId = shortString(body.visitId, LIMITS.maxIdChars, 'visitId') || 'visit-live';
  const audioBase64 = shortString(body.audioBase64, LIMITS.maxAudioBase64Chars, 'audioBase64');
  const rawMime = shortString(body.mimeType, 64, 'mimeType');
  const mimeType = rawMime ? baseMimeType(rawMime) : undefined;
  if (mimeType && !LIMITS.allowedAudioMime.test(mimeType)) {
    throw new InputError('Nicht unterstütztes Audioformat.');
  }
  const segmentText = shortString(body.segmentText, LIMITS.maxSegmentChars, 'segmentText');
  const rawSec = Number(body.startSeconds ?? 0);
  const startSeconds = Number.isFinite(rawSec) && rawSec >= 0 ? Math.min(rawSec, 86_400) : 0;
  const recordingMode = parseOptionalRecordingMode(body.recordingMode);

  const rawItems = body.checklistItems ?? [];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    throw new InputError('checklistItems muss eine Liste mit max. 100 Einträgen sein.');
  }
  const validStatuses = new Set(['filled', 'missing', 'conflict', 'needs_human']);
  const checklistItems = rawItems.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new InputError('Ungültiges Checklisten-Item.');
    const r = raw as Record<string, unknown>;
    const id = requiredString(r.id, LIMITS.maxIdChars, 'item.id');
    const label = requiredString(r.label, LIMITS.maxLabelChars, 'item.label');
    const statusRaw = String(r.status ?? 'missing');
    const status = (validStatuses.has(statusRaw) ? statusRaw : 'missing') as
      'filled' | 'missing' | 'conflict' | 'needs_human';
    const value = Array.isArray(r.value)
      ? r.value
          .slice(0, 12)
          .map((x) => String(x).slice(0, 240))
          .filter(Boolean)
      : [];
    return {
      id,
      label,
      zoneId: shortString(r.zoneId, 40, 'item.zoneId'),
      status,
      value,
      hasPhotoEvidence: Boolean(r.hasPhotoEvidence),
      requiresPhoto: Boolean(r.requiresPhoto),
      photoProposal: shortString(r.photoProposal, 240, 'item.photoProposal'),
      humanEdited: Boolean(r.humanEdited),
      ...(typeof r.pendingAudioEvidenceAtSeconds === 'number' &&
      Number.isFinite(r.pendingAudioEvidenceAtSeconds) &&
      r.pendingAudioEvidenceAtSeconds >= 0
        ? { pendingAudioEvidenceAtSeconds: Math.min(r.pendingAudioEvidenceAtSeconds, 86_400) }
        : {}),
    };
  });

  const rawRecent = body.recentSegments ?? [];
  if (!Array.isArray(rawRecent) || rawRecent.length > 30) {
    throw new InputError('recentSegments zu groß.');
  }
  const recentSegments = rawRecent.map((seg) => {
    if (!seg || typeof seg !== 'object') throw new InputError('Ungültiges Kontext-Segment.');
    const s = seg as Record<string, unknown>;
    return {
      timestamp: shortString(s.timestamp, 24, 'recent.timestamp') || '00:00',
      speaker: shortString(s.speaker, 40, 'recent.speaker') || 'Sprecher',
      text: requiredString(s.text, LIMITS.maxSegmentChars, 'recent.text'),
    };
  });

  const activeQuestion = parseOptionalActiveQuestion(body.activeQuestion);

  return {
    visitId,
    audioBase64,
    mimeType,
    segmentText,
    startSeconds,
    recordingMode,
    checklistItems,
    recentSegments,
    activeQuestion,
    stream: body.stream === true,
    sttStreamId: parseOptionalStreamId(body.sttStreamId),
  };
}

const STREAM_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function parseOptionalStreamId(raw: unknown): string | undefined {
  return typeof raw === 'string' && STREAM_ID_RE.test(raw) ? raw : undefined;
}

/** `POST /api/voice-stt-stream`: one PCM piece (16 kHz mono 16 bit) of an utterance, or a cancel. */
export function validateVoiceSttStreamBody(body: Record<string, unknown>): {
  streamId: string;
  visitId: string;
  seq: number;
  pcm?: Buffer;
  cancel: boolean;
} {
  const streamId = parseOptionalStreamId(body.streamId);
  if (!streamId) throw new InputError('streamId fehlt oder ist ungültig.');
  const visitId = shortString(body.visitId, LIMITS.maxIdChars, 'visitId') || 'visit-live';
  const seq = Number(body.seq ?? 0);
  if (!Number.isInteger(seq) || seq < 0 || seq > 200) throw new InputError('seq ungültig.');
  const cancel = body.cancel === true;
  // 2 s of 16 kHz PCM at most per piece.
  const pcmBase64 = shortString(body.pcmBase64, 90_000, 'pcmBase64');
  if (!cancel && !pcmBase64) throw new InputError('pcmBase64 fehlt.');
  if (pcmBase64 && !/^[A-Za-z0-9+/]*={0,2}$/.test(pcmBase64)) {
    throw new InputError('pcmBase64 ist kein Base64.');
  }
  return {
    streamId,
    visitId,
    seq,
    pcm: pcmBase64 ? Buffer.from(pcmBase64, 'base64') : undefined,
    cancel,
  };
}

export function validateVoiceLiveBatchBody(body: Record<string, unknown>): {
  visitId: string;
  chunks: {
    clientChunkId: string;
    audioBase64?: string;
    mimeType?: string;
    segmentText?: string;
    startSeconds: number;
  }[];
  recordingMode?: 'solo_notes' | 'conversation' | 'two_party';
  checklistItems: ReturnType<typeof validateVoiceLiveTurnBody>['checklistItems'];
  recentSegments: ReturnType<typeof validateVoiceLiveTurnBody>['recentSegments'];
  activeQuestion?: { itemId: string; label: string; question: string };
} {
  const base = validateVoiceLiveTurnBody({
    visitId: body.visitId,
    recordingMode: body.recordingMode,
    checklistItems: body.checklistItems,
    recentSegments: body.recentSegments,
    activeQuestion: body.activeQuestion,
  });

  const rawChunks = body.chunks;
  if (!Array.isArray(rawChunks) || rawChunks.length === 0 || rawChunks.length > 6) {
    throw new InputError('chunks muss zwischen 1 und 6 Einträgen enthalten.');
  }

  let totalAudioBase64Chars = 0;
  const chunks = rawChunks.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new InputError(`Ungültiger Audio-Chunk an Position ${idx}.`);
    }
    const c = raw as Record<string, unknown>;
    const clientChunkId =
      shortString(c.clientChunkId, LIMITS.maxIdChars, 'chunk.clientChunkId') || `chunk-${idx}`;
    const audioBase64 = shortString(c.audioBase64, LIMITS.maxAudioBase64Chars, 'chunk.audioBase64');
    if (audioBase64) {
      totalAudioBase64Chars += audioBase64.length;
      if (totalAudioBase64Chars > LIMITS.maxAudioBase64Chars * 2) {
        throw new InputError('Gesamtgröße des Audio-Batches überschreitet das Limit.');
      }
    }
    const rawMime = shortString(c.mimeType, 64, 'chunk.mimeType');
    const mimeType = rawMime ? baseMimeType(rawMime) : undefined;
    if (mimeType && !LIMITS.allowedAudioMime.test(mimeType)) {
      throw new InputError('Nicht unterstütztes Audioformat im Batch.');
    }
    const segmentText = shortString(c.segmentText, LIMITS.maxSegmentChars, 'chunk.segmentText');
    const rawSec = Number(c.startSeconds ?? 0);
    const startSeconds = Number.isFinite(rawSec) && rawSec >= 0 ? Math.min(rawSec, 86_400) : 0;
    return {
      clientChunkId,
      audioBase64,
      mimeType,
      segmentText,
      startSeconds,
    };
  });

  return {
    visitId: base.visitId,
    chunks,
    recordingMode: base.recordingMode,
    checklistItems: base.checklistItems,
    recentSegments: base.recentSegments,
    activeQuestion: base.activeQuestion,
  };
}

export function validateCustomerRequestBody(body: Record<string, unknown>): {
  visitId: string;
  itemId: string;
  itemLabel?: string;
} {
  const visitId = requiredString(body.visitId, LIMITS.maxIdChars, 'visitId');
  const itemId = requiredString(body.itemId, LIMITS.maxIdChars, 'itemId');
  const itemLabel = shortString(body.itemLabel, LIMITS.maxLabelChars, 'itemLabel');
  return { visitId, itemId, itemLabel };
}

export function validateCustomerVerifyBody(body: Record<string, unknown>): {
  token: string;
  code: string;
} {
  const token = requiredString(body.token, LIMITS.maxIdChars, 'token');
  const code = requiredString(body.code, 24, 'code');
  return { token, code };
}

export function validateCustomerUploadBody(body: Record<string, unknown>): {
  token: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
} {
  const token = requiredString(body.token, LIMITS.maxIdChars, 'token');
  const fileName = requiredString(body.fileName, LIMITS.maxIdChars, 'fileName');
  const mimeType = requiredString(body.mimeType, 64, 'mimeType');
  if (!LIMITS.allowedImageMime.test(mimeType)) {
    throw new InputError('Nur JPEG, PNG, WebP oder HEIC erlaubt.');
  }
  const base64Data = requiredString(body.base64Data, LIMITS.maxPhotoBase64Chars, 'base64Data');
  return { token, fileName, mimeType, base64Data };
}

export function redactSecrets(msg: string): string {
  return msg
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/tvly-[0-9A-Za-z_-]{10,}/g, '[REDACTED_TAVILY_KEY]')
    .replace(/(x-aphan-launch|APHAN_LAUNCH_SECRET)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/(api_key|api_secret|key|password|token)=([^&\s]+)/gi, '$1=[REDACTED]');
}

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/**
 * `POST /api/voice-review`: the transcript so far and the checklist state. Oversized transcripts
 * keep their newest segments (the review is about what was said recently); bad shapes are rejected.
 */
export function validateVoiceReviewBody(body: Record<string, unknown>): {
  visitId: string;
  segments: { startSeconds: number; speaker: string; text: string }[];
  items: {
    id: string;
    label: string;
    status: 'filled' | 'missing' | 'conflict' | 'needs_human';
    value: string[];
    source: 'voice' | 'photo' | 'human' | 'none';
    humanEdited: boolean;
    pendingValue?: string;
  }[];
} {
  const visitId = requiredString(body.visitId, LIMITS.maxIdChars, 'visitId');
  const rawSegments = body.segments ?? [];
  // 400 segments are kept; a client may send a few more than that while it catches up.
  if (!Array.isArray(rawSegments) || rawSegments.length > LIMITS.maxTranscriptSegments) {
    throw new InputError('segments muss eine Liste mit max. 600 Einträgen sein.');
  }
  let chars = 0;
  const segments = rawSegments
    .map((seg) => {
      if (!seg || typeof seg !== 'object') throw new InputError('Ungültiges Segment.');
      const s = seg as Record<string, unknown>;
      const text = shortString(s.text, LIMITS.maxSegmentChars, 'segment.text') ?? '';
      const rawSec = Number(s.startSeconds ?? 0);
      return {
        startSeconds: Number.isFinite(rawSec) && rawSec >= 0 ? Math.min(rawSec, 86_400) : 0,
        speaker: shortString(s.speaker, 40, 'segment.speaker') || 'Sprecher',
        text,
      };
    })
    .filter((s) => s.text.trim().length > 0)
    .reverse()
    .filter((s) => {
      chars += s.text.length;
      return chars <= 60_000;
    })
    .slice(0, 400)
    .reverse();

  const rawItems = body.items ?? [];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    throw new InputError('items muss eine Liste mit max. 100 Einträgen sein.');
  }
  const validStatuses = new Set(['filled', 'missing', 'conflict', 'needs_human']);
  const validSources = new Set(['voice', 'photo', 'human', 'none']);
  const items = rawItems.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new InputError('Ungültiges Checklisten-Item.');
    const r = raw as Record<string, unknown>;
    const statusRaw = String(r.status ?? 'missing');
    const sourceRaw = String(r.source ?? 'none');
    const humanEdited = r.humanEdited === true;
    const pendingValue = shortString(r.pendingValue, 240, 'item.pendingValue');
    return {
      id: requiredString(r.id, LIMITS.maxIdChars, 'item.id'),
      label: clampText(requiredString(r.label, 2000, 'item.label'), LIMITS.maxLabelChars),
      status: (validStatuses.has(statusRaw) ? statusRaw : 'missing') as
        'filled' | 'missing' | 'conflict' | 'needs_human',
      value: Array.isArray(r.value)
        ? r.value
            .slice(0, 12)
            .map((x) => String(x).slice(0, 240))
            .filter(Boolean)
        : [],
      // Unknown sources are treated like a human edit: never touched.
      source: (humanEdited ? 'human' : validSources.has(sourceRaw) ? sourceRaw : 'human') as
        'voice' | 'photo' | 'human' | 'none',
      humanEdited,
      ...(pendingValue ? { pendingValue } : {}),
    };
  });
  return { visitId, segments, items };
}

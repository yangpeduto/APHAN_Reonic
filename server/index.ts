import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runSiteVisitPipeline } from '../src/pipeline/analyze.ts';
import { runBenchmarkSuite } from '../src/pipeline/eval.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { getServerConfig } from './env.ts';
import { createLiveServerHooks } from './gemini-hooks.ts';
import {
  LAUNCH_SECRET_ENV,
  LAUNCH_SECRET_HEADER,
  generateLaunchSecret,
  hashLaunchSecret,
  isValidLaunchSecretFormat,
  persistLaunchSecretForPort,
  verifyLaunchSecret,
} from './launch-secret.ts';
import {
  LIVE_FRAME_MAX_BODY_BYTES,
  checkLiveFrame,
  validateLiveFrameBody,
} from './live-frame-check.ts';
import { appendLiveSttChunk } from './live-stt-stream.ts';
import { processLiveVoiceTurn, processLiveVoiceTurnBatch } from './live-voice-sync.ts';
import { runVoiceReview } from './voice-review.ts';
import { MediaToolError, isFfmpegAvailable } from './media.ts';
import {
  fetchAnalyticsSummaryFromClickHouse,
  fetchRecentEvalRunsFromClickHouse,
  logEvalReportToClickHouse,
  logVisitSummaryToClickHouse,
} from './partners/clickhouse.ts';
import { synthesizeBasementWarning, transcribeSoloVoiceNote } from './partners/gradium.ts';
import {
  FollowUpError,
  completeCustomerPhotoUpload,
  createCustomerMissingItemRequest,
  hashFollowUpToken,
  inspectCustomerFollowUpToken,
  verifyCustomerFollowUp2FA,
} from './partners/vonage.ts';
import {
  estimateOfficialReonicPhotoSubsetBudget,
  hasOfficialReonicSchema,
  listOfficialReonicPhotos,
  loadAllServerSchemas,
  loadOfficialReonicPhotoSubsetAsync,
  loadOfficialReonicTranscript,
  openSafeOfficialReonicPhoto,
  resolveServerSchema,
} from './reonic-loader.ts';
import {
  GET_ROUTE_LIMITS,
  GLOBAL_ROUTE_LIMITS,
  InputError,
  LIMITS,
  ROUTE_LIMITS,
  SECURITY_HEADERS,
  allowGlobalRequest,
  allowScopedRequest,
  baseMimeType,
  checkRequestOrigin,
  checkSessionBootstrapRequest,
  checkStateChangingRequest,
  createSessionManager,
  dropEmptyTranscriptSegments,
  getAllowedOriginPorts,
  isGlobalRateLimitExhausted,
  ACCESS_CODE_HEADER,
  getPublicDeployment,
  isAllowedHost,
  verifyAccessCode,
  isSessionVisitRegistered,
  redactSecrets,
  registerSessionVisit,
  sessionRateLimitKey,
  sniffImageMime,
  validateAnalyzeBody,
  validateCombinedPhotos,
  validateCustomerRequestBody,
  validateCustomerUploadBody,
  validateCustomerVerifyBody,
  validateVideoIngestBody,
  validateVideoMeta,
  validateVideoMime,
  validateVoiceLiveBatchBody,
  validateVoiceLiveTurnBody,
  validateVoiceNoteBody,
  validateVoiceReviewBody,
  validateVoiceSttStreamBody,
  validateVoiceWarningBody,
  type ValidatedPhotoQuality,
} from './security.ts';
import {
  findGroundTruthTestCaseMetadata,
  inspectJpegBuffer,
  listGroundTruthTestCaseMetadata,
  loadGroundTruthTestCases,
  loadTestCasePhotosByDirAsync,
  openSafeTestCasePhoto,
} from './test-case-loader.ts';
import { BusyError, ingestVideo } from './video-ingest.ts';

const PORT = Number(process.env.API_PORT || process.env.PORT || 8787);

// Public deployment only: the built frontend (`dist/`) is served by this same process so the
// page and `/api` share one origin. Locally Vite serves the frontend and this stays unused.
const DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const FRONTEND_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/** Serves a file from `dist/` (SPA fallback to index.html). Never follows symlinks out of dist. */
function serveFrontendFile(res: http.ServerResponse, pathname: string, headOnly: boolean): void {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: 'Ungültige Anfrage-URL.' });
    return;
  }
  if (decoded.includes('\0')) {
    sendJson(res, 400, { error: 'Ungültige Anfrage-URL.' });
    return;
  }
  const candidate = path.resolve(DIST_DIR, '.' + path.posix.normalize('/' + decoded));
  const inDist = candidate === DIST_DIR || candidate.startsWith(DIST_DIR + path.sep);
  let filePath = path.join(DIST_DIR, 'index.html');
  if (inDist) {
    try {
      const st = fs.lstatSync(candidate);
      if (st.isFile()) filePath = candidate;
    } catch {
      /* SPA fallback */
    }
  }
  let body: Buffer;
  try {
    body = fs.readFileSync(filePath);
  } catch {
    sendJson(res, 404, { error: 'Frontend-Build fehlt (npm run build).' });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const isHashedAsset = filePath.includes(path.sep + 'assets' + path.sep);
  res.writeHead(200, {
    'Content-Type': STATIC_TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...FRONTEND_SECURITY_HEADERS,
  });
  res.end(headOnly ? undefined : body);
}

class RateLimitError extends Error {
  retryAfterSec?: number;
  constructor(message: string, retryAfterSec?: number) {
    super(message);
    this.retryAfterSec = retryAfterSec;
  }
}

function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function readJsonBody<T>(
  req: http.IncomingMessage,
  maxBytes = 64 * 1024,
  earlyInspector?: (prefixUtf8: string, totalBytes: number) => boolean,
): Promise<T> {
  const declaredLen = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new InputError(`Anfrage zu groß (max. ${Math.round(maxBytes / 1024)} KB).`);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  let earlyDone = !earlyInspector;
  let prefixBytes = 0;
  const prefixChunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new InputError(`Anfrage zu groß (max. ${Math.round(maxBytes / 1024)} KB).`);
    }
    chunks.push(buf);
    if (!earlyDone && earlyInspector) {
      if (prefixBytes < 4096) {
        const take = buf.subarray(0, Math.min(buf.length, 4096 - prefixBytes));
        prefixChunks.push(take);
        prefixBytes += take.length;
      }
      const prefixText = Buffer.concat(prefixChunks).toString('utf8');
      earlyDone = earlyInspector(prefixText, total);
    }
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {} as T;
  try {
    const parsed = JSON.parse(raw, (k, v) =>
      k === '__proto__' || k === 'constructor' || k === 'prototype' ? undefined : v,
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InputError('JSON-Objekt erwartet.');
    }
    return parsed as T;
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError('Ungültiges JSON.');
  }
}

/** Streams a raw request body to a file (no base64, no full copy in RAM) with a hard byte cap. */
async function streamBodyToFile(
  req: http.IncomingMessage,
  targetPath: string,
  maxBytes: number,
): Promise<void> {
  const tooLarge = `Upload zu groß (max. ${Math.round(maxBytes / (1024 * 1024))} MB).`;
  const declaredLen = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) throw new InputError(tooLarge);

  const out = fs.createWriteStream(targetPath, { flags: 'wx' });
  let total = 0;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new InputError(tooLarge);
      if (!out.write(buf)) await new Promise<void>((resolve) => out.once('drain', resolve));
    }
  } finally {
    await new Promise<void>((resolve) => out.end(() => resolve()));
  }
  if (total === 0) throw new InputError('Leerer Upload.');
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: http.OutgoingHttpHeaders,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

function sendOpenedImageFile(
  res: http.ServerResponse,
  opened: { fd: number; size: number; mime: string },
): void {
  res.writeHead(200, {
    'Content-Type': opened.mime,
    'Content-Length': String(opened.size),
    ...SECURITY_HEADERS,
    'Cache-Control': 'private, max-age=300',
  });
  // Stream directly from the already-validated O_NOFOLLOW file descriptor (no second path open).
  const stream = fs.createReadStream('', { fd: opened.fd, autoClose: true });
  stream.on('error', () => {
    try {
      fs.closeSync(opened.fd);
    } catch {
      // already closed
    }
    if (!res.writableEnded) res.destroy();
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

/**
 * Combines server-side image measurements with validated client quality hints so client metrics
 * can ONLY tighten (never loosen) blur/darkness/quality gates.
 * - For JPEGs: server-measured resolution, scan-data size and bpp sharpness always apply.
 * - For non-JPEGs (where server cannot measure JPEG bpp): client warnings still tighten the gate,
 *   while a client "good" claim can never force `qualityPassed` on its own.
 */
function mergeServerAndClientPhotoQuality(
  buf: Buffer,
  sniffed: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic',
  clientQuality: ValidatedPhotoQuality | undefined,
  hasLiveVision: boolean,
): InputPhoto['quality'] {
  const clientIssues = clientQuality?.issues ?? [];
  const clientGlare =
    clientQuality?.glareRatio !== undefined && clientQuality.glareRatio > 0.18
      ? clientQuality.glareRatio
      : undefined;
  const clientWarn = Boolean(
    clientQuality &&
    (clientQuality.status === 'warn' ||
      clientQuality.sharpness < 35 ||
      clientQuality.brightness < 45 ||
      clientIssues.length > 0 ||
      clientGlare !== undefined),
  );

  if (sniffed === 'image/jpeg') {
    const jpegInfo = inspectJpegBuffer(buf);
    const issues = new Set<string>(clientIssues);
    if (!jpegInfo.decodable) {
      issues.add('low_resolution');
      issues.add('blurry');
      return {
        sharpness: 0,
        brightness: 0,
        status: 'warn',
        issues: Array.from(issues),
        ...(clientGlare !== undefined ? { glareRatio: clientGlare } : {}),
      };
    }
    const sharpness = clientQuality
      ? Math.min(jpegInfo.sharpness, clientQuality.sharpness)
      : jpegInfo.sharpness;
    const brightness = clientQuality
      ? Math.min(jpegInfo.brightness, clientQuality.brightness)
      : jpegInfo.brightness;
    if (sharpness < 35) issues.add('blurry');
    if (brightness < 45) issues.add('too_dark');
    const warn = clientWarn || sharpness < 35 || brightness < 45 || issues.size > 0;
    return {
      sharpness,
      brightness,
      ...(warn ? { status: 'warn' as const } : {}),
      ...(issues.size > 0 ? { issues: Array.from(issues) } : {}),
      ...(clientGlare !== undefined ? { glareRatio: clientGlare } : {}),
    };
  }

  if (clientWarn) {
    const issues = new Set<string>(clientIssues);
    if (clientQuality && clientQuality.sharpness < 35) issues.add('blurry');
    if (clientQuality && clientQuality.brightness < 45) issues.add('too_dark');
    return {
      sharpness: clientQuality ? Math.min(clientQuality.sharpness, 34) : 0,
      brightness: clientQuality ? Math.min(clientQuality.brightness, 115) : 0,
      status: 'warn',
      issues: Array.from(issues),
      ...(clientGlare !== undefined ? { glareRatio: clientGlare } : {}),
    };
  }
  if (!hasLiveVision) {
    return {
      sharpness: 0,
      brightness: 0,
      status: 'warn',
      issues: ['obstructed'],
    };
  }
  return undefined;
}

function neutralCustomerUploadFileName(
  itemId: string,
  sniffedMime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic',
): string {
  const safeId =
    itemId
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'foto';
  const ext =
    sniffedMime === 'image/png'
      ? '.png'
      : sniffedMime === 'image/webp'
        ? '.webp'
        : sniffedMime === 'image/heic'
          ? '.heic'
          : '.jpg';
  return `kunden-nachreichung-${safeId}${ext}`;
}

/**
 * Homeowner follow-up endpoints invoked via a shared follow-up link. They do not require a
 * consultant session cookie because they enforce their own 128-bit single-use ticket token
 * and timing-safe 6-digit 2FA verification in `server/partners/vonage.ts`.
 */
const HOMEOWNER_TOKEN_AUTH_POST_ROUTES = new Set([
  '/api/customer-request/verify',
  '/api/customer-request/upload',
]);

/** Routes accepting multi-megabyte request bodies, guarded by a global in-flight semaphore BEFORE body reading. */
const LARGE_BODY_POST_ROUTES = new Set([
  '/api/analyze',
  '/api/video-ingest',
  '/api/voice-live-turn-batch',
  '/api/customer-request/upload',
]);

const serverLaunchSecrets = new WeakMap<http.Server, string>();

/** Returns the per-server launch secret (for trusted in-process test helpers; never sent to browsers). */
export function getServerLaunchSecret(server: http.Server): string {
  const secret = serverLaunchSecrets.get(server);
  if (!secret) {
    throw new Error('API-Server hat kein registriertes Launch-Secret.');
  }
  return secret;
}

export function createApiServer(options?: {
  maxConcurrentLargeBodies?: number;
  launchSecret?: string;
  persistLaunchSecretPort?: number;
}): http.Server {
  // Fresh 256-bit random session signing secret generated per server instance.
  const sessionManager = createSessionManager();
  const envSecret = process.env[LAUNCH_SECRET_ENV];
  const launchSecret = isValidLaunchSecretFormat(options?.launchSecret)
    ? options.launchSecret.trim()
    : isValidLaunchSecretFormat(envSecret)
      ? envSecret.trim()
      : generateLaunchSecret();
  const launchSecretFingerprint = hashLaunchSecret(launchSecret);
  if (options?.persistLaunchSecretPort !== undefined) {
    persistLaunchSecretForPort(options.persistLaunchSecretPort, launchSecret);
  }
  const maxConcurrentLargeBodies = Math.max(1, options?.maxConcurrentLargeBodies ?? 3);
  let inFlightLargeBodies = 0;

  const server = http.createServer(async (req, res) => {
    let acquiredLargeBodySlot = false;
    if (
      process.env.LOG_VOICE_TURNS === '1' &&
      req.url?.startsWith('/api/') &&
      !req.url.startsWith('/api/health')
    ) {
      const startedAt = Date.now();
      res.on('finish', () =>
        console.log(
          `[api] ${new Date().toLocaleTimeString('de-DE')} ${req.method} ${req.url?.split('?')[0]} ${res.statusCode} ${Date.now() - startedAt}ms`,
        ),
      );
    }
    try {
      const rawUrl = req.url || '/';
      if (!rawUrl.startsWith('/')) {
        sendJson(res, 400, { error: 'Ungültige Anfrage-URL.' });
        return;
      }
      const url = new URL(rawUrl, 'http://127.0.0.1');

      // Refuse DNS-rebinding requests that name a foreign host (loopback, or the exact
      // configured public host when the optional public deployment is enabled).
      const publicDeployment = getPublicDeployment();
      // Platform health probe (public mode only): reaches the container under an internal host
      // name, so it bypasses the host guard. It returns a constant body, touches no state, runs no
      // ffmpeg check and shares no rate-limit bucket, so nobody can starve it from outside.
      if (publicDeployment && req.method === 'GET' && url.pathname === '/healthz') {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (!isAllowedHost(req.headers.host)) {
        sendJson(res, 403, { error: 'Unbekannter Host.' });
        return;
      }

      // Public deployment: page navigations and static assets come from `dist/`. They carry no
      // visit data, so they are served before the API origin/CSRF guards (a judge may arrive via
      // a cross-site link). Everything under `/api/` still goes through every guard below.
      if (
        publicDeployment &&
        (req.method === 'GET' || req.method === 'HEAD') &&
        !url.pathname.startsWith('/api/')
      ) {
        serveFrontendFile(res, url.pathname, req.method === 'HEAD');
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Methode nicht erlaubt.' });
        return;
      }

      const addr = server.address();
      const boundPort = addr && typeof addr === 'object' && addr.port > 0 ? addr.port : undefined;
      const allowedPorts = getAllowedOriginPorts(boundPort ? [boundPort] : undefined);

      // Fail-closed origin / CSRF checks on all requests before authentication or routing.
      if (req.method === 'POST') {
        const csrfError = checkStateChangingRequest(req.headers, allowedPorts);
        if (csrfError) {
          sendJson(res, 403, { error: csrfError });
          return;
        }
      } else {
        const originError = checkRequestOrigin(req.headers, allowedPorts);
        if (originError) {
          sendJson(res, 403, { error: originError });
          return;
        }
      }

      // Public liveness endpoint (exposes only boolean partner readiness flags, no visit data).
      // Protected by a pure global rate ceiling (never keyed by socket IP).
      if (req.method === 'GET' && url.pathname === '/api/health') {
        const healthLimit = GLOBAL_ROUTE_LIMITS['GET:/api/health'];
        if (healthLimit && !allowGlobalRequest('GET:/api/health', healthLimit)) {
          sendJson(res, 429, { error: 'Zu viele Statusanfragen. Bitte kurz warten.' });
          return;
        }
        const cfg = getServerConfig();
        sendJson(res, 200, {
          ok: true,
          service: 'aphan-reonic-pipeline',
          forceMock: cfg.forceMock,
          partners: {
            gemini: Boolean(cfg.geminiKey),
            gradium: Boolean(cfg.gradiumKey),
            tavily: Boolean(cfg.tavilyKey),
            vonage: Boolean(cfg.vonageKey && cfg.vonageSecret),
            clickhouse: Boolean(cfg.clickhouseUrl && cfg.clickhousePassword),
          },
          // Video intake and non-WAV voice notes need the system ffmpeg.
          media: { ffmpeg: await isFfmpegAvailable() },
        });
        return;
      }

      // Same-origin session bootstrap: requires the server-side proxy launch secret
      // (`X-Aphan-Launch`, verified via `crypto.timingSafeEqual`) before issuing an
      // `HttpOnly; SameSite=Strict` signed session cookie.
      if (req.method === 'GET' && url.pathname === '/api/session') {
        const bootstrapError = checkSessionBootstrapRequest(req.headers, allowedPorts);
        if (bootstrapError) {
          sendJson(res, 403, { error: bootstrapError });
          return;
        }
        const launchOk = verifyLaunchSecret(req.headers[LAUNCH_SECRET_HEADER], launchSecret);
        const accessOk = !launchOk && verifyAccessCode(req.headers[ACCESS_CODE_HEADER]);
        if (!launchOk && !accessOk) {
          const invalidSessionLimit = GLOBAL_ROUTE_LIMITS['GET:/api/session:invalid'];
          if (
            invalidSessionLimit &&
            !allowGlobalRequest('GET:/api/session:invalid', invalidSessionLimit)
          ) {
            sendJson(res, 429, {
              error: 'Zu viele ungültige Sitzungsanfragen. Bitte kurz warten.',
            });
            return;
          }
          sendJson(res, 401, {
            error: publicDeployment
              ? 'Live-Demo erfordert den Zugangscode.'
              : 'Sitzungsstart erfordert den lokalen Frontend-Proxy (Launch-Nachweis fehlt).',
            accessCodeRequired: Boolean(publicDeployment),
          });
          return;
        }
        const existingSession = sessionManager.authenticateRequest(req);
        if (existingSession) {
          sendJson(res, 200, {
            authenticated: true,
            sessionId: existingSession.sessionId,
            expiresAt: existingSession.expiresAt,
          });
          return;
        }
        const baseSessionLimit = GET_ROUTE_LIMITS['/api/session'];
        // All judges share one access code, so its bootstrap bucket must not be the local
        // single-user cap; per-session and global spend limits still bound every API call.
        const sessionLimit =
          baseSessionLimit && accessOk
            ? {
                ...baseSessionLimit,
                perSession: Math.max(baseSessionLimit.perSession, 300),
                global: Math.max(baseSessionLimit.global, 300),
              }
            : baseSessionLimit;
        if (
          sessionLimit &&
          !allowScopedRequest(
            'GET:/api/session',
            accessOk ? 'public-access-code' : `launch:${launchSecretFingerprint}`,
            sessionLimit,
          )
        ) {
          sendJson(res, 429, { error: 'Zu viele Sitzungsanfragen. Bitte kurz warten.' });
          return;
        }
        const issued = sessionManager.issue();
        // Behind the hosting TLS proxy the socket itself is plain http; the configured public
        // origin decides whether the cookie must be `Secure`.
        const isTls =
          Boolean((req.socket as { encrypted?: boolean }).encrypted) ||
          Boolean(publicDeployment?.origin.startsWith('https://'));
        sendJson(
          res,
          200,
          {
            authenticated: true,
            sessionId: issued.sessionId,
            expiresAt: issued.expiresAt,
          },
          {
            'Set-Cookie': sessionManager.buildSetCookieHeader(issued.token, isTls),
          },
        );
        return;
      }

      // Authenticate every remaining `/api/*` route via the HttpOnly session cookie, except the
      // two homeowner follow-up endpoints that use their own ticket token + 2FA verification.
      const session = sessionManager.authenticateRequest(req);
      const isHomeownerTokenRoute =
        req.method === 'POST' && HOMEOWNER_TOKEN_AUTH_POST_ROUTES.has(url.pathname);
      if (!isHomeownerTokenRoute && !session) {
        sendJson(res, 401, {
          error: 'Authentifizierung erforderlich. Bitte Sitzung über /api/session starten.',
        });
        return;
      }

      // Rate-limit per authenticated session (preventing shared-proxy bucket collapse) PLUS a
      // global ceiling across all callers. Neither socket peer IP nor X-Forwarded-For is ever used.
      // Homeowner token routes enforce their own token-hash + pure global invalid-token buckets below.
      if (!isHomeownerTokenRoute) {
        const subjectKey = sessionRateLimitKey(session!.sessionId);
        if (req.method === 'POST') {
          const limit = Object.hasOwn(ROUTE_LIMITS, url.pathname)
            ? ROUTE_LIMITS[url.pathname]
            : undefined;
          if (limit && !allowScopedRequest(url.pathname, subjectKey, limit)) {
            sendJson(res, 429, { error: 'Zu viele Anfragen. Bitte kurz warten.' });
            return;
          }
        } else if (req.method === 'GET' && Object.hasOwn(GET_ROUTE_LIMITS, url.pathname)) {
          const limit = GET_ROUTE_LIMITS[url.pathname];
          if (!allowScopedRequest(`GET:${url.pathname}`, subjectKey, limit)) {
            sendJson(res, 429, { error: 'Zu viele Anfragen. Bitte kurz warten.' });
            return;
          }
        }
      }

      // Global in-flight concurrency gate BEFORE reading large JSON or raw media bodies into RAM.
      if (req.method === 'POST' && LARGE_BODY_POST_ROUTES.has(url.pathname)) {
        if (inFlightLargeBodies >= maxConcurrentLargeBodies) {
          throw new RateLimitError(
            'Server verarbeitet bereits mehrere große Uploads gleichzeitig. Bitte kurz warten.',
            5,
          );
        }
        inFlightLargeBodies += 1;
        acquiredLargeBodySlot = true;
      }

      if (req.method === 'GET' && url.pathname === '/api/schemas') {
        sendJson(res, 200, {
          schemas: loadAllServerSchemas(),
          officialPhotosAvailable: listOfficialReonicPhotos().length,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/reonic-dataset') {
        sendJson(res, 200, {
          photos: listOfficialReonicPhotos(),
          transcripts: ['transcript-1.json', 'transcript-2.json', 'transcript-3.json'].filter((t) =>
            Boolean(loadOfficialReonicTranscript(t)),
          ),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/test-cases') {
        const cases = listGroundTruthTestCaseMetadata();
        sendJson(res, 200, {
          cases: cases.map((tc) => ({
            id: tc.id,
            title: tc.title,
            schemaId: tc.schemaId,
            photoCount: tc.photoFiles.length,
            photos: tc.photoFiles.map((p) => ({
              id: p.id,
              fileName: p.fileName,
              url: `/api/test-case-photo/${encodeURIComponent(tc.id)}/${encodeURIComponent(p.fileName)}`,
            })),
            transcriptSegments: tc.transcript.length,
            expectedFlags: tc.expectedFlags ?? [],
          })),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/test-case-photo/')) {
        const parts = url.pathname.slice('/api/test-case-photo/'.length).split('/');
        if (parts.length !== 2) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        const decodedCaseId = safeDecodeURIComponent(parts[0]);
        const decodedFile = safeDecodeURIComponent(parts[1]);
        if (decodedCaseId === null || decodedFile === null) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        const opened = openSafeTestCasePhoto(decodedCaseId, decodedFile);
        if (!opened) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        sendOpenedImageFile(res, opened);
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/reonic-photo/')) {
        const rawFile = safeDecodeURIComponent(url.pathname.slice('/api/reonic-photo/'.length));
        if (rawFile === null) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        const opened = openSafeOfficialReonicPhoto(rawFile);
        if (!opened) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        sendOpenedImageFile(res, opened);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        const body = await readJsonBody<{
          visitId?: string;
          schemaId?: string;
          testCaseId?: string;
          useCache?: boolean;
          photos?: InputPhoto[];
          reonicPhotoFiles?: string[];
          reonicTranscriptFile?: string;
          transcript?: InputTranscriptSegment[];
          note?: string;
        }>(req, 25 * 1024 * 1024);
        validateAnalyzeBody(body as Record<string, unknown>);

        // Load ONLY test-case metadata + stat sizes first (ZERO photo bytes read before budget checks).
        const matchedTestCaseMeta = body.testCaseId
          ? findGroundTruthTestCaseMetadata(body.testCaseId)
          : undefined;

        const rawClientPhotos = body.photos ?? [];
        const testCasePhotoCount = matchedTestCaseMeta ? matchedTestCaseMeta.photoFiles.length : 0;
        const testCaseEstimatedBase64Chars = matchedTestCaseMeta
          ? matchedTestCaseMeta.photoFiles.reduce((sum, p) => sum + p.estimatedBase64Chars, 0)
          : 0;
        const testCaseMaxSingleBase64Chars = matchedTestCaseMeta
          ? matchedTestCaseMeta.photoFiles.reduce(
              (max, p) => Math.max(max, p.estimatedBase64Chars),
              0,
            )
          : 0;
        const reonicBudget = body.reonicPhotoFiles?.length
          ? estimateOfficialReonicPhotoSubsetBudget(body.reonicPhotoFiles)
          : { count: 0, estimatedBase64Chars: 0, maxSingleBase64Chars: 0 };

        // Enforce combined photo count and base64 byte budgets BEFORE reading/base64-encoding server files.
        const preLoadCount = testCasePhotoCount + reonicBudget.count + rawClientPhotos.length;
        if (preLoadCount > LIMITS.maxPhotosPerVisit) {
          throw new InputError(`Höchstens ${LIMITS.maxPhotosPerVisit} Fotos pro Besuch.`);
        }
        if (
          testCaseMaxSingleBase64Chars > LIMITS.maxPhotoBase64Chars ||
          reonicBudget.maxSingleBase64Chars > LIMITS.maxPhotoBase64Chars
        ) {
          throw new InputError('Foto zu groß (max. ca. 6 MB).');
        }
        const clientBase64Chars = rawClientPhotos.reduce(
          (sum, p) => sum + (p.base64Data?.length ?? 0),
          0,
        );
        if (
          testCaseEstimatedBase64Chars + reonicBudget.estimatedBase64Chars + clientBase64Chars >
          LIMITS.maxTotalPhotoBase64Chars
        ) {
          throw new InputError('Alle Fotos zusammen sind zu groß.');
        }

        const loadedTranscript = body.reonicTranscriptFile
          ? (loadOfficialReonicTranscript(body.reonicTranscriptFile)?.segments ?? [])
          : [];
        // Segments without words (e.g. from a silent voice note) are never analysed.
        // Client-supplied transcript segments are always tagged `source: 'client'` (never trusted as server/dataset).
        const transcript: InputTranscriptSegment[] = dropEmptyTranscriptSegments([
          ...(matchedTestCaseMeta
            ? matchedTestCaseMeta.transcript.map((s) => ({ ...s, source: 'dataset' as const }))
            : []),
          ...loadedTranscript.map((s) => ({ ...s, source: 'dataset' as const })),
          ...(body.transcript ?? []).map((s) => ({ ...s, source: 'client' as const })),
        ]);
        if (body.note?.trim()) {
          transcript.push({
            id: 'visit-note-1',
            speaker: 'voice_note',
            startSeconds: 0,
            timestamp: 'Notiz',
            text: body.note.trim(),
            source: 'client',
          });
        }

        // Only AFTER all media budgets pass: asynchronously read ONLY the chosen test case / subset photos.
        const [testCasePhotos, loadedPhotos] = await Promise.all([
          matchedTestCaseMeta
            ? loadTestCasePhotosByDirAsync(matchedTestCaseMeta.dirName)
            : Promise.resolve<InputPhoto[]>([]),
          body.reonicPhotoFiles?.length
            ? loadOfficialReonicPhotoSubsetAsync(body.reonicPhotoFiles)
            : Promise.resolve<InputPhoto[]>([]),
        ]);

        // Strip caller-supplied visualCaptionHint, neutralize client fileName during analysis,
        // and enforce server-measured / tighten-only photo quality so clients can never bypass gates.
        const hooks = createLiveServerHooks({ useCache: body.useCache });
        const hasLiveVision = Boolean(
          hooks.analyzePhotosWithGemini || hooks.triagePhotosWithGemini,
        );
        const neutralToOriginalFileName = new Map<string, string>();
        const clientPhotos: InputPhoto[] = rawClientPhotos.map((p, idx) => {
          const cleanBase64 = (p.base64Data ?? '')
            .replace(/^data:[^;]+;base64,/, '')
            .replace(/\s+/g, '');
          const buf = Buffer.from(cleanBase64, 'base64');
          const sniffed = sniffImageMime(buf);
          const mimeLower = (sniffed ?? p.mimeType).toLowerCase();
          const ext =
            mimeLower === 'image/png'
              ? '.png'
              : mimeLower === 'image/webp'
                ? '.webp'
                : mimeLower === 'image/heic' || mimeLower === 'image/heif'
                  ? '.heic'
                  : '.jpg';
          const neutralName = `client-upload-${idx + 1}${ext}`;
          neutralToOriginalFileName.set(neutralName, p.fileName);
          const effectiveQuality = sniffed
            ? mergeServerAndClientPhotoQuality(
                buf,
                sniffed,
                p.quality as ValidatedPhotoQuality | undefined,
                hasLiveVision,
              )
            : { sharpness: 0, brightness: 0, status: 'warn' as const, issues: ['obstructed'] };
          return {
            id: p.id,
            fileName: neutralName,
            mimeType: p.mimeType,
            base64Data: cleanBase64,
            ...(effectiveQuality ? { quality: effectiveQuality } : {}),
            ...(p.capturedAt ? { capturedAt: p.capturedAt } : {}),
            ...(p.videoSource ? { videoSource: p.videoSource } : {}),
          };
        });

        const combinedPhotos: InputPhoto[] = [...testCasePhotos, ...loadedPhotos, ...clientPhotos];
        validateCombinedPhotos(combinedPhotos);
        const schema = resolveServerSchema(body.schemaId ?? matchedTestCaseMeta?.schemaId);
        const result = await runSiteVisitPipeline({
          visitId: body.visitId || matchedTestCaseMeta?.id || `visit-${Date.now()}`,
          schema,
          photos: combinedPhotos,
          transcript,
          hooks,
        });

        // Restore original client display filenames ONLY after triage, extraction, verification,
        // and risk-radar have completed so local UI blob URLs resolve without affecting evidence.
        if (neutralToOriginalFileName.size > 0) {
          for (const tr of result.photoTriage) {
            const orig = neutralToOriginalFileName.get(tr.fileName);
            if (orig) tr.fileName = orig;
          }
          for (const ev of result.evidence) {
            if (ev.type === 'photo' && ev.file) {
              const orig = neutralToOriginalFileName.get(ev.file);
              if (orig) ev.file = orig;
            }
          }
          for (const item of result.items) {
            if (item.type === 'Image') {
              item.value = item.value.map((v) => neutralToOriginalFileName.get(v) ?? v);
            }
            for (const ev of item.evidence) {
              if (ev.type === 'photo' && ev.file) {
                const orig = neutralToOriginalFileName.get(ev.file);
                if (orig) ev.file = orig;
              }
            }
          }
        }

        // Bind the analyzed visitId to this authenticated session (subject to the hourly cap
        // MAX_VISITS_PER_SESSION_PER_HOUR) so `/api/customer-request` only accepts server-known visits.
        registerSessionVisit(session!.sessionId, result.visitId);

        // Fire-and-forget ClickHouse telemetry so cold Cloud wakeups NEVER stall stage response!
        void logVisitSummaryToClickHouse({
          visitId: result.visitId,
          schemaId: result.schemaId,
          mode: result.mode,
          filledCount: result.items.filter((i) => i.status === 'filled' && i.type !== 'Title')
            .length,
          conflictCount: result.items.filter((i) => i.status === 'conflict').length,
          missingCount: result.items.filter((i) => i.status === 'missing').length,
          needsHumanCount: result.items.filter((i) => i.status === 'needs_human').length,
          riskMinEur: result.totalRiskMinEur,
          riskMaxEur: result.totalRiskMaxEur,
        }).catch(() => {});

        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-note') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 8 * 1024 * 1024);
        const body = validateVoiceNoteBody(rawBody);
        const out = await transcribeSoloVoiceNote(body);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-live-turn') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 8 * 1024 * 1024);
        const { stream, ...body } = validateVoiceLiveTurnBody(rawBody);
        const turnStartedAt = Date.now();
        // Local diagnosis of live answers (LOG_VOICE_TURNS=1): one line per phase in the server log.
        const logTurn = (phase: string, turn: unknown) => {
          if (process.env.LOG_VOICE_TURNS !== '1') return;
          const t = turn as {
            skipped?: boolean;
            transcript?: string;
            transcriptionMode?: string;
            patches?: { itemId: string; nextStatus: string; proposedValue?: unknown }[];
            segment?: { speakerLabel?: string };
          };
          const patches =
            (t.patches ?? [])
              .map((p) => `${p.itemId}=${p.nextStatus}:${String(p.proposedValue)}`)
              .join(' | ') || 'keine';
          console.log(
            `[voice] ${new Date().toLocaleTimeString('de-DE')} ${phase} ${Date.now() - turnStartedAt}ms ` +
              `frage=${body.activeQuestion?.itemId ?? '-'} ${t.skipped ? 'SKIPPED ' : ''}` +
              `${t.transcriptionMode ?? ''} sprecher=${t.segment?.speakerLabel ?? '-'} ` +
              `text=${JSON.stringify(t.transcript ?? '')} -> ${patches}`,
          );
        };
        if (!stream) {
          const out = await processLiveVoiceTurn(body);
          logTurn('single', out);
          sendJson(res, 200, out);
          return;
        }
        // Two-phase NDJSON: line 1 = deterministic result right after STT, line 2 = LLM-verified
        // result for the same segment. Headers go out with the first line, so errors before it
        // still reach the normal JSON error path below.
        const writeLine = (turn: unknown) => {
          if (!res.headersSent) {
            res.writeHead(200, {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Accel-Buffering': 'no',
              ...SECURITY_HEADERS,
            });
          }
          res.write(`${JSON.stringify(turn)}\n`);
        };
        try {
          const out = await processLiveVoiceTurn({
            ...body,
            onEarlyResult: (early) => {
              logTurn('early', early);
              writeLine(early);
            },
          });
          logTurn('final', out);
          writeLine(out);
          res.end();
        } catch (err) {
          if (!res.headersSent) throw err;
          // The early answer is already applied on the client; the verification just ends here.
          console.warn(
            `[voice-live-turn] verification failed after early result: ${redactSecrets(String(err))}`,
          );
          res.end();
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-stt-stream') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 128 * 1024);
        sendJson(res, 200, appendLiveSttChunk(validateVoiceSttStreamBody(rawBody)));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-live-turn-batch') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 12 * 1024 * 1024);
        const body = validateVoiceLiveBatchBody(rawBody);
        const out = await processLiveVoiceTurnBatch(body);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-review') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 512 * 1024);
        const out = await runVoiceReview(validateVoiceReviewBody(rawBody));
        if (process.env.LOG_VOICE_TURNS === '1') {
          const changes = out.changes.map((c) => `${c.itemId}:${c.action}:${c.value ?? ''}`);
          const rejected = out.rejected.map((r) => `${r.itemId}:${r.action}:${r.why}`);
          console.log(
            `[voice-review] ${out.latencyMs}ms ${out.modelUsed ?? out.mode} segmente=${out.segmentCount} ` +
              `aenderungen=${changes.join(' | ') || 'keine'} verworfen=${rejected.join(' | ') || 'keine'}`,
          );
        }
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/live-frame') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, LIVE_FRAME_MAX_BODY_BYTES);
        const input = validateLiveFrameBody(rawBody);
        const out = await checkLiveFrame(input);
        // One line per frame, so the live latency can be read from the server log.
        console.log(
          `[live-frame] ${input.mode} ${out.latencyMs}ms ${out.modelUsed ?? out.mode} ${out.verdict} ${out.matchedItemId ?? '-'}`,
        );
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/video-ingest') {
        const contentType = baseMimeType(String(req.headers['content-type'] ?? ''));
        if (contentType.startsWith('video/')) {
          // Raw upload: body = video bytes, meta data in the query string.
          const mimeType = validateVideoMime(contentType);
          const meta = validateVideoMeta({
            id: url.searchParams.get('id') ?? undefined,
            fileName: url.searchParams.get('fileName') ?? undefined,
            language: url.searchParams.get('language') ?? undefined,
          });
          const out = await ingestVideo({
            mimeType,
            ...meta,
            writeInput: (target) => streamBodyToFile(req, target, LIMITS.maxVideoBytes),
          });
          sendJson(res, 200, out);
          return;
        }
        const rawBody = await readJsonBody<Record<string, unknown>>(
          req,
          LIMITS.maxVideoBase64Chars + 64 * 1024,
        );
        const body = validateVideoIngestBody(rawBody);
        const out = await ingestVideo({
          mimeType: body.mimeType,
          id: body.id,
          fileName: body.fileName,
          language: body.language,
          writeInput: (target) =>
            fs.promises.writeFile(target, Buffer.from(body.base64Data, 'base64'), { flag: 'wx' }),
        });
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-warning') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 32 * 1024);
        const body = validateVoiceWarningBody(rawBody);
        const out = await synthesizeBasementWarning(
          body.text || 'Achtung vor Abfahrt: Foto vom Hausanschlusskasten fehlt noch.',
        );
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 32 * 1024);
        const body = validateCustomerRequestBody(rawBody);
        if (!isSessionVisitRegistered(session!.sessionId, body.visitId)) {
          throw new FollowUpError(
            'Unbekannte oder nicht registrierte visitId für diese Sitzung. Bitte zuerst eine Analyse ausführen.',
          );
        }
        const ticket = await createCustomerMissingItemRequest({
          ...body,
          sessionId: session!.sessionId,
        });
        sendJson(res, 200, {
          token: ticket.token,
          visitId: ticket.visitId,
          itemId: ticket.itemId,
          deliveryMode: ticket.deliveryMode,
          targetMasked: ticket.targetMasked,
          demoCodeHint: ticket.deliveryMode === 'demo-outbox' ? '000000' : undefined,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request/verify') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 4 * 1024);
        const body = validateCustomerVerifyBody(rawBody);
        const tokenState = inspectCustomerFollowUpToken(body.token);
        if (!tokenState.exists || tokenState.expired) {
          const invalidLimit = GLOBAL_ROUTE_LIMITS['/api/customer-request/verify:invalid'];
          if (
            invalidLimit &&
            !allowGlobalRequest('/api/customer-request/verify:invalid', invalidLimit)
          ) {
            throw new RateLimitError('Zu viele ungültige Anfragen. Bitte kurz warten.', 60);
          }
          throw new FollowUpError('Ungültiges oder abgelaufenes Anfrage-Token.');
        }
        const validLimit = ROUTE_LIMITS['/api/customer-request/verify'];
        if (
          validLimit &&
          !allowScopedRequest(
            '/api/customer-request/verify',
            `token:${hashFollowUpToken(body.token)}`,
            validLimit,
          )
        ) {
          throw new RateLimitError('Zu viele Anfragen für dieses Token. Bitte kurz warten.', 60);
        }
        const verified = verifyCustomerFollowUp2FA(body.token, body.code);
        sendJson(res, 200, { ok: true, itemId: verified.itemId, verified: verified.verified });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request/upload') {
        const invalidUploadLimit = GLOBAL_ROUTE_LIMITS['/api/customer-request/upload:invalid'];
        const validUploadLimit = ROUTE_LIMITS['/api/customer-request/upload'];
        let uploadRateLimitCharged = false;

        // Cheaply check token existence & 2FA verified state BEFORE buffering 10 MB or decoding images.
        const rawBody = await readJsonBody<Record<string, unknown>>(
          req,
          10 * 1024 * 1024,
          (prefixText, totalBytes) => {
            const match = prefixText.match(/"token"\s*:\s*"([^"\\]{1,160})"/);
            if (match) {
              const candidateToken = match[1].trim();
              const state = inspectCustomerFollowUpToken(candidateToken);
              if (!state.exists || state.expired) {
                if (
                  invalidUploadLimit &&
                  !allowGlobalRequest('/api/customer-request/upload:invalid', invalidUploadLimit)
                ) {
                  throw new RateLimitError('Zu viele ungültige Anfragen. Bitte kurz warten.', 60);
                }
                throw new FollowUpError('Ungültiges oder abgelaufenes Anfrage-Token.');
              }
              if (
                validUploadLimit &&
                !allowScopedRequest(
                  '/api/customer-request/upload',
                  `token:${hashFollowUpToken(candidateToken)}`,
                  validUploadLimit,
                )
              ) {
                throw new RateLimitError(
                  'Zu viele Upload-Versuche für dieses Token. Bitte kurz warten.',
                  60,
                );
              }
              uploadRateLimitCharged = true;
              if (!state.verified) {
                throw new FollowUpError('Bitte zuerst den 2FA-Bestätigungscode verifizieren.');
              }
              if (state.completed) {
                throw new FollowUpError('Nachreichung wurde bereits abgeschlossen.');
              }
              return true;
            }
            if (totalBytes >= 4096) {
              if (
                invalidUploadLimit &&
                isGlobalRateLimitExhausted(
                  '/api/customer-request/upload:invalid',
                  invalidUploadLimit,
                )
              ) {
                throw new RateLimitError('Zu viele ungültige Anfragen. Bitte kurz warten.', 60);
              }
              return true;
            }
            return false;
          },
        );

        const body = validateCustomerUploadBody(rawBody);
        const tokenState = inspectCustomerFollowUpToken(body.token);
        if (!tokenState.exists || tokenState.expired) {
          if (
            !uploadRateLimitCharged &&
            invalidUploadLimit &&
            !allowGlobalRequest('/api/customer-request/upload:invalid', invalidUploadLimit)
          ) {
            throw new RateLimitError('Zu viele ungültige Anfragen. Bitte kurz warten.', 60);
          }
          throw new FollowUpError('Ungültiges oder abgelaufenes Anfrage-Token.');
        }
        if (
          !uploadRateLimitCharged &&
          validUploadLimit &&
          !allowScopedRequest(
            '/api/customer-request/upload',
            `token:${hashFollowUpToken(body.token)}`,
            validUploadLimit,
          )
        ) {
          throw new RateLimitError(
            'Zu viele Upload-Versuche für dieses Token. Bitte kurz warten.',
            60,
          );
        }
        if (!tokenState.verified) {
          throw new FollowUpError('Bitte zuerst den 2FA-Bestätigungscode verifizieren.');
        }
        if (tokenState.completed) {
          throw new FollowUpError('Nachreichung wurde bereits abgeschlossen.');
        }

        const cleanBase64 = body.base64Data.replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanBase64, 'base64');
        if (buf.length < 16) {
          throw new InputError('Hochgeladenes Bild ist leer oder beschädigt.');
        }
        const sniffed = sniffImageMime(buf);
        const declared =
          body.mimeType.toLowerCase() === 'image/heif' ? 'image/heic' : body.mimeType.toLowerCase();
        if (!sniffed || sniffed !== declared) {
          throw new InputError('Datei ist kein gültiges Bild des angegebenen Typs.');
        }
        // Only structurally decodable JPEGs (min resolution >= 640x480 + real entropy scan bytes + EOI)
        // can be sharpness-measured server-side. Customer uploads NEVER auto-fill (`needs_human` always).
        const isJpeg = sniffed === 'image/jpeg';
        const jpegInfo = isJpeg ? inspectJpegBuffer(buf) : undefined;
        const quality = jpegInfo?.decodable
          ? { sharpness: jpegInfo.sharpness, brightness: jpegInfo.brightness }
          : undefined;
        const qualityPassed = Boolean(quality && quality.sharpness >= 35);
        const completed = completeCustomerPhotoUpload(body.token);
        const neutralFileName = neutralCustomerUploadFileName(completed.itemId, sniffed);
        sendJson(res, 200, {
          ok: true,
          visitId: completed.visitId,
          itemId: completed.itemId,
          status: 'needs_human',
          value: [neutralFileName],
          bytes: buf.length,
          quality: quality
            ? { ...quality, passed: qualityPassed }
            : { passed: false, measured: false },
          evidence: {
            type: 'photo',
            id: `ev-customer-${completed.itemId}`,
            photoId: `customer-${Date.now()}`,
            file: neutralFileName,
            observation: qualityPassed
              ? 'vom Kunden nachgereicht – bitte prüfen (2FA bestätigt, technische Bildprüfung bestanden).'
              : quality
                ? 'vom Kunden nachgereicht – bitte prüfen (2FA bestätigt, Aufnahme wirkt unscharf).'
                : 'vom Kunden nachgereicht – bitte prüfen (2FA bestätigt, Bildqualität serverseitig nicht messbar oder Auflösung zu gering).',
          },
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/eval/run') {
        const rawBody = await readJsonBody<{
          mode?: 'live' | 'deterministic';
          useCache?: boolean;
        }>(req, 32 * 1024);
        const extraSchemas = loadAllServerSchemas();
        const useOfficialCases = hasOfficialReonicSchema(extraSchemas);
        const groundTruthCases = useOfficialCases ? loadGroundTruthTestCases() : [];
        const forceDeterministic = rawBody.mode === 'deterministic';
        const liveHooks = createLiveServerHooks({ useCache: rawBody.useCache });
        const hooks = forceDeterministic ? { lookupNorm: liveHooks.lookupNorm } : liveHooks;

        const report = await runBenchmarkSuite({
          cases: groundTruthCases.length > 0 ? groundTruthCases : undefined,
          dataset:
            groundTruthCases.length > 5
              ? 'reonic-ground-truth-tc01-tc09'
              : groundTruthCases.length > 0
                ? 'reonic-ground-truth-tc01-tc05'
                : 'synthetic-fixtures',
          extraSchemas,
          hooks,
          logToClickHouse: logEvalReportToClickHouse,
        });
        sendJson(res, 200, report);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/eval/history') {
        const history = await fetchRecentEvalRunsFromClickHouse(10);
        sendJson(res, 200, { history });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/analytics/summary') {
        const summary = await fetchAnalyticsSummaryFromClickHouse();
        sendJson(res, 200, summary);
        return;
      }

      sendJson(res, 404, { error: 'Route nicht gefunden.' });
    } catch (e) {
      const earlyCloseHeaders: http.OutgoingHttpHeaders = !req.complete
        ? { Connection: 'close' }
        : {};
      if (!req.complete) {
        res.once('finish', () => {
          if (!req.destroyed) req.destroy();
        });
      }
      if (e instanceof RateLimitError) {
        sendJson(
          res,
          429,
          { error: e.message },
          {
            ...earlyCloseHeaders,
            ...(e.retryAfterSec !== undefined ? { 'Retry-After': String(e.retryAfterSec) } : {}),
          },
        );
        return;
      }
      if (e instanceof InputError) {
        if (process.env.LOG_VOICE_TURNS === '1') {
          console.warn(`[api] 400 ${req.url?.split('?')[0]}: ${redactSecrets(e.message)}`);
        }
        sendJson(res, 400, { error: e.message }, earlyCloseHeaders);
        return;
      }
      if (e instanceof BusyError) {
        sendJson(res, 429, { error: e.message }, { ...earlyCloseHeaders, 'Retry-After': '5' });
        return;
      }
      if (e instanceof MediaToolError) {
        if (e.code === 'FFMPEG_MISSING') {
          sendJson(
            res,
            501,
            {
              error:
                'Video- und Audio-Umwandlung nicht verfügbar: ffmpeg ist auf diesem Rechner nicht installiert.',
              code: e.code,
            },
            earlyCloseHeaders,
          );
        } else {
          console.error(`[api] ${req.method} media failed: ${redactSecrets(e.message)}`);
          sendJson(
            res,
            422,
            {
              error:
                e.code === 'MEDIA_TIMEOUT'
                  ? 'Verarbeitung der Mediendatei hat zu lange gedauert.'
                  : 'Mediendatei konnte nicht verarbeitet werden.',
              code: e.code,
            },
            earlyCloseHeaders,
          );
        }
        return;
      }
      if ((e as Error).name === 'FollowUpError') {
        sendJson(res, 400, { error: (e as Error).message }, earlyCloseHeaders);
        return;
      }
      const safeMsg = redactSecrets(e instanceof Error ? e.message : String(e));
      console.error(`[api] ${req.method} request failed: ${safeMsg}`);
      sendJson(res, 500, { error: 'Interner Fehler. Details im Server-Log.' }, earlyCloseHeaders);
    } finally {
      if (acquiredLargeBodySlot) {
        inFlightLargeBodies = Math.max(0, inFlightLargeBodies - 1);
      }
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 45_000;
  server.keepAliveTimeout = 5_000;
  serverLaunchSecrets.set(server, launchSecret);
  return server;
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const server = createApiServer({ persistLaunchSecretPort: PORT });
  const publicDeployment = getPublicDeployment();
  if (!publicDeployment && (process.env.APHAN_PUBLIC_ORIGIN || process.env.APHAN_ACCESS_CODE)) {
    console.warn(
      '[deploy] Öffentlicher Modus AUS: APHAN_PUBLIC_ORIGIN muss eine exakte https-Origin sein und APHAN_ACCESS_CODE mind. 12 Zeichen haben. Server bindet nur 127.0.0.1.',
    );
  }
  // Only the explicit public deployment (origin + access code) listens beyond loopback.
  const bindHost = publicDeployment ? '0.0.0.0' : '127.0.0.1';
  server.listen(PORT, bindHost, () => {
    console.log(
      publicDeployment
        ? `APHAN Reonic public demo listening on ${bindHost}:${PORT} for ${publicDeployment.origin}`
        : `APHAN Reonic API server listening on http://127.0.0.1:${PORT}`,
    );
    if (publicDeployment && process.env.APHAN_WARMUP !== '0') {
      void warmUpDemoCases(server, PORT);
    }
  });
}

/**
 * Public deployment only: the hosting disk cache is empty after every (re)start, so the first
 * judge would wait ~1 min per demo case. Run the demo cases once through the real pipeline via
 * loopback (same guards, own session) so the Gemini/Tavily cache is warm. Failures are logged
 * and ignored; nothing here changes results, it only fills the existing request cache.
 */
async function warmUpDemoCases(server: http.Server, port: number): Promise<void> {
  const base = `http://127.0.0.1:${port}`;
  const caseIds = [
    'TC-04-hot-water-conflict',
    'TC-03-old-meter-cabinet',
    'TC-02-asbestos-roof',
    'TC-05-gaps-and-blurry',
    'TC-01-happy-path',
  ];
  try {
    const sessionRes = await fetch(`${base}/api/session`, {
      headers: { [LAUNCH_SECRET_HEADER]: getServerLaunchSecret(server) },
    });
    const cookie = (sessionRes.headers.get('set-cookie') ?? '').split(';')[0];
    if (!sessionRes.ok || !cookie) {
      console.warn(`[warmup] keine Sitzung (HTTP ${sessionRes.status}), übersprungen`);
      return;
    }
    for (const testCaseId of caseIds) {
      const started = Date.now();
      try {
        const res = await fetch(`${base}/api/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ testCaseId, useCache: true }),
        });
        const data = (await res.json().catch(() => ({}))) as { mode?: string };
        console.log(
          `[warmup] ${testCaseId}: HTTP ${res.status} ${data.mode ?? ''} in ${Math.round((Date.now() - started) / 1000)} s`,
        );
      } catch (e) {
        console.warn(`[warmup] ${testCaseId} fehlgeschlagen: ${redactSecrets(String(e))}`);
      }
    }
  } catch (e) {
    console.warn(`[warmup] abgebrochen: ${redactSecrets(String(e))}`);
  }
}

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSiteVisitPipeline } from '../src/pipeline/analyze.ts';
import { runBenchmarkSuite } from '../src/pipeline/eval.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { getServerConfig } from './env.ts';
import { createLiveServerHooks } from './gemini-hooks.ts';
import {
  LIVE_FRAME_MAX_BODY_BYTES,
  checkLiveFrame,
  validateLiveFrameBody,
} from './live-frame-check.ts';
import { processLiveVoiceTurn, processLiveVoiceTurnBatch } from './live-voice-sync.ts';
import { MediaToolError, isFfmpegAvailable } from './media.ts';
import {
  fetchAnalyticsSummaryFromClickHouse,
  fetchRecentEvalRunsFromClickHouse,
  logEvalReportToClickHouse,
  logVisitSummaryToClickHouse,
} from './partners/clickhouse.ts';
import { synthesizeBasementWarning, transcribeSoloVoiceNote } from './partners/gradium.ts';
import {
  completeCustomerPhotoUpload,
  createCustomerMissingItemRequest,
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
  InputError,
  LIMITS,
  ROUTE_LIMITS,
  SECURITY_HEADERS,
  allowScopedRequest,
  baseMimeType,
  checkRequestOrigin,
  checkSessionBootstrapRequest,
  checkStateChangingRequest,
  createSessionManager,
  dropEmptyTranscriptSegments,
  isLoopbackHost,
  rateLimitSubjectKey,
  redactSecrets,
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
  validateVoiceWarningBody,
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

const PORT = Number(process.env.API_PORT || 8787);

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<T> {
  const declaredLen = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.destroy();
    throw new InputError(`Anfrage zu groß (max. ${Math.round(maxBytes / 1024)} KB).`);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      req.destroy();
      throw new InputError(`Anfrage zu groß (max. ${Math.round(maxBytes / 1024)} KB).`);
    }
    chunks.push(buf);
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
 * Homeowner follow-up endpoints invoked via a shared follow-up link. They do not require a
 * consultant session cookie because they enforce their own 128-bit single-use ticket token
 * and timing-safe 6-digit 2FA verification in `server/partners/vonage.ts`.
 */
const HOMEOWNER_TOKEN_AUTH_POST_ROUTES = new Set([
  '/api/customer-request/verify',
  '/api/customer-request/upload',
]);

export function createApiServer(): http.Server {
  // Fresh 256-bit random session signing secret generated per server instance.
  const sessionManager = createSessionManager();

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      if (!rawUrl.startsWith('/')) {
        sendJson(res, 400, { error: 'Ungültige Anfrage-URL.' });
        return;
      }
      const url = new URL(rawUrl, 'http://127.0.0.1');

      // Local service: refuse DNS-rebinding requests that name a foreign host.
      if (!isLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { error: 'Unbekannter Host.' });
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'Methode nicht erlaubt.' });
        return;
      }

      // Fail-closed origin / CSRF checks on all requests before authentication or routing.
      if (req.method === 'POST') {
        const csrfError = checkStateChangingRequest(req.headers);
        if (csrfError) {
          sendJson(res, 403, { error: csrfError });
          return;
        }
      } else {
        const originError = checkRequestOrigin(req.headers);
        if (originError) {
          sendJson(res, 403, { error: originError });
          return;
        }
      }

      // Public liveness endpoint (exposes only boolean partner readiness flags, no visit data).
      if (req.method === 'GET' && url.pathname === '/api/health') {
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

      // Same-origin session bootstrap: issues an HttpOnly, SameSite=Strict cookie signed with
      // the server's random startup secret (verified with crypto.timingSafeEqual).
      if (req.method === 'GET' && url.pathname === '/api/session') {
        const bootstrapError = checkSessionBootstrapRequest(req.headers);
        if (bootstrapError) {
          sendJson(res, 403, { error: bootstrapError });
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
        const sessionLimit = GET_ROUTE_LIMITS['/api/session'];
        if (
          sessionLimit &&
          !allowScopedRequest('GET:/api/session', rateLimitSubjectKey(req), sessionLimit)
        ) {
          sendJson(res, 429, { error: 'Zu viele Sitzungsanfragen. Bitte kurz warten.' });
          return;
        }
        const issued = sessionManager.issue();
        const isTls = Boolean((req.socket as { encrypted?: boolean }).encrypted);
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
      // global ceiling across all callers. X-Forwarded-For is never trusted.
      const subjectKey = rateLimitSubjectKey(req, session?.sessionId);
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
        const opened = openSafeTestCasePhoto(
          decodeURIComponent(parts[0]),
          decodeURIComponent(parts[1]),
        );
        if (!opened) {
          sendJson(res, 404, { error: 'Foto nicht gefunden.' });
          return;
        }
        sendOpenedImageFile(res, opened);
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/reonic-photo/')) {
        const rawFile = decodeURIComponent(url.pathname.slice('/api/reonic-photo/'.length));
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

        // Strip caller-supplied visualCaptionHint and neutralize client fileName during analysis
        // so attacker-controlled filenames/captions can NEVER serve as evidence for values or risks.
        const neutralToOriginalFileName = new Map<string, string>();
        const clientPhotos: InputPhoto[] = rawClientPhotos.map((p, idx) => {
          const mimeLower = p.mimeType.toLowerCase();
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
          return {
            id: p.id,
            fileName: neutralName,
            mimeType: p.mimeType,
            base64Data: (p.base64Data ?? '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, ''),
            ...(p.quality ? { quality: p.quality } : {}),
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
          hooks: createLiveServerHooks({ useCache: body.useCache }),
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
        const body = validateVoiceLiveTurnBody(rawBody);
        const out = await processLiveVoiceTurn(body);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-live-turn-batch') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 12 * 1024 * 1024);
        const body = validateVoiceLiveBatchBody(rawBody);
        const out = await processLiveVoiceTurnBatch(body);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/live-frame') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, LIVE_FRAME_MAX_BODY_BYTES);
        const out = await checkLiveFrame(validateLiveFrameBody(rawBody));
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
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 32 * 1024);
        const body = validateCustomerVerifyBody(rawBody);
        const verified = verifyCustomerFollowUp2FA(body.token, body.code);
        sendJson(res, 200, { ok: true, itemId: verified.itemId, verified: verified.verified });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request/upload') {
        const rawBody = await readJsonBody<Record<string, unknown>>(req, 10 * 1024 * 1024);
        const body = validateCustomerUploadBody(rawBody);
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
        // Only structurally decodable JPEGs (SOF dimensions + SOS + EOI) can be sharpness-measured
        // server-side. Spoofed headers or other formats never auto-verify and land as needs_human.
        const isJpeg = sniffed === 'image/jpeg';
        const jpegInfo = isJpeg ? inspectJpegBuffer(buf) : undefined;
        const quality = jpegInfo?.decodable
          ? { sharpness: jpegInfo.sharpness, brightness: jpegInfo.brightness }
          : undefined;
        const qualityPassed = Boolean(quality && quality.sharpness >= 35);
        const completed = completeCustomerPhotoUpload(body.token);
        sendJson(res, 200, {
          ok: true,
          visitId: completed.visitId,
          itemId: completed.itemId,
          status: qualityPassed ? 'filled' : 'needs_human',
          value: [body.fileName],
          bytes: buf.length,
          quality: quality
            ? { ...quality, passed: qualityPassed }
            : { passed: false, measured: false },
          evidence: {
            type: 'photo',
            id: `ev-customer-${completed.itemId}`,
            photoId: `customer-${Date.now()}`,
            file: body.fileName,
            observation: qualityPassed
              ? 'Durch Hausbesitzer nach 2FA-Freigabe nachgereicht (Qualität geprüft).'
              : quality
                ? 'Durch Hausbesitzer nach 2FA-Freigabe nachgereicht, aber Aufnahme wirkt unscharf — manuelle Prüfung nötig.'
                : 'Durch Hausbesitzer nach 2FA-Freigabe nachgereicht; Bildqualität serverseitig nicht messbar — manuelle Prüfung nötig.',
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
      if (e instanceof InputError) {
        sendJson(res, 400, { error: e.message });
        return;
      }
      if (e instanceof BusyError) {
        sendJson(res, 429, { error: e.message });
        return;
      }
      if (e instanceof MediaToolError) {
        if (e.code === 'FFMPEG_MISSING') {
          sendJson(res, 501, {
            error:
              'Video- und Audio-Umwandlung nicht verfügbar: ffmpeg ist auf diesem Rechner nicht installiert.',
            code: e.code,
          });
        } else {
          console.error(`[api] ${req.method} media failed: ${redactSecrets(e.message)}`);
          sendJson(res, 422, {
            error:
              e.code === 'MEDIA_TIMEOUT'
                ? 'Verarbeitung der Mediendatei hat zu lange gedauert.'
                : 'Mediendatei konnte nicht verarbeitet werden.',
            code: e.code,
          });
        }
        return;
      }
      if ((e as Error).name === 'FollowUpError') {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      const safeMsg = redactSecrets(e instanceof Error ? e.message : String(e));
      console.error(`[api] ${req.method} request failed: ${safeMsg}`);
      sendJson(res, 500, { error: 'Interner Fehler. Details im Server-Log.' });
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 45_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const server = createApiServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`APHAN Reonic API server listening on http://127.0.0.1:${PORT}`);
  });
}

/**
 * Small, dependency-free safety layer for the local API server.
 *
 * - Rate limits for routes that cost money (Gemini, Vonage SMS, eval runs).
 * - Bounded rate-limit buckets so changing client keys cannot exhaust RAM.
 * - Input caps so a single request cannot trigger hundreds of model calls or TypeError 500s.
 * - Hardened HTTP response headers & secret-redacted server logs.
 */
import type http from 'node:http';

export const LIMITS = {
  maxPhotosPerVisit: 40,
  maxPhotoBase64Chars: 8 * 1024 * 1024, // ~6 MB per image
  maxTotalPhotoBase64Chars: 24 * 1024 * 1024, // ~18 MB total inline base64
  maxAudioBase64Chars: 6 * 1024 * 1024, // ~4.5 MB audio note
  maxVideoBytes: 96 * 1024 * 1024, // raw upload (Content-Type: video/*), streamed to a temp file
  maxVideoBase64Chars: 44 * 1024 * 1024, // ~32 MB video inside JSON
  maxTranscriptSegments: 600,
  maxSegmentChars: 4000,
  maxNoteChars: 2000,
  maxWarningChars: 500,
  maxLabelChars: 120,
  maxIdChars: 120,
  allowedImageMime: /^image\/(jpeg|png|webp|heic|heif)$/i,
  allowedAudioMime: /^audio\/(webm|wav|x-wav|ogg|mp4|mpeg|mp3)$/i,
  allowedVideoMime: /^video\/(mp4|quicktime|webm)$/i,
  allowedSttLanguages: ['de', 'en', 'fr', 'es', 'pt', 'any'] as const,
};

const MAX_BUCKETS = 4096;
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

/** Fixed-window limiter keyed by route + client address. Returns true if allowed. */
export function allowRequest(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now(),
): boolean {
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    if (!b && buckets.size >= MAX_BUCKETS) {
      for (const [k, v] of buckets) {
        if (v.resetAt <= now) buckets.delete(k);
      }
      if (buckets.size >= MAX_BUCKETS) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (b.count >= max) return false;
  b.count += 1;
  return true;
}

export function resetRateLimits(): void {
  buckets.clear();
}

export function clientKey(req: http.IncomingMessage): string {
  return req.socket.remoteAddress || 'unknown';
}

/** Route → [max requests, window ms]. Every cost-bearing or state-changing POST route MUST be listed here. */
export const ROUTE_LIMITS: Record<string, [number, number]> = {
  '/api/analyze': [30, 10 * 60_000],
  '/api/eval/run': [6, 60 * 60_000],
  '/api/customer-request': [10, 60 * 60_000],
  '/api/customer-request/verify': [30, 10 * 60_000],
  '/api/customer-request/upload': [20, 10 * 60_000],
  '/api/voice-note': [30, 10 * 60_000],
  '/api/voice-live-turn': [120, 10 * 60_000],
  // ~3 pieces per second while someone speaks (live speech-to-text during speech)
  '/api/voice-stt-stream': [4000, 10 * 60_000],
  '/api/voice-live-turn-batch': [60, 10 * 60_000],
  // Background re-check of the whole conversation: one call every ~45 s while recording.
  '/api/voice-review': [40, 10 * 60_000],
  '/api/live-frame': [300, 10 * 60_000], // one still every ~2.5 s while the live check runs
  '/api/video-ingest': [10, 10 * 60_000],
  '/api/voice-warning': [30, 10 * 60_000],
};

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

/**
 * Fail-closed CSRF guard for state-changing requests. Returns an error message or null.
 * - Browsers send `Sec-Fetch-Site`: only `same-origin` (our own page via the Vite proxy) and
 *   `none` (user-initiated) are accepted; `cross-site` *and* `same-site` are rejected.
 * - An `Origin` header, when present, must point at a loopback host.
 * - The body type must be JSON or a raw video upload. Both force a CORS preflight for any
 *   cross-origin caller, which this server never approves (no CORS headers are sent).
 */
export function checkStateChangingRequest(headers: {
  'sec-fetch-site'?: string | string[];
  origin?: string | string[];
  'content-type'?: string | string[];
}): string | null {
  const site = String(headers['sec-fetch-site'] ?? '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    return 'Cross-Site-Anfrage blockiert.';
  }
  const origin = headers.origin === undefined ? '' : String(headers.origin);
  if (origin && origin !== 'null') {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      return 'Cross-Site-Anfrage blockiert.';
    }
    if (!isLoopbackHost(originHost)) return 'Cross-Site-Anfrage blockiert.';
  } else if (origin === 'null') {
    return 'Cross-Site-Anfrage blockiert.';
  }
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
    if (typeof p.mimeType !== 'string' || !LIMITS.allowedImageMime.test(p.mimeType)) {
      throw new InputError('Nur JPEG, PNG, WebP oder HEIC erlaubt.');
    }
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
    throw new InputError('Video zu groß (max. ca. 32 MB als base64, sonst Roh-Upload nutzen).');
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
  const rawLabel = shortString(q.label, 2000, 'activeQuestion.label');
  const label = rawLabel ? clampText(rawLabel, LIMITS.maxLabelChars) : undefined;
  const rawQuestion = shortString(q.question, 2000, 'activeQuestion.question');
  const question = rawQuestion ? clampText(rawQuestion, 240) : undefined;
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
    // Labels are only context for the model: a long checklist label (Reonic texts can exceed the
    // limit) is shortened instead of rejecting the whole spoken answer.
    const label = clampText(requiredString(r.label, 2000, 'item.label'), LIMITS.maxLabelChars);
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
  itemLabel: string;
} {
  const visitId = shortString(body.visitId, LIMITS.maxIdChars, 'visitId') || 'visit-demo';
  const itemId = requiredString(body.itemId, LIMITS.maxIdChars, 'itemId');
  const itemLabel = requiredString(body.itemLabel, LIMITS.maxLabelChars, 'itemLabel');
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

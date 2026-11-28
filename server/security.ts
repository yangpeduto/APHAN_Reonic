/**
 * Small, dependency-free safety layer for the local API server.
 *
 * - Rate limits for routes that cost money (Gemini, Vonage SMS, eval runs).
 * - Input caps so a single request cannot trigger hundreds of model calls.
 * - Generic error responses (details only in the server log).
 */
import type http from 'node:http';

export const LIMITS = {
  maxPhotosPerVisit: 40,
  maxPhotoBase64Chars: 8 * 1024 * 1024, // ~6 MB per image
  maxTranscriptSegments: 600,
  maxSegmentChars: 4000,
  maxNoteChars: 2000,
  maxIdChars: 120,
  allowedImageMime: /^image\/(jpeg|png|webp|heic|heif)$/i,
};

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

/** Route → [max requests, window ms]. Only routes that cost money or send SMS. */
export const ROUTE_LIMITS: Record<string, [number, number]> = {
  '/api/analyze': [30, 10 * 60_000],
  '/api/eval/run': [6, 60 * 60_000],
  '/api/customer-request': [10, 60 * 60_000],
  '/api/customer-request/verify': [30, 10 * 60_000],
  '/api/voice-note': [30, 10 * 60_000],
  '/api/voice-warning': [30, 10 * 60_000],
};

export class InputError extends Error {}

function shortString(v: unknown, max: number, name: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new InputError(`${name} muss Text sein.`);
  if (v.length > max) throw new InputError(`${name} ist zu lang.`);
  return v;
}

/** Validates and trims the /api/analyze body in place. Throws InputError on bad input. */
export function validateAnalyzeBody(body: Record<string, unknown>): void {
  shortString(body.visitId, LIMITS.maxIdChars, 'visitId');
  shortString(body.schemaId, LIMITS.maxIdChars, 'schemaId');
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
  for (const f of reonicPhotos) shortString(f, LIMITS.maxIdChars, 'reonicPhotoFiles[]');
  for (const p of photos as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') throw new InputError('Ungültiges Foto.');
    shortString(p.id, LIMITS.maxIdChars, 'photo.id');
    shortString(p.fileName, LIMITS.maxIdChars, 'photo.fileName');
    if (typeof p.mimeType !== 'string' || !LIMITS.allowedImageMime.test(p.mimeType)) {
      throw new InputError('Nur JPEG, PNG, WebP oder HEIC erlaubt.');
    }
    if (p.base64Data !== undefined) {
      if (typeof p.base64Data !== 'string' || p.base64Data.length > LIMITS.maxPhotoBase64Chars) {
        throw new InputError('Foto zu groß (max. ca. 6 MB).');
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
    shortString(s.text, LIMITS.maxSegmentChars, 'segment.text');
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

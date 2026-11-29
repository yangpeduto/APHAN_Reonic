import {
  mergeProposals,
  type Answer,
  type ConflictingProposal,
  type Media,
  type Status,
  type Visit,
} from '../domain.ts';
import type {
  BoundingBox2D,
  ChecklistSchema,
  ConflictKind,
  EvalBenchmarkReport,
  InputPhoto,
  InputTranscriptSegment,
  RiskLevel,
  SiteVisitPipelineResult,
  VideoIngestResponse,
  VoiceNoteResponse,
} from './types.ts';
import { mergePipelineAnswersPreservingEdits } from './types.ts';

export type StudioZoneId = 'dach' | 'heizung' | 'elektro' | 'aufstellort';
export type StudioSceneKind = 'nameplate' | 'tank' | 'cabinet' | 'roof' | 'hak';

export type StudioEvidenceItem = {
  id: string;
  type: 'photo' | 'transcript';
  photoId?: string;
  title: string;
  slotLabel: string;
  customImageUrl?: string;
  illustrationKind?: StudioSceneKind;
  box_2d?: BoundingBox2D;
  wholeImage?: boolean;
  boxLabel?: string;
  boxTone?: 'ok' | 'warn' | 'conflict';
  timestamp?: string;
  speaker?: 'Kunde' | 'Berater (Solo-Notiz)';
  excerpt?: string;
  highlightPhrase?: string;
};

export type StudioChecklistItem = {
  id: string;
  zoneId: StudioZoneId;
  label: string;
  shortValue: string;
  value: string[];
  status: Status;
  evidenceIds: string[];
  photoProposal?: string;
  transcriptProposal?: string;
  conflictKind?: ConflictKind;
  conflictOptions?: string[];
  conflictingProposal?: ConflictingProposal;
  note: string;
  humanEdited: boolean;
  required?: boolean;
};

export type StudioRiskItem = {
  id: string;
  code: string;
  level: RiskLevel;
  severity: 'high' | 'medium';
  relatedItemId: string;
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  normCode: string;
  normSnippet: string;
  normUrl: string;
  normSource: 'tavily-live' | 'curated-fallback';
};

export type ServerTestCaseSummary = {
  id: string;
  title: string;
  schemaId: string;
  photoCount: number;
  photos: { id: string; fileName: string; url: string }[];
  transcriptSegments: number;
  expectedFlags: string[];
};

/**
 * Client-side photo batch limits aligned with `server/security.ts` LIMITS
 * (base64 expands binary bytes by 4/3). Enforced BEFORE any `arrayBuffer()` / base64 conversion
 * so oversized batches cannot exhaust browser memory and are clearly reported instead of sliced.
 */
export const CLIENT_PHOTO_LIMITS = {
  maxPhotosPerVisit: 40,
  maxPhotoBase64Chars: 8 * 1024 * 1024, // ~6 MiB raw per photo
  maxTotalPhotoBase64Chars: 24 * 1024 * 1024, // ~18 MiB raw total across all photos
  maxAudioBase64Chars: 6 * 1024 * 1024, // ~4.5 MiB raw audio
  maxPhotoBytes: Math.floor((8 * 1024 * 1024) / 4) * 3,
  maxTotalPhotoBytes: Math.floor((24 * 1024 * 1024) / 4) * 3,
} as const;

export type PhotoBatchLimitCheck =
  | { ok: true; photoCount: number; estimatedTotalBase64Chars: number; totalBytes: number }
  | {
      ok: false;
      code: 'TOO_MANY_PHOTOS' | 'PHOTO_TOO_LARGE' | 'TOTAL_SIZE_EXCEEDED';
      error: string;
      photoCount: number;
      estimatedTotalBase64Chars: number;
      totalBytes: number;
    };

export function estimateBase64Chars(byteLength: number): number {
  if (!Number.isFinite(byteLength) || byteLength <= 0) return 0;
  return Math.ceil(byteLength / 3) * 4;
}

function formatMegabytesDe(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',');
}

export function validatePhotoBatchLimits(
  items: readonly { name?: string; size: number }[],
  existing?: { photoCount?: number; base64Chars?: number },
): PhotoBatchLimitCheck {
  const existingCount = Math.max(0, existing?.photoCount ?? 0);
  const existingBase64 = Math.max(0, existing?.base64Chars ?? 0);
  const photoCount = existingCount + items.length;
  let totalBytes = 0;
  let batchBase64Chars = 0;

  for (const item of items) {
    const size = Number.isFinite(item.size) && item.size > 0 ? item.size : 0;
    totalBytes += size;
    batchBase64Chars += estimateBase64Chars(size);
  }
  const estimatedTotalBase64Chars = existingBase64 + batchBase64Chars;

  if (photoCount > CLIENT_PHOTO_LIMITS.maxPhotosPerVisit) {
    return {
      ok: false,
      code: 'TOO_MANY_PHOTOS',
      error: `Zu viele Fotos ausgewählt (${photoCount} von maximal ${CLIENT_PHOTO_LIMITS.maxPhotosPerVisit} Fotos pro Besuch). Bitte Auswahl verkleinern.`,
      photoCount,
      estimatedTotalBase64Chars,
      totalBytes,
    };
  }

  for (const item of items) {
    const size = Number.isFinite(item.size) && item.size > 0 ? item.size : 0;
    if (estimateBase64Chars(size) > CLIENT_PHOTO_LIMITS.maxPhotoBase64Chars) {
      const label = item.name ? ` „${item.name}“` : '';
      return {
        ok: false,
        code: 'PHOTO_TOO_LARGE',
        error: `Foto${label} überschreitet das Einzel-Limit (${formatMegabytesDe(size)} MB; maximal 6,0 MB je Foto). Bitte verkleinern oder entfernen.`,
        photoCount,
        estimatedTotalBase64Chars,
        totalBytes,
      };
    }
  }

  if (estimatedTotalBase64Chars > CLIENT_PHOTO_LIMITS.maxTotalPhotoBase64Chars) {
    const totalApproxBytes = totalBytes + Math.floor((existingBase64 * 3) / 4);
    return {
      ok: false,
      code: 'TOTAL_SIZE_EXCEEDED',
      error: `Gesamtgröße der Fotos überschreitet das Limit (${formatMegabytesDe(totalApproxBytes)} MB; maximal 18,0 MB gesamt / 24 MB Base64). Bitte weniger oder kleinere Fotos auswählen.`,
      photoCount,
      estimatedTotalBase64Chars,
      totalBytes,
    };
  }

  return { ok: true, photoCount, estimatedTotalBase64Chars, totalBytes };
}

async function blobToBase64(
  blob: Blob,
  maxBase64Chars: number = CLIENT_PHOTO_LIMITS.maxPhotoBase64Chars,
): Promise<string> {
  if (estimateBase64Chars(blob.size) > maxBase64Chars) {
    const maxMb = formatMegabytesDe(Math.floor((maxBase64Chars * 3) / 4));
    throw new Error(
      `Datei überschreitet das lokale Größenlimit (${formatMegabytesDe(blob.size)} MB; maximal ${maxMb} MB vor Base64-Kodierung).`,
    );
  }
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  const CHUNK_SIZE = 8192;
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(chunks.join(''));
}

export async function mediaToInputPhotos(
  mediaList: Media[],
  existing?: { photoCount?: number; base64Chars?: number },
): Promise<InputPhoto[]> {
  const images = mediaList.filter((m) => m.type.startsWith('image/'));
  const check = validatePhotoBatchLimits(
    images.map((m) => ({ name: m.name, size: m.blob.size })),
    existing,
  );
  if (!check.ok) {
    throw new Error(check.error);
  }
  return Promise.all(
    images.map(async (m) => ({
      id: m.id,
      fileName: m.name,
      mimeType: m.type,
      base64Data: await blobToBase64(m.blob, CLIENT_PHOTO_LIMITS.maxPhotoBase64Chars),
    })),
  );
}

let uploadPhotoSeq = 0;

export async function filesToInputPhotos(
  files: File[],
  existing?: { photoCount?: number; base64Chars?: number },
): Promise<InputPhoto[]> {
  const images = files.filter((f) => f.type.startsWith('image/'));
  const check = validatePhotoBatchLimits(
    images.map((f) => ({ name: f.name, size: f.size })),
    existing,
  );
  if (!check.ok) {
    throw new Error(check.error);
  }
  return Promise.all(
    images.map(async (f) => ({
      id: `upload-${++uploadPhotoSeq}-${f.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      fileName: f.name,
      mimeType: f.type || 'image/jpeg',
      base64Data: await blobToBase64(f, CLIENT_PHOTO_LIMITS.maxPhotoBase64Chars),
    })),
  );
}

function classifyZone(id: string, label: string): StudioZoneId {
  const s = `${id} ${label}`.toLowerCase();
  if (
    s.includes('outdoor') ||
    s.includes('neighbour') ||
    s.includes('nachbar') ||
    s.includes('aufstellort')
  ) {
    return 'aufstellort';
  }
  if (
    s.includes('meter') ||
    s.includes('zähler') ||
    s.includes('service connection') ||
    s.includes('house_connection') ||
    s.includes('hausanschluss') ||
    s.includes('14a enwg') ||
    s.includes('control box') ||
    s.includes('steuerbox') ||
    s.includes('charging') ||
    s.includes('wallbox') ||
    s.includes('fuse') ||
    s.includes('quality check')
  ) {
    return 'elektro';
  }
  if (
    s.includes('hot water') ||
    s.includes('warmwasser') ||
    s.includes('heating') ||
    s.includes('heizung') ||
    s.includes('boiler') ||
    s.includes('solar thermal') ||
    s.includes('passage') ||
    s.includes('indoor unit')
  ) {
    return 'heizung';
  }
  return 'dach';
}

function inferIllustrationKind(fileAndLabel: string): StudioSceneKind {
  const s = fileAndLabel.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) return 'nameplate';
  if (s.includes('hak') || s.includes('service_connection') || s.includes('connection')) {
    return 'hak';
  }
  if (s.includes('meter') || s.includes('zähler') || s.includes('cabinet')) return 'cabinet';
  if (
    s.includes('boiler') ||
    s.includes('tank') ||
    s.includes('heating') ||
    s.includes('speicher')
  ) {
    return 'tank';
  }
  return 'roof';
}

function cleanUiDashes(text: string): string {
  return text
    .replace(/^\s*-\s+/, '')
    .replace(/\s+—\s+/g, ': ')
    .replace(/—/g, ': ')
    .replace(/\s+[–-]\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
    .replace(/(\d[\d.,]*)\s*–\s*(\d[\d.,]*\s*(?:€|dB))/g, '$1 bis $2');
}

/**
 * Drop-in adapter converting `SiteVisitPipelineResult` (`/api/analyze` or `live-result.json`)
 * directly into `AphanFieldStudio`'s `items`, `evidenceMap`, and `risks` state!
 * Maps photo URLs to `/api/test-case-photo/:caseId/:file` so `ZoomablePhotoStage` renders real photos + `box_2d`.
 */
export function mapPipelineResultToStudioView(
  result: SiteVisitPipelineResult,
  options?: {
    testCaseId?: string;
    localPhotoUrlsByPhotoId?: Record<string, string>;
    localPhotoUrlsByFileName?: Record<string, string>;
    existingItems?: StudioChecklistItem[];
  },
): {
  items: StudioChecklistItem[];
  evidenceMap: Record<string, StudioEvidenceItem>;
  risks: StudioRiskItem[];
} {
  const evidenceMap: Record<string, StudioEvidenceItem> = {};
  const itemStatusById = new Map(result.items.map((i) => [i.id, i.status]));

  // Track unique photoIds per filename so duplicate upload filenames never mismatch a displayed photo.
  const photoIdsByFileName = new Map<string, Set<string>>();
  for (const tr of result.photoTriage) {
    const set = photoIdsByFileName.get(tr.fileName) ?? new Set<string>();
    set.add(tr.photoId);
    photoIdsByFileName.set(tr.fileName, set);
  }
  for (const ev of result.evidence) {
    if (ev.type === 'photo' && ev.file && ev.photoId) {
      const set = photoIdsByFileName.get(ev.file) ?? new Set<string>();
      set.add(ev.photoId);
      photoIdsByFileName.set(ev.file, set);
    }
  }

  result.evidence.forEach((ev, idx) => {
    if (ev.type === 'photo') {
      const fileName = ev.file ?? `${ev.photoId ?? 'photo'}.jpg`;
      const hasDuplicateFileName = (photoIdsByFileName.get(fileName)?.size ?? 0) > 1;
      const localUrlById = ev.photoId ? options?.localPhotoUrlsByPhotoId?.[ev.photoId] : undefined;
      const localUrlByFileName = !hasDuplicateFileName
        ? options?.localPhotoUrlsByFileName?.[fileName]
        : undefined;
      const localUrl = localUrlById ?? localUrlByFileName;
      const serverUrl = options?.testCaseId
        ? `/api/test-case-photo/${encodeURIComponent(options.testCaseId)}/${encodeURIComponent(fileName)}`
        : !hasDuplicateFileName
          ? `/api/reonic-photo/${encodeURIComponent(fileName)}`
          : undefined;

      const linkedItem = result.items.find((it) => it.evidenceIds.includes(ev.id));
      const linkedStatus = linkedItem ? itemStatusById.get(linkedItem.id) : 'filled';
      const boxTone: StudioEvidenceItem['boxTone'] =
        linkedStatus === 'conflict' ? 'conflict' : linkedStatus === 'needs_human' ? 'warn' : 'ok';

      const sepMatch = ev.label.match(/\s+—\s+|:\s+/);
      const rawObs =
        sepMatch && sepMatch.index !== undefined
          ? cleanUiDashes(ev.label.slice(sepMatch.index + sepMatch[0].length).trim())
          : fileName;
      const isWholeImage = Boolean(ev.wholeImage || !ev.box_2d);
      evidenceMap[ev.id] = {
        id: ev.id,
        type: 'photo',
        ...(ev.photoId ? { photoId: ev.photoId } : {}),
        title: cleanUiDashes(ev.label),
        slotLabel: `Foto ${String(idx + 1).padStart(2, '0')} · ${fileName.slice(0, 22)}`,
        customImageUrl: localUrl ?? serverUrl,
        illustrationKind: inferIllustrationKind(`${fileName} ${ev.label}`),
        box_2d: ev.box_2d,
        wholeImage: isWholeImage,
        boxLabel: isWholeImage ? `Ganzes Bild · ${rawObs}` : rawObs,
        boxTone,
      };
    } else {
      const isConsultant =
        ev.label.toLowerCase().includes('berater') || ev.label.toLowerCase().includes('notiz');
      evidenceMap[ev.id] = {
        id: ev.id,
        type: 'transcript',
        title: cleanUiDashes(ev.label),
        slotLabel: `Ton ${ev.timestamp ?? '00:00'}`,
        timestamp: ev.timestamp,
        speaker: isConsultant ? 'Berater (Solo-Notiz)' : 'Kunde',
        excerpt: ev.excerpt ? `„${ev.excerpt}“` : '',
        highlightPhrase: ev.excerpt?.slice(0, 48),
      };
    }
  });

  const items: StudioChecklistItem[] = result.items
    .filter((i) => i.type !== 'Title' && !i.hiddenByCondition)
    .map((i) => {
      const joined = i.value.join(', ');
      const shortValue =
        i.status === 'missing'
          ? i.type === 'Image'
            ? 'Foto fehlt'
            : 'Angabe fehlt'
          : i.status === 'conflict'
            ? `Widerspruch (${joined || 'prüfen'})`
            : i.status === 'needs_human'
              ? joined || 'Manuell prüfen'
              : joined.length > 42
                ? `${joined.slice(0, 39)}…`
                : joined || 'Belegt';

      const conflictOpts = i.conflictingValues?.map((vals) => vals.join(', ')).filter(Boolean);
      const photoProposal =
        i.photoValue?.join(', ') ||
        (i.status === 'conflict' && conflictOpts?.[0] ? conflictOpts[0] : undefined);
      const transcriptProposal =
        i.transcriptValue?.join(', ') ||
        (i.status === 'conflict' && conflictOpts?.[1] ? conflictOpts[1] : undefined);

      return {
        id: i.id,
        zoneId: classifyZone(i.id, i.label),
        label: i.label,
        shortValue,
        value: i.value,
        status: i.status,
        evidenceIds: i.evidenceIds,
        photoProposal,
        transcriptProposal,
        ...(i.conflictKind ? { conflictKind: i.conflictKind } : {}),
        ...(conflictOpts && conflictOpts.length >= 2 ? { conflictOptions: conflictOpts } : {}),
        note: cleanUiDashes(i.note),
        humanEdited: i.humanEdited,
        required: i.required,
      };
    });

  // Preserve protected human-edited studio items across conditional re-analysis even if hiddenByCondition,
  // while surfacing later conflicts from newly arrived evidence via `mergeProposals`.
  if (options?.existingItems?.length) {
    const mappedById = new Map(items.map((it, idx) => [it.id, idx]));
    for (const prev of options.existingItems) {
      if (!prev.humanEdited) continue;
      const existingIdx = mappedById.get(prev.id);
      if (existingIdx !== undefined) {
        const next = items[existingIdx];
        const [mergedAnswer] = mergeProposals(
          [
            {
              id: prev.id,
              label: prev.label,
              value: prev.value,
              status: prev.status,
              evidenceIds: prev.evidenceIds,
              note: prev.note,
              humanEdited: prev.humanEdited,
            },
          ],
          [
            {
              id: next.id,
              label: next.label,
              value: next.value,
              status: next.status,
              evidenceIds: next.evidenceIds,
              note: next.note,
              humanEdited: next.humanEdited,
            },
          ],
        );
        const humanText = prev.value.join(', ');
        const proposalText =
          mergedAnswer.conflictingProposal?.value.join(', ') ||
          next.value.join(', ') ||
          next.note.trim();
        const fallbackOptions = [humanText, proposalText].filter(Boolean);
        items[existingIdx] = {
          ...prev,
          status: mergedAnswer.status,
          evidenceIds: mergedAnswer.evidenceIds,
          note: mergedAnswer.note,
          humanEdited: true,
          ...(mergedAnswer.status === 'conflict'
            ? {
                shortValue: `Widerspruch (${humanText || 'prüfen'})`,
                photoProposal: next.photoProposal ?? prev.photoProposal ?? (humanText || undefined),
                transcriptProposal:
                  next.transcriptProposal ?? prev.transcriptProposal ?? (proposalText || undefined),
                conflictKind: next.conflictKind ?? prev.conflictKind,
                conflictOptions:
                  next.conflictOptions ??
                  prev.conflictOptions ??
                  (fallbackOptions.length >= 2 ? fallbackOptions : undefined),
                ...(mergedAnswer.conflictingProposal
                  ? { conflictingProposal: mergedAnswer.conflictingProposal }
                  : {}),
              }
            : {}),
        };
      } else {
        items.push({ ...prev });
      }
    }
  }

  const risks: StudioRiskItem[] = result.risks.map((r) => ({
    id: r.id,
    code: r.code,
    level: r.level,
    severity: r.level === 'high' ? 'high' : 'medium',
    relatedItemId: r.relatedItemId ?? items[0]?.id ?? '',
    title: cleanUiDashes(r.title),
    explanation: cleanUiDashes(r.explanation),
    costMinEur: r.costMinEur,
    costMaxEur: r.costMaxEur,
    normCode: r.citation.normCode,
    normSnippet: cleanUiDashes(r.citation.snippet),
    normUrl: r.citation.url,
    normSource: r.citation.source,
  }));

  return { items, evidenceMap, risks };
}

let lastAnalyzedVisitId: string | null = null;

/** Records the server-registered `visitId` returned by a successful `/api/analyze` call. */
export function rememberAnalyzedVisitId(visitId: string | undefined | null): void {
  const clean = typeof visitId === 'string' ? visitId.trim() : '';
  lastAnalyzedVisitId = clean || null;
}

/** Returns the most recent server-registered `visitId` for this browser session, if any. */
export function getLastAnalyzedVisitId(): string | null {
  return lastAnalyzedVisitId;
}

/**
 * Rewrites a `/api/customer-request` fetch body to use the server-registered `visitId` from the
 * latest `/api/analyze` call so UI callers that build synthetic client suffixes still target the
 * active session-bound visit.
 */
export function bindCustomerRequestInitToRegisteredVisit(
  init?: RequestInit,
): RequestInit | undefined {
  if (!lastAnalyzedVisitId || !init || typeof init.body !== 'string') return init;
  try {
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return init;
    return {
      ...init,
      body: JSON.stringify({
        ...parsed,
        visitId: lastAnalyzedVisitId,
      }),
    };
  } catch {
    return init;
  }
}

/**
 * Frontend integration SDK for Zone 2 (`src/App.tsx` & `AphanFieldStudio.tsx`):
 * Calls `/api/analyze` and safely merges proposals without overwriting `humanEdited: true` answers!
 */
export async function analyzeVisitViaServer(params: {
  visit: Visit;
  schemaId?: string;
  testCaseId?: string;
  transcript?: InputTranscriptSegment[];
}): Promise<{ result: SiteVisitPipelineResult; mergedAnswers: Answer[] }> {
  const photos = await mediaToInputPhotos(params.visit.media);
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visitId: params.visit.id,
      schemaId: params.schemaId,
      testCaseId: params.testCaseId,
      photos,
      transcript: params.transcript ?? [],
      note: params.visit.note,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Analyse fehlgeschlagen (HTTP ${res.status})`);
  }
  const result = (await res.json()) as SiteVisitPipelineResult;
  rememberAnalyzedVisitId(result.visitId);
  const mergedAnswers = mergePipelineAnswersPreservingEdits(params.visit.answers, result.items);

  return { result, mergedAnswers };
}

export async function fetchTestCasesViaServer(): Promise<ServerTestCaseSummary[]> {
  const res = await fetch('/api/test-cases');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { cases: ServerTestCaseSummary[] };
  return data.cases;
}

export async function analyzeTestCaseViaServer(params: {
  testCaseId: string;
  note?: string;
  useCache?: boolean;
}): Promise<{
  result: SiteVisitPipelineResult;
  studio: ReturnType<typeof mapPipelineResultToStudioView>;
}> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      testCaseId: params.testCaseId,
      note: params.note,
      useCache: params.useCache,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Analyse fehlgeschlagen (HTTP ${res.status})`);
  }
  const result = (await res.json()) as SiteVisitPipelineResult;
  rememberAnalyzedVisitId(result.visitId);
  return {
    result,
    studio: mapPipelineResultToStudioView(result, { testCaseId: result.visitId }),
  };
}

export type SttLanguageCode = 'de' | 'en' | 'fr' | 'es' | 'pt' | 'any';

/**
 * Sends a recorded solo voice note to `/api/voice-note` (Gradium STT, Gemini audio as fallback).
 * `text` is empty for silent / empty / too short recordings (see `reason`).
 */
export async function transcribeVoiceNoteViaServer(params: {
  audioBlob?: Blob;
  fallbackText?: string;
  language?: SttLanguageCode;
}): Promise<VoiceNoteResponse> {
  const audioBase64 = params.audioBlob
    ? await blobToBase64(params.audioBlob, CLIENT_PHOTO_LIMITS.maxAudioBase64Chars)
    : undefined;
  const res = await fetch('/api/voice-note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      mimeType: params.audioBlob?.type || 'audio/webm',
      fallbackText: params.fallbackText,
      language: params.language,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as VoiceNoteResponse;
}

/**
 * Turns a voice-note answer into transcript segments for `/api/analyze`.
 * Returns [] when nothing was heard, so an empty note can never become evidence.
 */
export function voiceNoteToTranscriptSegments(
  note: Pick<VoiceNoteResponse, 'text' | 'segments'>,
  idPrefix = 'note',
): InputTranscriptSegment[] {
  if (!note.text.trim()) return [];
  const parts = note.segments.filter((s) => s.text.trim());
  const source = parts.length > 0 ? parts : [{ text: note.text, startSeconds: 0, endSeconds: 0 }];
  return source.map((s, i) => {
    const sec = Math.max(0, Math.floor(s.startSeconds));
    const clock = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    return {
      id: `${idPrefix}-${i + 1}`,
      speaker: 'voice_note' as const,
      startSeconds: sec,
      timestamp: clock,
      text: s.text.trim(),
    };
  });
}

/**
 * Uploads one walkthrough video (MP4 / MOV / WebM, max. 96 MB, first 120 s are used) to
 * `/api/video-ingest`. The answer contains stills as normal `photos` and the spoken words as
 * `transcript` segments: append both to the `/api/analyze` request. Needs ffmpeg on the server
 * (`GET /api/health` reports `media.ffmpeg`); otherwise the thrown error says so.
 */
export async function ingestVideoViaServer(
  file: Blob,
  opts: { id?: string; fileName?: string; language?: SttLanguageCode } = {},
): Promise<VideoIngestResponse> {
  const query = new URLSearchParams();
  const fileName = opts.fileName ?? (file instanceof File ? file.name : undefined);
  if (opts.id) query.set('id', opts.id);
  if (fileName) query.set('fileName', fileName.slice(0, 120));
  if (opts.language) query.set('language', opts.language);
  const res = await fetch(`/api/video-ingest?${query.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': (file.type || 'video/mp4').split(';')[0] },
    body: file,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Video-Verarbeitung fehlgeschlagen (HTTP ${res.status})`);
  }
  return (await res.json()) as VideoIngestResponse;
}

export async function verifyCustomer2FAViaServer(params: {
  token: string;
  code: string;
}): Promise<{ ok: boolean; itemId: string; verified: boolean }> {
  const res = await fetch('/api/customer-request/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; itemId: string; verified: boolean };
}

export async function fetchSchemasViaServer(): Promise<ChecklistSchema[]> {
  const res = await fetch('/api/schemas');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { schemas: ChecklistSchema[] };
  return data.schemas;
}

export async function speakBasementWarningViaServer(text: string): Promise<string> {
  const res = await fetch('/api/voice-warning', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { audioBase64: string; mimeType: string };
  return `data:${data.mimeType};base64,${data.audioBase64}`;
}

export async function runEvalViaServer(): Promise<EvalBenchmarkReport> {
  const res = await fetch('/api/eval/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as EvalBenchmarkReport;
}

export type ServerAnalyticsSummary = {
  configured: boolean;
  visits: {
    totalRuns: number;
    totalFilled: number;
    totalConflicts: number;
    totalMissing: number;
    totalNeedsHuman: number;
    avgRiskMinEur: number;
    avgRiskMaxEur: number;
    totalRiskMinEur: number;
    totalRiskMaxEur: number;
  };
  bySchemaMode: {
    schemaId: string;
    mode: string;
    runs: number;
    avgFilled: number;
    avgConflicts: number;
    avgRiskMaxEur: number;
  }[];
  evals: {
    totalRuns: number;
    avgAccuracy: number;
    avgConflictRecall: number;
    avgHallucinationRate: number;
    latestAccuracy: number | null;
  };
};

export async function fetchAnalyticsSummaryViaServer(): Promise<ServerAnalyticsSummary> {
  const res = await fetch('/api/analytics/summary');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ServerAnalyticsSummary;
}

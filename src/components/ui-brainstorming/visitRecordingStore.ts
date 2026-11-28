/**
 * Continuous Visit Audio Recording Store (Own IndexedDB + In-Memory Fallback)
 * Stores compressed MediaRecorder slices incrementally per visit and session part
 * so a reload or crash loses at most one timeslice, while preserving exact visit
 * timeline offsets across stop/start sessions.
 */

export const VISIT_RECORDING_DB_NAME = 'aphan-visit-recordings-v1';
const PARTS_STORE = 'recording_parts';
const CHUNKS_STORE = 'recording_chunks';
const LINKS_STORE = 'segment_links';

export const QUOTE_PLAYBACK_LEAD_IN_SEC = 2;
export const TIMELINE_TAIL_TOLERANCE_SEC = 1.0;

export const RECORDING_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const;

export type VisitRecordingPartMeta = {
  id: string;
  visitId: string;
  partIndex: number;
  mimeType: string;
  startOffsetSec: number;
  durationSec: number;
  startedAt: string;
  endedAt?: string;
  chunkCount: number;
  byteSize: number;
};

export type VisitRecordingChunkRecord = {
  id: string;
  partId: string;
  visitId: string;
  seq: number;
  createdAt: string;
  blob: Blob;
};

export type RecordedSegmentLink = {
  segmentId: string;
  visitId: string;
  /** Empty string explicitly records that no audio recording captured this segment. */
  partId: string;
  startSeconds: number;
  offsetInPartSec: number;
};

export type VisitRecordingSummary = {
  visitId: string;
  parts: VisitRecordingPartMeta[];
  playableParts: VisitRecordingPartMeta[];
  totalDurationSec: number;
  nextStartOffsetSec: number;
  totalBytes: number;
  partCount: number;
  hasRecording: boolean;
  segmentLinks: RecordedSegmentLink[];
};

export type ResolvedTimelinePosition = {
  part: VisitRecordingPartMeta;
  partIndex: number;
  targetTimelineSec: number;
  startPlaybackTimelineSec: number;
  offsetInPartSec: number;
  rawOffsetInPartSec: number;
};

export type EvidenceAudioStatus =
  | {
      playable: true;
      partId: string;
      partIndex: number;
      targetTimelineSec: number;
      startPlaybackTimelineSec: number;
      offsetInPartSec: number;
    }
  | {
      playable: false;
      reason:
        | 'demo_dialogue'
        | 'example_case'
        | 'recorder_unsupported'
        | 'no_recording'
        | 'not_in_recording';
      note: string;
    };

const STATIC_EXAMPLE_EVIDENCE_IDS = new Set(['ev-audio-heat', 'ev-audio-dhw']);

/**
 * Feature-detects the best compressed audio MIME type for MediaRecorder.
 * Returns `null` if MediaRecorder is unavailable, a supported MIME string when
 * one matches, or `''` if MediaRecorder exists but prefers its own default.
 */
export function pickSupportedRecordingMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): string | null {
  let check = isTypeSupported;
  if (!check) {
    if (typeof MediaRecorder === 'undefined') return null;
    if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
    check = (mime) => MediaRecorder.isTypeSupported(mime);
  }
  for (const candidate of RECORDING_MIME_CANDIDATES) {
    try {
      if (check(candidate)) return candidate;
    } catch {
      // Ignore browser quirks and continue probing
    }
  }
  return '';
}

export function getRecordingFileExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  return 'webm';
}

export function parseTimestampToSeconds(timestamp?: string): number | null {
  if (!timestamp) return null;
  const trimmed = timestamp.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (nums.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

/**
 * Extracts the server segment ID (`live-seg-...`) from evidence IDs created by
 * `AphanFieldStudio` (`ev-live-seg-...` or `ev-live-seg-...-<itemId>`).
 */
export function extractLiveSegmentIdFromEvidenceId(evidenceId: string): string | null {
  const match = /^ev-(live-seg-\d+-[a-z0-9]+)(?:$|-)/.exec(evidenceId);
  return match ? match[1] : null;
}

export function getPlayableParts(parts: VisitRecordingPartMeta[]): VisitRecordingPartMeta[] {
  return [...parts]
    .filter((p) => p.chunkCount > 0 && p.byteSize > 0 && p.durationSec > 0)
    .sort(
      (a, b) =>
        a.startOffsetSec - b.startOffsetSec ||
        a.partIndex - b.partIndex ||
        a.startedAt.localeCompare(b.startedAt),
    );
}

export function computeVisitRecordingMetrics(parts: VisitRecordingPartMeta[]): {
  playableParts: VisitRecordingPartMeta[];
  totalDurationSec: number;
  nextStartOffsetSec: number;
  totalBytes: number;
  partCount: number;
  hasRecording: boolean;
} {
  const playableParts = getPlayableParts(parts);
  let totalDurationSec = 0;
  let nextStartOffsetSec = 0;
  let totalBytes = 0;
  for (const part of playableParts) {
    totalDurationSec += part.durationSec;
    totalBytes += part.byteSize;
    nextStartOffsetSec = Math.max(nextStartOffsetSec, part.startOffsetSec + part.durationSec);
  }
  return {
    playableParts,
    totalDurationSec,
    nextStartOffsetSec,
    totalBytes,
    partCount: playableParts.length,
    hasRecording: playableParts.length > 0,
  };
}

/**
 * Maps a visit-timeline timestamp (seconds) to the owning recorded part and exact
 * playback offset inside that part.
 *
 * When `leadInSeconds` is set (e.g. 2 s for transcript quotes), the offset is stepped
 * back inside the SAME part and clamped to `0`, so playback never jumps backwards across
 * a stop/start session boundary into an unrelated earlier session.
 */
export function resolveTimelinePosition(
  parts: VisitRecordingPartMeta[],
  targetTimelineSec: number,
  options?: { leadInSeconds?: number; tailToleranceSec?: number },
): ResolvedTimelinePosition | null {
  if (!Number.isFinite(targetTimelineSec) || targetTimelineSec < 0) return null;
  const playable = getPlayableParts(parts);
  if (playable.length === 0) return null;

  const leadIn = Math.max(0, options?.leadInSeconds ?? 0);
  const tailTolerance = Math.max(0, options?.tailToleranceSec ?? TIMELINE_TAIL_TOLERANCE_SEC);

  // 1. Exact containment pass (at an exact contiguous boundary, prefer the starting next part)
  for (let i = 0; i < playable.length; i++) {
    const part = playable[i];
    const partEnd = part.startOffsetSec + part.durationSec;
    const nextPart = playable[i + 1];
    const isContiguousWithNext =
      Boolean(nextPart) && Math.abs(nextPart.startOffsetSec - partEnd) < 0.001;

    const insideStrict = targetTimelineSec >= part.startOffsetSec && targetTimelineSec < partEnd;
    const atEndWithoutContiguousNext =
      !isContiguousWithNext &&
      targetTimelineSec >= part.startOffsetSec &&
      targetTimelineSec <= partEnd;

    if (insideStrict || atEndWithoutContiguousNext) {
      const rawOffsetInPartSec = Math.max(
        0,
        Math.min(part.durationSec, targetTimelineSec - part.startOffsetSec),
      );
      const offsetInPartSec = Math.max(0, rawOffsetInPartSec - leadIn);
      return {
        part,
        partIndex: i,
        targetTimelineSec,
        startPlaybackTimelineSec: part.startOffsetSec + offsetInPartSec,
        offsetInPartSec,
        rawOffsetInPartSec,
      };
    }
  }

  // 2. Small tail rounding pass (e.g. server rounded 9.6s -> 10s when part ended at 9.7s)
  for (let i = 0; i < playable.length; i++) {
    const part = playable[i];
    const partEnd = part.startOffsetSec + part.durationSec;
    const nextPart = playable[i + 1];
    const withinTail =
      targetTimelineSec > partEnd &&
      targetTimelineSec <= partEnd + tailTolerance &&
      (!nextPart || targetTimelineSec < nextPart.startOffsetSec);

    if (withinTail) {
      const rawOffsetInPartSec = part.durationSec;
      const offsetInPartSec = Math.max(0, rawOffsetInPartSec - leadIn);
      return {
        part,
        partIndex: i,
        targetTimelineSec,
        startPlaybackTimelineSec: part.startOffsetSec + offsetInPartSec,
        offsetInPartSec,
        rawOffsetInPartSec,
      };
    }
  }

  return null;
}

/**
 * Determines honestly whether a transcript evidence card belongs to an actual saved audio
 * recording in this visit, or returns a clear German explanation why there is no audio.
 */
export function inspectTranscriptEvidenceAudio(params: {
  evidence: { id: string; title: string; timestamp?: string };
  parts: VisitRecordingPartMeta[];
  segmentLinks: RecordedSegmentLink[];
  simulatedSegmentIds?: ReadonlySet<string>;
  isRecorderSupported: boolean;
}): EvidenceAudioStatus {
  const { evidence, parts, segmentLinks, simulatedSegmentIds, isRecorderSupported } = params;
  const segmentId = extractLiveSegmentIdFromEvidenceId(evidence.id);
  const titleLower = evidence.title.toLowerCase();

  if (
    titleLower.includes('(direct-text)') ||
    titleLower.includes('(demo-note)') ||
    (segmentId !== null && simulatedSegmentIds?.has(segmentId))
  ) {
    return {
      playable: false,
      reason: 'demo_dialogue',
      note: 'Keine Aufnahme (Demo-Gespräch)',
    };
  }

  if (STATIC_EXAMPLE_EVIDENCE_IDS.has(evidence.id)) {
    return {
      playable: false,
      reason: 'example_case',
      note: 'Keine Aufnahme (Beispielfall)',
    };
  }

  if (!segmentId) {
    return {
      playable: false,
      reason: 'not_in_recording',
      note: 'Keine Aufnahme gespeichert',
    };
  }

  const playableParts = getPlayableParts(parts);
  const link = segmentLinks.find((l) => l.segmentId === segmentId);

  if (link) {
    if (!link.partId) {
      return isRecorderSupported
        ? { playable: false, reason: 'no_recording', note: 'Keine Aufnahme gespeichert' }
        : {
            playable: false,
            reason: 'recorder_unsupported',
            note: 'Aufnahme in diesem Browser nicht verfügbar',
          };
    }

    const partIndex = playableParts.findIndex((p) => p.id === link.partId);
    if (partIndex === -1) {
      return {
        playable: false,
        reason: 'not_in_recording',
        note: 'Aufnahme nicht mehr vorhanden',
      };
    }

    const part = playableParts[partIndex];
    const rawOffset = Math.max(0, Math.min(link.offsetInPartSec, part.durationSec));
    const offsetInPartSec = Math.max(0, rawOffset - QUOTE_PLAYBACK_LEAD_IN_SEC);
    return {
      playable: true,
      partId: part.id,
      partIndex,
      targetTimelineSec: part.startOffsetSec + rawOffset,
      startPlaybackTimelineSec: part.startOffsetSec + offsetInPartSec,
      offsetInPartSec,
    };
  }

  if (!isRecorderSupported && playableParts.length === 0) {
    return {
      playable: false,
      reason: 'recorder_unsupported',
      note: 'Aufnahme in diesem Browser nicht verfügbar',
    };
  }

  if (playableParts.length === 0) {
    return {
      playable: false,
      reason: 'no_recording',
      note: 'Keine Aufnahme gespeichert',
    };
  }

  const parsedSec = parseTimestampToSeconds(evidence.timestamp);
  if (parsedSec === null) {
    return {
      playable: false,
      reason: 'not_in_recording',
      note: 'Keine passende Aufnahmestelle',
    };
  }

  const resolved = resolveTimelinePosition(playableParts, parsedSec, {
    leadInSeconds: QUOTE_PLAYBACK_LEAD_IN_SEC,
  });
  if (!resolved) {
    return {
      playable: false,
      reason: 'not_in_recording',
      note: 'Keine passende Aufnahmestelle',
    };
  }

  return {
    playable: true,
    partId: resolved.part.id,
    partIndex: resolved.partIndex,
    targetTimelineSec: resolved.targetTimelineSec,
    startPlaybackTimelineSec: resolved.startPlaybackTimelineSec,
    offsetInPartSec: resolved.offsetInPartSec,
  };
}

// ============================================================================
// IndexedDB Storage + In-Memory Fallback
// ============================================================================

const memoryParts = new Map<string, VisitRecordingPartMeta>();
const memoryChunks = new Map<string, VisitRecordingChunkRecord>();
const memoryLinks = new Map<string, RecordedSegmentLink>();

let sharedDbPromise: Promise<IDBDatabase | null> | null = null;

function getRecordingDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (sharedDbPromise) return sharedDbPromise;

  sharedDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(VISIT_RECORDING_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PARTS_STORE)) {
          const store = db.createObjectStore(PARTS_STORE, { keyPath: 'id' });
          store.createIndex('by_visit', 'visitId', { unique: false });
        }
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const store = db.createObjectStore(CHUNKS_STORE, { keyPath: 'id' });
          store.createIndex('by_part', 'partId', { unique: false });
          store.createIndex('by_visit', 'visitId', { unique: false });
        }
        if (!db.objectStoreNames.contains(LINKS_STORE)) {
          const store = db.createObjectStore(LINKS_STORE, { keyPath: 'segmentId' });
          store.createIndex('by_visit', 'visitId', { unique: false });
        }
      };
      req.onsuccess = () => {
        req.result.onclose = () => {
          sharedDbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => {
        sharedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        sharedDbPromise = null;
        resolve(null);
      };
    } catch {
      sharedDbPromise = null;
      resolve(null);
    }
  });

  return sharedDbPromise;
}

export function createRecordingPartId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `rec-${Date.now()}-${rand}`;
}

export async function createRecordingPart(part: VisitRecordingPartMeta): Promise<void> {
  memoryParts.set(part.id, { ...part });
  const db = await getRecordingDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PARTS_STORE, 'readwrite');
      tx.objectStore(PARTS_STORE).put(part);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep memoryFallback intact if quota/private mode blocks IDB
  }
}

export async function appendRecordingChunk(params: {
  partId: string;
  visitId: string;
  seq: number;
  blob: Blob;
  mimeType: string;
  durationSec: number;
}): Promise<VisitRecordingPartMeta | null> {
  if (!params.blob || params.blob.size === 0) return memoryParts.get(params.partId) ?? null;

  const chunkRecord: VisitRecordingChunkRecord = {
    id: `${params.partId}:${String(params.seq).padStart(6, '0')}`,
    partId: params.partId,
    visitId: params.visitId,
    seq: params.seq,
    createdAt: new Date().toISOString(),
    blob: params.blob,
  };
  memoryChunks.set(chunkRecord.id, chunkRecord);

  const existing = memoryParts.get(params.partId);
  const updatedPart: VisitRecordingPartMeta = existing
    ? {
        ...existing,
        mimeType: params.mimeType || existing.mimeType,
        durationSec: Math.max(existing.durationSec, params.durationSec),
        chunkCount: existing.chunkCount + 1,
        byteSize: existing.byteSize + params.blob.size,
      }
    : {
        id: params.partId,
        visitId: params.visitId,
        partIndex: 0,
        mimeType: params.mimeType || params.blob.type || 'audio/webm',
        startOffsetSec: 0,
        durationSec: Math.max(0.1, params.durationSec),
        startedAt: chunkRecord.createdAt,
        chunkCount: 1,
        byteSize: params.blob.size,
      };
  memoryParts.set(updatedPart.id, updatedPart);

  const db = await getRecordingDb();
  if (!db) return updatedPart;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([PARTS_STORE, CHUNKS_STORE], 'readwrite');
      tx.objectStore(CHUNKS_STORE).put(chunkRecord);
      tx.objectStore(PARTS_STORE).put(updatedPart);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep memory copy if IDB write fails
  }
  return updatedPart;
}

export async function finalizeRecordingPart(
  partId: string,
  finalDurationSec: number,
): Promise<VisitRecordingPartMeta | null> {
  const existing = memoryParts.get(partId);
  const db = await getRecordingDb();

  let current = existing;
  if (!current && db) {
    current = await new Promise<VisitRecordingPartMeta | undefined>((resolve) => {
      try {
        const tx = db.transaction(PARTS_STORE, 'readonly');
        const req = tx.objectStore(PARTS_STORE).get(partId);
        req.onsuccess = () => resolve(req.result as VisitRecordingPartMeta | undefined);
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  if (!current) return null;

  // Never keep an empty 0-byte part in IndexedDB
  if (current.chunkCount === 0 || current.byteSize === 0) {
    memoryParts.delete(partId);
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PARTS_STORE, 'readwrite');
          tx.objectStore(PARTS_STORE).delete(partId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
    return null;
  }

  const finalized: VisitRecordingPartMeta = {
    ...current,
    durationSec: Math.max(0.1, current.durationSec, finalDurationSec),
    endedAt: new Date().toISOString(),
  };
  memoryParts.set(partId, finalized);

  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PARTS_STORE, 'readwrite');
        tx.objectStore(PARTS_STORE).put(finalized);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Keep memory copy
    }
  }

  return finalized;
}

export async function saveRecordedSegmentLink(link: RecordedSegmentLink): Promise<void> {
  memoryLinks.set(link.segmentId, { ...link });
  const db = await getRecordingDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LINKS_STORE, 'readwrite');
      tx.objectStore(LINKS_STORE).put(link);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Keep memory copy
  }
}

export async function getVisitRecordingSummary(visitId: string): Promise<VisitRecordingSummary> {
  const db = await getRecordingDb();

  let dbParts: VisitRecordingPartMeta[] = [];
  let dbLinks: RecordedSegmentLink[] = [];
  if (db) {
    const readByVisit = <T>(storeName: string): Promise<T[]> =>
      new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const index = tx.objectStore(storeName).index('by_visit');
          const req = index.getAll(visitId);
          req.onsuccess = () => resolve((req.result as T[]) ?? []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    [dbParts, dbLinks] = await Promise.all([
      readByVisit<VisitRecordingPartMeta>(PARTS_STORE),
      readByVisit<RecordedSegmentLink>(LINKS_STORE),
    ]);
  }

  const mergedParts = new Map<string, VisitRecordingPartMeta>();
  for (const p of dbParts) mergedParts.set(p.id, p);
  for (const p of memoryParts.values()) {
    if (p.visitId === visitId) mergedParts.set(p.id, p);
  }

  const mergedLinks = new Map<string, RecordedSegmentLink>();
  for (const l of dbLinks) mergedLinks.set(l.segmentId, l);
  for (const l of memoryLinks.values()) {
    if (l.visitId === visitId) mergedLinks.set(l.segmentId, l);
  }

  const parts = Array.from(mergedParts.values()).sort(
    (a, b) =>
      a.startOffsetSec - b.startOffsetSec ||
      a.partIndex - b.partIndex ||
      a.startedAt.localeCompare(b.startedAt),
  );
  const metrics = computeVisitRecordingMetrics(parts);

  return {
    visitId,
    parts,
    playableParts: metrics.playableParts,
    totalDurationSec: metrics.totalDurationSec,
    nextStartOffsetSec: metrics.nextStartOffsetSec,
    totalBytes: metrics.totalBytes,
    partCount: metrics.partCount,
    hasRecording: metrics.hasRecording,
    segmentLinks: Array.from(mergedLinks.values()),
  };
}

export async function loadRecordingPartBlob(
  partId: string,
): Promise<{ part: VisitRecordingPartMeta; blob: Blob } | null> {
  const db = await getRecordingDb();

  let dbPart: VisitRecordingPartMeta | undefined;
  let dbChunks: VisitRecordingChunkRecord[] = [];

  if (db) {
    dbPart = await new Promise<VisitRecordingPartMeta | undefined>((resolve) => {
      try {
        const tx = db.transaction(PARTS_STORE, 'readonly');
        const req = tx.objectStore(PARTS_STORE).get(partId);
        req.onsuccess = () => resolve(req.result as VisitRecordingPartMeta | undefined);
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });

    dbChunks = await new Promise<VisitRecordingChunkRecord[]>((resolve) => {
      try {
        const tx = db.transaction(CHUNKS_STORE, 'readonly');
        const req = tx.objectStore(CHUNKS_STORE).index('by_part').getAll(partId);
        req.onsuccess = () => resolve((req.result as VisitRecordingChunkRecord[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  const part = memoryParts.get(partId) ?? dbPart;
  if (!part) return null;

  const mergedChunks = new Map<string, VisitRecordingChunkRecord>();
  for (const c of dbChunks) mergedChunks.set(c.id, c);
  for (const c of memoryChunks.values()) {
    if (c.partId === partId) mergedChunks.set(c.id, c);
  }

  const ordered = Array.from(mergedChunks.values()).sort((a, b) => a.seq - b.seq);
  if (ordered.length === 0) return null;

  const mime = part.mimeType || ordered[0].blob.type || 'audio/webm';
  const blob = new Blob(
    ordered.map((c) => c.blob),
    { type: mime },
  );
  return { part, blob };
}

export async function deleteVisitRecording(visitId: string): Promise<void> {
  for (const [id, part] of memoryParts.entries()) {
    if (part.visitId === visitId) memoryParts.delete(id);
  }
  for (const [id, chunk] of memoryChunks.entries()) {
    if (chunk.visitId === visitId) memoryChunks.delete(id);
  }
  for (const [id, link] of memoryLinks.entries()) {
    if (link.visitId === visitId) memoryLinks.delete(id);
  }

  const db = await getRecordingDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([PARTS_STORE, CHUNKS_STORE, LINKS_STORE], 'readwrite');
      const deleteFromStore = (storeName: string) => {
        const store = tx.objectStore(storeName);
        const index = store.index('by_visit');
        const req = index.openKeyCursor(IDBKeyRange.only(visitId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            store.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      };
      deleteFromStore(PARTS_STORE);
      deleteFromStore(CHUNKS_STORE);
      deleteFromStore(LINKS_STORE);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Test-only helper for resetting the in-memory store in Node tests. */
export function clearMemoryRecordingStoreForTests(): void {
  memoryParts.clear();
  memoryChunks.clear();
  memoryLinks.clear();
}

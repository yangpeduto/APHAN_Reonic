import type { Status } from '../../domain.ts';
import type { PhotoQualityReport } from '../photoQuality.ts';
import type { InputTranscriptSegment } from '../../pipeline/types.ts';
import type { PendingAnswer } from './AnswerProposal.tsx';
import type { FieldAppointment } from './AppointmentsHome.tsx';
import type { RecordingConsent } from './recordingConsent.ts';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
  BrainstormRisk,
  VisitScopeTag,
  ZoneId,
} from './brainstormingData.ts';

export const VISIT_STATE_DB_NAME = 'aphan-studio-visit-state-v1';
export const VISIT_STATE_DB_VERSION = 1;
export const VISIT_STATE_SCHEMA_VERSION = 1;
export const BLOB_REF_PREFIX = 'aphan-blob://';

const STATE_STORE = 'visit_state';
const BLOBS_STORE = 'visit_blobs';
const SNAPSHOT_KEY = 'active';

const VALID_STATUSES = new Set<Status>(['filled', 'missing', 'conflict', 'needs_human']);
const VALID_ZONES = new Set<ZoneId>(['dach', 'keller', 'wohnraum', 'aussen']);
const VALID_SCOPES = new Set<VisitScopeTag>(['solar', 'heatpump']);
const VALID_SPEAKERS = new Set<InputTranscriptSegment['speaker']>([
  'homeowner',
  'consultant',
  'voice_note',
]);

export type PersistedLocalCapture = {
  id: string;
  name: string;
  file: File;
  url: string;
  targetItemId?: string;
  report: PhotoQualityReport;
};

export type PerAppointmentVisitSnapshot = {
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  voiceNotes: InputTranscriptSegment[];
  localCaptures: PersistedLocalCapture[];
  autoDetectedScopes: VisitScopeTag[];
  dataSourceLabel: string;
};

/**
 * Plain runtime snapshot of all persisted studio visit state.
 *
 * How to add another persisted field (e.g. from parallel branches such as
 * a recording-consent object or a case-loading flag):
 *   1. Add the field below on `StudioVisitSnapshot` (prefer optional `?` so
 *      already-saved browser snapshots remain readable).
 *   2. Include the state value in the `snapshot` object passed to
 *      `useVisitPersistence` inside `AphanFieldStudio.tsx`.
 *   3. Restore it inside the `apply` callback in `AphanFieldStudio.tsx`
 *      (guard optional fields with `if (restored.myField !== undefined)`).
 *   4. Plain JSON/structured-cloneable fields pass through serialization and
 *      deserialization automatically. Only bump `VISIT_STATE_SCHEMA_VERSION`
 *      when an existing field's shape changes incompatibly.
 */
export type StudioVisitSnapshot = {
  screenView: 'appointments' | 'visit';
  selectedDayId: string;
  activeAppointment: FieldAppointment;
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  voiceNotes: InputTranscriptSegment[];
  localCaptures: PersistedLocalCapture[];
  pendingAnswers: PendingAnswer[];
  askAgainItemId: string | null;
  autoDetectedScopes: VisitScopeTag[];
  dataSourceLabel: string;
  completedAppointmentIds: string[];
  selectedItemId: string;
  activeEvidenceId: string;
  visitStates: Record<string, PerAppointmentVisitSnapshot>;
  /**
   * How the consultant chose to record, per appointment id (stored as an extra plain field),
   * including the signed consent (names, signature images, time, text version, withdrawal).
   */
  recordingConsents?: Record<string, RecordingConsent>;
  /** Test case loaded into an appointment from the demo tests, per appointment id. */
  testCaseOverrides?: Record<string, string>;
};

export type StoredPhotoBlob = {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
};

export type SerializedLocalCapture = {
  id: string;
  name: string;
  mimeType: string;
  lastModified: number;
  blobId: string;
  legacyUrl?: string;
  targetItemId?: string;
  report: PhotoQualityReport;
};

export type SerializedPerAppointmentState = {
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  voiceNotes: InputTranscriptSegment[];
  localCaptures: SerializedLocalCapture[];
  autoDetectedScopes: VisitScopeTag[];
  dataSourceLabel: string;
};

export type SerializedStudioVisitData = {
  screenView: 'appointments' | 'visit';
  selectedDayId: string;
  activeAppointment: FieldAppointment;
  pendingAnswers: PendingAnswer[];
  askAgainItemId: string | null;
  completedAppointmentIds: string[];
  selectedItemId: string;
  activeEvidenceId: string;
  visitStates: Record<string, SerializedPerAppointmentState>;
  [extraKey: string]: unknown;
};

export type StoredVisitStateRecord = {
  schemaVersion: typeof VISIT_STATE_SCHEMA_VERSION;
  savedAt: string;
  data: SerializedStudioVisitData;
};

export type SerializedVisitBundle = {
  record: StoredVisitStateRecord;
  blobs: Record<string, StoredPhotoBlob>;
};

export type DeserializedVisitResult = {
  snapshot: StudioVisitSnapshot;
  createdObjectUrls: string[];
};

const RESERVED_DATA_KEYS = new Set([
  'screenView',
  'selectedDayId',
  'activeAppointment',
  'pendingAnswers',
  'askAgainItemId',
  'completedAppointmentIds',
  'selectedItemId',
  'activeEvidenceId',
  'visitStates',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isValidScope(value: unknown): value is VisitScopeTag {
  return typeof value === 'string' && VALID_SCOPES.has(value as VisitScopeTag);
}

function isValidAppointment(value: unknown): value is FieldAppointment {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.customerName === 'string' &&
    typeof value.address === 'string' &&
    typeof value.visitReason === 'string' &&
    typeof value.time === 'string' &&
    Array.isArray(value.scopes) &&
    value.scopes.every(isValidScope)
  );
}

function isValidChecklistItem(value: unknown): value is BrainstormChecklistItem {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.zoneId === 'string' &&
    VALID_ZONES.has(value.zoneId as ZoneId) &&
    Array.isArray(value.scopes) &&
    value.scopes.every(isValidScope) &&
    typeof value.label === 'string' &&
    typeof value.shortValue === 'string' &&
    isStringArray(value.value) &&
    typeof value.status === 'string' &&
    VALID_STATUSES.has(value.status as Status) &&
    isStringArray(value.evidenceIds) &&
    typeof value.note === 'string' &&
    typeof value.humanEdited === 'boolean' &&
    (value.pendingAudioEvidenceAtSeconds === undefined ||
      (typeof value.pendingAudioEvidenceAtSeconds === 'number' &&
        Number.isFinite(value.pendingAudioEvidenceAtSeconds) &&
        value.pendingAudioEvidenceAtSeconds >= 0)) &&
    (value.pendingAudioEvidenceState === undefined ||
      value.pendingAudioEvidenceState === 'pending' ||
      value.pendingAudioEvidenceState === 'missing_in_audio')
  );
}

function isValidEvidence(value: unknown): value is BrainstormEvidence {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.type === 'photo' || value.type === 'transcript') &&
    typeof value.title === 'string' &&
    typeof value.slotLabel === 'string' &&
    (value.customImageUrl === undefined || typeof value.customImageUrl === 'string')
  );
}

function isValidRisk(value: unknown): value is BrainstormRisk {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.relatedItemId === 'string' &&
    (value.severity === 'high' || value.severity === 'medium' || value.severity === 'low') &&
    typeof value.title === 'string' &&
    typeof value.explanation === 'string' &&
    typeof value.costMinEur === 'number' &&
    typeof value.costMaxEur === 'number' &&
    typeof value.normCode === 'string'
  );
}

function isValidTranscriptSegment(value: unknown): value is InputTranscriptSegment {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.speaker === 'string' &&
    VALID_SPEAKERS.has(value.speaker as InputTranscriptSegment['speaker']) &&
    typeof value.startSeconds === 'number' &&
    typeof value.text === 'string'
  );
}

function isValidPhotoQualityReport(value: unknown): value is PhotoQualityReport {
  if (!isPlainRecord(value) || !isPlainRecord(value.metrics)) return false;
  return (
    (value.status === 'good' || value.status === 'warn') &&
    isStringArray(value.issues) &&
    typeof value.summary === 'string' &&
    typeof value.guidance === 'string' &&
    typeof value.metrics.width === 'number' &&
    typeof value.metrics.height === 'number' &&
    typeof value.metrics.brightness === 'number' &&
    typeof value.metrics.sharpness === 'number' &&
    typeof value.metrics.glareRatio === 'number'
  );
}

function isValidSerializedCapture(value: unknown): value is SerializedLocalCapture {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.name === 'string' &&
    typeof value.mimeType === 'string' &&
    typeof value.lastModified === 'number' &&
    typeof value.blobId === 'string' &&
    value.blobId.length > 0 &&
    (value.legacyUrl === undefined || typeof value.legacyUrl === 'string') &&
    (value.targetItemId === undefined || typeof value.targetItemId === 'string') &&
    isValidPhotoQualityReport(value.report)
  );
}

function isValidPendingAnswer(value: unknown): value is PendingAnswer {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.visitId === 'string' &&
    typeof value.itemId === 'string' &&
    typeof value.question === 'string' &&
    typeof value.answer === 'string' &&
    typeof value.proposedValue === 'string' &&
    typeof value.quote === 'string' &&
    typeof value.speakerLabel === 'string' &&
    typeof value.timestamp === 'string' &&
    typeof value.evidenceId === 'string'
  );
}

function isValidSerializedAppointmentState(value: unknown): value is SerializedPerAppointmentState {
  if (!isPlainRecord(value)) return false;
  if (!Array.isArray(value.items) || value.items.length === 0) return false;
  if (!value.items.every(isValidChecklistItem)) return false;
  if (!isPlainRecord(value.evidenceMap)) return false;
  if (!Object.values(value.evidenceMap).every(isValidEvidence)) return false;
  if (!Array.isArray(value.risks) || !value.risks.every(isValidRisk)) return false;
  if (!Array.isArray(value.voiceNotes) || !value.voiceNotes.every(isValidTranscriptSegment)) {
    return false;
  }
  if (!Array.isArray(value.localCaptures) || !value.localCaptures.every(isValidSerializedCapture)) {
    return false;
  }
  if (!Array.isArray(value.autoDetectedScopes) || !value.autoDetectedScopes.every(isValidScope)) {
    return false;
  }
  return typeof value.dataSourceLabel === 'string';
}

function createFileFromBlob(
  blob: Blob,
  name: string,
  mimeType: string,
  lastModified: number,
): File {
  const safeType = mimeType || blob.type || 'application/octet-stream';
  const safeModified = Number.isFinite(lastModified) ? lastModified : Date.now();
  if (typeof File === 'function') {
    return new File([blob], name, { type: safeType, lastModified: safeModified });
  }
  return Object.assign(blob, {
    name,
    lastModified: safeModified,
    webkitRelativePath: '',
  }) as File;
}

/**
 * Pure helper: rewrites blob: URLs inside an evidenceMap to stable `aphan-blob://<id>`
 * references for storage, leaving data: and http(s): / relative URLs untouched.
 * Unresolvable dead blob: URLs are stripped.
 */
export function rewriteEvidenceBlobUrlsForStorage(
  evidenceMap: Record<string, BrainstormEvidence>,
  blobUrlToId: ReadonlyMap<string, string>,
  validBlobIds: ReadonlySet<string>,
): Record<string, BrainstormEvidence> {
  const result: Record<string, BrainstormEvidence> = {};
  for (const [evId, ev] of Object.entries(evidenceMap)) {
    const url = ev.customImageUrl;
    if (!url) {
      result[evId] = ev;
      continue;
    }

    if (url.startsWith(BLOB_REF_PREFIX)) {
      const refId = url.slice(BLOB_REF_PREFIX.length);
      if (validBlobIds.has(refId)) {
        result[evId] = ev;
      } else {
        const copy = { ...ev };
        delete copy.customImageUrl;
        result[evId] = copy;
      }
      continue;
    }

    if (url.startsWith('blob:')) {
      let matchedId = blobUrlToId.get(url);
      if (!matchedId && evId.startsWith('ev-local-')) {
        const candidate = evId.slice('ev-local-'.length);
        if (validBlobIds.has(candidate)) matchedId = candidate;
      }
      const copy = { ...ev };
      if (matchedId) {
        copy.customImageUrl = `${BLOB_REF_PREFIX}${matchedId}`;
      } else {
        delete copy.customImageUrl;
      }
      result[evId] = copy;
      continue;
    }

    result[evId] = ev;
  }
  return result;
}

/**
 * Pure helper: rewrites stored `aphan-blob://<id>` (or legacy `blob:`) URLs in an
 * evidenceMap to freshly created object URLs. Unresolvable blob references are stripped
 * so broken images are never shown after reload.
 */
export function rewriteEvidenceBlobUrlsAfterRestore(
  evidenceMap: Record<string, BrainstormEvidence>,
  freshUrlByBlobId: ReadonlyMap<string, string>,
  legacyUrlToFreshUrl: ReadonlyMap<string, string>,
): Record<string, BrainstormEvidence> {
  const result: Record<string, BrainstormEvidence> = {};
  for (const [evId, ev] of Object.entries(evidenceMap)) {
    const url = ev.customImageUrl;
    if (!url) {
      result[evId] = ev;
      continue;
    }

    if (url.startsWith(BLOB_REF_PREFIX)) {
      const blobId = url.slice(BLOB_REF_PREFIX.length);
      const freshUrl = freshUrlByBlobId.get(blobId);
      const copy = { ...ev };
      if (freshUrl) {
        copy.customImageUrl = freshUrl;
      } else {
        delete copy.customImageUrl;
      }
      result[evId] = copy;
      continue;
    }

    if (url.startsWith('blob:')) {
      let freshUrl = legacyUrlToFreshUrl.get(url);
      if (!freshUrl && evId.startsWith('ev-local-')) {
        freshUrl = freshUrlByBlobId.get(evId.slice('ev-local-'.length));
      }
      const copy = { ...ev };
      if (freshUrl) {
        copy.customImageUrl = freshUrl;
      } else {
        delete copy.customImageUrl;
      }
      result[evId] = copy;
      continue;
    }

    result[evId] = ev;
  }
  return result;
}

/**
 * Pure serializer: separates binary photo Blobs from JSON-compatible visit metadata,
 * merges the active appointment into `visitStates`, rewrites every `blob:` URL to a
 * stable `aphan-blob://<id>` reference, and wraps everything with `schemaVersion`.
 */
export function serializeVisitSnapshot(snapshot: StudioVisitSnapshot): SerializedVisitBundle {
  const {
    screenView,
    selectedDayId,
    activeAppointment,
    items,
    evidenceMap,
    risks,
    voiceNotes,
    localCaptures,
    pendingAnswers,
    askAgainItemId,
    autoDetectedScopes,
    dataSourceLabel,
    completedAppointmentIds,
    selectedItemId,
    activeEvidenceId,
    visitStates,
    ...extraFields
  } = snapshot as StudioVisitSnapshot & Record<string, unknown>;

  const mergedVisits: Record<string, PerAppointmentVisitSnapshot> = {
    ...visitStates,
    [activeAppointment.id]: {
      items,
      evidenceMap,
      risks,
      voiceNotes,
      localCaptures,
      autoDetectedScopes,
      dataSourceLabel,
    },
  };

  const blobs: Record<string, StoredPhotoBlob> = {};
  const blobUrlToId = new Map<string, string>();
  const validBlobIds = new Set<string>();

  for (const visit of Object.values(mergedVisits)) {
    for (const cap of visit.localCaptures) {
      if (!(cap.file instanceof Blob)) continue;
      const mimeType = cap.file.type || 'application/octet-stream';
      const lastModified =
        typeof cap.file.lastModified === 'number' ? cap.file.lastModified : Date.now();
      blobs[cap.id] = {
        id: cap.id,
        name: cap.name,
        type: mimeType,
        lastModified,
        blob: cap.file,
      };
      validBlobIds.add(cap.id);
      if (cap.url.startsWith('blob:')) {
        blobUrlToId.set(cap.url, cap.id);
      }
    }
  }

  const serializedVisitStates: Record<string, SerializedPerAppointmentState> = {};
  for (const [apptId, visit] of Object.entries(mergedVisits)) {
    const serializedCaptures: SerializedLocalCapture[] = [];
    for (const cap of visit.localCaptures) {
      if (!validBlobIds.has(cap.id)) continue;
      serializedCaptures.push({
        id: cap.id,
        name: cap.name,
        mimeType: cap.file.type || 'application/octet-stream',
        lastModified:
          typeof cap.file.lastModified === 'number' ? cap.file.lastModified : Date.now(),
        blobId: cap.id,
        legacyUrl: cap.url.startsWith('blob:') ? cap.url : undefined,
        targetItemId: cap.targetItemId,
        report: cap.report,
      });
    }

    serializedVisitStates[apptId] = {
      items: visit.items,
      evidenceMap: rewriteEvidenceBlobUrlsForStorage(visit.evidenceMap, blobUrlToId, validBlobIds),
      risks: visit.risks,
      voiceNotes: visit.voiceNotes,
      localCaptures: serializedCaptures,
      autoDetectedScopes: visit.autoDetectedScopes,
      dataSourceLabel: visit.dataSourceLabel,
    };
  }

  return {
    record: {
      schemaVersion: VISIT_STATE_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      data: {
        ...extraFields,
        screenView,
        selectedDayId,
        activeAppointment,
        pendingAnswers,
        askAgainItemId,
        completedAppointmentIds,
        selectedItemId,
        activeEvidenceId,
        visitStates: serializedVisitStates,
      },
    },
    blobs,
  };
}

/**
 * Pure deserializer & schema validator.
 * Returns `null` safely if the stored version is incompatible or any required structure
 * is corrupt. Creates fresh object URLs for every stored photo Blob and rewrites all
 * `evidenceMap[*].customImageUrl` and `localCaptures[*].url` entries across all visits.
 */
export function deserializeVisitSnapshot(
  rawRecord: unknown,
  blobs: Record<string, StoredPhotoBlob>,
  options?: {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  },
): DeserializedVisitResult | null {
  if (!isPlainRecord(rawRecord)) return null;
  if (rawRecord.schemaVersion !== VISIT_STATE_SCHEMA_VERSION) return null;
  if (!isPlainRecord(rawRecord.data)) return null;

  const data = rawRecord.data;
  if (data.screenView !== 'appointments' && data.screenView !== 'visit') return null;
  if (typeof data.selectedDayId !== 'string' || data.selectedDayId.length === 0) return null;
  if (!isValidAppointment(data.activeAppointment)) return null;
  if (!isStringArray(data.completedAppointmentIds)) return null;
  if (!Array.isArray(data.pendingAnswers) || !data.pendingAnswers.every(isValidPendingAnswer)) {
    return null;
  }
  if (data.askAgainItemId !== null && typeof data.askAgainItemId !== 'string') return null;
  if (!isPlainRecord(data.visitStates)) return null;

  const rawActiveVisit = data.visitStates[data.activeAppointment.id];
  if (!rawActiveVisit) return null;

  const visitEntries = Object.entries(data.visitStates);
  for (const [, rawVisit] of visitEntries) {
    if (!isValidSerializedAppointmentState(rawVisit)) return null;
  }

  const createUrl = options?.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl = options?.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const freshUrlByBlobId = new Map<string, string>();
  const legacyUrlToFreshUrl = new Map<string, string>();
  const fileByBlobId = new Map<string, File>();
  const createdObjectUrls: string[] = [];

  try {
    // Pass 1: hydrate every capture Blob across all appointments into File + fresh blob: URL.
    const hydratedCapturesByAppt = new Map<string, PersistedLocalCapture[]>();
    for (const [apptId, rawVisit] of visitEntries) {
      const visit = rawVisit as SerializedPerAppointmentState;
      const hydratedCaptures: PersistedLocalCapture[] = [];
      for (const cap of visit.localCaptures) {
        const stored = blobs[cap.blobId];
        if (!stored || !(stored.blob instanceof Blob)) continue;

        let file = fileByBlobId.get(cap.blobId);
        let freshUrl = freshUrlByBlobId.get(cap.blobId);
        if (!file || !freshUrl) {
          file = createFileFromBlob(
            stored.blob,
            stored.name || cap.name,
            stored.type || cap.mimeType,
            stored.lastModified ?? cap.lastModified,
          );
          freshUrl = createUrl(file);
          fileByBlobId.set(cap.blobId, file);
          freshUrlByBlobId.set(cap.blobId, freshUrl);
          createdObjectUrls.push(freshUrl);
        }

        if (cap.legacyUrl) {
          legacyUrlToFreshUrl.set(cap.legacyUrl, freshUrl);
        }

        hydratedCaptures.push({
          id: cap.id,
          name: cap.name,
          file,
          url: freshUrl,
          targetItemId: cap.targetItemId,
          report: cap.report,
        });
      }
      hydratedCapturesByAppt.set(apptId, hydratedCaptures);
    }

    // Pass 2: rewrite evidenceMap blob references across all appointments.
    const hydratedVisits: Record<string, PerAppointmentVisitSnapshot> = {};
    for (const [apptId, rawVisit] of visitEntries) {
      const visit = rawVisit as SerializedPerAppointmentState;
      hydratedVisits[apptId] = {
        items: visit.items,
        evidenceMap: rewriteEvidenceBlobUrlsAfterRestore(
          visit.evidenceMap,
          freshUrlByBlobId,
          legacyUrlToFreshUrl,
        ),
        risks: visit.risks,
        voiceNotes: visit.voiceNotes,
        localCaptures: hydratedCapturesByAppt.get(apptId) ?? [],
        autoDetectedScopes: visit.autoDetectedScopes,
        dataSourceLabel: visit.dataSourceLabel,
      };
    }

    const activeVisit = hydratedVisits[data.activeAppointment.id];
    const selectedItemId =
      typeof data.selectedItemId === 'string' &&
      activeVisit.items.some((item) => item.id === data.selectedItemId)
        ? data.selectedItemId
        : (activeVisit.items[0]?.id ?? 'nameplate');
    const selectedItem = activeVisit.items.find((item) => item.id === selectedItemId);
    const activeEvidenceId =
      typeof data.activeEvidenceId === 'string' &&
      Object.prototype.hasOwnProperty.call(activeVisit.evidenceMap, data.activeEvidenceId)
        ? data.activeEvidenceId
        : (selectedItem?.evidenceIds[0] ?? '');

    const extraFields: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(data)) {
      if (!RESERVED_DATA_KEYS.has(key)) {
        extraFields[key] = val;
      }
    }

    const snapshot: StudioVisitSnapshot = {
      ...extraFields,
      screenView: data.screenView,
      selectedDayId: data.selectedDayId,
      activeAppointment: data.activeAppointment,
      items: activeVisit.items,
      evidenceMap: activeVisit.evidenceMap,
      risks: activeVisit.risks,
      voiceNotes: activeVisit.voiceNotes,
      localCaptures: activeVisit.localCaptures,
      pendingAnswers: data.pendingAnswers,
      askAgainItemId: data.askAgainItemId,
      autoDetectedScopes: activeVisit.autoDetectedScopes,
      dataSourceLabel: activeVisit.dataSourceLabel,
      completedAppointmentIds: data.completedAppointmentIds,
      selectedItemId,
      activeEvidenceId,
      visitStates: hydratedVisits,
    };

    return { snapshot, createdObjectUrls };
  } catch {
    for (const url of createdObjectUrls) {
      try {
        revokeUrl(url);
      } catch {
        // ignore cleanup errors
      }
    }
    return null;
  }
}

export function collectBlobUrlsFromSnapshot(snapshot: StudioVisitSnapshot): string[] {
  const urls = new Set<string>();
  const collectFromVisit = (visit: PerAppointmentVisitSnapshot) => {
    for (const cap of visit.localCaptures) {
      if (cap.url.startsWith('blob:')) urls.add(cap.url);
    }
    for (const ev of Object.values(visit.evidenceMap)) {
      if (ev.customImageUrl?.startsWith('blob:')) urls.add(ev.customImageUrl);
    }
  };
  collectFromVisit({
    items: snapshot.items,
    evidenceMap: snapshot.evidenceMap,
    risks: snapshot.risks,
    voiceNotes: snapshot.voiceNotes,
    localCaptures: snapshot.localCaptures,
    autoDetectedScopes: snapshot.autoDetectedScopes,
    dataSourceLabel: snapshot.dataSourceLabel,
  });
  for (const visit of Object.values(snapshot.visitStates)) {
    collectFromVisit(visit);
  }
  return Array.from(urls);
}

/** Label prefix of a checklist that came from the bundled offline snapshot, not a live analysis. */
export const OFFLINE_SNAPSHOT_LABEL_PREFIX = 'Snapshot · ';

/**
 * A saved visit that only shows the bundled offline snapshot and holds no work of the
 * consultant (no edits, captures, voice notes or pending uploads). Such a visit may be
 * replaced by a fresh live analysis once the server is reachable; anything a human touched
 * is kept as is.
 */
export function isUntouchedOfflineSnapshot(visit: {
  dataSourceLabel: string;
  items: Pick<BrainstormChecklistItem, 'humanEdited'>[];
  voiceNotes: unknown[];
  localCaptures: unknown[];
  pendingVideos?: unknown[];
  pendingUploadCaptureIds?: unknown[];
}): boolean {
  return (
    visit.dataSourceLabel.startsWith(OFFLINE_SNAPSHOT_LABEL_PREFIX) &&
    visit.items.every((item) => !item.humanEdited) &&
    visit.voiceNotes.length === 0 &&
    visit.localCaptures.length === 0 &&
    (visit.pendingVideos?.length ?? 0) === 0 &&
    (visit.pendingUploadCaptureIds?.length ?? 0) === 0
  );
}

export function formatStorageErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'QuotaExceededError') {
    return 'Lokales Speichern fehlgeschlagen: Gerätespeicher voll';
  }
  return 'Lokales Speichern fehlgeschlagen: Daten nur bis zum Neuladen aktiv';
}

// ---------------------------------------------------------------------------
// IndexedDB backend (own database: VISIT_STATE_DB_NAME)
// ---------------------------------------------------------------------------

let cachedDb: IDBDatabase | null = null;
let openPromise: Promise<IDBDatabase> | null = null;
let persistedBlobIds = new Set<string>();
let storeGeneration = 0;

function resetDbHandle() {
  cachedDb = null;
  openPromise = null;
  persistedBlobIds = new Set<string>();
}

function openVisitStateDb(): Promise<IDBDatabase> {
  if (cachedDb) return Promise.resolve(cachedDb);
  if (openPromise) return openPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB nicht verfügbar'));
  }

  openPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      openPromise = null;
      reject(err instanceof Error ? err : new Error(String(err ?? 'IndexedDB-Fehler')));
    };

    try {
      const req = indexedDB.open(VISIT_STATE_DB_NAME, VISIT_STATE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STATE_STORE)) {
          db.createObjectStore(STATE_STORE);
        }
        if (!db.objectStoreNames.contains(BLOBS_STORE)) {
          db.createObjectStore(BLOBS_STORE);
        }
      };
      req.onsuccess = () => {
        if (settled) {
          req.result.close();
          return;
        }
        settled = true;
        const db = req.result;
        cachedDb = db;
        db.onversionchange = () => {
          db.close();
          resetDbHandle();
        };
        db.onclose = () => {
          if (cachedDb === db) resetDbHandle();
        };
        resolve(db);
      };
      req.onerror = () => fail(req.error ?? new Error('Speicher konnte nicht geöffnet werden'));
      req.onblocked = () => fail(new Error('Lokaler Speicher durch anderen Tab blockiert'));
    } catch (err) {
      fail(err);
    }
  });

  return openPromise;
}

function writeSerializedToDb(
  db: IDBDatabase,
  bundle: SerializedVisitBundle,
  expectedGeneration: number,
): Promise<void> {
  if (expectedGeneration !== storeGeneration) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction([STATE_STORE, BLOBS_STORE], 'readwrite');
      const stateStore = tx.objectStore(STATE_STORE);
      const blobsStore = tx.objectStore(BLOBS_STORE);

      stateStore.put(bundle.record, SNAPSHOT_KEY);

      const nextBlobIds = new Set<string>(Object.keys(bundle.blobs));
      for (const [blobId, entry] of Object.entries(bundle.blobs)) {
        if (!persistedBlobIds.has(blobId)) {
          blobsStore.put(entry, blobId);
        }
      }
      for (const staleId of persistedBlobIds) {
        if (!nextBlobIds.has(staleId)) {
          blobsStore.delete(staleId);
        }
      }

      tx.oncomplete = () => {
        if (expectedGeneration === storeGeneration && cachedDb === db) {
          persistedBlobIds = nextBlobIds;
        }
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error('Speichern fehlgeschlagen'));
      tx.onabort = () => reject(tx.error ?? new Error('Speichern abgebrochen'));
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadVisitState(options?: {
  createObjectURL?: (blob: Blob) => string;
}): Promise<DeserializedVisitResult | null> {
  let db: IDBDatabase;
  try {
    db = await openVisitStateDb();
  } catch {
    return null;
  }

  const readResult = await new Promise<{
    rawRecord: unknown;
    blobs: Record<string, StoredPhotoBlob>;
    blobKeys: string[];
  } | null>((resolve) => {
    try {
      const tx = db.transaction([STATE_STORE, BLOBS_STORE], 'readonly');
      const stateReq = tx.objectStore(STATE_STORE).get(SNAPSHOT_KEY);
      const blobsStore = tx.objectStore(BLOBS_STORE);
      const keysReq = blobsStore.getAllKeys();
      const valsReq = blobsStore.getAll();

      tx.oncomplete = () => {
        const keys = (keysReq.result ?? []).map((key) => String(key));
        const vals = (valsReq.result ?? []) as StoredPhotoBlob[];
        const blobs: Record<string, StoredPhotoBlob> = {};
        for (let i = 0; i < keys.length; i++) {
          if (vals[i]) blobs[keys[i]] = vals[i];
        }
        resolve({ rawRecord: stateReq.result, blobs, blobKeys: keys });
      };
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  if (!readResult || readResult.rawRecord === undefined) {
    persistedBlobIds = new Set(readResult?.blobKeys ?? []);
    return null;
  }

  const deserialized = deserializeVisitSnapshot(readResult.rawRecord, readResult.blobs, options);
  if (!deserialized) {
    // Discard incompatible or corrupt data safely so the app boots with initial state.
    await clearVisitState().catch(() => {});
    return null;
  }

  persistedBlobIds = new Set(readResult.blobKeys);
  return deserialized;
}

export function saveVisitState(snapshot: StudioVisitSnapshot): Promise<void> {
  const myGeneration = storeGeneration;
  const bundle = serializeVisitSnapshot(snapshot);

  // Fast path: when DB is already open, enqueue the readwrite transaction synchronously
  // in the same event turn so pagehide / visibilitychange flushes commit reliably.
  if (cachedDb) {
    return writeSerializedToDb(cachedDb, bundle, myGeneration);
  }

  return openVisitStateDb().then((db) => writeSerializedToDb(db, bundle, myGeneration));
}

export async function clearVisitState(): Promise<void> {
  storeGeneration += 1;
  persistedBlobIds.clear();

  let db: IDBDatabase;
  try {
    db = await openVisitStateDb();
  } catch {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction([STATE_STORE, BLOBS_STORE], 'readwrite');
      tx.objectStore(STATE_STORE).clear();
      tx.objectStore(BLOBS_STORE).clear();
      tx.oncomplete = () => {
        persistedBlobIds.clear();
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error('Löschen fehlgeschlagen'));
      tx.onabort = () => reject(tx.error ?? new Error('Löschen abgebrochen'));
    } catch (err) {
      reject(err);
    }
  });
}

import { mergeProposals, type Answer, type Evidence, type Status } from '../domain.ts';
import type { ConditionalAction } from './reonic-checklist.types.ts';

export type ReonicItemType = 'Title' | 'Radio' | 'Checkbox' | 'Freetext' | 'Image' | 'Signature';

export type BoundingBox2D = [number, number, number, number]; // [ymin, xmin, ymax, xmax] scaled 0..1000

export type ChecklistOptionPart = {
  id: string;
  text: string;
  required?: boolean;
};

export type ChecklistItemSchema = {
  id: string;
  parentItemId?: string;
  partId?: string;
  label: string;
  type: ReonicItemType;
  options?: string[];
  optionParts?: ChecklistOptionPart[];
  required?: boolean;
  hint?: string;
  conditionalAction?: ConditionalAction;
};

export type ChecklistSegmentSchema = {
  id: string;
  title: string;
  conditionalAction?: ConditionalAction;
  items: ChecklistItemSchema[];
};

export type ChecklistBlockSchema = {
  id: string;
  title: string;
  conditionalAction?: ConditionalAction;
  segments: ChecklistSegmentSchema[];
};

export type ChecklistSchema = {
  id: string;
  name: string;
  version: string;
  source: 'reonic-package' | 'context-spec' | 'custom-template';
  blocks: ChecklistBlockSchema[];
};

export type InputPhoto = {
  id: string;
  fileName: string;
  mimeType: string;
  base64Data?: string;
  visualCaptionHint?: string;
  quality?: {
    sharpness: number; // 0..100
    brightness: number; // 0..255
    status?: 'good' | 'warn';
    issues?: string[];
    glareRatio?: number;
  };
};

export type TranscriptSource = 'client' | 'server-stt' | 'dataset';

export type InputTranscriptSegment = {
  id: string;
  speaker: 'consultant' | 'homeowner' | 'voice_note';
  startSeconds: number;
  timestamp: string;
  text: string;
  source?: TranscriptSource;
};

// ---------------------------------------------------------------------------
// Wire types: speech-to-text (`POST /api/voice-note`) and video intake (`POST /api/video-ingest`)
// ---------------------------------------------------------------------------

export type VoiceTranscriptionMode =
  /** Gradium STT heard the audio (word timestamps available). */
  | 'live-gradium-stt'
  /** Gemini audio fallback (Gradium not configured or failed). */
  | 'live-gemini-audio'
  /** No speech model was asked: audio silent, too short, unreadable, or no service available. */
  | 'no-speech'
  /** No recording was sent: typed text or the labelled demo sentence. */
  | 'demo-note';

export type VoiceTranscriptionReason =
  | 'silent'
  | 'too_short'
  | 'unreadable_audio'
  /** Level could not be measured (non-WAV audio on a server without ffmpeg): no model was asked. */
  | 'unverified_audio'
  | 'no_speech_detected'
  | 'implausible_transcript'
  | 'no_stt_available';

export type VoiceTranscriptionSegment = { text: string; startSeconds: number; endSeconds: number };

export type VoiceAudioLevel = {
  durationSeconds: number;
  /** Overall RMS in dBFS (-120 = digital silence). */
  rmsDb: number;
  peakDb: number;
  /** Seconds of audio loud enough to be speech. */
  activeSeconds: number;
  /** Spread between loud and quiet moments in dB (speech: large, hum / hiss: small). */
  dynamicRangeDb: number;
};

export type VoiceNoteResponse = {
  /** Empty string whenever no speech was verified: do NOT create a transcript segment then. */
  text: string;
  mode: VoiceTranscriptionMode;
  /** Set when `text` is empty: why. */
  reason?: VoiceTranscriptionReason;
  /** Sentence-like parts with timestamps (Gradium); one untimed part for Gemini / typed text. */
  segments: VoiceTranscriptionSegment[];
  durationSeconds?: number;
  level?: VoiceAudioLevel;
  /** True when Gradium was tried first but failed and Gemini answered instead. */
  gradiumFailed?: boolean;
};

export type VideoIngestResponse = {
  video: {
    id: string;
    fileName: string;
    durationSeconds: number;
    /** True when the clip is longer than the processed first 120 s. */
    truncated: boolean;
    hasAudio: boolean;
    width: number | null;
    height: number | null;
  };
  /** Stills as normal photos: pass on to `/api/analyze` as `photos`. */
  photos: InputPhoto[];
  /** Video timestamp + sharpness of every still (same order as `photos`). */
  frames: { photoId: string; atSeconds: number; sharpness: number; brightness: number }[];
  /** Pass on to `/api/analyze` as `transcript`. Empty when the clip has no audible speech. */
  transcript: InputTranscriptSegment[];
  audio: Omit<VoiceNoteResponse, 'segments'>;
  timingsMs: { total: number; frames: number; audio: number };
};

export type PhotoTriageItem = {
  photoId: string;
  fileName: string;
  assignedSlotItemIds: string[];
  qualityPassed: boolean;
  qualityIssues: ('blurry' | 'too_dark' | 'closed_cover' | 'obstructed')[];
  summary: string;
  /** Optional tight bounding box [ymin,xmin,ymax,xmax] around the main component in this photo. */
  focusBox2d?: BoundingBox2D;
  /**
   * Photo assigned to several slots (meter cabinet AND HAK side by side): a box and a short
   * summary per slot id, so each point marks its own component.
   */
  slotBoxes?: Record<string, BoundingBox2D>;
  slotSummaries?: Record<string, string>;
};

export type HazardTag =
  | 'corrugated_fibre_cement_asbestos'
  | 'old_meter_cabinet_screw_fuses'
  | 'main_fuse_35a_bottleneck'
  | 'scaffolding_blocked_conservatory'
  | 'beaver_tail_tiles'
  | 'narrow_access_stairs'
  | 'hp_distance_under_5m'
  | 'solar_thermal_present'
  | 'existing_pv_present'
  | 'sealed_hak_unreadable'
  | 'heritage_listed_building';

export type ConflictKind =
  'photo-vs-transcript' | 'transcript-vs-transcript' | 'photo-vs-photo' | 'cross-field';

export type InconsistencySource = {
  kind: 'photo' | 'transcript' | 'field';
  id: string;
  label: string;
  value: string[];
  evidenceId?: string;
};

export type InconsistencyFinding = {
  id: string;
  kind: ConflictKind;
  severity: RiskLevel;
  itemIds: string[];
  title: string;
  explanation: string;
  sources: InconsistencySource[];
  evidenceIds: string[];
};

export type PhotoFactObservation = {
  itemId: string;
  photoId: string;
  proposedValues: string[];
  confidence: number;
  box_2d?: BoundingBox2D;
  observation: string;
  closedOrUnreadable?: boolean;
  hazardTags?: HazardTag[];
};

export type TranscriptFactObservation = {
  itemId: string;
  segmentId: string;
  proposedValues: string[];
  verbatimQuote: string;
  verbatimVerified?: boolean;
  confidence: number;
};

/**
 * Inline field evidence per item (Point 4 contract):
 * Photo file + box_2d OR Transcript segment + verbatim quote.
 */
export type FieldEvidence =
  | {
      type: 'photo';
      id: string;
      photoId: string;
      file: string;
      box_2d?: BoundingBox2D;
      /** True when the observation refers to the whole photo (or an oversized >76% box was discarded). */
      wholeImage?: boolean;
      observation?: string;
    }
  | {
      type: 'transcript';
      id: string;
      segmentId: string;
      segmentIndex: number;
      speaker: string;
      timestamp: string;
      quote: string;
      verbatimVerified: true;
      source?: TranscriptSource;
    };

export type GroundedEvidence = Evidence & {
  file?: string;
  photoId?: string;
  segmentId?: string;
  segmentIndex?: number;
  box_2d?: BoundingBox2D;
  wholeImage?: boolean;
  verbatimVerified?: boolean;
  source?: TranscriptSource;
};

export type PipelineItemResult = {
  id: string;
  parentItemId?: string;
  partId?: string;
  label: string;
  type: ReonicItemType;
  required?: boolean;
  value: string[];
  selectedPartIds?: string[];
  partValues?: Record<string, string[]>;
  status: Status;
  confidence: number;
  evidence: FieldEvidence[];
  evidenceIds: string[];
  photoValue?: string[];
  transcriptValue?: string[];
  conflictKind?: ConflictKind;
  conflictingValues?: string[][];
  note: string;
  humanEdited: boolean;
  hiddenByCondition?: boolean;
};

export type NormCitation = {
  normCode: string;
  title: string;
  url: string;
  snippet: string;
  source: 'tavily-live' | 'curated-fallback';
};

export type RiskLevel = 'high' | 'medium' | 'low';

export type RiskCategory =
  | 'meter_cabinet'
  | 'main_fuse_bottleneck'
  | 'asbestos_roof'
  | 'scaffolding'
  | 'missing_hak'
  | 'photo_quality'
  | 'heat_pump'
  | 'hot_water_conflict'
  | 'roof_mounting'
  | 'inconsistency'
  | 'heritage_protection'
  | 'narrow_access'
  | 'sealed_hak'
  | 'solar_thermal'
  | 'existing_pv'
  | 'incomplete_evidence'
  | 'baseline_ok';

export type RiskRadarItem = {
  id: string;
  code: string;
  level: RiskLevel;
  severity: RiskLevel;
  category: RiskCategory;
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  costBasis?: 'vz-rlp-2026-median' | 'dach-guideline' | 'baseline';
  relatedItemId?: string;
  citation: NormCitation;
};

export type PipelineStepTrace = {
  step:
    | '1-photo-triage'
    | '2-photo-facts-box2d'
    | '3-transcript-quotes'
    | '4-crosscheck-verifier'
    | '5-euro-risk-radar';
  mode: 'live-gemini' | 'live-tavily' | 'deterministic';
  durationMs: number;
  summary: string;
};

export type SiteVisitPipelineResult = {
  visitId: string;
  schemaId: string;
  schemaName: string;
  mode: 'live-gemini' | 'demo-fallback';
  analyzedAt: string;
  totalDurationMs?: number;
  photoTriage: PhotoTriageItem[];
  items: PipelineItemResult[];
  evidence: GroundedEvidence[];
  inconsistencies?: InconsistencyFinding[];
  risks: RiskRadarItem[];
  totalRiskMinEur: number;
  totalRiskMaxEur: number;
  steps: PipelineStepTrace[];
};

export type EvalFieldTypeMetric = {
  type: Exclude<ReonicItemType, 'Title' | 'Signature'>;
  total: number;
  correct: number;
  accuracy: number;
};

export type EvalFieldMismatch = {
  fieldId: string;
  title: string;
  type: ReonicItemType;
  expectedStatus: Status;
  actualStatus: Status;
  expectedValue: unknown;
  actualValue: string[];
};

export type EvalCaseScore = {
  caseId: string;
  title: string;
  schemaId: string;
  durationMs: number;
  totalFields: number;
  correctFields: number;
  fieldAccuracy: number;
  byFieldType: EvalFieldTypeMetric[];
  conflictsExpected: number;
  conflictsDetected: number;
  missingExpected: number;
  hallucinatedOnMissing: number;
  needsHumanExpected: number;
  needsHumanDetected: number;
  expectedFlags: string[];
  detectedFlags: string[];
  matchedFlags: string[];
  flagRecall: number;
  risksDetected: number;
  inconsistenciesDetected?: number;
  mismatches?: EvalFieldMismatch[];
};

export type EvalBenchmarkReport = {
  runId: string;
  runAt: string;
  dataset: 'reonic-ground-truth-tc01-tc05' | 'reonic-ground-truth-tc01-tc09' | 'synthetic-fixtures';
  mode: 'live-gemini' | 'deterministic';
  clickhouseLogged: boolean;
  totalDurationMs: number;
  overallAccuracy: number;
  flagRecall: number;
  conflictRecall: number;
  hallucinationRateOnMissing: number;
  byFieldType: EvalFieldTypeMetric[];
  cases: EvalCaseScore[];
};

export function toDomainAnswers(
  items: PipelineItemResult[],
  existingAnswers?: readonly Answer[],
): Answer[] {
  const visible = items
    .filter((i) => i.type !== 'Title' && !i.hiddenByCondition)
    .map((i) => ({
      id: i.id,
      label: i.label,
      value: i.value,
      status: i.status,
      evidenceIds: i.evidenceIds,
      note: i.note,
      humanEdited: i.humanEdited,
    }));
  if (!existingAnswers || existingAnswers.length === 0) {
    return visible;
  }
  return mergePipelineAnswersPreservingEdits(existingAnswers, items);
}

/**
 * Merges fresh pipeline items with existing answers while guaranteeing that EVERY
 * `humanEdited: true` answer survives re-analysis without silent overwrites — even if a
 * `conditionalAction` hides or omits the item — while surfacing any conflicting proposal
 * (different normalized value or `status === 'conflict'`) via `mergeProposals`, regardless
 * of whether new `evidenceIds` arrived.
 */
export function mergePipelineAnswersPreservingEdits(
  currentAnswers: readonly Answer[],
  pipelineItems: readonly PipelineItemResult[],
): Answer[] {
  const proposedVisible = pipelineItems
    .filter((i) => i.type !== 'Title' && !i.hiddenByCondition)
    .map<Answer>((i) => ({
      id: i.id,
      label: i.label,
      value: i.value,
      status: i.status,
      evidenceIds: i.evidenceIds,
      note: i.note,
      humanEdited: i.humanEdited,
    }));
  const mergedExisting = mergeProposals([...currentAnswers], proposedVisible);
  const mergedById = new Map(mergedExisting.map((a) => [a.id, a]));
  const merged = proposedVisible.map((p) => {
    const existing = mergedById.get(p.id);
    return existing?.humanEdited ? existing : p;
  });
  const presentIds = new Set(merged.map((a) => a.id));
  for (const existing of mergedExisting) {
    if (existing.humanEdited && !presentIds.has(existing.id)) {
      merged.push(existing);
      presentIds.add(existing.id);
    }
  }
  return merged;
}

import type { Answer, Evidence, Status } from '../domain.ts';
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
  };
};

export type InputTranscriptSegment = {
  id: string;
  speaker: 'consultant' | 'homeowner' | 'voice_note';
  startSeconds: number;
  timestamp: string;
  text: string;
};

export type PhotoTriageItem = {
  photoId: string;
  fileName: string;
  assignedSlotItemIds: string[];
  qualityPassed: boolean;
  qualityIssues: ('blurry' | 'too_dark' | 'closed_cover' | 'obstructed')[];
  summary: string;
};

export type HazardTag =
  | 'corrugated_fibre_cement_asbestos'
  | 'old_meter_cabinet_screw_fuses'
  | 'main_fuse_35a_bottleneck'
  | 'scaffolding_blocked_conservatory'
  | 'beaver_tail_tiles'
  | 'narrow_access_stairs'
  | 'hp_distance_under_5m';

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
    };

export type GroundedEvidence = Evidence & {
  file?: string;
  photoId?: string;
  segmentId?: string;
  segmentIndex?: number;
  box_2d?: BoundingBox2D;
  verbatimVerified?: boolean;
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
  mismatches?: EvalFieldMismatch[];
};

export type EvalBenchmarkReport = {
  runId: string;
  runAt: string;
  dataset: 'reonic-ground-truth-tc01-tc05' | 'synthetic-fixtures';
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

export function toDomainAnswers(items: PipelineItemResult[]): Answer[] {
  return items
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
}

import type { InputTranscriptSegment } from '../../pipeline/types.ts';
import type { PendingAnswer } from './AnswerProposal';
import type { BrainstormChecklistItem, BrainstormEvidence } from './brainstormingData.ts';

/**
 * Background re-check ("Gegenprüfung") of the whole conversation, client side.
 * The server (`server/voice-review.ts`, `POST /api/voice-review`) reads the full transcript and
 * returns only points that should change; this module builds the request and applies the answer
 * calmly: no toasts, no new hint lines.
 * - `confirm`: nothing visible.
 * - `revert`: a spoken tick that makes no sense goes back to open; with a proven partial value it
 *   becomes a dashed proposal instead.
 * - `correct` / `add`: a dashed proposal ("Vorschlag · <Wert> · OK offen"), never a tick.
 * Human edits, photo values, photo slots and signatures are never touched. A point that changed
 * since the request was built (newer live answer, consultant tap) is left alone.
 */

export type VoiceReviewItemSource = 'voice' | 'photo' | 'human' | 'none';

export type VoiceReviewRequestItem = {
  id: string;
  label: string;
  status: BrainstormChecklistItem['status'];
  value: string[];
  source: VoiceReviewItemSource;
  humanEdited: boolean;
  pendingValue?: string;
};

export type VoiceReviewRequestBody = {
  visitId: string;
  segments: { startSeconds: number; speaker: string; text: string }[];
  items: VoiceReviewRequestItem[];
};

export type VoiceReviewChange = {
  itemId: string;
  action: 'confirm' | 'correct' | 'revert' | 'add';
  value?: string;
  quote: string;
  reason: string;
  startSeconds?: number;
  hedged?: boolean;
  plausibilityReason?: string;
};

export type VoiceReviewResponse = {
  visitId: string;
  mode: 'live-gemini' | 'unavailable';
  changes: VoiceReviewChange[];
  segmentCount: number;
  latencyMs: number;
};

export const VOICE_REVIEW_MAX_SEGMENTS = 400;
export const VOICE_REVIEW_MAX_CHARS = 60_000;

function isPhotoSlotOrSignature(item: BrainstormChecklistItem): boolean {
  if (item.itemType === 'Image' || item.itemType === 'Signature') return true;
  const s = `${item.id} ${item.label}`.toLowerCase();
  return (
    s.includes('signature') ||
    s.includes('unterschrift') ||
    s.startsWith('photo_') ||
    s.startsWith('photos_')
  );
}

/** Where the point's current answer came from. Unknown cases count as untouchable. */
export function reviewSourceOf(
  item: BrainstormChecklistItem,
  evidenceMap: Record<string, BrainstormEvidence>,
): VoiceReviewItemSource {
  if (item.humanEdited) return 'human';
  // `✓` pre-check by the consultant waiting for its quote: the consultant's own decision.
  if (item.pendingAudioEvidenceState) return 'human';
  const evidence = item.evidenceIds.map((id) => evidenceMap[id]).filter(Boolean);
  if (item.photoProposal || evidence.some((e) => e!.type === 'photo')) return 'photo';
  if (item.value.length === 0) return 'none';
  return isLiveVoiceEvidence(evidence[0]) ? 'voice' : 'human';
}

/**
 * Only answers from the live recording are re-checked. Values from the full analysis of an
 * uploaded transcript or video have their own verified quotes that the live transcript lacks.
 */
function isLiveVoiceEvidence(ev: BrainstormEvidence | undefined): boolean {
  return Boolean(ev && ev.type === 'transcript' && /Live-Gespräch/.test(ev.title));
}

/** Per point: what the review saw. A change is applied only while this still matches. */
export function reviewItemSignature(
  item: BrainstormChecklistItem,
  pending: PendingAnswer | undefined,
): string {
  return [
    item.status,
    item.value.join('|'),
    item.humanEdited ? 'h' : '',
    item.evidenceIds[0] ?? '',
    pending ? `${pending.evidenceId}:${pending.proposedValue}` : '',
  ].join('¦');
}

const SPEAKER_LABELS: Record<InputTranscriptSegment['speaker'], string> = {
  homeowner: 'Kunde',
  consultant: 'Berater',
  voice_note: 'Notiz',
};

export type VoiceReviewRequest = {
  body: VoiceReviewRequestBody;
  /** itemId → signature at request time. */
  snapshot: Map<string, string>;
  /** Spoken answers (ticks and waiting proposals) at request time. */
  answerFingerprint: string;
  segmentCount: number;
};

/** Fingerprint of all spoken answers; a new or changed one means "a new answer arrived". */
export function voiceAnswerFingerprint(
  items: BrainstormChecklistItem[],
  evidenceMap: Record<string, BrainstormEvidence>,
  pendingAnswers: PendingAnswer[],
  visitId: string,
): string {
  const ticks = items
    .filter((i) => reviewSourceOf(i, evidenceMap) === 'voice')
    .map((i) => `${i.id}=${i.value.join('|')}`);
  const pending = pendingAnswers
    .filter((p) => p.visitId === visitId)
    .map((p) => `${p.itemId}?${p.proposedValue}`);
  return [...ticks, ...pending].sort().join('\n');
}

export function buildVoiceReviewRequest(params: {
  visitId: string;
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  pendingAnswers: PendingAnswer[];
  transcript: InputTranscriptSegment[];
}): VoiceReviewRequest | null {
  const { visitId, items, evidenceMap } = params;
  const pendingById = new Map(
    params.pendingAnswers.filter((p) => p.visitId === visitId).map((p) => [p.itemId, p]),
  );
  // Newest segments within the caps; the server applies the same caps again.
  const segments: VoiceReviewRequestBody['segments'] = [];
  let chars = 0;
  for (let i = params.transcript.length - 1; i >= 0; i--) {
    const seg = params.transcript[i]!;
    const text = seg.text.trim();
    if (!text) continue;
    if (
      segments.length >= VOICE_REVIEW_MAX_SEGMENTS ||
      chars + text.length > VOICE_REVIEW_MAX_CHARS
    )
      break;
    chars += text.length;
    segments.push({
      startSeconds: seg.startSeconds,
      speaker: SPEAKER_LABELS[seg.speaker] ?? 'Sprecher',
      text,
    });
  }
  segments.reverse();
  if (segments.length === 0) return null;

  const snapshot = new Map<string, string>();
  const reviewItems: VoiceReviewRequestItem[] = [];
  for (const item of items) {
    if (isPhotoSlotOrSignature(item)) continue;
    const pending = pendingById.get(item.id);
    snapshot.set(item.id, reviewItemSignature(item, pending));
    const source = reviewSourceOf(item, evidenceMap);
    reviewItems.push({
      id: item.id,
      label: item.label,
      status: item.status,
      value: item.value,
      source: source === 'none' && pending ? 'voice' : source,
      humanEdited: item.humanEdited,
      ...(pending ? { pendingValue: pending.proposedValue } : {}),
    });
  }
  if (reviewItems.length === 0) return null;
  return {
    body: { visitId, segments, items: reviewItems.slice(0, 100) },
    snapshot,
    answerFingerprint: voiceAnswerFingerprint(items, evidenceMap, params.pendingAnswers, visitId),
    segmentCount: params.transcript.length,
  };
}

function formatTimestamp(totalSeconds: number | undefined): string {
  const s = Math.max(0, Math.floor(totalSeconds ?? 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Point back to open: value, short value and its spoken evidence links are removed. */
function reopenItem(
  item: BrainstormChecklistItem,
  evidenceMap: Record<string, BrainstormEvidence>,
) {
  return {
    ...item,
    status: 'missing' as const,
    value: [],
    shortValue: '',
    transcriptProposal: undefined,
    evidenceIds: item.evidenceIds.filter((id) => evidenceMap[id]?.type !== 'transcript'),
    note: '',
  };
}

export type VoiceReviewApplication = {
  items: BrainstormChecklistItem[];
  /** Dashed proposals to queue (a newer one replaces an older one for the same point). */
  proposals: PendingAnswer[];
  /** Points whose waiting proposal is dropped without a replacement. */
  dropProposalItemIds: string[];
  /** Spoken ticks that went back to open (with their value, for the "no re-tick" guard). */
  reopened: { itemId: string; value: string }[];
  evidence: Record<string, BrainstormEvidence>;
  confirmedItemIds: string[];
};

/**
 * Pure: applies the review's changes to the current state. Every change is skipped when the point
 * changed since the request (signature), is a human edit, a photo value, a photo slot or a
 * signature. Nothing here creates a tick.
 */
export function applyVoiceReviewChanges(params: {
  visitId: string;
  reviewId: string;
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  pendingAnswers: PendingAnswer[];
  changes: VoiceReviewChange[];
  snapshot: Map<string, string>;
  questionFor: (item: BrainstormChecklistItem) => string;
}): VoiceReviewApplication {
  const { visitId, reviewId, evidenceMap } = params;
  const pendingById = new Map(
    params.pendingAnswers.filter((p) => p.visitId === visitId).map((p) => [p.itemId, p]),
  );
  const byId = new Map(params.items.map((i) => [i.id, i]));
  const replaced = new Map<string, BrainstormChecklistItem>();
  const out: VoiceReviewApplication = {
    items: params.items,
    proposals: [],
    dropProposalItemIds: [],
    reopened: [],
    evidence: {},
    confirmedItemIds: [],
  };

  for (const change of params.changes) {
    const item = byId.get(change.itemId);
    if (!item || replaced.has(item.id)) continue;
    const pending = pendingById.get(item.id);
    if (params.snapshot.get(item.id) !== reviewItemSignature(item, pending)) continue;
    if (isPhotoSlotOrSignature(item)) continue;
    const source = reviewSourceOf(item, evidenceMap);
    if (source === 'human' || source === 'photo') continue;

    if (change.action === 'confirm') {
      out.confirmedItemIds.push(item.id);
      continue;
    }

    const spokenTick = source === 'voice' && item.value.length > 0;
    if (change.action === 'revert' || change.action === 'correct') {
      if (!spokenTick && !pending) continue;
      if (spokenTick) {
        replaced.set(item.id, reopenItem(item, evidenceMap));
        out.reopened.push({ itemId: item.id, value: item.value.join(', ') });
      }
    } else if (change.action === 'add') {
      if (item.value.length > 0 || item.status === 'filled') continue;
    }

    const value = change.value?.trim();
    if (!value || !change.quote) {
      if (pending) out.dropProposalItemIds.push(item.id);
      continue;
    }
    if (change.action === 'add' && pending && pending.proposedValue.trim() === value) continue;

    const evidenceId = `ev-review-${reviewId}-${item.id}`;
    const timestamp = formatTimestamp(change.startSeconds);
    out.evidence[evidenceId] = {
      id: evidenceId,
      type: 'transcript',
      title: 'Gespräch · Gegenprüfung',
      slotLabel: `Ton ${timestamp}`,
      timestamp,
      speaker: 'Gespräch',
      excerpt: `„${change.quote}“`,
      highlightPhrase: change.quote,
    };
    const previous = spokenTick ? item.shortValue || item.value.join(', ') : pending?.answer;
    out.proposals.push({
      visitId,
      itemId: item.id,
      question: params.questionFor(item),
      answer: value,
      ...(previous && previous !== value ? { previousAnswer: previous } : {}),
      proposedValue: value,
      transcriptProposal: value,
      quote: change.quote,
      speakerLabel: 'Gespräch',
      timestamp,
      evidenceId,
      // Both wait in the checklist while the question card moves on; neither takes it over.
      holdReason: change.plausibilityReason ? 'implausible' : 'hedged',
      ...(change.plausibilityReason ? { plausibilityReason: change.plausibilityReason } : {}),
    });
  }

  if (replaced.size > 0) {
    out.items = params.items.map((i) => replaced.get(i.id) ?? i);
  }
  return out;
}

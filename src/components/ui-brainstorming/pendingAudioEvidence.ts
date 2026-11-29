import type { BrainstormChecklistItem } from './brainstormingData.ts';
import { isPhotoOnlyItem } from './nextQuestion.ts';

/**
 * "Im Gespräch geklärt · Beleg folgt": the consultant ticks the question on the card (`✓`) while the
 * spoken answer is still being processed (or buffered offline). The point leaves the card at once,
 * keeps `value: []`, and remembers the recording second. The verbatim quote attached later by the
 * live voice sync is the only thing that can turn it `filled`. Nothing here invents a fact value.
 */

export const PENDING_AUDIO_EVIDENCE_LABEL = 'Im Gespräch geklärt · Beleg folgt';
export const MISSING_AUDIO_EVIDENCE_LABEL = 'Beleg im Ton fehlt';

function formatSecondsMmSs(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function isSignatureField(
  item: Pick<BrainstormChecklistItem, 'id' | 'label' | 'itemType'>,
): boolean {
  if (item.itemType === 'Signature') return true;
  return /\b(signature|unterschrift)\b/i.test(`${item.id} ${item.label}`);
}

/** Whether the round `✓` on the question card may pre-check this item. */
export function canPreCheckQuestion(item: BrainstormChecklistItem): boolean {
  return (
    item.status !== 'filled' &&
    !item.humanEdited &&
    !isSignatureField(item) &&
    !isPhotoOnlyItem(item) &&
    item.pendingAudioEvidenceState !== 'pending'
  );
}

/**
 * Marks the displayed question as answered in conversation at recording second `atSeconds`.
 * Never touches `filled`, human-edited, signature or photo-only items.
 */
export function markQuestionAnsweredPendingEvidence(
  items: BrainstormChecklistItem[],
  itemId: string,
  atSeconds: number,
): BrainstormChecklistItem[] {
  const safeSec = Math.max(0, Math.round(Number.isFinite(atSeconds) ? atSeconds : 0));
  const timeLabel = formatSecondsMmSs(safeSec);

  return items.map((item) => {
    if (item.id !== itemId) return item;
    if (item.status === 'filled' || item.humanEdited) return item;
    if (isSignatureField(item) || isPhotoOnlyItem(item)) return item;
    return {
      ...item,
      status: item.status === 'conflict' ? 'conflict' : 'missing',
      value: item.status === 'conflict' ? item.value : [],
      shortValue: PENDING_AUDIO_EVIDENCE_LABEL,
      pendingAudioEvidenceAtSeconds: safeSec,
      pendingAudioEvidenceState: 'pending',
      note:
        safeSec > 0
          ? `Im Gespräch geklärt (${timeLabel}) · Beleg folgt aus Aufnahme.`
          : 'Im Gespräch geklärt · Beleg folgt aus Aufnahme.',
    };
  });
}

/**
 * A verified spoken answer arrived for these items: drop the "Beleg folgt" marker so the point is
 * judged only by its real status, value and evidence from now on.
 */
export function settlePendingAudioEvidence(
  items: BrainstormChecklistItem[],
  answeredItemIds: ReadonlySet<string>,
): BrainstormChecklistItem[] {
  if (answeredItemIds.size === 0) return items;
  let changed = false;
  const next = items.map((item) => {
    if (!answeredItemIds.has(item.id)) return item;
    if (
      item.pendingAudioEvidenceAtSeconds === undefined &&
      item.pendingAudioEvidenceState === undefined
    ) {
      return item;
    }
    changed = true;
    const {
      pendingAudioEvidenceAtSeconds: _sec,
      pendingAudioEvidenceState: _state,
      ...rest
    } = item;
    return rest;
  });
  return changed ? next : items;
}

/**
 * Honest final check (`docs/CONTRACT.md`) when the visit summary opens or is sent: any item
 * pre-checked as "Beleg folgt" for which no answer was found in the audio becomes
 * `"Beleg im Ton fehlt"` (`status: 'missing'`, `value: []`) instead of counting as filled.
 */
export function finalizeUnresolvedPendingAudioEvidence(items: BrainstormChecklistItem[]): {
  items: BrainstormChecklistItem[];
  missingAudioItemIds: string[];
} {
  const missingAudioItemIds: string[] = [];
  let changed = false;
  const nextItems = items.map((item) => {
    if (item.pendingAudioEvidenceState !== 'pending') return item;
    changed = true;
    if (item.status === 'filled') {
      const {
        pendingAudioEvidenceAtSeconds: _sec,
        pendingAudioEvidenceState: _state,
        ...rest
      } = item;
      return rest;
    }
    missingAudioItemIds.push(item.id);
    return {
      ...item,
      status: 'missing' as const,
      value: [],
      shortValue: MISSING_AUDIO_EVIDENCE_LABEL,
      pendingAudioEvidenceState: 'missing_in_audio' as const,
      note: 'Vorab abgehakt, aber im Ton wurde keine passende Antwort erkannt.',
    };
  });
  return { items: changed ? nextItems : items, missingAudioItemIds };
}

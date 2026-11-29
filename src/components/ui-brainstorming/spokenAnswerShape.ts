import type { Status } from '../../domain.ts';
import { hasImpossibleCalendarDate } from './answerPlausibility.ts';
import { isDateQuestionItem, parseSpokenGermanDate } from './spokenDate.ts';

/**
 * Brings a spoken `filled` answer into the shape of its field before the answer rule
 * (`spokenAnswerHold.ts`) decides about it:
 * - a date field gets one normalised value ("Ja, 16. Juni 2006" → "16.06.2006");
 * - a date field answered without a complete date ("Juni 2006") is only a proposal (`hedged`);
 * - a bare "Ja" / "Okay" to a W-question ("Wie lautet …?", "Wann …?") is no answer at all: it is
 *   dropped, so the card keeps the question and the real answer that follows still lands there.
 */
export type ShapeablePatch = {
  itemId: string;
  nextStatus: Status;
  proposedValue: string;
  shortValue: string;
  verbatimQuote?: string;
  transcriptProposal?: string;
  hedged?: boolean;
};

const BARE_ACKNOWLEDGEMENT_RE =
  /^(?:ja|jo|jep|jawohl|genau|okay|ok|gut|klar|richtig|stimmt|alles\s+klar|nein|nee|ne|nö|mhm|hm+|ähm?|also|moment|warte)(?:[\s,]+(?:ja|genau|okay|klar|gut|also))*$/i;

export function isBareAcknowledgement(text: string): boolean {
  const clean = (text ?? '').replace(/[„“”"!?.…]+/g, ' ').trim();
  return Boolean(clean) && BARE_ACKNOWLEDGEMENT_RE.test(clean);
}

/** "Wie lautet …?", "Wann …?", "Welche …?": questions a plain yes or no cannot answer. */
export function isOpenWQuestion(questionText: string): boolean {
  return /^(?:wie|was|wann|wo|wohin|woher|welche[rsnm]?|wieviel|wie\s+viel)\b/i.test(
    (questionText ?? '').trim(),
  );
}

export function shapeSpokenAnswerPatch<P extends ShapeablePatch>(
  item: { id: string; label?: string },
  questionText: string,
  patch: P,
): P | null {
  if (patch.nextStatus !== 'filled') return patch;
  const heard = (patch.verbatimQuote || patch.proposedValue || '').trim();
  const isBare = isBareAcknowledgement(patch.proposedValue) || isBareAcknowledgement(heard);

  if (isDateQuestionItem({ id: item.id, label: `${item.label ?? ''} ${questionText}` })) {
    const parsed = parseSpokenGermanDate(heard) ?? parseSpokenGermanDate(patch.proposedValue);
    if (parsed?.kind === 'date') {
      return {
        ...patch,
        proposedValue: parsed.value,
        shortValue: parsed.value,
        transcriptProposal: parsed.value,
      };
    }
    if (!parsed && isBare) return null;
    // Impossible full dates ("31.02.1985") or non-dates ("Banane") keep their value unhedged
    // so `decideSpokenAnswerHold` flags them as implausible (`!`) with a clear reason.
    if (
      !parsed ||
      hasImpossibleCalendarDate(heard) ||
      hasImpossibleCalendarDate(patch.proposedValue)
    ) {
      return patch;
    }
    return { ...patch, hedged: true };
  }

  if (isBare && isOpenWQuestion(questionText)) return null;
  return patch;
}

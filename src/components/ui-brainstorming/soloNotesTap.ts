/**
 * Own notes only (`solo_notes`): the consultant answers the card question himself and taps the
 * card to have the answer evaluated at once (decided by Sascha, 29.11.2026):
 * 1. A tap on the card starts the recording; the card question is what he answers.
 * 2. A tap while recording does not stop: it seals everything spoken since the last tap or pause
 *    and evaluates it now, bound to the question that was on the card when he started speaking.
 *    Ticked, the card moves on; the recording keeps running for the next question.
 * 3. Nothing said: nothing happens. Pauses still end a note on their own, as before.
 * Conversation mode is untouched: there a tap on the card still stops the recording.
 * No DOM access, so the rules are testable in Node.
 */

export type QuestionCardTapAction = 'start' | 'stop' | 'flush_answer';

export function decideQuestionCardTap(opts: {
  isListening: boolean;
  recordingMode: 'solo_notes' | 'conversation' | 'two_party' | undefined;
}): QuestionCardTapAction {
  if (!opts.isListening) return 'start';
  return opts.recordingMode === 'solo_notes' ? 'flush_answer' : 'stop';
}

/**
 * What a tap does with the audio held since the last cut. `seal`: there is speech, send it now.
 * `drop`: a speech start too short to be a word (a click, a breath). `nothing`: silence, keep
 * listening (the pre-roll stays so an answer begun right at the tap keeps its first syllable).
 * Speech that began only just before the tap is the start of the next answer, not the end of the
 * last one: it is left to run on.
 */
export type AnswerFlushPlan = 'seal' | 'drop' | 'nothing';

/** Speech younger than this at the tap counts as the beginning of the next answer. */
export const FRESH_SPEECH_AT_TAP_MS = 250;

export function planAnswerFlush(opts: {
  inSpeech: boolean;
  heldSamples: number;
  minSpeechSamples: number;
  msSinceSpeechOnset: number;
}): AnswerFlushPlan {
  if (!opts.inSpeech || opts.msSinceSpeechOnset < FRESH_SPEECH_AT_TAP_MS) return 'nothing';
  return opts.heldSamples >= opts.minSpeechSamples ? 'seal' : 'drop';
}

/** Question context sent with a live turn (same shape as `ActiveQuestionContext`). */
export type NoteQuestion = { itemId: string; label: string; question: string };

/**
 * The question a solo note answers. The question on the card when he began to speak wins while it
 * is still open: a late result for an earlier note may have moved the card in the meantime. Once
 * that question is answered (an earlier note of the same breath ticked it), the note belongs to
 * the question now on the card.
 */
export function pickSoloNoteQuestion(
  askedAtSpeechStart: NoteQuestion | null | undefined,
  currentOnCard: NoteQuestion | null,
  isStillOpen: (itemId: string) => boolean,
): NoteQuestion | null {
  if (askedAtSpeechStart && isStillOpen(askedAtSpeechStart.itemId)) return askedAtSpeechStart;
  return currentOnCard;
}

/** Still waiting for an answer: not filled, not a human edit, no proposal waiting for OK. */
export function isNoteQuestionStillOpen(
  item: { status: string; humanEdited?: boolean } | undefined,
  hasWaitingProposal: boolean,
): boolean {
  if (!item || item.humanEdited || hasWaitingProposal) return false;
  return item.status !== 'filled';
}

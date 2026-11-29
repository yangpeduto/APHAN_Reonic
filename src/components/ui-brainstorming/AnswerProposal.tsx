import { Check, ChevronRight } from 'lucide-react';
import type { SpokenAnswerHoldReason } from './spokenAnswerHold';
import './answerProposal.css';

/**
 * An answer the live conversation analysis heard for an open checklist point.
 * It is only a proposal: the checklist changes when the consultant taps OK.
 */
export type PendingAnswer = {
  visitId: string;
  itemId: string;
  question: string;
  /** Short value shown large in the card. */
  answer: string;
  /** Set when the point already had an answer that this one would replace. */
  previousAnswer?: string;
  /** Full value written to the checklist on confirmation. */
  proposedValue: string;
  transcriptProposal?: string;
  /** Word-for-word passage from the transcript (verified on the server). */
  quote: string;
  speakerLabel: string;
  /** Position in the recording, e.g. "00:42". */
  timestamp: string;
  evidenceId: string;
  /**
   * Why the answer waits for OK. `replace` (or absent, older saved state) takes over the question
   * card; `hedged`, `sensitive` and `implausible` wait in the checklist while the card moves on.
   */
  holdReason?: SpokenAnswerHoldReason;
  /** Short one-line German explanation when `checkAnswerPlausibility` flagged the value. */
  plausibilityReason?: string;
};

export { expandTradeAbbreviations } from './spokenAnswerPolicy.ts';

/**
 * Three lines and one decision: question · answer · source, then OK.
 * The full quote lives one tap away in the evidence sheet, not in the card.
 */
export function AnswerProposalPanel({
  proposal,
  onConfirm,
  onAskAgain,
  onOpenSource,
}: {
  proposal: PendingAnswer;
  onConfirm: () => void;
  onAskAgain: () => void;
  onOpenSource: () => void;
}) {
  const speaker = proposal.speakerLabel.startsWith('Kunde') ? 'Kunde' : 'Berater';

  return (
    <div
      className="ap-answer"
      key={`${proposal.itemId}-${proposal.evidenceId}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <p className="ap-answer-question">{proposal.question}</p>
      <p className="ap-answer-value">{proposal.answer}</p>
      {proposal.plausibilityReason ? (
        <p className="ap-answer-reason">{proposal.plausibilityReason}</p>
      ) : null}

      <button
        type="button"
        className="ap-answer-source"
        onClick={onOpenSource}
        title={`„${proposal.quote}“`}
        aria-label={`Gesprächsstelle öffnen: ${speaker} bei ${proposal.timestamp}`}
      >
        <span>
          {speaker} · {proposal.timestamp}
          {proposal.previousAnswer ? ` · vorher ${proposal.previousAnswer}` : ''}
        </span>
        <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" />
      </button>

      <div className="ap-answer-actions">
        <button type="button" className="ap-answer-again" onClick={onAskAgain}>
          Nochmal fragen
        </button>
        <button type="button" className="ap-answer-ok" onClick={onConfirm}>
          <Check size={16} strokeWidth={2.6} aria-hidden="true" />
          <span>{proposal.plausibilityReason ? 'Übernehmen' : 'OK'}</span>
        </button>
      </div>
    </div>
  );
}

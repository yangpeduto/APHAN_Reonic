import { Check } from 'lucide-react';
import type { PendingAnswer } from './AnswerProposal';
import { holdReasonNoticeLabel } from './spokenAnswerHold';
import './pendingAnswerNotice.css';

/**
 * Shown in the detail card when the conversation produced a newer answer for this point
 * (e.g. the customer corrected "200 A" to "60 A"). The older state stays visible below
 * until the consultant takes the new answer over with OK.
 */
export function PendingAnswerNotice({
  proposal,
  onConfirm,
  onAskAgain,
}: {
  proposal: PendingAnswer;
  onConfirm: () => void;
  onAskAgain: () => void;
}) {
  const speaker = proposal.speakerLabel.startsWith('Kunde')
    ? 'Kunde'
    : proposal.speakerLabel.startsWith('Gespräch')
      ? 'Gespräch'
      : 'Berater';
  return (
    <div
      className={`ap-pending-notice ${proposal.holdReason === 'implausible' ? 'is-implausible' : ''}`}
      role="status"
    >
      <span className="ap-pending-notice-label">{holdReasonNoticeLabel(proposal.holdReason)}</span>
      <strong className="ap-pending-notice-value">{proposal.answer}</strong>
      {proposal.plausibilityReason ? (
        <span className="ap-pending-notice-reason">{proposal.plausibilityReason}</span>
      ) : null}
      <span className="ap-pending-notice-source">
        {speaker} · {proposal.timestamp} · „{proposal.quote}“
      </span>
      <div className="ap-pending-notice-actions">
        <button type="button" className="ap-pending-notice-again" onClick={onAskAgain}>
          Nochmal fragen
        </button>
        <button type="button" className="ap-pending-notice-ok" onClick={onConfirm}>
          <Check size={15} strokeWidth={2.6} aria-hidden="true" />
          <span>Übernehmen</span>
        </button>
      </div>
    </div>
  );
}

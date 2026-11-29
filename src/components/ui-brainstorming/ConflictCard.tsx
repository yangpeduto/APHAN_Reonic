import { Camera, Mic } from 'lucide-react';
import type { ReactNode } from 'react';
import './conflictCard.css';

export type ConflictCardProps = {
  title: string;
  photoSourceLabel: string;
  /** Original file name, only exposed as a tooltip for traceability. */
  photoFileName?: string;
  photoValue: string;
  photoDetail?: string;
  transcriptSourceLabel: string;
  transcriptValue: string;
  transcriptDetail?: string;
  embedded?: boolean;
  onResolve: (choiceLabel: string) => void;
};

type ChoiceProps = {
  icon: ReactNode;
  sourceLabel: string;
  sourceTitle?: string;
  value: string;
  detail?: string;
  quote?: boolean;
  actionLabel: string;
  onChoose: () => void;
};

function ConflictChoice({
  icon,
  sourceLabel,
  sourceTitle,
  value,
  detail,
  quote = false,
  actionLabel,
  onChoose,
}: ChoiceProps) {
  const renderedDetail =
    detail && quote
      ? detail.trim().startsWith('„') && detail.trim().endsWith('“')
        ? detail.trim()
        : `„${detail.trim()}“`
      : detail;
  return (
    <div className="ap-conflict-choice" role="group" aria-label={`${sourceLabel}: ${value}`}>
      <span className="ap-conflict-source" title={sourceTitle}>
        {icon}
        <span>{sourceLabel}</span>
      </span>
      <strong className="ap-conflict-value">{value}</strong>
      {renderedDetail && <p className="ap-conflict-detail">{renderedDetail}</p>}
      <button
        type="button"
        className="ap-conflict-action"
        aria-label={`${actionLabel}: ${value}`}
        onClick={onChoose}
      >
        {actionLabel}
      </button>
    </div>
  );
}

/**
 * Two equal, separately confirmable sources (photo vs. conversation).
 * Nothing is resolved until the planner taps one of the two buttons.
 */
export function ConflictCard({
  title,
  photoSourceLabel,
  photoFileName,
  photoValue,
  photoDetail,
  transcriptSourceLabel,
  transcriptValue,
  transcriptDetail,
  embedded = false,
  onResolve,
}: ConflictCardProps) {
  const choices = (
    <div className="ap-conflict-choices">
      <ConflictChoice
        icon={<Camera size={14} strokeWidth={2} aria-hidden="true" />}
        sourceLabel={photoSourceLabel}
        sourceTitle={photoFileName}
        value={photoValue}
        detail={photoDetail}
        actionLabel="Foto übernehmen"
        onChoose={() => onResolve(photoValue)}
      />
      <ConflictChoice
        icon={<Mic size={14} strokeWidth={2} aria-hidden="true" />}
        sourceLabel={transcriptSourceLabel}
        value={transcriptValue}
        detail={transcriptDetail}
        quote
        actionLabel="Aussage übernehmen"
        onChoose={() => onResolve(transcriptValue)}
      />
    </div>
  );

  if (embedded) {
    return choices;
  }

  return (
    <div className="ap-detail-card">
      <span className="ap-eyebrow">Widerspruch</span>
      <h3>{title}</h3>
      {choices}
    </div>
  );
}

export default ConflictCard;

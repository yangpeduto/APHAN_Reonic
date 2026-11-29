import { Check } from 'lucide-react';

export {
  formatConciseQuestion,
  getOrderedOpenQuestions,
  getQuestionCardState,
  isPhotoOnlyItem,
  type QuestionCardState,
} from './nextQuestion.ts';
export {
  canPreCheckQuestion,
  finalizeUnresolvedPendingAudioEvidence,
  markQuestionAnsweredPendingEvidence,
  settlePendingAudioEvidence,
} from './pendingAudioEvidence.ts';

/**
 * Minimal round `✓` inside the active question card. Marks the displayed question as
 * "Im Gespräch geklärt · Beleg folgt" at the current recording second, without inventing a value.
 */
export function NextQuestionCheckButton({
  onCheck,
  disabled = false,
}: {
  onCheck: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="ap-question-check-btn"
      aria-label="Frage abhaken"
      title="Im Gespräch geklärt · Beleg folgt"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onCheck();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Check size={15} strokeWidth={2.5} aria-hidden="true" />
    </button>
  );
}

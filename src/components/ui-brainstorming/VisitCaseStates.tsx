import { useState } from 'react';
import { AlertCircle, Check, Loader2, RefreshCw } from 'lucide-react';
import { DictationField } from './DictationField';
import './visitCaseStates.css';

export function VisitLoadingState({
  caseLabel,
  compact = false,
}: {
  caseLabel?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={`ap-case-state ${compact ? 'is-compact' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span className="ap-case-state-icon" aria-hidden="true">
        <Loader2 size={22} strokeWidth={1.9} className="ap-spin" />
      </span>
      <strong>Checkliste wird geladen …</strong>
      <p>
        {caseLabel
          ? `Originalbelege und Reonic-Checkliste für ${caseLabel} werden abgerufen.`
          : 'Originalbelege und Reonic-Checkliste werden abgerufen.'}
      </p>
    </div>
  );
}

export function VisitErrorState({
  message,
  onRetry,
  onLoadDemoFallback,
}: {
  message: string;
  onRetry: () => void;
  onLoadDemoFallback: () => void;
}) {
  return (
    <div className="ap-case-state is-error" role="alert">
      <span className="ap-case-state-icon" aria-hidden="true">
        <AlertCircle size={22} strokeWidth={1.9} />
      </span>
      <strong>Checkliste konnte nicht geladen werden</strong>
      <p>{message}</p>
      <div className="ap-action-stack ap-case-state-actions">
        <button type="button" className="ap-dark-action" onClick={onRetry}>
          <RefreshCw size={15} />
          <span>Erneut laden</span>
        </button>
        <button type="button" className="ap-light-action" onClick={onLoadDemoFallback}>
          <span>Lokalen Beispielfall laden (Demo)</span>
        </button>
      </div>
    </div>
  );
}

export function ManualAnswerInput({
  itemId,
  itemLabel,
  onSave,
}: {
  itemId: string;
  itemLabel: string;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState('');

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSave(trimmed);
    setDraft('');
  }

  return (
    <form
      key={itemId}
      className="ap-manual-entry"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="ap-manual-label" htmlFor={`manual-${itemId}`}>
        Angabe direkt ergänzen (menschlich bestätigt)
      </label>
      <div className="ap-manual-row">
        <DictationField value={draft} onChange={setDraft} fieldLabel={itemLabel}>
          <input
            id={`manual-${itemId}`}
            type="text"
            className="ap-manual-input"
            value={draft}
            placeholder={`Wert für „${itemLabel}“ eingeben …`}
            onChange={(e) => setDraft(e.target.value)}
          />
        </DictationField>
        <button type="submit" className="ap-dark-action ap-manual-submit" disabled={!draft.trim()}>
          <Check size={15} />
          <span>Speichern</span>
        </button>
      </div>
    </form>
  );
}

import type { ReactNode } from 'react';
import { Mic, Square } from 'lucide-react';
import { useDictation } from './useDictation';
import './dictationField.css';

/**
 * Wraps one text input and puts a small round microphone button next to it.
 * Tap: speak, the text appears in the field and stays editable. Tap again: stop.
 * Nothing is saved by dictation; the consultant still confirms with the field's own button.
 *
 * `value` / `onChange` must be the same draft state the wrapped input uses.
 * Without microphone and speech recognition the button is simply not shown.
 */
export function DictationField({
  value,
  onChange,
  fieldLabel,
  children,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Name of the field for screen readers, e.g. "Antwort des Beraters". */
  fieldLabel: string;
  children: ReactNode;
}) {
  const { available, state, hint, toggle } = useDictation({ value, onChange });

  if (!available) return <>{children}</>;

  const listening = state === 'listening';
  const finishing = state === 'finishing';
  const status = listening
    ? 'Hört zu. Zum Beenden erneut tippen.'
    : finishing
      ? 'Text wird übernommen …'
      : hint;

  return (
    <div className="ap-dictation-field">
      <div className="ap-dictation-row">
        {children}
        <button
          type="button"
          className={`ap-dictation-btn ${listening ? 'is-listening' : ''} ${finishing ? 'is-finishing' : ''}`}
          data-testid="dictation-button"
          aria-label={listening ? `Diktat beenden: ${fieldLabel}` : `Diktieren: ${fieldLabel}`}
          aria-pressed={listening}
          aria-busy={finishing || undefined}
          disabled={finishing}
          title={listening ? 'Diktat beenden' : 'Diktieren'}
          onClick={toggle}
        >
          {listening ? (
            <Square size={14} strokeWidth={0} fill="currentColor" aria-hidden="true" />
          ) : (
            <Mic size={18} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      </div>
      <p className="ap-dictation-status" role="status" aria-live="polite">
        {status ?? ''}
      </p>
    </div>
  );
}

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import './recordingConsentSheet.css';

export type RecordingConsentMode = 'conversation' | 'solo_notes';

export type RecordingConsent = {
  mode: RecordingConsentMode;
  decidedAt: string;
};

export function formatActiveConsentMode(mode?: RecordingConsentMode): string {
  return mode === 'solo_notes' ? 'Eigene Notizen' : 'Mit Einwilligung';
}

export function RecordingConsentModeLine({
  consent,
  onChangeClick,
}: {
  consent?: RecordingConsent;
  onChangeClick: () => void;
}) {
  if (!consent) return null;
  const currentLabel = consent.mode === 'solo_notes' ? 'Nur eigene Notizen' : 'Kunde einverstanden';

  return (
    <div className="ap-consent-mode-row">
      <button
        type="button"
        className="ap-consent-mode-btn"
        onClick={onChangeClick}
        aria-label={`Aufnahme-Auswahl ändern (aktuell: ${currentLabel})`}
      >
        {currentLabel} · Auswahl ändern
      </button>
    </div>
  );
}

export function RecordingConsentSheet({
  open,
  currentMode,
  onSelect,
  onCancel,
}: {
  open: boolean;
  currentMode?: RecordingConsentMode;
  onSelect: (mode: RecordingConsentMode) => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descId = useId();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const firstChoiceRef = useRef<HTMLButtonElement | null>(null);
  const soloChoiceRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const targetBtn = currentMode === 'solo_notes' ? soloChoiceRef.current : firstChoiceRef.current;
    const raf = window.requestAnimationFrame(() => {
      targetBtn?.focus();
    });

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancelRef.current();
        return;
      }

      if (e.key === 'Tab' && sheetRef.current) {
        const focusable = Array.from(
          sheetRef.current.querySelectorAll<HTMLElement>('button:not([disabled])'),
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !sheetRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !sheetRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('keydown', handleKeyDown, true);
      const prev = previousFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const portalRoot = document.querySelector('.ap-app') ?? document.body;

  return createPortal(
    <div
      className="ap-consent-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        ref={sheetRef}
        className="ap-consent-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <h3 id={titleId} className="ap-consent-title">
          Wie möchten Sie aufnehmen?
        </h3>
        <p id={descId} className="ap-consent-desc">
          Gespräche nur mit Einwilligung aufnehmen.
        </p>

        <div className="ap-consent-actions">
          <button
            ref={firstChoiceRef}
            type="button"
            className={`ap-consent-choice is-primary ${currentMode === 'conversation' ? 'is-selected' : ''}`}
            onClick={() => onSelect('conversation')}
          >
            Kunde ist einverstanden · Gespräch aufnehmen
          </button>

          <button
            ref={soloChoiceRef}
            type="button"
            className={`ap-consent-choice is-secondary ${currentMode === 'solo_notes' ? 'is-selected' : ''}`}
            onClick={() => onSelect('solo_notes')}
          >
            Nur meine eigenen Notizen aufnehmen
          </button>

          <button type="button" className="ap-consent-cancel" onClick={onCancel}>
            Abbrechen
          </button>
        </div>
      </div>
    </div>,
    portalRoot,
  );
}

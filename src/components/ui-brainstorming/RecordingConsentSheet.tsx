import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus, X } from 'lucide-react';
import { SignatureImage, SignaturePad, type SignaturePadResult } from './SignaturePad';
import {
  CONSENT_DECLARATION,
  CONSENT_DETAIL_SECTIONS,
  CONSENT_SUMMARY_LINES,
  CONSENT_TEXT_VERSION,
  CONSENT_TITLE,
  areConsentDraftsComplete,
  buildSignedConsentRecord,
  formatConsentDateTime,
  type ConsentSignerDraft,
  type RecordingConsent,
  type RecordingConsentMode,
  type SignedConsentRecord,
} from './recordingConsent';
import './visitSummarySheet.css';
import './recordingConsentSheet.css';

export type { RecordingConsent, RecordingConsentMode } from './recordingConsent';

/** At most this many persons sign one consent (customer plus partners at the table). */
const MAX_SIGNERS = 4;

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
  if (!consent || consent.mode === 'conversation') return null;
  const currentLabel = 'Nur eigene Notizen';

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

/** Backdrop, focus trap and Escape for both consent sheets. Built on the finish sheet classes. */
function ConsentLayer({
  open,
  label,
  onDismiss,
  children,
}: {
  open: boolean;
  label: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const raf = window.requestAnimationFrame(() => sheetRef.current?.focus());

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onDismissRef.current();
        return;
      }
      if (e.key !== 'Tab' || !sheetRef.current) return;
      const focusable = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), canvas, [tabindex="0"]',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !sheetRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !sheetRef.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
        previous.focus();
      }
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;
  const portalRoot = document.querySelector('.ap-app') ?? document.body;

  return createPortal(
    <div
      className="ap-summary-backdrop ap-consent-layer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismissRef.current();
      }}
    >
      <div
        ref={sheetRef}
        className="ap-summary-sheet ap-consent-form"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        <div className="ap-summary-grabber" aria-hidden="true" />
        {children}
      </div>
    </div>,
    portalRoot,
  );
}

function ConsentSummary({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="ap-consent-points">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function ConsentDetails({ fallbackText }: { fallbackText?: string }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <div className="ap-consent-details">
      <button
        type="button"
        className="ap-consent-details-toggle"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((v) => !v)}
      >
        <span>Details</span>
        <ChevronDown size={15} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {open && (
        <div id={regionId} className="ap-consent-details-body">
          {fallbackText ? (
            <p className="ap-consent-details-text">{fallbackText}</p>
          ) : (
            CONSENT_DETAIL_SECTIONS.map((section) => (
              <div key={section.heading} className="ap-consent-details-section">
                <span className="ap-consent-details-heading">{section.heading}</span>
                <p className="ap-consent-details-text">{section.text}</p>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function useMinuteClock(active: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function SignerBlock({
  index,
  draft,
  showIndex,
  onNameChange,
  onSigned,
  onResign,
  onRemove,
}: {
  index: number;
  draft: ConsentSignerDraft;
  showIndex: boolean;
  onNameChange: (name: string) => void;
  onSigned: (result: SignaturePadResult) => void;
  onResign: () => void;
  onRemove?: () => void;
}) {
  const inputId = useId();
  const personLabel = `Person ${index + 1}`;
  const name = draft.name.trim();
  return (
    <div className="ap-consent-signer">
      {(showIndex || onRemove) && (
        <div className="ap-consent-signer-head">
          <span className="ap-summary-section-label">{personLabel}</span>
          {onRemove && (
            <button type="button" className="ap-consent-link" onClick={onRemove}>
              Entfernen
            </button>
          )}
        </div>
      )}
      <label className="ap-consent-field" htmlFor={inputId}>
        <span className="ap-consent-field-label">Name</span>
        <input
          id={inputId}
          type="text"
          className="ap-consent-input"
          value={draft.name}
          autoComplete="off"
          onChange={(e) => onNameChange(e.target.value)}
        />
      </label>
      {draft.signature ? (
        <div className="ap-consent-signed">
          <SignatureImage
            dataUrl={draft.signature.dataUrl}
            alt={`Unterschrift ${name || personLabel}`}
          />
          <button type="button" className="ap-consent-link" onClick={onResign}>
            Neu unterschreiben
          </button>
        </div>
      ) : (
        <SignaturePad label={`Unterschriftsfeld ${name || personLabel}`} onSave={onSigned} />
      )}
    </div>
  );
}

/**
 * Consent before a conversation is recorded. Every listed person signs by hand; recording starts
 * only when all of them did. "Nur meine eigenen Notizen" needs no customer signature.
 */
export function RecordingConsentSheet({
  open,
  customerName,
  onConsent,
  onDecline,
  onSoloNotes,
}: {
  open: boolean;
  customerName: string;
  onConsent: (record: SignedConsentRecord) => void;
  onDecline: () => void;
  onSoloNotes: () => void;
}) {
  const [drafts, setDrafts] = useState<ConsentSignerDraft[]>([]);
  const now = useMinuteClock(open);

  // Fresh form on every opening; the name is prefilled, a signature never is.
  useEffect(() => {
    if (open) setDrafts([{ name: customerName, signature: null }]);
  }, [open, customerName]);

  const complete = areConsentDraftsComplete(drafts);

  function update(index: number, patch: Partial<ConsentSignerDraft>) {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  function handleConsent() {
    const record = buildSignedConsentRecord(drafts);
    if (record) onConsent(record);
  }

  return (
    <ConsentLayer open={open} label={CONSENT_TITLE} onDismiss={onDecline}>
      <div className="ap-summary-head">
        <div className="ap-summary-head-copy">
          <h3 className="ap-summary-title">{CONSENT_TITLE}</h3>
          <p className="ap-summary-sub">{formatConsentDateTime(now.toISOString())}</p>
        </div>
        <button
          type="button"
          className="ap-summary-close"
          onClick={onDecline}
          aria-label="Ohne Aufnahme schließen"
        >
          <X size={16} />
        </button>
      </div>

      <div className="ap-summary-body">
        <ConsentSummary lines={CONSENT_SUMMARY_LINES} />
        <ConsentDetails />

        <p className="ap-consent-declaration">{CONSENT_DECLARATION}</p>

        {drafts.map((draft, index) => (
          <SignerBlock
            key={index}
            index={index}
            draft={draft}
            showIndex={drafts.length > 1}
            onNameChange={(name) => update(index, { name })}
            onSigned={(result) =>
              update(index, {
                signature: {
                  dataUrl: result.dataUrl,
                  humanStrokeCount: result.humanStrokeCount,
                  signedAt: new Date().toISOString(),
                },
              })
            }
            onResign={() => update(index, { signature: null })}
            onRemove={
              index > 0 ? () => setDrafts((prev) => prev.filter((_, i) => i !== index)) : undefined
            }
          />
        ))}

        {drafts.length < MAX_SIGNERS && (
          <button
            type="button"
            className="ap-consent-add"
            onClick={() => setDrafts((prev) => [...prev, { name: '', signature: null }])}
          >
            <Plus size={15} strokeWidth={2.4} aria-hidden="true" />
            <span>Weitere Person</span>
          </button>
        )}
      </div>

      <div className="ap-summary-actions">
        <button
          type="button"
          className="ap-summary-primary"
          disabled={!complete}
          onClick={handleConsent}
        >
          Einverstanden und aufnehmen
        </button>
        <button type="button" className="ap-summary-secondary" onClick={onDecline}>
          Ohne Aufnahme weiter
        </button>
        <button type="button" className="ap-summary-quiet" onClick={onSoloNotes}>
          Nur meine eigenen Notizen
        </button>
      </div>
    </ConsentLayer>
  );
}

/**
 * The signed consent after the fact: what was agreed, who signed, and the two actions that end it.
 */
export function ConsentRecordSheet({
  open,
  record,
  onClose,
  onWithdraw,
  onDeleteVoiceData,
}: {
  open: boolean;
  record: SignedConsentRecord | null;
  onClose: () => void;
  onWithdraw: () => void;
  onDeleteVoiceData: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (open) setConfirmDelete(false);
  }, [open]);

  if (!record) return null;
  const sameWording = record.textVersion === CONSENT_TEXT_VERSION;
  const names = record.signers.map((s) => s.name).join(' · ');

  return (
    <ConsentLayer open={open} label={CONSENT_TITLE} onDismiss={onClose}>
      <div className="ap-summary-head">
        <div className="ap-summary-head-copy">
          <div className="ap-summary-kicker-row">
            <span className="ap-summary-eyebrow">{CONSENT_TITLE}</span>
            {record.withdrawnAt && <span className="ap-summary-source-pill">Widerrufen</span>}
          </div>
          <h3 className="ap-summary-title">{names}</h3>
          <p className="ap-summary-sub">Unterschrieben {formatConsentDateTime(record.signedAt)}</p>
        </div>
        <button
          type="button"
          className="ap-summary-close"
          onClick={onClose}
          aria-label="Einwilligung schließen"
        >
          <X size={16} />
        </button>
      </div>

      <div className="ap-summary-body">
        {record.withdrawnAt && (
          <div className="ap-summary-counts-card" role="status">
            <p className="ap-summary-counts-line">
              Widerrufen {formatConsentDateTime(record.withdrawnAt)}
            </p>
            <p className="ap-summary-human-line">
              {record.voiceDataDeletedAt
                ? `Aufnahme und Mitschrift gelöscht ${formatConsentDateTime(record.voiceDataDeletedAt)}. Von Hand eingetragene Angaben bleiben.`
                : 'Aufnahme gestoppt. Noch nicht verarbeiteter Ton ist gelöscht. Mitschrift und Antworten aus dem Gespräch bleiben als „Einwilligung widerrufen“ markiert, bis Sie sie löschen.'}
            </p>
          </div>
        )}

        {sameWording ? (
          <>
            <ConsentSummary lines={CONSENT_SUMMARY_LINES} />
            <ConsentDetails />
          </>
        ) : (
          <ConsentDetails fallbackText={record.text} />
        )}

        <p className="ap-consent-declaration">{CONSENT_DECLARATION}</p>

        {record.signers.map((signer, index) => (
          <div key={`${signer.name}-${index}`} className="ap-consent-signer">
            <div className="ap-consent-signer-head">
              <span className="ap-summary-section-label">{signer.name}</span>
              <span className="ap-consent-meta">{formatConsentDateTime(signer.signedAt)}</span>
            </div>
            <SignatureImage dataUrl={signer.signatureDataUrl} alt={`Unterschrift ${signer.name}`} />
          </div>
        ))}

        <p className="ap-summary-honesty">Fassung {record.textVersion}</p>
      </div>

      <div className="ap-summary-actions">
        {!record.withdrawnAt ? (
          <button type="button" className="ap-summary-secondary" onClick={onWithdraw}>
            Einwilligung widerrufen
          </button>
        ) : !record.voiceDataDeletedAt ? (
          confirmDelete ? (
            <button type="button" className="ap-summary-primary" onClick={onDeleteVoiceData}>
              Endgültig löschen
            </button>
          ) : (
            <button
              type="button"
              className="ap-summary-secondary"
              onClick={() => setConfirmDelete(true)}
            >
              Aufnahme und Mitschrift löschen
            </button>
          )
        ) : null}
        <button type="button" className="ap-summary-quiet" onClick={onClose}>
          Schließen
        </button>
      </div>
    </ConsentLayer>
  );
}

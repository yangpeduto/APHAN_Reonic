import { useState } from 'react';
import { ChevronDown, WifiOff } from 'lucide-react';
import type { LiveTranscriptEntry } from './useContinuousVoiceCopilot';
import './transcriptHistory.css';

function shortSpeaker(label: string): string {
  if (label.startsWith('Kunde')) return 'Kunde';
  if (label.startsWith('Gespräch')) return 'Gespräch';
  return 'Berater';
}

/**
 * Who said what, collapsed into one quiet line at the bottom of the question card.
 * Opens on tap; nothing of the conversation is shown in the card otherwise.
 */
export function TranscriptHistory({
  entries,
  offlineQueued,
  consentLabel,
  consentWithdrawn = false,
  onOpenConsent,
}: {
  entries: LiveTranscriptEntry[];
  offlineQueued: number;
  /** "Einwilligung · 14:02": opens the signed consent (and its withdrawal). */
  consentLabel?: string | null;
  /** The lines stay visible but are marked until the consultant deletes them. */
  consentWithdrawn?: boolean;
  onOpenConsent?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const showConsent = Boolean(consentLabel && onOpenConsent);
  if (entries.length === 0 && offlineQueued === 0 && !showConsent) return null;

  return (
    <div
      className="ap-history"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="ap-history-bar">
        {entries.length > 0 ? (
          <button
            type="button"
            className="ap-history-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span>Verlauf · {entries.length}</span>
            <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : (
          <span />
        )}
        <span className="ap-history-end">
          {offlineQueued > 0 && (
            <span className="ap-history-offline">
              <WifiOff size={12} aria-hidden="true" />
              {offlineQueued} offline gesichert
            </span>
          )}
          {showConsent && (
            <button type="button" className="ap-consent-entry" onClick={onOpenConsent}>
              {consentLabel}
            </button>
          )}
        </span>
      </div>

      {open && entries.length > 0 && (
        <ol className={`ap-history-list ${consentWithdrawn ? 'is-withdrawn' : ''}`}>
          {entries.map((entry) => (
            <li key={entry.id}>
              <span className="ap-history-meta">
                {entry.timestamp} · {shortSpeaker(entry.speakerLabel)}
                {consentWithdrawn ? ' · Einwilligung widerrufen' : ''}
              </span>
              <span className="ap-history-text">{entry.text}</span>
              {entry.appliedLabels.length > 0 && (
                <span className="ap-history-applied">→ {entry.appliedLabels.join(' · ')}</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

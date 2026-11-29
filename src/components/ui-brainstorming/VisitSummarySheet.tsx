import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronRight, Copy, Download, X } from 'lucide-react';
import {
  formatEurRange,
  type BrainstormChecklistItem,
  type BrainstormEvidence,
  type BrainstormRisk,
} from './brainstormingData';
import {
  buildHandoverFileName,
  buildHandoverSummaryText,
  buildVisitHandover,
  type VisitHandoverDocument,
  type VisitHandoverMetaInput,
} from './visitHandover';
import {
  buildItemDisplayLabels,
  getItemDisplayLabel,
  isSignatureItem,
  sanitizeUiRiskTitle,
  splitVisitReason,
} from './visitCaseHelpers';
import { formatConsentEntryLabel, type SignedConsentRecord } from './recordingConsent';
import './visitSummarySheet.css';

export type VisitSummarySheetProps = {
  open: boolean;
  visit: VisitHandoverMetaInput;
  sourceLabel: string;
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  localFileNamesByUrl?: Record<string, string>;
  /** Points whose spoken answer waits for OK ("Vorschlag · OK offen"); they stay open. */
  awaitingConfirmationItemIds?: readonly string[];
  /** Pending spoken proposals so implausible answers show `<answer> · nachfragen`. */
  pendingAnswers?: readonly { itemId: string; answer: string; holdReason?: string }[];
  isReconciling?: boolean;
  /** Signed recording consent of this visit; shown as one calm row that opens it. */
  consentRecord?: SignedConsentRecord | null;
  onOpenConsent?: () => void;
  onBeforeCompleteVisit?: () => Promise<{
    items: BrainstormChecklistItem[];
    evidenceMap: Record<string, BrainstormEvidence>;
    risks: BrainstormRisk[];
  } | void> | void;
  onClose: () => void;
  onSelectOpenItem: (item: BrainstormChecklistItem) => void;
  /** Open photo points the homeowner may still send in after the visit (SMS request). */
  canRequestFromCustomer?: (item: BrainstormChecklistItem) => boolean;
  requestedCustomerItemId?: string | null;
  onRequestFromCustomer?: (item: BrainstormChecklistItem) => void;
  onCompleteVisit: (doc: VisitHandoverDocument) => void;
};

function openStatusSubtitle(
  item: BrainstormChecklistItem,
  awaitingConfirmation = false,
  pendingAnswer?: { answer: string; holdReason?: string },
): string {
  if (pendingAnswer?.holdReason === 'implausible') {
    return `${pendingAnswer.answer} · nachfragen`;
  }
  if (awaitingConfirmation || pendingAnswer) return 'Vorschlag · OK offen';
  if (isSignatureItem(item)) return 'Unterschrift erforderlich';
  if (item.pendingAudioEvidenceState === 'missing_in_audio') return 'Beleg im Ton fehlt';
  if (item.pendingAudioEvidenceState === 'pending') return 'Im Gespräch geklärt · Beleg folgt';
  if (item.status === 'conflict') return 'Widerspruch klären';
  if (item.status === 'needs_human') {
    if (item.humanEdited && item.shortValue) return item.shortValue;
    return 'Fachprüfung erforderlich';
  }
  return item.shortValue || 'Offen · Beleg fehlt';
}

export function VisitSummarySheet({
  open,
  visit,
  sourceLabel,
  items,
  evidenceMap,
  risks,
  localFileNamesByUrl,
  awaitingConfirmationItemIds,
  pendingAnswers,
  isReconciling = false,
  consentRecord,
  onOpenConsent,
  onBeforeCompleteVisit,
  onClose,
  onSelectOpenItem,
  canRequestFromCustomer,
  requestedCustomerItemId,
  onRequestFromCustomer,
  onCompleteVisit,
}: VisitSummarySheetProps) {
  const [completedDoc, setCompletedDoc] = useState<VisitHandoverDocument | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; message: string } | null>(null);

  useEffect(() => {
    if (open) {
      setCompletedDoc(null);
      setSubmitting(false);
      setFeedback(null);
    }
  }, [open]);

  const pendingByItemId = useMemo(
    () => new Map((pendingAnswers ?? []).map((p) => [p.itemId, p])),
    [pendingAnswers],
  );

  const previewDoc = useMemo(
    () =>
      buildVisitHandover({
        visit,
        sourceLabel,
        items,
        evidenceMap,
        risks,
        localFileNamesByUrl,
        awaitingConfirmationItemIds,
        pendingAnswers,
      }),
    [
      visit,
      sourceLabel,
      items,
      evidenceMap,
      risks,
      localFileNamesByUrl,
      awaitingConfirmationItemIds,
      pendingAnswers,
    ],
  );

  const displayLabels = useMemo(() => buildItemDisplayLabels(items), [items]);
  const openChecklistItems = useMemo(() => {
    const rank = (s: BrainstormChecklistItem['status']) =>
      s === 'conflict' ? 0 : s === 'needs_human' ? 1 : 2;
    return items
      .filter((i) => i.status !== 'filled')
      .sort((a, b) => rank(a.status) - rank(b.status));
  }, [items]);

  if (!open) return null;

  const doc = completedDoc ?? previewDoc;
  const { counts } = doc;
  const fileName = buildHandoverFileName(doc);

  async function handleConfirmAndHandover() {
    if (submitting) return;
    setSubmitting(true);
    try {
      const reconciled = await onBeforeCompleteVisit?.();
      const finalDoc = buildVisitHandover({
        visit,
        sourceLabel,
        items: reconciled?.items ?? items,
        evidenceMap: reconciled?.evidenceMap ?? evidenceMap,
        risks: reconciled?.risks ?? risks,
        localFileNamesByUrl,
        awaitingConfirmationItemIds,
        pendingAnswers,
      });
      setCompletedDoc(finalDoc);
      setFeedback(null);
      onCompleteVisit(finalDoc);
    } finally {
      setSubmitting(false);
    }
  }

  function handleDownloadJson() {
    try {
      if (typeof URL.createObjectURL !== 'function') {
        throw new Error('createObjectURL nicht verfügbar');
      }
      const json = JSON.stringify(doc, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({ tone: 'ok', message: `Datei heruntergeladen: ${fileName}` });
    } catch {
      setFeedback({
        tone: 'error',
        message: 'Download im Browser nicht möglich. Bitte „Zusammenfassung kopieren“ nutzen.',
      });
    }
  }

  async function handleCopySummary() {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Zwischenablage nicht verfügbar');
      }
      await navigator.clipboard.writeText(buildHandoverSummaryText(doc));
      setFeedback({ tone: 'ok', message: 'Zusammenfassung in die Zwischenablage kopiert.' });
    } catch {
      setFeedback({
        tone: 'error',
        message: 'Zwischenablage im Browser gesperrt. Bitte „Übergabe herunterladen“ nutzen.',
      });
    }
  }

  return (
    <div
      className="ap-summary-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={completedDoc ? 'Übergabe bereit' : 'Übergabe prüfen'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ap-summary-sheet">
        <div className="ap-summary-grabber" aria-hidden="true" />

        <div className="ap-summary-head">
          <div className="ap-summary-head-copy">
            <div className="ap-summary-kicker-row">
              <span className="ap-summary-eyebrow">
                {completedDoc ? 'Übergabe bereit' : 'Übergabe an Planung'}
              </span>
              {sourceLabel === 'Beispielfall' && (
                <span className="ap-summary-source-pill" title={doc.meta.sourceLabel}>
                  Demo
                </span>
              )}
            </div>
            <h3 className="ap-summary-title">
              {completedDoc ? 'Hausbesuch abgeschlossen' : doc.meta.customer}
            </h3>
            <p className="ap-summary-sub">
              {doc.meta.address} · {splitVisitReason(doc.meta.visitReason).kind}
            </p>
          </div>
          <button
            type="button"
            className="ap-summary-close"
            onClick={onClose}
            aria-label="Übersicht schließen"
          >
            <X size={16} />
          </button>
        </div>

        {!completedDoc ? (
          <>
            <div className="ap-summary-body">
              {(isReconciling || submitting) && (
                <p className="ap-summary-reconcile-note" role="status" aria-live="polite">
                  Audio-Belege werden final abgeglichen …
                </p>
              )}
              <div className="ap-summary-counts-card">
                <p className="ap-summary-counts-line">
                  {counts.filled} belegt · {counts.missing} offen · {counts.needsHuman} Fachprüfung
                  · {counts.conflict} Widerspruch
                </p>
                <p className="ap-summary-human-line">
                  {counts.humanEdited === 1
                    ? '1 Antwort durch Mensch bestätigt oder eingegeben'
                    : `${counts.humanEdited} Antworten durch Mensch bestätigt oder eingegeben`}
                </p>
              </div>

              <div className="ap-summary-section">
                <p className="ap-summary-section-label">
                  {openChecklistItems.length > 0
                    ? `Offene Punkte (${openChecklistItems.length})`
                    : 'Offene Punkte'}
                </p>
                {openChecklistItems.length > 0 ? (
                  <div className="ap-summary-list">
                    {openChecklistItems.map((item) => (
                      <div key={item.id} className="ap-summary-open-entry">
                        <button
                          type="button"
                          className="ap-summary-open-row"
                          onClick={() => onSelectOpenItem(item)}
                        >
                          <span className="ap-summary-open-copy">
                            <span className="ap-summary-open-title">
                              {displayLabels.get(item.id) ?? getItemDisplayLabel(item)}
                            </span>
                            <span className="ap-summary-open-meta">
                              {openStatusSubtitle(
                                item,
                                awaitingConfirmationItemIds?.includes(item.id),
                                pendingByItemId.get(item.id),
                              )}
                            </span>
                          </span>
                          <ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" />
                        </button>
                        {requestedCustomerItemId === item.id ? (
                          <span className="ap-summary-sms-sent">SMS-Anfrage vorgemerkt</span>
                        ) : (
                          onRequestFromCustomer &&
                          canRequestFromCustomer?.(item) && (
                            <button
                              type="button"
                              className="ap-summary-sms-link"
                              onClick={() => onRequestFromCustomer(item)}
                            >
                              Kunde per SMS fragen
                            </button>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="ap-summary-all-clear">Alle Punkte sind mit Belegen verknüpft.</p>
                )}
              </div>

              {consentRecord && onOpenConsent && (
                <button type="button" className="ap-summary-open-row" onClick={onOpenConsent}>
                  <span className="ap-summary-open-copy">
                    <span className="ap-summary-open-title">
                      {formatConsentEntryLabel(consentRecord)}
                    </span>
                    <span className="ap-summary-open-meta">
                      {consentRecord.signers.map((s) => s.name).join(' · ')}
                    </span>
                  </span>
                  <ChevronRight size={15} strokeWidth={2.2} aria-hidden="true" />
                </button>
              )}

              {doc.risks.length > 0 && (
                <div className="ap-summary-section">
                  <p className="ap-summary-section-label">
                    Kalkulationsrisiken · {formatEurRange(doc.totalRiskMinEur, doc.totalRiskMaxEur)}
                  </p>
                  <div className="ap-summary-list">
                    {doc.risks.map((risk) => (
                      <div key={risk.id} className="ap-summary-risk-card">
                        <span className="ap-summary-risk-title">
                          {sanitizeUiRiskTitle(risk.title)}
                        </span>
                        <span className="ap-summary-risk-range">
                          {risk.costMaxEur > 0
                            ? `${formatEurRange(risk.costMinEur, risk.costMaxEur)} · ${risk.normCode}`
                            : risk.normCode}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <p className="ap-summary-honesty">
                Offene Punkte bleiben in der Übergabe offen · Mediendateien werden nicht
                eingebettet.
              </p>
            </div>

            <div className="ap-summary-actions">
              <button
                type="button"
                className="ap-summary-primary"
                disabled={isReconciling || submitting}
                onClick={() => void handleConfirmAndHandover()}
              >
                <Check size={16} strokeWidth={2.4} aria-hidden="true" />
                <span>{submitting ? 'Gleicht Belege ab …' : 'Abschließen & übergeben'}</span>
              </button>
              <button type="button" className="ap-summary-secondary" onClick={onClose}>
                <span>Weiter erfassen</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="ap-summary-body">
              <div className="ap-summary-counts-card">
                <p className="ap-summary-counts-line">
                  {counts.filled} belegt · {counts.missing} offen · {counts.needsHuman} Fachprüfung
                  · {counts.conflict} Widerspruch
                </p>
                <p className="ap-summary-human-line">
                  {counts.humanEdited === 1
                    ? '1 Antwort durch Mensch bestätigt oder eingegeben'
                    : `${counts.humanEdited} Antworten durch Mensch bestätigt oder eingegeben`}
                </p>
              </div>

              <div className="ap-summary-file-box">
                <span className="ap-summary-file-name">Übergabeprotokoll bereit</span>
                <span className="ap-summary-file-note">
                  Fotos und Aufnahmen bleiben auf dem Gerät gespeichert und werden getrennt
                  übergeben.
                </span>
              </div>

              {feedback && (
                <p
                  className={`ap-summary-feedback ${feedback.tone === 'error' ? 'is-error' : ''}`}
                  role={feedback.tone === 'error' ? 'alert' : 'status'}
                >
                  {feedback.message}
                </p>
              )}
            </div>

            <div className="ap-summary-actions">
              <button type="button" className="ap-summary-primary" onClick={handleDownloadJson}>
                <Download size={16} strokeWidth={2.2} aria-hidden="true" />
                <span>Übergabe herunterladen</span>
              </button>
              <button
                type="button"
                className="ap-summary-secondary"
                onClick={() => void handleCopySummary()}
              >
                <Copy size={15} strokeWidth={2.2} aria-hidden="true" />
                <span>Zusammenfassung kopieren</span>
              </button>
              <button type="button" className="ap-summary-quiet" onClick={onClose}>
                <span>Zurück zu Termine</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import type { InputTranscriptSegment } from '../../pipeline/types.ts';
import type { BrainstormChecklistItem, BrainstormEvidence } from './brainstormingData.ts';
import { formatManualEntryTime } from './detailManualAndExampleLogic.ts';
import { isValidSignatureDataUrl } from './signaturePadLogic.ts';

/*
 * Signed consent before a conversation is recorded (§ 201 StGB, Art. 6 Abs. 1 lit. a, Art. 7 and
 * Art. 13 DSGVO). Pure logic, no React: what the customer reads, when a consent counts, what a
 * withdrawal changes. The sheet (`RecordingConsentSheet.tsx`) only renders this.
 */

// ---------------------------------------------------------------------------------------------
// Configuration: the only place to change company, AI service and retention period.
// ---------------------------------------------------------------------------------------------

/** Controller (Verantwortlicher). Placeholder until the installer company enters its own data. */
export const CONSENT_CONTROLLER = {
  name: '[Name des Installationsbetriebs]',
  address: '[Anschrift]',
  contact: '[E-Mail oder Telefon für Datenschutzfragen]',
  dataProtectionOfficer: '[Datenschutzbeauftragte Person, falls benannt]',
} as const;

/**
 * AI service that transcribes and evaluates the conversation. `processesOutsideEu` drives the
 * third-country sentence; set it to false only when the configured service guarantees EU-only
 * processing. Assumption: Gemini API with an API key (Google AI Studio), which Google may process
 * worldwide, including the USA (EU-US Data Privacy Framework).
 */
export const CONSENT_AI_PROVIDER = {
  name: 'Google Gemini',
  company: 'Google',
  processesOutsideEu: true,
} as const;

/** Upper limit for keeping audio and transcript when no offer is concluded earlier. */
export const CONSENT_RETENTION_DAYS = 90;

// ---------------------------------------------------------------------------------------------
// Consent text. NOT LEGAL ADVICE: the wording below must be reviewed by the company's data
// protection officer (or a lawyer) before real use with customers. Retention period, processor
// and third-country transfer are assumptions of this prototype.
// Every change to the wording changes `CONSENT_TEXT_VERSION`, so older signatures stop counting
// and the customer signs the new text.
// ---------------------------------------------------------------------------------------------

export const CONSENT_TITLE = 'Einwilligung zur Aufnahme';

const providerProcessingLine = `Verantwortlich ist ${CONSENT_CONTROLLER.name}. Ein KI-Dienst (${CONSENT_AI_PROVIDER.name}) schreibt das Gespräch automatisch mit und wertet es aus${CONSENT_AI_PROVIDER.processesOutsideEu ? ', auch außerhalb der EU' : ''}.`;

/** The compact list the customer sees first: at most five short lines. */
export const CONSENT_SUMMARY_LINES: readonly string[] = [
  'Wir nehmen unser Gespräch bei diesem Termin auf.',
  'Zweck: Angebot und Planung, damit nichts doppelt gefragt wird.',
  providerProcessingLine,
  `Gespeichert bis zum Abschluss des Angebots, höchstens ${CONSENT_RETENTION_DAYS} Tage, dann gelöscht.`,
  'Freiwillig und ohne Nachteil bei Ablehnung. Widerruf jederzeit für die Zukunft, die Aufnahme lässt sich sofort stoppen.',
];

export type ConsentDetailSection = { heading: string; text: string };

/** Full information in the style of Art. 13 DSGVO, shown behind "Details". */
export const CONSENT_DETAIL_SECTIONS: readonly ConsentDetailSection[] = [
  {
    heading: 'Verantwortlicher',
    text: `${CONSENT_CONTROLLER.name}, ${CONSENT_CONTROLLER.address}. Kontakt: ${CONSENT_CONTROLLER.contact}. Datenschutzbeauftragte Person: ${CONSENT_CONTROLLER.dataProtectionOfficer}.`,
  },
  {
    heading: 'Zweck',
    text: 'Aufnahme des Gesprächs bei diesem Termin, um Angebot und Planung Ihrer Anlage zu erstellen. Antworten werden automatisch der Checkliste zugeordnet, damit nichts doppelt gefragt wird.',
  },
  {
    heading: 'Rechtsgrundlage',
    text: 'Ihre Einwilligung nach Art. 6 Abs. 1 lit. a DSGVO. Ohne Einwilligung wird das Gespräch nicht aufgenommen (§ 201 StGB).',
  },
  {
    heading: 'Empfänger',
    text: CONSENT_AI_PROVIDER.processesOutsideEu
      ? `${CONSENT_AI_PROVIDER.name} (${CONSENT_AI_PROVIDER.company}) als Auftragsverarbeiter für die automatische Mitschrift und Auswertung. Dabei können Daten in Ländern außerhalb der EU verarbeitet werden, insbesondere in den USA. Grundlage ist das EU-US Data Privacy Framework oder Standardvertragsklauseln. Intern erhält nur das Planungsteam des Betriebs die Angaben.`
      : `${CONSENT_AI_PROVIDER.name} (${CONSENT_AI_PROVIDER.company}) als Auftragsverarbeiter für die automatische Mitschrift und Auswertung, nur innerhalb der EU. Intern erhält nur das Planungsteam des Betriebs die Angaben.`,
  },
  {
    heading: 'Speicherdauer',
    text: `Ton und Mitschrift bis zum Abschluss des Angebots, höchstens ${CONSENT_RETENTION_DAYS} Tage nach dem Termin. Danach werden sie gelöscht. Angaben, die in das Angebot übernommen werden, bleiben Teil des Angebots.`,
  },
  {
    heading: 'Ihre Rechte',
    text: 'Auskunft, Berichtigung, Löschung und Einschränkung der Verarbeitung (Art. 15 bis 18 DSGVO). Widerruf der Einwilligung jederzeit mit Wirkung für die Zukunft (Art. 7 Abs. 3 DSGVO), die Verarbeitung bis dahin bleibt rechtmäßig. Beschwerde bei einer Datenschutzaufsichtsbehörde (Art. 77 DSGVO), zum Beispiel der Behörde Ihres Bundeslandes.',
  },
  {
    heading: 'Freiwilligkeit',
    text: 'Die Einwilligung ist freiwillig. Lehnen Sie ab, wird nichts aufgenommen und der Termin läuft ohne Nachteil weiter.',
  },
];

/** The sentence the customer signs. */
export const CONSENT_DECLARATION = 'Ich bin mit der Aufnahme des Gesprächs einverstanden.';

/** Plain text of exactly what the sheet shows; stored with each consent as proof. */
export function buildConsentPlainText(): string {
  return [
    CONSENT_TITLE,
    ...CONSENT_SUMMARY_LINES,
    ...CONSENT_DETAIL_SECTIONS.map((s) => `${s.heading}: ${s.text}`),
    CONSENT_DECLARATION,
  ].join('\n');
}

/** FNV-1a 32 bit: small, deterministic, synchronous. Identifies a wording, not a secret. */
export function hashConsentText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const CONSENT_TEXT = buildConsentPlainText();
export const CONSENT_TEXT_VERSION = `einwilligung-v1-${hashConsentText(CONSENT_TEXT)}`;

// ---------------------------------------------------------------------------------------------
// Stored consent
// ---------------------------------------------------------------------------------------------

export type RecordingConsentMode = 'conversation' | 'solo_notes';

export type ConsentSigner = {
  name: string;
  /** PNG data URL drawn by hand on the `SignaturePad`. Never generated. */
  signatureDataUrl: string;
  humanStrokeCount: number;
  signedAt: string;
};

export type SignedConsentRecord = {
  signers: ConsentSigner[];
  /** Moment the consent was given (all listed persons had signed). */
  signedAt: string;
  textVersion: string;
  /** Exact wording shown at signing time. */
  text: string;
  controllerName: string;
  providerName: string;
  retentionDays: number;
  withdrawnAt?: string;
  /** Set when audio, transcript and voice evidence of the visit were deleted. */
  voiceDataDeletedAt?: string;
};

/**
 * Recording choice of one visit. `signed` survives a later switch to own notes and a withdrawal,
 * so the proof of what was agreed and when it ended stays with the visit.
 * Older snapshots only carry `{ mode, decidedAt }`; such a conversation choice no longer counts.
 */
export type RecordingConsent = {
  mode: RecordingConsentMode;
  decidedAt: string;
  signed?: SignedConsentRecord;
};

export type ConsentSignerDraft = {
  name: string;
  signature: { dataUrl: string; humanStrokeCount: number; signedAt: string } | null;
};

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime());
}

export function isConsentSignerNameValid(name: unknown): boolean {
  return typeof name === 'string' && name.trim().length >= 2;
}

/** Same rules as the visit signature: real strokes, PNG proof, a name and a time. */
export function isConsentSignerValid(signer: Partial<ConsentSigner> | null | undefined): boolean {
  if (!signer) return false;
  return (
    isConsentSignerNameValid(signer.name) &&
    isValidSignatureDataUrl(signer.signatureDataUrl) &&
    typeof signer.humanStrokeCount === 'number' &&
    Number.isFinite(signer.humanStrokeCount) &&
    signer.humanStrokeCount >= 1 &&
    isIsoDate(signer.signedAt)
  );
}

/** True when every listed person has a name and a saved hand signature. */
export function areConsentDraftsComplete(drafts: readonly ConsentSignerDraft[]): boolean {
  return (
    drafts.length > 0 &&
    drafts.every((d) =>
      isConsentSignerValid(
        d.signature
          ? {
              name: d.name,
              signatureDataUrl: d.signature.dataUrl,
              humanStrokeCount: d.signature.humanStrokeCount,
              signedAt: d.signature.signedAt,
            }
          : null,
      ),
    )
  );
}

/** Builds the record to store; `null` when anyone listed has not signed by hand. */
export function buildSignedConsentRecord(
  drafts: readonly ConsentSignerDraft[],
  now: Date = new Date(),
): SignedConsentRecord | null {
  if (!areConsentDraftsComplete(drafts)) return null;
  return {
    signers: drafts.map((d) => ({
      name: d.name.trim(),
      signatureDataUrl: d.signature!.dataUrl,
      humanStrokeCount: d.signature!.humanStrokeCount,
      signedAt: d.signature!.signedAt,
    })),
    signedAt: now.toISOString(),
    textVersion: CONSENT_TEXT_VERSION,
    text: CONSENT_TEXT,
    controllerName: CONSENT_CONTROLLER.name,
    providerName: CONSENT_AI_PROVIDER.name,
    retentionDays: CONSENT_RETENTION_DAYS,
  };
}

/** A signed record counts when everyone signed, it is not withdrawn and the wording is current. */
export function isSignedConsentValid(
  record: SignedConsentRecord | null | undefined,
  currentVersion: string = CONSENT_TEXT_VERSION,
): boolean {
  if (!record) return false;
  if (record.withdrawnAt) return false;
  if (record.textVersion !== currentVersion) return false;
  if (!isIsoDate(record.signedAt)) return false;
  return (
    Array.isArray(record.signers) &&
    record.signers.length > 0 &&
    record.signers.every(isConsentSignerValid)
  );
}

/** May the conversation (customer speech included) be recorded right now? */
export function canRecordConversation(
  consent: RecordingConsent | null | undefined,
  currentVersion: string = CONSENT_TEXT_VERSION,
): boolean {
  return consent?.mode === 'conversation' && isSignedConsentValid(consent.signed, currentVersion);
}

/**
 * May the microphone start at all? Own notes need no customer signature (only the consultant's
 * own voice is meant to be recorded there); a conversation needs a valid signed consent.
 */
export function canStartRecording(
  consent: RecordingConsent | null | undefined,
  currentVersion: string = CONSENT_TEXT_VERSION,
): boolean {
  if (!consent) return false;
  if (consent.mode === 'solo_notes') return true;
  return canRecordConversation(consent, currentVersion);
}

/**
 * What a tap on the question card does when nothing is recording.
 * `soloChosenThisOpening`: own notes are asked once per opening of a visit (as before).
 */
export function decideRecordingStart(
  consent: RecordingConsent | null | undefined,
  options: { soloChosenThisOpening: boolean },
): 'start' | 'ask_consent' {
  if (canRecordConversation(consent)) return 'start';
  if (consent?.mode === 'solo_notes' && options.soloChosenThisOpening) return 'start';
  return 'ask_consent';
}

export function applySignedConsent(record: SignedConsentRecord): RecordingConsent {
  return { mode: 'conversation', decidedAt: record.signedAt, signed: record };
}

/** Own notes only. Keeps an earlier signed record (and its withdrawal) as proof. */
export function chooseSoloNotes(
  previous: RecordingConsent | null | undefined,
  now: Date = new Date(),
): RecordingConsent {
  return {
    mode: 'solo_notes',
    decidedAt: now.toISOString(),
    ...(previous?.signed ? { signed: previous.signed } : {}),
  };
}

/** Marks the consent withdrawn. Returns the input unchanged when there is nothing to withdraw. */
export function withdrawRecordingConsent(
  consent: RecordingConsent,
  now: Date = new Date(),
): RecordingConsent {
  if (!consent.signed || consent.signed.withdrawnAt) return consent;
  return { ...consent, signed: { ...consent.signed, withdrawnAt: now.toISOString() } };
}

export function markVoiceDataDeleted(
  consent: RecordingConsent,
  now: Date = new Date(),
): RecordingConsent {
  if (!consent.signed) return consent;
  return { ...consent, signed: { ...consent.signed, voiceDataDeletedAt: now.toISOString() } };
}

/** Restores only well formed consents from a snapshot; everything else is dropped. */
export function sanitizeRecordingConsents(raw: unknown): Record<string, RecordingConsent> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, RecordingConsent> = {};
  for (const [visitId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const v = value as Partial<RecordingConsent>;
    if (v.mode !== 'conversation' && v.mode !== 'solo_notes') continue;
    if (!isIsoDate(v.decidedAt)) continue;
    out[visitId] = {
      mode: v.mode,
      decidedAt: v.decidedAt,
      ...(v.signed ? { signed: v.signed } : {}),
    };
  }
  return out;
}

/** "Einwilligung · 14:02" or "Einwilligung widerrufen · 14:20" for the calm entry line. */
export function formatConsentEntryLabel(record: SignedConsentRecord): string {
  if (record.withdrawnAt) {
    return `Einwilligung widerrufen · ${formatManualEntryTime(new Date(record.withdrawnAt))}`;
  }
  return `Einwilligung · ${formatManualEntryTime(new Date(record.signedAt))}`;
}

export function formatConsentDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()} · ${formatManualEntryTime(d)} Uhr`;
}

// ---------------------------------------------------------------------------------------------
// "Aufnahme und Mitschrift löschen": removes everything that came from the voice of this visit.
// ---------------------------------------------------------------------------------------------

export type VisitVoiceData<P extends { visitId: string }> = {
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  voiceNotes: InputTranscriptSegment[];
  pendingAnswers: P[];
};

/**
 * Deletes transcript evidence, the transcript and spoken proposals of one visit. Values a human
 * entered or confirmed (`humanEdited`) stay; points that only had a spoken answer become open
 * again with an empty value (never a guessed one). Photo evidence stays untouched.
 */
export function clearVisitVoiceData<P extends { visitId: string }>(
  visitId: string,
  data: VisitVoiceData<P>,
): VisitVoiceData<P> & { clearedItemIds: string[] } {
  const transcriptIds = new Set(
    Object.values(data.evidenceMap)
      .filter((ev) => ev.type === 'transcript')
      .map((ev) => ev.id),
  );
  const evidenceMap: Record<string, BrainstormEvidence> = {};
  for (const [id, ev] of Object.entries(data.evidenceMap)) {
    if (!transcriptIds.has(id)) evidenceMap[id] = ev;
  }

  const clearedItemIds: string[] = [];
  const items = data.items.map((item) => {
    const hadVoice =
      item.evidenceIds.some((id) => transcriptIds.has(id)) ||
      Boolean(item.transcriptProposal) ||
      Boolean(item.pendingAudioEvidenceState);
    if (!hadVoice) return item;

    const evidenceIds = item.evidenceIds.filter((id) => !transcriptIds.has(id));
    const {
      transcriptProposal: _proposal,
      pendingAudioEvidenceState: _state,
      pendingAudioEvidenceAtSeconds: _at,
      ...rest
    } = item;
    if (item.humanEdited) return { ...rest, evidenceIds };

    clearedItemIds.push(item.id);
    const hasPhoto = evidenceIds.some((id) => evidenceMap[id]?.type === 'photo');
    if (hasPhoto && item.status === 'filled' && !item.transcriptProposal) {
      return { ...rest, evidenceIds };
    }
    if (hasPhoto) {
      return {
        ...rest,
        evidenceIds,
        status: 'needs_human' as const,
        value: [],
        shortValue: '',
        note: 'Mitschrift gelöscht. Bitte anhand des Fotos prüfen.',
      };
    }
    return {
      ...rest,
      evidenceIds,
      status: 'missing' as const,
      value: [],
      shortValue: '',
      note: 'Mitschrift gelöscht.',
    };
  });

  return {
    items,
    evidenceMap,
    voiceNotes: [],
    pendingAnswers: data.pendingAnswers.filter((p) => p.visitId !== visitId),
    clearedItemIds,
  };
}

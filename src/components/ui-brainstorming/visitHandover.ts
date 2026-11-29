import type { Status } from '../../domain.ts';
import {
  formatEurRange,
  type BoundingBox2D,
  type BrainstormChecklistItem,
  type BrainstormEvidence,
  type BrainstormRisk,
  type VisitScopeTag,
  type ZoneId,
} from './brainstormingData.ts';
import {
  formatConsentDateTime,
  isSignedConsentValid,
  type RecordingConsent,
} from './recordingConsent.ts';

export type VisitHandoverMetaInput = {
  id: string;
  customerName: string;
  address: string;
  visitReason: string;
  scopes: VisitScopeTag[];
  /** How the conversation was recorded; null/undefined when nothing was recorded. */
  recordingConsent?: RecordingConsent | null;
};

/**
 * Signed consent in the handover. Signature images stay on the device like photos (not embedded);
 * names, times, the exact wording and its version travel with the handover.
 */
export type HandoverSignedConsent = {
  signers: { name: string; signedAt: string; signatureStoredOnDevice: true }[];
  signedAt: string;
  textVersion: string;
  text: string;
  controllerName: string;
  providerName: string;
  retentionDays: number;
  withdrawnAt: string | null;
  voiceDataDeletedAt: string | null;
  /** Signed by everyone, not withdrawn, wording current at handover time. */
  valid: boolean;
};

export type HandoverRecordingConsent = {
  mode: 'conversation' | 'solo_notes';
  decidedAt: string;
  signed: HandoverSignedConsent | null;
};

export type VisitHandoverInput = {
  visit: VisitHandoverMetaInput;
  sourceLabel: string;
  generatedAt?: string;
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  /** Maps local object URLs (`blob:...`) to original capture filenames (`hak.jpg`). */
  localFileNamesByUrl?: Record<string, string>;
  /**
   * Points whose spoken answer is only a proposal ("Vorschlag · OK offen"): never counted as done.
   * The proposal is not in `items` yet, so such a point keeps its own (open) status here.
   */
  awaitingConfirmationItemIds?: readonly string[];
  /** Optional full proposal list so implausible proposals carry `<answer> · nachfragen`. */
  pendingAnswers?: readonly { itemId: string; answer: string; holdReason?: string }[];
};

export type HandoverPhotoEvidence = {
  id: string;
  type: 'photo';
  title: string;
  slotLabel: string;
  boxLabel: string | null;
  box_2d?: BoundingBox2D;
  fileReference: string | null;
};

export type HandoverTranscriptEvidence = {
  id: string;
  type: 'transcript';
  title: string;
  slotLabel: string;
  speaker: string;
  timestamp: string | null;
  excerpt: string;
  /** The customer withdrew the recording consent; the consultant should remove this quote. */
  consentWithdrawn?: true;
};

export type HandoverEvidence = HandoverPhotoEvidence | HandoverTranscriptEvidence;

export type HandoverChecklistItem = {
  id: string;
  label: string;
  zoneId: ZoneId;
  status: Status;
  value: string[];
  shortValue: string;
  humanEdited: boolean;
  note: string;
  photoProposal?: string;
  transcriptProposal?: string;
  evidence: HandoverEvidence[];
};

export type HandoverOpenItem = {
  id: string;
  label: string;
  status: Exclude<Status, 'filled'>;
  shortValue: string;
  note: string;
};

export type HandoverRiskItem = {
  id: string;
  relatedItemId: string;
  severity: 'high' | 'medium';
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  normCode: string;
  normUrl?: string;
};

export type VisitHandoverCounts = {
  total: number;
  filled: number;
  missing: number;
  needsHuman: number;
  conflict: number;
  open: number;
  humanEdited: number;
};

export type VisitHandoverMeta = {
  visitId: string;
  customer: string;
  address: string;
  visitReason: string;
  scopes: VisitScopeTag[];
  generatedAt: string;
  sourceLabel: string;
  dataOrigin: 'example-case' | 'pipeline';
  mediaEmbedded: false;
  mediaNotice: string;
  /** null = no recording was started in this visit. */
  recordingConsent: HandoverRecordingConsent | null;
  signatureNotice: string;
};

export type VisitHandoverDocument = {
  schemaVersion: 'aphan-handover-v1';
  meta: VisitHandoverMeta;
  counts: VisitHandoverCounts;
  totalRiskMinEur: number;
  totalRiskMaxEur: number;
  openItems: HandoverOpenItem[];
  risks: HandoverRiskItem[];
  items: HandoverChecklistItem[];
};

function stripBinaryAndBlobStrings(input: string): string {
  return input
    .replace(/blob:[^\s"')]+/gi, '[lokale-datei]')
    .replace(/data:[^;\s"')]+;base64,[A-Za-z0-9+/=%]+/gi, '[binaerdaten-entfernt]')
    .trim();
}

function cleanVisitReason(raw: string): string {
  const cleaned = raw.replace(/\s*·\s*(\d+\s+offen|Geplant|Erledigt)$/i, '').trim();
  return stripBinaryAndBlobStrings(cleaned || raw);
}

function isSignatureField(item: Pick<BrainstormChecklistItem, 'id' | 'label'>): boolean {
  return /\b(signature|unterschrift)\b/i.test(`${item.id} ${item.label}`);
}

function stripOuterQuotes(text: string): string {
  return text
    .replace(/^[„"“»‚']+\s*/, '')
    .replace(/\s*[“"”«‘']+$/, '')
    .trim();
}

function resolvePhotoFileReference(
  ev: BrainstormEvidence,
  localFileNamesByUrl?: Record<string, string>,
): string | null {
  const rawUrl = ev.customImageUrl?.trim();
  if (rawUrl && localFileNamesByUrl?.[rawUrl]) {
    const mapped = stripBinaryAndBlobStrings(localFileNamesByUrl[rawUrl]);
    return mapped || null;
  }
  if (!rawUrl || rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) {
    return null;
  }
  const withoutQuery = rawUrl.split(/[?#]/)[0] ?? '';
  const lastSegment = withoutQuery.split('/').filter(Boolean).pop();
  if (!lastSegment) return null;
  try {
    return stripBinaryAndBlobStrings(decodeURIComponent(lastSegment)) || null;
  } catch {
    return stripBinaryAndBlobStrings(lastSegment) || null;
  }
}

function mapEvidenceForHandover(
  ev: BrainstormEvidence,
  localFileNamesByUrl?: Record<string, string>,
): HandoverEvidence {
  if (ev.type === 'photo') {
    return {
      id: ev.id,
      type: 'photo',
      title: stripBinaryAndBlobStrings(ev.title),
      slotLabel: stripBinaryAndBlobStrings(ev.slotLabel),
      boxLabel: ev.boxLabel ? stripBinaryAndBlobStrings(ev.boxLabel) : null,
      ...(ev.box_2d ? { box_2d: [...ev.box_2d] as BoundingBox2D } : {}),
      fileReference: resolvePhotoFileReference(ev, localFileNamesByUrl),
    };
  }
  return {
    id: ev.id,
    type: 'transcript',
    title: stripBinaryAndBlobStrings(ev.title),
    slotLabel: stripBinaryAndBlobStrings(ev.slotLabel),
    speaker: stripBinaryAndBlobStrings(ev.speaker ?? 'Unbekannt'),
    timestamp: ev.timestamp ? stripBinaryAndBlobStrings(ev.timestamp) : null,
    excerpt: stripOuterQuotes(stripBinaryAndBlobStrings(ev.excerpt ?? '')),
  };
}

function mapRecordingConsent(
  consent: RecordingConsent | null | undefined,
): HandoverRecordingConsent | null {
  if (!consent) return null;
  const signed = consent.signed;
  return {
    mode: consent.mode,
    decidedAt: consent.decidedAt,
    signed: signed
      ? {
          signers: signed.signers.map((s) => ({
            name: stripBinaryAndBlobStrings(s.name),
            signedAt: s.signedAt,
            signatureStoredOnDevice: true as const,
          })),
          signedAt: signed.signedAt,
          textVersion: signed.textVersion,
          text: signed.text,
          controllerName: signed.controllerName,
          providerName: signed.providerName,
          retentionDays: signed.retentionDays,
          withdrawnAt: signed.withdrawnAt ?? null,
          voiceDataDeletedAt: signed.voiceDataDeletedAt ?? null,
          valid: isSignedConsentValid(signed),
        }
      : null,
  };
}

function inferDataOrigin(sourceLabel: string): 'example-case' | 'pipeline' {
  return /\b(beispielfall|beispiel|demo)\b/i.test(sourceLabel) ? 'example-case' : 'pipeline';
}

export function buildVisitHandover(input: VisitHandoverInput): VisitHandoverDocument {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const normalizedSourceLabel =
    stripBinaryAndBlobStrings(input.sourceLabel || 'Beispielfall') || 'Beispielfall';

  let photoEvidenceCount = 0;
  const awaitingIds = new Set(input.awaitingConfirmationItemIds ?? []);
  const pendingByItemId = new Map((input.pendingAnswers ?? []).map((p) => [p.itemId, p]));
  for (const p of pendingByItemId.values()) awaitingIds.add(p.itemId);

  const consentWithdrawn = Boolean(input.visit.recordingConsent?.signed?.withdrawnAt);
  const items: HandoverChecklistItem[] = input.items.map((item) => {
    const evidence: HandoverEvidence[] = [];
    for (const evId of item.evidenceIds) {
      const rawEv = input.evidenceMap[evId];
      if (!rawEv) continue;
      const mapped = mapEvidenceForHandover(rawEv, input.localFileNamesByUrl);
      if (mapped.type === 'photo') photoEvidenceCount += 1;
      if (mapped.type === 'transcript' && consentWithdrawn) mapped.consentWithdrawn = true;
      evidence.push(mapped);
    }

    // Signatures are never set automatically.
    if (isSignatureField(item) && !item.humanEdited) {
      const sigStatus: Status = item.status === 'missing' ? 'missing' : 'needs_human';
      return {
        id: item.id,
        label: stripBinaryAndBlobStrings(item.label),
        zoneId: item.zoneId,
        status: sigStatus,
        value: [],
        shortValue: 'Unterschrift manuell erforderlich',
        humanEdited: false,
        note:
          stripBinaryAndBlobStrings(item.note) ||
          'Unterschriften werden niemals automatisch gesetzt.',
        evidence: [],
      };
    }

    // A spoken answer that still waits for the consultant's OK is a proposal, not a fact.
    if (
      awaitingIds.has(item.id) &&
      item.status !== 'filled' &&
      !item.humanEdited &&
      !isSignatureField(item)
    ) {
      const pending = pendingByItemId.get(item.id);
      const pendingSubtitle =
        pending?.holdReason === 'implausible'
          ? `${stripBinaryAndBlobStrings(pending.answer)} · nachfragen`
          : 'Vorschlag · OK offen';
      return {
        id: item.id,
        label: stripBinaryAndBlobStrings(item.label),
        zoneId: item.zoneId,
        status: item.status,
        value: item.status === 'missing' ? [] : item.value.map(stripBinaryAndBlobStrings),
        shortValue: pendingSubtitle,
        humanEdited: false,
        note: 'Antwort aus dem Gespräch wartet auf Bestätigung durch den Berater und zählt noch nicht als belegt.',
        evidence,
      };
    }

    // Pre-checked items without verified audio transcript evidence MUST NOT count as filled (CONTRACT.md).
    if (
      (item.pendingAudioEvidenceState === 'pending' ||
        item.pendingAudioEvidenceState === 'missing_in_audio') &&
      !item.humanEdited &&
      evidence.length === 0
    ) {
      return {
        id: item.id,
        label: stripBinaryAndBlobStrings(item.label),
        zoneId: item.zoneId,
        status: 'missing',
        value: [],
        shortValue:
          item.pendingAudioEvidenceState === 'missing_in_audio'
            ? 'Beleg im Ton fehlt'
            : stripBinaryAndBlobStrings(item.shortValue) || 'Beleg im Ton fehlt',
        humanEdited: false,
        note:
          stripBinaryAndBlobStrings(item.note) ||
          'Vorab abgehakt, aber im Ton liegt kein verifizierter Beleg vor.',
        evidence: [],
      };
    }

    // Missing items remain strictly open with empty value (never auto-filled).
    if (item.status === 'missing') {
      return {
        id: item.id,
        label: stripBinaryAndBlobStrings(item.label),
        zoneId: item.zoneId,
        status: 'missing',
        value: [],
        shortValue: stripBinaryAndBlobStrings(item.shortValue) || 'Offen',
        humanEdited: Boolean(item.humanEdited),
        note: stripBinaryAndBlobStrings(item.note),
        evidence,
      };
    }

    const sanitizedValues = item.value.map(stripBinaryAndBlobStrings).filter((v) => v.length > 0);

    return {
      id: item.id,
      label: stripBinaryAndBlobStrings(item.label),
      zoneId: item.zoneId,
      status: item.status,
      value: sanitizedValues,
      shortValue: stripBinaryAndBlobStrings(item.shortValue),
      humanEdited: Boolean(item.humanEdited),
      note: stripBinaryAndBlobStrings(item.note),
      ...(item.photoProposal
        ? { photoProposal: stripBinaryAndBlobStrings(item.photoProposal) }
        : {}),
      ...(item.transcriptProposal
        ? { transcriptProposal: stripBinaryAndBlobStrings(item.transcriptProposal) }
        : {}),
      evidence,
    };
  });

  const openItems: HandoverOpenItem[] = items
    .filter((it): it is HandoverChecklistItem & { status: Exclude<Status, 'filled'> } => {
      return it.status !== 'filled';
    })
    .map((it) => ({
      id: it.id,
      label: it.label,
      status: it.status,
      shortValue: it.shortValue,
      note: it.note,
    }));

  const counts: VisitHandoverCounts = {
    total: items.length,
    filled: items.filter((it) => it.status === 'filled').length,
    missing: items.filter((it) => it.status === 'missing').length,
    needsHuman: items.filter((it) => it.status === 'needs_human').length,
    conflict: items.filter((it) => it.status === 'conflict').length,
    open: openItems.length,
    humanEdited: items.filter((it) => it.humanEdited).length,
  };

  const risks: HandoverRiskItem[] = input.risks.map((r) => ({
    id: r.id,
    relatedItemId: r.relatedItemId,
    severity: r.severity,
    title: stripBinaryAndBlobStrings(r.title),
    explanation: stripBinaryAndBlobStrings(r.explanation),
    costMinEur: r.costMinEur,
    costMaxEur: r.costMaxEur,
    normCode: stripBinaryAndBlobStrings(r.normCode),
    ...(r.normUrl && !r.normUrl.startsWith('blob:') && !r.normUrl.startsWith('data:')
      ? { normUrl: r.normUrl }
      : {}),
  }));

  const totalRiskMinEur = risks.reduce((sum, r) => sum + r.costMinEur, 0);
  const totalRiskMaxEur = risks.reduce((sum, r) => sum + r.costMaxEur, 0);

  const mediaNotice =
    photoEvidenceCount > 0
      ? `Mediendateien (Fotos, Audio, Video) sind nicht in dieser Datei eingebettet (${photoEvidenceCount} Fotoverweis${photoEvidenceCount === 1 ? '' : 'e'} als Slot- oder Dateireferenz dokumentiert; Originaldateien separat übergeben).`
      : 'Mediendateien (Fotos, Audio, Video) sind nicht in dieser Datei eingebettet.';

  return {
    schemaVersion: 'aphan-handover-v1',
    meta: {
      visitId: input.visit.id,
      customer: stripBinaryAndBlobStrings(input.visit.customerName),
      address: stripBinaryAndBlobStrings(input.visit.address),
      visitReason: cleanVisitReason(input.visit.visitReason),
      scopes: [...input.visit.scopes],
      generatedAt,
      sourceLabel: normalizedSourceLabel,
      dataOrigin: inferDataOrigin(normalizedSourceLabel),
      mediaEmbedded: false,
      mediaNotice,
      recordingConsent: mapRecordingConsent(input.visit.recordingConsent),
      signatureNotice:
        'Unterschriften werden niemals automatisch gesetzt und bleiben bis zur persönlichen Unterzeichnung offen.',
    },
    counts,
    totalRiskMinEur,
    totalRiskMaxEur,
    openItems,
    risks,
    items,
  };
}

function statusLabelDe(status: Status): string {
  switch (status) {
    case 'filled':
      return 'belegt';
    case 'missing':
      return 'offen';
    case 'needs_human':
      return 'Fachprüfung';
    case 'conflict':
      return 'Widerspruch';
  }
}

export function buildHandoverFileName(doc: VisitHandoverDocument): string {
  const customerSlug =
    doc.meta.customer
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'besuch';

  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(doc.meta.generatedAt);
  const dateSlug = dateMatch ? dateMatch[1] : new Date().toISOString().slice(0, 10);
  return `aphan-uebergabe-${customerSlug}-${dateSlug}.json`;
}

function recordingConsentSummaryLines(consent: HandoverRecordingConsent | null): string[] {
  const signed = consent?.signed ?? null;
  const lines: string[] = [];
  if (signed) {
    const names = signed.signers.map((s) => s.name).join(', ');
    lines.push(
      `Einwilligung zur Aufnahme: unterschrieben von ${names} am ${formatConsentDateTime(signed.signedAt)} (Fassung ${signed.textVersion}).`,
    );
    if (signed.withdrawnAt) {
      lines.push(`Einwilligung widerrufen am ${formatConsentDateTime(signed.withdrawnAt)}.`);
      lines.push(
        signed.voiceDataDeletedAt
          ? `Aufnahme und Mitschrift gelöscht am ${formatConsentDateTime(signed.voiceDataDeletedAt)}.`
          : 'Mitschrift und Antworten aus dem Gespräch sind als „Einwilligung widerrufen“ markiert und sollen entfernt werden.',
      );
    }
  }
  if (!consent) {
    lines.push('Tonaufnahme: keine.');
  } else if (consent.mode === 'solo_notes') {
    lines.push('Tonaufnahme: nur eigene Notizen des Beraters aufgenommen.');
  } else if (signed) {
    lines.push('Tonaufnahme: Gespräch mit unterschriebener Einwilligung aufgenommen.');
  } else {
    lines.push('Tonaufnahme: keine unterschriebene Einwilligung vorhanden.');
  }
  return lines;
}

export function buildHandoverSummaryText(doc: VisitHandoverDocument): string {
  const { meta, counts } = doc;
  const lines: string[] = [
    `APHAN Übergabe · ${meta.customer}`,
    `${meta.address} · ${meta.visitReason}`,
    `Quelle: ${meta.sourceLabel}`,
    `Stand: ${counts.filled} belegt · ${counts.missing} offen · ${counts.needsHuman} Fachprüfung · ${counts.conflict} Widerspruch`,
    `Menschlich bestätigt: ${counts.humanEdited} ${counts.humanEdited === 1 ? 'Angabe' : 'Angaben'}`,
  ];

  if (doc.risks.length > 0) {
    lines.push('');
    lines.push(
      `Kalkulationsrisiken (${formatEurRange(doc.totalRiskMinEur, doc.totalRiskMaxEur)}):`,
    );
    for (const risk of doc.risks) {
      lines.push(
        `- ${risk.title}: ${formatEurRange(risk.costMinEur, risk.costMaxEur)} (${risk.normCode})`,
      );
    }
  }

  lines.push('');
  if (doc.openItems.length > 0) {
    lines.push(`Offene Punkte (${doc.openItems.length}):`);
    for (const open of doc.openItems) {
      const detail = open.shortValue ? `: ${open.shortValue}` : '';
      lines.push(`- [${statusLabelDe(open.status)}] ${open.label}${detail}`);
    }
  } else {
    lines.push('Offene Punkte: keine');
  }

  const filledItems = doc.items.filter((it) => it.status === 'filled');
  if (filledItems.length > 0) {
    lines.push('');
    lines.push(`Belegte Angaben (${filledItems.length}):`);
    for (const item of filledItems) {
      const val = item.value.join(', ') || item.shortValue;
      const confirmed = item.humanEdited ? ' (bestätigt)' : '';
      lines.push(`- ${item.label}: ${val}${confirmed}`);
    }
  }

  lines.push('');
  lines.push(...recordingConsentSummaryLines(meta.recordingConsent));
  lines.push(`Hinweis: ${meta.mediaNotice}`);

  return lines.join('\n');
}

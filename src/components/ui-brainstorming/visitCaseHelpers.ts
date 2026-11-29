import { getGermanDisplayLabel, getGermanDisplayValue } from './nextQuestion.ts';
import {
  formatEurRange,
  type BrainstormChecklistItem,
  type BrainstormEvidence,
  type BrainstormRisk,
  type VisitScopeTag,
} from './brainstormingData.ts';

export type FieldAppointment = {
  id: string;
  customerName: string;
  address: string;
  visitReason: string;
  scopes: VisitScopeTag[];
  time: string;
  caseId?: string;
  featured?: boolean;
};

export type WeekDayOption = {
  id: string;
  weekdayShort: string;
  dayNumber: string;
  fullDateLabel: string;
  appointments: FieldAppointment[];
};

export const DEFAULT_APPOINTMENT: FieldAppointment = {
  id: 'appt-berger',
  time: '10:30',
  customerName: 'Frau Berger',
  address: 'Lindenstraße 12',
  visitReason: 'PV & Wärmepumpe · Widerspruch prüfen',
  scopes: ['solar', 'heatpump'],
  caseId: 'TC-04-hot-water-conflict',
  featured: true,
};

export const WEEK_DAYS: WeekDayOption[] = [
  {
    id: 'mo-23',
    weekdayShort: 'Mo',
    dayNumber: '23',
    fullDateLabel: 'Montag, 23. November',
    appointments: [],
  },
  {
    id: 'di-24',
    weekdayShort: 'Di',
    dayNumber: '24',
    fullDateLabel: 'Dienstag, 24. November',
    appointments: [],
  },
  {
    id: 'mi-25',
    weekdayShort: 'Mi',
    dayNumber: '25',
    fullDateLabel: 'Mittwoch, 25. November',
    appointments: [],
  },
  {
    id: 'do-26',
    weekdayShort: 'Do',
    dayNumber: '26',
    fullDateLabel: 'Donnerstag, 26. November',
    appointments: [],
  },
  {
    id: 'fr-27',
    weekdayShort: 'Fr',
    dayNumber: '27',
    fullDateLabel: 'Freitag, 27. November',
    appointments: [],
  },
  {
    id: 'sa-28',
    weekdayShort: 'Sa',
    dayNumber: '28',
    fullDateLabel: 'Samstag, 28. November',
    appointments: [
      DEFAULT_APPOINTMENT,
      {
        id: 'appt-weber',
        time: '13:00',
        customerName: 'Herr Weber',
        address: 'Gartenweg 8',
        visitReason: 'PV, WP & Wallbox · Zählerschrank',
        scopes: ['solar', 'heatpump'],
        caseId: 'TC-03-old-meter-cabinet',
      },
    ],
  },
  {
    id: 'so-29',
    weekdayShort: 'So',
    dayNumber: '29',
    fullDateLabel: 'Sonntag, 29. November',
    appointments: [],
  },
];

export const DEFAULT_DAY_ID = 'sa-28';

/** Splits "PV & Wärmepumpe · Widerspruch prüfen" into the visit type and its status chip. */
export function splitVisitReason(visitReason: string): { kind: string; status?: string } {
  const separatorIndex = visitReason.lastIndexOf(' · ');
  if (separatorIndex === -1) return { kind: visitReason };
  return {
    kind: visitReason.slice(0, separatorIndex),
    status: visitReason.slice(separatorIndex + 3),
  };
}

const DEMO_PHOTO_SLOT_IDS = new Set([
  'hak-photo',
  'outdoor-location',
  'nameplate',
  'meter-cabinet',
  'roof-main',
  'roof-garage',
]);

export function isSignatureItem(item: BrainstormChecklistItem): boolean {
  if (item.itemType === 'Signature') return true;
  const s = `${item.id} ${item.label}`.toLowerCase();
  return s.includes('signature') || s.includes('unterschrift');
}

/**
 * Who signs and why, in plain German. Reonic's own checklists name the fields in English
 * ("Consultant's signature", "Signature"), which says neither.
 */
export function getSignatureCopy(item: Pick<BrainstormChecklistItem, 'id' | 'label'>): {
  title: string;
  purpose: string;
} {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (s.includes('consultant') || s.includes('berater')) {
    return {
      title: 'Unterschrift Berater',
      purpose: 'Bestätigt, dass die Angaben vor Ort aufgenommen wurden.',
    };
  }
  return {
    title: 'Unterschrift Kunde',
    purpose: 'Kunde bestätigt die Begehung und die aufgenommenen Angaben.',
  };
}

/**
 * Display labels for a whole checklist. Reonic's checklists ask for one signature per protocol
 * part (e.g. four consultant signatures), so repeated signature titles get "1 von 4".
 */
export function buildItemDisplayLabels(items: BrainstormChecklistItem[]): Map<string, string> {
  const labels = new Map<string, string>();
  const signatureGroups = new Map<string, string[]>();
  for (const item of items) {
    const label = getItemDisplayLabel(item);
    labels.set(item.id, label);
    if (isSignatureItem(item)) {
      signatureGroups.set(label, [...(signatureGroups.get(label) ?? []), item.id]);
    }
  }
  for (const [label, ids] of signatureGroups) {
    if (ids.length < 2) continue;
    ids.forEach((id, index) => labels.set(id, `${label} · ${index + 1} von ${ids.length}`));
  }
  return labels;
}

/** Label shown in lists and cards: signatures get their German who-signs title. */
export function getItemDisplayLabel(item: BrainstormChecklistItem): string {
  return isSignatureItem(item) ? getSignatureCopy(item).title : getGermanDisplayLabel(item);
}

export function isPhotoChecklistItem(item: BrainstormChecklistItem): boolean {
  if (isSignatureItem(item)) return false;
  if (item.itemType === 'Image') return true;
  if (item.itemType) return false;
  if (DEMO_PHOTO_SLOT_IDS.has(item.id)) return true;
  const s = `${item.id} ${item.label}`.toLowerCase();
  return (
    s.startsWith('photo_') ||
    s.startsWith('photos_') ||
    /\bphotos?\b/.test(s) ||
    /\bfotos?\b/.test(s) ||
    s.includes('scaffolding area') ||
    s.includes('wall penetration') ||
    s.includes('location of the new heat pump') ||
    s.includes('heat pump location outdoors')
  );
}

function isRawImageFilename(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed || trimmed.includes(' ')) return false;
  return /\.(jpe?g|png|webp|heic)$/i.test(trimmed) || /^\d{2}_[a-z0-9_]+…$/i.test(trimmed);
}

function formatPhotoValueFallback(item: BrainstormChecklistItem, rawVal: string): string {
  if (item.value.length > 1 && item.value.every(isRawImageFilename)) {
    return `${item.value.length} Fotos vorhanden · öffnen`;
  }
  if (
    (item.value.length === 1 && isRawImageFilename(item.value[0])) ||
    isRawImageFilename(rawVal)
  ) {
    return 'Foto vorhanden · öffnen';
  }
  return rawVal;
}

export function getChecklistRowSubtitle(
  item: BrainstormChecklistItem,
  risk?: BrainstormRisk,
  pendingAnswer?: { answer: string; holdReason?: string },
): string {
  if (pendingAnswer) {
    if (pendingAnswer.holdReason === 'implausible') {
      return `${pendingAnswer.answer} · nachfragen`;
    }
    // A vague or risky spoken answer is only a proposal until the consultant taps OK.
    return pendingAnswer.holdReason === 'hedged' || pendingAnswer.holdReason === 'sensitive'
      ? `Vorschlag · ${pendingAnswer.answer} · OK offen`
      : `${pendingAnswer.answer} · OK offen`;
  }
  if (item.status !== 'filled' && item.pendingAudioEvidenceState === 'pending') {
    return 'Im Gespräch geklärt · Beleg folgt';
  }
  if (item.status !== 'filled' && item.pendingAudioEvidenceState === 'missing_in_audio') {
    return 'Beleg im Ton fehlt';
  }
  if (isSignatureItem(item) && item.status !== 'filled') {
    return 'Unterschrift manuell erforderlich';
  }
  const hasCostRisk = Boolean(risk && risk.costMaxEur > 0);
  if (item.status === 'conflict') {
    return hasCostRisk && risk
      ? `Widerspruch · ${formatEurRange(risk.costMinEur, risk.costMaxEur)}`
      : 'Widerspruch · Foto vs. Gespräch';
  }
  if (item.status === 'missing') {
    const base = isPhotoChecklistItem(item) ? 'Foto fehlt' : 'Angabe fehlt';
    return hasCostRisk && risk
      ? `${base} · ${formatEurRange(risk.costMinEur, risk.costMaxEur)}`
      : base;
  }
  const rawVal = getGermanDisplayValue(item.shortValue || item.value.join(', '));
  const cleanVal = formatPhotoValueFallback(item, rawVal);
  if (item.status === 'needs_human') {
    return hasCostRisk && risk
      ? `${formatEurRange(risk.costMinEur, risk.costMaxEur)} · prüfen`
      : cleanVal || 'Manuell prüfen';
  }
  if (hasCostRisk && risk) {
    const val = cleanVal || 'Belegt';
    // Proven answer with extra cost: say what to do with the amount, or that it is settled.
    return item.humanEdited
      ? `${val} · ${formatEurRange(risk.costMinEur, risk.costMaxEur)} eingeplant`
      : `${val} · ${formatEurRange(risk.costMinEur, risk.costMaxEur)} einplanen`;
  }
  return cleanVal || 'Belegt';
}

/** One short word or two for the detail card head, so it never wraps on a phone. */
export function getDetailStatusEyebrow(
  item: BrainstormChecklistItem,
  hasPendingAnswer = false,
  pendingHoldReason?: string,
): string {
  if (hasPendingAnswer) {
    return pendingHoldReason === 'implausible' ? 'Nachfragen' : 'Wartet auf OK';
  }
  if (item.status === 'conflict') return 'Widerspruch';
  if (isSignatureItem(item) && item.status !== 'filled') return 'Unterschrift';
  if (item.status === 'needs_human') return 'Fachprüfung';
  if (item.status === 'missing' && item.pendingAudioEvidenceState === 'pending') {
    return 'Im Gespräch geklärt · Beleg folgt';
  }
  if (item.status === 'missing' && item.pendingAudioEvidenceState === 'missing_in_audio') {
    return 'Beleg im Ton fehlt';
  }
  if (item.status === 'missing') return isPhotoChecklistItem(item) ? 'Foto fehlt' : 'Offen';
  return item.humanEdited ? 'Bestätigt' : 'Belegt';
}

/**
 * Standard sentences the pipeline writes on every agreeing field. The evidence tabs and the value
 * box already say the same, so the detail card leaves them out. Demo markers and real observations
 * stay visible.
 */
const GENERIC_FILLED_NOTE_PATTERNS: RegExp[] = [
  /^Übereinstimmend durch Foto und Gespräch belegt\.?$/,
  /^\d+ geprüfte Aufnahme\(n\) zugeordnet\.?$/,
  /^Belegt durch wörtliches Zitat\b/,
];

export function shouldShowDetailNote(item: BrainstormChecklistItem): boolean {
  const note = item.note?.trim();
  if (!note) return false;
  // An empty open point needs no extra sentence: the eyebrow already says what is missing.
  // A `✓` pre-check keeps its note, because it carries the recording time of the tap.
  if (
    item.status === 'missing' &&
    item.evidenceIds.length === 0 &&
    !item.pendingAudioEvidenceState
  ) {
    return false;
  }
  if (item.status === 'filled' && !item.humanEdited) {
    return !GENERIC_FILLED_NOTE_PATTERNS.some((pattern) => pattern.test(note));
  }
  return true;
}

export function getEmptyStageCopy(item: BrainstormChecklistItem): {
  kind: 'signature' | 'photo' | 'field';
  title: string;
  description: string;
} {
  if (isSignatureItem(item)) {
    return {
      kind: 'signature',
      title: 'Unterschrift manuell erforderlich',
      description: 'Signaturen werden niemals automatisch von der KI gesetzt.',
    };
  }
  if (isPhotoChecklistItem(item)) {
    return {
      kind: 'photo',
      title: 'Noch kein Foto',
      description: 'Ohne Beleg wird nichts geschätzt.',
    };
  }
  return {
    kind: 'field',
    title: 'Noch kein Beleg',
    description: 'Ohne Foto- oder Gesprächsquelle bleibt dieses Feld offen.',
  };
}

export function getAppointmentOpenCount(
  items: BrainstormChecklistItem[],
  scopes: VisitScopeTag[],
  risks?: BrainstormRisk[],
): number {
  const effectiveScopes: VisitScopeTag[] = scopes.length > 0 ? scopes : ['solar', 'heatpump'];
  const scoped = items.filter((item) => item.scopes.some((s) => effectiveScopes.includes(s)));
  const relevant = scoped.length > 0 ? scoped : items;
  const riskIds = risks
    ? new Set(risks.filter((r) => r.costMaxEur > 0).map((r) => r.relatedItemId))
    : null;
  return relevant.filter(
    (item) =>
      item.status !== 'filled' || (riskIds !== null && riskIds.has(item.id) && !item.humanEdited),
  ).length;
}

export function pickInitialSelectedItem(
  items: BrainstormChecklistItem[],
  risks: BrainstormRisk[],
  scopes: VisitScopeTag[],
): BrainstormChecklistItem | undefined {
  const effectiveScopes: VisitScopeTag[] = scopes.length > 0 ? scopes : ['solar', 'heatpump'];
  const scoped = items.filter((item) => item.scopes.some((s) => effectiveScopes.includes(s)));
  const pool = scoped.length > 0 ? scoped : items;
  if (pool.length === 0) return undefined;

  const conflictItem = pool.find((item) => item.status === 'conflict');
  if (conflictItem) return conflictItem;

  const highRiskIds = new Set(
    risks.filter((r) => r.severity === 'high').map((r) => r.relatedItemId),
  );
  const highRiskItem = pool.find((item) => highRiskIds.has(item.id));
  if (highRiskItem) return highRiskItem;

  const anyRiskIds = new Set(risks.map((r) => r.relatedItemId));
  const riskItem = pool.find((item) => anyRiskIds.has(item.id));
  if (riskItem) return riskItem;

  const photoBacked = pool.find((item) => item.evidenceIds.length > 0);
  if (photoBacked) return photoBacked;

  return pool[0];
}

export type ResolvedConflictSources = {
  /** Short meta line shown on the card, e.g. "Foto". Never a raw file name. */
  photoSourceLabel: string;
  /** Original file name of the photo evidence, kept for traceability (tooltip), not shown as text. */
  photoFileName?: string;
  photoValue: string;
  /** Only a short German observation that adds context beyond the value. */
  photoDetail?: string;
  /** Short meta line shown on the card, e.g. "Gespräch · 01:59". */
  transcriptSourceLabel: string;
  transcriptValue: string;
  /** Only a German quote that adds context beyond the value; English raw excerpts are hidden. */
  transcriptDetail?: string;
};

function cleanPhotoTitle(ev: BrainstormEvidence): { fileLabel: string; observation?: string } {
  const raw = ev.title || ev.slotLabel;
  const sepMatch = raw.match(/\s+—\s+|:\s+/);
  if (sepMatch && sepMatch.index !== undefined && sepMatch.index > 0) {
    return {
      fileLabel: raw.slice(0, sepMatch.index).trim(),
      observation: raw.slice(sepMatch.index + sepMatch[0].length).trim() || undefined,
    };
  }
  return { fileLabel: ev.slotLabel || raw, observation: ev.boxLabel };
}

/*
 * Function words and domain nouns that only occur in English model output or
 * English transcripts. German product text must not show these raw strings, and
 * we may not translate a quote ourselves (no invented citations), so we hide it.
 */
const ENGLISH_MARKERS = new Set([
  'the',
  'and',
  'with',
  'beside',
  'of',
  'is',
  'are',
  'we',
  'our',
  'have',
  'has',
  'there',
  'this',
  'that',
  'it',
  'its',
  'next',
  'to',
  'for',
  'from',
  'at',
  'on',
  'under',
  'behind',
  'showing',
  'present',
  'visible',
  'water',
  'heater',
  'tank',
  'boiler',
  'storage',
  'hot',
  'cylinder',
  'cylindrical',
  'freestanding',
  'instantaneous',
  'wall',
  'hung',
  'mounted',
  'room',
  'overview',
  'meter',
  'cabinet',
  'roof',
  'tiles',
  'close',
  'view',
  'domestic',
  'heating',
  'system',
]);

function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-zäöüß]+/g) ?? [];
  if (words.length === 0) return false;
  if (/[äöüß]/.test(text.toLowerCase())) return false;
  const hits = words.filter((w) => ENGLISH_MARKERS.has(w)).length;
  return hits > 0 && hits / words.length >= 0.3;
}

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[„“”"'‚‘’«»()[\].,;:!?…·\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns the detail only when it is German and tells the planner something the
 * value does not already say. Otherwise the card stays quiet.
 */
export function conflictDetailWorthShowing(
  detail: string | undefined,
  value: string,
  maxLength = 140,
): string | undefined {
  const trimmed = detail?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) return undefined;
  if (looksEnglish(trimmed)) return undefined;
  const a = normalizeForCompare(trimmed);
  const b = normalizeForCompare(value);
  if (!a) return undefined;
  // A detail that merely restates the value (plus a word or two) adds nothing.
  const restatesValue = a === b || ((a.includes(b) || b.includes(a)) && a.length <= b.length + 12);
  return restatesValue ? undefined : trimmed;
}

export function resolveConflictSources(
  item: BrainstormChecklistItem,
  evidenceMap: Record<string, BrainstormEvidence>,
): ResolvedConflictSources {
  const evidences = item.evidenceIds
    .map((id) => evidenceMap[id])
    .filter((ev): ev is BrainstormEvidence => Boolean(ev));
  const photoEv = evidences.find((ev) => ev.type === 'photo');
  const transcriptEvidences = evidences.filter((ev) => ev.type === 'transcript');
  const proposalNeedle = (item.transcriptProposal || '').trim().toLowerCase();
  const transcriptEv =
    (proposalNeedle
      ? transcriptEvidences.find(
          (ev) =>
            (ev.excerpt || '').toLowerCase().includes(proposalNeedle) ||
            (ev.title || '').toLowerCase().includes(proposalNeedle),
        )
      : undefined) ??
    transcriptEvidences.find((ev) => ev.id.startsWith('ev-live-seg-')) ??
    transcriptEvidences[0];

  const photoMeta = photoEv ? cleanPhotoTitle(photoEv) : undefined;
  const transcriptTime = transcriptEv
    ? (transcriptEv.timestamp ?? transcriptEv.slotLabel.replace(/^Ton\s*·?\s*/i, '')).trim()
    : '';

  const photoValue = item.photoProposal || item.value[0] || 'Fotobefund';
  const transcriptValue = item.transcriptProposal || item.value[1] || 'Gesprächsaussage';

  return {
    photoSourceLabel: 'Foto',
    photoFileName: photoMeta?.fileLabel,
    photoValue,
    photoDetail: conflictDetailWorthShowing(photoMeta?.observation, photoValue, 90),
    transcriptSourceLabel: transcriptTime ? `Gespräch · ${transcriptTime}` : 'Gespräch',
    transcriptValue,
    transcriptDetail: conflictDetailWorthShowing(transcriptEv?.excerpt, transcriptValue),
  };
}

const PHOTO_TOPIC_TRANSLATIONS: [RegExp, string][] = [
  [
    /hp[\s_-]*outdoor|heat[\s_-]*pump[\s_-]*(?:base|location|outdoor)|narrow[\s_-]*passage/i,
    'Aufstellort Außen',
  ],
  [/gas[\s_-]*boiler.*tank|hot[\s_-]*water[\s_-]*tank|storage[\s_-]*tank/i, 'Heizung & Speicher'],
  [/heating|oil[\s_-]*boiler|pellet|heat[\s_-]*source/i, 'Heizungsanlage'],
  [/nameplate|type[\s_-]*plate/i, 'Typenschild'],
  [/service[\s_-]*connection|hak\b/i, 'Hausanschluss (HAK)'],
  [/meter[\s_-]*(?:cabinet|main|subpanel)|diazed|hager|ehz/i, 'Zählerschrank'],
  [/roof[\s_-]*tile|closeup.*tile/i, 'Dachziegel'],
  [/scaffolding/i, 'Gerüstfläche'],
  [/solar[\s_-]*thermal|collector|balcony[\s_-]*pv/i, 'Dach & PV'],
  [/roof|annex|corrugated/i, 'Dachansicht'],
  [/wall[\s_-]*penetration/i, 'Wanddurchführung'],
  [/radiator|underfloor/i, 'Heizfläche'],
  [/cellar|basement|door|stairs/i, 'Kellerzugang'],
  [/house|building|front|facade/i, 'Gebäudeansicht'],
];

function inferPhotoQualityHint(raw: string): 'dark' | 'blur' | 'both' {
  const lower = raw.toLowerCase();
  const hasDark =
    lower.includes('too_dark') || lower.includes('zu dunkel') || lower.includes('dark');
  const hasBlur =
    lower.includes('blurry') || lower.includes('unscharf') || lower.includes('verwackelt');
  if (hasDark && !hasBlur) return 'dark';
  if (hasBlur && !hasDark) return 'blur';
  return 'both';
}

function normalizeGermanAsciiUmlauts(text: string): string {
  return text
    .replace(/([Ff])laeche/g, '$1läche')
    .replace(/([Zz])aehler/g, '$1ähler')
    .replace(/([Ww])aerme/g, '$1ärme')
    .replace(/([Gg])ebaeude/g, '$1ebäude')
    .replace(/([Gg])eruest/g, '$1erüst')
    .replace(/([Pp])ruef/g, '$1rüf')
    .replace(/([Gg])roesse/g, '$1röße')
    .replace(/([Uu])eber(?!gangs)/g, (_, c: string) => (c === 'U' ? 'Über' : 'über'));
}

function stripRawFileNames(text: string): string {
  return text
    .replace(/\s*\([^()]*\.(?:jpe?g|png|webp|heic)\)/gi, '')
    .replace(/\b\d{2}_[a-z0-9_.-]+\.(?:jpe?g|png|webp|heic)\b/gi, 'Foto')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizeUiPipelineNote(note: string): string {
  const trimmed = note.trim();
  if (!trimmed) return '';
  const qualityCaptureMatch =
    trimmed.match(/^Aufnahme\s*\(([^)]*)\)\s*unscharf oder zu dunkel/i) ??
    trimmed.match(/^Qualitätswarnung bei\s+([^:]+):/i);
  if (qualityCaptureMatch) {
    const fileKind = inferPhotoQualityHint(qualityCaptureMatch[1] ?? '');
    const kind = fileKind !== 'both' ? fileKind : inferPhotoQualityHint(trimmed);
    if (kind === 'dark') return 'Foto zu dunkel. Bitte neu aufnehmen.';
    if (kind === 'blur') return 'Foto unscharf. Bitte neu aufnehmen.';
    return 'Foto unscharf oder zu dunkel. Bitte neu aufnehmen.';
  }
  const triageMatch = trimmed.match(/^Aufnahme vom Zählerschrank\s*\(([^)]*)\)\s*unscharf/i);
  if (triageMatch) {
    const fileKind = inferPhotoQualityHint(triageMatch[1] ?? '');
    const kind = fileKind !== 'both' ? fileKind : inferPhotoQualityHint(trimmed);
    return kind === 'dark'
      ? 'Foto zu dunkel. Kein Wert geraten.'
      : 'Foto unscharf. Kein Wert geraten.';
  }
  const photoConflictMatch = trimmed.match(
    /^Widerspruch zwischen Fotos:\s*„[^“]*\.(?:jpe?g|png|webp)“\s*zeigt\s*(„[^“]+“),\s*während\s*„[^“]*\.(?:jpe?g|png|webp)“\s*(„[^“]+“)\s*zeigt\.?\s*(.*)$/i,
  );
  if (photoConflictMatch) {
    const tail = photoConflictMatch[3]?.trim();
    return `Widerspruch zwischen zwei Fotos (${photoConflictMatch[1]} vs. ${photoConflictMatch[2]}).${tail ? ` ${tail}` : ''}`;
  }
  return stripRawFileNames(trimmed);
}

export function sanitizeUiRiskTitle(title: string): string {
  const trimmed = title.trim();
  const poorPhotoMatch = trimmed.match(
    /^Fotoqualität unzureichend\s*\(([^)]*)\):\s*keine Werte geraten$/i,
  );
  if (poorPhotoMatch) {
    const kind = inferPhotoQualityHint(poorPhotoMatch[1] ?? '');
    if (kind === 'dark') return 'Foto zu dunkel: Neuaufnahme nötig';
    if (kind === 'blur') return 'Foto unscharf: Neuaufnahme nötig';
    return 'Foto nicht lesbar: Neuaufnahme nötig';
  }
  return stripRawFileNames(trimmed);
}

export function sanitizeUiRiskExplanation(explanation: string): string {
  return stripRawFileNames(
    explanation
      .replace(
        /Betroffene Felder auf needs_human\/missing gesetzt;/gi,
        'Es wurden keine Werte geraten;',
      )
      .replace(/\bneeds_human\/missing\b/gi, 'offen'),
  );
}

export function localizePhotoObservation(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^Ganzes Bild\s*·\s*/i, '').trim();
  if (!cleaned) return undefined;
  const lower = cleaned.toLowerCase();
  if (
    lower.includes('qualitätsprüfung fehlgeschlagen') ||
    lower.includes('nicht lesbar') ||
    lower.includes('zu unscharf zum ablesen') ||
    /\((?:blurry|too_dark|closed_cover|obstructed)/.test(lower)
  ) {
    const kind = inferPhotoQualityHint(cleaned);
    if (kind === 'dark') return 'Foto zu dunkel · bitte neu aufnehmen';
    if (kind === 'blur') return 'Foto unscharf · bitte neu aufnehmen';
    return 'Foto unscharf oder zu dunkel · bitte neu aufnehmen';
  }
  if (isRawImageFilename(cleaned)) {
    return 'Originalaufnahme';
  }
  if (lower.includes('heat pump base') && lower.includes('narrow')) {
    return 'Aufstellort im engen Durchgang zum Nachbarn (< 5 m)';
  }
  if (lower.includes('heat pump') && lower.includes('outdoor')) {
    return 'Geplanter Aufstellort im Außenbereich';
  }
  if (lower.includes('storage tank') || (lower.includes('boiler') && lower.includes('tank'))) {
    return 'Heizkessel mit Warmwasserspeicher';
  }
  if (lower.includes('nameplate')) {
    return 'Typenschild Wärmeerzeuger';
  }
  if (lower.includes('service connection') || lower.includes('sealed hak')) {
    return 'Hausanschlusskasten (verplombt)';
  }
  if (lower.includes('diazed') || lower.includes('old meter')) {
    return 'Zählerschrank (Schraubsicherungen)';
  }
  if (lower.includes('meter cabinet')) {
    return 'Zählerschrank-Übersicht';
  }
  if (lower.includes('corrugated') || lower.includes('asbestos')) {
    return 'Wellplatten auf Nebendach (Prüfung)';
  }
  if (lower.includes('roof tile') || lower.includes('frankfurt') || lower.includes('pantile')) {
    return 'Dacheindeckung / Ziegelprofil';
  }
  if (lower.includes('scaffolding')) {
    return 'Zugang & Gerüststellfläche';
  }
  return normalizeGermanAsciiUmlauts(stripRawFileNames(cleaned));
}

export function formatEvidencePillLabel(ev: BrainstormEvidence): string {
  if (ev.type === 'transcript') {
    const time = ev.timestamp || ev.slotLabel.replace(/^Ton\s*·?\s*/i, '');
    return `Ton ${time}`;
  }
  const slotMatch = ev.slotLabel.match(/^Foto\s*(\d+)/i);
  const photoNum = slotMatch ? `Foto ${slotMatch[1]}` : 'Foto';
  const rawName = (ev.title.split(/\s+—\s+|:\s+/)[0] ?? '')
    .trim()
    .replace(/\.(jpe?g|png|webp)$/i, '');
  const shortName = rawName.replace(/^\d+_/, '').replace(/_/g, ' ').trim();
  if (!shortName) return photoNum;
  for (const [pattern, germanLabel] of PHOTO_TOPIC_TRANSLATIONS) {
    if (pattern.test(shortName) || pattern.test(ev.title)) {
      return `${photoNum} · ${germanLabel}`;
    }
  }
  if (looksEnglish(shortName)) return photoNum;
  const compact = shortName.length > 18 ? `${shortName.slice(0, 17)}…` : shortName;
  return `${photoNum} · ${compact}`;
}

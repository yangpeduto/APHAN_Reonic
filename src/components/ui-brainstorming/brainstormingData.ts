import type { ConflictingProposal, Status } from '../../domain';
import type { ConflictKind } from '../../pipeline/types';

export type BoundingBox2D = [ymin: number, xmin: number, ymax: number, xmax: number]; // 0..1000

export type ZoneId = 'dach' | 'keller' | 'wohnraum' | 'aussen';
export type VisitScopeTag = 'solar' | 'heatpump';

export type BrainstormZone = {
  id: ZoneId;
  title: string;
  subtitle: string;
  scopes: VisitScopeTag[];
};

export type BrainstormEvidence = {
  id: string;
  type: 'photo' | 'transcript';
  title: string;
  slotLabel: string;
  customImageUrl?: string;
  illustrationKind?: 'nameplate' | 'tank' | 'cabinet' | 'roof' | 'hak';
  box_2d?: BoundingBox2D;
  boxLabel?: string;
  boxTone?: 'ok' | 'warn' | 'conflict';
  timestamp?: string;
  speaker?: 'Kunde' | 'Berater (Solo-Notiz)' | 'Berater' | 'Gespräch';
  excerpt?: string;
  highlightPhrase?: string;
};

export type BrainstormRisk = {
  id: string;
  relatedItemId: string;
  severity: 'high' | 'medium';
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  normCode: string;
  normSnippet: string;
  normUrl?: string;
  normSource?: 'tavily-live' | 'curated-fallback';
};

export type BrainstormChecklistItem = {
  id: string;
  zoneId: ZoneId;
  scopes: VisitScopeTag[];
  itemType?: 'Radio' | 'Checkbox' | 'Freetext' | 'Image' | 'Signature';
  label: string;
  shortValue: string;
  value: string[];
  status: Status;
  evidenceIds: string[];
  photoProposal?: string;
  transcriptProposal?: string;
  conflictKind?: ConflictKind;
  conflictOptions?: string[];
  conflictingProposal?: ConflictingProposal;
  note: string;
  humanEdited: boolean;
  /**
   * Recording second at which the consultant ticked this question off on the card (`✓`)
   * before the spoken answer was processed ("Im Gespräch geklärt · Beleg folgt").
   */
  pendingAudioEvidenceAtSeconds?: number;
  /**
   * `pending`: waiting for the matching quote from the recording.
   * `missing_in_audio`: final check found no answer in the audio, so the point stays open.
   */
  pendingAudioEvidenceState?: 'pending' | 'missing_in_audio';
  auditReason?: string;
  required?: boolean;
  /**
   * Local proof of a hand-drawn signature (PNG data URL). Only ever set by human strokes in
   * `SignaturePad` via `applyHandSignature`; the AI pipeline never writes this field.
   */
  signatureDataUrl?: string;
  /** ISO timestamp of the hand-drawn signature. */
  signedAt?: string;
};

export type BrainstormEvalCase = {
  caseId: string;
  title: string;
  fieldsMatched: string;
  conflictsMatched: string;
  missingNoHallucination: string;
  knownLimit: string;
  passed: boolean;
};

export const BRAINSTORM_ZONES: BrainstormZone[] = [
  { id: 'dach', title: 'Dach', subtitle: 'Dachflächen, Ziegel & Gerüst', scopes: ['solar'] },
  {
    id: 'keller',
    title: 'Keller',
    subtitle: 'Zähler, HAK, Typenschild & Warmwasser',
    scopes: ['solar', 'heatpump'],
  },
  {
    id: 'wohnraum',
    title: 'Wohnraum',
    subtitle: 'Wärmeverteilung, Gebäude & Gespräch',
    scopes: ['solar', 'heatpump'],
  },
  {
    id: 'aussen',
    title: 'Außen',
    subtitle: 'Aufstellort Wärmepumpe',
    scopes: ['heatpump'],
  },
];

export const INITIAL_EVIDENCE: Record<string, BrainstormEvidence> = {
  'ev-audio-heat': {
    id: 'ev-audio-heat',
    type: 'transcript',
    title: 'Kundenaussage · Heizkörper im Bestand',
    slotLabel: 'Ton 00:18',
    timestamp: '00:18',
    speaker: 'Kunde',
    excerpt:
      '„Im ganzen Erd- und Obergeschoss hängen normale Plattenheizkörper, Fußbodenheizung haben wir nirgends.“',
    highlightPhrase: 'normale Plattenheizkörper',
  },
  'ev-photo-plate': {
    id: 'ev-photo-plate',
    type: 'photo',
    title: 'Typenschild Wärmeerzeuger (schematisches Beispiel)',
    slotLabel: 'Foto 02 · Typenschild',
    illustrationKind: 'nameplate',
    box_2d: [255, 135, 765, 675],
    boxLabel: 'Vitocal 200-A · Bj. 2022',
    boxTone: 'ok',
  },
  'ev-photo-tank': {
    id: 'ev-photo-tank',
    type: 'photo',
    title: 'Kellerfoto · 300-Liter-Warmwasserspeicher (schematisch)',
    slotLabel: 'Foto 05 · Speicher',
    illustrationKind: 'tank',
    box_2d: [145, 275, 855, 725],
    boxLabel: 'Warmwasserspeicher ~300 l angeschlossen',
    boxTone: 'conflict',
  },
  'ev-audio-dhw': {
    id: 'ev-audio-dhw',
    type: 'transcript',
    title: 'Kundenaussage · Warmwasser Küche/Bad',
    slotLabel: 'Ton 00:42',
    timestamp: '00:42',
    speaker: 'Kunde',
    excerpt:
      '„Unter der Spüle haben wir einen kleinen Durchlauferhitzer. Ob der große Kessel unten im Keller noch mitläuft, weiß ich ehrlich gesagt nicht.“',
    highlightPhrase: 'kleinen Durchlauferhitzer',
  },
  'ev-photo-cabinet': {
    id: 'ev-photo-cabinet',
    type: 'photo',
    title: 'Zählerschrank Keller · Schraubsicherungen (schematisch)',
    slotLabel: 'Foto 01 · Zählerschrank',
    illustrationKind: 'cabinet',
    box_2d: [510, 175, 825, 825],
    boxLabel: 'Diazed-Schraubsicherungen · kein ÜSS',
    boxTone: 'warn',
  },
  'ev-photo-roof': {
    id: 'ev-photo-roof',
    type: 'photo',
    title: 'Hauptdach & Garagenanbau (schematisch)',
    slotLabel: 'Foto 03 · Dachfläche',
    illustrationKind: 'roof',
    box_2d: [250, 560, 620, 910],
    boxLabel: 'Garagendach: Faserzement-Wellplatten prüfen',
    boxTone: 'warn',
  },
  'ev-photo-roof-tiles': {
    id: 'ev-photo-roof-tiles',
    type: 'photo',
    title: 'Hauptdach · Frankfurter Pfanne (schematisch)',
    slotLabel: 'Foto 04 · Dachziegel',
    illustrationKind: 'roof',
    box_2d: [180, 95, 610, 520],
    boxLabel: 'Betondachstein · Frankfurter Pfanne',
    boxTone: 'ok',
  },
  'ev-photo-hak': {
    id: 'ev-photo-hak',
    type: 'photo',
    title: 'Hausanschlusskasten · Nachreichung durch Kunden (schematisch)',
    slotLabel: 'Kundenfoto · HAK',
    illustrationKind: 'hak',
    box_2d: [220, 240, 790, 760],
    boxLabel: 'HAK verplombt · 63 A Aufdruck lesbar',
    boxTone: 'ok',
  },
};

export const INITIAL_ITEMS: BrainstormChecklistItem[] = [
  {
    id: 'hot-water',
    zoneId: 'keller',
    scopes: ['heatpump'],
    label: 'Warmwasser',
    shortValue: 'Foto & Aussage widersprüchlich',
    value: ['Warmwasserspeicher (Foto)', 'Durchlauferhitzer (Aussage)'],
    status: 'conflict',
    evidenceIds: ['ev-photo-tank', 'ev-audio-dhw'],
    photoProposal: 'Zentral über Warmwasserspeicher (300 l)',
    transcriptProposal: 'Dezentral über Durchlauferhitzer',
    note: 'Foto 05 zeigt isolierten Standspeicher mit Verrohrung; Kunde nennt Durchlauferhitzer bei 00:42.',
    humanEdited: false,
    required: true,
  },
  {
    id: 'hak-photo',
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    label: 'Hausanschlusskasten',
    shortValue: 'Foto fehlt',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: 'Für die Anmeldung beim Netzbetreiber nötig. Verplombte Abdeckung niemals öffnen, ein Übersichtsfoto genügt.',
    humanEdited: false,
    required: true,
  },
  {
    id: 'meter-cabinet',
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    label: 'Zählerschrank',
    shortValue: '1.500 bis 3.500 € · Fachprüfung',
    value: ['Austauschbedarf durch Elektrofachkraft prüfen'],
    status: 'needs_human',
    evidenceIds: ['ev-photo-cabinet'],
    note: 'Alte Diazed-Schraubsicherungen ohne sichtbaren SLS/ÜSS erkannt. Keine automatische Freigabe.',
    humanEdited: false,
    required: true,
  },
  {
    id: 'outdoor-location',
    zoneId: 'aussen',
    scopes: ['heatpump'],
    label: 'Aufstellort',
    shortValue: 'Foto fehlt',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: 'Noch kein Foto von Wandabstand, Kellerlichtschacht und Nachbargrenze vorhanden.',
    humanEdited: false,
    required: true,
  },
  {
    id: 'heat-distribution',
    zoneId: 'wohnraum',
    scopes: ['heatpump'],
    label: 'Wärmeverteilung',
    shortValue: 'Heizkörper',
    value: ['Heizkörper'],
    status: 'filled',
    evidenceIds: ['ev-audio-heat'],
    note: 'Wörtliches Zitat im Gespräch bei 00:18 verifiziert.',
    humanEdited: false,
  },
  {
    id: 'nameplate',
    zoneId: 'keller',
    scopes: ['heatpump'],
    label: 'Typenschild',
    shortValue: 'Vitocal 200-A · Bj. 2022',
    value: ['Viessmann Vitocal 200-A (Bj. 2022)'],
    status: 'filled',
    evidenceIds: ['ev-photo-plate'],
    note: 'Typenschild scharf lesbar, Rahmen auf Modell-, Serien- und Baujahrblock gesetzt.',
    humanEdited: false,
  },
  {
    id: 'roof-main',
    zoneId: 'dach',
    scopes: ['solar'],
    label: 'Dacheindeckung Hauptdach',
    shortValue: 'Frankfurter Pfanne',
    value: ['Frankfurter Pfanne (Betondachstein)'],
    status: 'filled',
    evidenceIds: ['ev-photo-roof-tiles'],
    note: 'Ziegelprofil auf Foto 04 eindeutig erkennbar.',
    humanEdited: false,
  },
  {
    id: 'roof-garage',
    zoneId: 'dach',
    scopes: ['solar'],
    label: 'Nebendach Garage (PV-Erweiterung)',
    shortValue: 'Wellplatten · Asbestfreigabe prüfen',
    value: ['Vor Belegung Schadstofffreiheit prüfen'],
    status: 'needs_human',
    evidenceIds: ['ev-photo-roof'],
    note: 'Graue Faserzement-Wellplatten auf Anbau sichtbar: Baujahr vor 1993 vor Ort abklären.',
    humanEdited: false,
  },
];

export const INITIAL_RISKS: BrainstormRisk[] = [
  {
    id: 'risk-cabinet',
    relatedItemId: 'meter-cabinet',
    severity: 'high',
    title: 'Zählerschrank erneuern oder nachrüsten',
    explanation:
      'Schraubsicherungen auf schwarzer Tafel ohne SLS & Überspannungsschutz führen bei PV/WP-Inbetriebnahme zum Baustopp.',
    costMinEur: 1500,
    costMaxEur: 3500,
    normCode: 'VDE-AR-N 4100 / DIN VDE 0100-443',
    normSnippet:
      'Bei wesentlichen Nutzungsänderungen (PV-Erzeugungsanlage / Wärmepumpe) sind selektiver Hauptleitungsschutzschalter (SLS) und Überspannungsschutz nachzurüsten.',
  },
  {
    id: 'risk-asbestos',
    relatedItemId: 'roof-garage',
    severity: 'high',
    title: 'Asbestverdacht Faserzement-Wellplatten (Garagendach)',
    explanation:
      'Montageverbot auf ungetesteten Wellplatten vor Baujahr 1993; Fachsanierung oder Verzicht auf Nebenfläche einplanen.',
    costMinEur: 1800,
    costMaxEur: 4200,
    normCode: 'TRGS 519 · GefStoffV Anhang II Nr. 1',
    normSnippet:
      'Überdeckungs- und Montagearbeiten an asbesthaltigen Faserzementdächern sind unzulässig; Baujahr bzw. Materialnachweis vor Angebotsfreigabe zwingend.',
  },
];

export const SYNTHETIC_EVAL_PREVIEW: BrainstormEvalCase[] = [
  {
    caseId: 'case-01',
    title: '01 · Einfamilienhaus komplett & konsistent',
    fieldsMatched: '8 / 8',
    conflictsMatched: '0 / 0',
    missingNoHallucination: '0 fehlen',
    knownLimit: 'Alle Quellen verifiziert',
    passed: true,
  },
  {
    caseId: 'case-02',
    title: '02 · Widerspruch Warmwasser (Foto ↔ Kunde)',
    fieldsMatched: '7 / 8',
    conflictsMatched: '1 / 1',
    missingNoHallucination: '1 / 1 leer belassen',
    knownLimit: 'Stille Reserveleitung optisch nicht prüfbar',
    passed: true,
  },
  {
    caseId: 'case-03',
    title: '03 · Verplombter HAK + dunkles Kellerfoto',
    fieldsMatched: '6 / 7',
    conflictsMatched: '0 / 0',
    missingNoHallucination: '2 / 2 leer belassen',
    knownLimit: 'Wert hinter Plombe bleibt zur Prüfung offen (kein Raten)',
    passed: true,
  },
];

export function formatEurRange(min: number, max: number): string {
  const fmt = new Intl.NumberFormat('de-DE');
  if (min === max) return `${fmt.format(min)} €`;
  if (min <= 0 && max > 0) return `bis ${fmt.format(max)} €`;
  return `${fmt.format(min)} bis ${fmt.format(max)} €`;
}

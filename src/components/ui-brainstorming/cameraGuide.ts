/**
 * What the guided camera asks for per checklist point: the caption, the requirement the live
 * check judges, and 2 to 3 element chips. The chips are sent with every live check
 * (`/api/live-frame`, `target.elements`), so the model judges exactly what the person sees.
 * Pure functions, no React, so tests can import them.
 */

import type { ExamplePhotoKey } from './detailManualAndExampleLogic';

export type FrameShape = 'plate' | 'tall' | 'wide';

export type CameraPartKind =
  'roof' | 'roof_tile' | 'hak' | 'meter' | 'heating' | 'outdoor' | 'nameplate' | 'generic';

export type CameraChip = {
  /** Chip text, max. 2 words. Also the element name the model returns. */
  name: string;
  /** What exactly counts as visible, for the model. Achievable on site, same tolerance as the AI. */
  check: string;
  /** Fail card line when this chip was not seen: reason · action. */
  missingLine: string;
};

export type CameraGuide = {
  kind: CameraPartKind;
  /** Short part name for the top chip and the pass card ("Dach Übersicht"). */
  short: string;
  /** Caption in the viewfinder (max. 4 words). */
  hint: string;
  /** Full expectation the live check judges a frame against. */
  requirement: string;
  frameShape: FrameShape;
  chips: CameraChip[];
  /** Fail line when the part is cut off and no chip says more. */
  croppedLine: string;
  /** Fail line when details are unreadable and no chip says more. */
  unreadableLine: string;
  /** Example photo for this shot ("so fotografieren"). */
  exampleKey?: ExamplePhotoKey;
  /** Which shot the live check judges (`target.shot`), when a part has more than one kind. */
  shot?: 'roof_overview' | 'roof_tile';
  /**
   * Several photos for one checklist point, in order. Set when a visit has only one roof
   * point: the camera then guides "Dach Übersicht" and "Ziegel nah" within it.
   */
  shots?: CameraGuide[];
};

type GuideDef = Omit<CameraGuide, 'kind' | 'shots'>;

const GUIDES: Record<CameraPartKind, GuideDef> = {
  nameplate: {
    short: 'Typenschild',
    frameShape: 'plate',
    hint: 'Nah ran, leicht schräg',
    requirement:
      'Typenschild als Hauptmotiv, Schrift lesbar; leicht schräg gegen Spiegelung ist gut, es muss nicht das ganze Foto füllen',
    exampleKey: 'nameplate',
    chips: [
      {
        name: 'Modell',
        check: 'Modellbezeichnung oder Typ lesbar',
        missingLine: 'Modell unlesbar · näher ran',
      },
      {
        name: 'Seriennummer',
        check: 'Seriennummer oder Fabriknummer lesbar',
        missingLine: 'Seriennummer unlesbar · näher ran',
      },
      {
        name: 'Baujahr',
        check:
          'Baujahr oder Herstelldatum lesbar; steht auf dem Schild keins, true sobald das ganze Schild lesbar ist',
        missingLine: 'Baujahr unlesbar · ganzes Schild zeigen',
      },
    ],
    croppedLine: 'Schild abgeschnitten · Schritt zurück',
    unreadableLine: 'Schrift unlesbar · näher ran',
  },
  hak: {
    short: 'Hausanschluss',
    frameShape: 'tall',
    hint: 'Geschlossen mit Plombe zeigen',
    requirement:
      'Geschlossener Kasten ganz im Bild, Deckel bleibt zu; Plombe zu sehen, Aufdruck mit Sicherungswert lesbar, falls einer drauf ist',
    exampleKey: 'hak',
    chips: [
      {
        name: 'Geschlossen',
        check: 'Kasten geschlossen und ganz im Bild, auch leicht schräg von unten',
        missingLine: 'Kasten abgeschnitten · Schritt zurück',
      },
      {
        name: 'Plombe',
        check: 'Plombe, Plombendraht oder Verschluss am Deckel zu sehen; klein reicht',
        missingLine: 'Plombe nicht sichtbar · näher ran',
      },
      {
        name: 'Aufdruck',
        check:
          'Aufdruck oder Schild mit dem Sicherungswert lesbar; hat der Kasten außen gar keins, true sobald der geschlossene Kasten ganz zu sehen ist',
        missingLine: 'Aufdruck unlesbar · näher ran',
      },
    ],
    croppedLine: 'Kasten abgeschnitten · Schritt zurück',
    unreadableLine: 'Aufdruck unlesbar · näher ran',
  },
  meter: {
    short: 'Zählerschrank',
    frameShape: 'tall',
    hint: 'Tür offen, von vorn',
    requirement:
      'Schranktür offen, Zählerfeld und Sicherungen von vorn oder leicht schräg; Beschriftung muss nicht lesbar sein',
    exampleKey: 'meter_cabinet',
    chips: [
      {
        name: 'Tür offen',
        check: 'Schranktür offen, Innenleben von vorn oder leicht schräg zu sehen',
        missingLine: 'Tür zu · Schranktür öffnen',
      },
      {
        name: 'Zähler',
        check: 'Mindestens ein Stromzähler zu sehen, Zählerstand muss nicht lesbar sein',
        missingLine: 'Zähler fehlt · Schritt zurück',
      },
      {
        name: 'Sicherungen',
        check: 'Reihe mit Sicherungen oder Sicherungsautomaten zu sehen, Aufdruck egal',
        missingLine: 'Sicherungen fehlen · Schritt zurück',
      },
    ],
    croppedLine: 'Schrank abgeschnitten · Schritt zurück',
    unreadableLine: 'Schrank unklar · näher ran',
  },
  outdoor: {
    short: 'Aufstellort',
    frameShape: 'wide',
    hint: 'Platz an der Wand zeigen',
    requirement:
      'Geplanter Platz am Boden direkt an der Hauswand, Richtung Nachbargrenze mit im Bild, auch nur am Rand',
    exampleKey: 'outdoor_location',
    chips: [
      {
        name: 'Stellfläche',
        check:
          'Bodenfläche für das Gerät direkt an der Hauswand (Rasen, Kies, Platten, Fundament oder Markierung)',
        missingLine: 'Stellfläche fehlt · Boden mit zeigen',
      },
      {
        name: 'Hauswand',
        check: 'Hauswand direkt neben dem Platz',
        missingLine: 'Hauswand fehlt · Schritt zurück',
      },
      {
        name: 'Nachbargrenze',
        check: 'Richtung Nachbargrenze: Zaun, Hecke, Mauer oder Nachbarhaus, auch nur am Bildrand',
        missingLine: 'Grenze fehlt · zum Nachbarn schwenken',
      },
    ],
    croppedLine: 'Platz abgeschnitten · Schritt zurück',
    unreadableLine: 'Platz unklar · Schritt zurück',
  },
  roof: {
    short: 'Dach Übersicht',
    frameShape: 'wide',
    hint: 'Von unten, viel Dach',
    requirement:
      'Dach von unten oder von der Straße, so viel Fläche wie sichtbar; eine Teilansicht von unten genügt',
    exampleKey: 'roof_overview',
    shot: 'roof_overview',
    chips: [
      {
        name: 'Dachfläche',
        check:
          'Dachfläche als Hauptmotiv zu sehen, auch nur teilweise oder schräg von unten; die ganze Fläche ist nicht nötig',
        missingLine: 'Kaum Dach im Bild · Handy höher halten',
      },
      {
        name: 'Dachfenster, Kamin',
        check:
          'Aufbauten auf dem sichtbaren Dach wie Dachfenster, Kamin oder Gauben; hat das sichtbare Dach keine, true sobald die Dachfläche zu sehen ist',
        missingLine: 'Aufbauten fehlen · weiter zurück gehen',
      },
    ],
    croppedLine: 'Kaum Dach im Bild · Handy höher halten',
    unreadableLine: 'Dach unklar · weiter zurück gehen',
  },
  roof_tile: {
    short: 'Ziegel nah',
    frameShape: 'plate',
    hint: 'Ziegel nah, Zoom erlaubt',
    requirement:
      'Nahaufnahme der Eindeckung mit erkennbarem Ziegelprofil; Zoom vom Boden, Blick aus dem Fenster, von der Leiter oder ein Ersatzziegel genügen',
    exampleKey: 'roof_tile',
    shot: 'roof_tile',
    chips: [
      {
        name: 'Ziegel nah',
        check:
          'Einzelne Ziegel oder Platten füllen einen großen Teil des Bildes; Zoom, Fenster, Leiter oder ein lose liegender Ersatzziegel zählen',
        missingLine: 'Ziegel zu weit weg · näher ran oder zoomen',
      },
      {
        name: 'Profil erkennbar',
        check: 'Form und Profil der Ziegel klar erkennbar (Welle, Falz, Biberschwanz, flach)',
        missingLine: 'Profil unklar · schärfer zoomen',
      },
    ],
    croppedLine: 'Ziegel zu weit weg · näher ran oder zoomen',
    unreadableLine: 'Profil unklar · schärfer zoomen',
  },
  heating: {
    short: 'Heizung',
    frameShape: 'tall',
    hint: 'Gerät mit Rohren zeigen',
    requirement:
      'Heizkessel oder Therme als Hauptmotiv mit Rohranschlüssen, vorhandener Speicher mit im Bild; im engen Raum darf ein Rand fehlen',
    exampleKey: 'heating_system',
    chips: [
      {
        name: 'Kessel',
        check:
          'Heizkessel oder Therme als Hauptmotiv, möglichst ganz; im engen Raum darf ein Rand fehlen',
        missingLine: 'Kessel abgeschnitten · Schritt zurück',
      },
      {
        name: 'Rohranschlüsse',
        check: 'Rohre oder Anschlüsse am Gerät zu sehen',
        missingLine: 'Rohre fehlen · Anschlüsse mit zeigen',
      },
    ],
    croppedLine: 'Kessel abgeschnitten · Schritt zurück',
    unreadableLine: 'Gerät unklar · näher ran',
  },
  generic: {
    short: '',
    frameShape: 'plate',
    hint: 'Scharf und hell ausrichten',
    requirement: 'Bauteil vollständig, scharf und gut ausgeleuchtet',
    chips: [
      {
        name: 'Ganz im Bild',
        check: 'Bauteil vollständig im Bild',
        missingLine: 'Abgeschnitten · Schritt zurück',
      },
      {
        name: 'Details lesbar',
        check: 'Beschriftung und Details erkennbar',
        missingLine: 'Details unlesbar · näher ran',
      },
    ],
    croppedLine: 'Abgeschnitten · Schritt zurück',
    unreadableLine: 'Details unlesbar · näher ran',
  },
};

export function inferCameraPartKind(item: { id: string; label: string }): CameraPartKind {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) return 'nameplate';
  if (s.includes('hak') || s.includes('hausanschluss') || s.includes('service connection')) {
    return 'hak';
  }
  if (s.includes('meter') || s.includes('zähler') || s.includes('cabinet')) return 'meter';
  if (s.includes('outdoor') || s.includes('aufstellort') || s.includes('nachbar')) return 'outdoor';
  if (/roof[\s_-]*tile|dachziegel|ziegel nah|ziegelprofil/.test(s)) return 'roof_tile';
  if (s.includes('roof') || s.includes('dach') || s.includes('garag')) return 'roof';
  if (/water|warmwasser|boiler|tank|heating|heizung|kessel|therme|speicher/.test(s)) {
    return 'heating';
  }
  return 'generic';
}

/** Short German part name from a checklist label, for points without a known kind. */
function shortFromLabel(label: string): string {
  const name = label
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/^(?:fotos?|bilder?|aufnahmen?)\s+(?:vom|von|der|des|dem|zum|zur)\s+/i, '')
    .replace(/^(?:bestehenden|geplanten|aktuellen|vorhandenen)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const first = name.split(' ').slice(0, 2).join(' ');
  return first ? first[0].toUpperCase() + first.slice(1) : 'Aufnahme';
}

/**
 * Per checklist point: caption, requirement, frame shape and the element chips.
 * `hint` is the caption in the viewfinder (max. 4 words), `requirement` the full expectation.
 * A roof point in a visit without its own roof tile point gets two shots: overview, then tile.
 */
export function inferCameraGuideForItem(
  item: { id: string; label: string; zoneId?: string; note?: string },
  context: { hasRoofTileSlot?: boolean } = {},
): CameraGuide {
  const kind = inferCameraPartKind(item);
  const guide = GUIDES[kind];
  const base: CameraGuide = { kind, ...guide, short: guide.short || shortFromLabel(item.label) };
  if (kind === 'roof' && !context.hasRoofTileSlot) {
    return { ...base, shots: [base, { kind: 'roof_tile', ...GUIDES.roof_tile }] };
  }
  return base;
}

/** The guide of one shot of a point (the point itself when it has only one). */
export function cameraShotGuide(guide: CameraGuide, index: number): CameraGuide {
  const shots = guide.shots;
  if (!shots?.length) return guide;
  return shots[Math.max(0, Math.min(index, shots.length - 1))];
}

/** How many photos the camera guides for this point. */
export function cameraShotCount(guide: Pick<CameraGuide, 'shots'>): number {
  return guide.shots?.length || 1;
}

/** True when a list of checklist points has its own roof tile photo point. */
export function hasRoofTilePoint(items: { id: string; label: string }[]): boolean {
  return items.some((it) => inferCameraPartKind(it) === 'roof_tile');
}

/** The chips as the live check expects them (`target.elements`). */
export function liveFrameElements(guide: Pick<CameraGuide, 'chips'>) {
  return guide.chips.map((c) => ({ name: c.name, check: c.check }));
}

/** Part noun for short lines ("Dach", not "Dach Übersicht"). */
export function cameraPartName(guide: Pick<CameraGuide, 'kind' | 'short'>): string {
  if (guide.kind === 'roof') return 'Dach';
  if (guide.kind === 'roof_tile') return 'Ziegel';
  return guide.short || 'Bauteil';
}

export type CameraFailInput = {
  guide: Pick<CameraGuide, 'kind' | 'short' | 'chips' | 'croppedLine' | 'unreadableLine'>;
  /** Reasons from the AI check (`rejectReasons`) or local codes (`blurry`, `too_dark`, ...). */
  reasons: string[];
  /** Chips the AI check reported as not visible. */
  missing?: string[];
  /** Short name of another point the photo shows instead, when known. */
  otherShort?: string;
};

export type CameraFailLine = {
  /** One short line: reason · action. */
  line: string;
  /** Chips to mark as missing on the fail card. */
  missingChips: string[];
  /** Safety case (open service connection box): fixed warning, second line allowed. */
  warning?: string;
};

const CAUSE_LINES: [string, string][] = [
  ['obstructed', 'Verdeckt · Finger aus dem Bild'],
  ['too_dark', 'Zu dunkel · Licht einschalten'],
  ['blurry', 'Unscharf · Handy ruhig halten'],
  ['glare', 'Spiegelung · leicht schräg halten'],
  ['tilted', 'Schief · Handy gerade halten'],
  ['low_resolution', 'Zu klein · näher ran'],
];

/**
 * The fail card's one line for a rejected photo, always matching the part: a roof never gets
 * "Typenschild" or "Sicherungen". Order: safety, wrong part, a cause the person can fix
 * (finger, dark, blur), then the first missing chip, then cut off or unreadable.
 */
export function cameraFailLine(input: CameraFailInput): CameraFailLine {
  const { guide, reasons } = input;
  const chipNames = guide.chips.map((c) => c.name);
  const missing = (input.missing ?? []).filter((m) => chipNames.includes(m));

  if (reasons.includes('open_hak')) {
    return {
      line: 'Achtung · Kasten offen',
      warning: 'Nicht anfassen. Netzbetreiber informieren.',
      missingChips: guide.kind === 'hak' ? ['Geschlossen'] : [],
    };
  }
  if (reasons.includes('wrong_subject')) {
    const name = cameraPartName(guide);
    return {
      line: input.otherShort
        ? `${input.otherShort} erkannt · ${name} suchen`
        : `${name} nicht erkannt · neu ausrichten`,
      missingChips: chipNames,
    };
  }
  for (const [code, line] of CAUSE_LINES) {
    if (reasons.includes(code)) return { line, missingChips: missing };
  }
  if (missing.length) {
    const chip = guide.chips.find((c) => c.name === missing[0]);
    return { line: chip?.missingLine ?? guide.croppedLine, missingChips: missing };
  }
  if (reasons.includes('cropped')) {
    return { line: guide.croppedLine, missingChips: chipNames.slice(0, 1) };
  }
  if (reasons.includes('unreadable_details')) {
    return { line: guide.unreadableLine, missingChips: chipNames.slice(1, 2) };
  }
  if (reasons.includes('ai_unavailable')) {
    return { line: 'Prüfung nicht möglich · neu aufnehmen', missingChips: [] };
  }
  return { line: guide.unreadableLine, missingChips: [] };
}

/** Pass card line: "Passt · Dach". Offline the content check follows later. */
export function cameraPassLine(guide: Pick<CameraGuide, 'short'>, offline: boolean): string {
  return `${offline ? 'Gespeichert' : 'Passt'} · ${guide.short || 'Aufnahme'}`;
}

/** Chips seen so far on one point (union over live frames). True when every chip was seen. */
export function allChipsSeen(guide: Pick<CameraGuide, 'chips'>, seen: Iterable<string>): boolean {
  const set = new Set(seen);
  return guide.chips.length > 0 && guide.chips.every((c) => set.has(c.name));
}

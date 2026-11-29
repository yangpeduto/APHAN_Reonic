/**
 * What the guided camera asks for per checklist point: the caption, the requirement the live
 * check judges, and 2 to 3 element chips. The chips are sent with every live check
 * (`/api/live-frame`, `target.elements`), so the model judges exactly what the person sees.
 * Pure functions, no React, so tests can import them.
 */

import type { ExamplePhotoKey } from './detailManualAndExampleLogic';

export type FrameShape = 'plate' | 'tall' | 'wide';

export type CameraPartKind =
  | 'roof'
  | 'roof_tile'
  | 'hak'
  | 'meter'
  | 'meter_reading'
  | 'heating'
  | 'indoor'
  | 'wall'
  | 'outdoor'
  | 'nameplate'
  | 'generic';

/** Which photo of a point the live check judges (`target.shot`). */
export type CameraShotKey =
  | 'roof_overview'
  | 'roof_tile'
  | 'meter_overview'
  | 'meter_reading'
  | 'heating_overview'
  | 'heating_nameplate'
  | 'heating_storage'
  | 'heating_distribution';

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
  shot?: CameraShotKey;
  /** Step of a point that can be skipped (not every house has it). */
  optional?: boolean;
  /** File name tag, so the analysis routes the photo (e.g. "typenschild"). */
  fileTag?: string;
  /**
   * Several photos for one checklist point, in order: roof (overview, tile) when the visit has
   * no own tile point, heating (room, nameplate, storage, distribution), meter cabinet
   * (overview, meter) when the visit has no own meter reading point.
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
    shot: 'meter_overview',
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
    short: 'Heizraum',
    frameShape: 'wide',
    hint: 'Ganzen Heizraum zeigen',
    requirement:
      'Heizraum Übersicht: Kessel oder Therme mit Speicher und Rohren zusammen, Platz daneben erkennbar; im engen Raum darf ein Rand fehlen',
    exampleKey: 'heating_system',
    shot: 'heating_overview',
    chips: [
      {
        name: 'Wärmeerzeuger',
        check:
          'Heizkessel oder Therme zu sehen, möglichst ganz; im engen Raum darf ein Rand fehlen',
        missingLine: 'Kessel fehlt · Schritt zurück',
      },
      {
        name: 'Platz daneben',
        check: 'Wand oder Boden neben dem Gerät zu sehen, so dass der freie Platz erkennbar ist',
        missingLine: 'Platz fehlt · weiter zurück gehen',
      },
    ],
    croppedLine: 'Kessel abgeschnitten · Schritt zurück',
    unreadableLine: 'Raum unklar · Licht einschalten',
  },
  meter_reading: {
    short: 'Zähler nah',
    frameShape: 'plate',
    hint: 'Zähler nah, lesbar',
    requirement: 'Stromzähler nah: Zählernummer und Zählerstand 1.8.0 lesbar',
    exampleKey: 'meter_cabinet',
    shot: 'meter_reading',
    fileTag: 'zaehler-1-8-0',
    chips: [
      {
        name: 'Zählernummer',
        check: 'Zählernummer oder Eigentumsnummer auf dem Zähler lesbar',
        missingLine: 'Nummer unlesbar · näher ran',
      },
      {
        name: 'Zählerstand',
        check: 'Zählerstand im Display oder Zählwerk lesbar (1.8.0)',
        missingLine: 'Stand unlesbar · näher ran',
      },
    ],
    croppedLine: 'Zähler zu klein · näher ran',
    unreadableLine: 'Zähler unlesbar · näher ran',
  },
  indoor: {
    short: 'Innengerät',
    frameShape: 'tall',
    hint: 'Platz innen zeigen',
    requirement:
      'Geplanter Platz für das Innengerät: freie Wand oder Bodenfläche mit Rohren oder Leitungen in der Nähe',
    chips: [
      {
        name: 'Stellfläche',
        check: 'Freie Wand oder Bodenfläche, an die das Innengerät kommen soll',
        missingLine: 'Stellfläche fehlt · Schritt zurück',
      },
      {
        name: 'Anschlüsse',
        check: 'Rohre, Leitungen oder vorhandene Heizung in der Nähe des Platzes',
        missingLine: 'Anschlüsse fehlen · weiter schwenken',
      },
    ],
    croppedLine: 'Platz abgeschnitten · Schritt zurück',
    unreadableLine: 'Platz unklar · Licht einschalten',
  },
  wall: {
    short: 'Durchführung',
    frameShape: 'wide',
    hint: 'Bohrstelle mit Umgebung',
    requirement:
      'Stelle der geplanten Wanddurchführung, innen oder außen, mit Umgebung zur Einordnung',
    chips: [
      {
        name: 'Wandstelle',
        check: 'Die Wandstelle der geplanten Bohrung oder Durchführung ist zu sehen',
        missingLine: 'Wandstelle fehlt · neu ausrichten',
      },
      {
        name: 'Umgebung',
        check: 'Boden, Fenster, Rohre oder Ecke daneben zur Einordnung zu sehen',
        missingLine: 'Umgebung fehlt · Schritt zurück',
      },
    ],
    croppedLine: 'Wandstelle abgeschnitten · Schritt zurück',
    unreadableLine: 'Wandstelle unklar · Schritt zurück',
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

/** Heating: steps after the room overview. The nameplate gives model, power and year. */
const HEATING_STEPS: GuideDef[] = [
  {
    short: 'Typenschild nah',
    frameShape: 'plate',
    hint: 'Schild formatfüllend',
    requirement:
      'Typenschild des Wärmeerzeugers nah und lesbar: Hersteller und Modell, Nennleistung in kW, Baujahr',
    exampleKey: 'nameplate',
    shot: 'heating_nameplate',
    fileTag: 'typenschild',
    chips: [
      {
        name: 'Modell',
        check: 'Hersteller und Modellbezeichnung auf dem Schild lesbar',
        missingLine: 'Schild zu klein · näher ran',
      },
      {
        name: 'Leistung kW',
        check: 'Nennleistung oder Wärmeleistung in kW lesbar',
        missingLine: 'Leistung unlesbar · näher ran',
      },
      {
        name: 'Baujahr',
        check:
          'Baujahr oder Herstelldatum lesbar; steht keins drauf, true sobald das ganze Schild lesbar ist',
        missingLine: 'Baujahr unlesbar · ganzes Schild zeigen',
      },
    ],
    croppedLine: 'Schild zu klein · näher ran',
    unreadableLine: 'Schrift unlesbar · näher ran',
  },
  {
    short: 'Speicher',
    frameShape: 'tall',
    hint: 'Speicher mit Schild',
    requirement: 'Warmwasserspeicher ganz im Bild, Liter-Angabe auf Schild oder Aufkleber lesbar',
    exampleKey: 'heating_system',
    shot: 'heating_storage',
    optional: true,
    chips: [
      {
        name: 'Speicher',
        check: 'Warmwasserspeicher zu sehen, im engen Raum darf ein Rand fehlen',
        missingLine: 'Speicher fehlt · Schritt zurück',
      },
      {
        name: 'Liter-Angabe',
        check:
          'Inhalt in Litern auf Schild oder Aufkleber lesbar; gibt es keins, true sobald der ganze Speicher zu sehen ist',
        missingLine: 'Liter unlesbar · näher ran',
      },
    ],
    croppedLine: 'Speicher abgeschnitten · Schritt zurück',
    unreadableLine: 'Liter unlesbar · näher ran',
  },
  {
    short: 'Verteiler',
    frameShape: 'wide',
    hint: 'Pumpen und Heizkreise',
    requirement: 'Heizungsverteiler: Umwälzpumpen, Mischer und abgehende Heizkreise im Bild',
    shot: 'heating_distribution',
    optional: true,
    chips: [
      {
        name: 'Pumpen',
        check: 'Mindestens eine Umwälzpumpe oder ein Mischer zu sehen',
        missingLine: 'Pumpen fehlen · weiter schwenken',
      },
      {
        name: 'Heizkreise',
        check: 'Abgehende Heizkreis-Rohre mit Ventilen oder Verteilerbalken zu sehen',
        missingLine: 'Heizkreise fehlen · Schritt zurück',
      },
    ],
    croppedLine: 'Verteiler abgeschnitten · Schritt zurück',
    unreadableLine: 'Verteiler unklar · Licht einschalten',
  },
];

/** Walking order of the assisted tour: cellar first, then outside. */
const ROUTE_ORDER: CameraPartKind[] = [
  'hak',
  'meter',
  'meter_reading',
  'heating',
  'nameplate',
  'indoor',
  'roof',
  'roof_tile',
  'outdoor',
  'wall',
  'generic',
];

/** Position of a part on the walk through the house (lower comes first). */
export function cameraRouteRank(kind: CameraPartKind): number {
  return ROUTE_ORDER.indexOf(kind);
}

export function inferCameraPartKind(item: { id: string; label: string }): CameraPartKind {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) return 'nameplate';
  if (/wall[\s_-]*penetration|wanddurchführung|kernbohrung/.test(s)) return 'wall';
  if (/indoor unit|innengerät|inneneinheit|aufstellort innen/.test(s)) return 'indoor';
  if (/1\.8\.0|meter reading|zählerstand|photo of meter\b|foto vom zähler\b/.test(s)) {
    return 'meter_reading';
  }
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
export type CameraGuideContext = {
  /** The visit has its own roof tile photo point. */
  hasRoofTileSlot?: boolean;
  /** The visit has its own meter reading photo point ("Photo of meter 1.8.0"). */
  hasMeterReadingSlot?: boolean;
};

export function inferCameraGuideForItem(
  item: { id: string; label: string; zoneId?: string; note?: string },
  context: CameraGuideContext = {},
): CameraGuide {
  const kind = inferCameraPartKind(item);
  const guide = GUIDES[kind];
  const base: CameraGuide = { kind, ...guide, short: guide.short || shortFromLabel(item.label) };
  if (kind === 'roof' && !context.hasRoofTileSlot) {
    return { ...base, shots: [base, { kind: 'roof_tile', ...GUIDES.roof_tile }] };
  }
  if (kind === 'meter' && !context.hasMeterReadingSlot) {
    return { ...base, shots: [base, { kind: 'meter_reading', ...GUIDES.meter_reading }] };
  }
  if (kind === 'heating') {
    return { ...base, shots: [base, ...HEATING_STEPS.map((step) => ({ kind, ...step }))] };
  }
  return base;
}

/** Which split points a visit has, so a point does not repeat a photo another point asks for. */
export function cameraGuideContext(items: { id: string; label: string }[]): CameraGuideContext {
  const kinds = new Set(items.map((it) => inferCameraPartKind(it)));
  return {
    hasRoofTileSlot: kinds.has('roof_tile'),
    hasMeterReadingSlot: kinds.has('meter_reading'),
  };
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
  return (guide.short || 'Bauteil').split(' ')[0];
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

/* ---------------------------------------------------------------------------------------
   Assisted walk: every step of every point is its own live check target, so the camera
   captures whatever part is in view, in any order. The pill only suggests the next step.
   ------------------------------------------------------------------------------------- */

/** One photo of the walk: a step of a checklist point. */
export type WalkStep = {
  /** `slotId#index`, also the live check target id. */
  key: string;
  slotId: string;
  slotLabel: string;
  index: number;
  guide: CameraGuide;
  /** The point asks for more than one photo. */
  multi: boolean;
};

export function walkStepKey(slotId: string, index: number): string {
  return `${slotId}#${index}`;
}

/** The hot-water tank step: only asked when the house has a tank. */
export function isTankStep(guide: Pick<CameraGuide, 'shot'>): boolean {
  return guide.shot === 'heating_storage';
}

/** Every step of the points, in the order given (the camera sorts points by walking order). */
export function walkSteps(
  points: { id: string; label: string }[],
  context: CameraGuideContext = cameraGuideContext(points),
): WalkStep[] {
  return points.flatMap((point) => {
    const guide = inferCameraGuideForItem(point, context);
    const steps = guide.shots ?? [guide];
    return steps.map((step, index) => ({
      key: walkStepKey(point.id, index),
      slotId: point.id,
      slotLabel: point.label,
      index,
      guide: step,
      multi: steps.length > 1,
    }));
  });
}

/** The live check target of one step. Chips only for the step the camera suggests. */
export function walkTarget(step: WalkStep, focus: boolean) {
  return {
    id: step.key,
    label: step.multi ? `${step.slotLabel} · ${step.guide.short}` : step.slotLabel,
    requirement: step.guide.requirement,
    ...(step.guide.shot ? { shot: step.guide.shot } : {}),
    ...(focus ? { elements: liveFrameElements(step.guide) } : {}),
  };
}

/**
 * Whether the hot-water tank step belongs to the walk: the checklist answer decides when there
 * is one ("Wie wird Warmwasser erzeugt?"), otherwise the camera must have seen the tank.
 */
export function tankStepWanted(hotWaterTank: boolean | null | undefined, seen: boolean): boolean {
  if (hotWaterTank === true) return true;
  if (hotWaterTank === false) return false;
  return seen;
}

/** From the checklist answer on hot water: true (tank), false (no tank) or null (not answered). */
export function hotWaterTankFromAnswer(value: string[] | undefined): boolean | null {
  if (!value?.length) return null;
  const text = value.join(' ').toLowerCase();
  if (/speicher|boiler|tank|puffer/.test(text)) return true;
  if (/durchlauf|kombitherme|kombi|elektrisch|wärmepumpe/.test(text)) return false;
  return null;
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

function walkStore(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const WALK_DONE_PREFIX = 'aphan-camera-walk-done:';

/** Steps captured in earlier camera sessions of a visit (`slotId#index`). */
export function loadWalkDone(visitId: string | undefined, store = walkStore()): string[] {
  if (!visitId || !store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(WALK_DONE_PREFIX + visitId) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === 'string' && k.length <= 200).slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

export function saveWalkDone(visitId: string | undefined, keys: string[], store = walkStore()) {
  if (!visitId || !store) return;
  try {
    store.setItem(WALK_DONE_PREFIX + visitId, JSON.stringify([...new Set(keys)].slice(0, 100)));
  } catch {
    // Storage full or blocked: the steps are still done for this session.
  }
}

/**
 * The step the camera suggests next: the first open step after `afterKey` in walking order
 * (wrapping around), a required one before an optional one. Undefined when all are done.
 */
export function suggestWalkStep(
  steps: WalkStep[],
  isDone: (key: string) => boolean,
  afterKey?: string,
): WalkStep | undefined {
  const start = afterKey ? steps.findIndex((s) => s.key === afterKey) + 1 : 0;
  const ordered = [...steps.slice(start), ...steps.slice(0, start)];
  const open = ordered.filter((s) => !isDone(s.key));
  return open.find((s) => !s.guide.optional) ?? open[0];
}

/**
 * A live answer only captures a step once two answers in a row saw it pass (or list it as also
 * fulfilled): one stray frame never captures.
 */
export function confirmedWalkChecks(previous: string[], current: string[]): string[] {
  return current.filter((key) => previous.includes(key));
}

const POINT_NAMES: Partial<Record<CameraPartKind, string>> = {
  hak: 'Hausanschluss',
  meter: 'Zählerschrank',
  meter_reading: 'Zähler',
  heating: 'Heizung',
  nameplate: 'Typenschild',
  roof: 'Dach',
  roof_tile: 'Ziegel',
  outdoor: 'Aufstellort',
  indoor: 'Innengerät',
  wall: 'Durchführung',
};

/** Part name for the pill and the step list ("Heizung"), one word where possible. */
export function cameraPointName(item: { id: string; label: string }): string {
  return POINT_NAMES[inferCameraPartKind(item)] ?? shortFromLabel(item.label);
}

/** One part of the walk with its steps, for the grouped step list. */
export type WalkGroup = {
  slotId: string;
  name: string;
  steps: WalkStep[];
  done: number;
  /** Every required step is done (optional ones never block). */
  complete: boolean;
};

export function walkGroups(steps: WalkStep[], isDone: (key: string) => boolean): WalkGroup[] {
  const groups: WalkGroup[] = [];
  for (const step of steps) {
    let group = groups.find((g) => g.slotId === step.slotId);
    if (!group) {
      group = {
        slotId: step.slotId,
        name: cameraPointName({ id: step.slotId, label: step.slotLabel }),
        steps: [],
        done: 0,
        complete: true,
      };
      groups.push(group);
    }
    group.steps.push(step);
    if (isDone(step.key)) group.done += 1;
    else if (!step.guide.optional) group.complete = false;
  }
  return groups;
}

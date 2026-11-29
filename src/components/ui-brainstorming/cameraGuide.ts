/**
 * What the guided camera asks for per checklist point: the caption, the requirement the live
 * check judges, and 2 to 3 element chips. The chips are sent with every live check
 * (`/api/live-frame`, `target.elements`), so the model judges exactly what the person sees.
 * Pure functions, no React, so tests can import them.
 */

export type FrameShape = 'plate' | 'tall' | 'wide';

export type CameraPartKind =
  'roof' | 'hak' | 'meter' | 'heating' | 'outdoor' | 'nameplate' | 'generic';

export type CameraChip = {
  /** Chip text, max. 2 words. Also the element name the model returns. */
  name: string;
  /** What exactly counts as visible, for the model. */
  check: string;
  /** Fail card line when this chip was not seen: reason · action. */
  missingLine: string;
};

export type CameraGuide = {
  kind: CameraPartKind;
  /** Short part name for the top chip and the pass card ("Dach"). */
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
};

const GUIDES: Record<CameraPartKind, Omit<CameraGuide, 'kind'>> = {
  nameplate: {
    short: 'Typenschild',
    frameShape: 'plate',
    hint: 'Formatfüllend, leicht schräg',
    requirement: 'Modell, Seriennummer und Baujahr formatfüllend und lesbar',
    chips: [
      {
        name: 'Modell',
        check: 'Modellbezeichnung lesbar',
        missingLine: 'Modell unlesbar · näher ran',
      },
      {
        name: 'Seriennummer',
        check: 'Seriennummer lesbar',
        missingLine: 'Seriennummer unlesbar · näher ran',
      },
      {
        name: 'Baujahr',
        check: 'Baujahr oder Herstelldatum lesbar',
        missingLine: 'Baujahr unlesbar · näher ran',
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
      'Geschlossener, verplombter Kasten komplett im Bild; Abdeckung bleibt zu, Sicherungswert und Zuleitung sichtbar',
    chips: [
      {
        name: 'Geschlossen',
        check: 'Kasten geschlossen und ganz im Bild',
        missingLine: 'Kasten abgeschnitten · Schritt zurück',
      },
      {
        name: 'Plombe',
        check: 'Plombe, Plombendraht oder Verschluss am Deckel zu sehen',
        missingLine: 'Plombe nicht sichtbar · näher ran',
      },
      {
        name: 'Typenschild',
        check: 'Aufdruck oder Schild mit dem Sicherungswert lesbar',
        missingLine: 'Aufdruck unlesbar · näher ran',
      },
    ],
    croppedLine: 'Kasten abgeschnitten · Schritt zurück',
    unreadableLine: 'Aufdruck unlesbar · näher ran',
  },
  meter: {
    short: 'Zählerschrank',
    frameShape: 'tall',
    hint: 'Tür offen, komplett zeigen',
    requirement: 'Schranktür offen: Zählerfeld, Sicherungen und unterer Anschlussraum komplett',
    chips: [
      {
        name: 'Tür offen',
        check: 'Schranktür offen, Innenleben von vorn zu sehen',
        missingLine: 'Tür zu · Schranktür öffnen',
      },
      {
        name: 'Zählerfeld',
        check: 'Stromzähler im Zählerfeld zu sehen',
        missingLine: 'Zähler fehlt · Schritt zurück',
      },
      {
        name: 'Sicherungen',
        check: 'Sicherungen oder Sicherungsautomaten zu sehen',
        missingLine: 'Sicherungen fehlen · Schritt zurück',
      },
    ],
    croppedLine: 'Schrank abgeschnitten · Schritt zurück',
    unreadableLine: 'Sicherungen unlesbar · näher ran',
  },
  outdoor: {
    short: 'Aufstellort',
    frameShape: 'wide',
    hint: 'Wand und Grenze zeigen',
    requirement: 'Aufstellfläche mit Wandabstand und Richtung Nachbargrenze zusammen im Bild',
    chips: [
      {
        name: 'Stellfläche',
        check:
          'Bestimmter Platz für das Gerät am Boden (Kiesbett, Platten, Fundament oder Markierung)',
        missingLine: 'Stellfläche fehlt · Boden mit zeigen',
      },
      {
        name: 'Hauswand',
        check: 'Hauswand neben dem Platz',
        missingLine: 'Hauswand fehlt · Schritt zurück',
      },
      {
        name: 'Nachbargrenze',
        check: 'Richtung Nachbargrenze: Zaun, Hecke, Mauer oder Nachbarhaus',
        missingLine: 'Grenze fehlt · zum Nachbarn schwenken',
      },
    ],
    croppedLine: 'Platz abgeschnitten · Schritt zurück',
    unreadableLine: 'Platz unklar · Schritt zurück',
  },
  roof: {
    short: 'Dach',
    frameShape: 'wide',
    hint: 'Fläche und Ziegel zeigen',
    requirement: 'Dachfläche mit erkennbarem Ziegelprofil bzw. Dacheindeckung',
    chips: [
      {
        name: 'Ganze Fläche',
        check: 'Dachfläche ist Hauptmotiv und ganz im Bild',
        missingLine: 'Dach abgeschnitten · Schritt zurück',
      },
      {
        name: 'Ziegel erkennbar',
        check: 'Eindeckung oder Ziegelprofil erkennbar',
        missingLine: 'Ziegel nicht erkennbar · näher ran',
      },
      {
        name: 'Dachfenster, Kamin',
        check:
          'Aufbauten wie Dachfenster, Kamin oder Gauben sind mit im Bild; hat die Fläche keine, ist es true, sobald die ganze Fläche zu sehen ist',
        missingLine: 'Aufbauten fehlen · Schritt zurück',
      },
    ],
    croppedLine: 'Dach abgeschnitten · Schritt zurück',
    unreadableLine: 'Ziegel nicht erkennbar · näher ran',
  },
  heating: {
    short: 'Heizung',
    frameShape: 'tall',
    hint: 'Komplett mit Rohranschlüssen',
    requirement: 'Heizkessel oder Therme und vorhandener Speicher komplett mit Rohranschlüssen',
    chips: [
      {
        name: 'Kessel komplett',
        check: 'Heizkessel oder Therme ganz im Bild',
        missingLine: 'Kessel abgeschnitten · Schritt zurück',
      },
      {
        name: 'Rohranschlüsse',
        check: 'Rohranschlüsse am Gerät zu sehen',
        missingLine: 'Rohre fehlen · Anschlüsse mit zeigen',
      },
      {
        name: 'Typenschild',
        check: 'Typenschild am Gerät zu sehen, muss hier nicht lesbar sein',
        missingLine: 'Typenschild fehlt · Schildseite zeigen',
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
 */
export function inferCameraGuideForItem(item: {
  id: string;
  label: string;
  zoneId?: string;
  note?: string;
}): CameraGuide {
  const kind = inferCameraPartKind(item);
  const guide = GUIDES[kind];
  return { kind, ...guide, short: guide.short || shortFromLabel(item.label) };
}

/** The chips as the live check expects them (`target.elements`). */
export function liveFrameElements(guide: Pick<CameraGuide, 'chips'>) {
  return guide.chips.map((c) => ({ name: c.name, check: c.check }));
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
    const name = guide.short || 'Bauteil';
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

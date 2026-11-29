/**
 * Central plausibility check for spoken and manual checklist answers.
 *
 * Never invents or rewrites values: the heard or typed text stays verbatim,
 * only `{ ok: true }` or `{ ok: false, reason }` is returned so callers can hold
 * implausible spoken answers for inquiry (`!`, "… · nachfragen") or show a calm
 * one-line hint below the manual editor before saving.
 *
 * UI text rule: German, concise, single-line reasons, zero em/en dashes.
 */

export type PlausibilityResult = { ok: true } | { ok: false; reason: string };

export type PlausibilityItemTarget = {
  id: string;
  label?: string;
  itemType?: 'Radio' | 'Checkbox' | 'Freetext' | 'Image' | 'Signature';
  options?: readonly string[];
  questionText?: string;
};

export type PlausibilityRuleId =
  | 'annual_consumption_kwh'
  | 'system_size_kwp'
  | 'roof_pitch_deg'
  | 'living_area_sqm'
  | 'building_year'
  | 'birth_date'
  | 'main_fuse_amp'
  | 'hp_distance_m'
  | 'passage_dimensions_cm'
  | 'wallbox_power_kw'
  | 'yes_no';

export type UnitCategory =
  | 'kwh'
  | 'mwh'
  | 'wh'
  | 'kwp'
  | 'wp'
  | 'kw'
  | 'watt'
  | 'ampere'
  | 'volt'
  | 'degree'
  | 'length'
  | 'area'
  | 'volume'
  | 'time'
  | 'currency'
  | 'percent'
  | 'weight';

export const UNIT_MISMATCH_REASON = 'Einheit passt nicht · nachfragen';

export type PlausibilityRuleSpec = {
  ruleId: PlausibilityRuleId;
  description: string;
  unit?: string;
  allowedUnits?: readonly UnitCategory[];
  min?: number;
  max?: number;
  minWidthCm?: number;
  maxWidthCm?: number;
  minHeightCm?: number;
  maxHeightCm?: number;
  allowedValues?: readonly number[];
  itemIds: readonly string[];
  labelPatterns: readonly RegExp[];
  excludePatterns?: readonly RegExp[];
  lowReason?: string;
  highReason?: string;
  invalidReason: string;
};

/**
 * Single source of truth for all field plausibility limits.
 * Edit bounds, allowed values, item IDs, or German reason strings here.
 */
export const ANSWER_PLAUSIBILITY_RULES: readonly PlausibilityRuleSpec[] = [
  {
    ruleId: 'annual_consumption_kwh',
    description: 'Jährlicher Stromverbrauch (kWh)',
    unit: 'kWh',
    allowedUnits: ['kwh', 'mwh'],
    min: 500,
    max: 30_000,
    itemIds: ['conv_annual_consumption', 'annual_electricity_consumption', 'annual_consumption'],
    labelPatterns: [
      /stromverbrauch|jahresverbrauch|netzbezug/i,
      /electricity\s+consumption|annual\s+(?:electricity\s+|power\s+)?consumption/i,
    ],
    lowReason: 'Ungewöhnlich niedrig für ein Wohnhaus',
    highReason: 'Ungewöhnlich hoch für ein Wohnhaus',
    invalidReason: 'Keine plausible Verbrauchsangabe in kWh',
  },
  {
    ruleId: 'system_size_kwp',
    description: 'Gewünschte PV-Anlagengröße (kWp)',
    unit: 'kWp',
    allowedUnits: ['kwp', 'kw'],
    min: 1,
    max: 30,
    itemIds: [
      'conv_system_size',
      'desired_system_size',
      'desired_kwp',
      '6c27d96c-a094-4a04-a792-66b929c22029',
    ],
    labelPatterns: [/anlagengr(?:öße|oesse)|desired\s+system\s+size|system\s+size\s+in\s+kwp/i],
    excludePatterns: [/existing\s+system|bestandsanlage|balkonkraftwerk/i],
    lowReason: 'Ungewöhnlich kleine Anlagengröße (unter 1 kWp)',
    highReason: 'Ungewöhnlich große Anlagengröße für ein Wohnhaus',
    invalidReason: 'Keine plausible Anlagengröße in kWp',
  },
  {
    ruleId: 'roof_pitch_deg',
    description: 'Dachneigung (Grad)',
    unit: '°',
    allowedUnits: ['degree'],
    min: 0,
    max: 70,
    itemIds: ['conv_roof_pitch', 'roof_pitch', 'faf31360-166e-49e0-b2e1-0448c2138fc5'],
    labelPatterns: [/dachneigung|roof\s+pitch|wie\s+steil\s+ist\s+die\s+dachneigung/i],
    lowReason: 'Negative Dachneigung ist nicht möglich',
    highReason: 'Ungewöhnlich steile Dachneigung (über 70°)',
    invalidReason: 'Keine plausible Gradzahl für die Dachneigung',
  },
  {
    ruleId: 'living_area_sqm',
    description: 'Beheizte Wohnfläche (m²)',
    unit: 'm²',
    allowedUnits: ['area'],
    min: 30,
    max: 600,
    itemIds: ['conv_living_area', 'living_area', 'heated_living_area'],
    labelPatterns: [/wohnfläche|wohnflaeche|beheizte\s+fläche|living\s+area|heated\s+area/i],
    lowReason: 'Ungewöhnlich kleine Wohnfläche für ein Wohnhaus',
    highReason: 'Ungewöhnlich große Wohnfläche für ein Wohnhaus',
    invalidReason: 'Keine plausible Wohnfläche in m²',
  },
  {
    ruleId: 'building_year',
    description: 'Baujahr des Gebäudes (1800 bis aktuelles Jahr)',
    allowedUnits: [],
    min: 1800,
    itemIds: ['conv_building_year', 'building_year', 'year_of_construction'],
    labelPatterns: [
      /^(?:baujahr|baujahr\s+des\s+(?:hauses|gebäudes))$/i,
      /in\s+welchem\s+jahr\s+wurde\s+das\s+(?:haus|gebäude)\s+gebaut/i,
      /year\s+of\s+construction|year\s+built/i,
    ],
    excludePatterns: [/typenschild|nameplate|heizung|existing\s+system|bestandsanlage/i],
    lowReason: 'Unplausibles Baujahr (vor 1800)',
    highReason: 'Baujahr liegt in der Zukunft',
    invalidReason: 'Kein gültiges Baujahr erkannt',
  },
  {
    ruleId: 'birth_date',
    description: 'Geburtsdatum (18 bis 105 Jahre, gültiges Kalenderdatum, nicht in der Zukunft)',
    min: 18,
    max: 105,
    itemIds: ['conv_birth_date', 'birth_date', 'customer_birth_date', 'birth'],
    labelPatterns: [/geburtsdatum|geburtstag|date\s+of\s+birth|birth\s*date/i],
    lowReason: 'Kunde wäre unter 18 Jahre alt',
    highReason: 'Ungewöhnlich hohes Alter (über 105 Jahre)',
    invalidReason: 'Kein gültiges Kalenderdatum',
  },
  {
    ruleId: 'main_fuse_amp',
    description: 'Hauptsicherung / SLS-Nennstrom (A)',
    unit: 'A',
    allowedUnits: ['ampere'],
    allowedValues: [25, 32, 35, 40, 50, 63, 80, 100],
    itemIds: ['main_fuse_rating'],
    labelPatterns: [/hauptsicherung|sls[\s-]*nennstrom|main\s+fuse/i],
    invalidReason: 'Unüblicher Sicherungswert',
  },
  {
    ruleId: 'hp_distance_m',
    description: 'Abstand Wärmepumpe zum Nachbargebäude (m)',
    unit: 'm',
    allowedUnits: ['length'],
    min: 0.5,
    max: 200,
    itemIds: ['hp_distance_neighbours', 'a2aa5384-bca5-49f5-8528-3055955fa440'],
    labelPatterns: [
      /(?:abstand|entfernung).*(?:nachbar|grenze)/i,
      /how\s+far.*neighbour|distance.*neighbour/i,
    ],
    lowReason: 'Ungewöhnlich geringer Abstand (unter 0,5 m)',
    highReason: 'Ungewöhnlich großer Abstand (über 200 m)',
    invalidReason: 'Keine plausible Abstandsangabe in Metern',
  },
  {
    ruleId: 'passage_dimensions_cm',
    description: 'Engster Durchgang zum Aufstellraum (Breite 40 bis 300 cm, Höhe 120 bis 300 cm)',
    unit: 'cm',
    allowedUnits: ['length'],
    minWidthCm: 40,
    maxWidthCm: 300,
    minHeightCm: 120,
    maxHeightCm: 300,
    itemIds: ['4de79312-09c1-4786-af04-56ff91d32a12', 'narrowest_passage'],
    labelPatterns: [
      /engste[rn]?\s+durchgang|durchgang.*aufstellraum/i,
      /narrowest\s+and\s+lowest\s+passage|dimensions\s+of\s+the\s+narrowest/i,
    ],
    invalidReason: 'Keine plausiblen Durchgangsmaße in cm erkannt',
  },
  {
    ruleId: 'wallbox_power_kw',
    description: 'Wallbox-Ladeleistung (kW)',
    unit: 'kW',
    allowedUnits: ['kw', 'watt'],
    allowedValues: [3.7, 4.6, 7.4, 11, 22],
    itemIds: ['desired_charging_power', 'wallbox_charging_power'],
    labelPatterns: [/ladeleistung|charging\s+power|wallbox.*leistung/i],
    invalidReason: 'Unübliche Ladeleistung für eine Wallbox',
  },
  {
    ruleId: 'yes_no',
    description: 'Ja/Nein-Entscheidungsfragen',
    itemIds: [
      'listed_building',
      'scaffolding_possible',
      'meter_cabinet_replacement',
      'conv_ownership',
      'conv_empty_conduit',
      'conv_battery',
      'conv_backup_power',
      'conv_energy_management',
      'conv_competing_offer',
      'b5e75f13-f2fc-4213-8877-e749616d3f8e',
      'b9ff8b42-c19f-4c29-977e-0a5eaaf41984',
      'e38f2040-5ad2-462f-8bc6-6a44b1dc9762',
      'f2e029d6-2700-460b-b79b-1c1789c52e39',
      'bd6aa2b7-d067-4bd8-8f8b-f002d9411e13',
      '1de0a7b5-efbc-484b-8b99-b7894753754a',
      'c72e7218-9c14-4299-84a9-f85a80aee8dc',
      '0c08e347-ba0f-481b-875a-622e45450818',
    ],
    labelPatterns: [
      /\b(?:denkmalschutz|heritage\s+protection|listed\s+building)\b/i,
      /^(?:ownership|sind\s+sie\s+eigentümer)/i,
      /\b(?:can\s+scaffolding|kann\s+ein\s+gerüst)\b/i,
      /\b(?:smart\s+energy\s+management|energiemanagement\s+gewünscht)\b/i,
      /\b(?:competing\s+offer|vergleichsangebot)\b/i,
      /\b(?:is\s+there\s+a\s+solar\s+thermal|solarthermie[-\s]*anlage)\b/i,
      /\b(?:batteriespeicher\s+gewünscht)\b/i,
      /\b(?:notstrom.*gewünscht|ersatzstrom.*gewünscht)\b/i,
      /\b(?:leerrohr\s+vom\s+dach)\b/i,
      /\b(?:meters\s+need\s+merging|zähler\s+zusammengelegt|meter\s+change\s+needed|zählerwechsel\s+nötig|apply\s+for\s+a\s+meter|neuer\s+zähler\s+beantragt)\b/i,
      /\b(?:existing\s+pv\s+system|balkonkraftwerk)\b/i,
    ],
    invalidReason: 'Keine klare Ja/Nein-Antwort erkannt',
  },
];

const PHOTO_OR_SIGNATURE_RE =
  /^(?:fotos?\s+(?:der|des|vom|von|zum|zur)\b|fotos?\s*[:\-]|photos?\s+(?:of|or\s+file)\b)|(?:\bsignature\b|\bunterschrift\b)/i;

const PHOTO_ONLY_IDS = new Set([
  'hak-photo',
  'outdoor-location',
  'photo_house_connection_box',
  'photos_meter_cabinet',
  'photos_roof_surfaces',
  'photos_heating_system',
  'photos_hp_location',
  'visit_signature',
]);

function isExcludedPhotoOrSignature(item: PlausibilityItemTarget): boolean {
  if (item.itemType === 'Image' || item.itemType === 'Signature') return true;
  const baseId = item.id.split('::')[0]!.trim();
  const idLower = baseId.toLowerCase();
  if (
    PHOTO_ONLY_IDS.has(idLower) ||
    idLower.startsWith('photo_') ||
    idLower.startsWith('photos_') ||
    idLower.includes('signature')
  ) {
    return true;
  }
  const label = (item.label ?? '').trim();
  return PHOTO_OR_SIGNATURE_RE.test(label);
}

function isPolarQuestionBySyntax(item: PlausibilityItemTarget): boolean {
  const text = (item.questionText || item.label || '').replace(/\s+/g, ' ').trim();
  if (!text.endsWith('?')) return false;
  // Either/or choice questions ("Heizkörper oder Fußbodenheizung?") are not Yes/No questions.
  if (/\b(?:oder|or)\b/i.test(text)) return false;
  return /^(?:ist|sind|steht|kann|können|muss|müssen|soll|sollen|gibt\s+es|liegt|liegen|haben\s+sie|habt\s+ihr|besitzen\s+sie|does|is|are|can|should|has|have|do)\b/i.test(
    text,
  );
}

/**
 * Resolves which plausibility rule applies to a checklist item (by ID and German/English label).
 * Returns `null` when the field has no rule ("Felder ohne Regel: immer plausibel").
 */
export function matchPlausibilityRule(item: PlausibilityItemTarget): PlausibilityRuleSpec | null {
  if (isExcludedPhotoOrSignature(item)) return null;
  const baseId = item.id.split('::')[0]!.trim();
  const label = (item.label ?? '').replace(/\s+/g, ' ').trim();
  const combinedLabel = `${label} ${item.questionText ?? ''}`.trim();

  // Check specific numeric/date rules before the broad Yes/No rule.
  for (const rule of ANSWER_PLAUSIBILITY_RULES) {
    if (rule.excludePatterns?.some((re) => re.test(combinedLabel))) continue;
    if (rule.itemIds.includes(baseId)) return rule;
    if (combinedLabel && rule.labelPatterns.some((re) => re.test(combinedLabel))) {
      return rule;
    }
  }

  if (isPolarQuestionBySyntax(item)) {
    return ANSWER_PLAUSIBILITY_RULES.find((r) => r.ruleId === 'yes_no') ?? null;
  }

  return null;
}

// ── German Number, Unit & Date Normalization ───────────────────────────────────────────────────

const WORD_UNITS: Record<string, number> = {
  ein: 1,
  eins: 1,
  eine: 1,
  einen: 1,
  einem: 1,
  einer: 1,
  zwei: 2,
  zwo: 2,
  drei: 3,
  vier: 4,
  fuenf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
};

const WORD_TEENS: Record<string, number> = {
  zehn: 10,
  elf: 11,
  zwoelf: 12,
  dreizehn: 13,
  vierzehn: 14,
  fuenfzehn: 15,
  sechzehn: 16,
  siebzehn: 17,
  achtzehn: 18,
  neunzehn: 19,
};

const WORD_TENS: Record<string, number> = {
  zwanzig: 20,
  dreissig: 30,
  vierzig: 40,
  fuenfzig: 50,
  sechzig: 60,
  siebzig: 70,
  achtzig: 80,
  neunzig: 90,
};

const HALF_WORDS: Record<string, number> = {
  anderthalb: 1.5,
  eineinhalb: 1.5,
  zweieinhalb: 2.5,
  dreieinhalb: 3.5,
  viereinhalb: 4.5,
  fuenfeinhalb: 5.5,
  sechseinhalb: 6.5,
  siebeneinhalb: 7.5,
  achteinhalb: 8.5,
  neuneinhalb: 9.5,
  zehneinhalb: 10.5,
  elfeinhalb: 11.5,
  zwoelfeinhalb: 12.5,
};

function foldGermanUmlautsForNumber(word: string): string {
  return word
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .trim();
}

function parseUnder100(raw: string): number | null {
  const s = raw.replace(/^und/, '');
  if (!s) return 0;
  if (s === 'null') return 0;
  if (s in WORD_UNITS) return WORD_UNITS[s]!;
  if (s in WORD_TEENS) return WORD_TEENS[s]!;
  if (s in WORD_TENS) return WORD_TENS[s]!;
  const m = s.match(/^([a-z]+?)und([a-z]+)$/);
  if (m && m[1]! in WORD_UNITS && m[2]! in WORD_TENS) {
    return WORD_UNITS[m[1]!]! + WORD_TENS[m[2]!]!;
  }
  return null;
}

/** Parses 0..1999 in compound German words (including "neunzehnhundertachtundachtzig" = 1988). */
function parseUnder2000(raw: string): number | null {
  const s = raw.replace(/^und/, '');
  if (!s) return 0;
  if (s.includes('hundert')) {
    const idx = s.indexOf('hundert');
    const head = s.slice(0, idx);
    const tail = s.slice(idx + 'hundert'.length);
    const hundreds = head === '' ? 1 : parseUnder100(head);
    const rem = tail === '' ? 0 : parseUnder100(tail);
    if (hundreds === null || hundreds < 1 || hundreds > 19 || rem === null) return null;
    return hundreds * 100 + rem;
  }
  return parseUnder100(s);
}

/**
 * Parses a pure German number word (e.g. "viertausendfünfhundert" -> 4500,
 * "zweihundertfünfzigtausend" -> 250000, "viereinhalbtausend" -> 4500).
 */
export function parseGermanWordNumber(rawWord: string): number | null {
  const s = foldGermanUmlautsForNumber(rawWord).replace(/[\s-]+/g, '');
  if (!s) return null;
  if (s === 'null') return 0;
  if (s in HALF_WORDS) return HALF_WORDS[s]!;

  const halfThousand = s.match(/^([a-z]+einhalb|anderthalb)tausend$/);
  if (halfThousand && halfThousand[1]! in HALF_WORDS) {
    return HALF_WORDS[halfThousand[1]!]! * 1000;
  }

  if (s.includes('million')) {
    const m = s.match(/^([a-z]*?)million(?:en)?([a-z]*)$/);
    if (!m) return null;
    const head = m[1]! === '' ? 1 : parseGermanWordNumber(m[1]!);
    const tail = m[2]! === '' ? 0 : parseGermanWordNumber(m[2]!);
    if (head === null || tail === null) return null;
    return head * 1_000_000 + tail;
  }

  if (s.includes('tausend')) {
    const idx = s.indexOf('tausend');
    const head = s.slice(0, idx);
    const tail = s.slice(idx + 'tausend'.length);
    if (tail.includes('tausend')) return null;
    const thousands = head === '' ? 1 : parseUnder2000(head);
    const rem = tail === '' ? 0 : parseUnder2000(tail);
    if (thousands === null || rem === null || rem >= 1000) return null;
    return thousands * 1000 + rem;
  }

  return parseUnder2000(s);
}

function isGermanNumberToken(token: string): boolean {
  const f = foldGermanUmlautsForNumber(token);
  if (!f) return false;
  if (f === 'und' || f === 'komma') return true;
  if (f === 'tausend' || f === 'hundert' || f === 'million' || f === 'millionen') return true;
  return parseGermanWordNumber(f) !== null;
}

/**
 * Parses a German digit literal ("4.500", "250.000", "4,5", "3.7", "4.500,5", "250 000").
 */
export function parseGermanDigitLiteral(rawDigits: string): number | null {
  const s = rawDigits.trim().replace(/['\u2019\u00A0\s]+/g, '');
  if (!s) return null;

  // Both thousands dots and decimal comma: "4.500,50" -> 4500.5
  if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) {
    const v = Number(s.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  // German thousands dots without decimals: "4.500", "250.000", "1.000.000"
  if (/^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(s)) {
    const v = Number(s.replace(/\./g, ''));
    return Number.isFinite(v) ? v : null;
  }
  // Decimal comma: "4,5", "0,5", "3,7"
  if (/^-?\d+,\d+$/.test(s)) {
    const v = Number(s.replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  }
  // Plain integer or dot decimal ("4500", "3.7", "0.5")
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

function applyWordMultiplier(
  base: number,
  nextToken?: string,
): { value: number; consumed: boolean } {
  if (!nextToken) return { value: base, consumed: false };
  const f = foldGermanUmlautsForNumber(nextToken);
  if (f === 'tausend' || f === 'tsd') return { value: base * 1000, consumed: true };
  if (f === 'hundert') return { value: base * 100, consumed: true };
  if (f === 'million' || f === 'millionen' || f === 'mio') {
    return { value: base * 1_000_000, consumed: true };
  }
  return { value: base, consumed: false };
}

/**
 * Extracts all numeric values (written digits, German thousands/decimals, spoken words, and
 * word multipliers like "4,5 Tausend" or "viertausendfünfhundert") from a text fragment.
 */
export function extractNormalizedNumbers(rawText: string): number[] {
  // Strip superscript exponents on units ("m²", "m³") and paragraph references ("§ 14a") first
  // so "140 m²" never yields a trailing 2 and "11 kW (§ 14a EnWG)" never yields 14.
  const cleaned = (rawText ?? '')
    .replace(/m[²³23]\b/gi, ' qm ')
    .replace(/§\s*\d+[a-z]?/gi, ' ')
    .replace(/(?<=\d)\s+(?=\d{3}(?!\d))/g, '.');

  // Protect range hyphens between digits ("10-15 kWp", "20–50 m") so "-15" is not read as negative.
  const rangeSafe = cleaned.replace(/(\d)\s*[-–—]\s*(\d)/g, '$1 bis $2');

  const tokenRe =
    /(?:(?<![\p{L}\p{N}])[-−]\s*)?\d{1,3}(?:\.\d{3})+(?:,\d+)?|(?:(?<![\p{L}\p{N}])[-−]\s*)?\d+(?:[.,]\d+)?|[\p{L}]+/gu;
  const rawTokens = rangeSafe.match(tokenRe) ?? [];

  const results: number[] = [];
  let i = 0;
  while (i < rawTokens.length) {
    const tok = rawTokens[i]!.replace(/\s+/g, '').replace('−', '-');
    const fold = foldGermanUmlautsForNumber(tok);

    let sign = 1;
    if (fold === 'minus' && i + 1 < rawTokens.length) {
      sign = -1;
      i += 1;
    }

    const cur = rawTokens[i]!.replace(/\s+/g, '').replace('−', '-');
    if (/^-?\d/.test(cur)) {
      const num = parseGermanDigitLiteral(cur);
      if (num !== null) {
        const mult = applyWordMultiplier(num, rawTokens[i + 1]);
        results.push(sign * mult.value);
        i += mult.consumed ? 2 : 1;
        continue;
      }
    }

    if (isGermanNumberToken(cur) && foldGermanUmlautsForNumber(cur) !== 'und') {
      // Handle spoken decimals like "drei Komma sieben" or "vier Komma fünf Tausend".
      const intVal = parseGermanWordNumber(cur);
      const commaTok = rawTokens[i + 1] ? foldGermanUmlautsForNumber(rawTokens[i + 1]!) : '';
      const fracRaw = rawTokens[i + 2];
      if (intVal !== null && commaTok === 'komma' && fracRaw) {
        const fracVal = /^\d+$/.test(fracRaw) ? Number(fracRaw) : parseGermanWordNumber(fracRaw);
        if (fracVal !== null && fracVal >= 0) {
          const fracStr = String(fracVal);
          const dec = intVal + fracVal / Math.pow(10, fracStr.length);
          const mult = applyWordMultiplier(dec, rawTokens[i + 3]);
          results.push(sign * mult.value);
          i += mult.consumed ? 4 : 3;
          continue;
        }
      }

      // Collect consecutive German number words ("vier tausend fünf hundert" -> "viertausendfünfhundert")
      const wordParts: string[] = [cur];
      let j = i + 1;
      while (j < rawTokens.length && isGermanNumberToken(rawTokens[j]!)) {
        const nextFold = foldGermanUmlautsForNumber(rawTokens[j]!);
        if (nextFold === 'komma') break;
        wordParts.push(rawTokens[j]!);
        j += 1;
      }
      const joined = wordParts.join('');
      const parsedJoined = parseGermanWordNumber(joined);
      if (parsedJoined !== null) {
        results.push(sign * parsedJoined);
        i = j;
        continue;
      }
      if (intVal !== null) {
        const mult = applyWordMultiplier(intVal, rawTokens[i + 1]);
        results.push(sign * mult.value);
        i += mult.consumed ? 2 : 1;
        continue;
      }
    }

    i += 1;
  }

  return results;
}

/** Normalizes energy consumption inputs ("4,5 MWh", "4.500", "viertausendfünfhundert") to kWh. */
export function normalizeKwhValue(raw: string): number | null {
  const nums = extractNormalizedNumbers(raw);
  if (nums.length === 0) return null;
  let factor = 1;
  if (/\bmwh\b|megawattstund/i.test(raw)) factor = 1000;
  else if (/\bgwh\b|gigawattstund/i.test(raw)) factor = 1_000_000;
  else if (/(?<![kmgt])\bwh\b|\bwattstund/i.test(raw)) factor = 0.001;
  return nums[0]! * factor;
}

// ── Calendar Date & Age Check ──────────────────────────────────────────────────────────────────

const DATE_MONTHS: [RegExp, number][] = [
  [/^(?:januar|jänner|jaenner|jan)$/, 1],
  [/^(?:februar|feber|feb)$/, 2],
  [/^(?:märz|maerz|mär|mrz)$/, 3],
  [/^(?:april|apr)$/, 4],
  [/^mai$/, 5],
  [/^(?:juni|jun|juno)$/, 6],
  [/^(?:juli|jul)$/, 7],
  [/^(?:august|aug)$/, 8],
  [/^(?:september|sept|sep)$/, 9],
  [/^(?:oktober|okt)$/, 10],
  [/^(?:november|nov)$/, 11],
  [/^(?:dezember|dez)$/, 12],
];

const ORDINAL_DAY_STEMS: Record<string, number> = {
  erst: 1,
  zweit: 2,
  dritt: 3,
  viert: 4,
  fuenft: 5,
  sechst: 6,
  siebt: 7,
  siebent: 7,
  acht: 8,
  neunt: 9,
  zehnt: 10,
  elft: 11,
  zwoelft: 12,
  dreizehnt: 13,
  vierzehnt: 14,
  fuenfzehnt: 15,
  sechzehnt: 16,
  siebzehnt: 17,
  achtzehnt: 18,
  neunzehnt: 19,
  zwanzigst: 20,
  einundzwanzigst: 21,
  zweiundzwanzigst: 22,
  dreiundzwanzigst: 23,
  vierundzwanzigst: 24,
  fuenfundzwanzigst: 25,
  sechsundzwanzigst: 26,
  siebenundzwanzigst: 27,
  achtundzwanzigst: 28,
  neunundzwanzigst: 29,
  dreissigst: 30,
  einunddreissigst: 31,
};

function parseOrdinalDayWord(word: string): number | null {
  const folded = foldGermanUmlautsForNumber(word).replace(/\.$/, '');
  const m = folded.match(/^([a-z]+?)(?:e|er|en|em|es)$/);
  if (!m) return null;
  return ORDINAL_DAY_STEMS[m[1]!] ?? null;
}

function parseMonthWord(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, '').trim();
  for (const [re, num] of DATE_MONTHS) {
    if (re.test(w)) return num;
  }
  return null;
}

function isRealCalendarDate(day: number, month: number, year: number): boolean {
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1000 || year > 9999) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

type ParsedCalendarCandidate =
  { kind: 'complete'; day: number; month: number; year: number } | { kind: 'none' };

function extractCalendarCandidate(raw: string): ParsedCalendarCandidate {
  const text = (raw ?? '').trim();
  if (!text) return { kind: 'none' };

  // 1. DD.MM.YYYY / DD/MM/YYYY / DD-MM-YYYY (including invalid calendar dates like 31.02.1985!)
  const dmy = text.match(/(?<!\d)(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4})(?!\d)/);
  if (dmy) {
    return {
      kind: 'complete',
      day: Number(dmy[1]),
      month: Number(dmy[2]),
      year: Number(dmy[3]),
    };
  }

  // 2. ISO YYYY-MM-DD
  const ymd = text.match(/(?<!\d)(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})(?!\d)/);
  if (ymd) {
    return {
      kind: 'complete',
      year: Number(ymd[1]),
      month: Number(ymd[2]),
      day: Number(ymd[3]),
    };
  }

  // 3. Spoken or written day + month word/ordinal + 4-digit or spoken year ("31. Februar 1985")
  const tokens = text
    .replace(/(\d)\.(?=\s|$)/g, '$1 ')
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/\.+$/, ''))
    .filter(Boolean);

  for (let i = 0; i < tokens.length - 2; i++) {
    const dTok = tokens[i]!;
    const day = /^\d{1,2}$/.test(dTok) ? Number(dTok) : parseOrdinalDayWord(dTok);
    if (day === null) continue;

    const mTok = tokens[i + 1]!;
    const month =
      parseMonthWord(mTok) ??
      (/^\d{1,2}$/.test(mTok) ? Number(mTok) : null) ??
      parseOrdinalDayWord(mTok);
    if (month === null) continue;

    const restTokens = tokens.slice(i + 2);
    const firstYearTok = restTokens[0]!;
    let year: number | null = /^\d{4}$/.test(firstYearTok) ? Number(firstYearTok) : null;
    if (year === null) {
      const yearWords: string[] = [];
      for (const rt of restTokens) {
        if (isGermanNumberToken(rt)) yearWords.push(rt);
        else break;
      }
      if (yearWords.length > 0) {
        year = parseGermanWordNumber(yearWords.join(''));
      }
    }
    if (year !== null && year >= 1000 && year <= 9999) {
      return { kind: 'complete', day, month, year };
    }
  }

  return { kind: 'none' };
}

/** True when `raw` names a day+month+year whose calendar date does not exist (e.g. "31.02.1985"). */
export function hasImpossibleCalendarDate(raw: string): boolean {
  const cand = extractCalendarCandidate(raw);
  return cand.kind === 'complete' && !isRealCalendarDate(cand.day, cand.month, cand.year);
}

function checkBirthDatePlausibility(
  value: string,
  rule: PlausibilityRuleSpec,
  now: Date,
): PlausibilityResult {
  const cand = extractCalendarCandidate(value);
  if (cand.kind !== 'complete') {
    return { ok: false, reason: 'Kein vollständiges Geburtsdatum' };
  }
  if (!isRealCalendarDate(cand.day, cand.month, cand.year)) {
    return { ok: false, reason: rule.invalidReason };
  }

  const nowY = now.getFullYear();
  const nowM = now.getMonth() + 1;
  const nowD = now.getDate();

  const isFuture =
    cand.year > nowY ||
    (cand.year === nowY && cand.month > nowM) ||
    (cand.year === nowY && cand.month === nowM && cand.day > nowD);
  if (isFuture) {
    return { ok: false, reason: 'Geburtsdatum liegt in der Zukunft' };
  }

  let age = nowY - cand.year;
  if (nowM < cand.month || (nowM === cand.month && nowD < cand.day)) {
    age -= 1;
  }

  if (rule.min !== undefined && age < rule.min) {
    return { ok: false, reason: rule.lowReason ?? rule.invalidReason };
  }
  if (rule.max !== undefined && age > rule.max) {
    return { ok: false, reason: rule.highReason ?? rule.invalidReason };
  }
  return { ok: true };
}

// ── Passage Dimensions (Breite 40..300 cm, Höhe 120..300 cm) ───────────────────────────────────

type LabeledCmDimension = {
  cm: number;
  axis: 'width' | 'height' | 'unknown';
};

function parsePassageDimensions(raw: string): LabeledCmDimension[] {
  const text = (raw ?? '').trim();
  if (!text) return [];

  const sharedMeters =
    /\b(?:m|meter)\b/i.test(text) && !/\b(?:cm|zentimeter|mm|millimeter)\b/i.test(text);
  const sharedMm =
    /\b(?:mm|millimeter)\b/i.test(text) && !/\b(?:cm|zentimeter|m|meter)\b/i.test(text);

  const pieceRe =
    /(?:(breit(?:e)?|wide|width|hoch|höhe|hoehe|high|height)\s*[:=]?\s*)?(-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?)\s*(mm|millimeter|cm|zentimeter|m|meter\w*)?(?:\s*(breit(?:e)?|wide|width|hoch|höhe|hoehe|high|height))?/gi;

  const dims: LabeledCmDimension[] = [];
  let m: RegExpExecArray | null;
  while ((m = pieceRe.exec(text)) !== null) {
    const num = parseGermanDigitLiteral(m[2]!);
    if (num === null) continue;
    const unitRaw = (m[3] ?? '').toLowerCase();
    const axisRaw = `${m[1] ?? ''} ${m[4] ?? ''}`.toLowerCase();

    let cm = num;
    if (unitRaw.startsWith('mm') || unitRaw.startsWith('millimeter') || (!unitRaw && sharedMm)) {
      cm = num / 10;
    } else if (unitRaw === 'm' || unitRaw.startsWith('meter')) {
      cm = num * 100;
    } else if (!unitRaw && sharedMeters && num < 10) {
      cm = num * 100;
    }

    const axis: LabeledCmDimension['axis'] = /breit|wide|width/.test(axisRaw)
      ? 'width'
      : /hoch|höhe|hoehe|high|height/.test(axisRaw)
        ? 'height'
        : 'unknown';

    dims.push({ cm, axis });
  }

  if (dims.length > 0) return dims;

  // Fallback for spoken number words ("achtzig Zentimeter breit")
  const wordNums = extractNormalizedNumbers(text);
  if (wordNums.length === 0) return [];
  const isMeters = /\bmeter/i.test(text) && !/\bzentimeter/i.test(text);
  const axis: LabeledCmDimension['axis'] = /breit|wide|width/i.test(text)
    ? 'width'
    : /hoch|höhe|hoehe|high|height/i.test(text)
      ? 'height'
      : 'unknown';
  return wordNums.slice(0, 2).map((n) => ({
    cm: isMeters && n < 10 ? n * 100 : n,
    axis,
  }));
}

function checkPassagePlausibility(value: string, rule: PlausibilityRuleSpec): PlausibilityResult {
  const dims = parsePassageDimensions(value);
  if (dims.length === 0) {
    return { ok: false, reason: rule.invalidReason };
  }

  const minW = rule.minWidthCm ?? 40;
  const maxW = rule.maxWidthCm ?? 300;
  const minH = rule.minHeightCm ?? 120;
  const maxH = rule.maxHeightCm ?? 300;

  let width: number | undefined = dims.find((d) => d.axis === 'width')?.cm;
  let height: number | undefined = dims.find((d) => d.axis === 'height')?.cm;

  if (dims.length >= 2 && width === undefined && height === undefined) {
    width = dims[0]!.cm;
    height = dims[1]!.cm;
  } else if (dims.length >= 2) {
    const other = dims.find((d) => d.axis === 'unknown')?.cm;
    if (width === undefined && other !== undefined) width = other;
    else if (height === undefined && other !== undefined) height = other;
  } else if (dims.length === 1 && width === undefined && height === undefined) {
    width = dims[0]!.cm;
  }

  if (width !== undefined) {
    if (width < minW) {
      return { ok: false, reason: `Durchgangsbreite ungewöhnlich schmal (unter ${minW} cm)` };
    }
    if (width > maxW) {
      return { ok: false, reason: `Durchgangsmaß ungewöhnlich groß (über ${maxW} cm)` };
    }
  }
  if (height !== undefined) {
    if (height < minH) {
      return { ok: false, reason: `Durchgangshöhe ungewöhnlich niedrig (unter ${minH} cm)` };
    }
    if (height > maxH) {
      return { ok: false, reason: `Durchgangsmaß ungewöhnlich groß (über ${maxH} cm)` };
    }
  }

  return { ok: true };
}

// ── Yes/No & Clear Option Check ────────────────────────────────────────────────────────────────

const CLEAR_YES_NO_TOKEN_RE =
  /(?<![\p{L}])(?:ja|jawoll|jawohl|jep|jo|yes|nein|nee|ne|nö|no|nicht|kein|keine|keinen|keiner|keines|niemals|ohne|entfällt|genau|stimmt|richtig|klar|natürlich|selbstverständlich|gerne|vorhanden|gewünscht|möglich|unmöglich|nötig|erforderlich|unklar)(?![\p{L}])/iu;

const DOMAIN_POLAR_SELECTION_RE =
  /\b(?:eigentümer\w*|eigenheim|gehört\s+uns|owner|primary\s+residence|mieter\w*|zur\s+miete|tenant|vermietet|modernisiert|erneuert|schraubsicherung\w*|diazed\w*|holztafel|umbau|austausch|sls|überspannung\w*|balkonkraftwerk|speicher|solarthermie|kollektor\w*|geprüft)\b/i;

function checkYesNoPlausibility(
  item: PlausibilityItemTarget,
  value: string,
  rule: PlausibilityRuleSpec,
): PlausibilityResult {
  const clean = value
    .replace(/[„“”"'!?.…]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return { ok: false, reason: rule.invalidReason };

  if (item.options && item.options.length > 0) {
    const lowerClean = clean.toLowerCase();
    for (const opt of item.options) {
      const lowerOpt = opt.trim().toLowerCase();
      if (!lowerOpt) continue;
      if (lowerClean === lowerOpt || (lowerOpt.length >= 3 && lowerClean.includes(lowerOpt))) {
        return { ok: true };
      }
    }
  }

  if (CLEAR_YES_NO_TOKEN_RE.test(clean) || DOMAIN_POLAR_SELECTION_RE.test(clean)) {
    return { ok: true };
  }

  return { ok: false, reason: rule.invalidReason };
}

// ── Unit Compatibility Check ───────────────────────────────────────────────────────────────────

const NUM_BEFORE_SINGLE_UNIT =
  '(?:\\d|ein(?:s|e|en|em)?|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwoelf|zwanzig|dreißig|dreissig|fünfunddreißig|vierzig|fünfzig|dreiundsechzig|hundert|tausend)';

/**
 * Extracts all physical/temporal unit categories mentioned in `raw` so unit mismatches
 * (e.g. "1 Stunde" or "4.500 kWh" on a kWp question, or "10 kWp" on kWh) are caught before range checks.
 */
export function detectMentionedUnits(raw: string, ruleId: PlausibilityRuleId): Set<UnitCategory> {
  let s = (raw ?? '').replace(/§\s*\d+[a-z]?(?:\s*enwg)?/gi, ' ');
  if (ruleId === 'annual_consumption_kwh') {
    s = s.replace(
      /\b(?:pro|im|je|aufs)\s+jahr\b|\/\s*(?:jahr|a)\b|\bp\.\s*a\.|\bjährlich\b/gi,
      ' ',
    );
  }
  if (ruleId === 'building_year') {
    s = s.replace(/\b(?:im\s+jahr(?:e)?|baujahr|bj\.?)\b/gi, ' ');
  }

  const found = new Set<UnitCategory>();

  // Energy vs. PV peak power vs. electrical power
  if (/\b(?:kwh|kilowattstunden?)\b/i.test(s)) found.add('kwh');
  if (/\b(?:mwh|megawattstunden?|gwh|gigawattstunden?)\b/i.test(s)) found.add('mwh');
  if (/(?<![kmgt])\b(?:wh|wattstunden?)\b/i.test(s)) found.add('wh');
  if (/\b(?:kwp|mwp|kilowattpeak)\b/i.test(s)) found.add('kwp');
  if (/(?<![kmgt])\b(?:wp|wattpeak)\b/i.test(s)) found.add('wp');
  if (/\b(?:kw|kilowatt)\b/i.test(s)) found.add('kw');
  if (
    /(?<![\p{L}])watt\b/iu.test(s) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*w(?![\\p{L}])`, 'iu').test(s)
  ) {
    found.add('watt');
  }

  // Current & voltage
  if (
    /\bampere\b/i.test(s) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*a(?![\\p{L}])`, 'iu').test(s)
  ) {
    found.add('ampere');
  }
  if (
    /\bvolt\b/i.test(s) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*v(?![\\p{L}])`, 'iu').test(s)
  ) {
    found.add('volt');
  }

  // Angle
  if (/°|\bgrad\b/i.test(s)) found.add('degree');

  // Area & volume (strip m²/m³ before checking bare `m` length!)
  if (/m[²2]\b|\b(?:qm|quadratmeter\w*)\b/i.test(s)) found.add('area');
  if (
    /m[³3]\b|\b(?:kubikmeter\w*|liter\w*)\b/i.test(s) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*l(?![\\p{L}])`, 'iu').test(s)
  ) {
    found.add('volume');
  }
  const withoutAreaVol = s.replace(/m[²³23]\b/gi, ' ');
  if (
    /\b(?:mm|millimeter\w*|cm|zentimeter\w*|km|kilometer\w*|meter\w*)\b/i.test(withoutAreaVol) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*m(?![\\p{L}²³23])`, 'iu').test(withoutAreaVol)
  ) {
    found.add('length');
  }

  // Time durations ("1 Stunde", "15 Minuten", "3 Wochen", "2 Jahre")
  if (
    /\b(?:stunden?|std\.?|minuten?|sekunden?|sek\.?|wochen?|monate?n?|uhr|tagen?|tage)\b/i.test(
      s,
    ) ||
    /\bjahre?n?\b/i.test(s) ||
    new RegExp(`${NUM_BEFORE_SINGLE_UNIT}\\s*(?:h|min|tag)(?![\\p{L}])`, 'iu').test(s)
  ) {
    found.add('time');
  }

  if (/€|\beuro\b/i.test(s)) found.add('currency');
  if (/%|\bprozent\b/i.test(s)) found.add('percent');
  if (/\b(?:kg|kilogramm|kilo)\b/i.test(s)) found.add('weight');

  return found;
}

function hasIncompatibleUnit(rule: PlausibilityRuleSpec, value: string): boolean {
  if (!rule.allowedUnits) return false;
  const mentioned = detectMentionedUnits(value, rule.ruleId);
  for (const unit of mentioned) {
    if (!rule.allowedUnits.includes(unit)) return true;
  }
  return false;
}

// ── Main Entry Point ───────────────────────────────────────────────────────────────────────────

/**
 * Central plausibility check used for every spoken answer (browser instant match, server early
 * deterministic phase, server LLM result) and every manual consultant input.
 */
export function checkAnswerPlausibility(
  item: PlausibilityItemTarget,
  value: string,
  options?: { now?: Date },
): PlausibilityResult {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return { ok: true };

  const rule = matchPlausibilityRule(item);
  if (!rule) return { ok: true };

  if (hasIncompatibleUnit(rule, trimmed)) {
    return { ok: false, reason: UNIT_MISMATCH_REASON };
  }

  const now = options?.now ?? new Date();

  switch (rule.ruleId) {
    case 'annual_consumption_kwh': {
      const kwh = normalizeKwhValue(trimmed);
      if (kwh === null) return { ok: false, reason: rule.invalidReason };
      if (kwh < rule.min!) return { ok: false, reason: rule.lowReason! };
      if (kwh > rule.max!) return { ok: false, reason: rule.highReason! };
      return { ok: true };
    }

    case 'system_size_kwp': {
      const nums = extractNormalizedNumbers(trimmed);
      if (nums.length === 0) return { ok: false, reason: rule.invalidReason };
      let factor = 1;
      if (/\bmwp\b/i.test(trimmed)) factor = 1000;
      else if (/(?<![km])\bwp\b|\bwattpeak\b/i.test(trimmed)) factor = 0.001;
      for (const n of nums) {
        const kwp = n * factor;
        if (kwp < rule.min!) return { ok: false, reason: rule.lowReason! };
        if (kwp > rule.max!) return { ok: false, reason: rule.highReason! };
      }
      return { ok: true };
    }

    case 'roof_pitch_deg': {
      const nums = extractNormalizedNumbers(trimmed);
      if (nums.length === 0) {
        if (/\bflachdach\b/i.test(trimmed)) return { ok: true };
        return { ok: false, reason: rule.invalidReason };
      }
      for (const deg of nums) {
        if (deg < rule.min!) return { ok: false, reason: rule.lowReason! };
        if (deg > rule.max!) return { ok: false, reason: rule.highReason! };
      }
      return { ok: true };
    }

    case 'living_area_sqm': {
      const nums = extractNormalizedNumbers(trimmed);
      if (nums.length === 0) return { ok: false, reason: rule.invalidReason };
      const sqm = nums[0]!;
      if (sqm < rule.min!) return { ok: false, reason: rule.lowReason! };
      if (sqm > rule.max!) return { ok: false, reason: rule.highReason! };
      return { ok: true };
    }

    case 'building_year': {
      const nums = extractNormalizedNumbers(trimmed);
      if (nums.length === 0) return { ok: false, reason: rule.invalidReason };
      const year = Math.trunc(nums[0]!);
      if (nums[0]! !== year) return { ok: false, reason: rule.invalidReason };
      const currentYear = now.getFullYear();
      if (year > currentYear) return { ok: false, reason: rule.highReason! };
      if (year < rule.min!) return { ok: false, reason: rule.lowReason! };
      return { ok: true };
    }

    case 'birth_date': {
      return checkBirthDatePlausibility(trimmed, rule, now);
    }

    case 'main_fuse_amp': {
      // Prefer the number directly preceding "A" / "Ampere" (e.g. "3x 63 A" -> 63).
      const explicitAmp = trimmed.match(
        /(-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?)\s*(?:a\b|ampere\b)/i,
      );
      const amp = explicitAmp
        ? parseGermanDigitLiteral(explicitAmp[1]!)
        : (extractNormalizedNumbers(trimmed)[0] ?? null);
      if (amp === null || !rule.allowedValues!.includes(amp)) {
        return { ok: false, reason: rule.invalidReason };
      }
      return { ok: true };
    }

    case 'hp_distance_m': {
      const nums = extractNormalizedNumbers(trimmed);
      if (nums.length === 0) return { ok: false, reason: rule.invalidReason };
      let factor = 1;
      if (/\b(?:mm|millimeter)\b/i.test(trimmed)) factor = 0.001;
      else if (/\b(?:cm|zentimeter)\b/i.test(trimmed)) factor = 0.01;
      else if (/\b(?:km|kilometer)\b/i.test(trimmed)) factor = 1000;
      for (const n of nums) {
        const meters = n * factor;
        if (meters < rule.min!) return { ok: false, reason: rule.lowReason! };
        if (meters > rule.max!) return { ok: false, reason: rule.highReason! };
      }
      return { ok: true };
    }

    case 'passage_dimensions_cm': {
      return checkPassagePlausibility(trimmed, rule);
    }

    case 'wallbox_power_kw': {
      const explicitKw = trimmed.match(/(-?\d+(?:[.,]\d+)?)\s*(?:kw|kilowatt)\b/i);
      const explicitWatt = !explicitKw
        ? trimmed.match(/(-?\d+(?:[.,]\d+)?)\s*(?:w|watt)\b/i)
        : null;
      let kw: number | null = null;
      if (explicitKw) {
        kw = parseGermanDigitLiteral(explicitKw[1]!);
      } else if (explicitWatt) {
        const w = parseGermanDigitLiteral(explicitWatt[1]!);
        kw = w !== null ? w / 1000 : null;
      } else {
        const nums = extractNormalizedNumbers(trimmed);
        kw = nums[0] ?? null;
      }
      if (kw === null || !rule.allowedValues!.some((allowed) => Math.abs(allowed - kw!) < 0.01)) {
        return { ok: false, reason: rule.invalidReason };
      }
      return { ok: true };
    }

    case 'yes_no': {
      return checkYesNoPlausibility(item, trimmed, rule);
    }
  }
}

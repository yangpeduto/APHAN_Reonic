import type { BrainstormChecklistItem, ZoneId } from './brainstormingData.ts';

export type QuestionCardState = {
  kind: 'question' | 'photos_only' | 'complete';
  eyebrow: string;
  headline: string;
  subline?: string;
  item?: BrainstormChecklistItem;
};

const STATUS_PRIORITY: Record<BrainstormChecklistItem['status'], number> = {
  conflict: 0,
  missing: 1,
  needs_human: 2,
  filled: 3,
};

/**
 * Official Reonic `Image` item UUIDs from `checklist.example.en.json` (`data/test-cases/*`).
 */
const OFFICIAL_PHOTO_ONLY_ITEM_IDS = new Set([
  'hak-photo',
  'outdoor-location',
  'b3d365c5-3e1b-44f1-a790-d3f8cb089a81', // Scaffolding area
  '1aa2942f-cf3c-4dbc-bd41-354d75390a11', // Photos of the roof surfaces
  '8386b490-4831-4fd2-b8b1-2b2029872d15', // Photo of a roof tile
  '9b1143a1-f60c-4c6a-8344-c20a9f6817ee', // Photos of the meter cabinet
  '4a8e978c-35ba-49ef-b311-dc0b423a03d7', // Photos of the solar thermal system
  '1c1070c9-1532-4fcd-bc3c-a12f0ea383b0', // Photos of the current heating system
  '7715652d-e2de-475b-9653-781ce74620f3', // Location of the new heat pump's indoor unit
  '409f7ad8-414c-4014-9461-a28450eae8d7', // Wall penetration, inside
  'aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9', // Heat pump location outdoors
  '5dd345d5-89fc-4db5-a60c-31599a7fdf5c', // Wall penetration, outside
  '2541a74d-d6fb-4c29-b866-1a159bdac688', // Photo of meter 1.8.0
  '05b94107-b12a-45c5-9682-a538d7f8a6e4', // Photo of meter 2.8.0
  '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287', // Photo of the service connection box
  'c53e0089-f574-4d16-87e6-12e4046ac946', // Photo or file of the power of attorney
  '8725cdfd-dd2a-4a6f-8de6-a927291132ab', // Photo of meter 1.8.0
  'ddae4772-80e2-452f-b0a7-d32d8fc084e9', // Photo or file of the power of attorney
]);

/**
 * Protocol sign-off items (signatures, internal photo QA checkbox) are not spoken customer questions;
 * they sort after customer questions so real conversation points always come first.
 */
function isProtocolSignoffItem(item: Pick<BrainstormChecklistItem, 'id' | 'label'>): boolean {
  const idLower = item.id.toLowerCase();
  const labelLower = item.label.trim().toLowerCase();
  return (
    idLower.includes('signature') ||
    labelLower === 'signature' ||
    labelLower.includes("consultant's signature") ||
    labelLower.startsWith('unterschrift') ||
    labelLower === 'photo quality check'
  );
}

/**
 * True when a checklist item can only be satisfied by capturing/uploading a photo
 * (mirrors `isStrictPhotoOnlySlot` in `AphanFieldStudio.tsx` plus official Image slots).
 */
export function isPhotoOnlyItem(
  item: Pick<BrainstormChecklistItem, 'id' | 'label'> & { shortValue?: string },
): boolean {
  if (OFFICIAL_PHOTO_ONLY_ITEM_IDS.has(item.id)) return true;
  const idLower = item.id.trim().toLowerCase();
  if (idLower.startsWith('photo_') || idLower.startsWith('photos_')) return true;

  const labelTrimmed = item.label.replace(/\s+/g, ' ').trim();
  if (
    /^(fotos?\s+(der|des|vom|von|zum|zur)\b|fotos?\s*[:\-–]|photos?\s+(of|or\s+file)\b)/i.test(
      labelTrimmed,
    )
  ) {
    return true;
  }

  return false;
}

const ENGLISH_PROPOSAL_TRANSLATIONS: Record<string, string> = {
  'hot water storage tank': 'Warmwasserspeicher',
  'instantaneous water heater': 'Durchlauferhitzer',
  'combi boiler': 'Kombitherme',
  'heat pump boiler': 'Brauchwasser-Wärmepumpe',
  yes: 'Ja',
  no: 'Nein',
};

const KNOWN_QUESTION_BY_NORMALIZED_LABEL: Record<string, string> = {
  // Reonic German schemas (src/pipeline/schema.ts) & Studio items (brainstormingData.ts)
  'dacheindeckung / ziegeltyp': 'Welche Dacheindeckung liegt vor?',
  'dacheindeckung hauptdach': 'Welche Dachziegel liegen auf dem Hauptdach?',
  'nebendach garage (pv-erweiterung)': 'Aus welchem Material besteht das Garagendach?',
  'hauptsicherung / sls-nennstrom (a)': 'Wie viel Ampere hat die Hauptsicherung?',
  'abstand des wärmepumpen-aufstellorts zum nachbargebäude':
    'Wie groß ist der Abstand zum Nachbargebäude?',
  'gewünschte ladeleistung': 'Welche Ladeleistung soll die Wallbox haben?',
  'leitungsweg keller zu stellplatz / garage': 'Wie verläuft der Leitungsweg zur Garage?',
  warmwasser: 'Wie wird Warmwasser aktuell erzeugt?',
  zählerschrank: 'Muss der Zählerschrank ersetzt werden?',
  wärmeverteilung: 'Wie wird die Wärme im Haus verteilt?',
  typenschild: 'Welches Modell und Baujahr hat die Heizung?',
  hausanschlusskasten: 'Wo befindet sich der Hausanschlusskasten?',
  'foto vom hausanschlusskasten (hak)': 'Wo befindet sich der Hausanschlusskasten?',
  aufstellort: 'Wo soll die Außeneinheit stehen?',
  'fotos des geplanten außen-aufstellorts': 'Wo soll die Außeneinheit stehen?',
  'unterschrift begehungsprotokoll': 'Können wir das Begehungsprotokoll unterschreiben?',

  // Official Reonic checklist labels (data/test-cases/*/expected.json & checklist.example.en.json)
  'desired system size in kwp': 'Welche Anlagengröße in kWp ist gewünscht?',
  'does the customer want smart energy management?': 'Ist ein Energiemanagement gewünscht?',
  'when should the project be carried out?': 'Wann soll das Projekt umgesetzt werden?',
  'competing offer received?': 'Liegt schon ein Vergleichsangebot vor?',
  'other customer wishes': 'Gibt es weitere Wünsche zur Anlage?',
  'is the building listed (heritage protection)?': 'Steht das Gebäude unter Denkmalschutz?',
  ownership: 'Sind Sie Eigentümer des Hauses?',
  'can scaffolding be put up?': 'Kann ein Gerüst gestellt werden?',
  'more information about the building': 'Gibt es Besonderheiten am Gebäude?',
  'roof pitch': 'Wie steil ist die Dachneigung?',
  'tile type': 'Welche Dacheindeckung liegt vor?',
  'meter cabinet replacement': 'Muss der Zählerschrank ersetzt werden?',
  'meter cabinet number': 'Wie lautet die Zählernummer?',
  'how is hot water supplied?': 'Wie wird Warmwasser aktuell erzeugt?',
  'is there a solar thermal system?': 'Gibt es eine Solarthermie-Anlage?',
  'more information about the hot water': 'Gibt es Besonderheiten beim Warmwasser?',
  "what are the dimensions of the narrowest and lowest passage on the way to the room where the new heat pump's indoor unit will stand?":
    'Wie breit und hoch ist der engste Durchgang zum Aufstellraum?',
  'anything else noticeable': 'Ist im Heizungsraum noch etwas zu beachten?',
  "how far is the heat pump's location from neighbouring buildings?":
    'Wie groß ist der Abstand zum Nachbargebäude?',
  'more information about the outdoor area': 'Gibt es draußen noch etwas zu beachten?',
  "customer's date of birth": 'Wie lautet Ihr Geburtsdatum für den Netzantrag?',
  'option for reduced grid fees (§ 14a enwg)': 'Welche Option nach § 14a EnWG ist gewünscht?',
  'connection to the control box': 'Wie wird die Steuerbox angebunden?',
  'existing pv system (incl. balcony solar)':
    'Gibt es schon eine PV-Anlage oder ein Balkonkraftwerk?',
  'details of the existing system (kwp, inverter type, year installed)':
    'Welche Leistung und welches Baujahr hat die Bestandsanlage?',
  'meter number': 'Wie lautet die Zählernummer?',
  'meter location': 'Wo befindet sich der Zähler?',
  'if meters are merged: both meter numbers': 'Wie lauten beide Zählernummern bei Zusammenlegung?',
  'property type': 'Um welchen Gebäudetyp handelt es sich?',
  'meters need merging?': 'Sollen Zähler zusammengelegt werden?',
  'meter change needed?': 'Ist ein Zählerwechsel nötig?',
  'apply for a meter?': 'Soll ein neuer Zähler beantragt werden?',
  'photo quality check': 'Sind alle Aufnahmen scharf und lesbar?',
  "consultant's signature": 'Können wir das Begehungsprotokoll unterschreiben?',
  signature: 'Können wir das Begehungsprotokoll unterschreiben?',
};

const KNOWN_QUESTION_BY_ID: Record<string, string> = {
  'hot-water': 'Wie wird Warmwasser aktuell erzeugt?',
  hot_water_supply: 'Wie wird Warmwasser aktuell erzeugt?',
  'meter-cabinet': 'Muss der Zählerschrank ersetzt werden?',
  meter_cabinet_replacement: 'Muss der Zählerschrank ersetzt werden?',
  'roof-main': 'Welche Dachziegel liegen auf dem Hauptdach?',
  'roof-garage': 'Aus welchem Material besteht das Garagendach?',
  roof_tile_type: 'Welche Dacheindeckung liegt vor?',
  hp_distance_neighbours: 'Wie groß ist der Abstand zum Nachbargebäude?',
  main_fuse_rating: 'Wie viel Ampere hat die Hauptsicherung?',
  desired_charging_power: 'Welche Ladeleistung soll die Wallbox haben?',
  cable_route_notes: 'Wie verläuft der Leitungsweg zur Garage?',
  'heat-distribution': 'Wie wird die Wärme im Haus verteilt?',
  nameplate: 'Welches Modell und Baujahr hat die Heizung?',
  'hak-photo': 'Wo befindet sich der Hausanschlusskasten?',
  photo_house_connection_box: 'Wo befindet sich der Hausanschlusskasten?',
  'outdoor-location': 'Wo soll die Außeneinheit stehen?',
  photos_hp_location: 'Wo soll die Außeneinheit stehen?',
  visit_signature: 'Können wir das Begehungsprotokoll unterschreiben?',
};

function truncateWords(text: string, maxChars: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;
  let result = '';
  for (const word of words) {
    const candidate = result ? `${result} ${word}` : word;
    if (candidate.length > maxChars && result.length > 0) {
      break;
    }
    result = candidate;
  }
  return result.replace(/[,;:\-–—/]+$/u, '').trim();
}

function cleanConflictValue(raw?: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/\s+/g, ' ')
    .replace(/^[„"']+|[“"']+$/g, '')
    .trim();
  if (!text) return '';

  const translated = ENGLISH_PROPOSAL_TRANSLATIONS[text.toLowerCase()];
  if (translated) return translated;

  text = text
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/^(zentral|dezentral|aktuell)\s+(über|per|mit)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const translatedCleaned = ENGLISH_PROPOSAL_TRANSLATIONS[text.toLowerCase()];
  if (translatedCleaned) return translatedCleaned;

  if (text.length > 30) {
    return `${truncateWords(text, 28)}…`;
  }
  return text;
}

function isLikelyEnglishQuestion(text: string): boolean {
  return /^(does|is|are|can|when|how|what|where|which|do|has|have|should|will|would)\b/i.test(text);
}

function buildGenericGermanQuestion(rawLabel: string): string {
  let cleaned = rawLabel
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/^(bitte\s+(angeben|prüfen|klären|dokumentieren|erfassen)[,:]?\s+)/i, '')
    .replace(/^(bitte\s+|angabe(n)?\s+zu(m|r)?\s+|informationen\s+zu(m|r)?\s+)/i, '')
    .replace(/\s+prüfen$/i, '')
    .replace(/[,;:\-–—/]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'Was ist zu diesem Punkt bekannt?';
  }

  // If slash-separated ("Stromverbrauch / Netzbezug"), focus on the primary term when long.
  if (cleaned.includes('/') && cleaned.length > 28) {
    cleaned = cleaned.split('/')[0].trim();
  }

  cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  if (cleaned.length > 38) {
    cleaned = truncateWords(cleaned, 36);
  }

  const lower = cleaned.toLowerCase();

  // Single-phrase compound nouns where German gender is determined by the headword suffix
  if (!cleaned.includes('/') && !cleaned.includes(':')) {
    if (/(verbrauch|bedarf|nennstrom|strom)$/i.test(lower)) {
      return `Wie hoch ist der ${cleaned}?`;
    }
    if (/abstand$/i.test(lower)) {
      return `Wie groß ist der ${cleaned}?`;
    }
    if (/(höhe|breite|tiefe|länge)$/i.test(lower)) {
      return `Wie groß ist die ${cleaned}?`;
    }
    if (/neigung$/i.test(lower)) {
      return `Wie steil ist die ${cleaned}?`;
    }
    if (/leistung$/i.test(lower)) {
      return `Welche ${cleaned} ist gewünscht?`;
    }
    if (/nummer$/i.test(lower)) {
      return `Wie lautet die ${cleaned}?`;
    }
    if (/verteilung$/i.test(lower)) {
      return `Wie ist die ${cleaned} im Haus gelöst?`;
    }
    if (/(eindeckung|heizung|dämmung|anlage|sicherung)$/i.test(lower)) {
      return `Welche ${cleaned} ist vorhanden?`;
    }
  }

  // Universal grammatical frame: nominative apposition after "beim Thema" works for every gender & plural.
  return `Wie sieht es beim Thema ${cleaned} aus?`;
}

/**
 * Converts a checklist item into a natural German question one can ask the customer.
 * - Conflicts with both `photoProposal` and `transcriptProposal` ask directly which value is right.
 * - Labels that are already German questions stay untouched.
 * - Known Reonic labels/IDs map to concise German questions; generic fallback never produces "... prüfen".
 */
const ENGLISH_LABEL_WORDS =
  /\b(the|is|are|can|be|of|about|for|with|information|ownership|customer|desired|system|size|roof|pitch|tile|type|meter|cabinet|number|replacement|hot|water|offer|received|wishes|building|anything|else|noticeable|option|connection|date|birth|scaffolding|listed|heritage|management|thermal|dimensions|passage|neighbouring|outdoor|area)\b/i;

/**
 * Reonic's own checklists come in English ("Ownership", "Can scaffolding be put up?").
 * In lists and cards those show as the German question; German labels stay as they are.
 */
export function getGermanDisplayLabel(item: Pick<BrainstormChecklistItem, 'id' | 'label'>): string {
  const raw = item.label.replace(/\s+/g, ' ').trim();
  if (!/^[\x00-\x7F]*$/.test(raw) || !ENGLISH_LABEL_WORDS.test(raw)) return item.label;
  return (
    KNOWN_QUESTION_BY_NORMALIZED_LABEL[raw.toLowerCase()] ??
    KNOWN_QUESTION_BY_ID[item.id] ??
    item.label
  );
}

/** Plain yes/no values from English checklists read as Ja/Nein; anything else stays verbatim. */
export function getGermanDisplayValue(value: string): string {
  return ENGLISH_PROPOSAL_TRANSLATIONS[value.trim().toLowerCase()] ?? value;
}

export function formatConciseQuestion(item: BrainstormChecklistItem): string {
  if (item.status === 'conflict') {
    const sideA = cleanConflictValue(item.photoProposal);
    const sideB = cleanConflictValue(item.transcriptProposal);
    if (sideA && sideB && sideA.toLowerCase() !== sideB.toLowerCase()) {
      return `${sideA} oder ${sideB}: Was stimmt?`;
    }
  }

  const raw = item.label.replace(/\s+/g, ' ').trim();
  if (!raw) {
    return KNOWN_QUESTION_BY_ID[item.id] ?? 'Was ist zu diesem Punkt bekannt?';
  }

  const normalizedLabel = raw.toLowerCase();
  const mappedByLabel = KNOWN_QUESTION_BY_NORMALIZED_LABEL[normalizedLabel];
  if (mappedByLabel) {
    return mappedByLabel;
  }

  // Keep labels that are already German questions exactly as they are.
  if (raw.endsWith('?') && !isLikelyEnglishQuestion(raw)) {
    return raw;
  }

  const mappedById = KNOWN_QUESTION_BY_ID[item.id];
  if (mappedById) {
    return mappedById;
  }

  return buildGenericGermanQuestion(raw);
}

function itemCategoryRank(item: BrainstormChecklistItem): number {
  if (isPhotoOnlyItem(item)) return 2;
  if (isProtocolSignoffItem(item)) return 1;
  return 0;
}

/**
 * Returns open checklist items ordered with spoken customer questions strictly before photo-only slots,
 * and within each group by status priority (`conflict` -> `missing` -> `needs_human`) and active zone.
 */
export function getOrderedOpenQuestions(
  scopedItems: BrainstormChecklistItem[],
  activeZone: ZoneId | 'all',
  awaitingConfirmationItemIds?: ReadonlySet<string>,
): BrainstormChecklistItem[] {
  // Questions pre-checked in conversation ("Beleg folgt") and questions whose spoken answer waits
  // for the consultant's OK ("Vorschlag · OK offen") leave the card right away.
  const openItems = scopedItems.filter(
    (item) =>
      item.status !== 'filled' &&
      item.pendingAudioEvidenceState !== 'pending' &&
      !awaitingConfirmationItemIds?.has(item.id),
  );

  return [...openItems].sort((a, b) => {
    const catDiff = itemCategoryRank(a) - itemCategoryRank(b);
    if (catDiff !== 0) return catDiff;

    if (activeZone !== 'all') {
      const aInZone = a.zoneId === activeZone ? 0 : 1;
      const bInZone = b.zoneId === activeZone ? 0 : 1;
      if (aInZone !== bInZone) return aInZone - bInZone;
    }

    return (STATUS_PRIORITY[a.status] ?? 3) - (STATUS_PRIORITY[b.status] ?? 3);
  });
}

/**
 * Computes the complete display state for the studio hero card:
 * 1. Spoken question (or "Nochmal fragen" override)
 * 2. Photo-only remaining state ("Noch 2 Fotos offen")
 * 3. End state when all points are filled ("Alles erfasst" + "Oben ✓ tippen zum Abschließen")
 */
export function getQuestionCardState(
  scopedItems: BrainstormChecklistItem[],
  activeZone: ZoneId | 'all',
  askAgainItemId?: string | null,
  awaitingConfirmationItemIds?: ReadonlySet<string>,
): QuestionCardState {
  if (askAgainItemId) {
    const askAgainItem = scopedItems.find(
      (item) =>
        item.id === askAgainItemId &&
        item.status !== 'filled' &&
        item.pendingAudioEvidenceState !== 'pending' &&
        !awaitingConfirmationItemIds?.has(item.id),
    );
    if (askAgainItem && !isPhotoOnlyItem(askAgainItem)) {
      return {
        kind: 'question',
        eyebrow: 'Nochmal fragen',
        headline: formatConciseQuestion(askAgainItem),
        item: askAgainItem,
      };
    }
  }

  const ordered = getOrderedOpenQuestions(scopedItems, activeZone, awaitingConfirmationItemIds);
  if (ordered.length === 0) {
    if (
      awaitingConfirmationItemIds &&
      scopedItems.some(
        (item) => item.status !== 'filled' && awaitingConfirmationItemIds.has(item.id),
      )
    ) {
      return {
        kind: 'complete',
        eyebrow: 'Gespräch',
        headline: 'Alle Fragen geklärt',
        subline: 'Vorschläge warten auf OK',
      };
    }
    if (scopedItems.some((item) => item.pendingAudioEvidenceState === 'pending')) {
      return {
        kind: 'complete',
        eyebrow: 'Gespräch',
        headline: 'Alle Fragen geklärt',
        subline: 'Beleg folgt aus Aufnahme',
      };
    }
    return {
      kind: 'complete',
      eyebrow: 'Begehung vollständig',
      headline: 'Alles erfasst',
      subline: 'Oben ✓ tippen zum Abschließen',
    };
  }

  const firstSpoken = ordered.find(
    (item) => !isPhotoOnlyItem(item) && !isProtocolSignoffItem(item),
  );
  if (firstSpoken) {
    return {
      kind: 'question',
      eyebrow: 'Nächste Frage',
      headline: formatConciseQuestion(firstSpoken),
      item: firstSpoken,
    };
  }

  const openPhotos = ordered.filter((item) => isPhotoOnlyItem(item));
  if (openPhotos.length > 0) {
    return {
      kind: 'photos_only',
      // This card is about the conversation. Open photos are visible in the checklist;
      // asking for them here reads like a question to the customer and makes no sense.
      eyebrow: 'Gespräch',
      headline: 'Alle Fragen geklärt',
      item: openPhotos[0],
    };
  }

  // Only protocol sign-offs (e.g. final signature) remain open
  const signoff = ordered[0];
  return {
    kind: 'question',
    eyebrow: 'Abschluss',
    headline: formatConciseQuestion(signoff),
    item: signoff,
  };
}

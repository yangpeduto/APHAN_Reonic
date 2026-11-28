import type { Status } from '../src/domain.ts';
import type { InputTranscriptSegment, VoiceTranscriptionMode } from '../src/pipeline/types.ts';
import { verifyQuoteIsVerbatim } from '../src/pipeline/verifier.ts';
import { getServerConfig } from './env.ts';
import { generateGeminiJson } from './partners/gemini.ts';
import { transcribeAudioBuffer } from './partners/gradium.ts';
import { lookupNormViaTavily } from './partners/tavily.ts';
import { formatSeconds } from './reonic-loader.ts';

export type LiveChecklistTarget = {
  id: string;
  label: string;
  zoneId?: string;
  status: Status;
  value: string[];
  hasPhotoEvidence?: boolean;
  requiresPhoto?: boolean;
  photoProposal?: string;
  humanEdited?: boolean;
};

export type LiveContextTurn = {
  timestamp: string;
  speaker: string;
  text: string;
};

export type ActiveQuestionContext = {
  itemId: string;
  label: string;
  question: string;
};

export type LiveHazardKind =
  'none' | 'asbestos_roof' | 'old_meter_cabinet' | 'main_fuse_35a' | 'hp_distance_r290';

export type LiveChecklistFieldPatch = {
  itemId: string;
  nextStatus: Status;
  proposedValue: string;
  shortValue: string;
  verbatimQuote: string;
  speakerRole: 'Kunde' | 'Berater (Solo-Notiz)';
  note: string;
  transcriptProposal?: string;
  protectedHumanEdit?: boolean;
  photoStillRequired?: boolean;
  matchedActiveQuestion?: boolean;
};

export type LiveVoiceRiskPatch = {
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
  normSource: 'tavily-live' | 'curated-fallback';
};

export type DetectedChecklistSuggestion = {
  schemaId: 'reonic-pv-heatpump-v1' | 'reonic-wallbox-check-v1';
  label: string;
  detectedScopes: ('solar' | 'heatpump')[];
};

export type LiveVoiceTurnResult = {
  skipped: boolean;
  transcript: string;
  transcriptionMode: VoiceTranscriptionMode | 'direct-text';
  extractionMode: 'live-gemini' | 'deterministic' | 'none';
  detectedChecklist?: DetectedChecklistSuggestion;
  segment?: {
    id: string;
    timestamp: string;
    startSeconds: number;
    speaker: 'homeowner' | 'consultant' | 'voice_note';
    speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)';
    text: string;
  };
  patches: LiveChecklistFieldPatch[];
  risks: LiveVoiceRiskPatch[];
};

type RawCandidateExtraction = {
  speaker?: string;
  updates?: {
    itemId?: string;
    proposedValue?: string;
    verbatimQuote?: string;
    contradictsPhoto?: boolean;
    requiresHumanReview?: boolean;
    hazard?: string;
    reason?: string;
  }[];
};

function isPurePhotoSlotItem(item: LiveChecklistTarget): boolean {
  if (item.requiresPhoto) return true;
  const idLower = item.id.toLowerCase();
  const labelLower = item.label.toLowerCase();
  return (
    idLower.includes('hak-photo') ||
    idLower.includes('outdoor-location') ||
    idLower.includes('connection-photo') ||
    idLower.startsWith('photo_') ||
    idLower.startsWith('photos_') ||
    /\bfotos?\b/.test(labelLower)
  );
}

function valuesClearlyConflict(existingPhotoVal: string, spokenVal: string): boolean {
  const a = existingPhotoVal.toLowerCase();
  const b = spokenVal.toLowerCase();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return false;

  const pairs: [RegExp, RegExp][] = [
    [/speicher|boiler|300\s*l/, /durchlauferhitzer|frischwasser|kein(?:en)?\s*speicher/],
    [
      /frankfurter\s*pfanne|betondachstein/,
      /biberschwanz|schiefer|blech|trapez|wellplatte|holzschindel|bitumen/,
    ],
    [/biberschwanz/, /trapez|blech|schiefer|frankfurter\s*pfanne|holzschindel|bitumen/],
    [/vitocal|wärmepumpe/, /gaskessel|ölkessel|vitodens|buderus|vaillant/],
    [/2022/, /\b(198\d|199\d|200\d|201[0-8])\b/],
    [/heizkörper|plattenheizkörper/, /fußbodenheizung|flächenheizung/],
  ];

  for (const [r1, r2] of pairs) {
    if ((r1.test(a) && r2.test(b)) || (r2.test(a) && r1.test(b))) {
      return true;
    }
  }
  return false;
}

function inferSpeakerFromGermanText(text: string): 'Kunde' | 'Berater (Solo-Notiz)' {
  const l = text.toLowerCase();
  if (
    /\b(wir haben|hier haben wir|unser|unsere|bei uns|ich weiß nicht|unter der spüle|im erdgeschoss|meine frau|mein mann)\b/.test(
      l,
    )
  ) {
    return 'Kunde';
  }
  return 'Berater (Solo-Notiz)';
}

/**
 * Infers which Reonic checklist / trade scopes (`solar`, `heatpump`, `wallbox`) are being
 * discussed across the conversation (ignoring negated mentions like "keine Photovoltaik").
 */
export function detectChecklistFromConversation(
  currentText: string,
  recentSegments: LiveContextTurn[] = [],
): DetectedChecklistSuggestion | undefined {
  const combined = [...recentSegments.map((s) => s.text), currentText]
    .join(' ')
    .toLowerCase()
    .replace(
      /\b(kein|keine|keinen|ohne|nicht|auf keinen fall)\s+(?:\w+\s+){0,2}(photovoltaik\w*|solar\w*|pv\w*|wärmepump\w*|wallbox\w*|ladestation\w*)/g,
      ' ',
    );

  const hasWallbox = /\b(wallbox\w*|ladestation\w*|ladeleistung\w*|elektroauto\w*|e-auto\w*)/.test(
    combined,
  );
  const hasSolar =
    /\b(solar(?:anlage|dach|modul|panel)\w*|photovoltaik\w*|\bpv\b|dachziegel\w*|frankfurter\s*pfanne\w*|biberschwanz\w*|wechselrichter\w*|kwp\b|süddach|hauptdach|garagendach|wellplatten)/.test(
      combined,
    );
  const hasHeatpump =
    /\b(wärmepump\w*|außeneinheit\w*|fußbodenheizung\w*|heizkörper\w*|warmwasser\w*|durchlauferhitzer\w*|vitocal|vorlauftemperatur|aufstellort)/.test(
      combined,
    );

  const scopes: ('solar' | 'heatpump')[] = [];
  if (hasSolar) scopes.push('solar');
  if (hasHeatpump) scopes.push('heatpump');

  if (hasWallbox && !hasSolar && !hasHeatpump) {
    return {
      schemaId: 'reonic-wallbox-check-v1',
      label: 'Wallbox & Elektroinstallation',
      detectedScopes: [],
    };
  }
  if (hasSolar && hasHeatpump) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Kombi: Solar + Wärmepumpe + Wallbox' : 'Kombi: Solar + Wärmepumpe',
      detectedScopes: scopes,
    };
  }
  if (hasHeatpump) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Wärmepumpe + Wallbox' : 'Wärmepumpe & Heizung',
      detectedScopes: ['heatpump'],
    };
  }
  if (hasSolar) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Photovoltaik + Wallbox' : 'Photovoltaik & Dach',
      detectedScopes: ['solar'],
    };
  }
  return undefined;
}

function findMatchingSentenceOrClause(fullText: string, pattern: RegExp): string {
  const clauses = fullText
    .split(/(?<=[.!?])\s+|(?<!\d),(?!\d)\s*|\s*[;–—]\s*/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 5);
  const matches = clauses.filter((cl) => pattern.test(cl));
  if (matches.length > 0) {
    const hasSelfCorrection =
      /\b(moment|blödsinn|ach\s*nein|korrektur|stimmt\s*nicht|doch)\b/i.test(fullText);
    return hasSelfCorrection ? matches[matches.length - 1] : matches[0];
  }
  const m = fullText.match(pattern);
  if (!m || m.index === undefined) return fullText.trim();
  const start = Math.max(0, fullText.lastIndexOf(' ', Math.max(0, m.index - 18)));
  const endSpace = fullText.indexOf(' ', Math.min(fullText.length, m.index + m[0].length + 28));
  const end = endSpace === -1 ? fullText.length : endSpace;
  return fullText.slice(start, end).trim();
}

const QUESTION_STOPWORDS = new Set([
  'wie',
  'was',
  'wer',
  'wo',
  'wann',
  'welche',
  'welcher',
  'welches',
  'welchem',
  'welchen',
  'viel',
  'viele',
  'groß',
  'gross',
  'hoch',
  'ist',
  'sind',
  'wird',
  'werden',
  'hat',
  'haben',
  'gibt',
  'es',
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'einen',
  'einem',
  'im',
  'in',
  'am',
  'an',
  'auf',
  'bei',
  'beim',
  'für',
  'mit',
  'von',
  'vom',
  'zu',
  'zum',
  'zur',
  'aktuell',
  'vor',
  'soll',
  'sollen',
  'muss',
  'kann',
  'können',
  'liegt',
  'liegen',
  'steht',
  'sie',
  'ihr',
  'ihre',
  'uns',
  'wir',
  'haus',
  'gebäude',
  'thema',
  'stimmt',
  'oder',
]);

function extractTopicTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !QUESTION_STOPWORDS.has(t));
}

function tokensOverlapStem(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) return true;
  if (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) return true;
  return false;
}

/**
 * Detects whether `utterance` asks (verbatim or in natural paraphrase) the question currently
 * displayed on the Studio question card (`activeQuestion`).
 */
export function doesTextAskQuestion(
  utterance: string,
  activeQuestion?: ActiveQuestionContext | null,
): boolean {
  if (!activeQuestion) return false;
  const trimmed = utterance.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  const looksInterrogative =
    trimmed.includes('?') ||
    /^(wie|was|wo|wann|welche[rsnm]?|gibt\s+es|ist\b|sind\b|steht\b|haben\s+sie|habt\s+ihr|muss\b|soll\b|kann\b|können\b|liegt\b|stimmt\b)/i.test(
      trimmed,
    ) ||
    /\b(wie\s+viel|wie\s+groß|wie\s+hoch|wie\s+steil|wie\s+sieht\s+es|was\s+stimmt|oder\s+\S+.*\?)/i.test(
      lower,
    );

  if (!looksInterrogative) return false;

  const topicTokens = Array.from(
    new Set([
      ...extractTopicTokens(activeQuestion.question),
      ...extractTopicTokens(activeQuestion.label),
    ]),
  );
  if (topicTokens.length === 0) return false;

  const utterTokens = extractTopicTokens(trimmed);
  const matchedCount = topicTokens.filter((qt) =>
    utterTokens.some((ut) => tokensOverlapStem(qt, ut)),
  ).length;

  return matchedCount >= 1;
}

const GERMAN_NUMBER_WORDS: [RegExp, string][] = [
  [/\bdreiundsechzig\b/i, '63'],
  [/\bsechzig\b/i, '60'],
  [/\bfünfzig\b/i, '50'],
  [/\bvierzig\b/i, '40'],
  [/\bfünfunddreißig\b/i, '35'],
  [/\bzweiunddreißig\b/i, '32'],
  [/\bfünfundzwanzig\b/i, '25'],
  [/\bzweiundzwanzig\b/i, '22'],
  [/\bzwanzig\b/i, '20'],
  [/\bsechzehn\b/i, '16'],
  [/\bfünfzehn\b/i, '15'],
  [/\bzwölf\b/i, '12'],
  [/\belf\b/i, '11'],
  [/\bzehn\b/i, '10'],
  [/\bneun\b/i, '9'],
  [/\bacht\b/i, '8'],
  [/\bsieben\b/i, '7'],
  [/\bsechs\b/i, '6'],
  [/\bfünf\b/i, '5'],
  [/\bvier\b/i, '4'],
  [/\bdrei\b/i, '3'],
  [/\bzwei\b/i, '2'],
  [/\beineinhalb\b|\banderthalb\b/i, '1,5'],
];

function extractSpokenNumber(text: string): string | null {
  const digitMatch = text.match(/\b(\d{1,4}(?:[.,]\d{1,2})?)\b/);
  if (digitMatch) return digitMatch[1];
  for (const [pattern, digits] of GERMAN_NUMBER_WORDS) {
    if (pattern.test(text)) return digits;
  }
  return null;
}

function isYesNoQuestionText(q: ActiveQuestionContext): boolean {
  const combined = `${q.question} ${q.label}`.trim();
  if (/\boder\b/i.test(q.question)) return false;
  return (
    /^(ist|sind|steht|gibt\s+es|kann|können|muss|müssen|soll|sollen|liegt|liegen|haben\s+sie|besitzen)\b/i.test(
      q.question.trim(),
    ) ||
    /\b(denkmalschutz|eigentümer|ownership|heritage|scaffolding|gerüst|energiemanagement|energy\s+management|solar\s*thermal|solarthermie|competing\s+offer|vergleichsangebot|balkonkraftwerk|merging|zusammengelegt|zählerwechsel|meter\s+change|apply\s+for\s+a\s+meter)\b/i.test(
      combined,
    )
  );
}

function isSignatureTarget(item: Pick<LiveChecklistTarget, 'id' | 'label'>): boolean {
  return /\b(signature|unterschrift)\b/i.test(`${item.id} ${item.label}`);
}

function splitQuestionAndAnswerInSameSegment(text: string): {
  leadingQuestion: string | null;
  answerPart: string;
  pureQuestionOnly: boolean;
} {
  const trimmed = text.trim();
  if (!trimmed.includes('?')) {
    return { leadingQuestion: null, answerPart: trimmed, pureQuestionOnly: false };
  }
  const lastQIdx = trimmed.lastIndexOf('?');
  const beforeQ = trimmed.slice(0, lastQIdx + 1).trim();
  const afterQ = trimmed
    .slice(lastQIdx + 1)
    .replace(/^[\s—–\-:;,.]+/, '')
    .trim();
  if (!afterQ) {
    return { leadingQuestion: beforeQ, answerPart: '', pureQuestionOnly: true };
  }
  return { leadingQuestion: beforeQ, answerPart: afterQ, pureQuestionOnly: false };
}

function matchAnswerToActiveQuestion(params: {
  answerText: string;
  activeQuestion: ActiveQuestionContext;
  targetItem: LiveChecklistTarget;
  questionWasJustAsked: boolean;
}): NonNullable<RawCandidateExtraction['updates']>[number] | null {
  const { answerText, activeQuestion, targetItem, questionWasJustAsked } = params;
  if (isPurePhotoSlotItem(targetItem) || isSignatureTarget(targetItem)) return null;

  const cleanAnswer = answerText.trim();
  if (!cleanAnswer || cleanAnswer.endsWith('?')) return null;

  const lower = cleanAnswer.toLowerCase();
  const qCombined =
    `${activeQuestion.itemId} ${activeQuestion.label} ${activeQuestion.question}`.toLowerCase();
  const existingPhoto = targetItem.photoProposal || targetItem.value.join(' ');

  // 1. Conflict clarification ("Warmwasserspeicher oder Durchlauferhitzer — was stimmt?")
  const conflictMatch = activeQuestion.question.match(
    /^(.+?)\s+oder\s+(.+?)\s*[—–-]\s*was\s+stimmt/i,
  );
  if (conflictMatch) {
    const optA = conflictMatch[1].trim();
    const optB = conflictMatch[2].trim();
    const tokensA = extractTopicTokens(optA);
    const tokensB = extractTopicTokens(optB);
    const ansTokens = extractTopicTokens(cleanAnswer);
    const hitsA = tokensA.some((t) => ansTokens.some((at) => tokensOverlapStem(t, at)));
    const hitsB = tokensB.some((t) => ansTokens.some((at) => tokensOverlapStem(t, at)));
    if (hitsA !== hitsB) {
      const chosen = hitsA ? optA : optB;
      return {
        itemId: targetItem.id,
        proposedValue: chosen,
        verbatimQuote: cleanAnswer,
        contradictsPhoto: Boolean(
          targetItem.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, chosen),
        ),
      };
    }
  }

  // 2. Yes / No questions (e.g. Denkmalschutz, Eigentümer, Gerüst, Energiemanagement, Zählerschrank-Tausch)
  if (isYesNoQuestionText(activeQuestion)) {
    const isClearYes =
      /^(ja\b|jawoll\b|genau\b|stimmt\b|natürlich\b|auf\s+jeden\s+fall\b|selbstverständlich\b|gerne\b|klar\b)/i.test(
        cleanAnswer,
      ) ||
      (questionWasJustAsked &&
        /\b(ja|gewünscht|vorhanden|eigentümer|möglich)\b/i.test(lower) &&
        !/\b(nein|nicht|kein|keine)\b/i.test(lower));
    const isClearNo =
      /^(nein\b|nee\b|ne\b|leider\s+nicht\b|auf\s+keinen\s+fall\b|überhaupt\s+nicht\b|gar\s+nicht\b)/i.test(
        cleanAnswer,
      ) || /\b(kein|keine|keinen|nicht\s+vorhanden|steht\s+nicht|nicht\s+nötig)\b/i.test(lower);

    if (isClearYes !== isClearNo) {
      const val = isClearYes ? 'Ja' : 'Nein';
      const isMeterReplacementYes =
        isClearYes && /meter_cabinet|meter-cabinet|zählerschrank/i.test(qCombined);
      return {
        itemId: targetItem.id,
        proposedValue: val,
        verbatimQuote: cleanAnswer,
        requiresHumanReview: isMeterReplacementYes,
        hazard: isMeterReplacementYes ? 'old_meter_cabinet' : 'none',
      };
    }
  }

  // 3. Numeric / unit questions (Ampere, kWp, kW, Meter, Grad, Zählernummer)
  const spokenNum = extractSpokenNumber(cleanAnswer);
  if (spokenNum) {
    if (/ampere|hauptsicherung|nennstrom|main_fuse/i.test(qCombined)) {
      if (questionWasJustAsked || /\b(\d+\s*a\b|ampere)\b/i.test(cleanAnswer)) {
        const numVal = Number(spokenNum.replace(',', '.'));
        const is35 = numVal > 0 && numVal <= 35;
        const isImplausible = numVal > 125;
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum} A`,
          verbatimQuote: cleanAnswer,
          requiresHumanReview: is35 || isImplausible,
          hazard: is35 ? 'main_fuse_35a' : 'none',
        };
      }
    }
    if (/kwp|anlagengröße|system\s+size/i.test(qCombined)) {
      if (questionWasJustAsked || /\bkwp\b|\bkilowatt/i.test(cleanAnswer)) {
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum} kWp`,
          verbatimQuote: cleanAnswer,
        };
      }
    }
    if (/ladeleistung|charging\s+power|wallbox/i.test(qCombined)) {
      if (questionWasJustAsked || /\bkw\b|\bkilowatt/i.test(cleanAnswer)) {
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum} kW`,
          verbatimQuote: cleanAnswer,
        };
      }
    }
    if (/abstand|nachbar|neighbour|distance/i.test(qCombined)) {
      if (questionWasJustAsked || /\b(m|meter)\b/i.test(cleanAnswer)) {
        const numVal = Number(spokenNum.replace(',', '.'));
        const under3m = Number.isFinite(numVal) && numVal < 3;
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum} m`,
          verbatimQuote: cleanAnswer,
          requiresHumanReview: under3m,
          hazard: under3m ? 'hp_distance_r290' : 'none',
        };
      }
    }
    if (/dachneigung|roof\s+pitch|steil/i.test(qCombined)) {
      if (questionWasJustAsked || /grad|°/i.test(cleanAnswer)) {
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum}°`,
          verbatimQuote: cleanAnswer,
        };
      }
    }
  }

  // 4. Direct concise answer right after the displayed question was explicitly asked
  if (questionWasJustAsked) {
    const stripped = cleanAnswer
      .replace(
        /^(also|ähm?|nun|ja\s+also|wir\s+haben\s+hier|das\s+ist|das\s+sind|ungefähr|etwa|circa)\s+/i,
        '',
      )
      .replace(/[.!]+$/, '')
      .trim();
    const wordCount = stripped.split(/\s+/).filter(Boolean).length;
    const isFillerOnly = /^(ok|okay|gut|moment|warte|hm+|ähm?|ach\s+so|alles\s+klar)$/i.test(
      stripped,
    );
    if (stripped.length >= 2 && stripped.length <= 52 && wordCount <= 8 && !isFillerOnly) {
      const formatted = stripped.charAt(0).toUpperCase() + stripped.slice(1);
      return {
        itemId: targetItem.id,
        proposedValue: formatted,
        verbatimQuote: cleanAnswer,
        contradictsPhoto: Boolean(
          targetItem.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, formatted),
        ),
      };
    }
  }

  return null;
}

/**
 * Zero-latency deterministic German extractor used in offline/mock tests (`DEMO_FORCE_MOCK=1`)
 * and as a resilient fallback when LLM calls time out. Every quote is sliced directly from `text`!
 */
export function extractDeterministicLiveTurn(
  text: string,
  items: LiveChecklistTarget[],
  options?: {
    activeQuestion?: ActiveQuestionContext | null;
    recentSegments?: LiveContextTurn[];
  },
): RawCandidateExtraction {
  const updates: NonNullable<RawCandidateExtraction['updates']> = [];
  const qaSplit = splitQuestionAndAnswerInSameSegment(text);
  if (qaSplit.pureQuestionOnly) {
    return { speaker: 'Berater (Solo-Notiz)', updates: [] };
  }

  const effectiveText = qaSplit.leadingQuestion ? qaSplit.answerPart : text;
  const lower = effectiveText.toLowerCase();

  const findItem = (matcher: RegExp) => items.find((it) => matcher.test(`${it.id} ${it.label}`));

  // 1. Wärmeverteilung (Fußbodenheizung / Heizkörper)
  if (/fußbodenheizung|flächenheizung|heizkörper|radiator/.test(lower)) {
    const target = findItem(/heat-distribution|wärmeverteilung|heizkörper|heating_distribution/i);
    if (target) {
      const hasUfh = /fußbodenheizung|flächenheizung/.test(lower);
      const hasRad = /heizkörper|radiator/.test(lower);
      const val =
        hasUfh && hasRad
          ? 'Fußbodenheizung & Heizkörper kombiniert'
          : hasUfh
            ? 'Fußbodenheizung'
            : 'Heizkörper';
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /fußbodenheizung|flächenheizung|heizkörper|radiator/i,
        ),
      });
    }
  }

  // 2. Warmwasser (Durchlauferhitzer / Frischwasserstation / Speicher)
  if (
    /durchlauferhitzer|frischwasserstation|warmwasserspeicher|standsicher|300\s*l|200\s*l|warmwasser/.test(
      lower,
    )
  ) {
    const target = findItem(/hot-water|hot_water|warmwasser/i);
    if (target) {
      const negatedTank = /kein(?:en)?\s+(?:\w+\s+)?(?:warmwasser)?speicher/.test(lower);
      const isInstant = /durchlauferhitzer|frischwasserstation/.test(lower);
      const isTank = !negatedTank && /warmwasserspeicher|speicher|300\s*l|200\s*l/.test(lower);
      if (isInstant || isTank || negatedTank) {
        const val = /frischwasserstation/.test(lower)
          ? 'Frischwasserstation'
          : isInstant || negatedTank
            ? 'Durchlauferhitzer'
            : 'Warmwasserspeicher';
        const existingPhoto = target.photoProposal || target.value.join(' ');
        updates.push({
          itemId: target.id,
          proposedValue: val,
          verbatimQuote: findMatchingSentenceOrClause(
            effectiveText,
            /durchlauferhitzer|frischwasserstation|warmwasserspeicher|speicher|warmwasser/i,
          ),
          contradictsPhoto: Boolean(
            target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
          ),
        });
      }
    }
  }

  // 3. Aufstellort / Außenbereich / Abstand
  if (
    /aufstellort|außeneinheit|(?:wärmepumpe|gerät|anlage|stehen|stellen|montieren).*(?:einfahrt|vorgarten|hauswand|gartenseite|nachbar|grenze|lichtschacht)|(?:einfahrt|hauswand|gartenseite).*(?:abstand|meter|nachbar|lichtschacht)/.test(
      lower,
    )
  ) {
    const target = findItem(/outdoor-location|outdoor|aufstellort/i);
    if (target) {
      const under3m =
        /(unter\s*[23]\s*m|anderthalb\s*meter|eineinhalb\s*meter|\b[012](?:[.,]\d+)?\s*(?:m|meter)\b.*(?:abstand|grenze|fenster|lichtschacht)|direkt\s*am\s*lichtschacht)/.test(
          lower,
        );
      const distMatch = effectiveText.match(
        /(\d+(?:[.,]\d+)?\s*(?:m|Meter)\b|anderthalb\s*Meter)/i,
      );
      const locLabel = /einfahrt/i.test(effectiveText)
        ? 'Neben Einfahrt'
        : /garten/i.test(effectiveText)
          ? 'Gartenseite'
          : /hauswand/i.test(effectiveText)
            ? 'An Außenwand'
            : 'Außenbereich dokumentiert';
      const val = distMatch ? `${locLabel} (${distMatch[1]} Abstand)` : locLabel;
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /aufstellort|außeneinheit|einfahrt|garten|hauswand|anderthalb|lichtschacht/i,
        ),
        requiresHumanReview: under3m,
        hazard: under3m ? 'hp_distance_r290' : 'none',
      });
    }
  }

  // 4. Hauptdach / Dachziegel
  if (
    /frankfurter\s*pfanne|biberschwanz|tonziegel|schiefer|blechdach|trapezblech|holzschindel|bitumen/.test(
      lower,
    )
  ) {
    const target = findItem(/roof-main|roof_tile|tile\s+type|hauptdach|dacheindeckung/i);
    if (target) {
      const clause = findMatchingSentenceOrClause(
        effectiveText,
        /frankfurter\s*pfanne|biberschwanz|tonziegel|schiefer|blechdach|trapezblech|holzschindel|bitumen/i,
      );
      const clLower = clause.toLowerCase();
      const val = /biberschwanz/.test(clLower)
        ? 'Biberschwanzziegel'
        : /schiefer/.test(clLower)
          ? 'Schieferdeckung'
          : /trapezblech|blechdach/.test(clLower)
            ? 'Trapezblech'
            : /holzschindel/.test(clLower)
              ? 'Holzschindeln'
              : /bitumen/.test(clLower)
                ? 'Bitumenschindeln'
                : /tonziegel/.test(clLower)
                  ? 'Tonziegel'
                  : 'Frankfurter Pfanne';
      const existingPhoto = target.photoProposal || target.value.join(' ');
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: clause,
        contradictsPhoto: Boolean(
          target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
        ),
      });
    }
  }

  // 5. Garage / Asbest / Wellplatten (inkl. phonetischer STT-Varianten wie "Ethanit")
  if (/eternit|ethanit|asbest|faserzement|wellplatten/.test(lower)) {
    const target = findItem(/roof-garage|garage|nebendach|anbau/i) ?? findItem(/roof_main|roof/i);
    if (target) {
      updates.push({
        itemId: target.id,
        proposedValue: 'Faserzement-Wellplatten · Asbestprüfung',
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /eternit|ethanit|asbest|faserzement|wellplatten/i,
        ),
        requiresHumanReview: true,
        hazard: 'asbestos_roof',
      });
    }
  }

  // 6. Zählerschrank / Schraubsicherungen / SLS / ÜSS
  if (
    /zählerschrank|schraubsicherung|diazed|holztafel|überspannungsschutz|über\s*spannungsschutz|sls/.test(
      lower,
    )
  ) {
    const target = findItem(/meter-cabinet|meter_cabinet|zählerschrank/i);
    if (target) {
      const isOld =
        /schraubsicherung|diazed|holztafel|kein\s*sls|kein(?:en)?\s*überspannung|überspannungsschutz\s+haben\s+wir\s+keinen|fehlt|alt/.test(
          lower,
        );
      updates.push({
        itemId: target.id,
        proposedValue: isOld
          ? 'Schraubsicherungen · Austausch prüfen'
          : 'Zählerschrank modernisiert (SLS/ÜSS)',
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /zählerschrank|schraubsicherung|diazed|holztafel|überspannungsschutz|über\s*spannungsschutz|sls/i,
        ),
        requiresHumanReview: isOld,
        hazard: isOld ? 'old_meter_cabinet' : 'none',
      });
    }
  }

  // 7. Hauptsicherung / SLS-Nennstrom (eigenes Textfeld) vs. Hausanschlusskasten (HAK-Foto)
  const ampMatch = effectiveText.match(
    /\b(\d{2,3})\s*(?:a\b|ampere\b)|(fünfunddreißig|dreiundsechzig|fünfzig|sechzig|vierzig)\s*ampere/i,
  );
  if (ampMatch) {
    const fuseItem = findItem(/main_fuse|hauptsicherung|nennstrom/i);
    if (fuseItem && !isPurePhotoSlotItem(fuseItem)) {
      const spokenAmp = extractSpokenNumber(ampMatch[0]) ?? '63';
      const ampNum = Number(spokenAmp);
      const is35 = ampNum > 0 && ampNum <= 35;
      updates.push({
        itemId: fuseItem.id,
        proposedValue: `${spokenAmp} A`,
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /\d{2,3}\s*(?:a\b|ampere)|ampere/i,
        ),
        requiresHumanReview: is35 || ampNum > 125,
        hazard: is35 ? 'main_fuse_35a' : 'none',
      });
    }
  }

  if (
    /hausanschlusskasten|\bhak\b|35\s*a|fünfunddreißig\s*ampere|63\s*a|dreiundsechzig\s*ampere|panzersicherung|plombe|verplombt/.test(
      lower,
    )
  ) {
    const target = findItem(/hak-photo|house_connection|service\s+connection|hausanschluss/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      const is35A = /35\s*a|fünfunddreißig\s*ampere/i.test(effectiveText);
      const is63A = /63\s*a|dreiundsechzig\s*ampere/i.test(effectiveText);
      const val = is35A
        ? 'HAK 35 A genannt (Engpass prüfen)'
        : is63A
          ? 'HAK 63 A genannt'
          : 'HAK-Position im Gespräch genannt';
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /hausanschlusskasten|\bhak\b|35\s*a|fünfunddreißig|63\s*a|verplombt/i,
        ),
        requiresHumanReview: is35A,
        hazard: is35A ? 'main_fuse_35a' : 'none',
      });
    }
  }

  // 8. Typenschild / Kessel / Baujahr (nicht auslösen, wenn Baujahr zu Dach/Eternit gehört!)
  const hasHeatingBrand =
    /typenschild|vitocal|vitodens|wie\s*todens|vaillant|buderus|heizkessel|gaskessel|ölkessel/.test(
      lower,
    );
  const hasStandaloneBoilerYear =
    /baujahr\s*(?:19|20)\d{2}/.test(lower) &&
    !/eternit|ethanit|wellplatten|garage|dach/.test(lower);
  if (hasHeatingBrand || hasStandaloneBoilerYear) {
    const target = findItem(/nameplate|typenschild|heating_system/i);
    if (target) {
      const yearMatch = effectiveText.match(/baujahr\s*((?:19|20)\d{2})/i);
      const brandMatch = effectiveText.match(
        /\b(Vitocal\s*[\w-]+|Vitodens\s*[\w-]+|Vaillant\s*[\w-]*|Buderus\s*[\w-]*|Gaskessel|Ölkessel)\b/i,
      );
      const val =
        [brandMatch?.[1]?.trim(), yearMatch ? `Bj. ${yearMatch[1]}` : '']
          .filter(Boolean)
          .join(' · ') || 'Gerätedaten im Gespräch genannt';
      const existingPhoto = target.photoProposal || target.value.join(' ');
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /typenschild|baujahr|vitocal|vitodens|vaillant|buderus|gaskessel|ölkessel/i,
        ),
        contradictsPhoto: Boolean(
          target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
        ),
      });
    }
  }

  // 9. Fokus-Matcher: Aktuell auf der Karte angezeigte Frage (besonders wenn gerade gestellt!)
  const activeQuestion = options?.activeQuestion;
  if (activeQuestion && !updates.some((u) => u.itemId === activeQuestion.itemId)) {
    const targetItem = items.find((it) => it.id === activeQuestion.itemId);
    if (targetItem) {
      const askedInline = Boolean(
        qaSplit.leadingQuestion && doesTextAskQuestion(qaSplit.leadingQuestion, activeQuestion),
      );
      const askedInRecent = Boolean(
        (options?.recentSegments ?? [])
          .slice(-2)
          .some((seg) => doesTextAskQuestion(seg.text, activeQuestion)),
      );
      const matched = matchAnswerToActiveQuestion({
        answerText: effectiveText,
        activeQuestion,
        targetItem,
        questionWasJustAsked: askedInline || askedInRecent,
      });
      if (matched) {
        updates.unshift(matched);
      }
    }
  }

  return {
    speaker: inferSpeakerFromGermanText(effectiveText),
    updates,
  };
}

async function buildRiskForHazard(
  hazard: LiveHazardKind,
  itemId: string,
): Promise<LiveVoiceRiskPatch | null> {
  if (hazard === 'none') return null;

  if (hazard === 'asbestos_roof') {
    const cite = await lookupNormViaTavily('asbestos');
    return {
      id: `risk-live-asbestos-${itemId}`,
      relatedItemId: itemId,
      severity: 'high',
      title: 'Asbestverdacht Faserzement-Wellplatten',
      explanation:
        'Im Gespräch wurden ältere Wellplatten/Eternit erwähnt. Montageverbot ohne Schadstofffreigabe (Baujahr vor 1993 prüfen).',
      costMinEur: 1800,
      costMaxEur: 4200,
      normCode: cite.normCode || 'TRGS 519 · GefStoffV Anhang II Nr. 1',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'old_meter_cabinet') {
    const cite = await lookupNormViaTavily('meter_cabinet');
    return {
      id: `risk-live-cabinet-${itemId}`,
      relatedItemId: itemId,
      severity: 'high',
      title: 'Zählerschrank erneuern oder nachrüsten',
      explanation:
        'Alte Schraubsicherungen bzw. fehlender SLS/ÜSS im Gespräch genannt: führt ohne Umbau zum Baustopp bei Inbetriebnahme.',
      costMinEur: 1500,
      costMaxEur: 3500,
      normCode: cite.normCode || 'VDE-AR-N 4100 / DIN VDE 0100-443',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'main_fuse_35a') {
    const cite = await lookupNormViaTavily('main_fuse_diversity');
    return {
      id: `risk-live-hak35-${itemId}`,
      relatedItemId: itemId,
      severity: 'medium',
      title: 'Hausanschluss 35 A: Leistungserhöhung prüfen',
      explanation:
        'Bei 35 A Hauptsicherung mit Wärmepumpe, PV oder Wallbox droht ein Gleichzeitigkeitsengpass; Freigabe des Netzbetreibers auf 50/63 A kalkulieren.',
      costMinEur: 900,
      costMaxEur: 2200,
      normCode: cite.normCode || 'VDE-AR-N 4100 · § 14a EnWG',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'hp_distance_r290') {
    const cite = await lookupNormViaTavily('heat_pump_noise');
    return {
      id: `risk-live-r290-${itemId}`,
      relatedItemId: itemId,
      severity: 'medium',
      title: 'Aufstellort Wärmepumpe: Schutzbereich & Schallschutz',
      explanation:
        'Geringer Abstand zu Nachbargrenze, Fenster oder Kellerlichtschacht genannt. R290-Schutzzone und TA-Lärm vor Angebot messen.',
      costMinEur: 800,
      costMaxEur: 2000,
      normCode: cite.normCode || 'TA Lärm · Schutzbereich Kältemittel R290',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  return null;
}

async function applyVerifiedCandidateExtraction(params: {
  transcript: string;
  startSec: number;
  timestamp: string;
  segId: string;
  transcriptionMode: LiveVoiceTurnResult['transcriptionMode'];
  extractionMode: LiveVoiceTurnResult['extractionMode'];
  rawExtracted: RawCandidateExtraction | null;
  checklistItems: LiveChecklistTarget[];
  recentSegments?: LiveContextTurn[];
  activeQuestion?: ActiveQuestionContext | null;
}): Promise<LiveVoiceTurnResult> {
  const {
    transcript,
    startSec,
    timestamp,
    segId,
    transcriptionMode,
    extractionMode,
    rawExtracted,
    checklistItems,
    recentSegments,
    activeQuestion,
  } = params;

  const speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)' =
    typeof rawExtracted?.speaker === 'string' &&
    rawExtracted.speaker.toLowerCase().includes('kunde')
      ? 'Kunde'
      : rawExtracted?.speaker
        ? 'Berater (Solo-Notiz)'
        : inferSpeakerFromGermanText(transcript);

  const segmentForVerifier: InputTranscriptSegment = {
    id: segId,
    speaker: speakerLabel === 'Kunde' ? 'homeowner' : 'voice_note',
    startSeconds: startSec,
    timestamp,
    text: transcript,
  };

  const itemById = new Map(checklistItems.map((it) => [it.id, it]));
  const patches: LiveChecklistFieldPatch[] = [];
  const risks: LiveVoiceRiskPatch[] = [];
  const seenItemIds = new Set<string>();

  for (const rawUpd of rawExtracted?.updates ?? []) {
    const itemId = String(rawUpd.itemId ?? '').trim();
    if (!itemId || seenItemIds.has(itemId)) continue;
    const target = itemById.get(itemId);
    if (!target) continue;

    const proposedValue = String(rawUpd.proposedValue ?? '')
      .replace(/\s+[—–]\s+|—/g, ': ')
      .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
      .trim();
    const quote = String(rawUpd.verbatimQuote ?? '').trim();
    const minQuoteLen = (recentSegments?.length ?? 0) > 0 || activeQuestion ? 2 : 4;
    const normQuote = quote
      .toLowerCase()
      .replace(/[„“”"‚‘’']/g, '')
      .trim();
    const isShortVerbatim =
      normQuote.length >= minQuoteLen &&
      transcript
        .toLowerCase()
        .replace(/[„“”"‚‘’']/g, '')
        .includes(normQuote);
    if (!proposedValue || !(verifyQuoteIsVerbatim(quote, segmentForVerifier) || isShortVerbatim)) {
      continue;
    }

    seenItemIds.add(itemId);
    const matchedActiveQuestion = Boolean(activeQuestion && activeQuestion.itemId === target.id);

    // Hard Guardrail: Human edits are NEVER silently overwritten or given stale new risk cards!
    if (target.humanEdited) {
      patches.push({
        itemId: target.id,
        nextStatus: target.status,
        proposedValue: target.value[0] ?? proposedValue,
        shortValue: target.value[0] ?? proposedValue,
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note: `Manuelle Klärung bleibt geschützt. Neuer Gesprächshinweis (${timestamp}): „${quote}“`,
        protectedHumanEdit: true,
        matchedActiveQuestion,
      });
      continue;
    }

    const hazardRaw = String(rawUpd.hazard ?? 'none') as LiveHazardKind;
    const validHazard: LiveHazardKind =
      hazardRaw === 'asbestos_roof' ||
      hazardRaw === 'old_meter_cabinet' ||
      hazardRaw === 'main_fuse_35a' ||
      hazardRaw === 'hp_distance_r290'
        ? hazardRaw
        : 'none';

    if (validHazard !== 'none') {
      const riskPatch = await buildRiskForHazard(validHazard, target.id);
      if (riskPatch) risks.push(riskPatch);
    }

    // Hard Guardrail: Pure photo slots stay `missing` (or `needs_human` on hazard) without faking a photo
    if (isPurePhotoSlotItem(target) && !target.hasPhotoEvidence) {
      const nextStatus: Status = validHazard !== 'none' ? 'needs_human' : 'missing';
      patches.push({
        itemId: target.id,
        nextStatus,
        proposedValue: '',
        shortValue:
          validHazard !== 'none'
            ? `${proposedValue} · Foto fehlt`
            : 'Sprachhinweis notiert · Foto fehlt',
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note: `Im Gespräch genannt (${timestamp}): „${quote}“. Pflichtfoto muss weiterhin aufgenommen werden.`,
        photoStillRequired: true,
        matchedActiveQuestion,
      });
      continue;
    }

    const existingPhotoText = target.photoProposal || target.value.join(', ');
    const isConflict =
      Boolean(target.hasPhotoEvidence) &&
      target.status !== 'conflict' &&
      (Boolean(rawUpd.contradictsPhoto) || valuesClearlyConflict(existingPhotoText, proposedValue));

    if (isConflict) {
      patches.push({
        itemId: target.id,
        nextStatus: 'conflict',
        proposedValue,
        shortValue: 'Foto & Aussage widersprüchlich',
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        transcriptProposal: proposedValue,
        note:
          rawUpd.reason
            ?.replace(/\s+[—–]\s+|—/g, ': ')
            .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
            .trim() ||
          `Widerspruch erkannt: Foto zeigt „${existingPhotoText}“, ${speakerLabel === 'Kunde' ? 'Kunde' : 'Berater'} sagt bei ${timestamp}: „${quote}“.`,
        matchedActiveQuestion,
      });
      continue;
    }

    if (Boolean(rawUpd.requiresHumanReview) || validHazard !== 'none') {
      patches.push({
        itemId: target.id,
        nextStatus: 'needs_human',
        proposedValue,
        shortValue:
          proposedValue.length > 38
            ? `${proposedValue.slice(0, 35)}…`
            : `${proposedValue} · prüfen`,
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note:
          rawUpd.reason
            ?.replace(/\s+[—–]\s+|—/g, ': ')
            .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
            .trim() ||
          `Fachprüfung aus Gespräch (${timestamp}) vorgemerkt: „${quote}“.`,
        matchedActiveQuestion,
      });
      continue;
    }

    patches.push({
      itemId: target.id,
      nextStatus: 'filled',
      proposedValue,
      shortValue: proposedValue.length > 40 ? `${proposedValue.slice(0, 37)}…` : proposedValue,
      verbatimQuote: quote,
      speakerRole: speakerLabel,
      note:
        rawUpd.reason?.trim() || `Automatisch aus Live-Gespräch (${timestamp}) belegt: „${quote}“.`,
      matchedActiveQuestion,
    });
  }

  const detectedChecklist = detectChecklistFromConversation(transcript, recentSegments);

  return {
    skipped: false,
    transcript,
    transcriptionMode,
    extractionMode,
    detectedChecklist,
    segment: {
      id: segId,
      timestamp,
      startSeconds: startSec,
      speaker: segmentForVerifier.speaker,
      speakerLabel,
      text: transcript,
    },
    patches,
    risks,
  };
}

function advanceChecklistSnapshot(
  items: LiveChecklistTarget[],
  patches: LiveChecklistFieldPatch[],
): LiveChecklistTarget[] {
  if (patches.length === 0) return items;
  return items.map((it) => {
    const p = patches.find((patch) => patch.itemId === it.id);
    if (!p || it.humanEdited || p.protectedHumanEdit) return it;
    if (p.photoStillRequired) {
      return { ...it, status: p.nextStatus };
    }
    return {
      ...it,
      status: p.nextStatus,
      value:
        p.nextStatus === 'conflict' && it.photoProposal
          ? [it.photoProposal, p.proposedValue]
          : [p.proposedValue],
    };
  });
}

function buildActiveQuestionPromptBlock(
  activeQuestion: ActiveQuestionContext | null | undefined,
  transcript: string,
  recentSegments?: LiveContextTurn[],
): { block: string; wasJustAsked: boolean } {
  if (!activeQuestion) return { block: '', wasJustAsked: false };
  const qaSplit = splitQuestionAndAnswerInSameSegment(transcript);
  const askedInline = Boolean(
    qaSplit.leadingQuestion && doesTextAskQuestion(qaSplit.leadingQuestion, activeQuestion),
  );
  const askedInRecent = Boolean(
    (recentSegments ?? []).slice(-2).some((seg) => doesTextAskQuestion(seg.text, activeQuestion)),
  );
  const wasJustAsked = askedInline || askedInRecent;
  const block = [
    'AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM:',
    JSON.stringify({
      itemId: activeQuestion.itemId,
      label: activeQuestion.label,
      question: activeQuestion.question,
      beraterHatDieseFrageSoebenGestellt: wasJustAsked,
    }),
  ].join('\n');
  return { block, wasJustAsked };
}

/**
 * Real-time Continuous Conversation -> Checklist Auto-Sorter:
 * 1. Transcribes spoken audio chunk via Gradium EU ASR (or Gemini Audio fallback).
 * 2. Extracts structured checklist updates via Gemini Flash (`thinkingLevel: 'MINIMAL'`) with deterministic fallback.
 * 3. Enforces hard guardrails:
 *    - `verifyQuoteIsVerbatim` (every quote MUST exist character-for-character in the transcript)
 *    - Pure photo slots remain `missing` until a real photo exists (spoken details saved as verified note)
 *    - Contradictions against existing photo evidence immediately flip to `status: 'conflict'`
 *    - Human-edited items (`humanEdited: true`) are NEVER overwritten
 */
export async function processLiveVoiceTurn(params: {
  visitId: string;
  audioBase64?: string;
  mimeType?: string;
  segmentText?: string;
  startSeconds?: number;
  checklistItems: LiveChecklistTarget[];
  recentSegments?: LiveContextTurn[];
  activeQuestion?: ActiveQuestionContext | null;
}): Promise<LiveVoiceTurnResult> {
  const cfg = getServerConfig();
  const startSec = Math.max(0, Math.round(Number(params.startSeconds ?? 0)));
  const timestamp = formatSeconds(startSec);

  let transcript = (params.segmentText ?? '').trim();
  let transcriptionMode: LiveVoiceTurnResult['transcriptionMode'] = transcript
    ? 'direct-text'
    : 'no-speech';

  if (!transcript && params.audioBase64) {
    const stt = await transcribeAudioBuffer({
      audio: Buffer.from(params.audioBase64, 'base64'),
      mimeType: params.mimeType,
      language: 'de',
    });
    transcript = stt.text.trim();
    transcriptionMode = stt.mode;
  }

  // Ignore silence, coughs, or 1-char noise (allow 2-char "Ja"/"63" when answering a recent or active question)
  const minAlphaNum =
    (params.recentSegments?.length ?? 0) > 0 || Boolean(params.activeQuestion) ? 2 : 3;
  if (transcript.replace(/[^a-zA-ZäöüÄÖÜß0-9]/g, '').length < minAlphaNum) {
    return {
      skipped: true,
      transcript: '',
      transcriptionMode,
      extractionMode: 'none',
      patches: [],
      risks: [],
    };
  }

  const segId = `live-seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let rawExtracted: RawCandidateExtraction | null = null;
  let extractionMode: LiveVoiceTurnResult['extractionMode'] = 'deterministic';

  const deterministicCandidate = extractDeterministicLiveTurn(transcript, params.checklistItems, {
    activeQuestion: params.activeQuestion,
    recentSegments: params.recentSegments,
  });

  // Fast-path: pure question without any answer yet -> never waste an LLM roundtrip or fake an answer
  const qaSplit = splitQuestionAndAnswerInSameSegment(transcript);
  if (qaSplit.pureQuestionOnly) {
    return applyVerifiedCandidateExtraction({
      transcript,
      startSec,
      timestamp,
      segId,
      transcriptionMode,
      extractionMode: 'deterministic',
      rawExtracted: { speaker: 'Berater (Solo-Notiz)', updates: [] },
      checklistItems: params.checklistItems,
      recentSegments: params.recentSegments,
      activeQuestion: params.activeQuestion,
    });
  }

  if (cfg.geminiKey && params.checklistItems.length > 0) {
    try {
      const compactCatalog = params.checklistItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: it.status,
        currentValue: it.value,
        hasPhotoEvidence: Boolean(it.hasPhotoEvidence),
        photoProposal: it.photoProposal,
      }));
      const contextBlock = (params.recentSegments ?? [])
        .slice(-5)
        .map((c) => `[${c.timestamp} ${c.speaker}]: ${c.text}`)
        .join('\n');
      const { block: activeQBlock } = buildActiveQuestionPromptBlock(
        params.activeQuestion,
        transcript,
        params.recentSegments,
      );

      const { data } = await generateGeminiJson<RawCandidateExtraction>({
        systemInstruction: [
          'Du bist der Echtzeit-Feld-Extraktor für eine PV- & Wärmepumpen-Hausbegehung.',
          'Analysiere NUR die aktuelle gesprochene Aussage (`AKTUELLES_SEGMENT`) im Kontext der bisherigen Sätze und ordne belegte Fakten den passenden `CHECKLISTEN_FELDERN` zu.',
          'STRENGE REGELN:',
          '1. `speaker`: `"Kunde"` (wenn Hausbesitzer über sein Haus spricht) oder `"Berater"` (wenn Handwerker/Techniker diktiert/prüft).',
          '2. `verbatimQuote` MUSS ein 100% buchstabengetreuer Teilstring aus `AKTUELLES_SEGMENT` sein (keine Auslassungspunkte `...`, keine Umformulierung!).',
          '3. Erfinde NIEMALS Werte für nicht erwähnte Felder (`updates: []`, wenn das Segment nur Smalltalk oder NUR eine unbeantwortete Frage enthält).',
          '4. FOKUS AUF `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM`: Wenn der Berater diese Frage gerade gestellt hat (`beraterHatDieseFrageSoebenGestellt: true`, im vorherigen Satz oder vor einem `?` im selben Segment) oder `AKTUELLES_SEGMENT` diese Frage direkt beantwortet (auch kurz wie `"Ja"`, `"Nein"`, `"63 Ampere"`, `"10 kWp"`, `"Im Herbst"`), ordne die Antwort sofort `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM.itemId` zu!',
          '5. `proposedValue`: kurzer, präziser deutscher Fachwert (max. 45 Zeichen, z.B. `"Fußbodenheizung (EG)"`, `"Durchlauferhitzer"`, `"63 A"`, `"Ja"`, `"Nein"`). Bauteile immer ausschreiben, KEINE Abkürzungen wie `HK`, `FBH`, `WW`, `WP` oder `DLE` (nur Stockwerke `EG`, `OG`, `DG`, `KG` und Einheiten `A`, `kW`, `kWp`, `m` sind erlaubt).',
          '6. `contradictsPhoto`: `true` NUR wenn `hasPhotoEvidence: true` ist UND die gesprochene Aussage dem vorhandenen `photoProposal`/`currentValue` inhaltlich widerspricht!',
          '7. `requiresHumanReview`: `true` bei Gefahren/Unsicherheit (Asbest/Wellplatten vor 1993 -> `hazard:"asbestos_roof"`, Schraubsicherungen/Holztafel/kein SLS -> `hazard:"old_meter_cabinet"`, 35A Hausanschluss -> `hazard:"main_fuse_35a"`, Wärmepumpe <3m vor Fenster/Lichtschacht/Grenze -> `hazard:"hp_distance_r290"`, oder unklare Kundenaussage). Sonst `hazard:"none"`.',
          'Antworte exakt als JSON: {"speaker":"Kunde","updates":[{"itemId":"...","proposedValue":"...","verbatimQuote":"...","contradictsPhoto":false,"requiresHumanReview":false,"hazard":"none","reason":"kurze deutsche Begründung"}]}',
        ].join('\n'),
        parts: [
          {
            text: [
              activeQBlock,
              contextBlock ? `BISHERIGER_KONTEXT:\n${contextBlock}\n` : '',
              `AKTUELLES_SEGMENT:\n${transcript}\n`,
              `CHECKLISTEN_FELDER:\n${JSON.stringify(compactCatalog)}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
        thinkingLevel: 'MINIMAL',
        timeoutMs: 9000,
        useCache: false,
      });

      // Merge deterministic active-question hit if Gemini missed a clear answer to the displayed question
      const geminiUpdates = Array.isArray(data?.updates) ? [...data.updates] : [];
      if (
        params.activeQuestion &&
        !geminiUpdates.some((u) => u.itemId === params.activeQuestion?.itemId)
      ) {
        const detActiveHit = deterministicCandidate.updates?.find(
          (u) => u.itemId === params.activeQuestion?.itemId,
        );
        if (detActiveHit) {
          geminiUpdates.unshift(detActiveHit);
        }
      }

      rawExtracted = {
        speaker: data?.speaker ?? deterministicCandidate.speaker,
        updates: geminiUpdates,
      };
      extractionMode = 'live-gemini';
    } catch {
      rawExtracted = deterministicCandidate;
      extractionMode = 'deterministic';
    }
  } else {
    rawExtracted = deterministicCandidate;
    extractionMode = 'deterministic';
  }

  return applyVerifiedCandidateExtraction({
    transcript,
    startSec,
    timestamp,
    segId,
    transcriptionMode,
    extractionMode,
    rawExtracted,
    checklistItems: params.checklistItems,
    recentSegments: params.recentSegments,
    activeQuestion: params.activeQuestion,
  });
}

/**
 * High-throughput offline-to-online catch-up processor:
 * 1. Transcribes all queued audio chunks in PARALLEL (`Promise.all` over `transcribeAudioBuffer`,
 *    respecting Gradium's concurrency limiter) so 4 offline chunks transcribe in ~1.5 s instead of 6 s.
 * 2. Evaluates all non-empty spoken turns in a SINGLE `thinkingLevel: 'MINIMAL'` Gemini pass
 *    (with deterministic per-segment fallback) while advancing checklist & recent-turn context
 *    strictly in chronological order.
 */
export async function processLiveVoiceTurnBatch(params: {
  visitId: string;
  chunks: {
    clientChunkId: string;
    audioBase64?: string;
    mimeType?: string;
    segmentText?: string;
    startSeconds?: number;
  }[];
  checklistItems: LiveChecklistTarget[];
  recentSegments?: LiveContextTurn[];
  activeQuestion?: ActiveQuestionContext | null;
}): Promise<{
  results: { clientChunkId: string; turn: LiveVoiceTurnResult }[];
}> {
  const cfg = getServerConfig();

  // Step 1: Parallel STT across all buffered chunks
  const transcribed = await Promise.all(
    params.chunks.map(async (chunk, idx) => {
      const startSec = Math.max(0, Math.round(Number(chunk.startSeconds ?? 0)));
      const timestamp = formatSeconds(startSec);
      let transcript = (chunk.segmentText ?? '').trim();
      let transcriptionMode: LiveVoiceTurnResult['transcriptionMode'] = transcript
        ? 'direct-text'
        : 'no-speech';

      if (!transcript && chunk.audioBase64) {
        const stt = await transcribeAudioBuffer({
          audio: Buffer.from(chunk.audioBase64, 'base64'),
          mimeType: chunk.mimeType,
          language: 'de',
        });
        transcript = stt.text.trim();
        transcriptionMode = stt.mode;
      }

      return {
        idx,
        clientChunkId: chunk.clientChunkId,
        startSec,
        timestamp,
        transcript,
        transcriptionMode,
        segId: `live-seg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      };
    }),
  );

  const spokenEntries = transcribed.filter(
    (entry) => entry.transcript.replace(/[^a-zA-ZäöüÄÖÜß0-9]/g, '').length >= 2,
  );

  // Fast path: 0 or 1 spoken chunks in batch
  if (spokenEntries.length <= 1) {
    const results: { clientChunkId: string; turn: LiveVoiceTurnResult }[] = [];
    for (const entry of transcribed) {
      if (!spokenEntries.includes(entry)) {
        results.push({
          clientChunkId: entry.clientChunkId,
          turn: {
            skipped: true,
            transcript: '',
            transcriptionMode: entry.transcriptionMode,
            extractionMode: 'none',
            patches: [],
            risks: [],
          },
        });
      } else {
        const singleTurn = await processLiveVoiceTurn({
          visitId: params.visitId,
          segmentText: entry.transcript,
          startSeconds: entry.startSec,
          checklistItems: params.checklistItems,
          recentSegments: params.recentSegments,
          activeQuestion: params.activeQuestion,
        });
        results.push({
          clientChunkId: entry.clientChunkId,
          turn: {
            ...singleTurn,
            transcriptionMode: entry.transcriptionMode,
          },
        });
      }
    }
    return { results };
  }

  // Step 2: Single multi-segment Gemini call for >= 2 spoken chunks
  type BatchGeminiResponse = {
    segments?: {
      index?: number;
      speaker?: string;
      updates?: RawCandidateExtraction['updates'];
    }[];
  };

  let batchBySpokenIdx = new Map<number, RawCandidateExtraction>();
  let usedGemini = false;

  if (cfg.geminiKey && params.checklistItems.length > 0) {
    try {
      const compactCatalog = params.checklistItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: it.status,
        currentValue: it.value,
        hasPhotoEvidence: Boolean(it.hasPhotoEvidence),
        photoProposal: it.photoProposal,
      }));
      const contextBlock = (params.recentSegments ?? [])
        .slice(-5)
        .map((c) => `[${c.timestamp} ${c.speaker}]: ${c.text}`)
        .join('\n');
      const segmentsBlock = spokenEntries
        .map((s, i) => `SEGMENT_${i} (${s.timestamp}): ${s.transcript}`)
        .join('\n');

      const { data } = await generateGeminiJson<BatchGeminiResponse>({
        systemInstruction: [
          'Du bist der Echtzeit-Feld-Extraktor für eine PV- & Wärmepumpen-Hausbegehung.',
          'Analysiere mehrere hintereinander offline aufgenommene Gesprächssegmente (`SEGMENT_0`, `SEGMENT_1`, ...) in chronologischer Reihenfolge.',
          'STRENGE REGELN:',
          '1. Gib für jedes Segment mit `index` (`0`, `1`, ...) `speaker` (`"Kunde"` oder `"Berater"`) und `updates` an.',
          '2. `verbatimQuote` MUSS ein 100% buchstabengetreuer Teilstring aus GENAU DIESEM `SEGMENT_index` sein!',
          '3. Wenn ein Segment eine Frage stellt (insbesondere `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM`) und das nächste Segment die Antwort liefert (z.B. `"Ja"`, `"Nein"`, `"63 Ampere"`), hat das Frage-Segment `updates: []` und das Antwort-Segment das passende Update.',
          '4. `proposedValue`: kurzer deutscher Fachwert ohne Abkürzungen wie `HK`, `FBH`, `WW`, `WP`, `DLE`.',
          '5. `contradictsPhoto`: `true` nur bei Widerspruch zu vorhandenem Foto-Wert (`hasPhotoEvidence: true`).',
          '6. `requiresHumanReview` & `hazard` (`"asbestos_roof"|"old_meter_cabinet"|"main_fuse_35a"|"hp_distance_r290"|"none"`) wie bei Einzel-Turns.',
          'Antworte als JSON: {"segments":[{"index":0,"speaker":"Kunde","updates":[{"itemId":"...","proposedValue":"...","verbatimQuote":"...","contradictsPhoto":false,"requiresHumanReview":false,"hazard":"none","reason":"..."}]}]}',
        ].join('\n'),
        parts: [
          {
            text: [
              params.activeQuestion
                ? `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM:\n${JSON.stringify(params.activeQuestion)}`
                : '',
              contextBlock ? `BISHERIGER_KONTEXT:\n${contextBlock}` : '',
              `AUFGENOMMENE_SEGMENTE:\n${segmentsBlock}`,
              `CHECKLISTEN_FELDER:\n${JSON.stringify(compactCatalog)}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
        thinkingLevel: 'MINIMAL',
        timeoutMs: 11000,
        useCache: false,
      });

      const nextMap = new Map<number, RawCandidateExtraction>();
      for (const segOut of data?.segments ?? []) {
        if (typeof segOut.index === 'number') {
          nextMap.set(segOut.index, {
            speaker: segOut.speaker,
            updates: segOut.updates ?? [],
          });
        }
      }
      batchBySpokenIdx = nextMap;
      usedGemini = true;
    } catch {
      usedGemini = false;
    }
  }

  // Step 3: Verify and advance state chronologically across all chunks
  let workingChecklist = params.checklistItems;
  let workingRecent = [...(params.recentSegments ?? [])].slice(-5);
  let workingActiveQuestion: ActiveQuestionContext | null | undefined = params.activeQuestion;

  const spokenIndexMap = new Map<number, number>();
  spokenEntries.forEach((s, spokenIdx) => spokenIndexMap.set(s.idx, spokenIdx));

  const results: { clientChunkId: string; turn: LiveVoiceTurnResult }[] = [];

  for (const entry of transcribed) {
    const spokenIdx = spokenIndexMap.get(entry.idx);
    if (spokenIdx === undefined) {
      results.push({
        clientChunkId: entry.clientChunkId,
        turn: {
          skipped: true,
          transcript: '',
          transcriptionMode: entry.transcriptionMode,
          extractionMode: 'none',
          patches: [],
          risks: [],
        },
      });
      continue;
    }

    const qaSplit = splitQuestionAndAnswerInSameSegment(entry.transcript);
    const detCandidate = extractDeterministicLiveTurn(entry.transcript, workingChecklist, {
      activeQuestion: workingActiveQuestion,
      recentSegments: workingRecent,
    });

    let rawExtracted: RawCandidateExtraction;
    let extractionMode: LiveVoiceTurnResult['extractionMode'] = 'deterministic';

    if (qaSplit.pureQuestionOnly) {
      rawExtracted = { speaker: 'Berater (Solo-Notiz)', updates: [] };
    } else if (usedGemini) {
      const fromGemini = batchBySpokenIdx.get(spokenIdx);
      const mergedUpdates = [...(fromGemini?.updates ?? [])];
      if (
        workingActiveQuestion &&
        !mergedUpdates.some((u) => u.itemId === workingActiveQuestion?.itemId)
      ) {
        const detActive = detCandidate.updates?.find(
          (u) => u.itemId === workingActiveQuestion?.itemId,
        );
        if (detActive) mergedUpdates.unshift(detActive);
      }
      rawExtracted = {
        speaker: fromGemini?.speaker ?? detCandidate.speaker,
        updates: mergedUpdates,
      };
      extractionMode = 'live-gemini';
    } else {
      rawExtracted = detCandidate;
    }

    const verifiedTurn = await applyVerifiedCandidateExtraction({
      transcript: entry.transcript,
      startSec: entry.startSec,
      timestamp: entry.timestamp,
      segId: entry.segId,
      transcriptionMode: entry.transcriptionMode,
      extractionMode,
      rawExtracted,
      checklistItems: workingChecklist,
      recentSegments: workingRecent,
      activeQuestion: workingActiveQuestion,
    });

    if (verifiedTurn.segment) {
      workingChecklist = advanceChecklistSnapshot(workingChecklist, verifiedTurn.patches);
      workingRecent = [
        ...workingRecent,
        {
          timestamp: verifiedTurn.segment.timestamp,
          speaker: verifiedTurn.segment.speakerLabel,
          text: verifiedTurn.segment.text,
        },
      ].slice(-5);

      if (
        workingActiveQuestion &&
        verifiedTurn.patches.some(
          (p) => p.itemId === workingActiveQuestion?.itemId && p.nextStatus === 'filled',
        )
      ) {
        workingActiveQuestion = null;
      }
    }

    results.push({ clientChunkId: entry.clientChunkId, turn: verifiedTurn });
  }

  return { results };
}

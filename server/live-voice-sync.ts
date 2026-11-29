import type { Status } from '../src/domain.ts';
import type { InputTranscriptSegment, VoiceTranscriptionMode } from '../src/pipeline/types.ts';
import { verifyQuoteIsVerbatim } from '../src/pipeline/verifier.ts';
import { getServerConfig } from './env.ts';
import { isSentenceFragment, judgeAnswerFit } from './answer-type.ts';
import { generateGeminiJson } from './partners/gemini.ts';
import { discardLiveSttStream, takeLiveSttStream } from './live-stt-stream.ts';
import { transcribeAudioBuffer, transcribeWavViaGradiumStt } from './partners/gradium.ts';
import { lookupNormViaTavily } from './partners/tavily.ts';
import { formatSeconds } from './reonic-loader.ts';
import {
  answerAfterQuestionShowsSpeakerChange,
  detectDialogueRoleSignal,
  extractAcousticVoiceProfileFromWav,
  resolveTurnSpeaker,
  type AcousticVoiceProfile,
  type ResolvedSpeakerLabel,
  type VoiceRecordingMode,
} from '../src/components/ui-brainstorming/voiceSpeakerSplit.ts';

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
  pendingAudioEvidenceAtSeconds?: number;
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
  speakerRole: ResolvedSpeakerLabel;
  note: string;
  transcriptProposal?: string;
  protectedHumanEdit?: boolean;
  photoStillRequired?: boolean;
  matchedActiveQuestion?: boolean;
  /**
   * The answer is only a proposal (client shows "Vorschlag", never ticks it): e.g. words right
   * after a question in the same segment without a clear change of speaker.
   */
  hedged?: boolean;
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
    speakerLabel: ResolvedSpeakerLabel;
    text: string;
  };
  patches: LiveChecklistFieldPatch[];
  risks: LiveVoiceRiskPatch[];
  /**
   * Two-phase live turns (`stream: true`): `early` is the deterministic result sent right after
   * speech-to-text, `final` the LLM-verified result for the SAME segment id. Absent on one-shot turns.
   */
  phase?: 'early' | 'final';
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

function inferSpeakerFromGermanText(
  text: string,
  recordingMode?: VoiceRecordingMode,
): ResolvedSpeakerLabel {
  if (recordingMode === 'solo_notes') {
    return 'Berater (Solo-Notiz)';
  }
  const signal = detectDialogueRoleSignal(text);
  if (signal === 'consultant') return 'Berater (Solo-Notiz)';
  if (signal === 'customer') return 'Kunde';
  return 'Gespräch';
}

function isPureSmalltalkOrFiller(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (
    /^(?:hallo|guten\s+(?:tag|morgen|abend)|moin|servus|danke(?:\s+schön|\s+sehr)?|bitte(?:\s+schön)?|gerne\s+doch|alles\s+klar|moment(?:\s+mal|\s+bitte)?|eine\s+sekunde|schauen\s+wir\s+mal|gehen\s+wir\s+(?:mal|kurz)|komm(?:en\s+sie)?\s+rein)\s*[.!]*$/i.test(
      cleaned,
    )
  ) {
    return true;
  }
  return /\b(?:kaffee|espresso|wasser\s+trinken|tee\s+trinken|keks|schönes\s+wetter|regnet\s+heute|parkplatz\s+gefunden|hund\s+bellt)\b/i.test(
    cleaned,
  );
}

function isYesNoQuestionTarget(item: LiveChecklistTarget): boolean {
  const s = `${item.id} ${item.label}`.toLowerCase();
  return (
    item.label.trim().endsWith('?') ||
    /\b(listed_building|heritage|denkmalschutz|ownership|eigentümer|scaffolding|gerüst|smart\s*energy|energiemanagement|competing\s*offer|vergleichsangebot|wettbewerbsangebot|solar\s*thermal|solarthermie|merging|zusammenleg\w*|meter\s*change|zählerwechsel|apply\s+for\s+a\s+meter|beantrag\w*)\b/.test(
      s,
    )
  );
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

/**
 * Clause that names a topic, for judging a negation only where the topic is spoken about.
 * A bare leading answer word ("Nein, Solarthermie haben wir keine") stays part of the clause.
 */
function topicClauseForNegation(fullText: string, pattern: RegExp): string {
  const clause = findMatchingSentenceOrClause(fullText, pattern);
  const idx = fullText.indexOf(clause);
  if (idx <= 0) return clause;
  const before = fullText.slice(0, idx).replace(/[\s,;:.!?–—-]+$/, '');
  const lastPiece =
    before
      .split(/[,;.!?–—]/)
      .pop()
      ?.trim() ?? '';
  return /^(?:nein|nee|ne|leider\s+nein|nein\s+leider)$/i.test(lastPiece)
    ? `${lastPiece}, ${clause}`
    : clause;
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

/**
 * One segment in which a question is asked ("Welche Anlagengröße ist gewünscht? Bei 1 Stunde.").
 * The words after the asker's own question only answer it when another person clearly speaks
 * (answer opener / homeowner phrase) or the recording is the consultant's own notes (`solo_notes`).
 * `askedItemIds`: the active question and open items whose topic the question part names.
 */
type SelfAskedQuestionScope = {
  questionPart: string;
  answerPart: string;
  answerFromOtherSpeaker: boolean;
  askedItemIds: Set<string>;
};

const UNPUNCTUATED_W_QUESTION_RE =
  /^(?:wie|was|wo|wann|welche[rsnm]?|wieviel|wie\s+viel)\b(?!\s+(?:gesagt|immer|schon\s+gesagt))/i;

function itemTopicAskedIn(questionPart: string, label: string): boolean {
  const topic = Array.from(new Set(extractTopicTokens(label)));
  if (topic.length === 0) return false;
  const utter = extractTopicTokens(questionPart);
  const hits = topic.filter((t) => utter.some((u) => tokensOverlapStem(t, u))).length;
  return hits >= Math.min(2, topic.length);
}

function analyzeSelfAskedQuestion(params: {
  transcript: string;
  items: LiveChecklistTarget[];
  activeQuestion?: ActiveQuestionContext | null;
  recordingMode?: VoiceRecordingMode;
}): SelfAskedQuestionScope | null {
  const text = params.transcript.trim();
  const qa = splitQuestionAndAnswerInSameSegment(text);
  let questionPart: string;
  let answerPart: string;
  if (qa.leadingQuestion && !qa.pureQuestionOnly) {
    questionPart = qa.leadingQuestion;
    answerPart = qa.answerPart;
  } else if (
    !text.includes('?') &&
    params.activeQuestion &&
    UNPUNCTUATED_W_QUESTION_RE.test(text) &&
    detectDialogueRoleSignal(text) !== 'customer' &&
    doesTextAskQuestion(text, params.activeQuestion)
  ) {
    // Unpunctuated W-question ("Welche Anlagengröße ist gewünscht bei 1 Stunde"): no answer part.
    questionPart = text;
    answerPart = '';
  } else {
    return null;
  }

  const askedItemIds = new Set<string>();
  if (params.activeQuestion && doesTextAskQuestion(questionPart, params.activeQuestion)) {
    askedItemIds.add(params.activeQuestion.itemId);
  }
  for (const item of params.items) {
    if (item.status !== 'filled' && itemTopicAskedIn(questionPart, item.label)) {
      askedItemIds.add(item.id);
    }
  }
  const answerFromOtherSpeaker =
    params.recordingMode === 'solo_notes'
      ? Boolean(answerPart)
      : answerAfterQuestionShowsSpeakerChange(answerPart);
  return { questionPart, answerPart, answerFromOtherSpeaker, askedItemIds };
}

function normalizeForQuoteSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[„“”"‚‘’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The asker goes on with their own sentence ("…gewünscht? Bei 1 Stunde."): never an answer. */
const ASKER_CONTINUES_SENTENCE_RE =
  /^(?:bei|beim|in|im|mit|für|pro|und|oder|aber|also|am|an|auf|zu|zum|zur|von|vom|nach|ab|bis|wie|weil|wenn|dass|sprich|das\s+heißt)\b/i;

/**
 * Verifier rule for a segment that contains a question: a quote from the question part is never
 * evidence. An asked item takes a quote only from the answer part: as an answer when someone else
 * clearly speaks (or `solo_notes`), as a proposal (`hedge`) for a bare value without a cue, and
 * not at all when the asker just goes on talking.
 */
function judgeQuoteInSelfAskedScope(
  scope: SelfAskedQuestionScope | null,
  itemId: string,
  quote: string,
): 'allow' | 'hedge' | 'drop' {
  if (!scope) return 'allow';
  const normQuote = normalizeForQuoteSearch(quote);
  if (!normQuote) return 'drop';
  const inAnswer =
    Boolean(scope.answerPart) && normalizeForQuoteSearch(scope.answerPart).includes(normQuote);
  if (!inAnswer) {
    // Inside the question, or reaching across the "?" into it.
    if (scope.answerPart || normalizeForQuoteSearch(scope.questionPart).includes(normQuote)) {
      return 'drop';
    }
  }
  if (!scope.askedItemIds.has(itemId)) return 'allow';
  if (!inAnswer) return 'drop';
  if (scope.answerFromOtherSpeaker) return 'allow';
  // Only a bare value ("Dreiundsechzig", "Zehn kWp") may be someone else answering without a cue.
  const tail = scope.answerPart.replace(/^[\s,.;:!-]+/, '');
  const tailWords = tail.split(/\s+/).filter(Boolean).length;
  return ASKER_CONTINUES_SENTENCE_RE.test(tail) || tailWords > 4 ? 'drop' : 'hedge';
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
    if (/baujahr|gebaut|building_year|year\s+of\s+construction/i.test(qCombined)) {
      const year = Number(spokenNum);
      if (Number.isInteger(year) && year >= 1800 && year <= new Date().getFullYear()) {
        return { itemId: targetItem.id, proposedValue: String(year), verbatimQuote: cleanAnswer };
      }
    }
    if (/stromverbrauch|kwh|annual_consumption/i.test(qCombined)) {
      // "4.500" / "4 500" are thousands, not decimals.
      const kwh = cleanAnswer
        .match(/\b(\d{1,3}(?:[.\s]\d{3})+|\d{3,6})\b/)?.[1]
        ?.replace(/[.\s]/g, '');
      if (kwh && (questionWasJustAsked || /kwh|kilowattstunden/i.test(cleanAnswer))) {
        return {
          itemId: targetItem.id,
          proposedValue: `${kwh} kWh`,
          verbatimQuote: cleanAnswer,
        };
      }
    }
    if (/wohnfläche|m²|living_area/i.test(qCombined)) {
      if (questionWasJustAsked || /quadratmeter|m²|\bqm\b/i.test(cleanAnswer)) {
        return {
          itemId: targetItem.id,
          proposedValue: `${spokenNum} m²`,
          verbatimQuote: cleanAnswer,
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
    // "Weiß ich nicht", "muss ich nachschauen": no answer, the question stays open.
    const isNonAnswer =
      /\b(wei(ß|ss)\s+(ich\s+)?(nicht|ned|grad\s+nicht)|keine\s+ahnung|nachschauen|nachsehen|muss\s+ich\s+(noch\s+)?(fragen|klären|schauen)|noch\s+(offen|unklar|nicht\s+sicher)|bin\s+(mir\s+)?nicht\s+sicher)\b/i.test(
        stripped,
      );
    if (
      stripped.length >= 2 &&
      stripped.length <= 52 &&
      wordCount <= 8 &&
      !isFillerOnly &&
      !isNonAnswer
    ) {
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
    startSeconds?: number;
    recordingMode?: VoiceRecordingMode;
  },
): RawCandidateExtraction {
  const updates: NonNullable<RawCandidateExtraction['updates']> = [];
  const qaSplit = splitQuestionAndAnswerInSameSegment(text);
  if (qaSplit.pureQuestionOnly) {
    return {
      speaker: options?.recordingMode === 'solo_notes' ? 'Berater (Solo-Notiz)' : undefined,
      updates: [],
    };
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

  // 8b. Weitere gesprochene Reonic-Felder (kWp, Dachneigung, Denkmalschutz, Eigentum, Gerüst,
  //     Energiemanagement, Vergleichsangebot, Solarthermie, Ladeleistung, Hauptsicherung)
  const kwpMatch = effectiveText.match(/\b(\d+(?:[.,]\d+)?)\s*kwp\b/i);
  if (kwpMatch) {
    const target = findItem(/system\s*size.*kwp|anlagengröße|desired_kwp|\bkwp\b/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      updates.push({
        itemId: target.id,
        proposedValue: `${kwpMatch[1]} kWp`,
        verbatimQuote: findMatchingSentenceOrClause(effectiveText, /\b\d+(?:[.,]\d+)?\s*kwp\b/i),
      });
    }
  }

  const pitchMatch = effectiveText.match(/\b(\d{1,2})\s*(?:grad|°)/i);
  if (pitchMatch && /dach|neigung|steil|grad|°/i.test(lower)) {
    const target = findItem(/roof[\s_-]*pitch|dachneigung/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      updates.push({
        itemId: target.id,
        proposedValue: `${pitchMatch[1]} Grad`,
        verbatimQuote: findMatchingSentenceOrClause(effectiveText, /\b\d{1,2}\s*(?:grad|°)/i),
      });
    }
  }

  if (/denkmalschutz|denkmalgeschützt/i.test(lower)) {
    const target = findItem(/listed_building|heritage|denkmalschutz/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      // Negation is judged inside the clause that names the topic: "nicht unter Denkmalschutz, und
      // ein Gerüst geht" must not turn the scaffolding answer into a "Nein" (and vice versa).
      const clause = findMatchingSentenceOrClause(effectiveText, /denkmalschutz|denkmalgeschützt/i);
      const negationScope = topicClauseForNegation(
        effectiveText,
        /denkmalschutz|denkmalgeschützt/i,
      );
      const noHeritage =
        /\b(?:kein\w*|nicht|ohne)\b.*denkmal|denkmal\w*.*\b(?:nicht|kein\w*)\b/i.test(
          negationScope,
        );
      updates.push({
        itemId: target.id,
        proposedValue: noHeritage ? 'Nein' : 'Ja · Denkmalschutz prüfen',
        verbatimQuote: clause,
        requiresHumanReview: !noHeritage,
      });
    }
  }

  if (/\b(?:eigentümer\w*|gehört\s+uns|eigenes\s+haus|zur\s+miete|mieter)\b/i.test(lower)) {
    const target = findItem(/ownership|eigentümer/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      const isRenter = /\bzur\s+miete|\bmieter\b|\bnicht\s+eigentümer/i.test(lower);
      updates.push({
        itemId: target.id,
        proposedValue: isRenter ? 'Nein (Mieter)' : 'Ja (Eigentümer)',
        verbatimQuote: findMatchingSentenceOrClause(
          effectiveText,
          /eigentümer\w*|gehört\s+uns|eigenes\s+haus|zur\s+miete|mieter/i,
        ),
      });
    }
  }

  if (/\bgerüst\w*/i.test(lower)) {
    const target = findItem(/scaffolding|gerüst/i);
    if (target && !updates.some((u) => u.itemId === target.id) && !isPurePhotoSlotItem(target)) {
      const clause = findMatchingSentenceOrClause(effectiveText, /gerüst\w*/i);
      const negationScope = topicClauseForNegation(effectiveText, /gerüst\w*/i);
      const noScaffolding =
        /\b(?:kein|nicht|unmöglich|schwierig)\b.*gerüst|gerüst.*\b(?:nicht\s+möglich|geht\s+nicht|nicht\s+gestellt)\b/i.test(
          negationScope,
        );
      updates.push({
        itemId: target.id,
        proposedValue: noScaffolding ? 'Nein · eingeschränkt' : 'Ja',
        verbatimQuote: clause,
      });
    }
  }

  if (/\b(?:energiemanagement\w*|smart\s*energy|hems)\b/i.test(lower)) {
    const target = findItem(/smart\s*energy|energiemanagement/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      const clause = findMatchingSentenceOrClause(
        effectiveText,
        /energiemanagement\w*|smart\s*energy|hems/i,
      );
      const negationScope = topicClauseForNegation(
        effectiveText,
        /energiemanagement\w*|smart\s*energy|hems/i,
      );
      const negated = /\b(?:kein\w*|nicht|ohne)\b.*(?:energiemanagement|smart\s*energy|hems)/i.test(
        negationScope,
      );
      updates.push({
        itemId: target.id,
        proposedValue: negated ? 'Nein' : 'Ja',
        verbatimQuote: clause,
      });
    }
  }

  if (/\b(?:vergleichsangebot|wettbewerbsangebot|gegenangebot|anderes\s+angebot)\b/i.test(lower)) {
    const target = findItem(/competing\s*offer|vergleichsangebot|wettbewerbsangebot/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      const clause = findMatchingSentenceOrClause(
        effectiveText,
        /vergleichsangebot|wettbewerbsangebot|gegenangebot|anderes\s+angebot/i,
      );
      const negationScope = topicClauseForNegation(
        effectiveText,
        /vergleichsangebot|wettbewerbsangebot|gegenangebot|anderes\s+angebot/i,
      );
      const noneYet = /\b(?:kein\w*|noch\s+nicht|nein|bisher\s+nicht)\b/i.test(negationScope);
      updates.push({
        itemId: target.id,
        proposedValue: noneYet ? 'Nein' : 'Ja',
        verbatimQuote: clause,
      });
    }
  }

  if (/\bsolarthermie\w*/i.test(lower)) {
    const target = findItem(/solar\s*thermal|solarthermie/i);
    if (target && !updates.some((u) => u.itemId === target.id) && !isPurePhotoSlotItem(target)) {
      const clause = findMatchingSentenceOrClause(effectiveText, /solarthermie\w*/i);
      const negationScope = topicClauseForNegation(effectiveText, /solarthermie\w*/i);
      const noSolarThermal =
        /\b(?:keine|nicht|ohne|nein)\b.*solarthermie|solarthermie.*\b(?:keine|nicht\s+vorhanden)/i.test(
          negationScope,
        );
      updates.push({
        itemId: target.id,
        proposedValue: noSolarThermal ? 'Nein' : 'Ja',
        verbatimQuote: clause,
      });
    }
  }

  const chargingKwRe = /\b(11|22|elf|zweiundzwanzig)\s*(?:kw|kilowatt)\b/i;
  const chargingKwMatch = effectiveText.match(chargingKwRe);
  if (chargingKwMatch) {
    const target = findItem(/desired_charging_power|ladeleistung/i);
    if (target && !updates.some((u) => u.itemId === target.id)) {
      const is22 = /^(?:22|zweiundzwanzig)$/i.test(chargingKwMatch[1]);
      updates.push({
        itemId: target.id,
        // Wallboxes above 11 kW need the grid operator's approval (not only a notification).
        proposedValue: is22 ? '22 kW (genehmigungspflichtig)' : '11 kW',
        verbatimQuote: findMatchingSentenceOrClause(effectiveText, chargingKwRe),
      });
    }
  }

  // Dachform only goes into a real roof-shape field, never into "Dacheindeckung" (a covering).
  const roofShapeRe = /\b(Satteldach|Walmdach|Krüppelwalmdach|Pultdach|Flachdach|Mansarddach)\b/i;
  const roofShapeMatch = effectiveText.match(roofShapeRe);
  if (roofShapeMatch) {
    const target = findItem(/roof[\s_-]*shape|roof[\s_-]*form|dachform/i);
    if (target && !updates.some((u) => u.itemId === target.id) && !isPurePhotoSlotItem(target)) {
      const shape = roofShapeMatch[1]!;
      updates.push({
        itemId: target.id,
        proposedValue: shape.charAt(0).toUpperCase() + shape.slice(1).toLowerCase(),
        verbatimQuote: findMatchingSentenceOrClause(effectiveText, roofShapeRe),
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

  // 10. Vorab abgehakte Fragen (`pendingAudioEvidenceAtSeconds`): Der Berater hat die Frage auf der
  //     Karte abgehakt, bevor der Beleg verarbeitet war. Eine direkte Antwort nahe am Zeitstempel
  //     (z. B. "Ja, auf jeden Fall", "Nein, haben wir nicht", "In drei Wochen") wird dem zeitlich
  //     nächsten vorgemerkten Feld zugeordnet, immer mit 100 % wörtlichem Zitat. Smalltalk nie.
  const trimmedAnswer = effectiveText.trim();
  if (updates.length === 0 && !isPureSmalltalkOrFiller(trimmedAnswer)) {
    const turnSec = Math.max(0, Math.round(options?.startSeconds ?? 0));
    const pendingTarget = items
      .filter(
        (it) =>
          typeof it.pendingAudioEvidenceAtSeconds === 'number' &&
          !it.humanEdited &&
          it.status !== 'filled' &&
          !isPurePhotoSlotItem(it) &&
          !isSignatureTarget(it) &&
          Math.abs(turnSec - it.pendingAudioEvidenceAtSeconds) <= 45,
      )
      .sort(
        (a, b) =>
          Math.abs(turnSec - (a.pendingAudioEvidenceAtSeconds ?? 0)) -
          Math.abs(turnSec - (b.pendingAudioEvidenceAtSeconds ?? 0)),
      )[0];

    if (pendingTarget) {
      const yesMatch =
        /^(?:ja\b|jawohl\b|genau\b|stimmt\b|auf\s+jeden\s+fall\b|natürlich\b|gerne\b|klar\b)/i.test(
          trimmedAnswer,
        );
      const noMatch =
        /^(?:nein\b|nee\b|leider\s+nicht\b|auf\s+keinen\s+fall\b|haben\s+wir\s+nicht\b|gibt\s+es\s+nicht\b|besteht\s+nicht\b|keine[nr]?\b)/i.test(
          trimmedAnswer,
        );
      if (yesMatch || noMatch) {
        const cleanedClause = trimmedAnswer.replace(/[.!]+$/, '').trim();
        const shortAnswer = cleanedClause.length <= 36 ? cleanedClause : yesMatch ? 'Ja' : 'Nein';
        updates.push({
          itemId: pendingTarget.id,
          proposedValue: shortAnswer.charAt(0).toUpperCase() + shortAnswer.slice(1),
          verbatimQuote: trimmedAnswer,
        });
      } else if (!isYesNoQuestionTarget(pendingTarget)) {
        // Substantive factual clause (>= 2 words or a number, not a question, not smalltalk).
        const words = trimmedAnswer
          .replace(/[^\p{L}\p{N}\s.,/-]/gu, ' ')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (!trimmedAnswer.endsWith('?') && (words.length >= 2 || /\d/.test(trimmedAnswer))) {
          const cleanSentence = trimmedAnswer.replace(/[.!;]+$/, '').trim();
          const conciseVal =
            cleanSentence.length <= 42
              ? cleanSentence
              : `${cleanSentence
                  .slice(0, 40)
                  .replace(/\s+\S*$/, '')
                  .trim()}…`;
          updates.push({
            itemId: pendingTarget.id,
            proposedValue: conciseVal.charAt(0).toUpperCase() + conciseVal.slice(1),
            verbatimQuote: trimmedAnswer,
          });
        }
      }
    }
  }

  return {
    speaker: inferSpeakerFromGermanText(effectiveText, options?.recordingMode),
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
  visitId: string;
  recordingMode?: VoiceRecordingMode;
  acousticProfile?: AcousticVoiceProfile | null;
  /** Speaker already resolved for this segment (early phase); the stateful split runs once per segment. */
  resolvedSpeaker?: ReturnType<typeof resolveTurnSpeaker>;
  /** `false` in the early phase: risk cards need a norm lookup over the network, the final phase adds them. */
  includeRisks?: boolean;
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

  // Stable speaker split: `solo_notes` is always Berater; otherwise acoustic voice profile +
  // unmistakable dialogue cues decide, and neutral follow-ups stay with the previous speaker.
  const resolvedSpeaker =
    params.resolvedSpeaker ??
    resolveTurnSpeaker({
      visitId: params.visitId,
      text: transcript,
      recordingMode: params.recordingMode,
      recentSegments,
      acousticProfile: params.acousticProfile,
      llmSpeakerHint: rawExtracted?.speaker,
    });
  const speakerLabel: ResolvedSpeakerLabel = resolvedSpeaker.speakerLabel;

  const segmentForVerifier: InputTranscriptSegment = {
    id: segId,
    speaker: resolvedSpeaker.segmentSpeaker,
    startSeconds: startSec,
    timestamp,
    text: transcript,
  };

  const itemById = new Map(checklistItems.map((it) => [it.id, it]));
  const patches: LiveChecklistFieldPatch[] = [];
  const risks: LiveVoiceRiskPatch[] = [];
  const seenItemIds = new Set<string>();
  // Question asked in this segment: the asker's own trailing words never answer it.
  const selfAskedScope = analyzeSelfAskedQuestion({
    transcript,
    items: checklistItems,
    activeQuestion,
    recordingMode: params.recordingMode,
  });

  // A cut-off piece of a sentence ("zum äh", "Wie ist es noch mal von") answers nothing alone;
  // the next turn sees it as context.
  const fragmentOnly = isSentenceFragment(transcript);

  for (const rawUpd of fragmentOnly ? [] : (rawExtracted?.updates ?? [])) {
    const itemId = String(rawUpd.itemId ?? '').trim();
    if (!itemId || seenItemIds.has(itemId)) continue;
    const target = itemById.get(itemId);
    if (!target) continue;

    const rawProposedValue = String(rawUpd.proposedValue ?? '')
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
    if (
      !rawProposedValue ||
      !(verifyQuoteIsVerbatim(quote, segmentForVerifier) || isShortVerbatim)
    ) {
      continue;
    }
    // The answer must have the shape the question asks for (number, year, date, yes/no); only
    // the value itself is kept ("16.06.2006", not "Ja, mein Geburtsdatum ist der 16.06.2006").
    const fit = judgeAnswerFit(target, rawProposedValue, quote);
    if (!fit.ok) continue;
    const proposedValue = fit.value;
    const selfAskedVerdict = judgeQuoteInSelfAskedScope(selfAskedScope, itemId, quote);
    if (selfAskedVerdict === 'drop') {
      continue;
    }

    seenItemIds.add(itemId);
    const matchedActiveQuestion = Boolean(activeQuestion && activeQuestion.itemId === target.id);
    const quoteRoleSignal = detectDialogueRoleSignal(quote);
    // The answer to a question asked in this same segment came from the other person.
    const answeredAfterInlineQuestion = Boolean(
      selfAskedScope?.askedItemIds.has(itemId) && selfAskedScope.answerFromOtherSpeaker,
    );
    const updateSpeakerLabel: ResolvedSpeakerLabel =
      params.recordingMode === 'solo_notes'
        ? 'Berater (Solo-Notiz)'
        : quoteRoleSignal === 'consultant'
          ? 'Berater (Solo-Notiz)'
          : quoteRoleSignal === 'customer' || answeredAfterInlineQuestion
            ? 'Kunde'
            : speakerLabel;

    // Hard Guardrail: Human edits are NEVER silently overwritten or given stale new risk cards!
    if (target.humanEdited) {
      patches.push({
        itemId: target.id,
        nextStatus: target.status,
        proposedValue: target.value[0] ?? proposedValue,
        shortValue: target.value[0] ?? proposedValue,
        verbatimQuote: quote,
        speakerRole: updateSpeakerLabel,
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

    if (validHazard !== 'none' && params.includeRisks !== false) {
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
        speakerRole: updateSpeakerLabel,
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
        speakerRole: updateSpeakerLabel,
        transcriptProposal: proposedValue,
        note:
          rawUpd.reason
            ?.replace(/\s+[—–]\s+|—/g, ': ')
            .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
            .trim() ||
          `Widerspruch erkannt: Foto zeigt „${existingPhotoText}“, ${updateSpeakerLabel === 'Kunde' ? 'Kunde' : updateSpeakerLabel === 'Gespräch' ? 'Gespräch' : 'Berater'} sagt bei ${timestamp}: „${quote}“.`,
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
        speakerRole: updateSpeakerLabel,
        note:
          rawUpd.reason
            ?.replace(/\s+[—–]\s+|—/g, ': ')
            .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
            .trim() || `Fachprüfung aus Gespräch (${timestamp}) vorgemerkt: „${quote}“.`,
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
      speakerRole: updateSpeakerLabel,
      note:
        rawUpd.reason
          ?.replace(/\s+[—–]\s+|—/g, ': ')
          .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ')
          .trim() || `Automatisch aus Live-Gespräch (${timestamp}) belegt: „${quote}“.`,
      matchedActiveQuestion,
      ...(selfAskedVerdict === 'hedge' ? { hedged: true } : {}),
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
    if (!p || it.humanEdited || p.protectedHumanEdit || p.hedged) return it;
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
function buildRecordingModeHint(recordingMode?: VoiceRecordingMode): string {
  return recordingMode === 'solo_notes'
    ? 'AUFNAHME_MODUS: solo_notes (nur eigene Notizen des Beraters). Setze speaker IMMER auf "Berater", niemals "Kunde".'
    : 'AUFNAHME_MODUS: two_party. Schalte den Sprecher NICHT blind bei Redepausen um. Nur bei eindeutigen Rollen-Signalen wechseln, sonst stabil beim vorherigen Sprecher bleiben.';
}

export async function processLiveVoiceTurn(params: {
  visitId: string;
  audioBase64?: string;
  mimeType?: string;
  segmentText?: string;
  startSeconds?: number;
  recordingMode?: VoiceRecordingMode;
  checklistItems: LiveChecklistTarget[];
  recentSegments?: LiveContextTurn[];
  activeQuestion?: ActiveQuestionContext | null;
  /** Precomputed by the batch path, which already decoded the chunk audio. */
  acousticProfile?: AcousticVoiceProfile | null;
  /** Audio of this turn already streamed during speech (`live-stt-stream.ts`); optional. */
  sttStreamId?: string;
  /**
   * Two-phase mode: receives the deterministic result (`phase: 'early'`) right after speech-to-text,
   * BEFORE the LLM roundtrip, so clear answers tick off without waiting for Gemini. The returned
   * promise then resolves with the LLM-verified result for the same segment (`phase: 'final'`).
   */
  onEarlyResult?: (early: LiveVoiceTurnResult) => void | Promise<void>;
}): Promise<LiveVoiceTurnResult> {
  const cfg = getServerConfig();
  const startSec = Math.max(0, Math.round(Number(params.startSeconds ?? 0)));
  const timestamp = formatSeconds(startSec);

  let transcript = (params.segmentText ?? '').trim();
  let transcriptionMode: LiveVoiceTurnResult['transcriptionMode'] = transcript
    ? 'direct-text'
    : 'no-speech';

  let acousticProfile: AcousticVoiceProfile | null = params.acousticProfile ?? null;
  if (params.audioBase64) {
    const audioBuffer = Buffer.from(params.audioBase64, 'base64');
    acousticProfile = extractAcousticVoiceProfileFromWav(audioBuffer);
    if (!transcript) {
      const streamId = params.sttStreamId;
      const stt = await transcribeAudioBuffer(
        { audio: audioBuffer, mimeType: params.mimeType, language: 'de' },
        // Default: Gemini writes live answers down (one small model, no session limit). Gradium
        // only when LIVE_STT_ENGINE=gradium; its 3 sessions per account were full during tests.
        cfg.liveSttEngine === 'gemini'
          ? { gradiumStt: null }
          : streamId && cfg.gradiumKey
            ? {
                // Words of the stream opened during speech; any mismatch falls back to one request.
                gradiumStt: async (wav, opts) =>
                  (await takeLiveSttStream(streamId, params.visitId, wav)) ??
                  transcribeWavViaGradiumStt(wav, opts),
              }
            : undefined,
      );
      if (streamId) discardLiveSttStream(streamId);
      transcript = stt.text.trim();
      transcriptionMode = stt.mode;
    }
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
    startSeconds: startSec,
    recordingMode: params.recordingMode,
  });
  const speakerContext = {
    visitId: params.visitId,
    recordingMode: params.recordingMode,
    acousticProfile,
  };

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
      ...speakerContext,
    });
  }

  const willAskLlm = Boolean(cfg.geminiKey && params.checklistItems.length > 0);
  let earlySpeaker: ReturnType<typeof resolveTurnSpeaker> | undefined;
  if (willAskLlm && params.onEarlyResult) {
    // The stateful speaker split runs exactly once per segment; the final phase reuses it.
    earlySpeaker = resolveTurnSpeaker({
      visitId: params.visitId,
      text: transcript,
      recordingMode: params.recordingMode,
      recentSegments: params.recentSegments,
      acousticProfile,
      llmSpeakerHint: deterministicCandidate.speaker,
    });
    // The early phase only ticks spoken answers. Photo slots and signatures never get a value
    // from speech, so they are left to the verified final phase (photo-still-required notes).
    const itemById = new Map(params.checklistItems.map((it) => [it.id, it]));
    const earlyCandidate: RawCandidateExtraction = {
      ...deterministicCandidate,
      updates: (deterministicCandidate.updates ?? []).filter((u) => {
        const target = itemById.get(String(u.itemId ?? ''));
        return Boolean(target && !isPurePhotoSlotItem(target) && !isSignatureTarget(target));
      }),
    };
    const early = await applyVerifiedCandidateExtraction({
      transcript,
      startSec,
      timestamp,
      segId,
      transcriptionMode,
      extractionMode: 'deterministic',
      rawExtracted: earlyCandidate,
      checklistItems: params.checklistItems,
      recentSegments: params.recentSegments,
      activeQuestion: params.activeQuestion,
      ...speakerContext,
      resolvedSpeaker: earlySpeaker,
      includeRisks: false,
    });
    await params.onEarlyResult({ ...early, phase: 'early' });
  }

  if (willAskLlm) {
    try {
      const compactCatalog = params.checklistItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: it.status,
        currentValue: it.value,
        hasPhotoEvidence: Boolean(it.hasPhotoEvidence),
        photoProposal: it.photoProposal,
        ...(typeof it.pendingAudioEvidenceAtSeconds === 'number'
          ? { pendingAudioEvidenceAtSeconds: it.pendingAudioEvidenceAtSeconds }
          : {}),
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
      const modeHint = buildRecordingModeHint(params.recordingMode);

      const { data } = await generateGeminiJson<RawCandidateExtraction>({
        systemInstruction: [
          'Du bist der Echtzeit-Feld-Extraktor für eine PV- & Wärmepumpen-Hausbegehung.',
          'Analysiere NUR die aktuelle gesprochene Aussage (`AKTUELLES_SEGMENT`) im Kontext der bisherigen Sätze und ordne belegte Fakten den passenden `CHECKLISTEN_FELDERN` zu.',
          'STRENGE REGELN:',
          '1. `speaker`: `"Kunde"` (wenn Hausbesitzer über sein Haus spricht) oder `"Berater"` (wenn Handwerker/Techniker diktiert/prüft). Im Modus `solo_notes` IMMER `"Berater"`. Sonst den Sprecher NICHT bei jeder Redepause umschalten: nur bei eindeutigen Rollen-Signalen (Berater fragt mit Sie/Ihr/nächste Frage, Kunde antwortet mit wir haben/bei uns/unser), sonst beim vorherigen Sprecher bleiben.',
          '2. `verbatimQuote` MUSS ein 100% buchstabengetreuer Teilstring aus `AKTUELLES_SEGMENT` sein (keine Auslassungspunkte `...`, keine Umformulierung!).',
          '3. Erfinde NIEMALS Werte für nicht erwähnte Felder (`updates: []`, wenn das Segment nur Smalltalk oder NUR eine unbeantwortete Frage enthält).',
          '4. FOKUS AUF `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM`: Wenn der Berater diese Frage gerade gestellt hat (`beraterHatDieseFrageSoebenGestellt: true`, im vorherigen Satz oder vor einem `?` im selben Segment) oder `AKTUELLES_SEGMENT` diese Frage direkt beantwortet (auch kurz wie `"Ja"`, `"Nein"`, `"63 Ampere"`, `"10 kWp"`, `"Im Herbst"`), ordne die Antwort sofort `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM.itemId` zu!',
          '5. `proposedValue`: kurzer, präziser deutscher Fachwert (max. 45 Zeichen, z.B. `"Fußbodenheizung (EG)"`, `"Durchlauferhitzer"`, `"63 A"`, `"Ja"`, `"Nein"`). Bauteile immer ausschreiben, KEINE Abkürzungen wie `HK`, `FBH`, `WW`, `WP` oder `DLE` (nur Stockwerke `EG`, `OG`, `DG`, `KG` und Einheiten `A`, `kW`, `kWp`, `m` sind erlaubt).',
          '6. `contradictsPhoto`: `true` NUR wenn `hasPhotoEvidence: true` ist UND die gesprochene Aussage dem vorhandenen `photoProposal`/`currentValue` inhaltlich widerspricht!',
          '7. `requiresHumanReview`: `true` bei Gefahren/Unsicherheit (Asbest/Wellplatten vor 1993 -> `hazard:"asbestos_roof"`, Schraubsicherungen/Holztafel/kein SLS -> `hazard:"old_meter_cabinet"`, 35A Hausanschluss -> `hazard:"main_fuse_35a"`, Wärmepumpe <3m vor Fenster/Lichtschacht/Grenze -> `hazard:"hp_distance_r290"`, oder unklare Kundenaussage). Sonst `hazard:"none"`.',
          '8. VORAB ABGEHAKT (`pendingAudioEvidenceAtSeconds`): Trägt ein Feld diesen Zeitstempel nahe am aktuellen Segment, hat der Berater die Frage gerade gestellt und abgehakt. Ordne auch kurze direkte Antworten (z.B. `"Ja, gerne"`, `"Nein, haben wir nicht"`, `"In 3 Wochen"`) diesem Feld zu, sofern `AKTUELLES_SEGMENT` wirklich eine Antwort enthält. Bei reinem Smalltalk NIEMALS ein Update erfinden.',
          '9. FRAGE IST KEINE ANTWORT: Text vor dem `?` ist die Frage und NIE ein `verbatimQuote`. Hängt derselbe Sprecher an seine eigene Frage noch Wörter an (z.B. `"Welche Anlagengröße ist gewünscht? Bei 1 Stunde."`), ist das KEINE Antwort auf diese Frage: kein Update dafür. Nur wenn nach dem `?` klar eine andere Person antwortet (`"Ja, …"`, `"Nein, …"`, `"Bei uns …"`) oder im Modus `solo_notes` zählt der Teil nach dem `?` als Antwort.',
          'Antworte exakt als JSON: {"speaker":"Kunde","updates":[{"itemId":"...","proposedValue":"...","verbatimQuote":"...","contradictsPhoto":false,"requiresHumanReview":false,"hazard":"none","reason":"kurze deutsche Begründung"}]}',
        ].join('\n'),
        parts: [
          {
            text: [
              modeHint,
              activeQBlock,
              contextBlock ? `BISHERIGER_KONTEXT:\n${contextBlock}\n` : '',
              `AKTUELLES_SEGMENT (${timestamp}, ${startSec}s):\n${transcript}\n`,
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
      // Safety net for pre-checked questions: if Gemini found nothing, keep the deterministic
      // timestamp match on a pending item (still verified verbatim below).
      if (geminiUpdates.length === 0) {
        const pendingIds = new Set(
          params.checklistItems
            .filter((it) => typeof it.pendingAudioEvidenceAtSeconds === 'number')
            .map((it) => it.id),
        );
        const detPendingHits = (deterministicCandidate.updates ?? []).filter((u) =>
          pendingIds.has(String(u.itemId ?? '')),
        );
        geminiUpdates.push(...detPendingHits);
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

  const verified = await applyVerifiedCandidateExtraction({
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
    ...speakerContext,
    resolvedSpeaker: earlySpeaker,
  });
  return earlySpeaker ? { ...verified, phase: 'final' } : verified;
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
  recordingMode?: VoiceRecordingMode;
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

      let acousticProfile: AcousticVoiceProfile | null = null;
      if (chunk.audioBase64) {
        const audioBuffer = Buffer.from(chunk.audioBase64, 'base64');
        acousticProfile = extractAcousticVoiceProfileFromWav(audioBuffer);
        if (!transcript) {
          const stt = await transcribeAudioBuffer(
            { audio: audioBuffer, mimeType: chunk.mimeType, language: 'de' },
            getServerConfig().liveSttEngine === 'gemini' ? { gradiumStt: null } : undefined,
          );
          transcript = stt.text.trim();
          transcriptionMode = stt.mode;
        }
      }

      return {
        idx,
        acousticProfile,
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
          recordingMode: params.recordingMode,
          checklistItems: params.checklistItems,
          recentSegments: params.recentSegments,
          activeQuestion: params.activeQuestion,
          acousticProfile: entry.acousticProfile,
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
        ...(typeof it.pendingAudioEvidenceAtSeconds === 'number'
          ? { pendingAudioEvidenceAtSeconds: it.pendingAudioEvidenceAtSeconds }
          : {}),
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
          '1. Gib für jedes Segment mit `index` (`0`, `1`, ...) `speaker` (`"Kunde"` oder `"Berater"`) und `updates` an. Im Modus `solo_notes` ist `speaker` IMMER `"Berater"`; sonst nur bei eindeutigen Rollen-Signalen wechseln.',
          '2. `verbatimQuote` MUSS ein 100% buchstabengetreuer Teilstring aus GENAU DIESEM `SEGMENT_index` sein!',
          '3. Wenn ein Segment eine Frage stellt (insbesondere `AKTIVE_FRAGE_AUF_DEM_BILDSCHIRM`) und das nächste Segment die Antwort liefert (z.B. `"Ja"`, `"Nein"`, `"63 Ampere"`), hat das Frage-Segment `updates: []` und das Antwort-Segment das passende Update.',
          '4. `proposedValue`: kurzer deutscher Fachwert ohne Abkürzungen wie `HK`, `FBH`, `WW`, `WP`, `DLE`.',
          '5. `contradictsPhoto`: `true` nur bei Widerspruch zu vorhandenem Foto-Wert (`hasPhotoEvidence: true`).',
          '6. `requiresHumanReview` & `hazard` (`"asbestos_roof"|"old_meter_cabinet"|"main_fuse_35a"|"hp_distance_r290"|"none"`) wie bei Einzel-Turns.',
          '7. VORAB ABGEHAKT (`pendingAudioEvidenceAtSeconds`): Kurze direkte Antworten nahe diesem Zeitstempel gehören zu diesem Feld. Bei Smalltalk keine Updates erfinden.',
          'Antworte als JSON: {"segments":[{"index":0,"speaker":"Kunde","updates":[{"itemId":"...","proposedValue":"...","verbatimQuote":"...","contradictsPhoto":false,"requiresHumanReview":false,"hazard":"none","reason":"..."}]}]}',
        ].join('\n'),
        parts: [
          {
            text: [
              buildRecordingModeHint(params.recordingMode),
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
      startSeconds: entry.startSec,
      recordingMode: params.recordingMode,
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
      if (mergedUpdates.length === 0) {
        const pendingIds = new Set(
          workingChecklist
            .filter((it) => typeof it.pendingAudioEvidenceAtSeconds === 'number')
            .map((it) => it.id),
        );
        mergedUpdates.push(
          ...(detCandidate.updates ?? []).filter((u) => pendingIds.has(String(u.itemId ?? ''))),
        );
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
      visitId: params.visitId,
      recordingMode: params.recordingMode,
      acousticProfile: entry.acousticProfile,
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
          (p) =>
            p.itemId === workingActiveQuestion?.itemId && p.nextStatus === 'filled' && !p.hedged,
        )
      ) {
        workingActiveQuestion = null;
      }
    }

    results.push({ clientChunkId: entry.clientChunkId, turn: verifiedTurn });
  }

  return { results };
}

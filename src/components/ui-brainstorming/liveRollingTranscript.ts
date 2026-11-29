import type { Status } from '../../domain.ts';
import { hasImpossibleCalendarDate } from './answerPlausibility.ts';
import { isPhotoOnlyItem } from './nextQuestion.ts';
import { answerAfterQuestionShowsSpeakerChange } from './voiceSpeakerSplit.ts';
import {
  isDateQuestionItem,
  parseSpokenGermanDate,
  SPOKEN_DATE_QUOTE_PATTERN,
} from './spokenDate.ts';

export type RollingSpeakerLabel = 'Kunde' | 'Berater (Solo-Notiz)';

export type RollingTranscriptEntry = {
  id: string;
  visitId: string;
  timestamp: string;
  startSeconds: number;
  speakerLabel: RollingSpeakerLabel;
  text: string;
  appliedLabels: string[];
  mode: string;
};

export type StitchSliceResult = {
  mergedText: string;
  appendedText: string;
  overlapWordCount: number;
  wasDuplicate: boolean;
};

export type RollingSliceIngestInput = {
  visitId: string;
  text: string;
  startSeconds: number;
  durationSeconds?: number;
  speakerLabel?: RollingSpeakerLabel;
  segmentId?: string;
  mode?: string;
  appliedLabels?: string[];
  isInterim?: boolean;
};

export type RollingSliceIngestOutput = {
  ignored: boolean;
  wasDuplicate: boolean;
  mergedIntoExisting: boolean;
  segmentId: string;
  startSeconds: number;
  timestamp: string;
  activeSentenceText: string;
  rollingWindowText: string;
  stitchedDelta: string;
  history: RollingTranscriptEntry[];
};

export type ActiveQuestionTarget = {
  id: string;
  label: string;
  questionText?: string;
  zoneId?: string;
  itemType?: 'Radio' | 'Checkbox' | 'Freetext' | 'Image' | 'Signature';
  options?: string[];
  status: Status;
  value: string[];
  hasPhotoEvidence?: boolean;
  requiresPhoto?: boolean;
  photoProposal?: string;
  transcriptProposal?: string;
  humanEdited?: boolean;
};

export type InstantHazardKind =
  'none' | 'asbestos_roof' | 'old_meter_cabinet' | 'main_fuse_35a' | 'hp_distance_r290';

export type InstantQuestionMatchResult = {
  matched: true;
  itemId: string;
  nextStatus: Status;
  proposedValue: string;
  shortValue: string;
  verbatimQuote: string;
  timestamp: string;
  startSeconds: number;
  speakerRole: RollingSpeakerLabel;
  statusAnnouncement: string;
  provisional: true;
  contradictsPhoto?: boolean;
  requiresHumanReview?: boolean;
  hazard?: InstantHazardKind;
  note: string;
  /** The heard answer around the quote, so the client can tell a guess ("ich denke …") apart. */
  answerText?: string;
  /**
   * The value can still change while the words come in ("2000" before "2006"): an interim
   * browser result ticks only after it stayed the same for a moment; a final result at once.
   */
  settleBeforeTick?: boolean;
};

const NON_SPEECH_NOISE_RE =
  /^[\s[\](){}*<>"'„“.…,:;!?-]*((?:stille|silence|silent|no\s+speech|keine\s+sprache|kein\s+ton|musik|music|rauschen|noise|inaudible|unverständlich|blank[_-\s]*audio|husten|räuspern|atmen|wind|brummen|n\/a|none|leer|empty)|(?:äh+m*|öh+m*|hm+|mhm+|uh+|um+))?[\s[\](){}*<>"'„“.…,:;!?-]*$/i;

const TRAILING_INCOMPLETE_FRAGMENT_RE =
  /(?:\b(?:und|oder|aber|sowie|über|mit|ohne|auf|in|im|an|am|bei|neben|hinter|vor|unter|zwischen|von|vom|zum|zur|für|aus|nach|bis|ein|eine|einen|einem|einer|der|die|das|den|dem|diese|dieser|diesen|diesem|alte|alten|neue|neuen|kleine|kleinen|große|großen|graue|grauen|rote|roten|normale|normalen|aktuell|überall|draußen|drinnen|unten|oben|hinten|vorne|baujahr|zählerstand|hausanschluss|circa|ungefähr|etwa|knapp)\s*[.…,:;-]*)$/i;

export function formatRollingTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function sanitizeNoDashes(text: string): string {
  return text
    .replace(/(\S)[—–](\S)/g, '$1-$2')
    .replace(/\s*[—–]\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Strict silence, background noise, and pure-hesitation filter (`docs/CONTRACT.md`):
 * silent or noisy chunks must never create transcript entries or answer questions.
 */
export function isSilentOrNoiseTranscript(
  rawText: string,
  options?: { hasActiveContext?: boolean },
): boolean {
  if (typeof rawText !== 'string') return true;
  const trimmed = rawText.replace(/\s+/g, ' ').trim();
  if (!trimmed) return true;
  if (NON_SPEECH_NOISE_RE.test(trimmed)) return true;

  const alphaNum = trimmed.replace(/[^a-zA-ZäöüÄÖÜß0-9]/g, '');
  const minChars = options?.hasActiveContext ? 2 : 2;
  if (alphaNum.length < minChars) return true;

  return false;
}

function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^a-z0-9äöüß]+|[^a-z0-9äöüß]+$/gi, '')
    .trim();
}

function tokenizeWords(text: string): string[] {
  return text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
}

function stripArtificialTrailingPeriod(text: string): string {
  return text.replace(/[.…]+\s*$/, '').trimEnd();
}

function shouldStripBoundaryPeriod(existingText: string, nextSliceText: string): boolean {
  const cleanNext = nextSliceText.trim();
  if (!cleanNext) return false;
  if (TRAILING_INCOMPLETE_FRAGMENT_RE.test(existingText.trim())) return true;
  const firstChar = cleanNext.replace(/^[„"‚'([{\s]+/, '')[0] ?? '';
  if (firstChar && firstChar === firstChar.toLowerCase() && firstChar !== firstChar.toUpperCase()) {
    return true;
  }
  return false;
}

/**
 * Stitches two consecutive ~1-1.5 s transcript slices cleanly:
 * - Removes 1..12 overlapping boundary words without losing text.
 * - Heals mid-word slice cuts when the 250 ms audio overlap re-captures the full compound word
 *   (e.g. `"liegt Fußboden"` + `"liegt Fußbodenheizung unter..."` -> `"liegt Fußbodenheizung unter..."`).
 * - Handles cumulative interim/final prefixes from browser SpeechRecognition without duplication.
 */
export function stitchOverlappingTranscriptSlice(
  existingText: string,
  incomingSlice: string,
): StitchSliceResult {
  const baseTrimmed = existingText.replace(/\s+/g, ' ').trim();
  const nextTrimmed = incomingSlice.replace(/\s+/g, ' ').trim();

  if (!nextTrimmed) {
    return {
      mergedText: baseTrimmed,
      appendedText: '',
      overlapWordCount: 0,
      wasDuplicate: true,
    };
  }
  if (!baseTrimmed) {
    return {
      mergedText: nextTrimmed,
      appendedText: nextTrimmed,
      overlapWordCount: 0,
      wasDuplicate: false,
    };
  }

  const baseWords = tokenizeWords(baseTrimmed);
  const nextWords = tokenizeWords(nextTrimmed);
  const baseNorm = baseWords.map(normalizeToken).filter(Boolean);
  const nextNorm = nextWords.map(normalizeToken).filter(Boolean);

  if (nextNorm.length === 0) {
    return {
      mergedText: baseTrimmed,
      appendedText: '',
      overlapWordCount: 0,
      wasDuplicate: true,
    };
  }

  const baseNormJoined = baseNorm.join(' ');
  const nextNormJoined = nextNorm.join(' ');

  // 1. Exact duplicate or incoming slice is already contained at the tail of existingText
  if (baseNormJoined === nextNormJoined || baseNormJoined.endsWith(` ${nextNormJoined}`)) {
    return {
      mergedText: baseTrimmed,
      appendedText: '',
      overlapWordCount: nextWords.length,
      wasDuplicate: true,
    };
  }

  // 2. Cumulative SpeechRecognition expansion: incoming starts with the entire existing phrase
  if (
    nextWords.length >= baseWords.length &&
    baseWords.every((bw, idx) => {
      const bn = normalizeToken(bw);
      const nn = normalizeToken(nextWords[idx] ?? '');
      if (!bn || !nn) return bn === nn;
      if (idx === baseWords.length - 1 && bn.length >= 3 && nn.startsWith(bn)) return true;
      return bn === nn;
    })
  ) {
    const deltaWords = nextWords.slice(baseWords.length);
    return {
      mergedText: nextTrimmed,
      appendedText: deltaWords.join(' '),
      overlapWordCount: baseWords.length,
      wasDuplicate: deltaWords.length === 0,
    };
  }

  // 3. Suffix-prefix boundary overlap (1..12 words), including clipped boundary compounds
  const maxOverlap = Math.min(baseWords.length, nextWords.length, 12);
  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    let replaceBaseTail = false;

    for (let j = 0; j < k; j++) {
      const bTok = normalizeToken(baseWords[baseWords.length - k + j] ?? '');
      const nTok = normalizeToken(nextWords[j] ?? '');
      if (!bTok || !nTok) {
        matches = false;
        break;
      }
      if (bTok === nTok) continue;

      // Clipped last word at the end of slice 1 healed by full word in slice 2
      // e.g. "einen Warmwasser" + "Warmwasserspeicher" or "liegt Fußboden" + "liegt Fußbodenheizung"
      const minClipLen = k >= 2 ? 3 : 4;
      if (j === k - 1 && bTok.length >= minClipLen && nTok.startsWith(bTok)) {
        replaceBaseTail = true;
        continue;
      }

      // Clipped first word at the start of slice 2 when followed by at least one matching word
      // e.g. "Warmwasserspeicher im" + "speicher im Keller"
      if (j === 0 && k >= 2 && nTok.length >= 4 && bTok.endsWith(nTok)) {
        continue;
      }

      matches = false;
      break;
    }

    if (matches) {
      if (replaceBaseTail) {
        const keptHead = baseWords.slice(0, baseWords.length - k);
        const headStr = stripArtificialTrailingPeriod(keptHead.join(' '));
        const merged = headStr ? `${headStr} ${nextTrimmed}` : nextTrimmed;
        return {
          mergedText: merged,
          appendedText: nextWords.slice(Math.max(0, k - 1)).join(' '),
          overlapWordCount: k,
          wasDuplicate: false,
        };
      }

      const remainingWords = nextWords.slice(k);
      if (remainingWords.length === 0) {
        return {
          mergedText: baseTrimmed,
          appendedText: '',
          overlapWordCount: k,
          wasDuplicate: true,
        };
      }

      const remainderText = remainingWords.join(' ');
      const cleanedBase = stripArtificialTrailingPeriod(baseTrimmed);
      return {
        mergedText: `${cleanedBase} ${remainderText}`.replace(/\s+/g, ' ').trim(),
        appendedText: remainderText,
        overlapWordCount: k,
        wasDuplicate: false,
      };
    }
  }

  // 4. Non-overlapping continuation: strip artificial slice-end period if continuing mid-sentence
  const joinBase = shouldStripBoundaryPeriod(baseTrimmed, nextTrimmed)
    ? stripArtificialTrailingPeriod(baseTrimmed)
    : baseTrimmed;

  return {
    mergedText: `${joinBase} ${nextTrimmed}`.replace(/\s+/g, ' ').trim(),
    appendedText: nextTrimmed,
    overlapWordCount: 0,
    wasDuplicate: false,
  };
}

const TOPIC_KEYWORDS: [string, RegExp][] = [
  [
    'hot_water',
    /\b(warmwasser\w*|durchlauferhitzer\w*|frischwasser\w*|speicher|boiler|untertisch\w*)\b/i,
  ],
  [
    'heating',
    /\b(fußbodenheizung\w*|flächenheizung\w*|\w*heizkörper\w*|radiator\w*|wärmeverteilung)\b/i,
  ],
  [
    'nameplate',
    /\b(typenschild|baujahr|vitoc?al|vitokal|vitodens|viessmann|vaillant|buderus|gaskessel|ölkessel)\b/i,
  ],
  [
    'roof',
    /\b(hauptdach|garagendach|dachziegel\w*|frankfurter\s*pfanne|biberschwanz\w*|trapezblech\w*|satteldach|walmdach|flachdach|pultdach|eternit|wellplatten|dachneigung)\b/i,
  ],
  [
    'electrical',
    /\b([szf]ählerschrank|schraubsicherung\w*|diaze?[dt]\w*|holztafel|überspannung\w*|\bsls\b|hausanschluss\w*|\bhak\b|ampere)\b/i,
  ],
  ['outdoor', /\b(außeneinheit|aufstellort|einfahrt|lichtschacht|nachbargrenze|nachbargebäude)\b/i],
  ['wallbox', /\b(wallbox\w*|ladeleistung|ladestation|elektroauto|leitungsweg|leerrohr)\b/i],
  ['timeline', /\b(umsetz\w*|zeitraum|wochen|monaten|quartal|schnellstmöglich)\b/i],
];

function detectTopicSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const [topic, regex] of TOPIC_KEYWORDS) {
    if (regex.test(text)) out.add(topic);
  }
  return out;
}

function hasDistinctTopicShift(prevSentence: string, nextSentence: string): boolean {
  const prevTopics = detectTopicSet(prevSentence);
  const nextTopics = detectTopicSet(nextSentence);
  if (prevTopics.size === 0 || nextTopics.size === 0) return false;
  for (const t of nextTopics) {
    if (prevTopics.has(t)) return false;
  }
  return true;
}

function endsWithCompleteSentenceBoundary(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (TRAILING_INCOMPLETE_FRAGMENT_RE.test(trimmed)) return false;
  return /[.!?]["'“”)]*$/.test(trimmed);
}

function createLiveRollingId(): string {
  const suffix =
    Math.random()
      .toString(36)
      .slice(2, 7)
      .replace(/[^a-z0-9]/g, 'a') || 'roll1';
  return `live-seg-${Date.now()}-${suffix}`;
}

export function inferRollingSpeakerFromText(text: string): RollingSpeakerLabel {
  const l = text.toLowerCase();
  if (
    /\b(berater-notiz|vor\s+ort\s+geprüft|abgeklemmt|stillgelegt|typenschild\s+geprüft|messung\s+vor\s+ort)\b/.test(
      l,
    )
  ) {
    return 'Berater (Solo-Notiz)';
  }
  if (
    /\b(wir\s+haben|hier\s+haben\s+wir|unser\w*|bei\s+uns|ich\s+weiß|ich\s+hab\w*|unter\s+der\s+spüle|im\s+keller|im\s+erdgeschoss|meine\s+frau|mein\s+mann|schatz|wir\s+sind|uns\s+gehört)\b/.test(
      l,
    )
  ) {
    return 'Kunde';
  }
  return 'Kunde';
}

type TimedWindowSlice = {
  startSeconds: number;
  endSeconds: number;
  text: string;
};

type VisitRollingState = {
  activeSegmentId: string;
  activeStartSeconds: number;
  lastEndSeconds: number;
  activeSpeaker: RollingSpeakerLabel;
  committedText: string;
  displayText: string;
  timedSlices: TimedWindowSlice[];
};

function mergeUniqueLabels(existing: string[], incoming?: string[]): string[] {
  if (!incoming || incoming.length === 0) return existing;
  const cleaned = incoming.map(sanitizeNoDashes).filter(Boolean);
  return Array.from(new Set([...existing, ...cleaned]));
}

function trimWindowAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const sliced = text.slice(text.length - maxChars);
  const firstSpace = sliced.indexOf(' ');
  return (firstSpace > 0 ? sliced.slice(firstSpace + 1) : sliced).trim();
}

/**
 * Stateful Rolling-Sentence-Stitcher:
 * - Joins ~1-1.5 s overlapping slices seamlessly without word loss or repetition.
 * - Maintains an ~8-12 s rolling context window so answers spanning multiple 1s slices
 *   are immediately evaluated as one coherent thought.
 * - Updates the ongoing entry in `TranscriptHistory` in-place instead of spamming 1-second fragments;
 *   only opens a new entry on a real completed sentence + pause/topic shift, or speaker switch.
 */
export function createRollingTranscriptStitcher(options?: {
  windowSeconds?: number;
  maxWindowChars?: number;
}) {
  const windowSeconds = options?.windowSeconds ?? 12;
  const maxWindowChars = options?.maxWindowChars ?? 520;
  const stateByVisit = new Map<string, VisitRollingState>();

  const buildRollingWindowText = (state: VisitRollingState, currentDisplay: string): string => {
    const cutoff = Math.max(0, state.lastEndSeconds - windowSeconds);
    const relevant = state.timedSlices.filter((s) => s.endSeconds >= cutoff);
    let windowText = '';
    for (const s of relevant) {
      windowText = stitchOverlappingTranscriptSlice(windowText, s.text).mergedText;
    }
    if (currentDisplay) {
      windowText = stitchOverlappingTranscriptSlice(windowText, currentDisplay).mergedText;
    }
    return trimWindowAtWordBoundary(windowText, maxWindowChars);
  };

  const ingestSlice = (
    input: RollingSliceIngestInput,
    currentHistory: RollingTranscriptEntry[] = [],
  ): RollingSliceIngestOutput => {
    const existingState = stateByVisit.get(input.visitId);
    const hasContext = Boolean(existingState?.displayText) || currentHistory.length > 0;
    const cleanedIncoming = sanitizeNoDashes(input.text ?? '');

    if (isSilentOrNoiseTranscript(cleanedIncoming, { hasActiveContext: hasContext })) {
      const fallbackStart = existingState?.activeStartSeconds ?? Math.max(0, input.startSeconds);
      return {
        ignored: true,
        wasDuplicate: false,
        mergedIntoExisting: false,
        segmentId: existingState?.activeSegmentId ?? (input.segmentId || createLiveRollingId()),
        startSeconds: fallbackStart,
        timestamp: formatRollingTimestamp(fallbackStart),
        activeSentenceText: existingState?.displayText ?? '',
        rollingWindowText: existingState
          ? buildRollingWindowText(existingState, existingState.displayText)
          : '',
        stitchedDelta: '',
        history: currentHistory,
      };
    }

    const startSec = Math.max(0, Number.isFinite(input.startSeconds) ? input.startSeconds : 0);
    const durSec = Math.max(0.4, input.durationSeconds ?? 1.25);
    const endSec = startSec + durSec;
    const resolvedSpeaker: RollingSpeakerLabel =
      input.speakerLabel ??
      existingState?.activeSpeaker ??
      inferRollingSpeakerFromText(cleanedIncoming);
    const mode = input.mode ?? 'live-rolling';

    const lastVisitHistoryIdx = (() => {
      for (let i = currentHistory.length - 1; i >= 0; i--) {
        if (currentHistory[i]?.visitId === input.visitId) return i;
      }
      return -1;
    })();
    const lastVisitEntry = lastVisitHistoryIdx >= 0 ? currentHistory[lastVisitHistoryIdx] : null;

    let shouldStartNewSegment = !existingState || !lastVisitEntry;

    if (existingState && lastVisitEntry) {
      const speakerSwitched =
        Boolean(input.speakerLabel) && input.speakerLabel !== existingState.activeSpeaker;
      const pauseGapSec = startSec - existingState.lastEndSeconds;
      const baseForOverlap = input.isInterim
        ? existingState.committedText || existingState.displayText
        : existingState.displayText;
      const probeStitch = stitchOverlappingTranscriptSlice(baseForOverlap, cleanedIncoming);
      const prevWordsCount = tokenizeWords(existingState.committedText).length;
      const prevComplete =
        endsWithCompleteSentenceBoundary(existingState.committedText) && prevWordsCount >= 4;

      if (speakerSwitched) {
        shouldStartNewSegment = true;
      } else if (pauseGapSec > 3.6 && probeStitch.overlapWordCount === 0) {
        shouldStartNewSegment = true;
      } else if (
        !input.isInterim &&
        prevComplete &&
        probeStitch.overlapWordCount === 0 &&
        (hasDistinctTopicShift(existingState.committedText, cleanedIncoming) ||
          existingState.committedText.trim().endsWith('?') ||
          pauseGapSec >= 1.6 ||
          existingState.committedText.length >= 120)
      ) {
        shouldStartNewSegment = true;
      }
    }

    if (shouldStartNewSegment) {
      const segId = input.segmentId || createLiveRollingId();
      const priorSlices = (existingState?.timedSlices ?? []).filter(
        (s) => s.endSeconds >= Math.max(0, endSec - windowSeconds),
      );
      const nextSlices: TimedWindowSlice[] = input.isInterim
        ? priorSlices
        : [...priorSlices, { startSeconds: startSec, endSeconds: endSec, text: cleanedIncoming }];

      const freshState: VisitRollingState = {
        activeSegmentId: segId,
        activeStartSeconds: startSec,
        lastEndSeconds: endSec,
        activeSpeaker: resolvedSpeaker,
        committedText: input.isInterim ? '' : cleanedIncoming,
        displayText: cleanedIncoming,
        timedSlices: nextSlices,
      };
      stateByVisit.set(input.visitId, freshState);

      const newEntry: RollingTranscriptEntry = {
        id: segId,
        visitId: input.visitId,
        timestamp: formatRollingTimestamp(startSec),
        startSeconds: startSec,
        speakerLabel: resolvedSpeaker,
        text: cleanedIncoming,
        appliedLabels: mergeUniqueLabels([], input.appliedLabels),
        mode,
      };

      return {
        ignored: false,
        wasDuplicate: false,
        mergedIntoExisting: false,
        segmentId: segId,
        startSeconds: startSec,
        timestamp: newEntry.timestamp,
        activeSentenceText: cleanedIncoming,
        rollingWindowText: buildRollingWindowText(freshState, cleanedIncoming),
        stitchedDelta: cleanedIncoming,
        history: [...currentHistory, newEntry],
      };
    }

    // Merge into the active ongoing segment in-place!
    const state = existingState!;
    const baseText = input.isInterim
      ? state.committedText
      : state.committedText || state.displayText;
    const stitched = stitchOverlappingTranscriptSlice(baseText, cleanedIncoming);

    if (stitched.wasDuplicate && !input.appliedLabels?.length) {
      state.lastEndSeconds = Math.max(state.lastEndSeconds, endSec);
      return {
        ignored: false,
        wasDuplicate: true,
        mergedIntoExisting: true,
        segmentId: state.activeSegmentId,
        startSeconds: state.activeStartSeconds,
        timestamp: formatRollingTimestamp(state.activeStartSeconds),
        activeSentenceText: state.displayText,
        rollingWindowText: buildRollingWindowText(state, state.displayText),
        stitchedDelta: '',
        history: currentHistory,
      };
    }

    state.displayText = stitched.mergedText;
    state.lastEndSeconds = Math.max(state.lastEndSeconds, endSec);
    if (!input.isInterim && !stitched.wasDuplicate) {
      state.committedText = stitched.mergedText;
      const cutoff = Math.max(0, state.lastEndSeconds - windowSeconds);
      state.timedSlices = [
        ...state.timedSlices.filter((s) => s.endSeconds >= cutoff),
        { startSeconds: startSec, endSeconds: endSec, text: cleanedIncoming },
      ];
    } else if (!input.isInterim) {
      state.committedText = stitched.mergedText;
    }

    const updatedHistory = currentHistory.map((entry, idx) => {
      if (idx !== lastVisitHistoryIdx) return entry;
      return {
        ...entry,
        text: stitched.mergedText,
        speakerLabel: input.speakerLabel ?? entry.speakerLabel,
        appliedLabels: mergeUniqueLabels(entry.appliedLabels, input.appliedLabels),
        mode: input.isInterim ? entry.mode : mode,
      };
    });

    return {
      ignored: false,
      wasDuplicate: stitched.wasDuplicate,
      mergedIntoExisting: true,
      segmentId: state.activeSegmentId,
      startSeconds: state.activeStartSeconds,
      timestamp: formatRollingTimestamp(state.activeStartSeconds),
      activeSentenceText: state.displayText,
      rollingWindowText: buildRollingWindowText(state, state.displayText),
      stitchedDelta: stitched.appendedText,
      history: updatedHistory,
    };
  };

  const getRollingWindow = (visitId: string): string => {
    const state = stateByVisit.get(visitId);
    if (!state) return '';
    return buildRollingWindowText(state, state.displayText);
  };

  const reset = (visitId?: string): void => {
    if (visitId) stateByVisit.delete(visitId);
    else stateByVisit.clear();
  };

  return {
    ingestSlice,
    getRollingWindow,
    reset,
  };
}

export function foldSliceIntoTranscriptHistory(
  history: RollingTranscriptEntry[],
  input: RollingSliceIngestInput,
): RollingSliceIngestOutput {
  const stitcher = createRollingTranscriptStitcher();
  const visitEntries = history.filter((h) => h.visitId === input.visitId);
  if (visitEntries.length > 0) {
    const last = visitEntries[visitEntries.length - 1]!;
    stitcher.ingestSlice(
      {
        visitId: input.visitId,
        text: last.text,
        startSeconds: last.startSeconds,
        durationSeconds: 1.2,
        speakerLabel: last.speakerLabel,
        segmentId: last.id,
        mode: last.mode,
        appliedLabels: last.appliedLabels,
      },
      history.slice(0, -1),
    );
  }
  return stitcher.ingestSlice(input, history);
}

// ---------------------------------------------------------------------------
// Instant Active-Question Matcher (`tryInstantMatchActiveQuestion`)
// ---------------------------------------------------------------------------

function isSignatureField(item: Pick<ActiveQuestionTarget, 'id' | 'label' | 'itemType'>): boolean {
  if (item.itemType === 'Signature') return true;
  return /signature|unterschrift/i.test(`${item.id} ${item.label}`);
}

function isStrictPhotoSlot(item: ActiveQuestionTarget): boolean {
  if (isSignatureField(item)) return false;
  if (item.requiresPhoto || item.itemType === 'Image') return true;
  return isPhotoOnlyItem(item);
}

function valuesConflictWithPhoto(existingPhotoVal: string, spokenVal: string): boolean {
  const a = existingPhotoVal.toLowerCase();
  const b = spokenVal.toLowerCase();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return false;

  const pairs: [RegExp, RegExp][] = [
    [
      /warmwasserspeicher|stands?peicher|pufferspeicher|300\s*l|200\s*l/,
      /durchlauferhitzer|frischwasser\w*|untertisch\w*|kleinspeicher|boiler|kein(?:en)?\s*(?:warmwasser)?speicher/,
    ],
    [
      /frankfurter\s*pfanne|betondachstein/,
      /biberschwanz|schiefer|blech|trapez|wellplatte|holzschindel|bitumen/,
    ],
    [/biberschwanz/, /trapez|blech|schiefer|frankfurter\s*pfanne|holzschindel|bitumen/],
    [/vitoc?al|vitokal|wärmepumpe/, /gaskessel|ölkessel|vitodens|buderus|vaillant/],
    [/2022/, /\b(198\d|199\d|200\d|201[0-8])\b/],
    [/\w*heizkörper\w*/, /fußbodenheizung|flächenheizung/],
  ];

  for (const [r1, r2] of pairs) {
    if ((r1.test(a) && r2.test(b)) || (r2.test(a) && r1.test(b))) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts a 100% verbatim substring from `sourceText` containing the matched technical evidence.
 */
function sliceVerbatimQuote(sourceText: string, pattern: RegExp): string {
  const clauses = sourceText
    .split(/(?<=[.!?])\s+|;\s*/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2 && !c.endsWith('?'));

  const matchingClauses = clauses.filter((cl) => pattern.test(cl));
  if (matchingClauses.length > 0) {
    const hasCorrection =
      /\b(moment|blödsinn|ach\s*nein|nein\s*schatz|quatsch|warte\s*mal|korrektur|stimmt\s*nicht|falsch|doch)\b/i.test(
        sourceText,
      );
    const chosen = hasCorrection
      ? matchingClauses[matchingClauses.length - 1]!
      : matchingClauses[0]!;
    if (sourceText.includes(chosen)) return chosen;
  }

  const match = sourceText.match(pattern);
  if (!match || match.index === undefined) return sourceText.trim();
  const start = Math.max(0, sourceText.lastIndexOf(' ', Math.max(0, match.index - 24)));
  const endSpace = sourceText.indexOf(
    ' ',
    Math.min(sourceText.length, match.index + match[0].length + 28),
  );
  const end = endSpace === -1 ? sourceText.length : endSpace;
  const sliced = sourceText.slice(start, end).trim();
  return sliced || match[0];
}

/**
 * Strips leading consultant questions (`"Wie wird Warmwasser erzeugt?"`) so we never falsely
 * match words spoken inside the question itself, while keeping declarative answers after `?`.
 */
function extractDeclarativeAnswerText(fullText: string): string {
  const trimmed = fullText.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';

  // Pure question without any declarative statement after '?'
  if (trimmed.endsWith('?') && !/[.!]\s+[^?]+$/.test(trimmed)) {
    const qParts = trimmed
      .split('?')
      .map((p) => p.trim())
      .filter(Boolean);
    if (qParts.length <= 1) return '';
  }

  // If there is a '?' earlier in the rolling window ("Wie wird Warmwasser erzeugt? Über einen Speicher"),
  // evaluate only the answer portion after the last '?' that precedes declarative words.
  const lastQ = trimmed.lastIndexOf('?');
  if (lastQ >= 0 && lastQ < trimmed.length - 1) {
    return trimmed.slice(lastQ + 1).trim();
  }
  if (lastQ === trimmed.length - 1) {
    return '';
  }

  // Guard against unpunctuated interrogative questions spoken by the consultant
  if (
    /^(?:wie\s+(?:wird|ist|groß|hoch|steil|lautet|weit|breit|viel)|welche[rsnm]?|haben\s+sie|gibt\s+es|steht\s+das|muss\s+der|sind\s+sie|kann\s+ein|wann\s+soll|wo\s+(?:befindet|soll|ist))\b/i.test(
      trimmed,
    ) &&
    !/\b(?:wir\s+haben|bei\s+uns|im\s+keller|im\s+erdgeschoss|ja\b|nein\b|aktuell\s+läuft|das\s+ist)\b/i.test(
      trimmed,
    )
  ) {
    return '';
  }

  return trimmed;
}

const QUESTION_TOPIC_STOPWORDS = new Set([
  'welche',
  'welcher',
  'welches',
  'welchen',
  'wie',
  'was',
  'wann',
  'gibt',
  'ist',
  'sind',
  'haben',
  'ihre',
  'ihr',
  'ihren',
  'ihrem',
  'sie',
  'der',
  'die',
  'das',
  'den',
  'dem',
  'ein',
  'eine',
  'einen',
  'für',
  'mit',
  'bei',
  'von',
  'vom',
  'gewünscht',
  'lautet',
  'hoch',
  'groß',
  'viel',
]);

function questionTopicTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !QUESTION_TOPIC_STOPWORDS.has(t));
}

function textNamesQuestionTopic(text: string, item: ActiveQuestionTarget): boolean {
  const topic = questionTopicTokens(`${item.questionText ?? ''} ${item.label}`);
  const said = questionTopicTokens(text);
  return topic.some((t) =>
    said.some(
      (w) =>
        w === t ||
        (w.length >= 4 && t.length >= 4 && (w.includes(t) || t.includes(w))) ||
        (w.length >= 5 && t.length >= 5 && w.slice(0, 5) === t.slice(0, 5)),
    ),
  );
}

const UNPUNCTUATED_W_QUESTION_START_RE =
  /^(?:wie|was|wo|wann|welche[rsnm]?|wieviel|wie\s+viel)\b(?!\s+(?:gesagt|immer|schon\s+gesagt))/i;

/**
 * The phrase just heard asks the displayed question and goes on without a clear change of
 * speaker ("Welche Anlagengröße in kWh ist gewünscht? Bei 1 Stunde."): the asker's own trailing
 * words never answer their question. An answer opener after the "?" ("Ja, 16.06.2006") counts as
 * the other person; `solo_notes` are the consultant's own notes and always count.
 */
function isAskerTrailingOwnQuestion(
  phrase: string,
  item: ActiveQuestionTarget,
  soloNotes: boolean,
): boolean {
  if (soloNotes) return false;
  const text = phrase.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const lastQ = text.lastIndexOf('?');
  if (lastQ >= 0) {
    const questionPart = text.slice(0, lastQ + 1);
    const tail = text.slice(lastQ + 1).trim();
    if (!tail || !textNamesQuestionTopic(questionPart, item)) return false;
    return !answerAfterQuestionShowsSpeakerChange(tail);
  }
  return (
    UNPUNCTUATED_W_QUESTION_START_RE.test(text) &&
    textNamesQuestionTopic(text, item) &&
    !/\b(?:ja|nein|genau|wir\s+haben|bei\s+uns)\b/i.test(text)
  );
}

const GERMAN_NUMBER_WORDS: Record<string, number> = {
  ein: 1,
  eine: 1,
  einem: 1,
  einen: 1,
  eins: 1,
  anderthalb: 1.5,
  eineinhalb: 1.5,
  zwei: 2,
  zweieinhalb: 2.5,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  elf: 11,
  zwölf: 12,
  fünfzehn: 15,
  zwanzig: 20,
  zweiundzwanzig: 22,
  dreißig: 30,
  fünfunddreißig: 35,
  vierzig: 40,
  fünfzig: 50,
  dreiundsechzig: 63,
};

function isYesNoQuestion(item: ActiveQuestionTarget): boolean {
  const combined = `${item.id} ${item.label} ${item.questionText ?? ''}`.toLowerCase();
  if (
    item.options &&
    item.options.length >= 2 &&
    item.options.some((o) => /^(?:ja|yes)$/i.test(o.trim())) &&
    item.options.some((o) => /^(?:nein|no)$/i.test(o.trim()))
  ) {
    return true;
  }
  return (
    /listed_building|heritage|denkmalschutz|ownership|eigentümer|scaffolding|gerüst|smart\s+energy|energiemanagement|competing\s+offer|vergleichsangebot|solar\s+thermal|solarthermie|existing\s+pv|balkonkraftwerk|meters\s+need\s+merging|zusammengelegt|meter\s+change|zählerwechsel|apply\s+for\s+a\s+meter|zähler\s+beantragt/i.test(
      combined,
    ) ||
    /^(?:ist|sind|steht|kann|muss|soll|sollen|gibt\s+es|liegt|haben\s+sie)\b/i.test(
      (item.questionText ?? item.label).trim(),
    )
  );
}

type RawDomainMatch = {
  proposedValue: string;
  shortValue?: string;
  quotePattern: RegExp;
  settleBeforeTick?: boolean;
  requiresHumanReview?: boolean;
  hazard?: InstantHazardKind;
};

function matchQuestionDomain(
  item: ActiveQuestionTarget,
  declarativeText: string,
  questionScopedDeclarative?: string,
): RawDomainMatch | null {
  const key = `${item.id} ${item.label} ${item.questionText ?? ''}`.toLowerCase();
  const lower = declarativeText.toLowerCase();

  // Uncertain customer statement ("weiß ich nicht", "keine Ahnung") never counts as a definitive answer
  if (
    /\b(weiß\s+ich\s+(?:ehrlich\s+gesagt\s+)?nicht|keine\s+ahnung|bin\s+(?:mir\s+)?nicht\s+sicher|muss\s+ich\s+(?:erst\s+)?nachschauen|unbekannt)\b/i.test(
      lower,
    ) &&
    !/\b(aber\s+aktuell|sicher\s+ist|definitiv)\b/i.test(lower)
  ) {
    return null;
  }

  // 0. Datum (Geburtsdatum): complete dates normalise to "16.06.2006"; impossible full dates
  //    ("31.02.1985") pass through verbatim so `decideSpokenAnswerHold` flags them as implausible.
  if (isDateQuestionItem({ id: item.id, label: `${item.label} ${item.questionText ?? ''}` })) {
    const parsed = parseSpokenGermanDate(declarativeText);
    if (parsed?.kind === 'date') {
      return {
        proposedValue: parsed.value,
        shortValue: parsed.value,
        quotePattern: SPOKEN_DATE_QUOTE_PATTERN,
        settleBeforeTick: true,
      };
    }
    if (hasImpossibleCalendarDate(declarativeText)) {
      const badDate =
        declarativeText.match(/\b\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{4}\b/)?.[0] ??
        declarativeText.slice(0, 32).trim();
      return {
        proposedValue: badDate,
        shortValue: badDate,
        quotePattern: SPOKEN_DATE_QUOTE_PATTERN,
        settleBeforeTick: true,
      };
    }
    return null;
  }

  // 1. Warmwasser (Warmwasserspeicher vs. Durchlauferhitzer / Frischwasserstation / Kombitherme / Untertischgerät)
  if (/hot-water|hot_water|warmwasser|how\s+is\s+hot\s+water/i.test(key)) {
    const negatedTank =
      /\b(?:kein(?:en)?\s+(?:\w+\s+)?(?:warmwasser)?speicher|speicher\b[^.!?]{0,35}\b(?:abgeklemmt|stillgelegt|außer\s+betrieb|weg))\b/i.test(
        lower,
      );
    const hasInstant = /\bdurchlauferhitzer\w*\b/i.test(lower);
    const hasFreshWater = /\bfrischwasserstation\w*\b/i.test(lower);
    const hasCombi = /\bkombitherme\w*\b/i.test(lower);
    const hasHpBoiler = /\b(?:brauchwasser|warmwasser)[-\s]*wärmepumpe\w*\b/i.test(lower);
    const hasUnderSink = /\b(?:untertisch\w*|kleinspeicher\w*)\b/i.test(lower);
    const volMatch = declarativeText.match(/\b(\d{2,4})\s*(?:l|liter)\b/i);
    const hasTank =
      !negatedTank &&
      !hasUnderSink &&
      (/\b(?:warmwasserspeicher|stands?peicher|pufferspeicher|speicher)\b/i.test(lower) ||
        Boolean(volMatch && /\bspeicher|kessel|boiler\b/i.test(lower)));

    if (hasFreshWater) {
      return {
        proposedValue: 'Frischwasserstation',
        quotePattern: /\bfrischwasserstation\w*\b/i,
      };
    }
    if (hasHpBoiler) {
      return {
        proposedValue: 'Brauchwasser-Wärmepumpe',
        quotePattern: /\b(?:brauchwasser|warmwasser)[-\s]*wärmepumpe\w*\b/i,
      };
    }
    if (hasCombi) {
      return {
        proposedValue: 'Kombitherme',
        quotePattern: /\bkombitherme\w*\b/i,
      };
    }
    if (hasUnderSink) {
      return {
        proposedValue: 'Untertischgerät / Kleinspeicher',
        shortValue: 'Untertischgerät',
        quotePattern: /\b(?:untertisch\w*|kleinspeicher\w*)\b/i,
      };
    }
    if (hasInstant || (negatedTank && hasInstant)) {
      return {
        proposedValue: 'Durchlauferhitzer',
        quotePattern: /\bdurchlauferhitzer\w*\b/i,
      };
    }
    if (hasTank) {
      // Wait if the speaker just said "300" without "Liter" or broke off mid-compound
      const val = volMatch ? `Warmwasserspeicher (${volMatch[1]} l)` : 'Warmwasserspeicher';
      return {
        proposedValue: val,
        shortValue: val,
        quotePattern: /\b(?:warmwasserspeicher|stands?peicher|pufferspeicher|speicher)\w*\b/i,
      };
    }
    return null;
  }

  // 2. Wärmeverteilung / Heizungsart im Raum (Fußbodenheizung / Heizkörper)
  if (/heat-distribution|heating_distribution|wärmeverteilung|heizkörper/i.test(key)) {
    const negatedUfh = /\b(?:ohne|keine|nirgends)\s+fußbodenheizung\b/i.test(lower);
    const negatedRad = /\b(?:ohne|keine|nirgends)\s+\w*heizkörper\b/i.test(lower);
    const hasUfh =
      !negatedUfh && /\b(?:fußbodenheizung|flächenheizung|wandheizung)\w*\b/i.test(lower);
    const hasRad = !negatedRad && /\b(?:\w*heizkörper\w*|radiator\w*)\b/i.test(lower);
    if (!hasUfh && !hasRad) return null;

    const floorHint = /\berdgeschoss|\beg\b/i.test(lower) ? ' (EG)' : '';
    const val =
      hasUfh && hasRad
        ? 'Fußbodenheizung & Heizkörper kombiniert'
        : hasUfh
          ? `Fußbodenheizung${floorHint}`
          : 'Heizkörper';
    return {
      proposedValue: val,
      shortValue: hasUfh && hasRad ? 'Fußbodenheizung + Heizkörper' : val,
      quotePattern:
        /\b(?:fußbodenheizung|flächenheizung|wandheizung|\w*heizkörper\w*|radiator\w*)\b/i,
    };
  }

  // 3. Typenschild / Heizungsmodell & Baujahr
  if (
    /nameplate|typenschild|details\s+of\s+the\s+existing\s+system|baujahr|modell\s+und\s+baujahr/i.test(
      key,
    )
  ) {
    // Do not fire prematurely if speaker ends right on the word "Baujahr" without the 4-digit year yet!
    if (/\bbaujahr\s*[.…,-]*$/i.test(declarativeText.trim())) {
      return null;
    }

    const yearMatch =
      declarativeText.match(/\b(?:baujahr|bj\.?|aus|von|seit)\s*((?:19[5-9]\d|20[0-2]\d))\b/i) ??
      declarativeText.match(/\b((?:19[6-9]\d|20[0-2]\d))\b/);
    const brandMatch = declarativeText.match(
      /\b((?:Viessmann|Wiesmann)[-\s]*Vito[ck]+al\s*[\w.-]+|(?:Viessmann|Wiesmann)[-\s]*Vitodens\s*[\w.-]+|Vito[ck]+al\s*[\w.-]+|Vitodens\s*[\w.-]+|Vaillant(?:\s+ecoTEC|\s+aroTHERM)?\s*[\w-]*|Buderus(?:\s+Logamax|\s+Logano)?\s*[\w-]*|Wolf\s*[\w-]*|Viessmann|Wiesmann|Gaskessel|Gasbrennwert\w*|Ölkessel|Ölheizung|Pellets?heizung|Wärmepumpe)\b/i,
    );

    if (!yearMatch && !brandMatch) return null;

    const normalizedBrand = brandMatch?.[1]
      ?.replace(/wiesmann/gi, 'Viessmann')
      ?.replace(/vitokal/gi, 'Vitocal')
      ?.replace(/Viessmann[-\s]+Vitocal/gi, 'Viessmann Vitocal')
      ?.replace(/\b2000-A\b|\b2\.0\.0-A\b/gi, '200-A')
      ?.trim();

    const parts = [normalizedBrand, yearMatch ? `Bj. ${yearMatch[1]}` : ''].filter(Boolean);
    const val = parts.join(' · ');
    if (!val) return null;

    return {
      proposedValue: val,
      shortValue: val,
      quotePattern:
        /\b(?:baujahr|(?:19[5-9]\d|20[0-2]\d)|vitoc?al|vitokal|vitodens|viessmann|wiesmann|vaillant|buderus|wolf|gaskessel|gasbrennwert\w*|ölkessel|ölheizung|pellets?heizung)\b/i,
    };
  }

  // 3b. Baujahr des Gebäudes (`conv_building_year`)
  if (
    /conv_building_year|year\s+of\s+construction|in\s+welchem\s+jahr\s+wurde\s+das\s+haus\s+gebaut/i.test(
      key,
    )
  ) {
    const yr = declarativeText.match(/\b(\d{4})\b/);
    if (yr) {
      return {
        proposedValue: yr[1]!,
        shortValue: yr[1]!,
        quotePattern: new RegExp(`\\b${yr[1]}\\b`),
      };
    }
    return null;
  }

  // 4. Dachneigung (`roof pitch`)
  if (/roof\s+pitch|dachneigung|wie\s+steil/i.test(key)) {
    const degMatch = declarativeText.match(/(-?\d{1,3}(?:[.,]\d)?)\s*(?:grad|°)\b/i);
    if (degMatch) {
      const val = `${degMatch[1]!.replace('.', ',')}°`;
      return {
        proposedValue: `${val} Dachneigung`,
        shortValue: val,
        quotePattern: /-?\d{1,3}(?:[.,]\d)?\s*(?:grad|°)\b/i,
      };
    }
    if (/\bflachdach\b/i.test(lower)) {
      return {
        proposedValue: 'Flachdach (ca. 0 bis 5°)',
        shortValue: 'Flachdach',
        quotePattern: /\bflachdach\b/i,
      };
    }
    return null;
  }

  // 5. Dacheindeckung / Dachziegel / Dachform / Garagendach
  if (
    /roof-main|roof-garage|roof_tile|tile\s+type|dacheindeckung|dachziegel|garagendach|nebendach|dachform/i.test(
      key,
    )
  ) {
    if (TRAILING_INCOMPLETE_FRAGMENT_RE.test(declarativeText.trim())) {
      // Wait if dangling right before the material noun ("diese alten grauen...")
      const hasRoofNoun =
        /\b(frankfurter\s*pfanne\w*|betondachstein\w*|biberschwanz\w*|tonziegel\w*|flachziegel\w*|hohlpfanne\w*|schiefer\w*|trapezblech\w*|blechdach\w*|holzschindel\w*|bitumen\w*|eternit\w*|ethanit\w*|faserzement\w*|wellplatten?|satteldach|walmdach|flachdach|pultdach|krüppelwalmdach|mansarddach)\b/i.test(
          lower,
        );
      if (!hasRoofNoun) return null;
    }

    const isAsbestosFree = /\basbestfrei\w*|\bohne\s+asbest\b/i.test(lower);
    if (
      !isAsbestosFree &&
      /\b(?:eternit|ethanit|asbest\w*|faserzement\w*|wellplatten?)\b/i.test(lower)
    ) {
      return {
        proposedValue: 'Faserzement-Wellplatten · Asbest-Prüfung',
        shortValue: 'Wellplatten · prüfen',
        quotePattern: /\b(?:eternit|ethanit|asbest\w*|faserzement\w*|wellplatten?)\b/i,
        requiresHumanReview: true,
        hazard: 'asbestos_roof',
      };
    }

    const shapeMatch = lower.match(
      /\b(satteldach|walmdach|krüppelwalmdach|pultdach|flachdach|mansarddach)\b/i,
    );
    const shapeLabel = shapeMatch
      ? shapeMatch[1]!.charAt(0).toUpperCase() + shapeMatch[1]!.slice(1).toLowerCase()
      : '';

    let matLabel = '';
    if (/frankfurter\s*pfanne|betondachstein/i.test(lower)) matLabel = 'Frankfurter Pfanne';
    else if (/biberschwanz/i.test(lower)) matLabel = 'Biberschwanzziegel';
    else if (/flachziegel/i.test(lower)) matLabel = 'Flachziegel';
    else if (/hohlpfanne/i.test(lower)) matLabel = 'Hohlpfanne';
    else if (/tonziegel/i.test(lower)) matLabel = 'Tonziegel';
    else if (/schiefer/i.test(lower)) matLabel = 'Schieferdeckung';
    else if (/trapezblech|blechdach/i.test(lower)) {
      matLabel = isAsbestosFree ? 'Trapezblech (asbestfrei)' : 'Trapezblech';
    } else if (/holzschindel/i.test(lower)) matLabel = 'Holzschindeln';
    else if (/bitumen/i.test(lower)) matLabel = 'Bitumenschindeln';

    if (!matLabel && !shapeLabel) return null;
    const combinedVal = [
      matLabel,
      shapeLabel && !matLabel ? shapeLabel : shapeLabel ? `(${shapeLabel})` : '',
    ]
      .filter(Boolean)
      .join(' ');

    return {
      proposedValue: combinedVal,
      shortValue: matLabel || shapeLabel,
      quotePattern:
        /\b(?:frankfurter\s*pfanne\w*|betondachstein\w*|biberschwanz\w*|flachziegel\w*|hohlpfanne\w*|tonziegel\w*|schiefer\w*|trapezblech\w*|blechdach\w*|holzschindel\w*|bitumen\w*|satteldach|walmdach|krüppelwalmdach|pultdach|flachdach|mansarddach)\b/i,
    };
  }

  // 6. Zählerschrank (`meter-cabinet`, `meter_cabinet_replacement`)
  if (/meter-cabinet|meter_cabinet|zählerschrank/i.test(key)) {
    const isReplacementRadio = /replacement|ersetzt\s+werden/i.test(key);
    const hasOldIndicators =
      /\b(?:schraubsicherung\w*|diaze?[dt]\w*|diathet\w*|holztafel|kein\s*sls|ohne\s*sls|ohne\s*überspannung\w*|kein(?:en)?\s*überspannung\w*|muss\s+(?:neu|ersetzt|getauscht)|baujahr\s*19[5-8]\d)\b/i.test(
        lower,
      );
    const hasModernIndicators =
      !hasOldIndicators &&
      /\b(?:modernisiert|erneuert|neuer\s+[szf]ählerschrank|sls(?:-schalter)?\s+(?:und\s+)?(?:überspannung\w*|vorhanden|drin|verbaut)|überspannungsschutz\s+(?:ist\s+)?(?:drin|vorhanden|verbaut)|kippsicherung\w*\s+und\s+sls)\b/i.test(
        lower,
      );

    if (hasOldIndicators) {
      if (isReplacementRadio) {
        return {
          proposedValue: 'Ja (Umbau erforderlich)',
          shortValue: 'Ja · Umbau nötig',
          quotePattern:
            /\b(?:schraubsicherung\w*|diaze?[dt]\w*|holztafel|kein\s*sls|ohne\s*überspannung\w*|muss\s+(?:neu|ersetzt|getauscht)|ja)\b/i,
          requiresHumanReview: true,
          hazard: 'old_meter_cabinet',
        };
      }
      return {
        proposedValue: 'Schraubsicherungen · Austausch prüfen',
        shortValue: 'Schraubsicherungen · prüfen',
        quotePattern:
          /\b(?:[szf]ählerschrank|schraubsicherung\w*|diaze?[dt]\w*|diathet\w*|holztafel|kein\s*sls|ohne\s*überspannung\w*)\b/i,
        requiresHumanReview: true,
        hazard: 'old_meter_cabinet',
      };
    }

    if (hasModernIndicators) {
      return {
        proposedValue: isReplacementRadio
          ? 'Nein (SLS/ÜSS vorhanden)'
          : 'Zählerschrank modernisiert (SLS/ÜSS)',
        shortValue: isReplacementRadio ? 'Nein (modernisiert)' : 'Modernisiert (SLS/ÜSS)',
        quotePattern:
          /\b(?:modernisiert|erneuert|neuer\s+[szf]ählerschrank|überspannungsschutz|sls)\b/i,
      };
    }

    if (isReplacementRadio) {
      if (/^(?:nein|nee)\b/i.test(lower)) {
        return {
          proposedValue: 'Nein',
          quotePattern: /\b(?:nein|nee)\b[^.!?]*/i,
        };
      }
      if (/^ja\b/i.test(lower)) {
        return {
          proposedValue: 'Ja',
          quotePattern: /\bja\b[^.!?]*/i,
          requiresHumanReview: true,
          hazard: 'old_meter_cabinet',
        };
      }
    }
    return null;
  }

  // 7. Hauptsicherung / SLS-Nennstrom in Ampere (`main_fuse_rating`)
  if (/main_fuse|hauptsicherung|sls-nennstrom|wie\s+viel\s+ampere/i.test(key)) {
    const ampDigit = declarativeText.match(/\b(\d{1,4})\s*(?:a\b|ampere\b)/i);
    let amps: number | null = ampDigit ? Number(ampDigit[1]) : null;
    if (amps === null) {
      for (const [word, num] of Object.entries(GERMAN_NUMBER_WORDS)) {
        if (new RegExp(`\\b${word}\\s*ampere\\b`, 'i').test(lower)) {
          amps = num;
          break;
        }
      }
    }
    if (amps !== null) {
      const is35 = amps === 25 || amps === 32 || amps === 35;
      return {
        proposedValue: is35 ? `${amps} A (Engpass prüfen)` : `${amps} A`,
        shortValue: `${amps} A`,
        quotePattern:
          /\b(?:\d{1,4}\s*(?:a\b|ampere\b)|(?:fünfundzwanzig|zweiunddreißig|fünfunddreißig|vierzig|fünfzig|dreiundsechzig)\s*ampere)\b/i,
        requiresHumanReview: is35,
        hazard: is35 ? 'main_fuse_35a' : 'none',
      };
    }
    return null;
  }

  // 8. Abstand zum Nachbargebäude (`hp_distance_neighbours`)
  if (/hp_distance|abstand.*nachbar|neighbouring\s+buildings/i.test(key)) {
    const mDigit = declarativeText.match(
      /\b(\d+(?:[.,]\d+)?)\s*(?:m\b|meter\w*\b|cm\b|zentimeter\w*\b)/i,
    );
    let unit = 'm';
    let meters: number | null = null;
    if (mDigit) {
      const rawNum = Number(mDigit[1]!.replace(',', '.'));
      const isCm = /cm|zentimeter/i.test(mDigit[0]);
      unit = isCm ? 'cm' : 'm';
      meters = isCm ? rawNum / 100 : rawNum;
    }
    if (meters === null) {
      for (const [word, num] of Object.entries(GERMAN_NUMBER_WORDS)) {
        if (new RegExp(`\\b${word}\\s*meter\\w*\\b`, 'i').test(lower)) {
          meters = num;
          break;
        }
      }
    }
    if (meters !== null && Number.isFinite(meters)) {
      const disp =
        unit === 'cm' && mDigit
          ? `${mDigit[1]!.replace('.', ',')} cm`
          : `${String(meters).replace('.', ',')} m`;
      const under3 = meters >= 0.5 && meters < 3;
      return {
        proposedValue: unit === 'cm' ? disp : `${disp} Abstand`,
        shortValue: disp,
        quotePattern:
          /\b(?:\d+(?:[.,]\d+)?|anderthalb|eineinhalb|zwei|drei|vier|fünf|sechs|sieben|acht|zehn|zwölf|fünfzehn|zwanzig)\s*(?:m\b|meter\w*\b|cm\b|zentimeter\w*\b)/i,
        requiresHumanReview: under3,
        hazard: under3 ? 'hp_distance_r290' : 'none',
      };
    }
    return null;
  }

  // 9. Gewünschte Ladeleistung Wallbox (`desired_charging_power`)
  if (/desired_charging_power|ladeleistung/i.test(key)) {
    if (/\b(?:22\s*kw|22\s*kilowatt|zweiundzwanzig\s*(?:kw|kilowatt))\b/i.test(lower)) {
      return {
        proposedValue: '22 kW (genehmigungspflichtig)',
        shortValue: '22 kW',
        quotePattern: /\b(?:22|zweiundzwanzig)\s*(?:kw|kilowatt)\b/i,
      };
    }
    if (/\b(?:11\s*kw|11\s*kilowatt|elf\s*(?:kw|kilowatt))\b/i.test(lower)) {
      return {
        proposedValue: '11 kW',
        shortValue: '11 kW',
        quotePattern: /\b(?:11|elf)\s*(?:kw|kilowatt)\b/i,
      };
    }
    const kwMatch = declarativeText.match(/\b(\d+(?:[.,]\d+)?)\s*(?:kw|kilowatt)\b/i);
    if (kwMatch) {
      const disp = `${kwMatch[1]!.replace('.', ',')} kW`;
      return {
        proposedValue: disp,
        shortValue: disp,
        quotePattern: /\b\d+(?:[.,]\d+)?\s*(?:kw|kilowatt)\b/i,
      };
    }
    return null;
  }

  // 10. Gewünschte PV-Anlagengröße in kWp (`desired system size in kwp`)
  if (/system\s+size\s+in\s+kwp|anlagengröße/i.test(key)) {
    const kwpMatch = declarativeText.match(
      /\b(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,5}(?:[.,]\d+)?)\s*(kwp|kilowattpeak|kwh|kilowattstunden?|mwh|kw|kilowatt|stunden?|std|minuten?|meter|m\b)/i,
    );
    if (kwpMatch) {
      const rawUnit = kwpMatch[2]!;
      const normUnit = /^kwp|kilowattpeak$/i.test(rawUnit)
        ? 'kWp'
        : /^kw|kilowatt$/i.test(rawUnit)
          ? 'kW'
          : /^kwh|kilowattstunde/i.test(rawUnit)
            ? 'kWh'
            : rawUnit;
      const disp = `${kwpMatch[1]!.replace(/^(\d+)\.(\d{1,2})$/, '$1,$2')} ${normUnit}`;
      return {
        proposedValue: disp,
        shortValue: disp,
        quotePattern:
          /\b(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,5}(?:[.,]\d+)?)\s*(?:kwp|kilowattpeak|kwh|kilowattstunden?|mwh|kw|kilowatt|stunden?|std|minuten?|meter|m\b)/i,
      };
    }
    return null;
  }

  // 10b. Jährlicher Stromverbrauch in kWh (`conv_annual_consumption`)
  if (
    /conv_annual_consumption|stromverbrauch|jahresverbrauch|electricity\s+consumption/i.test(key)
  ) {
    const unitRe =
      /\b(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(?:(tausend)\s*)?(kwh|mwh|kwp|kw|kilowattstunden?|megawattstunden?|kilowattpeak|kilowatt|stunden?|std|minuten?|meter|m\b)/i;
    const unitMatch = declarativeText.match(unitRe);
    if (unitMatch) {
      const rawPhrase = unitMatch[0]!
        .replace(/kilowattstunden?/i, 'kWh')
        .replace(/megawattstunden?/i, 'MWh')
        .replace(/kilowattpeak/i, 'kWp');
      return {
        proposedValue: rawPhrase,
        shortValue: rawPhrase,
        quotePattern: unitRe,
      };
    }
    const wordKwhRe =
      /\b([a-zäöüß]+(?:tausend|hundert)[a-zäöüß]*)(?:\s*(?:kwh|kilowattstunden?|kwp|mwh))?\b/i;
    const wordMatch = declarativeText.match(wordKwhRe);
    if (wordMatch) {
      const phrase = wordMatch[0]!.trim();
      return {
        proposedValue: phrase,
        shortValue: phrase,
        quotePattern: wordKwhRe,
      };
    }
    const bareOnlyRe =
      /^(?:ja[,.\s]+|also[,.\s]+|wir\s+haben\s+|wir\s+verbrauchen\s+|das\s+sind\s+)?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{2,7}(?:,\d+)?)(?:\s+tausend)?(?:\s+(?:im|pro)\s+jahr)?[.!]*$/i;
    const bareMatch = declarativeText.trim().match(bareOnlyRe);
    if (bareMatch) {
      const rawNum = bareMatch[1]!.trim();
      const hasThousand = /\btausend\b/i.test(bareMatch[0]!);
      const val = hasThousand ? `${rawNum} Tausend` : rawNum;
      return {
        proposedValue: val,
        shortValue: val,
        quotePattern: new RegExp(rawNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      };
    }
    return null;
  }

  // 10c. Beheizte Wohnfläche in m² (`conv_living_area`)
  if (/conv_living_area|wohnfläche|living\s+area/i.test(key)) {
    const sqmRe = /\b(\d{1,5}(?:[.,]\d+)?)\s*(?:m²|m2|qm|quadratmeter\w*)\b/i;
    const sqmMatch = declarativeText.match(sqmRe);
    if (sqmMatch) {
      const disp = `${sqmMatch[1]!.replace('.', ',')} m²`;
      return {
        proposedValue: disp,
        shortValue: disp,
        quotePattern: sqmRe,
      };
    }
    return null;
  }

  // 10d. Engster Durchgang zum Aufstellraum (`4de79312-09c1-4786-af04-56ff91d32a12`)
  if (/4de79312|engste[rn]?\s+durchgang|narrowest\s+and\s+lowest\s+passage/i.test(key)) {
    const pairRe =
      /\b\d+(?:[.,]\d+)?\s*(?:cm|zentimeter|m|meter|mm)?\s*(?:x|×|mal|auf|und|,)\s*\d+(?:[.,]\d+)?\s*(?:cm|zentimeter|m|meter|mm)\b/i;
    const pairMatch = declarativeText.match(pairRe);
    if (pairMatch) {
      const raw = pairMatch[0]!.trim();
      return {
        proposedValue: raw,
        shortValue: raw,
        quotePattern: pairRe,
      };
    }
    const singleCmRe = /\b\d+(?:[.,]\d+)?\s*(?:cm|zentimeter)\b(?:\s*(?:breit|hoch))?/i;
    const singleMatch = declarativeText.match(singleCmRe);
    if (singleMatch) {
      const raw = singleMatch[0]!.trim();
      return {
        proposedValue: raw,
        shortValue: raw,
        quotePattern: singleCmRe,
      };
    }
    return null;
  }

  // 11. Leitungsweg Garage / Stellplatz (`cable_route_notes`)
  if (/cable_route|leitungsweg/i.test(key)) {
    if (
      /\b(?:leerrohr\w*|kellerwand|kernbohrung|kabelkanal|durch\s+den\s+keller|erdarbeiten|pflaster|direkt\s+nebenan)\b/i.test(
        lower,
      )
    ) {
      const val = /\bleerrohr/i.test(lower)
        ? 'Leerrohr vorhanden'
        : /\bkernbohrung|kellerwand/i.test(lower)
          ? 'Durchführung Kellerwand'
          : /\berdarbeiten|pflaster/i.test(lower)
            ? 'Außenweg (Pflaster / Erdarbeiten)'
            : 'Leitungsweg Keller zur Garage geklärt';
      return {
        proposedValue: val,
        shortValue: val,
        quotePattern:
          /\b(?:leerrohr\w*|kellerwand|kernbohrung|kabelkanal|durch\s+den\s+keller|erdarbeiten|pflaster|direkt\s+nebenan)[^.!?]*/i,
      };
    }
    return null;
  }

  // 12. Umsetzungszeitraum (`implementation-timeline`, `implementation_timeline`)
  if (/timeline|umsetzung\w*|wann\s+soll\s+das\s+projekt|carried\s+out/i.test(key)) {
    const timelineRe =
      /\b(?:in\s+(?:\d+|ein(?:er)?|zwei|drei|vier|fünf|sechs|sieben|acht|zehn|zwölf)\s*(?:wochen?|monaten?|tagen?)|nächste[ns]?\s+(?:woche|monat|jahr|frühjahr|sommer|herbst|winter)|im\s+(?:frühjahr|frühling|sommer|herbst|winter|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)|schnellstmöglich|so\s+schnell\s+wie\s+möglich|ab\s+sofort|sofort(?:\s+umsetzen)?|quartal\s*[1-4]|q[1-4]\s*202\d)\b/i;
    const m = declarativeText.match(timelineRe);
    if (m) {
      const raw = m[0]!.trim();
      const pretty = raw.charAt(0).toUpperCase() + raw.slice(1);
      return {
        proposedValue: pretty,
        shortValue: pretty,
        quotePattern: timelineRe,
      };
    }
    return null;
  }

  // 13. Gebäudetyp (`property type`)
  if (/property\s+type|gebäudetyp/i.test(key)) {
    const propMatch = declarativeText.match(
      /\b(Einfamilienhaus|Zweifamilienhaus|Mehrfamilienhaus|Doppelhaushälfte|Reihenmittelhaus|Reihenendhaus|Reihenhaus|Bungalow)\b/i,
    );
    if (propMatch) {
      const raw = propMatch[1]!;
      const val = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
      return {
        proposedValue: val,
        shortValue: val,
        quotePattern:
          /\b(?:Einfamilienhaus|Zweifamilienhaus|Mehrfamilienhaus|Doppelhaushälfte|Reihenmittelhaus|Reihenendhaus|Reihenhaus|Bungalow)\b/i,
      };
    }
    return null;
  }

  // 14. Zählernummer (`meter number`, `meter cabinet number`)
  if (/meter\s+(?:cabinet\s+)?number|zählernummer/i.test(key)) {
    const numMatch = declarativeText.match(/\b([1-9][A-Z]{2,4}\d{6,12}|\d{7,14})\b/i);
    if (numMatch) {
      const code = numMatch[1]!.toUpperCase();
      return {
        proposedValue: code,
        shortValue: code,
        quotePattern: new RegExp(`\\b${numMatch[1]}\\b`, 'i'),
      };
    }
    return null;
  }

  // 15. Explicit Radio/Checkbox option match on active question
  if (item.options && item.options.length > 0) {
    for (const opt of item.options) {
      const cleanOpt = sanitizeNoDashes(opt).trim();
      if (!cleanOpt || /^(?:sonstige|unklar|nicht\s+sicher|noch\s+unklar)$/i.test(cleanOpt)) {
        continue;
      }
      if (cleanOpt.length >= 4) {
        const escaped = cleanOpt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const optRe = new RegExp(`\\b${escaped}\\b`, 'i');
        const negatedOptRe = new RegExp(`\\b(?:kein|keine|nicht|ohne)\\s+${escaped}\\b`, 'i');
        if (optRe.test(declarativeText) && !negatedOptRe.test(declarativeText)) {
          return {
            proposedValue: cleanOpt,
            shortValue: cleanOpt,
            quotePattern: optRe,
          };
        }
      }
    }
  }

  // 16. Active Yes/No Decision Questions (Denkmalschutz, Eigentümer, Gerüst, Energiemanagement, Solarthermie, etc.)
  if (isYesNoQuestion(item)) {
    const ynSource = (questionScopedDeclarative ?? declarativeText).trim();
    const ynLower = ynSource.toLowerCase();
    if (!ynLower) return null;

    const hasExplicitNo =
      /\b(?:nein|nee|nö|auf\s+keinen\s+fall|gar\s+nicht|haben\s+wir\s+nicht|gibt\s+es\s+nicht|steht\s+nicht|kein\s+denkmalschutz|keine\s+solarthermie|kein\s+vergleichsangebot|leider\s+nicht)\b/i.test(
        ynLower,
      );
    const hasExplicitYes =
      /\b(?:ja|jawoll|natürlich|selbstverständlich|auf\s+jeden\s+fall|genau|stimmt|richtig|klar|kein\s+problem|gerne|ist\s+gewünscht|sind\s+wir|gehört\s+uns)\b/i.test(
        ynLower,
      );

    if (hasExplicitNo && !/\bdoch\b/i.test(ynLower)) {
      return {
        proposedValue: 'Nein',
        shortValue: 'Nein',
        quotePattern:
          /\b(?:nein|nee|nö|auf\s+keinen\s+fall|gar\s+nicht|haben\s+wir\s+nicht|gibt\s+es\s+nicht|kein\s+\w+)[^.!?]*/i,
      };
    }
    if (hasExplicitYes && !hasExplicitNo) {
      return {
        proposedValue: 'Ja',
        shortValue: 'Ja',
        quotePattern:
          /\b(?:ja|jawoll|natürlich|selbstverständlich|auf\s+jeden\s+fall|genau|stimmt|richtig|klar|kein\s+problem|gerne)[^.!?]*/i,
      };
    }
  }

  return null;
}

/**
 * Browser-side zero-latency matcher for the currently displayed active question:
 * - Runs immediately on every ~1s stitched transcript slice (before any LLM roundtrip!).
 * - Enforces all `docs/CONTRACT.md` invariants:
 *   - Silence / noise / filler never matches.
 *   - `humanEdited` items are never touched.
 *   - Signatures and pure photo-only items are never marked `filled` via speech.
 *   - Contradictions against existing photo evidence remain `conflict` (unless consultant verifies physically on-site).
 *   - Zero em/en dashes (`—` / `–`) in visible status text.
 */
export function tryInstantMatchActiveQuestion(params: {
  rollingWindowText: string;
  latestSliceText?: string;
  questionScopedText?: string;
  startSeconds: number;
  activeQuestion: ActiveQuestionTarget | null | undefined;
  speakerHint?: RollingSpeakerLabel;
  /** Recording of the consultant's own notes: a question and its answer may be one phrase. */
  soloNotes?: boolean;
}): InstantQuestionMatchResult | null {
  const { activeQuestion } = params;
  if (!activeQuestion) return null;

  // Hard CONTRACT.md guardrails
  if (activeQuestion.humanEdited) return null;
  if (isSignatureField(activeQuestion)) return null;
  if (isStrictPhotoSlot(activeQuestion) && !activeQuestion.hasPhotoEvidence) return null;

  if (isSilentOrNoiseTranscript(params.rollingWindowText, { hasActiveContext: true })) {
    return null;
  }
  if (
    params.latestSliceText !== undefined &&
    isSilentOrNoiseTranscript(params.latestSliceText, { hasActiveContext: true })
  ) {
    return null;
  }

  if (
    isAskerTrailingOwnQuestion(
      params.latestSliceText ?? params.rollingWindowText,
      activeQuestion,
      Boolean(params.soloNotes),
    )
  ) {
    return null;
  }

  const declarativeText = extractDeclarativeAnswerText(params.rollingWindowText);
  if (!declarativeText || isSilentOrNoiseTranscript(declarativeText, { hasActiveContext: true })) {
    return null;
  }

  const questionScopedDeclarative =
    params.questionScopedText !== undefined
      ? extractDeclarativeAnswerText(params.questionScopedText)
      : undefined;

  const domainMatch = matchQuestionDomain(
    activeQuestion,
    declarativeText,
    questionScopedDeclarative,
  );
  if (!domainMatch) return null;

  const rawQuote = sliceVerbatimQuote(declarativeText, domainMatch.quotePattern);
  const verbatimQuote = params.rollingWindowText.includes(rawQuote)
    ? rawQuote
    : declarativeText.slice(0, 120).trim();
  if (!verbatimQuote || !params.rollingWindowText.includes(verbatimQuote)) {
    return null;
  }

  const speakerRole: RollingSpeakerLabel =
    params.speakerHint ?? inferRollingSpeakerFromText(declarativeText);
  const isConsultantPhysicalCheck =
    speakerRole === 'Berater (Solo-Notiz)' &&
    /\b(berater-notiz|vor\s+ort\s+geprüft|abgeklemmt|stillgelegt|außer\s+betrieb|demontiert)\b/i.test(
      declarativeText,
    );

  const existingPhotoText =
    activeQuestion.photoProposal ||
    (activeQuestion.hasPhotoEvidence ? activeQuestion.value[0] : '') ||
    '';
  const contradictsPhoto = Boolean(
    (activeQuestion.hasPhotoEvidence || Boolean(activeQuestion.photoProposal)) &&
    !isConsultantPhysicalCheck &&
    valuesConflictWithPhoto(existingPhotoText, domainMatch.proposedValue),
  );

  const timestamp = formatRollingTimestamp(params.startSeconds);
  const cleanProposed = sanitizeNoDashes(domainMatch.proposedValue);
  const cleanShort = sanitizeNoDashes(domainMatch.shortValue || domainMatch.proposedValue);

  if (contradictsPhoto) {
    return {
      matched: true,
      itemId: activeQuestion.id,
      nextStatus: 'conflict',
      proposedValue: cleanProposed,
      shortValue: 'Foto & Aussage widersprüchlich',
      verbatimQuote,
      timestamp,
      startSeconds: Math.max(0, Math.floor(params.startSeconds)),
      speakerRole,
      statusAnnouncement: `Widerspruch erkannt: ${cleanShort} · Beleg angehängt`,
      provisional: true,
      contradictsPhoto: true,
      note: sanitizeNoDashes(
        `Widerspruch erkannt: Foto zeigt „${existingPhotoText}“, Gespräch (${timestamp}): „${verbatimQuote}“.`,
      ),
    };
  }

  if (domainMatch.requiresHumanReview || (domainMatch.hazard && domainMatch.hazard !== 'none')) {
    return {
      matched: true,
      itemId: activeQuestion.id,
      nextStatus: 'needs_human',
      proposedValue: cleanProposed,
      shortValue: cleanShort.endsWith('prüfen') ? cleanShort : `${cleanShort} · prüfen`,
      verbatimQuote,
      timestamp,
      startSeconds: Math.max(0, Math.floor(params.startSeconds)),
      speakerRole,
      statusAnnouncement: `Beantwortet: ${cleanShort} · Beleg angehängt`,
      provisional: true,
      requiresHumanReview: true,
      hazard: domainMatch.hazard ?? 'none',
      note: sanitizeNoDashes(
        `Live im Gespräch erkannt (${timestamp}): „${verbatimQuote}“ · Fachprüfung vorgemerkt.`,
      ),
    };
  }

  // If item was already in conflict and customer merely repeats a non-photo claim without physical consultant check, keep conflict
  if (activeQuestion.status === 'conflict' && !isConsultantPhysicalCheck && existingPhotoText) {
    const matchesPhotoSide =
      existingPhotoText.toLowerCase().includes(cleanProposed.toLowerCase()) ||
      cleanProposed.toLowerCase().includes(existingPhotoText.toLowerCase());
    if (!matchesPhotoSide) {
      return null;
    }
  }

  return {
    matched: true,
    itemId: activeQuestion.id,
    nextStatus: 'filled',
    proposedValue: cleanProposed,
    shortValue: cleanShort.length > 40 ? `${cleanShort.slice(0, 37)}…` : cleanShort,
    verbatimQuote,
    timestamp,
    startSeconds: Math.max(0, Math.floor(params.startSeconds)),
    speakerRole,
    statusAnnouncement: `Beantwortet: ${cleanShort} · Beleg angehängt`,
    provisional: true,
    hazard: 'none',
    note: sanitizeNoDashes(`Live aus Gespräch (${timestamp}) belegt: „${verbatimQuote}“.`),
    answerText: declarativeText,
    ...(domainMatch.settleBeforeTick ? { settleBeforeTick: true } : {}),
  };
}

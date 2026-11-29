/**
 * Background re-check ("Gegenprüfung") of the whole conversation while the recording continues.
 *
 * The live path (`live-voice-sync.ts`) judges one short turn at a time and sometimes ticks a
 * fragment ("Das wäre auch ganz gut") or the consultant's own remark as an answer. This layer
 * reads the full transcript once in a while and returns only the points that should change:
 * `confirm` (nothing visible), `revert` (a senseless voice tick goes back to open), `correct` and
 * `add` (both become a dashed proposal the consultant confirms with one tap).
 *
 * The model is never trusted on its own: every value needs a verbatim quote that exists in the
 * transcript, is not the consultant's question, carries content (not filler) and supports the
 * value. Human edits and photo values are never touched. See `validateVoiceReviewChanges`.
 */
import {
  checkAnswerPlausibility,
  extractNormalizedNumbers,
} from '../src/components/ui-brainstorming/answerPlausibility.ts';
import { isHedgedSpokenAnswer } from '../src/components/ui-brainstorming/spokenAnswerHold.ts';
import { getServerConfig } from './env.ts';
import { generateGeminiJson } from './partners/gemini.ts';

export type VoiceReviewSegment = {
  startSeconds: number;
  speaker: string;
  text: string;
};

export type VoiceReviewItemSource = 'voice' | 'photo' | 'human' | 'none';

export type VoiceReviewItem = {
  id: string;
  label: string;
  status: 'filled' | 'missing' | 'conflict' | 'needs_human';
  value: string[];
  source: VoiceReviewItemSource;
  humanEdited: boolean;
  /** A spoken answer that waits for OK (dashed "Vorschlag · OK offen"), not yet in `value`. */
  pendingValue?: string;
};

export type VoiceReviewAction = 'confirm' | 'correct' | 'revert' | 'add';

export type VoiceReviewChange = {
  itemId: string;
  action: VoiceReviewAction;
  /** New value for `correct` / `add`; optional partial value for `revert` (becomes a proposal). */
  value?: string;
  /** Verbatim passage of the transcript (as it stands there). Empty only for a bare `revert`. */
  quote: string;
  reason: string;
  /** Recording second of the segment that holds the quote. */
  startSeconds?: number;
  /** The answer was vague ("ich glaube", "ungefähr"): it stays a proposal. */
  hedged?: boolean;
  /** Short German reason when the value is implausible (shown as "· nachfragen"). */
  plausibilityReason?: string;
};

export type VoiceReviewRejection = {
  itemId: string;
  action: string;
  why: string;
};

export type VoiceReviewResult = {
  visitId: string;
  mode: 'live-gemini' | 'unavailable';
  changes: VoiceReviewChange[];
  /** Model suggestions the code-side rules threw out (diagnosis only, never applied). */
  rejected: VoiceReviewRejection[];
  segmentCount: number;
  latencyMs: number;
  modelUsed?: string;
  cached?: boolean;
};

export const VOICE_REVIEW_LIMITS = {
  maxSegments: 400,
  maxTranscriptChars: 60_000,
  maxItems: 100,
  maxValueChars: 120,
  maxReasonChars: 200,
};

// ── Text helpers ────────────────────────────────────────────────────────────────────────────────

/** Lower case, no punctuation, single spaces. Digits keep their order ("400.000" → "400000"). */
export function normalizeReviewText(text: string): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/(\d)[.,](?=\d)/g, '$1')
    .replace(/[„“”"‚‘’'`´«»()[\]{}…!?.,;:/\\*_~–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text: string): string[] {
  return normalizeReviewText(text).split(' ').filter(Boolean);
}

/** No dashes in UI texts; single spaces; clamped. */
function cleanUiText(text: unknown, max: number): string {
  const s = String(text ?? '')
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[„“"'\s]+|[“”"'\s]+$/g, '')
    .trim();
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

/** Filler and function words: a quote made only of these is never an answer. */
const FILLER_WORDS = new Set(
  (
    'der die das den dem des ein eine einen einem einer eines und oder aber auch so also äh ähm ehm hm hmm mhm ' +
    'okay ok gut genau richtig ganz wäre wären würde ist sind war waren bin bist hat haben habe hast wir ich sie er ' +
    'es du ihr ihnen uns mal noch nur schon da hier dann wie was wer wo zu zum zur von vom bei beim mit für auf an ' +
    'in im am um aus nach wissen weiß verstehe versteh verstanden klar alles sehr eben halt nun naja na wohl sagen ' +
    'gesagt sag meine mein meinen ihre ihren unser unsere schön super prima toll danke bitte entschuldigung gerne ' +
    'gern dass denn doch jetzt gleich erstmal mache machen macht wird werden kann können muss müssen soll sollen ' +
    'sicher unsicher glaube glaub denke ungefähr etwa circa vielleicht moment sekunde frage fragen noch einmal ' +
    'quasi sozusagen irgendwie eigentlich jedenfalls jeden fall natürlich klasse alles klar tja ach oh ah aha'
  ).split(/\s+/),
);

const YES_NO_WORDS = new Set([
  'ja',
  'jawohl',
  'jo',
  'nein',
  'nö',
  'ne',
  'nee',
  'kein',
  'keine',
  'keinen',
  'keiner',
  'nicht',
  'doch',
  'gewünscht',
  'vorhanden',
  'gibt',
  'nie',
  'niemals',
]);

const UNIT_TOKENS = new Set([
  'kwp',
  'kwh',
  'kw',
  'a',
  'ampere',
  'm',
  'qm',
  'm2',
  'grad',
  'jahr',
  'jahre',
]);

function isNumberToken(t: string): boolean {
  return /\d/.test(t) || extractNormalizedNumbers(t).length > 0;
}

function contentTokens(text: string): string[] {
  return tokens(text).filter(
    (t) => t.length >= 3 && !FILLER_WORDS.has(t) && !YES_NO_WORDS.has(t) && !isNumberToken(t),
  );
}

function isYesNoValue(value: string): boolean {
  return /^(ja|nein)\b/i.test(value.trim());
}

function stemOverlap(a: string, b: string): boolean {
  const n = Math.min(5, a.length, b.length);
  if (n < 3) return a === b;
  return a.slice(0, n) === b.slice(0, n);
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

// ── Locating a quote ────────────────────────────────────────────────────────────────────────────

export type QuoteLocation = {
  /** First and last segment index of the shortest window (1–3 consecutive segments). */
  start: number;
  end: number;
};

/**
 * Finds the quote in the transcript. Fragments cut into consecutive turns ("Das wäre auch ganz
 * gut." + "zu wissen") are joined, at most three segments. The newest occurrence wins.
 */
export function locateQuote(segments: VoiceReviewSegment[], quote: string): QuoteLocation | null {
  const q = normalizeReviewText(quote);
  if (q.length < 1) return null;
  const norm = segments.map((s) => normalizeReviewText(s.text));
  for (let width = 1; width <= 3; width++) {
    for (let i = norm.length - width; i >= 0; i--) {
      // Whole words only: "60" must not match inside "1960".
      const joined = ` ${norm.slice(i, i + width).join(' ')} `;
      if (joined.includes(` ${q} `)) return { start: i, end: i + width - 1 };
    }
  }
  return null;
}

const INTERROGATIVE_START_RE =
  /^(?:wie|was|wann|wo|wohin|woher|welche[rsmn]?|wieviel|wie\s+viel|warum|weshalb|gibt\s+es|geht\s+es|haben\s+sie|hätten\s+sie|ist\s+(?:das|es|der|die|ihr|ihre)|sind\s+(?:das|sie|die)|können\s+sie|könnten\s+sie|wissen\s+sie|wurde|hat\s+(?:das|der|die|ihr))\b/i;

function splitSentences(text: string): string[] {
  // Dots inside numbers ("16.06.2006", "400.000") and after "ca"/"z. B." do not end a sentence.
  const safe = text
    .replace(/(\d)\.(?=\d)/g, '$1\u2024')
    .replace(/(?<![\p{L}])(ca|bzw|evtl|ggf|inkl|z\.\s?b|u\.\s?a)\./giu, (m) =>
      m.replace(/\./g, '\u2024'),
    );
  const out: string[] = [];
  const re = /[^.!?…]+(?:[.!?…]+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(safe)) !== null) {
    if (m[0].trim()) out.push(m[0].trim().replace(/\u2024/g, '.'));
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return out.length > 0 ? out : [text];
}

function isQuestionSentence(sentence: string): boolean {
  const s = sentence.trim();
  if (/\?\s*$/.test(s)) return true;
  // Unpunctuated W-question ("Wie ist es noch mal von"): a question start without an end mark.
  return !/[.!…]\s*$/.test(s) && INTERROGATIVE_START_RE.test(s);
}

/** Sentences of the quote's window and the shortest run of them that holds the quote. */
function quoteSentenceRun(
  segments: VoiceReviewSegment[],
  loc: QuoteLocation,
  quote: string,
): { sentences: string[]; start: number; end: number } {
  const q = ` ${normalizeReviewText(quote)} `;
  const sentences = segments.slice(loc.start, loc.end + 1).flatMap((s) => splitSentences(s.text));
  const norm = sentences.map((s) => normalizeReviewText(s));
  for (let width = 1; width <= sentences.length; width++) {
    for (let i = 0; i + width <= sentences.length; i++) {
      if (` ${norm.slice(i, i + width).join(' ')} `.includes(q)) {
        return { sentences, start: i, end: i + width - 1 };
      }
    }
  }
  return { sentences, start: 0, end: sentences.length - 1 };
}

/**
 * True when every sentence that holds the quote is a question: the consultant's own question
 * ("Wie hoch ist ihr jährlicher Stromverbrauch?") never counts as an answer.
 */
export function quoteIsOnlyQuestion(
  segments: VoiceReviewSegment[],
  loc: QuoteLocation,
  quote: string,
): boolean {
  const run = quoteSentenceRun(segments, loc, quote);
  return run.sentences.slice(run.start, run.end + 1).every(isQuestionSentence);
}

/** Text right before the quote: earlier sentences of its window plus a few earlier segments. */
function contextBeforeQuote(
  segments: VoiceReviewSegment[],
  loc: QuoteLocation,
  quote: string,
  segmentsBack = 3,
): string {
  const run = quoteSentenceRun(segments, loc, quote);
  const before = segments
    .slice(Math.max(0, loc.start - segmentsBack), loc.start)
    .map((s) => s.text);
  return [...before, ...run.sentences.slice(0, run.start)].join(' ');
}

/** True when a question about this point's topic was asked right before the quote. */
function topicAskedBefore(contextText: string, item: VoiceReviewItem, value: string): boolean {
  const questions = splitSentences(contextText).filter(isQuestionSentence);
  if (questions.length === 0) return false;
  const topic = [...contentTokens(item.label), ...tokens(value).filter((t) => UNIT_TOKENS.has(t))];
  if (topic.length === 0) return false;
  return questions.some((qs) => {
    const qTokens = tokens(qs);
    return topic.some((t) =>
      qTokens.some((w) => stemOverlap(t, w) || (UNIT_TOKENS.has(t) && w.startsWith(t))),
    );
  });
}

// ── Code-side rules ─────────────────────────────────────────────────────────────────────────────

export type RawReviewChange = {
  itemId?: unknown;
  action?: unknown;
  value?: unknown;
  quote?: unknown;
  reason?: unknown;
};

type QuoteCheck = { ok: true; loc: QuoteLocation; hedged: boolean } | { ok: false; why: string };

/**
 * One quote for one value. Rules (enforced here, whatever the model said):
 * - the quote exists in the transcript (case and punctuation ignored, up to 3 joined turns);
 * - it is not only the consultant's own question;
 * - it carries content: filler and half sentences ("Das wäre auch ganz gut", "zum äh") never count;
 * - every number of the value is in the quote; a text value shares a word with the quote;
 * - a bare number ("Ja 60") only counts right after a question about this point's topic.
 */
export function checkQuoteForValue(
  segments: VoiceReviewSegment[],
  item: VoiceReviewItem,
  value: string,
  quote: string,
): QuoteCheck {
  if (!quote.trim()) return { ok: false, why: 'quote_missing' };
  const loc = locateQuote(segments, quote);
  if (!loc) return { ok: false, why: 'quote_not_in_transcript' };
  if (quoteIsOnlyQuestion(segments, loc, quote)) return { ok: false, why: 'quote_is_question' };

  const quoteTokens = tokens(quote);
  const quoteContent = contentTokens(quote);
  const quoteNumbers = extractNormalizedNumbers(quote);
  const hasYesNo = quoteTokens.some((t) => YES_NO_WORDS.has(t));
  const yesNoValue = isYesNoValue(value);

  if (quoteContent.length === 0 && quoteNumbers.length === 0 && !(yesNoValue && hasYesNo)) {
    return { ok: false, why: 'quote_is_filler' };
  }

  const valueNumbers = extractNormalizedNumbers(value);
  if (valueNumbers.some((n) => !quoteNumbers.some((m) => sameNumber(n, m)))) {
    return { ok: false, why: 'value_number_not_in_quote' };
  }

  const valueContent = contentTokens(value).filter((t) => !UNIT_TOKENS.has(t));
  if (yesNoValue) {
    // "kein Leerrohr …" + "von dem Dach bis zum Erdgeschoss": the cue may be a few turns earlier.
    const cueNearby = splitSentences(contextBeforeQuote(segments, loc, quote, 4))
      .filter((sentence) => !isQuestionSentence(sentence))
      .some((sentence) => tokens(sentence).some((t) => YES_NO_WORDS.has(t)));
    if (!hasYesNo && !cueNearby) return { ok: false, why: 'yes_no_without_cue' };
  } else if (valueNumbers.length === 0) {
    if (valueContent.length === 0) return { ok: false, why: 'value_without_content' };
    if (!valueContent.some((v) => quoteContent.some((q) => stemOverlap(v, q)))) {
      return { ok: false, why: 'value_not_in_quote' };
    }
  }

  // Bare value ("Ja 60", "Zehn"): only as the answer to a question about this topic just before.
  if (quoteContent.length === 0 && quoteNumbers.length > 0) {
    if (!topicAskedBefore(contextBeforeQuote(segments, loc, quote), item, value)) {
      return { ok: false, why: 'bare_number_without_question' };
    }
  }

  // Vague answer: hedge words in the quoted sentence, or a short hedged reply right after
  // ("Ist das richtig?" "Ich glaube schon.").
  const quotedText = segments
    .slice(loc.start, loc.end + 1)
    .map((s) => s.text)
    .join(' ');
  const following = segments.slice(loc.end + 1, loc.end + 3).map((s) => s.text);
  const hedged =
    isHedgedSpokenAnswer(quote) ||
    isHedgedSpokenAnswer(sentenceAround(quotedText, quote)) ||
    following.some((t) => tokens(t).length <= 8 && isHedgedSpokenAnswer(t) && !t.includes('?'));
  return { ok: true, loc, hedged };
}

function sentenceAround(text: string, quote: string): string {
  const q = ` ${normalizeReviewText(quote)} `;
  return splitSentences(text).find((s) => ` ${normalizeReviewText(s)} `.includes(q)) ?? quote;
}

function isUntouchable(item: VoiceReviewItem): string | null {
  if (item.humanEdited || item.source === 'human') return 'human_edited';
  if (item.source === 'photo') return 'photo_value';
  if (/unterschrift|signature/i.test(item.label)) return 'signature';
  return null;
}

function currentVoiceValue(item: VoiceReviewItem): string {
  if (item.source === 'voice' && item.value.length > 0) return item.value.join(', ');
  return item.pendingValue ?? '';
}

function sameValue(a: string, b: string): boolean {
  return normalizeReviewText(a) === normalizeReviewText(b);
}

/**
 * The newest plain statement in the transcript that proves a numeric value ("Ja, mein
 * Geburtsdatum ist der 16.06.2006."). Used so a revert never silently drops a stated number:
 * such a point becomes a proposal instead of going back to open.
 */
function findSupportForNumericValue(
  segments: VoiceReviewSegment[],
  item: VoiceReviewItem,
  value: string,
): { quote: string; startSeconds?: number; hedged: boolean } | null {
  const numbers = extractNormalizedNumbers(value);
  if (numbers.length === 0) return null;
  for (let i = segments.length - 1; i >= 0; i--) {
    for (const sentence of splitSentences(segments[i]!.text)) {
      if (isQuestionSentence(sentence)) continue;
      const found = extractNormalizedNumbers(sentence);
      if (!numbers.every((n) => found.some((m) => sameNumber(n, m)))) continue;
      const check = checkQuoteForValue(segments, item, value, sentence);
      if (check.ok) {
        return {
          quote: sentence,
          startSeconds: segments[check.loc.start]?.startSeconds,
          hedged: check.hedged,
        };
      }
    }
  }
  return null;
}

/**
 * Applies the code-side rules to the model's suggestions. Returns only changes that may be shown,
 * at most one per point (the first valid one), plus the rejected ones for diagnosis.
 * - `revert` needs a spoken value (tick or waiting proposal); a stated number stays as a proposal.
 * - `correct` whose new value fails the rules falls back to `revert` (prefer revert over guessing).
 * - `correct` on a point without a spoken value is an `add`; `add` only on open points.
 * - `confirm` is invisible; it still needs a valid quote for the current value.
 */
export function validateVoiceReviewChanges(
  raw: RawReviewChange[],
  ctx: { segments: VoiceReviewSegment[]; items: VoiceReviewItem[] },
): { changes: VoiceReviewChange[]; rejected: VoiceReviewRejection[] } {
  const byId = new Map(ctx.items.map((i) => [i.id, i]));
  const changes: VoiceReviewChange[] = [];
  const rejected: VoiceReviewRejection[] = [];
  const done = new Set<string>();

  const buildRevert = (
    item: VoiceReviewItem,
    current: string,
    reason: string,
    partial?: { value: string; quote: string },
  ): VoiceReviewChange => {
    const change: VoiceReviewChange = { itemId: item.id, action: 'revert', quote: '', reason };
    // "Partially plausible": a revert may carry a smaller, proven value as a new proposal.
    if (partial?.value && partial.quote && !sameValue(partial.value, current)) {
      const check = checkQuoteForValue(ctx.segments, item, partial.value, partial.quote);
      if (check.ok) {
        return withPlausibility(
          {
            ...change,
            value: partial.value,
            quote: partial.quote,
            startSeconds: ctx.segments[check.loc.start]?.startSeconds,
            hedged: check.hedged,
          },
          item,
        );
      }
    }
    const support = findSupportForNumericValue(ctx.segments, item, current);
    if (support) return withPlausibility({ ...change, value: current, ...support }, item);
    return change;
  };

  for (const r of Array.isArray(raw) ? raw : []) {
    const itemId = typeof r?.itemId === 'string' ? r.itemId : '';
    const action = typeof r?.action === 'string' ? r.action : '';
    const reject = (why: string) => rejected.push({ itemId, action, why });
    if (!['confirm', 'correct', 'revert', 'add'].includes(action)) {
      reject('unknown_action');
      continue;
    }
    const item = byId.get(itemId);
    if (!item) {
      reject('unknown_item');
      continue;
    }
    if (done.has(itemId)) {
      reject('duplicate_item');
      continue;
    }
    const blocked = isUntouchable(item);
    if (blocked) {
      reject(blocked);
      continue;
    }
    const value = cleanUiText(r.value, VOICE_REVIEW_LIMITS.maxValueChars);
    const quote = String(r.quote ?? '')
      .trim()
      .slice(0, 600);
    const reason = cleanUiText(r.reason, VOICE_REVIEW_LIMITS.maxReasonChars);
    const current = currentVoiceValue(item);
    const isOpen = item.value.length === 0 && item.status !== 'filled';
    const push = (change: VoiceReviewChange) => {
      changes.push(change);
      done.add(itemId);
    };

    if (action === 'revert') {
      if (!current) {
        reject('nothing_to_revert');
        continue;
      }
      push(buildRevert(item, current, reason, { value, quote }));
      continue;
    }

    if (action === 'confirm') {
      if (!current) {
        reject('nothing_to_confirm');
        continue;
      }
      if (value && !sameValue(value, current)) {
        reject('confirm_other_value');
        continue;
      }
      const check = checkQuoteForValue(ctx.segments, item, current, quote);
      if (!check.ok) {
        reject(check.why);
        continue;
      }
      push({
        itemId,
        action: 'confirm',
        value: current,
        quote,
        reason,
        startSeconds: ctx.segments[check.loc.start]?.startSeconds,
        hedged: check.hedged,
      });
      continue;
    }

    // correct / add
    if (action === 'add' && !isOpen) {
      reject('add_on_answered_item');
      continue;
    }
    if (action === 'correct' && !current && !isOpen) {
      reject('nothing_to_correct');
      continue;
    }
    const resolved: VoiceReviewAction = action === 'correct' && current ? 'correct' : 'add';
    if (!value) {
      if (resolved === 'correct') push(buildRevert(item, current, reason));
      else reject('value_missing');
      continue;
    }
    if (current && sameValue(current, value)) {
      reject(resolved === 'correct' ? 'correct_same_value' : 'already_proposed');
      continue;
    }
    const check = checkQuoteForValue(ctx.segments, item, value, quote);
    if (!check.ok) {
      reject(check.why);
      // The model judged the spoken value wrong but could not prove a better one: revert.
      if (resolved === 'correct') push(buildRevert(item, current, reason));
      continue;
    }
    push(
      withPlausibility(
        {
          itemId,
          action: resolved,
          value,
          quote,
          reason,
          startSeconds: ctx.segments[check.loc.start]?.startSeconds,
          hedged: check.hedged,
        },
        item,
      ),
    );
  }
  return { changes, rejected };
}

function withPlausibility(change: VoiceReviewChange, item: VoiceReviewItem): VoiceReviewChange {
  if (!change.value || change.action === 'confirm') return change;
  const check = checkAnswerPlausibility({ id: item.id, label: item.label }, change.value);
  return check.ok ? change : { ...change, plausibilityReason: check.reason };
}

// ── Prompt and model call ───────────────────────────────────────────────────────────────────────

function formatSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const VOICE_REVIEW_SYSTEM_INSTRUCTION = [
  'Du prüfst im Hintergrund ein laufendes Beratungsgespräch einer PV und Wärmepumpen Hausbegehung gegen die Checkliste.',
  'Das Live System hat einzelne kurze Sprechabschnitte bewertet und dabei manchmal Unsinn abgehakt. Du siehst jetzt das ganze Gespräch.',
  'Die Sprecher Angaben im Transkript sind oft vertauscht. Entscheide NUR nach dem Inhalt: Wer fragt, ist der Berater. Wer auf eine Frage einen Wert nennt oder von "mein", "unser", "wir haben", "bei uns" spricht, ist der Kunde, egal wie die Zeile markiert ist.',
  'Wiederholt der Berater danach den Wert ("gut zu wissen, dass ... ist", "Ist das richtig?"), bestätigt das die Antwort des Kunden.',
  'Gib NUR Punkte zurück, bei denen sich etwas ändern soll, oder die du ausdrücklich bestätigst. Alles andere weglassen.',
  'Aktionen:',
  '- "confirm": der gesprochene Wert ist richtig belegt.',
  '- "revert": der gesprochene Wert ist kein Antwortinhalt (Füllwort, halber Satz, Bemerkung des Beraters, Frage, Echo) oder der Kunde ist unsicher und nennt keinen Wert. Punkt geht zurück auf offen. Lieber revert als raten.',
  '- "correct": der Punkt hat einen falschen gesprochenen Wert, im Gespräch steht klar ein anderer. Neuen Wert in "value".',
  '- "add": ein offener Punkt wurde im Gespräch beantwortet, aber nicht erfasst. Auch unplausible oder unsichere Werte ("400.000 kWh", "Ich glaube schon") sind ein "add"; sie werden nur als Vorschlag gezeigt.',
  'Regeln:',
  '1. Jeder Wert (auch bei "confirm") braucht "value" und "quote": ein wörtlicher, zusammenhängender Ausschnitt aus dem Transkript, so wie er dort steht, mit dem Wert darin (bei Ja/Nein mit dem Wort "ja", "nein" oder "kein"). Keine Umformulierung, keine Auslassungspunkte.',
  '2. Das Zitat stammt von der antwortenden Person. Die Frage des Beraters ist nie ein Beleg.',
  '3. Eine nackte Zahl, die direkt auf eine Zahlenfrage antwortet, zählt ("Wie viel kWp?" "Ja 60" ergibt 60 kWp). Ob der Wert plausibel ist, prüft ein anderer Schritt: auch unplausible Werte (z. B. 60 kWh Jahresverbrauch) sind eine Antwort und werden nicht verworfen.',
  '4. Füllwörter, abgebrochene Halbsätze ("zum äh", "Aber wir haben ein"), Bemerkungen des Beraters ("Das wäre auch ganz gut zu wissen") und Rückfragen zählen nie als Antwort.',
  '5. Vage Antworten ("ich glaube", "ungefähr", "so um die") sind erlaubt, bleiben aber Vorschläge; nenne den Wert trotzdem.',
  '6. Punkte mit source "human" oder humanEdited true und Punkte mit source "photo" NIE anfassen.',
  '7. Werte kurz auf Deutsch (max. 45 Zeichen), mit Einheit wo sinnvoll ("60 kWh", "1945", "Ja", "Nein, nur bis Erdgeschoss", "16.06.2006"). Keine Gedankenstriche. Bauteile ausschreiben.',
  '8. Ja/Nein Fragen: Wert beginnt mit "Ja" oder "Nein", gefolgt von einer kurzen Einschränkung, wenn der Kunde eine nennt.',
  '9. "reason": ein kurzer deutscher Satz, warum.',
  'Antworte nur als JSON: {"changes":[{"itemId":"...","action":"confirm|correct|revert|add","value":"...","quote":"...","reason":"..."}]}',
].join('\n');

const RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    changes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          itemId: { type: 'string' },
          action: { type: 'string', enum: ['confirm', 'correct', 'revert', 'add'] },
          value: { type: 'string' },
          quote: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['itemId', 'action', 'reason'],
      },
    },
  },
  required: ['changes'],
};

export function buildVoiceReviewPrompt(
  segments: VoiceReviewSegment[],
  items: VoiceReviewItem[],
): string {
  const checklist = items.map((i) => ({
    itemId: i.id,
    label: i.label,
    status: i.status,
    value: i.value,
    source: i.source,
    humanEdited: i.humanEdited,
    ...(i.pendingValue ? { proposalWaitingForOk: i.pendingValue } : {}),
  }));
  const transcript = segments
    .map(
      (s, idx) =>
        `#${idx} [${formatSeconds(s.startSeconds)}] ${s.speaker || 'Sprecher'}: ${s.text}`,
    )
    .join('\n');
  return [
    'CHECKLISTE (aktueller Stand):',
    JSON.stringify(checklist),
    '',
    'TRANSKRIPT (chronologisch, ein Abschnitt pro Zeile; Abschnitte können mitten im Satz getrennt sein):',
    transcript,
  ].join('\n');
}

/** Keeps the newest segments within the caps (the oldest are dropped first). */
export function capReviewSegments(segments: VoiceReviewSegment[]): VoiceReviewSegment[] {
  const kept: VoiceReviewSegment[] = [];
  let chars = 0;
  for (let i = segments.length - 1; i >= 0 && kept.length < VOICE_REVIEW_LIMITS.maxSegments; i--) {
    const s = segments[i]!;
    if (chars + s.text.length > VOICE_REVIEW_LIMITS.maxTranscriptChars) break;
    chars += s.text.length;
    kept.push(s);
  }
  return kept.reverse();
}

export type VoiceReviewGenerate = (params: {
  systemInstruction: string;
  prompt: string;
  responseJsonSchema: Record<string, unknown>;
}) => Promise<{ data: { changes?: RawReviewChange[] }; modelUsed: string; cached?: boolean }>;

const defaultGenerate: VoiceReviewGenerate = ({ systemInstruction, prompt, responseJsonSchema }) =>
  generateGeminiJson<{ changes?: RawReviewChange[] }>({
    systemInstruction,
    parts: [{ text: prompt }],
    thinkingLevel: 'LOW',
    responseJsonSchema,
    timeoutMs: 25_000,
  });

export async function runVoiceReview(
  body: { visitId: string; segments: VoiceReviewSegment[]; items: VoiceReviewItem[] },
  deps: { generate?: VoiceReviewGenerate; now?: () => number } = {},
): Promise<VoiceReviewResult> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const segments = capReviewSegments(body.segments.filter((s) => s.text.trim()));
  const base = { visitId: body.visitId, segmentCount: segments.length };
  const cfg = getServerConfig();
  const reviewable = body.items.filter((i) => !isUntouchable(i));
  if (segments.length === 0 || reviewable.length === 0) {
    return {
      ...base,
      mode: 'live-gemini',
      changes: [],
      rejected: [],
      latencyMs: now() - startedAt,
    };
  }
  if (!deps.generate && (cfg.forceMock || !cfg.geminiKey)) {
    // Honest fallback: no key, no review. The live answers stay as they are.
    return {
      ...base,
      mode: 'unavailable',
      changes: [],
      rejected: [],
      latencyMs: now() - startedAt,
    };
  }
  const { data, modelUsed, cached } = await (deps.generate ?? defaultGenerate)({
    systemInstruction: VOICE_REVIEW_SYSTEM_INSTRUCTION,
    prompt: buildVoiceReviewPrompt(segments, body.items),
    responseJsonSchema: RESPONSE_SCHEMA,
  });
  const { changes, rejected } = validateVoiceReviewChanges(data?.changes ?? [], {
    segments,
    items: body.items,
  });
  return {
    ...base,
    mode: 'live-gemini',
    changes,
    rejected,
    modelUsed,
    ...(cached ? { cached: true } : {}),
    latencyMs: now() - startedAt,
  };
}

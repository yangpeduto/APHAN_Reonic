/**
 * Spoken self-corrections ("Ja, nee, doch nicht", "Moment, falsch", "nein, warte").
 * Decided without the LLM, so a tick that was just set goes back to a proposal at once:
 * - inside the answer itself ("Ja, 16.06.2006. Ja, nee, doch nicht.") the answer is only a proposal;
 * - as the next statement right after a tick, that tick becomes a proposal again and the
 *   statement answers nothing else (it must never tick the next question with "Ja").
 */

const RETRACTION_RE = new RegExp(
  [
    'doch\\s+nicht',
    '(?:das\\s+)?(?:ist|war|stimmt)\\s+(?:so\\s+)?(?:doch\\s+)?(?:nicht\\s+(?:richtig|so)|falsch)',
    'stimmt\\s+(?:so\\s+)?(?:doch\\s+)?nicht',
    'nicht\\s+richtig',
    'falsch',
    'korrektur',
    'ich\\s+korrigiere',
    'quatsch',
    'blödsinn',
    'vergiss\\s+das',
    'streich\\s+das',
    'ach\\s+nein',
    '(?:nein|nee|moment|halt|stopp)[\\s,.!]+(?:warte|falsch|stopp|halt|moment)',
  ].join('|'),
  'iu',
);
const RETRACTION_ANY_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${RETRACTION_RE.source})(?![\\p{L}\\p{N}])`,
  'iu',
);

/** Filler that may surround a correction ("Ja, nee, doch nicht", "Oh, Moment, falsch"). */
const FILLER_WORDS = new Set([
  'ja',
  'nee',
  'ne',
  'nein',
  'oh',
  'ach',
  'äh',
  'ähm',
  'hm',
  'also',
  'mal',
  'so',
  'ok',
  'okay',
  'sorry',
  'entschuldigung',
  'warte',
  'moment',
  'halt',
  'das',
  'doch',
]);

/** True when the text contains a self-correction anywhere. */
export function containsSpokenRetraction(text: string): boolean {
  return RETRACTION_ANY_RE.test(text ?? '');
}

/**
 * True when the whole statement is only a correction of what was just said, without a new
 * value: no digits and at most a few words besides the correction and filler.
 */
export function isSpokenRetractionOnly(text: string): boolean {
  const clean = (text ?? '').trim();
  if (!clean || /\d/.test(clean)) return false;
  if (!containsSpokenRetraction(clean)) return false;
  const rest = clean
    .toLowerCase()
    .replace(RETRACTION_ANY_RE, ' ')
    .replace(new RegExp(RETRACTION_ANY_RE.source, 'giu'), ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !FILLER_WORDS.has(w));
  return rest.length <= 3;
}

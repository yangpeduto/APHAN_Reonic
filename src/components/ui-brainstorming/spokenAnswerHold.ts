import type { Status } from '../../domain.ts';
import { checkAnswerPlausibility } from './answerPlausibility.ts';
import type { BrainstormChecklistItem, BrainstormRisk } from './brainstormingData.ts';
import {
  expandTradeAbbreviations,
  shouldHoldSpokenPatchForConfirmation,
} from './spokenAnswerPolicy.ts';
import { containsSpokenRetraction } from './spokenCorrection.ts';

/**
 * Answer rule for spoken answers (decided by Sascha, 29.11.2026):
 * 1. A clear answer ticks the point off at once with its verbatim quote; the card moves on.
 * 2. A vague answer ("ich denke so 3 m") or one taken back in the same breath ("Ja, nee, doch
 *    nicht") only becomes a proposal ("Vorschlag · OK offen"). The card still moves on, but the
 *    point is not `filled` until the consultant taps OK.
 * 3. Points where a wrong value is expensive ALWAYS wait for OK, even after a clear answer.
 * 4. Replacing an answer that is already recorded waits for OK as before (`vorher …`).
 * 5. Implausible answers ("250.000 kWh", "31.02.1985", "Banane") wait as an inquiry proposal (`!`,
 *    "… · nachfragen") with a one-line reason, while the card still moves on.
 *
 * The same rule runs for the in-speech instant match, the server's early deterministic answer and
 * the LLM result, because all three are applied through `decideSpokenAnswerHold` in the client.
 */
export type SpokenAnswerHoldReason = 'replace' | 'hedged' | 'sensitive' | 'implausible';

export type SpokenAnswerHoldDecision = {
  reason: SpokenAnswerHoldReason;
  plausibilityReason?: string;
};

/**
 * Points that always need the consultant's OK after a spoken answer. Edit here only.
 * `itemIds`: built-in schemas (`src/pipeline/schema.ts`), Studio demo items
 * (`brainstormingData.ts`) and the official Reonic checklist UUIDs (`data/test-cases/*`).
 * `labelPatterns`: catch the same fields in schemas whose ids we do not know yet.
 */
export const CONFIRMATION_REQUIRED_SPOKEN_FIELDS: {
  itemIds: readonly string[];
  labelPatterns: readonly RegExp[];
} = {
  itemIds: [
    // Hauptsicherung / SLS-Nennstrom (A)
    'main_fuse_rating',
    // Abstand Wärmepumpe zum Nachbargebäude
    'hp_distance_neighbours',
    'a2aa5384-bca5-49f5-8528-3055955fa440',
    // Engster Durchgang zum Aufstellraum (Maße)
    '4de79312-09c1-4786-af04-56ff91d32a12',
    // Leitungsweg Keller zu Stellplatz / Garage
    'cable_route_notes',
    // Zählerschrank-Tausch
    'meter_cabinet_replacement',
    'meter-cabinet',
    '9e18fc3f-02f8-4064-bc94-9179ee9393de',
    // Dacheindeckung / Ziegeltyp
    'roof_tile_type',
    'roof-main',
    'roof-garage',
    'd9a11fbf-48f0-41ce-a06a-4ff3ad12a64b',
  ],
  labelPatterns: [
    /hauptsicherung|sls[\s-]*nennstrom|main\s+fuse/i,
    /abstand|entfernung|how\s+far|distance/i,
    /durchgang|narrowest|passage/i,
    /leitungsweg|kabelweg|cable\s+route/i,
    /zählerschrank|meter\s+cabinet\s+replacement/i,
    /dacheindeckung|ziegel|tile\s+type/i,
  ],
};

const CONFIRMATION_REQUIRED_ID_SET = new Set(CONFIRMATION_REQUIRED_SPOKEN_FIELDS.itemIds);

/** Labels like "Zählerschrank Nummer" / "Photo of a roof tile" are not the risky decision itself. */
const CONFIRMATION_LABEL_EXCLUSIONS = /\b(nummer|number|foto|fotos|photo|photos)\b/i;

/** True when a spoken answer for this point must always wait for the consultant's OK. */
export function requiresSpokenConfirmation(item: { id: string; label?: string }): boolean {
  if (CONFIRMATION_REQUIRED_ID_SET.has(item.id)) return true;
  const label = (item.label ?? '').trim();
  if (!label || CONFIRMATION_LABEL_EXCLUSIONS.test(label)) return false;
  return CONFIRMATION_REQUIRED_SPOKEN_FIELDS.labelPatterns.some((re) => re.test(label));
}

const NUMBER_WORDS =
  '(?:\\d|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwanzig|dreißig|vierzig|fünfzig|sechzig|siebzig|achtzig|hundert)';

/** Hedge words that make an answer a guess, not a fact (German speech, lower or upper case). */
const HEDGE_PHRASES: readonly string[] = [
  'ich\\s+denke?',
  'denke?\\s+(?:ich|mal)',
  'ich\\s+glaub(?:e)?',
  'glaub(?:e|en|t)?',
  'vielleicht',
  'ungefähr',
  'circa',
  'zirka',
  'ca\\.',
  'ca',
  'etwa',
  'so\\s+um\\s+die',
  'um\\s+die\\s+' + NUMBER_WORDS,
  'so\\s+' + NUMBER_WORDS,
  'müssten?',
  'dürften?',
  'könnten?',
  'schätz(?:e|en)?',
  'geschätzt',
  'schätzungsweise',
  'vermut(?:e|lich)',
  'wahrscheinlich',
  'eventuell',
  'möglicherweise',
  'angeblich',
  'keine\\s+ahnung',
  'weiß\\s+(?:ich\\s+)?nicht(?:\\s+(?:so\\s+)?genau)?',
  'nicht\\s+(?:ganz\\s+|so\\s+|hundertprozentig\\s+)?sicher',
  'meine\\s+ich',
  'nehme\\s+(?:ich\\s+)?an',
  'oder\\s+so',
  'mehr\\s+oder\\s+weniger',
];

const HEDGE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${HEDGE_PHRASES.join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

/** Sentence spans of a transcript (end punctuation stays with its sentence). */
function sentenceSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const re = /[^.!?…]+(?:[.!?…]+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].trim().length === 0) {
      if (re.lastIndex === m.index) re.lastIndex++;
      continue;
    }
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

/** Ordinal dots ("ca. 3 m", "z. B.") must not end a sentence for hedge purposes. */
function protectAbbreviationDots(text: string): string {
  return text.replace(/(?<![\p{L}])(ca|bzw|z\.\s?b|u\.\s?a|evtl|ggf|inkl|max|min|etc)\./giu, (s) =>
    s.replace(/\./g, '․'),
  );
}

/**
 * The sentence(s) of `segmentText` that carry the quoted answer. Without a findable quote the
 * whole segment counts (a false hold only costs one tap; a false `filled` costs money).
 */
export function answerSentencesForQuote(segmentText: string, quote: string): string {
  const text = segmentText ?? '';
  const q = (quote ?? '').replace(/^[„"“]+|[“"”]+$/g, '').trim();
  if (!text.trim()) return q;
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return `${text} ${q}`;
  const safe = protectAbbreviationDots(text);
  const spans = sentenceSpans(safe).filter((s) => s.start < idx + q.length && s.end > idx);
  if (spans.length === 0) return q;
  return text.slice(spans[0]!.start, spans[spans.length - 1]!.end);
}

/** True when the spoken answer is a guess: hedge words or a question mark at its end. */
export function isHedgedSpokenAnswer(answerText: string): boolean {
  const text = (answerText ?? '').trim();
  if (!text) return false;
  if (/\?\s*[“"”]?\s*$/.test(text)) return true;
  return HEDGE_RE.test(text.replace(/․/g, '.'));
}

export type SpokenAnswerHoldItem = {
  id: string;
  label?: string;
  itemType?: 'Radio' | 'Checkbox' | 'Freetext' | 'Image' | 'Signature';
  options?: readonly string[];
  status: Status;
  value: string[];
  shortValue: string;
  humanEdited?: boolean;
};

export type SpokenAnswerHoldPatch = {
  itemId: string;
  nextStatus: Status;
  proposedValue: string;
  shortValue: string;
  verbatimQuote?: string;
  protectedHumanEdit?: boolean;
  photoStillRequired?: boolean;
  /** Optional server flag (backwards compatible): the server already judged the answer vague. */
  hedged?: boolean;
};

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function repeatsCurrentAnswer(item: SpokenAnswerHoldItem, patch: SpokenAnswerHoldPatch): boolean {
  if (item.status !== 'filled') return false;
  const proposed = expandTradeAbbreviations(patch.proposedValue);
  const short = expandTradeAbbreviations(patch.shortValue || patch.proposedValue);
  return (
    item.value.some((v) => sameText(v, patch.proposedValue) || sameText(v, proposed)) ||
    sameText(item.shortValue, patch.shortValue) ||
    sameText(item.shortValue, short)
  );
}

/**
 * Decides whether a spoken answer ticks off immediately (`null`) or waits for confirmation,
 * returning both the hold reason and (for `'implausible'`) the single-line German explanation.
 */
export function getSpokenAnswerHoldDecision(
  beforeItem: SpokenAnswerHoldItem,
  patch: SpokenAnswerHoldPatch,
  context?: { askAgainItemId?: string | null; segmentText?: string; now?: Date },
): SpokenAnswerHoldDecision | null {
  if (beforeItem.humanEdited) return null;
  if (patch.protectedHumanEdit || patch.photoStillRequired) return null;

  // Implausible spoken answers ("250.000 kWh", "200 A", "31.02.1985") become a `!` proposal even
  // if the server already marked `needs_human`. Partial spoken dates (`patch.hedged`) stay `hedged`.
  if (!patch.hedged && (patch.nextStatus === 'filled' || patch.nextStatus === 'needs_human')) {
    const check = checkAnswerPlausibility(
      beforeItem,
      patch.proposedValue,
      context?.now ? { now: context.now } : undefined,
    );
    if (!check.ok) {
      return { reason: 'implausible', plausibilityReason: check.reason };
    }
  }

  if (patch.nextStatus !== 'filled') {
    return null;
  }
  if (repeatsCurrentAnswer(beforeItem, patch)) return null;

  // A guess is named as such first; a clear answer on a risky point still waits for OK.
  const answerText = answerSentencesForQuote(
    context?.segmentText ?? '',
    patch.verbatimQuote ?? patch.proposedValue,
  );
  // "Ja, 16.06.2006. Ja, nee, doch nicht.": a self-correction anywhere in the statement.
  if (
    patch.hedged ||
    isHedgedSpokenAnswer(answerText) ||
    containsSpokenRetraction(context?.segmentText ?? answerText)
  ) {
    return { reason: 'hedged' };
  }
  if (requiresSpokenConfirmation(beforeItem)) return { reason: 'sensitive' };

  return shouldHoldSpokenPatchForConfirmation(beforeItem, patch, context?.askAgainItemId)
    ? { reason: 'replace' }
    : null;
}

/**
 * Decides whether a spoken `filled` answer ticks off immediately (`null`) or waits for OK, and why.
 * Non-`filled` plausible results (conflict, needs_human, photo still required) and human edits are
 * never held here; they follow their own, already cautious path.
 */
export function decideSpokenAnswerHold(
  beforeItem: SpokenAnswerHoldItem,
  patch: SpokenAnswerHoldPatch,
  context?: { askAgainItemId?: string | null; segmentText?: string; now?: Date },
): SpokenAnswerHoldReason | null {
  return getSpokenAnswerHoldDecision(beforeItem, patch, context)?.reason ?? null;
}

/** Only a replacement of an existing answer takes over the question card; the others queue. */
export function isBlockingHoldReason(reason: SpokenAnswerHoldReason | undefined): boolean {
  return reason === undefined || reason === 'replace';
}

/** Checklist / summary line for a point whose spoken answer waits for OK. */
export const AWAITING_CONFIRMATION_LABEL = 'Vorschlag · OK offen';

/** Eyebrow in the detail card above the waiting answer. */
export function holdReasonNoticeLabel(reason: SpokenAnswerHoldReason | undefined): string {
  if (reason === 'implausible') return 'Unplausibel · noch mal nachfragen';
  if (reason === 'hedged') return 'Vorschlag · Antwort war unsicher';
  if (reason === 'sensitive') return 'Vorschlag · bitte bestätigen';
  return 'Neue Antwort aus dem Gespräch';
}

// ── Undo of an instant tick ────────────────────────────────────────────────────────────────────

/** State of one point right before a spoken answer ticked it off, kept for "Rückgängig". */
export type SpokenTickUndoEntry = {
  itemId: string;
  /** Evidence id the tick put in front; undo only applies while it is still the newest one. */
  evidenceId: string;
  /** Normalised value of the tick, to ignore a re-verification of the same statement. */
  tickedValue: string;
  before: BrainstormChecklistItem;
  risksBefore: BrainstormRisk[];
};

export function buildSpokenTickUndoEntry(
  before: BrainstormChecklistItem,
  evidenceId: string,
  tickedValue: string,
  risks: BrainstormRisk[],
): SpokenTickUndoEntry {
  return {
    itemId: before.id,
    evidenceId,
    tickedValue: tickedValue.trim().toLowerCase(),
    before,
    risksBefore: risks.filter((r) => r.relatedItemId === before.id),
  };
}

/**
 * Puts the ticked points back to their previous state. The quote stays in the evidence map and in
 * the transcript history; only the point's link to it is removed. A point the consultant changed
 * since (human edit or a newer answer) is left alone.
 */
export function undoSpokenTicks(
  items: BrainstormChecklistItem[],
  risks: BrainstormRisk[],
  entries: SpokenTickUndoEntry[],
): { items: BrainstormChecklistItem[]; risks: BrainstormRisk[]; undoneItemIds: string[] } {
  const byId = new Map(entries.map((e) => [e.itemId, e]));
  const undoneItemIds: string[] = [];
  const nextItems = items.map((item) => {
    const entry = byId.get(item.id);
    if (!entry) return item;
    if (item.humanEdited || item.evidenceIds[0] !== entry.evidenceId) return item;
    undoneItemIds.push(item.id);
    return entry.before;
  });
  if (undoneItemIds.length === 0) return { items, risks, undoneItemIds };
  const undone = new Set(undoneItemIds);
  const restoredRisks = entries
    .filter((e) => undone.has(e.itemId))
    .flatMap((e) => e.risksBefore)
    .filter((r) => !risks.some((x) => x.id === r.id));
  return { items: nextItems, risks: [...restoredRisks, ...risks], undoneItemIds };
}

// ── Consultant confirms a waiting answer ───────────────────────────────────────────────────────

export type ConfirmableSpokenAnswer = {
  itemId: string;
  answer: string;
  proposedValue: string;
  transcriptProposal?: string;
  quote: string;
  speakerLabel: string;
  timestamp: string;
  evidenceId: string;
};

/** OK on a proposal: the point becomes `filled`, `humanEdited`, with the quote as its evidence. */
export function confirmSpokenAnswer(
  items: BrainstormChecklistItem[],
  proposal: ConfirmableSpokenAnswer,
): BrainstormChecklistItem[] {
  return items.map((it) =>
    it.id !== proposal.itemId
      ? it
      : {
          ...it,
          status: 'filled' as const,
          shortValue: proposal.answer,
          value: [proposal.proposedValue],
          evidenceIds: [
            proposal.evidenceId,
            ...it.evidenceIds.filter((id) => id !== proposal.evidenceId),
          ],
          transcriptProposal: proposal.transcriptProposal ?? proposal.proposedValue,
          humanEdited: true,
          note: `Vom Berater bestätigt. ${proposal.speakerLabel} bei ${proposal.timestamp}: „${proposal.quote}“`,
        },
  );
}

// ── Short confirmation line on the question card ───────────────────────────────────────────────

const SHORT_FEEDBACK_LABELS: [RegExp, string][] = [
  [/denkmalschutz|heritage|listed/i, 'Denkmalschutz'],
  [/hauptsicherung|sls[\s-]*nennstrom|main\s+fuse/i, 'Hauptsicherung'],
  [/(abstand|how\s+far).*(nachbar|neighbour)/i, 'Abstand Nachbargebäude'],
  [/durchgang|narrowest|passage/i, 'Engster Durchgang'],
  [/leitungsweg|cable\s+route/i, 'Leitungsweg'],
  [/zählerschrank|meter\s+cabinet\s+replacement/i, 'Zählerschrank'],
  [/dacheindeckung|ziegel|tile\s+type/i, 'Dacheindeckung'],
  [/warmwasser|hot\s+water/i, 'Warmwasser'],
  [/wärmeverteilung|heat\s+distribution/i, 'Wärmeverteilung'],
  [/gerüst|scaffolding/i, 'Gerüst'],
  [/ladeleistung|charging\s+power/i, 'Ladeleistung'],
  [/geburtsdatum|date\s+of\s+birth/i, 'Geburtsdatum'],
  [/umgesetzt|carried\s+out/i, 'Umsetzung'],
  [/eigentum|eigentümer|ownership/i, 'Eigentum'],
  [/energiemanagement|energy\s+management/i, 'Energiemanagement'],
  [/vergleichsangebot|competing\s+offer/i, 'Vergleichsangebot'],
  [/solarthermie|solar\s+thermal/i, 'Solarthermie'],
  [/stromverbrauch|jahresverbrauch|electricity\s+consumption/i, 'Stromverbrauch'],
  [/wohnfläche|living\s+area/i, 'Wohnfläche'],
  [/baujahr|jahr.*gebaut|year\s+of\s+construction/i, 'Baujahr'],
  [/batteriespeicher|battery/i, 'Batteriespeicher'],
  [/anlagengröße|system\s+size/i, 'Anlagengröße'],
  [/dachneigung|roof\s+pitch/i, 'Dachneigung'],
  [/14a/i, '§ 14a'],
];

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const atWord = cut.lastIndexOf(' ');
  return `${(atWord > max * 0.5 ? cut.slice(0, atWord) : cut).replace(/[,;:/(]+$/u, '').trim()}…`;
}

/** "Denkmalschutz: Nein" / "Abstand Nachbargebäude: 4 m". Few words, no dashes. */
export function formatSpokenFeedbackText(label: string, value: string): string {
  const known = SHORT_FEEDBACK_LABELS.find(([re]) => re.test(label))?.[1];
  const shortLabel =
    known ??
    clip(
      label
        .split(' / ')[0]!
        .replace(/\s*\([^)]*\)/g, '')
        .replace(/[?:]\s*$/, ''),
      26,
    );
  const shortValue = clip(value.replace(/[–—]/g, ','), 28);
  return `${shortLabel}: ${shortValue}`;
}

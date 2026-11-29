/**
 * Does a spoken value fit the question it is meant to answer?
 *
 * Real use (29.11.2026) showed ticks that made no sense: the consultant's own "Das wäre auch
 * ganz gut (zu wissen)" became the annual consumption, sentence fragments like "zum äh" were
 * read as answers, and a birth date was stored as the whole sentence. Every voice value (instant
 * phase and Gemini check alike) passes this gate: the answer must have the shape the question
 * asks for, and only the value itself is stored.
 *
 * Deliberately lenient where a person answers naturally: after "Wie viel kWp?" a bare "Ja 60"
 * is a valid answer (the unit comes from the question; plausibility is a separate step).
 */

export type AnswerType = 'year' | 'date' | 'number' | 'yesno' | 'text';

const NUMBER_WORD =
  /\b(eins\b|null|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwanzig|dreißig|vierzig|fünfzig|sechzig|siebzig|achtzig|neunzig|hundert|tausend|anderthalb|eineinhalb|halb)\w*\b/i;
const HAS_NUMBER = (text: string): boolean => /\d/.test(text) || NUMBER_WORD.test(text);

/** "Weiß ich nicht", "unsicher": a real state of the answer (needs a follow-up), not a value. */
const UNCERTAIN_VALUE =
  /\b(unsicher|unbekannt|unklar|offen|noch nicht|weiß (ich )?nicht|keine ahnung|nachfragen|nachschauen|unentschieden)\b/i;

/** Things the asking person says around a question; never an answer on their own. */
const FILLER_ONLY =
  /^(ja,?\s+)?(das wäre( auch)?( ganz)? gut|gut zu wissen|zu wissen|ich verstehe|verstehe|okay|ok|alles klar|super|danke|prima|ach so|aha|hm+|äh+m?|so)\b[\s,.!?]*(ich verstehe|zu wissen|danke)?[\s,.!?]*$/i;

const YES_NO_CUE =
  /\b(ja|jawohl|jo|klar|genau|natürlich|gerne|nein|nee|ne|nö|nicht|kein\w*|vorhanden|gewünscht|auf jeden fall|auf keinen fall|stimmt)\b/i;

export function inferAnswerType(item: { id: string; label: string }): AnswerType {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (/geburtsdatum|birth_date|date of birth|geburtstag/.test(s)) return 'date';
  if (/baujahr|gebaut|building_year|year of construction|year built/.test(s)) return 'year';
  if (
    /kwh|kwp|m²|qm\b|wohnfläche|stromverbrauch|heizverbrauch|consumption|anlagengröße|system_size|dachneigung|roof_pitch|neigung|grad\b|ampere|hauptsicherung|nennstrom|main_fuse|abstand|distance|ladeleistung|wie viele|wie viel\b|anzahl|personen|wie hoch|wie groß|wie steil/.test(
      s,
    )
  ) {
    return 'number';
  }
  const label = item.label.trim();
  if (
    /^(ist|sind|gibt es|kann|können|hat|haben|soll|sollen|liegt|liegen|steht|besteht|wünschen|wird|werden|muss|müssen)\b/i.test(
      label,
    ) ||
    /\bgewünscht\?$/i.test(label)
  ) {
    return 'yesno';
  }
  return 'text';
}

/** True for a cut-off piece of a sentence ("zum äh", "Wie ist es noch mal von") that answers nothing alone. */
export function isSentenceFragment(transcript: string): boolean {
  const t = transcript.trim();
  if (!t) return true;
  if (/[.!?]$/.test(t)) return false;
  if (HAS_NUMBER(t) || /^\s*(ja|nein|nee|jawohl|genau|klar)\b/i.test(t)) return false;
  const words = t.split(/\s+/).filter(Boolean);
  // Short pieces made only of joining and filler words ("zum äh", "zu wissen", "und dann").
  if (
    words.length <= 3 &&
    words.every((w) =>
      /^(zu|zum|zur|und|aber|oder|also|so|dann|äh|ähm|hm+|halt|eben|mal|noch|wissen|sagen|ja|na)[,.]?$/i.test(
        w,
      ),
    )
  ) {
    return true;
  }
  return (
    words.length <= 6 &&
    /\b(von|vom|zum|zur|zu|und|aber|oder|der|die|das|den|dem|ein|eine|einen|mit|bis|für|äh|ähm|also|weil|dass)$/i.test(
      t,
    )
  );
}

const DATE_PATTERN =
  /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{2,4})\b|\b(\d{1,2})\.\s?(januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(\d{4})\b/i;

export type AnswerFit = { ok: true; value: string } | { ok: false; reason: string };

/**
 * Checks one voice value against the question. `value` is what the extractor proposes,
 * `quote` the verbatim words it is based on.
 */
export function judgeAnswerFit(
  item: { id: string; label: string },
  value: string,
  quote: string,
): AnswerFit {
  const v = value.trim();
  const q = quote.trim();
  if (!v) return { ok: false, reason: 'empty' };
  if (UNCERTAIN_VALUE.test(v)) return { ok: true, value: v };
  if (FILLER_ONLY.test(q) || FILLER_ONLY.test(v)) return { ok: false, reason: 'filler' };

  const type = inferAnswerType(item);
  const both = `${v} ${q}`;
  switch (type) {
    case 'year': {
      const year = both.match(/\b(1[89]\d{2}|20\d{2})\b/)?.[1];
      if (!year || Number(year) > new Date().getFullYear()) return { ok: false, reason: 'no_year' };
      return { ok: true, value: year };
    }
    case 'date': {
      const m = v.match(DATE_PATTERN) ?? q.match(DATE_PATTERN);
      if (!m) return { ok: false, reason: 'no_date' };
      return { ok: true, value: m[0].replace(/\s+/g, ' ').trim() };
    }
    case 'number': {
      if (!HAS_NUMBER(both)) return { ok: false, reason: 'no_number' };
      // A whole sentence as value: keep the extractor's value only if it is short.
      return {
        ok: true,
        value: v.split(/\s+/).length > 6 ? (q.match(/[\d.,]+\s*\S*/)?.[0] ?? v) : v,
      };
    }
    case 'yesno': {
      if (!YES_NO_CUE.test(both)) return { ok: false, reason: 'no_yes_no' };
      return { ok: true, value: v };
    }
    default:
      return { ok: true, value: v };
  }
}

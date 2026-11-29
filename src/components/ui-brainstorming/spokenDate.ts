/**
 * Spoken German dates → one normalised value ("16.06.2006").
 * "16.06.2006", "16.6.2006", "16. Juni 2006", "sechzehnter Juni zweitausendsechs" and
 * "der sechzehnte sechste zweitausendsechs" all give the same value. Only a complete date counts:
 * "Juni 2006" or "irgendwann 2006" is vague and stays a proposal.
 */

const MONTHS: [RegExp, number][] = [
  [/^(?:januar|jänner|jan)$/, 1],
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

const UNITS: Record<string, number> = {
  ein: 1,
  eins: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
};
const TEENS: Record<string, number> = {
  zehn: 10,
  elf: 11,
  zwölf: 12,
  dreizehn: 13,
  vierzehn: 14,
  fünfzehn: 15,
  sechzehn: 16,
  siebzehn: 17,
  achtzehn: 18,
  neunzehn: 19,
};
const TENS: Record<string, number> = {
  zwanzig: 20,
  dreißig: 30,
  dreissig: 30,
  vierzig: 40,
  fünfzig: 50,
  sechzig: 60,
  siebzig: 70,
  achtzig: 80,
  neunzig: 90,
};

/** "sechs" → 6, "sechsundachtzig" → 86, "zwölf" → 12. 0 to 99 only. */
export function parseGermanCardinal(word: string): number | null {
  const w = word.toLowerCase().trim();
  if (!w) return null;
  if (w === 'null') return 0;
  if (w in UNITS) return UNITS[w]!;
  if (w in TEENS) return TEENS[w]!;
  if (w in TENS) return TENS[w]!;
  const compound = w.match(/^([a-zäöü]+?)und([a-zäöüß]+)$/);
  if (compound && compound[1]! in UNITS && compound[2]! in TENS) {
    return UNITS[compound[1]!]! + TENS[compound[2]!]!;
  }
  return null;
}

const ORDINAL_STEMS: Record<string, number> = (() => {
  const map: Record<string, number> = {
    erst: 1,
    zweit: 2,
    dritt: 3,
    viert: 4,
    fünft: 5,
    sechst: 6,
    siebt: 7,
    siebent: 7,
    acht: 8,
    neunt: 9,
    zehnt: 10,
    elft: 11,
    zwölft: 12,
    dreizehnt: 13,
    vierzehnt: 14,
    fünfzehnt: 15,
    sechzehnt: 16,
    siebzehnt: 17,
    achtzehnt: 18,
    neunzehnt: 19,
    zwanzigst: 20,
    dreißigst: 30,
    dreissigst: 30,
  };
  const unitWords = ['ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun'];
  unitWords.forEach((u, i) => {
    map[`${u}undzwanzigst`] = 21 + i;
  });
  map.einunddreißigst = 31;
  map.einunddreissigst = 31;
  return map;
})();

/** "sechzehnter" / "sechzehnten" → 16, "erste" → 1, "einunddreißigsten" → 31. */
export function parseGermanOrdinal(word: string): number | null {
  const m = word.toLowerCase().match(/^([a-zäöüß]+?)(?:e|er|en|em|es)$/);
  if (!m) return null;
  return ORDINAL_STEMS[m[1]!] ?? null;
}

/** "zweitausendsechs" → 2006, "neunzehnhundertachtundachtzig" → 1988 (also split in words). */
function parseGermanYearWords(text: string): { year: number; length: number } | null {
  const m = text.match(
    /^(zweitausend|neunzehnhundert)(?:\s*und\s*|\s+)?([a-zäöüß]+(?:und[a-zäöüß]+)?)?/,
  );
  if (!m) return null;
  const base = m[1] === 'zweitausend' ? 2000 : 1900;
  const restWord = m[2] ?? '';
  const rest = restWord ? parseGermanCardinal(restWord) : null;
  if (restWord && rest !== null) return { year: base + rest, length: m[0].length };
  // "zweitausend" alone; the trailing word (if any) is not part of the year.
  const bare = m[0].match(/^(zweitausend|neunzehnhundert)/)![0];
  return { year: base, length: bare.length };
}

function monthFromWord(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, '');
  for (const [re, n] of MONTHS) if (re.test(w)) return n;
  return null;
}

function isValidDate(d: number, m: number, y: number): boolean {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function format(d: number, m: number, y: number): string {
  return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y}`;
}

export type SpokenDateResult =
  | { kind: 'date'; value: string }
  /** Month and/or year without a day, or a day without a year: not a complete answer. */
  | { kind: 'partial' };

/**
 * Finds the first date in a spoken answer. Returns `null` when the text names no date at all.
 */
export function parseSpokenGermanDate(text: string): SpokenDateResult | null {
  const raw = (text ?? '').toLowerCase().replace(/[„“”"]/g, ' ');
  if (!raw.trim()) return null;

  // 1. Written digits: 16.06.2006, 16/06/2006, 16-06-2006. A two-digit year ("16.06.20") is not
  //    accepted: speech-to-text writes years in full, a short one is a cut-off word ("20" of 2006).
  const numeric = raw.match(/(?<!\d)(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4})(?!\d)/);
  if (numeric) {
    const d = Number(numeric[1]);
    const m = Number(numeric[2]);
    const y = Number(numeric[3]);
    if (isValidDate(d, m, y)) return { kind: 'date', value: format(d, m, y) };
  }

  // 2. Token walk: day (digit or ordinal word), month (name, digit or ordinal), year.
  const tokens = raw
    .replace(/(\d)\.(?=\s|$)/g, '$1 ')
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/\.+$/, ''))
    .filter(Boolean);

  let sawDatePart = false;
  for (let i = 0; i < tokens.length; i++) {
    const dayTok = tokens[i]!;
    const day = /^\d{1,2}$/.test(dayTok) ? Number(dayTok) : parseGermanOrdinal(dayTok);
    const monthAlone = monthFromWord(dayTok);
    if (monthAlone) sawDatePart = true;
    if (!day) continue;
    const monTok = tokens[i + 1];
    if (!monTok) break;
    const month =
      monthFromWord(monTok) ??
      (/^\d{1,2}$/.test(monTok) ? Number(monTok) : null) ??
      parseGermanOrdinal(monTok);
    if (!month || month > 12) continue;
    sawDatePart = true;
    const restText = tokens.slice(i + 2).join(' ');
    const yearDigits = restText.match(/^(\d{4})(?!\d)/);
    let year: number | null = null;
    if (yearDigits) {
      year = Number(yearDigits[1]);
    } else {
      const words = parseGermanYearWords(restText);
      if (words) year = words.year;
    }
    if (year !== null && isValidDate(day, month, year)) {
      return { kind: 'date', value: format(day, month, year) };
    }
  }
  if (
    sawDatePart ||
    /\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]/.test(raw) ||
    /\b(?:19|20)\d{2}\b|zweitausend|neunzehnhundert/.test(raw)
  ) {
    return { kind: 'partial' };
  }
  return null;
}

/** Fields that take a calendar date (birth date, installation date …). */
export function isDateQuestionItem(item: { id?: string; label?: string }): boolean {
  const text = `${item.id ?? ''} ${item.label ?? ''}`.toLowerCase();
  return /datum\b|geburtstag|date\s+of\s+birth|birth\s*date|birthday|\bdate\b/.test(text);
}

/** Pattern that finds the clause carrying a date inside a transcript (for the verbatim quote). */
export const SPOKEN_DATE_QUOTE_PATTERN =
  /\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}|\d{1,2}\.?\s+(?:januar|jänner|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)|(?:zweitausend|neunzehnhundert)\S*|\b(?:19|20)\d{2}\b/i;

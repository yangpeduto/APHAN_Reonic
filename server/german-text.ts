/**
 * Cleanup for short German texts the model writes (photo observations, triage summaries,
 * camera hints). Gemini sometimes answers with transliterated umlauts ("Zaehlerschrank",
 * "Rasenflaeche", "fuer"), which then shows up verbatim as the tag on the photo.
 *
 * Only a fixed list of words from our domain is restored. A general "ae -> ä" rule would
 * break correct words such as "neue", "Feuer", "aktuell" or "Quelle".
 */
const UMLAUT_STEMS: [RegExp, string][] = [
  [/zaehler/gi, 'zähler'],
  [/flaeche/gi, 'fläche'],
  [/waerme/gi, 'wärme'],
  [/gehaeuse/gi, 'gehäuse'],
  [/gebaeude/gi, 'gebäude'],
  [/geoeffnet/gi, 'geöffnet'],
  [/oeffnung/gi, 'öffnung'],
  [/\baussen/gi, 'außen'],
  [/\bfuer\b/gi, 'für'],
  [/\bueber/gi, 'über'],
  [/\bgross(e|er|es|en|em)?\b/gi, 'groß$1'],
  [/hoehe/gi, 'höhe'],
  [/\bheizoel/gi, 'heizöl'],
  [/\boel(kessel|tank|heizung|brenner)/gi, 'öl$1'],
  [/anschluesse/gi, 'anschlüsse'],
  [/\btuer/gi, 'tür'],
  [/daecher/gi, 'dächer'],
  [/daemmung/gi, 'dämmung'],
  [/schraeg/gi, 'schräg'],
  [/laenge/gi, 'länge'],
  [/gelaende/gi, 'gelände'],
  [/\bsued/gi, 'süd'],
  [/\boest/gi, 'öst'],
  [/strasse/gi, 'straße'],
  [/moeglich/gi, 'möglich'],
  [/noetig/gi, 'nötig'],
  [/verfuegbar/gi, 'verfügbar'],
  [/\baelter/gi, 'älter'],
  [/pruef/gi, 'prüf'],
  [/rueck/gi, 'rück'],
  [/stueck/gi, 'stück'],
  [/schaeden/gi, 'schäden'],
  [/waende/gi, 'wände'],
  [/kuehl/gi, 'kühl'],
  [/\bgruen/gi, 'grün'],
  [/naehe/gi, 'nähe'],
  [/maessig/gi, 'mäßig'],
];

function keepCase(original: string, replacement: string): string {
  if (original === original.toUpperCase() && original.length > 1) return replacement.toUpperCase();
  return original[0] === original[0].toUpperCase()
    ? replacement[0].toUpperCase() + replacement.slice(1)
    : replacement;
}

export function restoreGermanUmlauts(text: string): string {
  let out = text;
  for (const [pattern, replacement] of UMLAUT_STEMS) {
    out = out.replace(pattern, (match: string, group: unknown) =>
      keepCase(match, replacement.replace('$1', typeof group === 'string' ? group : '')),
    );
  }
  return out;
}

/** No dashes in sentences: spaced or long dashes become a colon, a spaced hyphen a comma. */
export function stripSentenceDashes(value: string): string {
  return value.replace(/\s+[—–]\s+|—/g, ': ').replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, ', ');
}

export function cleanGermanModelText(value: string): string {
  return restoreGermanUmlauts(stripSentenceDashes(value));
}

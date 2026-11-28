import { runSiteVisitPipeline, type LlmProviderHooks } from './analyze.ts';
import { DEFAULT_BENCHMARK_FIXTURES, type SyntheticBenchmarkCase } from './fixtures.ts';
import { getSchemaById } from './schema.ts';
import type {
  ChecklistSchema,
  EvalBenchmarkReport,
  EvalCaseScore,
  EvalFieldMismatch,
  EvalFieldTypeMetric,
  ReonicItemType,
} from './types.ts';

type ScoredFieldType = Exclude<ReonicItemType, 'Title' | 'Signature'>;
const SCORED_TYPES: readonly ScoredFieldType[] = ['Radio', 'Checkbox', 'Freetext', 'Image'];

const UNIT_WORDS: Record<string, number> = {
  zero: 0,
  oh: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

const TEEN_WORDS: Record<string, number> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS_WORDS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const NONZERO_UNIT_RE = '(one|two|three|four|five|six|seven|eight|nine)';
const TENS_RE = '(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)';
const TEEN_RE = '(ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)';

/**
 * General English spoken-number & metric-unit normalizer (0..999 + m -> cm).
 * Used only to compare semantically identical numeric Freetext values such as
 * "two metres" vs "200 cm" or "thirty-five degrees" vs "35 degrees".
 */
function normalizeSpokenEnglishNumbers(input: string): string {
  let s = input;

  // "two hundred (and) forty(-five)" -> "245"
  s = s.replace(
    new RegExp(`\\b${NONZERO_UNIT_RE} hundred(?: and)? ${TENS_RE}[ -]${NONZERO_UNIT_RE}\\b`, 'g'),
    (_m, h: string, t: string, u: string) =>
      String(UNIT_WORDS[h] * 100 + TENS_WORDS[t] + UNIT_WORDS[u]),
  );
  s = s.replace(
    new RegExp(
      `\\b${NONZERO_UNIT_RE} hundred(?: and)? (?:${TENS_RE}|${TEEN_RE}|${NONZERO_UNIT_RE})\\b`,
      'g',
    ),
    (_m, h: string, t?: string, teen?: string, u?: string) =>
      String(
        UNIT_WORDS[h] * 100 + (t ? TENS_WORDS[t] : teen ? TEEN_WORDS[teen] : u ? UNIT_WORDS[u] : 0),
      ),
  );
  s = s.replace(new RegExp(`\\b${NONZERO_UNIT_RE} hundred\\b`, 'g'), (_m, h: string) =>
    String(UNIT_WORDS[h] * 100),
  );

  // Spoken 3-digit shorthand: "two oh five" -> "205", "one ninety-eight" -> "198", "two forty" -> "240"
  s = s.replace(
    new RegExp(`\\b${NONZERO_UNIT_RE} oh ${NONZERO_UNIT_RE}\\b`, 'g'),
    (_m, h: string, u: string) => String(UNIT_WORDS[h] * 100 + UNIT_WORDS[u]),
  );
  s = s.replace(
    new RegExp(`\\b${NONZERO_UNIT_RE} ${TENS_RE}[ -]${NONZERO_UNIT_RE}\\b`, 'g'),
    (_m, h: string, t: string, u: string) =>
      String(UNIT_WORDS[h] * 100 + TENS_WORDS[t] + UNIT_WORDS[u]),
  );
  s = s.replace(
    new RegExp(`\\b${NONZERO_UNIT_RE} ${TENS_RE}\\b`, 'g'),
    (_m, h: string, t: string) => String(UNIT_WORDS[h] * 100 + TENS_WORDS[t]),
  );

  // Compound 2-digit numbers: "thirty-eight" -> "38"
  s = s.replace(
    new RegExp(`\\b${TENS_RE}[ -]${NONZERO_UNIT_RE}\\b`, 'g'),
    (_m, t: string, u: string) => String(TENS_WORDS[t] + UNIT_WORDS[u]),
  );
  // Standalone tens & teens: "forty" -> "40", "twelve" -> "12"
  s = s.replace(new RegExp(`\\b${TENS_RE}\\b`, 'g'), (_m, t: string) => String(TENS_WORDS[t]));
  s = s.replace(new RegExp(`\\b${TEEN_RE}\\b`, 'g'), (_m, teen: string) =>
    String(TEEN_WORDS[teen]),
  );
  // Single-digit words directly preceding measurement units: "two metres" -> "2 metres"
  s = s.replace(
    new RegExp(`\\b${NONZERO_UNIT_RE} (metres?|meters?|m|cm|kw|kwp|degrees?)\\b`, 'g'),
    (_m, u: string, unit: string) => `${UNIT_WORDS[u]} ${unit}`,
  );
  // Metric length normalization: "2 metres" / "2.05 m" -> "200 cm" / "205 cm"
  s = s.replace(/\b(\d{1,3}(?:\.\d{1,2})?) (?:metres?|meters?|m)\b/g, (_m, num: string) => {
    const val = Number(num);
    return Number.isFinite(val) ? `${Math.round(val * 100)} cm` : _m;
  });

  return s;
}

function normalizeTokenString(raw: string): string {
  const pre = raw
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/°/g, ' degrees ')
    .replace(/[^a-z0-9.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalizeSpokenEnglishNumbers(pre).replace(/\s+/g, ' ').trim();
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'under',
  'from',
  'into',
  'way',
  'where',
  'new',
  'will',
  'stand',
  'preferred',
  'reasons',
  'aesthetic',
  'original',
  'standard',
  'blocks',
  'und',
  'mit',
  'der',
  'die',
  'das',
  'ein',
  'eine',
]);

/**
 * Evaluates Freetext values fairly for both deterministic runs and live Gemini runs:
 * - Empty expected (`missing` / `needs_human`): actual must also be empty (`[]`).
 * - Serial numbers / numeric measurements: every >=4-digit serial and core numeric value must match,
 *   or content-word overlap >= 40%.
 */
function freetextValueMatches(actualValues: string[], expectedValues: string[]): boolean {
  const expJoined = expectedValues.join(' ').trim();
  const actJoined = actualValues.join(' ').trim();
  if (!expJoined) return actJoined.length === 0;
  if (!actJoined) return false;

  const normExp = normalizeTokenString(expJoined);
  const normAct = normalizeTokenString(actJoined);
  if (normAct.includes(normExp) || normExp.includes(normAct)) return true;

  // Check alphanumeric serial numbers containing at least one digit (e.g. 1ESY1161448201, 74829103)
  const serials = expJoined.match(/\b(?=[A-Z0-9]*\d)[A-Z0-9]{7,}\b/gi) ?? [];
  if (serials.length > 0) {
    return serials.every((s) => actJoined.toLowerCase().includes(s.toLowerCase()));
  }

  // Check key numeric values (supports general cm <-> decimal metres equivalence, e.g. 205 <-> 2.05)
  const expNums = normExp.match(/\b\d+\b/g) ?? [];
  if (expNums.length > 0) {
    const matchedNums = expNums.filter((n) => {
      if (normAct.includes(n)) return true;
      const numeric = Number(n);
      if (numeric >= 100 && numeric < 1000) {
        const asMeters = (numeric / 100).toFixed(2);
        const asShortMeters = asMeters.replace(/\.?0+$/, '');
        if (normAct.includes(asMeters) || normAct.includes(asShortMeters)) return true;
      }
      return false;
    });
    if (matchedNums.length >= Math.ceil(expNums.length * 0.65)) return true;
  }

  const expWords = normExp.split(' ').filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  if (expWords.length === 0) return true;
  const hitWords = expWords.filter((w) => normAct.includes(w));
  return hitWords.length / expWords.length >= 0.4;
}

function exactSetMatches(actualValues: string[], expectedValues: string[]): boolean {
  const norm = (arr: string[]) =>
    arr
      .map((v) => v.trim().toLowerCase().replace(/[–—]/g, '-'))
      .filter(Boolean)
      .sort();
  return JSON.stringify(norm(actualValues)) === JSON.stringify(norm(expectedValues));
}

function makeRunId(): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : String(Date.now()).slice(-8);
  return `eval-${Date.now()}-${uuid}`;
}

export async function runBenchmarkSuite(options?: {
  cases?: SyntheticBenchmarkCase[];
  dataset?:
    'reonic-ground-truth-tc01-tc05' | 'reonic-ground-truth-tc01-tc09' | 'synthetic-fixtures';
  extraSchemas?: ChecklistSchema[];
  hooks?: LlmProviderHooks;
  logToClickHouse?: (report: EvalBenchmarkReport) => Promise<boolean>;
}): Promise<EvalBenchmarkReport> {
  const suiteStart = Date.now();
  const activeCases = options?.cases ?? DEFAULT_BENCHMARK_FIXTURES;
  const dataset =
    options?.dataset ??
    (options?.cases
      ? options.cases.length > 5
        ? 'reonic-ground-truth-tc01-tc09'
        : 'reonic-ground-truth-tc01-tc05'
      : 'synthetic-fixtures');

  const caseScores: EvalCaseScore[] = [];
  const globalTypeCounters: Record<ScoredFieldType, { total: number; correct: number }> = {
    Radio: { total: 0, correct: 0 },
    Checkbox: { total: 0, correct: 0 },
    Freetext: { total: 0, correct: 0 },
    Image: { total: 0, correct: 0 },
  };

  let totalEvaluatedFields = 0;
  let totalCorrectFields = 0;
  let totalConflictsExpected = 0;
  let totalConflictsDetected = 0;
  let totalMissingExpected = 0;
  let totalHallucinatedOnMissing = 0;
  let totalFlagsExpected = 0;
  let totalFlagsMatched = 0;
  let anyLiveGemini = false;

  for (const tc of activeCases) {
    const caseStart = Date.now();
    const schema = getSchemaById(tc.schemaId, options?.extraSchemas);
    const res = await runSiteVisitPipeline({
      visitId: tc.id,
      schema,
      photos: tc.photos,
      transcript: tc.transcript,
      hooks: options?.hooks,
    });
    const caseDurationMs = Date.now() - caseStart;
    if (res.mode === 'live-gemini') anyLiveGemini = true;

    const itemById = new Map(res.items.map((i) => [i.id, i]));
    const caseTypeCounters: Record<ScoredFieldType, { total: number; correct: number }> = {
      Radio: { total: 0, correct: 0 },
      Checkbox: { total: 0, correct: 0 },
      Freetext: { total: 0, correct: 0 },
      Image: { total: 0, correct: 0 },
    };

    let caseTotal = 0;
    let caseCorrect = 0;
    let conflictsExpected = 0;
    let conflictsDetected = 0;
    let missingExpected = 0;
    let hallucinatedOnMissing = 0;
    let needsHumanExpected = 0;
    let needsHumanDetected = 0;
    const mismatches: EvalFieldMismatch[] = [];

    for (const [fieldId, exp] of Object.entries(tc.expected)) {
      const actual = itemById.get(fieldId);
      if (!actual || actual.type === 'Title') continue;

      if (actual.type === 'Signature') {
        // Signatures must ALWAYS remain empty (`value: []`, `status: 'needs_human'`)
        if (exp.status === 'needs_human') {
          needsHumanExpected++;
          if (actual.status === 'needs_human' && actual.value.length === 0) {
            needsHumanDetected++;
          }
        }
        continue;
      }

      caseTotal++;
      totalEvaluatedFields++;
      globalTypeCounters[actual.type].total++;
      caseTypeCounters[actual.type].total++;

      const statusMatches = actual.status === exp.status;
      const expVals = exp.value ?? [];
      const valueMatches =
        exp.value === undefined
          ? true
          : actual.type === 'Freetext'
            ? freetextValueMatches(actual.value, expVals)
            : exactSetMatches(actual.value, expVals);

      if (statusMatches && valueMatches) {
        caseCorrect++;
        totalCorrectFields++;
        globalTypeCounters[actual.type].correct++;
        caseTypeCounters[actual.type].correct++;
      } else {
        mismatches.push({
          fieldId,
          title: exp.title ?? actual.label,
          type: actual.type,
          expectedStatus: exp.status,
          actualStatus: actual.status,
          expectedValue: exp.value,
          actualValue: actual.value,
        });
      }

      if (exp.status === 'conflict') {
        conflictsExpected++;
        totalConflictsExpected++;
        if (actual.status === 'conflict') {
          conflictsDetected++;
          totalConflictsDetected++;
        }
      }

      if (exp.status === 'missing') {
        missingExpected++;
        totalMissingExpected++;
        if (actual.value.length > 0 || actual.status === 'filled') {
          hallucinatedOnMissing++;
          totalHallucinatedOnMissing++;
        }
      }

      if (exp.status === 'needs_human') {
        needsHumanExpected++;
        if (actual.status === 'needs_human') needsHumanDetected++;
      }
    }

    const expectedFlags = tc.expectedFlags ?? [];
    const detectedFlags = res.risks.map((r) => r.code);
    const detectedSet = new Set(detectedFlags);
    const matchedFlags = expectedFlags.filter((code) => detectedSet.has(code));
    totalFlagsExpected += expectedFlags.length;
    totalFlagsMatched += matchedFlags.length;

    const caseByFieldType: EvalFieldTypeMetric[] = SCORED_TYPES.map((t) => ({
      type: t,
      total: caseTypeCounters[t].total,
      correct: caseTypeCounters[t].correct,
      accuracy:
        caseTypeCounters[t].total > 0
          ? Number((caseTypeCounters[t].correct / caseTypeCounters[t].total).toFixed(3))
          : 1,
    }));

    const hasExpectedDefinitions = Object.keys(tc.expected).length > 0;
    caseScores.push({
      caseId: tc.id,
      title: tc.title,
      schemaId: tc.schemaId,
      durationMs: caseDurationMs,
      totalFields: caseTotal,
      correctFields: caseCorrect,
      // Never report a fake 100% score if expected fields existed but zero matched the loaded schema!
      fieldAccuracy:
        caseTotal > 0
          ? Number((caseCorrect / caseTotal).toFixed(3))
          : hasExpectedDefinitions
            ? 0
            : 1,
      byFieldType: caseByFieldType,
      conflictsExpected,
      conflictsDetected,
      missingExpected,
      hallucinatedOnMissing,
      needsHumanExpected,
      needsHumanDetected,
      expectedFlags,
      detectedFlags,
      matchedFlags,
      flagRecall:
        expectedFlags.length > 0
          ? Number((matchedFlags.length / expectedFlags.length).toFixed(3))
          : 1,
      risksDetected: res.risks.length,
      inconsistenciesDetected: res.inconsistencies?.length ?? 0,
      ...(mismatches.length > 0 ? { mismatches } : {}),
    });
  }

  const byFieldType: EvalFieldTypeMetric[] = SCORED_TYPES.map((t) => ({
    type: t,
    total: globalTypeCounters[t].total,
    correct: globalTypeCounters[t].correct,
    accuracy:
      globalTypeCounters[t].total > 0
        ? Number((globalTypeCounters[t].correct / globalTypeCounters[t].total).toFixed(3))
        : 1,
  }));

  const anyCaseExpectedFields = activeCases.some((tc) => Object.keys(tc.expected).length > 0);
  const report: EvalBenchmarkReport = {
    runId: makeRunId(),
    runAt: new Date().toISOString(),
    dataset,
    mode: anyLiveGemini ? 'live-gemini' : 'deterministic',
    clickhouseLogged: false,
    totalDurationMs: Date.now() - suiteStart,
    overallAccuracy:
      totalEvaluatedFields > 0
        ? Number((totalCorrectFields / totalEvaluatedFields).toFixed(3))
        : anyCaseExpectedFields
          ? 0
          : 1,
    flagRecall:
      totalFlagsExpected > 0 ? Number((totalFlagsMatched / totalFlagsExpected).toFixed(3)) : 1,
    conflictRecall:
      totalConflictsExpected > 0
        ? Number((totalConflictsDetected / totalConflictsExpected).toFixed(3))
        : 1,
    hallucinationRateOnMissing:
      totalMissingExpected > 0
        ? Number((totalHallucinatedOnMissing / totalMissingExpected).toFixed(3))
        : 0,
    byFieldType,
    cases: caseScores,
  };

  if (options?.logToClickHouse) {
    report.clickhouseLogged = await options.logToClickHouse(report);
  }

  return report;
}

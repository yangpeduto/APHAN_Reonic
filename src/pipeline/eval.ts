import { runSiteVisitPipeline, type LlmProviderHooks } from './analyze.ts';
import { DEFAULT_BENCHMARK_FIXTURES, type SyntheticBenchmarkCase } from './fixtures.ts';
import { getSchemaById } from './schema.ts';
import type {
  ChecklistSchema,
  EvalBenchmarkReport,
  EvalCaseScore,
  EvalFieldTypeMetric,
  ReonicItemType,
} from './types.ts';

export async function runBenchmarkSuite(options?: {
  cases?: SyntheticBenchmarkCase[];
  extraSchemas?: ChecklistSchema[];
  hooks?: LlmProviderHooks;
  logToClickHouse?: (report: EvalBenchmarkReport) => Promise<boolean>;
}): Promise<EvalBenchmarkReport> {
  const activeCases = options?.cases ?? DEFAULT_BENCHMARK_FIXTURES;
  const caseScores: EvalCaseScore[] = [];
  const typeCounters: Record<
    Exclude<ReonicItemType, 'Title' | 'Signature'>,
    { total: number; correct: number }
  > = {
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
  let anyLiveGemini = false;

  for (const tc of activeCases) {
    const schema = getSchemaById(tc.schemaId, options?.extraSchemas);
    const res = await runSiteVisitPipeline({
      visitId: tc.id,
      schema,
      photos: tc.photos,
      transcript: tc.transcript,
      hooks: options?.hooks,
    });
    if (res.mode === 'live-gemini') anyLiveGemini = true;

    const itemById = new Map(res.items.map((i) => [i.id, i]));
    let caseTotal = 0;
    let caseCorrect = 0;
    let conflictsExpected = 0;
    let conflictsDetected = 0;
    let missingExpected = 0;
    let hallucinatedOnMissing = 0;
    let needsHumanExpected = 0;
    let needsHumanDetected = 0;

    for (const [fieldId, exp] of Object.entries(tc.expected)) {
      const actual = itemById.get(fieldId);
      if (!actual || actual.type === 'Title' || actual.type === 'Signature') continue;

      caseTotal++;
      totalEvaluatedFields++;
      typeCounters[actual.type].total++;

      const statusMatches = actual.status === exp.status;
      const valueMatches =
        exp.value === undefined ||
        JSON.stringify([...actual.value].sort()) === JSON.stringify([...exp.value].sort());

      if (statusMatches && valueMatches) {
        caseCorrect++;
        totalCorrectFields++;
        typeCounters[actual.type].correct++;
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

    caseScores.push({
      caseId: tc.id,
      title: tc.title,
      schemaId: tc.schemaId,
      totalFields: caseTotal,
      correctFields: caseCorrect,
      fieldAccuracy: caseTotal > 0 ? Number((caseCorrect / caseTotal).toFixed(3)) : 1,
      conflictsExpected,
      conflictsDetected,
      missingExpected,
      hallucinatedOnMissing,
      needsHumanExpected,
      needsHumanDetected,
      risksDetected: res.risks.length,
    });
  }

  const byFieldType: EvalFieldTypeMetric[] = (
    ['Radio', 'Checkbox', 'Freetext', 'Image'] as const
  ).map((t) => ({
    type: t,
    total: typeCounters[t].total,
    correct: typeCounters[t].correct,
    accuracy:
      typeCounters[t].total > 0
        ? Number((typeCounters[t].correct / typeCounters[t].total).toFixed(3))
        : 1,
  }));

  const report: EvalBenchmarkReport = {
    runId: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    runAt: new Date().toISOString(),
    mode: anyLiveGemini ? 'live-gemini' : 'deterministic',
    clickhouseLogged: false,
    overallAccuracy:
      totalEvaluatedFields > 0 ? Number((totalCorrectFields / totalEvaluatedFields).toFixed(3)) : 1,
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

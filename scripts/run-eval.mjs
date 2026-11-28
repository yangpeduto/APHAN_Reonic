#!/usr/bin/env node
import { runBenchmarkSuite } from '../src/pipeline/eval.ts';
import { createLiveServerHooks } from '../server/gemini-hooks.ts';
import { logEvalReportToClickHouse } from '../server/partners/clickhouse.ts';
import { hasOfficialReonicSchema, loadAllServerSchemas } from '../server/reonic-loader.ts';
import { loadGroundTruthTestCases } from '../server/test-case-loader.ts';

const args = process.argv.slice(2);
const forceDeterministic = args.includes('--deterministic');
const noCache = args.includes('--no-cache');
const jsonOnly = args.includes('--json');

const extraSchemas = loadAllServerSchemas();
const officialSchemaPresent = hasOfficialReonicSchema(extraSchemas);
const cases = officialSchemaPresent ? loadGroundTruthTestCases() : [];
const liveHooks = createLiveServerHooks({ useCache: !noCache });
const hooks = forceDeterministic ? { lookupNorm: liveHooks.lookupNorm } : liveHooks;

if (!officialSchemaPresent && !jsonOnly) {
  console.log(
    '[eval] Note: data/reonic-challenge/checklist.example.en.json is gitignored by hackathon rules.\n' +
      '[eval] Running built-in 5-case synthetic-fixtures benchmark (reonic-pv-heatpump-v1 + wallbox schema).\n' +
      "[eval] Drop Reonic's checklist.example.en.json into data/reonic-challenge/ to run TC-01..TC-09 against the official h360Offer UUID schema.",
  );
}

const report = await runBenchmarkSuite({
  cases: cases.length > 0 ? cases : undefined,
  dataset:
    cases.length > 5
      ? 'reonic-ground-truth-tc01-tc09'
      : cases.length > 0
        ? 'reonic-ground-truth-tc01-tc05'
        : 'synthetic-fixtures',
  extraSchemas,
  hooks,
  logToClickHouse: logEvalReportToClickHouse,
});

if (jsonOnly) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log(`\n=== APHAN Reonic Benchmark (${report.dataset}) ===`);
console.log(
  `Run ID: ${report.runId} | Mode: ${report.mode} | Total Time: ${(report.totalDurationMs / 1000).toFixed(2)}s | ClickHouse: ${report.clickhouseLogged ? 'logged' : 'skipped'}`,
);
console.log(
  `Overall Field Accuracy: ${(report.overallAccuracy * 100).toFixed(1)}% | Flag Recall: ${(report.flagRecall * 100).toFixed(1)}% | Conflict Recall: ${(report.conflictRecall * 100).toFixed(1)}% | Hallucination on Missing: ${(report.hallucinationRateOnMissing * 100).toFixed(1)}%\n`,
);

console.log('--- Accuracy by Field Type ---');
for (const ft of report.byFieldType) {
  console.log(
    `  ${ft.type.padEnd(10)} : ${String(ft.correct).padStart(2)}/${String(ft.total).padEnd(2)} (${(ft.accuracy * 100).toFixed(1)}%)`,
  );
}

console.log('\n--- Per-Case Breakdown ---');
for (const c of report.cases) {
  console.log(
    `  ${c.caseId.padEnd(27)} | ${(c.durationMs / 1000).toFixed(2).padStart(5)}s | Fields: ${String(c.correctFields).padStart(2)}/${String(c.totalFields).padEnd(2)} (${(c.fieldAccuracy * 100).toFixed(1)}%) | Flags: ${c.matchedFlags.length}/${c.expectedFlags.length} (${(c.flagRecall * 100).toFixed(0)}%) [${c.detectedFlags.join(', ')}]`,
  );
  if (c.mismatches?.length) {
    for (const m of c.mismatches) {
      console.log(
        `    -> MISMATCH ${m.type} "${m.title}": expected (${m.expectedStatus}: ${JSON.stringify(m.expectedValue)}) vs actual (${m.actualStatus}: ${JSON.stringify(m.actualValue)})`,
      );
    }
  }
}
console.log('');

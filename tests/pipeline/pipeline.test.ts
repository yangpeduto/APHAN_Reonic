import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import { hasOfficialReonicSchema, loadAllServerSchemas } from '../../server/reonic-loader.ts';
import { loadGroundTruthTestCases } from '../../server/test-case-loader.ts';
import { mergeProposals } from '../../src/domain.ts';
import { runSiteVisitPipeline } from '../../src/pipeline/analyze.ts';
import { mapPipelineResultToStudioView } from '../../src/pipeline/client.ts';
import { runBenchmarkSuite } from '../../src/pipeline/eval.ts';
import { PV_HEATPUMP_SCHEMA, WALLBOX_ELECTRICAL_SCHEMA } from '../../src/pipeline/schema.ts';
import {
  toDomainAnswers,
  type ChecklistSchema,
  type GroundedEvidence,
  type SiteVisitPipelineResult,
} from '../../src/pipeline/types.ts';
import {
  computeBox2dAreaRatio,
  enforceItemGuardrails,
  normalizeComponentBox2d,
  verifyQuoteIsVerbatim,
} from '../../src/pipeline/verifier.ts';
import { applyGermanTtsPronunciation } from '../../server/partners/gradium.ts';

test('verbatim quote verifier accepts exact substring and rejects hallucinated paraphrase', () => {
  const seg = {
    id: 's1',
    speaker: 'homeowner' as const,
    startSeconds: 12,
    timestamp: '00:12',
    text: 'Für Warmwasser haben wir nur einen kleinen Durchlauferhitzer unter der Spüle.',
  };
  assert.equal(verifyQuoteIsVerbatim('kleinen Durchlauferhitzer unter der Spüle', seg), true);
  assert.equal(
    verifyQuoteIsVerbatim('Wir besitzen eine Wärmepumpe mit Pufferspeicher', seg),
    false,
  );
});

test('deterministic verifier rejects invalid enum options, protects Signature, and populates inline evidence', () => {
  const evMap = new Map<string, GroundedEvidence>([
    [
      'ev1',
      {
        id: 'ev1',
        type: 'photo',
        photoId: 'p1',
        file: 'roof.jpg',
        label: 'Dachfoto',
        box_2d: [100, 100, 800, 800],
      },
    ],
  ]);

  const radioItem = PV_HEATPUMP_SCHEMA.blocks[0].segments[1].items[0];
  const hallucinatedOption = enforceItemGuardrails(
    radioItem,
    {
      id: radioItem.id,
      label: radioItem.label,
      type: 'Radio',
      value: ['Erfundener Mondziegel'],
      status: 'filled',
      confidence: 0.99,
      evidence: [],
      evidenceIds: ['ev1'],
      note: '',
      humanEdited: false,
    },
    evMap,
  );
  assert.equal(hallucinatedOption.status, 'needs_human');
  assert.deepEqual(hallucinatedOption.value, []);
  assert.equal(hallucinatedOption.evidence.length, 1);

  const sigItem = PV_HEATPUMP_SCHEMA.blocks[1].segments[1].items[2];
  const sigChecked = enforceItemGuardrails(
    sigItem,
    {
      id: sigItem.id,
      label: sigItem.label,
      type: 'Signature',
      value: ['Max Mustermann'],
      status: 'filled',
      confidence: 1,
      evidence: [],
      evidenceIds: ['ev1'],
      note: '',
      humanEdited: false,
    },
    evMap,
  );
  assert.equal(sigChecked.status, 'needs_human');
  assert.deepEqual(sigChecked.value, []);
  assert.deepEqual(sigChecked.evidence, []);
});

test('conditionalAction hides dependent items when partFilled condition does not hold', async () => {
  const condSchema: ChecklistSchema = {
    id: 'cond-test',
    name: 'Conditional Test',
    version: '1.0',
    source: 'custom-template',
    blocks: [
      {
        id: 'b1',
        title: 'Main',
        segments: [
          {
            id: 's1',
            title: 'Seg',
            items: [
              {
                id: 'implementation_timeline',
                label: 'Timeline',
                type: 'Radio',
                options: ['Sofort (ASAP)', 'In 2–3 Monaten'],
                optionParts: [
                  { id: 'part-asap', text: 'Sofort (ASAP)' },
                  { id: 'part-later', text: 'In 2–3 Monaten' },
                ],
                required: true,
              },
              {
                id: 'followup_only_if_later',
                label: 'Followup only when 2-3 months',
                type: 'Freetext',
                required: true,
                conditionalAction: {
                  action: 'show',
                  condition: {
                    type: 'partFilled',
                    filled: true,
                    itemId: 'implementation_timeline',
                    partId: 'part-later',
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  };

  const res = await runSiteVisitPipeline({
    visitId: 'cond-1',
    schema: condSchema,
    photos: [],
    transcript: [
      {
        id: 't1',
        speaker: 'homeowner',
        startSeconds: 5,
        timestamp: '00:05',
        text: 'Wir wollen sofort starten.',
      },
    ],
  });

  const timeline = res.items.find((i) => i.id === 'implementation_timeline')!;
  const followup = res.items.find((i) => i.id === 'followup_only_if_later')!;
  assert.equal(timeline.status, 'filled');
  assert.deepEqual(timeline.selectedPartIds, ['part-asap']);
  assert.equal(followup.hiddenByCondition, true);
  assert.equal(toDomainAnswers(res.items).length, 1);
});

test('5-step pipeline detects hot-water conflict, inline evidence, Euro risks, and preserves human edits', async () => {
  const res = await runSiteVisitPipeline({
    visitId: 'test-v1',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-meter',
        fileName: 'zaehler.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Alter Zählerschrank auf Holztafel mit Schraubsicherungen',
        quality: { sharpness: 80, brightness: 110 },
      },
      {
        id: 'p-boiler',
        fileName: 'heizung.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Gaskessel mit Warmwasserspeicher',
        quality: { sharpness: 80, brightness: 115 },
      },
    ],
    transcript: [
      {
        id: 't1',
        speaker: 'homeowner',
        startSeconds: 30,
        timestamp: '00:30',
        text: 'Unten haben wir nur einen Durchlauferhitzer.',
      },
    ],
  });

  const byId = new Map(res.items.map((i) => [i.id, i]));
  const hw = byId.get('hot_water_supply')!;
  assert.equal(hw.status, 'conflict');
  assert.equal(hw.evidence.length, 2);
  assert.equal(
    hw.evidence.some((e) => e.type === 'photo' && e.file === 'heizung.jpg'),
    true,
  );
  assert.equal(
    hw.evidence.some((e) => e.type === 'transcript' && e.verbatimVerified === true),
    true,
  );
  assert.equal(byId.get('photo_house_connection_box')?.status, 'missing');
  assert.deepEqual(byId.get('photo_house_connection_box')?.value, []);
  assert.ok(res.totalRiskMinEur >= 2920);

  const domainProposals = toDomainAnswers(res.items);
  const manuallyCorrected = domainProposals.map((a) =>
    a.id === 'hot_water_supply'
      ? {
          ...a,
          value: ['Warmwasserspeicher'],
          status: 'filled' as const,
          note: 'Vor Ort bestätigt: Speicher aktiv.',
          humanEdited: true,
        }
      : a,
  );
  const merged = mergeProposals(manuallyCorrected, domainProposals);
  assert.equal(merged.find((a) => a.id === 'hot_water_supply')?.humanEdited, true);
});

test('POST /api/analyze HTTP endpoint returns filled checklist with inline evidence and empty Signatures', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitId: 'http-smoke-1',
        schemaId: 'reonic-pv-heatpump-v1',
        photos: [
          {
            id: 'p1',
            fileName: 'dach.jpg',
            mimeType: 'image/jpeg',
            visualCaptionHint: 'Dach mit Frankfurter Pfanne, Gerüst frei',
            quality: { sharpness: 85, brightness: 140 },
          },
        ],
        transcript: [
          {
            id: 's1',
            speaker: 'homeowner',
            startSeconds: 10,
            timestamp: '00:10',
            text: 'Umsetzung in 2 bis 3 Monaten, kein Denkmalschutz.',
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as SiteVisitPipelineResult;
    const roof = body.items.find((i) => i.id === 'roof_tile_type')!;
    assert.equal(roof.status, 'filled');
    assert.deepEqual(roof.value, ['Frankfurter Pfanne']);
    assert.equal(roof.evidence[0]?.type, 'photo');
    assert.ok(roof.confidence > 0.8);

    const sig = body.items.find((i) => i.type === 'Signature')!;
    assert.deepEqual(sig.value, []);
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('schema-agnostic 5-case benchmark suite hits 100% accuracy, 100% conflict recall, and 0% hallucination on missing', async () => {
  assert.notEqual(PV_HEATPUMP_SCHEMA.id, WALLBOX_ELECTRICAL_SCHEMA.id);
  const report = await runBenchmarkSuite();
  assert.equal(report.cases.length, 5);
  assert.equal(report.overallAccuracy, 1);
  assert.equal(report.conflictRecall, 1);
  assert.equal(report.hallucinationRateOnMissing, 0);
});

test('TC-01..TC-05 ground-truth benchmark hits 100% Flag Recall (incl. MAIN_FUSE_BOTTLENECK_DIVERSITY) and always populates risks[].level', async () => {
  const cases = loadGroundTruthTestCases();
  assert.equal(cases.length, 5);

  // Verify physical JPEG blur detector flags TC-05/03_meter_cabinet_blurry.jpg without filename inspection
  const tc05 = cases.find((c) => c.id.startsWith('TC-05'))!;
  const blurryPhoto = tc05.photos.find((p) => p.fileName.includes('blurry'))!;
  assert.ok((blurryPhoto.quality?.sharpness ?? 100) < 35);

  const extraSchemas = loadAllServerSchemas();
  const hasOfficial = hasOfficialReonicSchema(extraSchemas);
  const report = await runBenchmarkSuite({
    cases,
    dataset: 'reonic-ground-truth-tc01-tc05',
    extraSchemas,
  });

  assert.equal(report.cases.length, 5);
  assert.equal(report.flagRecall, 1);

  if (hasOfficial) {
    for (const c of report.cases) {
      assert.ok(c.totalFields >= 15, `Expected >=15 evaluated fields on ${c.caseId}`);
    }
    assert.equal(report.overallAccuracy, 1);
    assert.equal(report.conflictRecall, 1);
    assert.equal(report.hallucinationRateOnMissing, 0);
  } else {
    // Fresh clone without gitignored Reonic JSON: schema UUIDs do not match built-in IDs -> must NOT fake 100% accuracy!
    assert.equal(report.overallAccuracy, 0);
  }

  const tc03Score = report.cases.find((c) => c.caseId.startsWith('TC-03'))!;
  assert.ok(tc03Score.detectedFlags.includes('MC_FULL_REPLACEMENT_MANDATORY'));
  assert.ok(tc03Score.detectedFlags.includes('MAIN_FUSE_BOTTLENECK_DIVERSITY'));

  // Verify every emitted RiskRadarItem across all 5 cases has level in {'high','medium','low'} and costBasis
  for (const tc of cases) {
    const res = await runSiteVisitPipeline({
      visitId: tc.id,
      schema: extraSchemas[0],
      photos: tc.photos,
      transcript: tc.transcript,
    });
    for (const r of res.risks) {
      assert.ok(r.level === 'high' || r.level === 'medium' || r.level === 'low');
      assert.equal(r.severity, r.level);
      assert.ok(r.code.length > 0);
      assert.ok(
        r.costBasis === 'vz-rlp-2026-median' ||
          r.costBasis === 'dach-guideline' ||
          r.costBasis === 'baseline',
      );
    }

    const studio = mapPipelineResultToStudioView(res, { testCaseId: tc.id });
    assert.ok(studio.items.length > 10);
    assert.ok(studio.risks.length >= 1);
  }
});

test('eval suite never reports fake 100% accuracy when expected fields do not exist in loaded schema', async () => {
  const mismatched = await runBenchmarkSuite({
    cases: [
      {
        id: 'mismatch-1',
        title: 'Unloaded schema IDs',
        schemaId: 'non-existent-schema-id',
        photos: [],
        transcript: [],
        expected: {
          'non-existent-uuid-1': { status: 'filled', value: ['Yes'] },
        },
        expectedFlags: [],
      },
    ],
    dataset: 'synthetic-fixtures',
  });
  assert.equal(mismatched.cases[0].totalFields, 0);
  assert.equal(mismatched.cases[0].fieldAccuracy, 0);
  assert.equal(mismatched.overallAccuracy, 0);
});

test('reonic-loader supports both root and checklist/examples directory layouts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-reonic-loader-'));
  try {
    const nestedDir = path.join(tmpDir, 'data', 'reonic-challenge', 'checklist', 'examples');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(
      path.join(nestedDir, 'checklist.example.en.json'),
      JSON.stringify({
        type: 'h360Offer',
        name: 'Test Official Layout',
        blocks: [
          {
            name: 'PV',
            segments: [
              {
                name: 'Roof',
                items: [{ id: 'item-1', type: 'Freetext', title: 'Roof pitch', required: false }],
              },
            ],
          },
        ],
      }),
    );
    const loaded = loadAllServerSchemas(tmpDir);
    assert.equal(hasOfficialReonicSchema(loaded), true);
    assert.equal(loaded[0].name, 'Test Official Layout');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP /api/analytics/summary, /api/eval/run (fresh clone), and 2FA photo upload quality check work end to end', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  const prevRedirect = process.env.SMS_REDIRECT_TO;
  process.env.DEMO_FORCE_MOCK = '1';
  delete process.env.SMS_REDIRECT_TO;

  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const analyticsRes = await fetch(`http://127.0.0.1:${port}/api/analytics/summary`);
    assert.equal(analyticsRes.status, 200);
    const analytics = (await analyticsRes.json()) as {
      configured: boolean;
      visits: { totalRuns: number };
      evals: { totalRuns: number };
    };
    assert.equal(analytics.configured, false);
    assert.equal(analytics.visits.totalRuns, 0);
    assert.equal(analytics.evals.totalRuns, 0);

    const evalRes = await fetch(`http://127.0.0.1:${port}/api/eval/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'deterministic' }),
    });
    assert.equal(evalRes.status, 200);
    const evalReport = (await evalRes.json()) as {
      overallAccuracy: number;
      cases: { totalFields: number }[];
    };
    assert.ok(evalReport.cases.every((c) => c.totalFields > 0));
    assert.equal(evalReport.overallAccuracy, 1);

    // 2FA follow-up + JPEG quality gate on uploaded customer photo (using real TC-05 blurry photo!)
    const reqRes = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitId: 'v-upload-test', itemId: 'hak', itemLabel: 'HAK' }),
    });
    assert.equal(reqRes.status, 200);
    const ticket = (await reqRes.json()) as { token: string; demoCodeHint: string };

    const verRes = await fetch(`http://127.0.0.1:${port}/api/customer-request/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ticket.token, code: ticket.demoCodeHint }),
    });
    assert.equal(verRes.status, 200);

    const blurryPath = path.resolve(
      process.cwd(),
      'data',
      'test-cases',
      'TC-05-gaps-and-blurry',
      'photos',
      '03_meter_cabinet_blurry.jpg',
    );
    const blurryBase64 = fs.readFileSync(blurryPath).toString('base64');
    const upRes = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: ticket.token,
        fileName: '03_meter_cabinet_blurry.jpg',
        mimeType: 'image/jpeg',
        base64Data: blurryBase64,
      }),
    });
    assert.equal(upRes.status, 200);
    const uploaded = (await upRes.json()) as {
      status: string;
      bytes: number;
      quality: { passed: boolean; sharpness: number };
    };
    assert.ok(uploaded.bytes > 1000);
    assert.equal(uploaded.quality.passed, false);
    assert.equal(uploaded.status, 'needs_human');
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
    if (prevRedirect !== undefined) process.env.SMS_REDIRECT_TO = prevRedirect;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('component box_2d guardrail keeps tight component boxes and marks oversized >76% frames as wholeImage', () => {
  const tight = normalizeComponentBox2d([240, 290, 560, 710]);
  assert.deepEqual(tight.box_2d, [240, 290, 560, 710]);
  assert.equal(tight.wholeImage, undefined);
  assert.ok(computeBox2dAreaRatio(tight.box_2d!) < 0.2);

  // [60, 60, 940, 940] covers 77.4% of the image -> must be discarded as wholeImage!
  const almostFull = normalizeComponentBox2d([60, 60, 940, 940]);
  assert.equal(almostFull.box_2d, undefined);
  assert.equal(almostFull.wholeImage, true);

  const full = normalizeComponentBox2d([0, 0, 1000, 1000]);
  assert.equal(full.box_2d, undefined);
  assert.equal(full.wholeImage, true);
});

test('German TTS pronunciation replacement expands technical acronyms for Anton while keeping natural compound nouns and UI text intact', () => {
  const uiWarning =
    'Achtung: HAK und ÜSS prüfen — am Zählerschrank sind alte Schraubsicherungen für die Wärmepumpe.';
  const spoken = applyGermanTtsPronunciation(uiWarning);
  assert.ok(uiWarning.includes('HAK'));
  assert.ok(spoken.includes('Hausanschlusskasten'));
  assert.ok(spoken.includes('Überspannungsschutz'));
  assert.ok(spoken.includes('Zählerschrank'));
  assert.ok(spoken.includes('Schraubsicherungen'));
  assert.ok(spoken.includes('Wärmepumpe'));
});

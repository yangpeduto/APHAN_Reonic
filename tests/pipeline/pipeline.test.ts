import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import { openTestSession, registerVisitViaAnalyze } from './test-auth.ts';
import { hasOfficialReonicSchema, loadAllServerSchemas } from '../../server/reonic-loader.ts';
import { loadGroundTruthTestCases } from '../../server/test-case-loader.ts';
import { mergeProposals } from '../../src/domain.ts';
import { runSiteVisitPipeline } from '../../src/pipeline/analyze.ts';
import { filesToInputPhotos, mapPipelineResultToStudioView } from '../../src/pipeline/client.ts';
import { runBenchmarkSuite } from '../../src/pipeline/eval.ts';
import { PV_HEATPUMP_SCHEMA, WALLBOX_ELECTRICAL_SCHEMA } from '../../src/pipeline/schema.ts';
import {
  mergePipelineAnswersPreservingEdits,
  toDomainAnswers,
  type ChecklistSchema,
  type GroundedEvidence,
  type SiteVisitPipelineResult,
} from '../../src/pipeline/types.ts';
import {
  computeBox2dAreaRatio,
  detectFreetextDiscrepancy,
  enforceItemGuardrails,
  normalizeComponentBox2d,
  parsePassageMinDimensionsCm,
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
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'Alter Zählerschrank auf Holztafel mit Schraubsicherungen',
        quality: { sharpness: 80, brightness: 110 },
      },
      {
        id: 'p-boiler',
        fileName: 'heizung.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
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
    const { cookie } = await openTestSession(server, addr.port);

    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'http-smoke-1',
        schemaId: 'reonic-pv-heatpump-v1',
        testCaseId: 'TC-01',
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

test('TC-01..TC-09 ground-truth benchmark hits 100% accuracy, 100% Flag Recall, 100% Conflict Recall and 0% hallucination', async () => {
  const cases = loadGroundTruthTestCases();
  assert.equal(cases.length, 9);

  // Verify physical JPEG quality detector flags TC-05 blurry & TC-09 pitch-dark without filename inspection
  const tc05 = cases.find((c) => c.id.startsWith('TC-05'))!;
  const blurryPhoto = tc05.photos.find((p) => p.fileName.includes('blurry'))!;
  assert.ok((blurryPhoto.quality?.sharpness ?? 100) < 35);

  const tc09 = cases.find((c) => c.id.startsWith('TC-09'))!;
  const darkPhoto = tc09.photos.find((p) => p.fileName.includes('too_dark'))!;
  assert.ok((darkPhoto.quality?.sharpness ?? 100) < 35);

  const extraSchemas = loadAllServerSchemas();
  const hasOfficial = hasOfficialReonicSchema(extraSchemas);
  const report = await runBenchmarkSuite({
    cases,
    dataset: 'reonic-ground-truth-tc01-tc09',
    extraSchemas,
  });

  assert.equal(report.cases.length, 9);

  if (hasOfficial) {
    for (const c of report.cases) {
      assert.ok(c.totalFields >= 14, `Expected >=14 evaluated fields on ${c.caseId}`);
    }
    assert.equal(report.overallAccuracy, 1);
    assert.equal(report.flagRecall, 1);
    assert.equal(report.conflictRecall, 1);
    assert.equal(report.hallucinationRateOnMissing, 0);

    const tc03Score = report.cases.find((c) => c.caseId.startsWith('TC-03'))!;
    assert.ok(tc03Score.detectedFlags.includes('MC_FULL_REPLACEMENT_MANDATORY'));
    assert.ok(tc03Score.detectedFlags.includes('MAIN_FUSE_BOTTLENECK_DIVERSITY'));

    const tc06Score = report.cases.find((c) => c.caseId.startsWith('TC-06'))!;
    assert.equal(tc06Score.conflictsExpected, 4);
    assert.equal(tc06Score.conflictsDetected, 4);
    assert.ok(tc06Score.detectedFlags.includes('INCONSISTENCY_TRANSCRIPT_CONTRADICTION'));
    assert.ok(tc06Score.detectedFlags.includes('HERITAGE_PROTECTION_PERMIT'));

    const tc07Score = report.cases.find((c) => c.caseId.startsWith('TC-07'))!;
    assert.equal(tc07Score.conflictsExpected, 3);
    assert.equal(tc07Score.conflictsDetected, 3);
    assert.ok(tc07Score.detectedFlags.includes('INCONSISTENCY_PHOTO_CONTRADICTION'));
    assert.ok(tc07Score.detectedFlags.includes('ASBESTOS_SUSPECT'));

    const tc08Score = report.cases.find((c) => c.caseId.startsWith('TC-08'))!;
    assert.equal(tc08Score.conflictsExpected, 2);
    assert.equal(tc08Score.conflictsDetected, 2);
    assert.ok(tc08Score.detectedFlags.includes('CONFLICT_SOLAR_THERMAL_EVIDENCE'));
    assert.ok(tc08Score.detectedFlags.includes('INCONSISTENCY_CROSS_FIELD'));
    assert.ok(tc08Score.detectedFlags.includes('NARROW_PASSAGE_INDOOR_UNIT'));

    const tc09Score = report.cases.find((c) => c.caseId.startsWith('TC-09'))!;
    assert.equal(tc09Score.hallucinatedOnMissing, 0);
    assert.ok(tc09Score.detectedFlags.includes('POOR_PHOTO_QUALITY_BLURRY'));
    assert.ok(tc09Score.detectedFlags.includes('SEALED_HAK_UNREADABLE'));
  } else {
    // Fresh clone without gitignored Reonic JSON: schema UUIDs do not match built-in IDs -> must NOT fake 100% accuracy!
    assert.equal(report.overallAccuracy, 0);
  }

  // Verify every emitted RiskRadarItem & Studio view across all 9 cases (runs in CI even without gitignored Reonic schema!)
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
    const { cookie } = await openTestSession(server, port);

    const analyticsRes = await fetch(`http://127.0.0.1:${port}/api/analytics/summary`, {
      headers: { Cookie: cookie },
    });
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
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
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
    await registerVisitViaAnalyze(port, cookie, 'v-upload-test');
    const reqRes = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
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

test('inconsistency verifier catches transcript-vs-transcript, photo-vs-photo, freetext serials, cross-field, and preserves TC-03 inspection override', async () => {
  // 1. Freetext discrepancy verifier (serials & numeric measurements without false positives)
  assert.equal(detectFreetextDiscrepancy(['1EMH0055112233'], ['1EMH0055119988']).conflict, true);
  assert.equal(
    detectFreetextDiscrepancy(['1EMH0055112233'], ['Meter 1EMH0055112233']).conflict,
    false,
  );
  assert.equal(detectFreetextDiscrepancy(['35 degrees'], ['48 degrees']).conflict, true);
  assert.equal(
    detectFreetextDiscrepancy(
      ['Door width 80 cm, height 200 cm'],
      ['cellar door 80 cm wide and 200 cm high'],
    ).conflict,
    false,
  );
  assert.deepEqual(
    parsePassageMinDimensionsCm(
      'Doorway is sixty-two centimetres wide and one seventy-eight high, stairs 65 cm wide',
    ),
    { minWidthCm: 62, minHeightCm: 178 },
  );

  // 2. Transcript-vs-Transcript & Photo-vs-Photo on German schema (schema-agnostic proof!)
  const res = await runSiteVisitPipeline({
    visitId: 'inconsistency-german-schema',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-roof-main',
        fileName: 'hauptdach_frankfurter_pfanne.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'Hauptdach mit Frankfurter Pfanne',
        quality: { sharpness: 86, brightness: 145 },
      },
      {
        id: 'p-roof-garage',
        fileName: 'garage_wellfaser_asbest.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'Garagendach mit grauem Wellfaserzement (Asbest)',
        quality: { sharpness: 82, brightness: 138 },
      },
    ],
    transcript: [
      {
        id: 't1',
        speaker: 'homeowner',
        startSeconds: 15,
        timestamp: '00:15',
        text: 'Es besteht kein Denkmalschutz auf dem Haus.',
      },
      {
        id: 't2',
        speaker: 'homeowner',
        startSeconds: 95,
        timestamp: '01:35',
        text: 'Ach Moment, die Straßenfassade steht unter Denkmalschutz wegen Ensembleschutz.',
      },
    ],
  });

  const roof = res.items.find((i) => i.id === 'roof_tile_type')!;
  assert.equal(roof.status, 'conflict');
  assert.equal(roof.conflictKind, 'photo-vs-photo');
  assert.equal(roof.evidence.length, 2);

  const listed = res.items.find((i) => i.id === 'listed_building')!;
  assert.equal(listed.status, 'conflict');
  assert.equal(listed.conflictKind, 'transcript-vs-transcript');
  assert.equal(listed.evidence.length, 2);

  assert.ok(res.inconsistencies && res.inconsistencies.length >= 2);
  assert.ok(res.risks.some((r) => r.code === 'INCONSISTENCY_PHOTO_CONTRADICTION'));
  assert.ok(res.risks.some((r) => r.code === 'INCONSISTENCY_TRANSCRIPT_CONTRADICTION'));
  assert.ok(res.risks.some((r) => r.code === 'HERITAGE_PROTECTION_PERMIT'));

  // Studio adapter exposes both conflicting values cleanly for 1-click UI resolution
  const studio = mapPipelineResultToStudioView(res);
  const studioRoof = studio.items.find((i) => i.id === 'roof_tile_type')!;
  assert.equal(studioRoof.conflictKind, 'photo-vs-photo');
  assert.ok(studioRoof.photoProposal && studioRoof.transcriptProposal);
  assert.notEqual(studioRoof.photoProposal, studioRoof.transcriptProposal);

  // 3. TC-03 consultant on-site inspection override guard (homeowner guesses No, consultant + photo confirm Yes -> filled, NOT conflict!)
  const tc03Guard = await runSiteVisitPipeline({
    visitId: 'tc03-inspection-override-guard',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-old-mc',
        fileName: '03_meter_cabinet_old_diazed_wood.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'Alter Zählerschrank auf Holztafel mit Schraubsicherungen',
        quality: { sharpness: 82, brightness: 120 },
      },
    ],
    transcript: [
      {
        id: 'g1',
        speaker: 'homeowner',
        startSeconds: 10,
        timestamp: '00:10',
        text: "Honestly the cabinet surely does not need replacing, so the cabinet surely doesn't need replacing.",
      },
      {
        id: 'g2',
        speaker: 'consultant',
        startSeconds: 25,
        timestamp: '00:25',
        text: 'Opening the wooden flap: old Diazed fuses, it definitely needs a complete replacement.',
      },
    ],
  });
  const mc = tc03Guard.items.find((i) => i.id === 'meter_cabinet_replacement')!;
  assert.equal(mc.status, 'filled');
  assert.deepEqual(mc.value, ['Ja']);

  // 4. Cross-field inconsistency (solar thermal + existing PV balcony solar + narrow passage) on custom schema (runs in CI!)
  const customCrossSchema: ChecklistSchema = {
    id: 'custom-cross-check',
    name: 'Custom Cross-Field Schema',
    version: '1.0',
    source: 'custom-template',
    blocks: [
      {
        id: 'b1',
        title: 'Site',
        segments: [
          {
            id: 's1',
            title: 'Technical',
            items: [
              {
                id: 'solar_thermal',
                label: 'Is there a solar thermal system?',
                type: 'Radio',
                options: ['Yes', 'No'],
                required: true,
              },
              {
                id: 'existing_pv',
                label: 'Existing PV system (incl. balcony solar)',
                type: 'Radio',
                options: ['Yes', 'No'],
              },
              {
                id: '4de79312-09c1-4786-af04-56ff91d32a12',
                label: 'What are the dimensions of the narrowest and lowest passage?',
                type: 'Freetext',
                required: true,
              },
            ],
          },
        ],
      },
    ],
  };
  const crossRes = await runSiteVisitPipeline({
    visitId: 'cross-field-unit',
    schema: customCrossSchema,
    photos: [
      {
        id: 'p-st',
        fileName: 'roof_solar_thermal.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'South roof with two solar thermal collectors mounted on tiles',
        quality: { sharpness: 85, brightness: 140 },
      },
    ],
    transcript: [
      {
        id: 'x1',
        speaker: 'homeowner',
        startSeconds: 5,
        timestamp: '00:05',
        text: "No, there is no solar thermal system on the roof. And no, we don't have an existing PV system.",
      },
      {
        id: 'x2',
        speaker: 'homeowner',
        startSeconds: 20,
        timestamp: '00:20',
        text: 'Oh, we just plugged in an 800-watt balcony solar system and our meter has a 2.8.0 feed-in reading.',
      },
      {
        id: 'x3',
        speaker: 'consultant',
        startSeconds: 40,
        timestamp: '00:40',
        text: 'The cellar doorway is sixty-two centimetres wide and one seventy-eight high.',
      },
    ],
  });
  assert.equal(crossRes.items.find((i) => i.id === 'solar_thermal')?.status, 'conflict');
  assert.equal(crossRes.items.find((i) => i.id === 'existing_pv')?.status, 'conflict');
  assert.ok(crossRes.risks.some((r) => r.code === 'CONFLICT_SOLAR_THERMAL_EVIDENCE'));
  assert.ok(crossRes.risks.some((r) => r.code === 'INCONSISTENCY_CROSS_FIELD'));
  assert.ok(crossRes.risks.some((r) => r.code === 'NARROW_PASSAGE_INDOOR_UNIT'));
});

import './live-voice.test.ts';
import './live-frame.test.ts';
import '../visit-persistence.test.ts';
import './manual-entry-example-photo.test.ts';
import '../visit-case-mapping.test.ts';
import './visit-recording.test.ts';
import '../visit-handover.test.ts';
import './question-card.test.ts';
import '../dictation.test.ts';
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
    'Achtung: HAK und ÜSS prüfen: am Zählerschrank sind alte Schraubsicherungen für die Wärmepumpe.';
  const spoken = applyGermanTtsPronunciation(uiWarning);
  assert.ok(uiWarning.includes('HAK'));
  assert.ok(spoken.includes('Hausanschlusskasten'));
  assert.ok(spoken.includes('Überspannungsschutz'));
  assert.ok(spoken.includes('Zählerschrank'));
  assert.ok(spoken.includes('Schraubsicherungen'));
  assert.ok(spoken.includes('Wärmepumpe'));
});

test('visible German UI copy, risk cards, and Studio snapshots contain no em-dashes or spaced sentence dashes', async () => {
  const { INITIAL_ITEMS, INITIAL_EVIDENCE, INITIAL_RISKS, formatEurRange } =
    await import('../../src/components/ui-brainstorming/brainstormingData.ts');
  const { adaptPipelineResultForUi } =
    await import('../../src/components/ui-brainstorming/studioPipelineBridge.ts');
  const tc03 = (
    await import('../../data/test-cases/TC-03-old-meter-cabinet/live-result.json', {
      with: { type: 'json' },
    })
  ).default;
  const tc04 = (
    await import('../../data/test-cases/TC-04-hot-water-conflict/live-result.json', {
      with: { type: 'json' },
    })
  ).default;

  assert.equal(formatEurRange(600, 1600), '600 bis 1.600 €');
  assert.equal(formatEurRange(1200, 1200), '1.200 €');

  const sentenceDashPattern = /—|\s–\s|\s-\s/;
  for (const item of INITIAL_ITEMS) {
    assert.doesNotMatch(item.label, sentenceDashPattern);
    assert.doesNotMatch(item.shortValue, sentenceDashPattern);
    assert.doesNotMatch(item.note, sentenceDashPattern);
  }
  for (const risk of INITIAL_RISKS) {
    assert.doesNotMatch(risk.title, sentenceDashPattern);
    assert.doesNotMatch(risk.explanation, sentenceDashPattern);
    assert.doesNotMatch(risk.normSnippet, sentenceDashPattern);
  }
  for (const ev of Object.values(INITIAL_EVIDENCE)) {
    assert.doesNotMatch(ev.title, sentenceDashPattern);
    if (ev.boxLabel) assert.doesNotMatch(ev.boxLabel, sentenceDashPattern);
  }

  for (const [caseId, raw] of [
    ['TC-03-old-meter-cabinet', tc03],
    ['TC-04-hot-water-conflict', tc04],
  ] as const) {
    const mapped = adaptPipelineResultForUi(raw as never, {
      testCaseId: caseId,
      isSnapshot: true,
    });
    for (const item of mapped.items) {
      assert.doesNotMatch(item.note, sentenceDashPattern, `${caseId} item ${item.id} note`);
    }
    for (const risk of mapped.risks) {
      assert.doesNotMatch(risk.title, sentenceDashPattern, `${caseId} risk ${risk.id} title`);
      assert.doesNotMatch(
        risk.explanation,
        sentenceDashPattern,
        `${caseId} risk ${risk.id} explanation`,
      );
      assert.doesNotMatch(
        risk.normSnippet,
        sentenceDashPattern,
        `${caseId} risk ${risk.id} normSnippet`,
      );
    }
    for (const ev of Object.values(mapped.evidenceMap)) {
      assert.doesNotMatch(ev.title, sentenceDashPattern, `${caseId} ev ${ev.id} title`);
      if (ev.boxLabel) {
        assert.doesNotMatch(ev.boxLabel, sentenceDashPattern, `${caseId} ev ${ev.id} boxLabel`);
      }
    }
  }
});

test('required expanded ImagePart is never filled by parent/sibling aggregate photo assignment', async () => {
  const schema: ChecklistSchema = {
    id: 'test-image-parts',
    name: 'ImagePart Strictness',
    version: '1.0',
    source: 'custom-template',
    blocks: [
      {
        id: 'b1',
        title: 'Heizung',
        segments: [
          {
            id: 's1',
            title: 'Fotos',
            items: [
              {
                id: 'heating::part-overview',
                parentItemId: 'heating',
                partId: 'part-overview',
                label: 'Heizung Übersicht',
                type: 'Image',
                required: true,
              },
              {
                id: 'heating::part-nameplate',
                parentItemId: 'heating',
                partId: 'part-nameplate',
                label: 'Typenschild Heizung',
                type: 'Image',
                required: true,
              },
            ],
          },
        ],
      },
    ],
  };

  const res = await runSiteVisitPipeline({
    visitId: 'v-img-part',
    schema,
    photos: [
      {
        id: 'p-boiler',
        fileName: 'boiler.jpg',
        mimeType: 'image/jpeg',
        base64Data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
      },
    ],
    transcript: [],
    hooks: {
      analyzePhotosWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        triage: [
          {
            photoId: 'p-boiler',
            fileName: 'boiler.jpg',
            assignedSlotItemIds: ['heating', 'heating::part-overview'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Heizkessel Übersicht',
          },
        ],
        facts: [],
      }),
    },
  });

  assert.equal(res.items.find((i) => i.id === 'heating::part-overview')?.status, 'filled');
  const nameplate = res.items.find((i) => i.id === 'heating::part-nameplate');
  assert.equal(nameplate?.status, 'missing');
  assert.deepEqual(nameplate?.value, []);
});

test('warned uploads cannot bypass the deterministic photo-evidence quality gate', async () => {
  const res = await runSiteVisitPipeline({
    visitId: 'v-warned-upload',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-glare-roof',
        fileName: 'dach_frankfurt_pan.jpg',
        mimeType: 'image/jpeg',
        base64Data:
          '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
        visualCaptionHint: 'Süddach mit Frankfurter Pfanne, Gerüst frei stellbar',
        quality: {
          sharpness: 82,
          brightness: 145,
          status: 'warn',
          issues: ['glare'],
          glareRatio: 0.34,
        },
      },
    ],
    transcript: [],
  });

  const triage = res.photoTriage.find((t) => t.photoId === 'p-glare-roof');
  assert.equal(triage?.qualityPassed, false);
  assert.notEqual(res.items.find((i) => i.id === 'roof_tile_type')?.status, 'filled');
  assert.notEqual(res.items.find((i) => i.id === 'scaffolding_possible')?.status, 'filled');
  assert.equal(res.items.find((i) => i.id === 'photos_roof_surfaces')?.status, 'needs_human');
});

test('metadata-only photos cannot produce filled visual evidence in live mode, while deterministic mode stays clearly labelled', async () => {
  const metadataOnlyPhoto = {
    id: 'p-meta-only',
    fileName: 'dach_sued.jpg',
    mimeType: 'image/jpeg',
    visualCaptionHint: 'Süddach mit Frankfurter Pfanne, Gerüst frei stellbar',
    quality: { sharpness: 90, brightness: 150 },
  };

  const liveRes = await runSiteVisitPipeline({
    visitId: 'v-meta-live',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [metadataOnlyPhoto],
    transcript: [
      {
        id: 't1',
        speaker: 'homeowner',
        startSeconds: 5,
        timestamp: '00:05',
        text: 'Wir möchten sofort starten.',
      },
    ],
    hooks: {
      extractTranscriptFactsWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        facts: [
          {
            itemId: 'implementation_timeline',
            segmentId: 't1',
            proposedValues: ['Sofort (ASAP)'],
            verbatimQuote: 'Wir möchten sofort starten.',
            confidence: 0.95,
          },
        ],
      }),
    },
  });

  assert.equal(liveRes.mode, 'live-gemini');
  assert.equal(liveRes.photoTriage.find((t) => t.photoId === 'p-meta-only')?.qualityPassed, false);
  assert.equal(liveRes.items.find((i) => i.id === 'photos_roof_surfaces')?.status, 'missing');
  assert.equal(liveRes.items.find((i) => i.id === 'roof_tile_type')?.status, 'missing');

  const detRes = await runSiteVisitPipeline({
    visitId: 'v-meta-det',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [metadataOnlyPhoto],
    transcript: [],
  });
  assert.equal(detRes.mode, 'demo-fallback');
  assert.equal(detRes.steps.find((s) => s.step === '1-photo-triage')?.mode, 'deterministic');
  assert.equal(detRes.photoTriage.find((t) => t.photoId === 'p-meta-only')?.qualityPassed, false);
  assert.equal(detRes.items.find((i) => i.id === 'roof_tile_type')?.status, 'missing');
});

test('risk radar never treats incomplete required evidence as a safe 0 EUR baseline', async () => {
  const stubJpeg =
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
  const res = await runSiteVisitPipeline({
    visitId: 'v-incomplete-baseline',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-roof',
        fileName: 'dach.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        visualCaptionHint: 'Süddach mit Frankfurter Pfanne',
        quality: { sharpness: 88, brightness: 150 },
      },
      {
        id: 'p-meter',
        fileName: 'zaehler.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        visualCaptionHint: 'Moderner Zählerschrank mit SLS vorhanden',
        quality: { sharpness: 88, brightness: 150 },
      },
      {
        id: 'p-hak',
        fileName: 'hak_63a.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        visualCaptionHint: 'Hausanschlusskasten HAK mit Hauptsicherung 63 A lesbar',
        quality: { sharpness: 88, brightness: 150 },
      },
    ],
    transcript: [],
  });

  assert.equal(
    res.risks.some((r) => r.code === 'STANDARD_MOUNTING_AND_MODERN_ELECTRICS'),
    false,
  );
  assert.equal(
    res.risks.some((r) => r.code === 'INCOMPLETE_REQUIRED_EVIDENCE'),
    true,
  );
  assert.ok(res.totalRiskMinEur > 0);
  assert.ok(res.totalRiskMaxEur > 0);
});

test('conditional re-analysis preserves protected humanEdited answers even when conditionalAction hides the item', async () => {
  const condSchema: ChecklistSchema = {
    id: 'cond-human-edit',
    name: 'Conditional Edit Preservation',
    version: '1.0',
    source: 'custom-template',
    blocks: [
      {
        id: 'b1',
        title: 'B1',
        segments: [
          {
            id: 's1',
            title: 'S1',
            items: [
              {
                id: 'has_solar_thermal',
                label: 'Solarthermie vorhanden?',
                type: 'Radio',
                options: ['Ja', 'Nein'],
                optionParts: [
                  { id: 'part-ja', text: 'Ja' },
                  { id: 'part-nein', text: 'Nein' },
                ],
                required: true,
              },
              {
                id: 'solar_thermal_notes',
                label: 'Details Solarthermie',
                type: 'Freetext',
                required: false,
                conditionalAction: {
                  action: 'show',
                  condition: {
                    type: 'partFilled',
                    filled: true,
                    itemId: 'has_solar_thermal',
                    partId: 'part-ja',
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  };

  const firstAnswers = toDomainAnswers([
    {
      id: 'has_solar_thermal',
      label: 'Solarthermie vorhanden?',
      type: 'Radio',
      value: ['Ja'],
      selectedPartIds: ['part-ja'],
      status: 'filled',
      confidence: 0.9,
      evidence: [],
      evidenceIds: ['ev-1'],
      note: '',
      humanEdited: false,
    },
    {
      id: 'solar_thermal_notes',
      label: 'Details Solarthermie',
      type: 'Freetext',
      value: ['2 Kollektoren bleiben erhalten (Planer-Freigabe)'],
      status: 'filled',
      confidence: 1,
      evidence: [],
      evidenceIds: [],
      note: 'Manuell korrigiert',
      humanEdited: true,
    },
  ]);

  const secondRun = await runSiteVisitPipeline({
    visitId: 'v-cond-reanalysis',
    schema: condSchema,
    photos: [],
    transcript: [],
  });
  const hiddenItem = secondRun.items.find((i) => i.id === 'solar_thermal_notes');
  assert.equal(hiddenItem?.hiddenByCondition, true);

  const mergedViaHelper = mergePipelineAnswersPreservingEdits(firstAnswers, secondRun.items);
  const mergedViaToDomain = toDomainAnswers(secondRun.items, firstAnswers);
  for (const merged of [mergedViaHelper, mergedViaToDomain]) {
    const kept = merged.find((a) => a.id === 'solar_thermal_notes');
    assert.ok(kept, 'humanEdited item must survive conditional re-analysis');
    assert.equal(kept.humanEdited, true);
    assert.deepEqual(kept.value, ['2 Kollektoren bleiben erhalten (Planer-Freigabe)']);
    assert.equal(kept.note, 'Manuell korrigiert');
  }
});

test('duplicate upload filenames map evidence by unique photoId and never display the colliding filename URL', async () => {
  const f1 = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'IMG_0001.jpg', {
    type: 'image/jpeg',
  });
  const f2 = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'IMG_0001.jpg', {
    type: 'image/jpeg',
  });
  const [p1] = await filesToInputPhotos([f1]);
  const [p2] = await filesToInputPhotos([f2]);
  assert.notEqual(p1.id, p2.id);

  const syntheticResult: SiteVisitPipelineResult = {
    visitId: 'v-dup-names',
    schemaId: PV_HEATPUMP_SCHEMA.id,
    schemaName: PV_HEATPUMP_SCHEMA.name,
    mode: 'demo-fallback',
    analyzedAt: new Date().toISOString(),
    photoTriage: [
      {
        photoId: 'photo-roof',
        fileName: 'IMG_0001.jpg',
        assignedSlotItemIds: ['photos_roof_surfaces'],
        qualityPassed: true,
        qualityIssues: [],
        summary: 'Dach',
      },
      {
        photoId: 'photo-meter',
        fileName: 'IMG_0001.jpg',
        assignedSlotItemIds: ['photos_meter_cabinet'],
        qualityPassed: true,
        qualityIssues: [],
        summary: 'Zählerschrank',
      },
    ],
    items: [
      {
        id: 'photos_roof_surfaces',
        label: 'Fotos der Dachflächen',
        type: 'Image',
        value: ['IMG_0001.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: ['ev-roof'],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photos_meter_cabinet',
        label: 'Fotos vom Zählerschrank',
        type: 'Image',
        value: ['IMG_0001.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: ['ev-meter'],
        note: '',
        humanEdited: false,
      },
    ],
    evidence: [
      {
        id: 'ev-roof',
        type: 'photo',
        photoId: 'photo-roof',
        file: 'IMG_0001.jpg',
        label: 'IMG_0001.jpg — Dach',
        wholeImage: true,
      },
      {
        id: 'ev-meter',
        type: 'photo',
        photoId: 'photo-meter',
        file: 'IMG_0001.jpg',
        label: 'IMG_0001.jpg — Zählerschrank',
        wholeImage: true,
      },
    ],
    risks: [],
    totalRiskMinEur: 0,
    totalRiskMaxEur: 0,
    steps: [],
  };

  const mappedById = mapPipelineResultToStudioView(syntheticResult, {
    localPhotoUrlsByPhotoId: {
      'photo-roof': 'blob:roof-photo',
      'photo-meter': 'blob:meter-photo',
    },
    localPhotoUrlsByFileName: {
      'IMG_0001.jpg': 'blob:wrong-colliding-file',
    },
  });
  assert.equal(mappedById.evidenceMap['ev-roof'].customImageUrl, 'blob:roof-photo');
  assert.equal(mappedById.evidenceMap['ev-roof'].photoId, 'photo-roof');
  assert.equal(mappedById.evidenceMap['ev-meter'].customImageUrl, 'blob:meter-photo');
  assert.equal(mappedById.evidenceMap['ev-meter'].photoId, 'photo-meter');

  const mappedNoId = mapPipelineResultToStudioView(syntheticResult, {
    localPhotoUrlsByFileName: {
      'IMG_0001.jpg': 'blob:wrong-colliding-file',
    },
  });
  assert.equal(mappedNoId.evidenceMap['ev-roof'].customImageUrl, undefined);
  assert.equal(mappedNoId.evidenceMap['ev-meter'].customImageUrl, undefined);
});

test('a combo photo of meter cabinet and HAK marks each component on its own point', async () => {
  // Media lab F-80 (29.11.2026): the HAK point showed the box around the meter cabinet.
  const res = await runSiteVisitPipeline({
    visitId: 'v-combo',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-combo',
        fileName: 'kombi.jpg',
        mimeType: 'image/jpeg',
        base64Data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
      },
    ],
    transcript: [],
    hooks: {
      analyzePhotosWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        triage: [
          {
            photoId: 'p-combo',
            fileName: 'kombi.jpg',
            assignedSlotItemIds: ['photos_meter_cabinet', 'photo_house_connection_box'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Zählerschrank und Hausanschlusskasten',
            focusBox2d: [100, 100, 900, 500],
            slotBoxes: { photo_house_connection_box: [300, 600, 700, 900] },
            slotSummaries: {
              photo_house_connection_box: 'Hausanschlusskasten 63 A, Plombe intakt',
            },
          },
        ],
        facts: [],
      }),
    },
  });

  const boxOf = (itemId: string) => {
    const item = res.items.find((i) => i.id === itemId);
    const ev = res.evidence.find((e) => item?.evidenceIds.includes(e.id));
    return { box: ev?.box_2d, label: ev?.label };
  };
  const hak = boxOf('photo_house_connection_box');
  assert.deepEqual(hak.box, [300, 600, 700, 900]);
  assert.match(hak.label ?? '', /Hausanschlusskasten 63 A/);
  // The meter cabinet keeps the shared box.
  assert.deepEqual(boxOf('photos_meter_cabinet').box, [100, 100, 900, 500]);
});

test('collapsed multi-part Image item enforces required ImageParts while allowing empty optional parts', async () => {
  const stubJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const multiPartSchema: ChecklistSchema = {
    id: 'test-collapsed-image-parts',
    name: 'Collapsed Multi-Part Image Schema',
    version: '1.0',
    source: 'custom-template',
    blocks: [
      {
        id: 'b1',
        title: 'Heizung & Dach',
        segments: [
          {
            id: 's1',
            title: 'Fotos',
            items: [
              {
                id: 'heating-photos',
                parentItemId: 'heating-photos',
                partId: 'part-boiler',
                label: 'Photos of the current heating system',
                type: 'Image',
                required: true,
                optionParts: [
                  { id: 'part-boiler', text: 'Current heating system', required: true },
                  {
                    id: 'part-nameplate',
                    text: 'Nameplate of the current heating system',
                    required: true,
                  },
                ],
              },
              {
                id: 'optional-part-item',
                parentItemId: 'optional-part-item',
                partId: 'part-req',
                label: 'Meter overview with optional closeup',
                type: 'Image',
                required: true,
                optionParts: [
                  { id: 'part-req', text: 'Open meter cabinet', required: true },
                  { id: 'part-opt', text: 'Optional detail', required: false },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  // 1. Only 1 of 2 required parts provided -> MUST be needs_human (never filled!), while optional empty part stays filled
  const partialRes = await runSiteVisitPipeline({
    visitId: 'v-multipart-partial',
    schema: multiPartSchema,
    photos: [
      {
        id: 'p-boiler',
        fileName: 'boiler_overview.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130 },
      },
      {
        id: 'p-meter',
        fileName: 'meter_open.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130 },
      },
    ],
    transcript: [],
    hooks: {
      analyzePhotosWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        triage: [
          {
            photoId: 'p-boiler',
            fileName: 'boiler_overview.jpg',
            assignedSlotItemIds: ['heating-photos'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Heizkessel Übersicht',
          },
          {
            photoId: 'p-meter',
            fileName: 'meter_open.jpg',
            assignedSlotItemIds: ['optional-part-item'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Offener Zählerschrank',
          },
        ],
        facts: [],
      }),
    },
  });

  const heatingPartial = partialRes.items.find((i) => i.id === 'heating-photos')!;
  assert.equal(heatingPartial.status, 'needs_human');
  assert.match(heatingPartial.note, /Nameplate of the current heating system/);
  assert.deepEqual(heatingPartial.partValues?.['part-boiler'], ['boiler_overview.jpg']);
  assert.deepEqual(heatingPartial.partValues?.['part-nameplate'], []);
  assert.ok(partialRes.risks.some((r) => r.code === 'INCOMPLETE_REQUIRED_EVIDENCE'));

  const optionalItemFilled = partialRes.items.find((i) => i.id === 'optional-part-item')!;
  assert.equal(optionalItemFilled.status, 'filled');

  // 2. Both required parts provided -> filled! And if ONLY optional part is provided -> needs_human!
  const fullAndOptOnlyRes = await runSiteVisitPipeline({
    visitId: 'v-multipart-complete',
    schema: multiPartSchema,
    photos: [
      {
        id: 'p-boiler',
        fileName: 'boiler_overview.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130 },
      },
      {
        id: 'p-nameplate',
        fileName: 'boiler_nameplate.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130 },
      },
      {
        id: 'p-opt-only',
        fileName: 'detail_extra.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130 },
      },
    ],
    transcript: [],
    hooks: {
      analyzePhotosWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        triage: [
          {
            photoId: 'p-boiler',
            fileName: 'boiler_overview.jpg',
            assignedSlotItemIds: ['heating-photos'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Heizkessel Übersicht',
          },
          {
            photoId: 'p-nameplate',
            fileName: 'boiler_nameplate.jpg',
            assignedSlotItemIds: ['heating-photos'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Typenschild Heizung',
          },
          {
            photoId: 'p-opt-only',
            fileName: 'detail_extra.jpg',
            assignedSlotItemIds: ['part-opt'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Optionales Detail',
          },
        ],
        facts: [],
      }),
    },
  });

  const heatingComplete = fullAndOptOnlyRes.items.find((i) => i.id === 'heating-photos')!;
  assert.equal(heatingComplete.status, 'filled');
  assert.deepEqual(heatingComplete.partValues?.['part-boiler'], ['boiler_overview.jpg']);
  assert.deepEqual(heatingComplete.partValues?.['part-nameplate'], ['boiler_nameplate.jpg']);

  const optionalOnlyMissingReq = fullAndOptOnlyRes.items.find(
    (i) => i.id === 'optional-part-item',
  )!;
  assert.equal(optionalOnlyMissingReq.status, 'needs_human');
  assert.match(optionalOnlyMissingReq.note, /Open meter cabinet/);

  // 3. Direct enforceItemGuardrails defense-in-depth check
  const evMap = new Map<string, GroundedEvidence>([
    [
      'ev-p1',
      {
        id: 'ev-p1',
        type: 'photo',
        photoId: 'p-boiler',
        file: 'boiler_overview.jpg',
        label: 'Heizung',
      },
    ],
  ]);
  const guarded = enforceItemGuardrails(
    multiPartSchema.blocks[0].segments[0].items[0],
    {
      id: 'heating-photos',
      label: 'Photos of the current heating system',
      type: 'Image',
      required: true,
      value: ['boiler_overview.jpg'],
      partValues: { 'part-boiler': ['boiler_overview.jpg'], 'part-nameplate': [] },
      status: 'filled',
      confidence: 0.95,
      evidence: [],
      evidenceIds: ['ev-p1'],
      note: '1 Aufnahme zugeordnet.',
      humanEdited: false,
    },
    evMap,
  );
  assert.equal(guarded.status, 'needs_human');
  assert.match(guarded.note, /Nameplate of the current heating system/);
});

test('mergePipelineAnswersPreservingEdits and mapPipelineResultToStudioView surface later conflicts on humanEdited items', () => {
  const humanEditedAnswers = [
    {
      id: 'hot_water_supply',
      label: 'Warmwasser',
      value: ['Warmwasserspeicher'],
      status: 'filled' as const,
      evidenceIds: ['ev-1'],
      note: 'Manuell geklärt.',
      humanEdited: true,
    },
  ];
  const freshPipelineItems = [
    {
      id: 'hot_water_supply',
      label: 'Warmwasser',
      type: 'Checkbox' as const,
      required: true,
      value: ['Durchlauferhitzer'],
      status: 'filled' as const,
      confidence: 0.9,
      evidence: [],
      evidenceIds: ['ev-1', 'ev-new-2'],
      note: 'Neues Foto zeigt Durchlauferhitzer.',
      humanEdited: false,
    },
  ];

  const merged = mergePipelineAnswersPreservingEdits(humanEditedAnswers, freshPipelineItems);
  const hw = merged.find((a) => a.id === 'hot_water_supply')!;
  assert.equal(hw.humanEdited, true);
  assert.deepEqual(hw.value, ['Warmwasserspeicher']);
  assert.equal(hw.status, 'conflict');
  assert.deepEqual(hw.evidenceIds, ['ev-1', 'ev-new-2']);
  assert.match(hw.note, /Neuer Konflikt aus Re-Analyse/);

  const studio = mapPipelineResultToStudioView(
    {
      visitId: 'v-studio-conflict',
      schemaId: PV_HEATPUMP_SCHEMA.id,
      schemaName: PV_HEATPUMP_SCHEMA.name,
      mode: 'demo-fallback',
      analyzedAt: new Date().toISOString(),
      photoTriage: [],
      items: freshPipelineItems,
      evidence: [],
      risks: [],
      totalRiskMinEur: 0,
      totalRiskMaxEur: 0,
      steps: [],
    },
    {
      existingItems: [
        {
          id: 'hot_water_supply',
          zoneId: 'heizung',
          label: 'Warmwasser',
          shortValue: 'Warmwasserspeicher',
          value: ['Warmwasserspeicher'],
          status: 'filled',
          evidenceIds: ['ev-1'],
          note: 'Manuell geklärt.',
          humanEdited: true,
        },
      ],
    },
  );
  const studioHw = studio.items.find((i) => i.id === 'hot_water_supply')!;
  assert.equal(studioHw.humanEdited, true);
  assert.deepEqual(studioHw.value, ['Warmwasserspeicher']);
  assert.equal(studioHw.status, 'conflict');
  assert.deepEqual(studioHw.evidenceIds, ['ev-1', 'ev-new-2']);
});

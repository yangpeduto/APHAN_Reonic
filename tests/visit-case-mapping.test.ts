import assert from 'node:assert/strict';
import test from 'node:test';
import tc03Snapshot from '../data/test-cases/TC-03-old-meter-cabinet/live-result.json' with { type: 'json' };
import tc04Snapshot from '../data/test-cases/TC-04-hot-water-conflict/live-result.json' with { type: 'json' };
import { loadGroundTruthTestCases } from '../server/test-case-loader.ts';
import { runSiteVisitPipeline } from '../src/pipeline/analyze.ts';
import { PV_HEATPUMP_SCHEMA } from '../src/pipeline/schema.ts';
import type { SiteVisitPipelineResult } from '../src/pipeline/types.ts';
import {
  BRAINSTORM_ZONES,
  formatEurRange,
  type BrainstormChecklistItem,
  type VisitScopeTag,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  CONNECTED_CASE_PRESETS,
  adaptPipelineResultForUi,
  buildInitialDemoItems,
  loadPipelineCaseForUi,
} from '../src/components/ui-brainstorming/studioPipelineBridge.ts';
import {
  getQuestionCardState,
  isPhotoOnlyItem,
} from '../src/components/ui-brainstorming/nextQuestion.ts';
import { withConversationQuestions } from '../src/components/ui-brainstorming/conversationQuestions.ts';
import {
  DEFAULT_APPOINTMENT,
  WEEK_DAYS,
  conflictDetailWorthShowing,
  getAppointmentOpenCount,
  getChecklistRowSubtitle,
  getDetailStatusEyebrow,
  getEmptyStageCopy,
  isPhotoChecklistItem,
  isSignatureItem,
  localizePhotoObservation,
  pickInitialSelectedItem,
  resolveConflictSources,
  sanitizeUiPipelineNote,
  sanitizeUiRiskTitle,
  shouldShowDetailNote,
} from '../src/components/ui-brainstorming/visitCaseHelpers.ts';

const VALID_ZONE_IDS = new Set(BRAINSTORM_ZONES.map((z) => z.id));

test('start-screen appointments map directly to real offline-capable TC-04 and TC-03 cases', () => {
  const saturday = WEEK_DAYS.find((d) => d.id === 'sa-28');
  assert.ok(saturday);
  assert.equal(DEFAULT_APPOINTMENT.caseId, 'TC-04-hot-water-conflict');
  const caseIds = saturday.appointments.map((a) => a.caseId);
  assert.ok(caseIds.includes('TC-04-hot-water-conflict'));
  assert.ok(caseIds.includes('TC-03-old-meter-cabinet'));
  for (const appt of saturday.appointments) {
    assert.deepEqual(appt.scopes, ['solar', 'heatpump']);
  }
});

test('real TC-03 and TC-04 snapshots spread across all 4 UI zones without losing any item under PV+WP scopes', () => {
  const scopes: VisitScopeTag[] = ['solar', 'heatpump'];

  for (const [caseId, snapshot] of [
    ['TC-03-old-meter-cabinet', tc03Snapshot],
    ['TC-04-hot-water-conflict', tc04Snapshot],
  ] as const) {
    const mapped = adaptPipelineResultForUi(snapshot as unknown as SiteVisitPipelineResult, {
      testCaseId: caseId,
      isSnapshot: true,
    });

    // 62 official Reonic items + 9 non-overlapping open conversation questions (`conv_*`; the
    // heating fuel and yearly heating consumption were added for the heat load)
    // so large demo visits also keep enough open spoken questions for live voice test runs.
    assert.equal(
      mapped.items.length,
      71,
      `${caseId} should expose 62 official items plus 9 open conversation questions`,
    );

    const byZone = new Map<string, BrainstormChecklistItem[]>();
    for (const item of mapped.items) {
      assert.ok(
        VALID_ZONE_IDS.has(item.zoneId),
        `unexpected zone ${item.zoneId} for ${item.label}`,
      );
      assert.ok(
        item.scopes.some((s) => scopes.includes(s)),
        `item disappeared under PV+WP scopes: ${item.label}`,
      );
      const list = byZone.get(item.zoneId) ?? [];
      list.push(item);
      byZone.set(item.zoneId, list);
    }

    assert.ok((byZone.get('dach')?.length ?? 0) >= 6, `${caseId}: dach populated`);
    assert.ok((byZone.get('keller')?.length ?? 0) >= 20, `${caseId}: keller populated`);
    assert.ok((byZone.get('wohnraum')?.length ?? 0) >= 10, `${caseId}: wohnraum populated`);
    assert.ok((byZone.get('aussen')?.length ?? 0) >= 3, `${caseId}: aussen populated`);

    // Tricky Reonic items must land in the semantically right zone (not fallback dach!)
    const byLabel = (needle: string) =>
      mapped.items.find((i) => i.label.toLowerCase().includes(needle));
    assert.equal(byLabel('wall penetration, outside')?.zoneId, 'aussen');
    assert.equal(byLabel('wall penetration, inside')?.zoneId, 'keller');
    assert.equal(byLabel("consultant's signature")?.zoneId, 'wohnraum');
    assert.equal(byLabel("customer's date of birth")?.zoneId, 'wohnraum');
    assert.equal(byLabel('how is hot water supplied?')?.zoneId, 'keller');
    assert.equal(byLabel('tile type')?.zoneId, 'dach');
    assert.equal(byLabel('scaffolding area')?.zoneId, 'dach');

    // Photo URLs must use the real testCaseId folder (not snapshot.visitId like tc-04-live)
    const photoEvs = Object.values(mapped.evidenceMap).filter((ev) => ev.type === 'photo');
    assert.ok(photoEvs.length >= 6);
    for (const ev of photoEvs) {
      assert.ok(
        ev.customImageUrl?.startsWith(`/api/test-case-photo/${encodeURIComponent(caseId)}/`),
        `bad photo URL: ${ev.customImageUrl}`,
      );
    }
  }
});

test('built-in PV+WP pipeline output spreads cleanly across all 4 zones with zero dropped items', async () => {
  const cases = loadGroundTruthTestCases();
  const tc04 = cases.find((c) => c.id === 'TC-04-hot-water-conflict');
  assert.ok(tc04);

  const result = await runSiteVisitPipeline({
    visitId: tc04.id,
    schema: PV_HEATPUMP_SCHEMA,
    photos: tc04.photos,
    transcript: tc04.transcript,
  });
  const mapped = adaptPipelineResultForUi(result, { testCaseId: tc04.id });
  const zones = new Set(mapped.items.map((i) => i.zoneId));
  assert.deepEqual([...zones].sort(), ['aussen', 'dach', 'keller', 'wohnraum']);

  const sig = mapped.items.find((i) => i.id === 'visit_signature');
  assert.ok(sig);
  assert.equal(sig.zoneId, 'wohnraum');
  assert.equal(isSignatureItem(sig), true);
  assert.equal(isPhotoChecklistItem(sig), false);
});

test('row subtitles, empty stages, conflict sources, and initial item selection handle real data honestly', () => {
  const tc04 = adaptPipelineResultForUi(tc04Snapshot as unknown as SiteVisitPipelineResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    isSnapshot: true,
  });
  const tc03 = adaptPipelineResultForUi(tc03Snapshot as unknown as SiteVisitPipelineResult, {
    testCaseId: 'TC-03-old-meter-cabinet',
    isSnapshot: true,
  });

  // TC-04 picks the conflict item first and resolves both real sources
  const tc04Initial = pickInitialSelectedItem(tc04.items, tc04.risks, ['solar', 'heatpump']);
  assert.ok(tc04Initial);
  assert.equal(tc04Initial.status, 'conflict');
  const sources = resolveConflictSources(tc04Initial, tc04.evidenceMap);
  // The card shows a calm meta line; the raw file name stays only for traceability.
  assert.equal(sources.photoSourceLabel, 'Foto');
  assert.match(sources.photoFileName ?? '', /04_gas_boiler_with_hot_water_tank\.jpg/);
  assert.equal(sources.photoValue, 'Hot water storage tank');
  assert.equal(sources.transcriptSourceLabel, 'Gespräch · 01:59');
  assert.equal(sources.transcriptValue, 'Instantaneous water heater');
  // Raw English observations and excerpts are hidden, never translated into fake quotes.
  assert.equal(sources.photoDetail, undefined);
  assert.equal(sources.transcriptDetail, undefined);

  // TC-03 picks the high-risk meter cabinet item first and shows EUR risk even when filled
  const tc03Initial = pickInitialSelectedItem(tc03.items, tc03.risks, ['solar', 'heatpump']);
  assert.ok(tc03Initial);
  const meterRisk = tc03.risks.find((r) => r.relatedItemId === tc03Initial.id);
  assert.ok(meterRisk);
  assert.match(getChecklistRowSubtitle(tc03Initial, meterRisk), /2\.500 bis 4\.500 €/);

  // Non-photo missing Freetext item must say "Angabe fehlt", NOT "Foto fehlt"
  const missingText = tc04.items.find((i) => i.status === 'missing' && i.itemType === 'Freetext');
  assert.ok(missingText, 'expected non-photo missing item in TC-04 snapshot');
  assert.equal(isPhotoChecklistItem(missingText), false);
  assert.equal(getChecklistRowSubtitle(missingText), 'Angabe fehlt');
  assert.equal(getEmptyStageCopy(missingText).kind, 'field');

  // Photo missing item says "Foto fehlt"
  const missingPhoto = tc04.items.find((i) => i.status === 'missing' && i.itemType === 'Image');
  assert.ok(missingPhoto);
  assert.equal(isPhotoChecklistItem(missingPhoto), true);
  assert.equal(getChecklistRowSubtitle(missingPhoto), 'Foto fehlt');
  assert.equal(getEmptyStageCopy(missingPhoto).kind, 'photo');

  // Signature item clearly states manual signature requirement
  const sig = tc04.items.find((i) => i.itemType === 'Signature');
  assert.ok(sig);
  assert.equal(getChecklistRowSubtitle(sig), 'Unterschrift manuell erforderlich');
  assert.equal(getEmptyStageCopy(sig).kind, 'signature');

  // Open count matches actual non-filled items (and includes undecided risk items when risks passed)
  assert.equal(
    getAppointmentOpenCount(tc04.items, ['solar', 'heatpump']),
    tc04.items.filter((i) => i.status !== 'filled').length,
  );
  assert.ok(
    getAppointmentOpenCount(tc03.items, ['solar', 'heatpump'], tc03.risks) >
      getAppointmentOpenCount(tc03.items, ['solar', 'heatpump']),
  );

  // Filled image slots display clean German copy instead of raw .jpg filenames
  const filledImageItem = tc04.items.find(
    (i) => i.status === 'filled' && i.value.length === 1 && /\.jpe?g$/i.test(i.value[0]),
  );
  if (filledImageItem) {
    assert.equal(getChecklistRowSubtitle(filledImageItem), 'Foto vorhanden · öffnen');
  }
  const multiPhotoItem = tc04.items.find(
    (i) => i.status === 'filled' && i.value.length > 1 && i.value.every((v) => /\.jpe?g$/i.test(v)),
  );
  if (multiPhotoItem) {
    assert.equal(
      getChecklistRowSubtitle(multiPhotoItem),
      `${multiPhotoItem.value.length} Fotos vorhanden · öffnen`,
    );
  }

  // Conflict source resolution prefers the matching/live transcript quote over stale earlier segments
  const multiTranscriptItem = {
    ...tc04Initial,
    transcriptProposal: 'Biberschwanzziegel',
    evidenceIds: ['ev-live-seg-99', ...tc04Initial.evidenceIds],
  };
  const multiSources = resolveConflictSources(multiTranscriptItem, {
    ...tc04.evidenceMap,
    'ev-live-seg-99': {
      id: 'ev-live-seg-99',
      type: 'transcript',
      title: 'Live-Gespräch (00:46)',
      slotLabel: 'Ton 00:46',
      timestamp: '00:46',
      speaker: 'Kunde',
      excerpt: '„Auf dem Hauptdach liegen rote Biberschwanzziegel.“',
    },
  });
  assert.match(multiSources.transcriptSourceLabel, /00:46/);
  assert.match(multiSources.transcriptDetail ?? '', /Biberschwanzziegel/);
});

test('loadPipelineCaseForUi falls back honestly to bundled snapshot when /api fails and rejects unknown offline cases', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('connect ECONNREFUSED');
  }) as typeof fetch;

  try {
    const fallback = await loadPipelineCaseForUi({ testCaseId: 'TC-04-hot-water-conflict' });
    assert.equal(fallback.isSnapshot, true);
    assert.match(fallback.sourceLabel, /Snapshot/);
    assert.match(fallback.sourceLabel, /TC-04/);
    const photoEv = Object.values(fallback.evidenceMap).find((e) => e.type === 'photo');
    assert.ok(
      photoEv?.customImageUrl?.startsWith('/api/test-case-photo/TC-04-hot-water-conflict/'),
    );

    await assert.rejects(
      () => loadPipelineCaseForUi({ testCaseId: 'TC-02-asbestos-roof' }),
      /Kein Offline-Snapshot hinterlegt/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('conflict card details only show German context that the value does not already say', () => {
  // English raw output stays hidden.
  assert.equal(
    conflictDetailWorthShowing(
      'Freestanding cylindrical hot-water storage tank beside boiler',
      'Warmwasserspeicher',
    ),
    undefined,
  );
  assert.equal(
    conflictDetailWorthShowing('instantaneous water heater', 'Durchlauferhitzer'),
    undefined,
  );
  // A quote that only repeats the value adds nothing.
  assert.equal(conflictDetailWorthShowing('„Durchlauferhitzer“', 'Durchlauferhitzer'), undefined);
  // A real German quote with new context is kept verbatim.
  const quote = 'Für Warmwasser haben wir nur einen kleinen Durchlauferhitzer unter der Spüle.';
  assert.equal(conflictDetailWorthShowing(quote, 'Durchlauferhitzer'), quote);
  assert.equal(conflictDetailWorthShowing(undefined, 'Durchlauferhitzer'), undefined);
});

test('detail card keeps the status line short and hides generic filler, never demo markers or human notes', () => {
  const base: BrainstormChecklistItem = {
    id: 'hp_distance_neighbour',
    zoneId: 'aussen',
    scopes: ['heatpump'],
    itemType: 'Radio',
    label: 'Abstand des Wärmepumpen-Aufstellorts zum Nachbargebäude',
    shortValue: '<5 m',
    value: ['<5 m'],
    status: 'filled',
    evidenceIds: ['ev-photo', 'ev-audio'],
    note: 'Übereinstimmend durch Foto und Gespräch belegt.',
    humanEdited: false,
  };

  assert.equal(getDetailStatusEyebrow(base), 'Belegt');
  assert.equal(getDetailStatusEyebrow({ ...base, humanEdited: true }), 'Bestätigt');
  assert.equal(getDetailStatusEyebrow({ ...base, status: 'conflict' }), 'Widerspruch');
  assert.equal(getDetailStatusEyebrow(base, true), 'Wartet auf OK');
  assert.equal(
    getDetailStatusEyebrow({ ...base, status: 'missing', itemType: 'Image', evidenceIds: [] }),
    'Foto fehlt',
  );
  assert.equal(getDetailStatusEyebrow({ ...base, status: 'missing', evidenceIds: [] }), 'Offen');

  // Generic pipeline filler on an agreeing field is redundant with the evidence tabs.
  assert.equal(shouldShowDetailNote(base), false);
  assert.equal(
    shouldShowDetailNote({ ...base, note: '2 geprüfte Aufnahme(n) zugeordnet.' }),
    false,
  );
  assert.equal(
    shouldShowDetailNote({ ...base, note: 'Belegt durch wörtliches Zitat („unter fünf Meter“).' }),
    false,
  );

  // Honesty markers, real observations and human clarifications always stay visible.
  assert.equal(
    shouldShowDetailNote({
      ...base,
      note: 'Schematischer Beleg im Demofall ergänzt; keine echte Aufnahme ausgewertet.',
    }),
    true,
  );
  assert.equal(
    shouldShowDetailNote({ ...base, note: 'Hauswand des Nachbarn rund 4 m entfernt.' }),
    true,
  );
  assert.equal(shouldShowDetailNote({ ...base, humanEdited: true }), true);
  assert.equal(
    shouldShowDetailNote({ ...base, status: 'conflict', note: 'Widerspruch: Foto vs. Gespräch.' }),
    true,
  );
  assert.equal(shouldShowDetailNote({ ...base, status: 'missing', evidenceIds: [] }), false);
});

test('UI sanitizers strip filenames and English codes, format 0-min Euro ranges, and ignore 0-EUR baseline flags', () => {
  assert.equal(
    sanitizeUiPipelineNote(
      'Aufnahme (03_meter_cabinet_blurry.jpg) unscharf oder zu dunkel: Qualitätsprüfung fehlgeschlagen, bitte neu aufnehmen.',
    ),
    'Foto unscharf. Bitte neu aufnehmen.',
  );
  assert.equal(
    sanitizeUiPipelineNote(
      'Aufnahme (03_meter_cabinet_too_dark.jpg) unscharf oder zu dunkel: Qualitätsprüfung fehlgeschlagen, bitte neu aufnehmen.',
    ),
    'Foto zu dunkel. Bitte neu aufnehmen.',
  );
  assert.equal(
    sanitizeUiRiskTitle(
      'Fotoqualität unzureichend (03_meter_cabinet_blurry.jpg): keine Werte geraten',
    ),
    'Foto unscharf: Neuaufnahme nötig',
  );
  assert.equal(
    localizePhotoObservation('Qualitätsprüfung fehlgeschlagen (blurry)'),
    'Foto unscharf · bitte neu aufnehmen',
  );
  assert.equal(formatEurRange(0, 450), 'bis 450 €');
  assert.equal(CONNECTED_CASE_PRESETS.filter((p) => p.id.startsWith('TC-')).length, 9);

  const zeroRisk = {
    id: 'risk-baseline-ok',
    title: 'Standardinstallation',
    costMinEur: 0,
    costMaxEur: 0,
    normCode: 'VDE-AR-N 4100',
    explanation: 'Kein Zusatzaufwand.',
    severity: 'medium' as const,
  };
  const filledItem: BrainstormChecklistItem = {
    id: 'meter_cabinet_replacement',
    zoneId: 'keller',
    scopes: ['solar'],
    itemType: 'Radio',
    label: 'Muss der Zählerschrank ersetzt werden?',
    shortValue: 'Nein',
    value: ['Nein'],
    status: 'filled',
    evidenceIds: ['ev-1'],
    note: '',
    humanEdited: false,
  };
  assert.equal(getChecklistRowSubtitle(filledItem, zeroRisk), 'Nein');
  assert.equal(getAppointmentOpenCount([filledItem], ['solar'], [zeroRisk]), 0);
});

test('every demo visit and TC-01..TC-09 starts with >= 8 open (missing, empty) conversation questions without duplicating topics', async () => {
  const countOpenConversationItems = (items: BrainstormChecklistItem[]) =>
    items.filter(
      (i) =>
        i.status === 'missing' &&
        !isPhotoOnlyItem(i) &&
        !isSignatureItem(i) &&
        i.label.toLowerCase() !== 'photo quality check',
    );

  // 1. Local fallback demo visit (`buildInitialDemoItems`)
  const demoItems = buildInitialDemoItems();
  const demoOpenConv = countOpenConversationItems(demoItems);
  assert.ok(
    demoOpenConv.length >= 8,
    `demo visit should start with >= 8 missing conversation questions, got ${demoOpenConv.length}`,
  );
  for (const item of demoOpenConv) {
    assert.deepEqual(item.value, [], `open question ${item.id} must have empty value`);
    assert.equal(item.shortValue, '', `open question ${item.id} must have empty shortValue`);
  }
  assert.equal(getQuestionCardState(demoItems, 'all').kind, 'question');
  // Idempotent on restore: calling `withConversationQuestions` again returns the exact reference
  assert.equal(withConversationQuestions(demoItems), demoItems);
  // Heat distribution is already in INITIAL_ITEMS (`heat-distribution`), so never duplicated
  assert.equal(
    demoItems.some((i) => i.id === 'conv_heat_distribution'),
    false,
  );

  // 2. Bundled 62-item Reonic snapshots (TC-03 and TC-04)
  for (const [caseId, snap] of [
    ['TC-03-old-meter-cabinet', tc03Snapshot],
    ['TC-04-hot-water-conflict', tc04Snapshot],
  ] as const) {
    const mapped = adaptPipelineResultForUi(snap as unknown as SiteVisitPipelineResult, {
      testCaseId: caseId,
      isSnapshot: true,
    });
    const openConv = countOpenConversationItems(mapped.items);
    assert.ok(
      openConv.length >= 8,
      `${caseId} snapshot should have >= 8 missing conversation questions, got ${openConv.length}`,
    );
    for (const item of openConv) {
      assert.deepEqual(item.value, [], `${caseId} ${item.id} must not invent values`);
    }
    assert.equal(getQuestionCardState(mapped.items, 'all').kind, 'question');
    // Topics already present in Reonic's 62-item checklist are never duplicated
    for (const dupId of [
      'conv_birth_date',
      'conv_ownership',
      'conv_system_size',
      'conv_roof_pitch',
      'conv_energy_management',
      'conv_competing_offer',
    ]) {
      assert.equal(
        mapped.items.some((i) => i.id === dupId),
        false,
        `${caseId} must not duplicate ${dupId}`,
      );
    }
    // Unanswered Reonic birth-date fields start `missing` (open), not `needs_human`
    const birthItems = mapped.items.filter((i) => i.label === "Customer's date of birth");
    assert.ok(birthItems.length >= 1);
    for (const b of birthItems) {
      assert.equal(b.status, 'missing');
      assert.deepEqual(b.value, []);
    }
  }

  // 3. All 9 ground-truth test cases (TC-01..TC-09) through the deterministic pipeline
  const cases = loadGroundTruthTestCases();
  assert.equal(cases.length, 9);
  for (const tc of cases) {
    const result = await runSiteVisitPipeline({
      visitId: tc.id,
      schema: PV_HEATPUMP_SCHEMA,
      photos: tc.photos,
      transcript: tc.transcript,
    });
    const mapped = adaptPipelineResultForUi(result, { testCaseId: tc.id });
    const openConv = countOpenConversationItems(mapped.items);
    assert.ok(
      openConv.length >= 8,
      `${tc.id} should have >= 8 missing conversation questions, got ${openConv.length}`,
    );
    for (const item of openConv) {
      assert.deepEqual(item.value, [], `${tc.id} ${item.id} must have empty value`);
    }
    assert.equal(getQuestionCardState(mapped.items, 'all').kind, 'question');
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrainstormChecklistItem } from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  DEMO_SOURCE_LABEL,
  createLatestRequestGate,
  isDemoSourceLabel,
  mergeSyncedChecklist,
  pickPhotosWithinBudget,
  sourceLabelAfterSync,
} from '../src/components/ui-brainstorming/checklistSyncMerge.ts';

function item(
  overrides: Partial<BrainstormChecklistItem> & { id: string },
): BrainstormChecklistItem {
  return {
    zoneId: 'keller',
    scopes: ['heatpump'],
    label: overrides.id,
    shortValue: 'Angabe fehlt',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...overrides,
  };
}

function byId(items: BrainstormChecklistItem[], id: string): BrainstormChecklistItem {
  const found = items.find((i) => i.id === id);
  assert.ok(found, `item ${id} missing after merge`);
  return found;
}

test('a proven point of a test case never falls back to missing after a photo sync', () => {
  const current = [
    item({
      id: 'hot_water_supply',
      status: 'filled',
      shortValue: 'Durchlauferhitzer',
      value: ['Durchlauferhitzer'],
      evidenceIds: ['ev-photo-tc04-tank-hot_water_supply', 'ev-tr-s3-hot_water_supply'],
    }),
    item({ id: 'photo_meter_cabinet' }),
  ];
  // The server only saw the new photo of the meter cabinet.
  const incoming = [
    item({ id: 'hot_water_supply', status: 'missing' }),
    item({
      id: 'photo_meter_cabinet',
      status: 'filled',
      value: ['Zählerschrank fotografiert'],
      evidenceIds: ['ev-photo-upload-1-x-photo_meter_cabinet'],
    }),
  ];

  const merged = mergeSyncedChecklist(current, incoming);

  const hotWater = byId(merged, 'hot_water_supply');
  assert.equal(hotWater.status, 'filled');
  assert.deepEqual(hotWater.value, ['Durchlauferhitzer']);
  assert.deepEqual(hotWater.evidenceIds, current[0].evidenceIds);
  assert.equal(byId(merged, 'photo_meter_cabinet').status, 'filled');
});

test("the consultant's photo assignment stays on the chosen point", () => {
  const current = [
    item({
      id: 'photo_house_connection_box',
      status: 'filled',
      shortValue: 'Foto aufgenommen (lokal geprüft)',
      evidenceIds: ['ev-local-abc'],
    }),
    item({ id: 'photo_meter_cabinet' }),
  ];
  // Gemini put the same photo on another point and left the chosen one open.
  const incoming = [
    item({ id: 'photo_house_connection_box', status: 'missing' }),
    item({
      id: 'photo_meter_cabinet',
      status: 'filled',
      evidenceIds: ['ev-photo-upload-1-hak-photo_meter_cabinet'],
    }),
  ];

  const merged = mergeSyncedChecklist(current, incoming);
  const chosen = byId(merged, 'photo_house_connection_box');
  assert.equal(chosen.status, 'filled');
  assert.ok(chosen.evidenceIds.includes('ev-local-abc'));
});

test('a server finding on the chosen point keeps the local photo as first evidence', () => {
  const current = [
    item({ id: 'photo_house_connection_box', status: 'filled', evidenceIds: ['ev-local-abc'] }),
  ];
  const incoming = [
    item({
      id: 'photo_house_connection_box',
      status: 'needs_human',
      shortValue: 'Abdeckung geschlossen',
      evidenceIds: ['ev-photo-upload-1-hak-photo_house_connection_box'],
    }),
  ];

  const [merged] = mergeSyncedChecklist(current, incoming);
  assert.equal(merged.status, 'needs_human');
  assert.deepEqual(merged.evidenceIds, [
    'ev-local-abc',
    'ev-photo-upload-1-hak-photo_house_connection_box',
  ]);
});

test('human corrections stay protected and a new conflict on them shows as a note', () => {
  const current = [
    item({
      id: 'hot_water_supply',
      status: 'filled',
      value: ['Speicher 300 l'],
      shortValue: 'Speicher 300 l',
      note: 'Vom Berater bestätigt.',
      humanEdited: true,
      evidenceIds: ['ev-a'],
    }),
  ];
  const incoming = [
    item({
      id: 'hot_water_supply',
      status: 'conflict',
      value: ['Durchlauferhitzer', 'Speicher'],
      note: 'Foto zeigt Durchlauferhitzer',
      evidenceIds: ['ev-b'],
    }),
  ];

  const once = mergeSyncedChecklist(current, incoming);
  const [merged] = once;
  assert.equal(merged.status, 'filled');
  assert.equal(merged.humanEdited, true);
  assert.deepEqual(merged.value, ['Speicher 300 l']);
  assert.deepEqual(merged.evidenceIds, ['ev-a', 'ev-b']);
  assert.match(merged.note, /Hinweis aus Neu-Analyse: Foto zeigt Durchlauferhitzer/);

  // A second sync with the same conflict does not repeat the hint.
  const [again] = mergeSyncedChecklist(once, incoming);
  assert.equal(again.note.split('Hinweis aus Neu-Analyse').length - 1, 1);
});

test('an open conflict stays visible with both sources when the server no longer sees it', () => {
  const current = [
    item({
      id: 'hot_water_supply',
      status: 'conflict',
      value: ['Durchlauferhitzer', 'Speicher'],
      evidenceIds: ['ev-photo-tank', 'ev-tr-dhw'],
    }),
  ];
  const incoming = [
    item({
      id: 'hot_water_supply',
      status: 'filled',
      value: ['Durchlauferhitzer'],
      evidenceIds: ['ev-photo-tank'],
    }),
  ];

  const [merged] = mergeSyncedChecklist(current, incoming);
  assert.equal(merged.status, 'conflict');
  assert.deepEqual(merged.evidenceIds, ['ev-photo-tank', 'ev-tr-dhw']);
});

test('a new conflict from the server is shown and keeps the earlier evidence', () => {
  const current = [item({ id: 'hot_water_supply', status: 'filled', evidenceIds: ['ev-tr-dhw'] })];
  const incoming = [
    item({ id: 'hot_water_supply', status: 'conflict', evidenceIds: ['ev-photo-new'] }),
  ];

  const [merged] = mergeSyncedChecklist(current, incoming);
  assert.equal(merged.status, 'conflict');
  assert.deepEqual(merged.evidenceIds, ['ev-tr-dhw', 'ev-photo-new']);
});

test('local points unknown to the server and pending audio markers are kept', () => {
  const current = [
    item({ id: 'local_only', status: 'filled', evidenceIds: ['ev-local-1'] }),
    item({
      id: 'roof_pitch',
      pendingAudioEvidenceState: 'pending',
      pendingAudioEvidenceAtSeconds: 42,
      shortValue: 'Im Gespräch geklärt · Beleg folgt',
    }),
  ];
  const incoming = [item({ id: 'roof_pitch', status: 'missing' })];

  const merged = mergeSyncedChecklist(current, incoming);
  assert.equal(merged.length, 2);
  assert.equal(byId(merged, 'local_only').status, 'filled');
  assert.equal(byId(merged, 'roof_pitch').pendingAudioEvidenceState, 'pending');
  assert.equal(byId(merged, 'roof_pitch').pendingAudioEvidenceAtSeconds, 42);
});

test('demo ids match schema ids once, without duplicating the local point', () => {
  const current = [
    item({ id: 'meter-cabinet', status: 'needs_human', evidenceIds: ['ev-photo-cabinet'] }),
  ];
  const incoming = [
    item({ id: 'meter_cabinet_replacement', status: 'missing' }),
    item({ id: 'photo_meter_cabinet', status: 'missing' }),
  ];

  const merged = mergeSyncedChecklist(current, incoming);
  assert.equal(merged.filter((i) => i.id === 'meter-cabinet').length, 1);
  assert.equal(byId(merged, 'meter-cabinet').status, 'needs_human');
  assert.equal(merged.length, 2);
});

test('the demo label is recognised and survives a sync', () => {
  assert.equal(isDemoSourceLabel(DEMO_SOURCE_LABEL), true);
  assert.equal(isDemoSourceLabel('Live · TC-04'), false);
  assert.equal(
    sourceLabelAfterSync(DEMO_SOURCE_LABEL, 'Live-Analyse (live-gemini)'),
    DEMO_SOURCE_LABEL,
  );
  assert.equal(
    sourceLabelAfterSync('Live · TC-04', 'Live-Analyse (live-gemini)'),
    'Live-Analyse (live-gemini)',
  );
});

test('a late answer of an older analyze request is dropped', async () => {
  const gate = createLatestRequestGate();
  const applied: string[] = [];
  const run = async (name: string, delayMs: number) => {
    const req = gate.begin();
    await new Promise((r) => setTimeout(r, delayMs));
    if (req.isLatest()) applied.push(name);
  };

  // Video import starts first but answers last; the photo sync started after it.
  await Promise.all([run('video', 30), run('photo', 5)]);
  assert.deepEqual(applied, ['photo']);

  const req = gate.begin();
  gate.invalidate();
  assert.equal(req.isLatest(), false);
});

test('only the newest photos that fit the request size are sent', () => {
  const photos = [
    { id: 'new', base64Data: 'a'.repeat(6) },
    { id: 'huge', base64Data: 'b'.repeat(20) },
    { id: 'mid', base64Data: 'c'.repeat(3) },
    { id: 'old', base64Data: 'd'.repeat(3) },
  ];
  assert.deepEqual(
    pickPhotosWithinBudget(photos, 18, 10).map((p) => p.id),
    ['new', 'mid'],
  );
  assert.deepEqual(
    pickPhotosWithinBudget(photos, 1, 100).map((p) => p.id),
    ['new'],
  );
});

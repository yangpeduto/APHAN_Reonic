import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOB_REF_PREFIX,
  VISIT_STATE_SCHEMA_VERSION,
  collectBlobUrlsFromSnapshot,
  deserializeVisitSnapshot,
  formatStorageErrorMessage,
  isUntouchedOfflineSnapshot,
  serializeVisitSnapshot,
  type PerAppointmentVisitSnapshot,
  type PersistedLocalCapture,
  type StudioVisitSnapshot,
} from '../src/components/ui-brainstorming/visitStateStore.ts';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import type { FieldAppointment } from '../src/components/ui-brainstorming/AppointmentsHome.tsx';

function makeAppointment(id: string, name: string): FieldAppointment {
  return {
    id,
    time: '10:30',
    customerName: name,
    address: 'Lindenstraße 12',
    visitReason: 'Bestandsaufnahme · 3 offen',
    scopes: ['solar', 'heatpump'],
  };
}

function makeItem(
  id: string,
  overrides: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    label: 'Hausanschlusskasten',
    shortValue: 'Foto aufgenommen',
    value: ['HAK fotografiert'],
    status: 'filled',
    evidenceIds: [],
    note: 'Vor-Ort-Foto geprüft.',
    humanEdited: false,
    ...overrides,
  };
}

function makeCapture(
  id: string,
  name: string,
  url: string,
  bytes = 'img-bytes',
): PersistedLocalCapture {
  const file = new File([bytes], name, { type: 'image/jpeg', lastModified: 1_732_800_000_000 });
  return {
    id,
    name,
    file,
    url,
    targetItemId: 'hak-photo',
    report: {
      status: 'good',
      issues: [],
      summary: 'Technisch gut lesbar',
      guidance: 'Lokale Bildprüfung bestanden.',
      metrics: { width: 800, height: 600, brightness: 135, sharpness: 240, glareRatio: 0.01 },
    },
  };
}

function makeSampleSnapshot(): StudioVisitSnapshot {
  const berger = makeAppointment('appt-berger', 'Frau Berger');
  const capBerger = makeCapture(
    'cap-1',
    'hak.jpg',
    'blob:http://127.0.0.1:5182/old-berger-1',
    'berger-jpeg',
  );
  const capWeber = makeCapture(
    'cap-2',
    'roof.jpg',
    'blob:http://127.0.0.1:5182/old-weber-2',
    'weber-jpeg',
  );

  const bergerEvidence: Record<string, BrainstormEvidence> = {
    'ev-local-cap-1': {
      id: 'ev-local-cap-1',
      type: 'photo',
      title: 'Vor-Ort-Foto · Hausanschlusskasten',
      slotLabel: 'Kamera · Lokal',
      customImageUrl: capBerger.url,
      boxLabel: 'HAK · scharf',
      boxTone: 'ok',
    },
    'ev-pipe-cap-1': {
      id: 'ev-pipe-cap-1',
      type: 'photo',
      title: 'Pipeline-Foto · HAK',
      slotLabel: 'Foto 01',
      customImageUrl: capBerger.url,
    },
    'ev-video-frame': {
      id: 'ev-video-frame',
      type: 'photo',
      title: 'Video-Frame',
      slotLabel: 'Video 00:05',
      customImageUrl: 'data:image/jpeg;base64,AAAA',
    },
    'ev-server-case': {
      id: 'ev-server-case',
      type: 'photo',
      title: 'Testfall-Foto',
      slotLabel: 'Server',
      customImageUrl: '/api/test-cases/TC-03/photo/meter.jpg',
    },
    'ev-dangling-blob': {
      id: 'ev-dangling-blob',
      type: 'photo',
      title: 'Verwaister Blob',
      slotLabel: 'Alt',
      customImageUrl: 'blob:http://127.0.0.1:5182/missing-forever',
    },
  };

  const weberVisit: PerAppointmentVisitSnapshot = {
    items: [
      makeItem('roof-main', { zoneId: 'dach', scopes: ['solar'], evidenceIds: ['ev-local-cap-2'] }),
    ],
    evidenceMap: {
      'ev-local-cap-2': {
        id: 'ev-local-cap-2',
        type: 'photo',
        title: 'Dachfoto Weber',
        slotLabel: 'Kamera · Lokal',
        customImageUrl: capWeber.url,
      },
    },
    risks: [],
    voiceNotes: [
      {
        id: 'vn-weber-1',
        speaker: 'homeowner',
        startSeconds: 8,
        timestamp: '00:08',
        text: 'Das Dach hat Biberschwanzziegel.',
      },
    ],
    localCaptures: [capWeber],
    autoDetectedScopes: ['solar'],
    dataSourceLabel: 'Live-Sprachanalyse',
  };

  return {
    screenView: 'visit',
    selectedDayId: 'sa-28',
    activeAppointment: berger,
    items: [
      makeItem('hak-photo', { evidenceIds: ['ev-local-cap-1', 'ev-pipe-cap-1'] }),
      makeItem('heat-distribution', {
        zoneId: 'wohnraum',
        label: 'Wärmeverteilung',
        shortValue: 'Fußbodenheizung',
        value: ['Fußbodenheizung'],
        humanEdited: true,
      }),
    ],
    evidenceMap: bergerEvidence,
    risks: [
      {
        id: 'risk-1',
        relatedItemId: 'hak-photo',
        severity: 'high',
        title: 'Zählerschrank prüfen',
        explanation: 'Alte Sicherungen',
        costMinEur: 1500,
        costMaxEur: 3500,
        normCode: 'VDE-AR-N 4100',
        normSnippet: 'SLS nachrüsten',
      },
    ],
    voiceNotes: [
      {
        id: 'vn-1',
        speaker: 'homeowner',
        startSeconds: 12,
        timestamp: '00:12',
        text: 'Im Erdgeschoss liegt Fußbodenheizung.',
      },
    ],
    localCaptures: [capBerger],
    pendingAnswers: [
      {
        visitId: 'appt-berger',
        itemId: 'roof-main',
        question: 'Dacheindeckung Hauptdach',
        answer: 'Biberschwanzziegel',
        proposedValue: 'Biberschwanzziegel',
        quote: 'rote Biberschwanzziegel',
        speakerLabel: 'Kunde',
        timestamp: '00:46',
        evidenceId: 'ev-turn-roof',
      },
    ],
    askAgainItemId: 'outdoor-location',
    autoDetectedScopes: ['heatpump'],
    dataSourceLabel: 'Live-Sprachanalyse (Gemini)',
    completedAppointmentIds: ['appt-weber'],
    selectedItemId: 'hak-photo',
    activeEvidenceId: 'ev-local-cap-1',
    visitStates: {
      'appt-weber': weberVisit,
    },
  };
}

test('visit persistence serializes all appointments, stores Blobs once, and rewrites every blob: URL on restore', async () => {
  const input = makeSampleSnapshot();
  const bundle = serializeVisitSnapshot(input);

  assert.equal(bundle.record.schemaVersion, VISIT_STATE_SCHEMA_VERSION);
  assert.deepEqual(Object.keys(bundle.blobs).sort(), ['cap-1', 'cap-2']);
  assert.equal(
    bundle.record.data.visitStates['appt-berger'].evidenceMap['ev-local-cap-1'].customImageUrl,
    `${BLOB_REF_PREFIX}cap-1`,
  );
  assert.equal(
    bundle.record.data.visitStates['appt-berger'].evidenceMap['ev-pipe-cap-1'].customImageUrl,
    `${BLOB_REF_PREFIX}cap-1`,
  );
  assert.equal(
    bundle.record.data.visitStates['appt-weber'].evidenceMap['ev-local-cap-2'].customImageUrl,
    `${BLOB_REF_PREFIX}cap-2`,
  );
  assert.equal(
    bundle.record.data.visitStates['appt-berger'].evidenceMap['ev-video-frame'].customImageUrl,
    'data:image/jpeg;base64,AAAA',
  );
  assert.equal(
    bundle.record.data.visitStates['appt-berger'].evidenceMap['ev-server-case'].customImageUrl,
    '/api/test-cases/TC-03/photo/meter.jpg',
  );
  assert.equal(
    bundle.record.data.visitStates['appt-berger'].evidenceMap['ev-dangling-blob'].customImageUrl,
    undefined,
    'unresolvable blob: URL must be stripped rather than kept dead',
  );

  // Round-trip through JSON for metadata (simulating browser reload boundary) while keeping Blobs intact.
  const clonedRecord = JSON.parse(JSON.stringify(bundle.record));
  let counter = 0;
  const restored = deserializeVisitSnapshot(clonedRecord, bundle.blobs, {
    createObjectURL: () => `blob:restored/${++counter}`,
  });

  assert.ok(restored);
  assert.equal(restored.createdObjectUrls.length, 2);

  const snap = restored.snapshot;
  assert.equal(snap.screenView, 'visit');
  assert.equal(snap.activeAppointment.id, 'appt-berger');
  assert.deepEqual(snap.completedAppointmentIds, ['appt-weber']);
  assert.equal(snap.askAgainItemId, 'outdoor-location');
  assert.equal(snap.pendingAnswers.length, 1);
  assert.equal(snap.pendingAnswers[0].answer, 'Biberschwanzziegel');

  // Active appointment capture & both evidence entries share the exact same fresh URL.
  const bergerFreshUrl = snap.localCaptures[0].url;
  assert.match(bergerFreshUrl, /^blob:restored\//);
  assert.notEqual(bergerFreshUrl, input.localCaptures[0].url);
  assert.equal(snap.evidenceMap['ev-local-cap-1'].customImageUrl, bergerFreshUrl);
  assert.equal(snap.evidenceMap['ev-pipe-cap-1'].customImageUrl, bergerFreshUrl);
  assert.equal(await snap.localCaptures[0].file.text(), 'berger-jpeg');

  // Non-blob URLs survive verbatim; dangling blob URL remains stripped.
  assert.equal(snap.evidenceMap['ev-video-frame'].customImageUrl, 'data:image/jpeg;base64,AAAA');
  assert.equal(
    snap.evidenceMap['ev-server-case'].customImageUrl,
    '/api/test-cases/TC-03/photo/meter.jpg',
  );
  assert.equal(snap.evidenceMap['ev-dangling-blob'].customImageUrl, undefined);

  // Inactive appointment in visitStates also gets its own fresh URL and preserved voice notes.
  const weberRestored = snap.visitStates['appt-weber'];
  assert.ok(weberRestored);
  const weberFreshUrl = weberRestored.localCaptures[0].url;
  assert.match(weberFreshUrl, /^blob:restored\//);
  assert.notEqual(weberFreshUrl, bergerFreshUrl);
  assert.equal(weberRestored.evidenceMap['ev-local-cap-2'].customImageUrl, weberFreshUrl);
  assert.equal(await weberRestored.localCaptures[0].file.text(), 'weber-jpeg');
  assert.equal(weberRestored.voiceNotes[0].text, 'Das Dach hat Biberschwanzziegel.');

  // Active appointment entry in visitStates shares the same hydrated objects/URLs (no duplicate URL).
  assert.equal(snap.visitStates['appt-berger'].localCaptures[0].url, bergerFreshUrl);

  // collectBlobUrlsFromSnapshot finds all fresh blob: URLs for cleanup on unmount/reset.
  const collected = collectBlobUrlsFromSnapshot(snap).sort();
  assert.deepEqual(collected, [bergerFreshUrl, weberFreshUrl].sort());
});

test('visit persistence safely rejects incompatible schema versions and corrupt records', () => {
  const validBundle = serializeVisitSnapshot(makeSampleSnapshot());

  // Incompatible schema versions
  assert.equal(
    deserializeVisitSnapshot({ ...validBundle.record, schemaVersion: 999 }, validBundle.blobs),
    null,
  );
  assert.equal(
    deserializeVisitSnapshot({ ...validBundle.record, schemaVersion: 0 }, validBundle.blobs),
    null,
  );
  assert.equal(
    deserializeVisitSnapshot({ data: validBundle.record.data }, validBundle.blobs),
    null,
  );

  // Corrupt roots
  assert.equal(deserializeVisitSnapshot(null, validBundle.blobs), null);
  assert.equal(deserializeVisitSnapshot('corrupt', validBundle.blobs), null);
  assert.equal(deserializeVisitSnapshot([], validBundle.blobs), null);

  // Invalid screenView
  assert.equal(
    deserializeVisitSnapshot(
      {
        ...validBundle.record,
        data: { ...validBundle.record.data, screenView: 'unknown-screen' },
      },
      validBundle.blobs,
    ),
    null,
  );

  // Missing active appointment in visitStates
  assert.equal(
    deserializeVisitSnapshot(
      {
        ...validBundle.record,
        data: { ...validBundle.record.data, visitStates: {} },
      },
      validBundle.blobs,
    ),
    null,
  );

  // Corrupt item inside visitStates
  assert.equal(
    deserializeVisitSnapshot(
      {
        ...validBundle.record,
        data: {
          ...validBundle.record.data,
          visitStates: {
            'appt-berger': {
              ...validBundle.record.data.visitStates['appt-berger'],
              items: [{ id: 'broken-item', status: 'not-a-real-status' }],
            },
          },
        },
      },
      validBundle.blobs,
    ),
    null,
  );
});

test('visit persistence handles missing photo Blobs gracefully without broken blob: URLs', () => {
  const bundle = serializeVisitSnapshot(makeSampleSnapshot());
  let counter = 0;

  // Simulate partial blob loss (cap-1 missing from blob store, cap-2 present)
  const partialBlobs = { 'cap-2': bundle.blobs['cap-2'] };
  const restored = deserializeVisitSnapshot(bundle.record, partialBlobs, {
    createObjectURL: () => `blob:restored/${++counter}`,
  });

  assert.ok(restored);
  assert.equal(restored.snapshot.localCaptures.length, 0);
  assert.equal(restored.snapshot.evidenceMap['ev-local-cap-1'].customImageUrl, undefined);
  assert.equal(restored.snapshot.evidenceMap['ev-pipe-cap-1'].customImageUrl, undefined);
  assert.equal(
    restored.snapshot.visitStates['appt-weber'].evidenceMap['ev-local-cap-2'].customImageUrl,
    'blob:restored/1',
  );
});

test('visit persistence preserves extra plain fields added by merged branches and formats quota errors', () => {
  const extended = {
    ...makeSampleSnapshot(),
    recordingConsent: { granted: true, confirmedAt: '2026-11-28T20:00:00Z' },
    loadedCaseId: 'TC-04-hot-water-conflict',
  } as StudioVisitSnapshot & {
    recordingConsent: { granted: boolean; confirmedAt: string };
    loadedCaseId: string;
  };

  const bundle = serializeVisitSnapshot(extended);
  let counter = 0;
  const restored = deserializeVisitSnapshot(
    JSON.parse(JSON.stringify(bundle.record)),
    bundle.blobs,
    { createObjectURL: () => `blob:restored/${++counter}` },
  );

  assert.ok(restored);
  const restoredExt = restored.snapshot as StudioVisitSnapshot & {
    recordingConsent?: { granted: boolean; confirmedAt: string };
    loadedCaseId?: string;
  };
  assert.deepEqual(restoredExt.recordingConsent, {
    granted: true,
    confirmedAt: '2026-11-28T20:00:00Z',
  });
  assert.equal(restoredExt.loadedCaseId, 'TC-04-hot-water-conflict');

  const quotaErr = Object.assign(new Error('Storage full'), { name: 'QuotaExceededError' });
  assert.match(
    formatStorageErrorMessage(quotaErr),
    /Lokales Speichern fehlgeschlagen.*Gerätespeicher voll/,
  );
  assert.match(
    formatStorageErrorMessage(new Error('IDB blocked')),
    /Lokales Speichern fehlgeschlagen/,
  );
});
test('persistence: a hand-drawn signature survives serialize and restore', () => {
  const signatureDataUrl = `data:image/png;base64,${'iVBORw0KGgo'.repeat(12)}`;
  const snapshot = makeSampleSnapshot();
  snapshot.items = [
    ...snapshot.items,
    makeItem('visit_signature', {
      zoneId: 'wohnraum',
      label: 'Unterschrift Begehungsprotokoll',
      itemType: 'Signature',
      value: ['Eigenhändig unterschrieben'],
      humanEdited: true,
      signatureDataUrl,
      signedAt: '2026-11-29T13:35:00.000Z',
    }),
  ];
  const bundle = serializeVisitSnapshot(snapshot);
  const restored = deserializeVisitSnapshot(structuredClone(bundle.record), bundle.blobs, {
    createObjectURL: () => 'blob:restored/1',
  });

  assert.ok(restored);
  const signature = restored.snapshot.items.find((i) => i.id === 'visit_signature');
  assert.equal(signature?.signatureDataUrl, signatureDataUrl);
  assert.equal(signature?.signedAt, '2026-11-29T13:35:00.000Z');
  assert.equal(signature?.humanEdited, true);
});

test('visit persistence preserves pendingAudioEvidenceAtSeconds and pendingAudioEvidenceState across reloads', () => {
  const snapshot = makeSampleSnapshot();
  snapshot.items = [
    ...snapshot.items,
    makeItem('hot-water', {
      status: 'missing',
      value: [],
      shortValue: 'Im Gespräch geklärt · Beleg folgt',
      pendingAudioEvidenceAtSeconds: 42,
      pendingAudioEvidenceState: 'pending',
    }),
  ];
  const bundle = serializeVisitSnapshot(snapshot);
  const restored = deserializeVisitSnapshot(
    JSON.parse(JSON.stringify(bundle.record)),
    bundle.blobs,
    { createObjectURL: () => 'blob:restored/1' },
  );

  assert.ok(restored);
  const hw = restored.snapshot.items.find((i) => i.id === 'hot-water');
  assert.ok(hw);
  assert.equal(hw.status, 'missing');
  assert.deepEqual(hw.value, []);
  assert.equal(hw.pendingAudioEvidenceAtSeconds, 42);
  assert.equal(hw.pendingAudioEvidenceState, 'pending');
});

test('untouched offline snapshot is re-analysable, human work never is', () => {
  const base = {
    dataSourceLabel: 'Snapshot · TC-04 (Offline)',
    items: [{ humanEdited: false }, { humanEdited: false }],
    voiceNotes: [],
    localCaptures: [],
  };
  assert.equal(isUntouchedOfflineSnapshot(base), true);
  // Live results are never replaced.
  assert.equal(isUntouchedOfflineSnapshot({ ...base, dataSourceLabel: 'Live · TC-04' }), false);
  // Any human trace keeps the stored visit.
  assert.equal(
    isUntouchedOfflineSnapshot({ ...base, items: [{ humanEdited: true }, { humanEdited: false }] }),
    false,
  );
  assert.equal(isUntouchedOfflineSnapshot({ ...base, voiceNotes: [{}] }), false);
  assert.equal(isUntouchedOfflineSnapshot({ ...base, localCaptures: [{}] }), false);
  assert.equal(isUntouchedOfflineSnapshot({ ...base, pendingVideos: [{}] }), false);
  assert.equal(isUntouchedOfflineSnapshot({ ...base, pendingUploadCaptureIds: ['c1'] }), false);
});

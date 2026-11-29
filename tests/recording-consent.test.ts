import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  CONSENT_SUMMARY_LINES,
  CONSENT_TEXT,
  CONSENT_TEXT_VERSION,
  applySignedConsent,
  areConsentDraftsComplete,
  buildSignedConsentRecord,
  canRecordConversation,
  canStartRecording,
  chooseSoloNotes,
  clearVisitVoiceData,
  decideRecordingStart,
  hashConsentText,
  sanitizeRecordingConsents,
  withdrawRecordingConsent,
  type ConsentSignerDraft,
  type RecordingConsent,
} from '../src/components/ui-brainstorming/recordingConsent.ts';
import {
  enqueueVoiceChunk,
  listPendingVoiceChunks,
  removeVoiceChunksForVisit,
} from '../src/components/ui-brainstorming/voiceChunkStore.ts';
import {
  deserializeVisitSnapshot,
  serializeVisitSnapshot,
  type StudioVisitSnapshot,
} from '../src/components/ui-brainstorming/visitStateStore.ts';
import {
  buildHandoverSummaryText,
  buildVisitHandover,
} from '../src/components/ui-brainstorming/visitHandover.ts';

const PNG = `data:image/png;base64,${'iVBORw0KGgo'.repeat(12)}`;
const NOW = new Date('2026-11-29T13:02:00.000Z');

function signed(name: string): ConsentSignerDraft {
  return {
    name,
    signature: { dataUrl: PNG, humanStrokeCount: 3, signedAt: NOW.toISOString() },
  };
}

function validConsent(): RecordingConsent {
  const record = buildSignedConsentRecord([signed('Anna Weber')], NOW);
  assert.ok(record);
  return applySignedConsent(record);
}

test('consent text: at most five short summary lines, no dashes, version tied to the wording', () => {
  assert.ok(CONSENT_SUMMARY_LINES.length <= 5);
  assert.doesNotMatch(CONSENT_TEXT, /[—–]/);
  assert.ok(CONSENT_TEXT_VERSION.endsWith(hashConsentText(CONSENT_TEXT)));
  assert.notEqual(hashConsentText(CONSENT_TEXT), hashConsentText(`${CONSENT_TEXT} `));
});

test('a consent counts only when every listed person signed by hand', () => {
  assert.equal(areConsentDraftsComplete([]), false);
  assert.equal(areConsentDraftsComplete([{ name: 'Anna Weber', signature: null }]), false);
  // A dot or an untrusted event never produces strokes; zero strokes is not a signature.
  assert.equal(
    areConsentDraftsComplete([
      {
        name: 'Anna Weber',
        signature: { dataUrl: PNG, humanStrokeCount: 0, signedAt: NOW.toISOString() },
      },
    ]),
    false,
  );
  assert.equal(
    areConsentDraftsComplete([
      {
        name: 'Anna Weber',
        signature: {
          dataUrl: 'data:image/png;base64,AA',
          humanStrokeCount: 2,
          signedAt: NOW.toISOString(),
        },
      },
    ]),
    false,
  );
  assert.equal(areConsentDraftsComplete([{ ...signed('Anna Weber'), name: ' ' }]), false);
  // Two persons: the second one has not signed yet.
  assert.equal(
    areConsentDraftsComplete([signed('Anna Weber'), { name: 'Jonas Weber', signature: null }]),
    false,
  );
  assert.equal(
    buildSignedConsentRecord([signed('Anna Weber'), { name: 'Jonas', signature: null }]),
    null,
  );

  const both = buildSignedConsentRecord([signed('Anna Weber'), signed('Jonas Weber')], NOW);
  assert.ok(both);
  assert.equal(both.signers.length, 2);
  assert.equal(both.textVersion, CONSENT_TEXT_VERSION);
  assert.equal(both.text, CONSENT_TEXT);
  assert.equal(both.signedAt, NOW.toISOString());
});

test('conversation recording is blocked without a valid consent', () => {
  assert.equal(canStartRecording(undefined), false);
  assert.equal(decideRecordingStart(undefined, { soloChosenThisOpening: false }), 'ask_consent');

  // Old snapshots only stored "Kunde ist einverstanden" without a signature.
  const legacy: RecordingConsent = { mode: 'conversation', decidedAt: NOW.toISOString() };
  assert.equal(canStartRecording(legacy), false);
  assert.equal(decideRecordingStart(legacy, { soloChosenThisOpening: true }), 'ask_consent');

  const consent = validConsent();
  assert.equal(canStartRecording(consent), true);
  assert.equal(decideRecordingStart(consent, { soloChosenThisOpening: false }), 'start');

  // Changed wording: the old signature no longer covers it.
  assert.equal(canRecordConversation(consent, 'einwilligung-v2-other'), false);

  const withdrawn = withdrawRecordingConsent(consent, new Date('2026-11-29T13:20:00Z'));
  assert.equal(withdrawn.signed?.withdrawnAt, '2026-11-29T13:20:00.000Z');
  assert.equal(canStartRecording(withdrawn), false);
  assert.equal(decideRecordingStart(withdrawn, { soloChosenThisOpening: true }), 'ask_consent');
});

test('own notes need no customer signature and keep an earlier withdrawal as proof', () => {
  const withdrawn = withdrawRecordingConsent(validConsent(), NOW);
  const solo = chooseSoloNotes(withdrawn, NOW);
  assert.equal(solo.mode, 'solo_notes');
  assert.equal(canStartRecording(solo), true);
  assert.equal(canRecordConversation(solo), false);
  assert.equal(solo.signed?.withdrawnAt, NOW.toISOString());
  assert.equal(decideRecordingStart(solo, { soloChosenThisOpening: false }), 'ask_consent');
  assert.equal(decideRecordingStart(solo, { soloChosenThisOpening: true }), 'start');
});

test('withdrawal deletes the buffered, unprocessed audio of that visit only', async () => {
  const base = {
    createdAt: NOW.toISOString(),
    startSeconds: 0,
    durationMs: 900,
    mimeType: 'audio/wav',
    wavBlob: new Blob(['x']),
  };
  await enqueueVoiceChunk({ ...base, id: 'w1', visitId: 'visit-a', seq: 1 });
  await enqueueVoiceChunk({ ...base, id: 'w2', visitId: 'visit-a', seq: 2 });
  await enqueueVoiceChunk({ ...base, id: 'k1', visitId: 'visit-b', seq: 1 });

  assert.equal(await removeVoiceChunksForVisit('visit-a'), 2);
  assert.deepEqual(await listPendingVoiceChunks('visit-a'), []);
  assert.deepEqual(
    (await listPendingVoiceChunks('visit-b')).map((c) => c.id),
    ['k1'],
  );
  await removeVoiceChunksForVisit('visit-b');
});

test('"Aufnahme und Mitschrift löschen" removes voice evidence, keeps manual values and photos', () => {
  const evidenceMap: Record<string, BrainstormEvidence> = {
    'ev-audio': {
      id: 'ev-audio',
      type: 'transcript',
      title: 'Gespräch',
      slotLabel: 'Heizung',
      excerpt: 'Gas, Baujahr 2004',
    },
    'ev-audio-2': {
      id: 'ev-audio-2',
      type: 'transcript',
      title: 'Gespräch',
      slotLabel: 'Personen',
      excerpt: 'vier Personen',
    },
    'ev-photo': { id: 'ev-photo', type: 'photo', title: 'Typenschild', slotLabel: 'Heizung' },
  };
  const base = {
    zoneId: 'keller' as const,
    scopes: ['heatpump' as const],
    note: '',
    shortValue: 'x',
  };
  const items: BrainstormChecklistItem[] = [
    {
      ...base,
      id: 'heating',
      label: 'Heizung',
      status: 'filled',
      value: ['Gas'],
      evidenceIds: ['ev-audio'],
      humanEdited: false,
    },
    {
      ...base,
      id: 'persons',
      label: 'Personen',
      status: 'filled',
      value: ['4'],
      evidenceIds: ['ev-audio-2'],
      humanEdited: true,
    },
    {
      ...base,
      id: 'plate',
      label: 'Typenschild',
      status: 'filled',
      value: ['Vaillant'],
      evidenceIds: ['ev-photo'],
      humanEdited: false,
    },
    {
      ...base,
      id: 'dhw',
      label: 'Warmwasser',
      status: 'missing',
      value: [],
      evidenceIds: [],
      humanEdited: false,
      pendingAudioEvidenceState: 'pending',
      pendingAudioEvidenceAtSeconds: 12,
    },
  ];
  const pendingAnswers = [
    { visitId: 'visit-a', itemId: 'dhw' },
    { visitId: 'visit-b', itemId: 'dhw' },
  ];
  const result = clearVisitVoiceData('visit-a', {
    items,
    evidenceMap,
    voiceNotes: [{ id: 's1', speaker: 'homeowner', text: 'Gas' } as never],
    pendingAnswers,
  });

  assert.deepEqual(Object.keys(result.evidenceMap), ['ev-photo']);
  assert.deepEqual(result.voiceNotes, []);
  assert.deepEqual(result.pendingAnswers, [{ visitId: 'visit-b', itemId: 'dhw' }]);
  const byId = new Map(result.items.map((i) => [i.id, i]));
  assert.equal(byId.get('heating')?.status, 'missing');
  assert.deepEqual(byId.get('heating')?.value, []);
  assert.equal(byId.get('persons')?.status, 'filled');
  assert.deepEqual(byId.get('persons')?.value, ['4']);
  assert.deepEqual(byId.get('persons')?.evidenceIds, []);
  assert.equal(byId.get('plate'), items[2]);
  assert.equal(byId.get('dhw')?.pendingAudioEvidenceState, undefined);
  assert.equal(byId.get('dhw')?.status, 'missing');
});

test('signed consent survives the offline snapshot round trip and reaches the handover', () => {
  const consent = withdrawRecordingConsent(
    applySignedConsent(
      buildSignedConsentRecord([signed('Anna Weber'), signed('Jonas Weber')], NOW)!,
    ),
    new Date('2026-11-29T13:20:00Z'),
  );
  const appointment = {
    id: 'appt-weber',
    time: '14:00',
    customerName: 'Anna Weber',
    address: 'Lindenweg 4',
    visitReason: 'PV',
    scopes: ['solar'],
  };
  const snapshot = {
    screenView: 'visit',
    selectedDayId: 'mon',
    activeAppointment: appointment,
    items: [
      {
        id: 'heating',
        zoneId: 'keller',
        scopes: ['solar'],
        label: 'Heizung',
        shortValue: '',
        value: [],
        status: 'missing',
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
    ],
    evidenceMap: {},
    risks: [],
    voiceNotes: [],
    localCaptures: [],
    pendingAnswers: [],
    askAgainItemId: null,
    autoDetectedScopes: [],
    dataSourceLabel: 'Beispielfall',
    completedAppointmentIds: [],
    selectedItemId: '',
    activeEvidenceId: '',
    visitStates: {},
    recordingConsents: { 'appt-weber': consent },
  } as unknown as StudioVisitSnapshot;

  const bundle = serializeVisitSnapshot(snapshot);
  const restored = deserializeVisitSnapshot(
    JSON.parse(JSON.stringify(bundle.record)),
    bundle.blobs,
    {
      createObjectURL: () => 'blob:x',
    },
  );
  assert.ok(restored);
  const restoredConsents = sanitizeRecordingConsents(restored.snapshot.recordingConsents);
  assert.deepEqual(restoredConsents['appt-weber'], consent);
  assert.equal(restoredConsents['appt-weber'].signed?.signers[1].signatureDataUrl, PNG);

  const doc = buildVisitHandover({
    visit: { ...appointment, scopes: ['solar'], recordingConsent: restoredConsents['appt-weber'] },
    sourceLabel: 'Beispielfall',
    generatedAt: NOW.toISOString(),
    items: [
      {
        id: 'heating',
        zoneId: 'keller',
        scopes: ['solar'],
        label: 'Heizung',
        shortValue: 'Gas',
        value: ['Gas'],
        status: 'filled',
        evidenceIds: ['ev-audio'],
        note: '',
        humanEdited: false,
      },
    ],
    evidenceMap: {
      'ev-audio': {
        id: 'ev-audio',
        type: 'transcript',
        title: 'Gespräch',
        slotLabel: 'Heizung',
        excerpt: 'Gas',
      },
    },
    risks: [],
  });
  const signedMeta = doc.meta.recordingConsent?.signed;
  assert.ok(signedMeta);
  assert.deepEqual(
    signedMeta.signers.map((s) => s.name),
    ['Anna Weber', 'Jonas Weber'],
  );
  assert.equal(signedMeta.textVersion, CONSENT_TEXT_VERSION);
  assert.equal(signedMeta.withdrawnAt, '2026-11-29T13:20:00.000Z');
  assert.equal(signedMeta.valid, false);
  // Signature images stay on the device; nothing binary in the handover file.
  assert.doesNotMatch(JSON.stringify(doc), /data:image/);
  const ev = doc.items[0].evidence[0];
  assert.equal(ev.type === 'transcript' && ev.consentWithdrawn, true);
  assert.match(buildHandoverSummaryText(doc), /Einwilligung widerrufen am/);
});

test('restoring drops malformed consents', () => {
  assert.deepEqual(sanitizeRecordingConsents(null), {});
  assert.deepEqual(
    Object.keys(
      sanitizeRecordingConsents({
        a: { mode: 'conversation', decidedAt: NOW.toISOString() },
        b: { mode: 'record_everything', decidedAt: NOW.toISOString() },
        c: { mode: 'solo_notes', decidedAt: 'gestern' },
      }),
    ),
    ['a'],
  );
});

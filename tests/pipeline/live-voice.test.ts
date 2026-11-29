import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import {
  detectChecklistFromConversation,
  processLiveVoiceTurn,
  type LiveChecklistTarget,
} from '../../server/live-voice-sync.ts';
import { parseWavPcm } from '../../server/media.ts';
import {
  downsampleFloat32ToInt16,
  encodePcm16ToWavBytes,
} from '../../src/components/ui-brainstorming/useContinuousVoiceCopilot.ts';

function createSampleChecklist(): LiveChecklistTarget[] {
  return [
    {
      id: 'heat-distribution',
      label: 'Wärmeverteilung',
      zoneId: 'wohnraum',
      status: 'missing',
      value: [],
    },
    {
      id: 'outdoor-location',
      label: 'Aufstellort',
      zoneId: 'aussen',
      status: 'missing',
      value: [],
    },
    {
      id: 'roof-main',
      label: 'Dacheindeckung Hauptdach',
      zoneId: 'dach',
      status: 'filled',
      value: ['Frankfurter Pfanne (Betondachstein)'],
      hasPhotoEvidence: true,
      photoProposal: 'Frankfurter Pfanne (Betondachstein)',
    },
    {
      id: 'hot-water',
      label: 'Warmwasser',
      zoneId: 'keller',
      status: 'filled',
      value: ['Warmwasserspeicher (300 l)'],
      hasPhotoEvidence: true,
      photoProposal: 'Warmwasserspeicher (300 l)',
      humanEdited: true,
    },
    {
      id: 'hak-photo',
      label: 'Hausanschlusskasten',
      zoneId: 'keller',
      status: 'missing',
      value: [],
      hasPhotoEvidence: false,
    },
    {
      id: 'roof-garage',
      label: 'Nebendach Garage',
      zoneId: 'dach',
      status: 'missing',
      value: [],
    },
  ];
}

test('encodePcm16ToWavBytes produces valid standalone 16 kHz mono RIFF/WAVE decodable by server media gate', () => {
  const inputRate = 48_000;
  const floatSamples = new Float32Array(inputRate); // 1.0 second at 48 kHz
  for (let i = 0; i < floatSamples.length; i++) {
    // Modulated speech-like envelope so RMS varies naturally
    const env = i % 12_000 < 8_000 ? 0.35 : 0.02;
    floatSamples[i] = Math.sin((2 * Math.PI * 220 * i) / inputRate) * env;
  }

  const pcm16k = downsampleFloat32ToInt16(floatSamples, inputRate, 16_000);
  assert.equal(pcm16k.length, 16_000);

  const wavBytes = encodePcm16ToWavBytes(pcm16k, 16_000);
  assert.equal(wavBytes.byteLength, 44 + 32_000);

  const parsed = parseWavPcm(Buffer.from(wavBytes));
  assert.ok(parsed);
  assert.equal(parsed.sampleRate, 16_000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.ok(Math.abs(parsed.durationSeconds - 1.0) < 0.02);
});

test('processLiveVoiceTurn fills open fields with verbatim quote, flags photo conflicts, keeps photo slots honest, and protects humanEdited', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';

  try {
    const items = createSampleChecklist();

    // Turn 1: Customer explains underfloor heating + outdoor location -> auto-fills both open items
    const t1 = await processLiveVoiceTurn({
      visitId: 'visit-live-test',
      segmentText:
        'Im ganzen Erdgeschoss haben wir Fußbodenheizung verlegt, und die Außeneinheit soll rechts neben die Einfahrt mit 4 Meter Abstand.',
      startSeconds: 14,
      checklistItems: items,
    });

    assert.equal(t1.skipped, false);
    assert.equal(t1.segment?.timestamp, '00:14');

    const heatPatch = t1.patches.find((p) => p.itemId === 'heat-distribution');
    assert.ok(heatPatch);
    assert.equal(heatPatch.nextStatus, 'filled');
    assert.match(heatPatch.proposedValue, /Fußbodenheizung/);
    assert.ok(t1.transcript.includes(heatPatch.verbatimQuote));

    const outdoorPatch = t1.patches.find((p) => p.itemId === 'outdoor-location');
    assert.ok(outdoorPatch);
    assert.equal(outdoorPatch.photoStillRequired, true);
    assert.equal(outdoorPatch.nextStatus, 'missing');

    // Turn 2: Contradicting roof statement vs existing photo + asbestos mention + human-edited hot-water + HAK without photo
    const t2 = await processLiveVoiceTurn({
      visitId: 'visit-live-test',
      segmentText:
        'Auf dem Hauptdach liegen rote Biberschwanzziegel, auf der Garage alte Eternit-Wellplatten von Baujahr 1978, Warmwasser macht der Durchlauferhitzer und der Hausanschlusskasten hängt links im Keller.',
      startSeconds: 42,
      checklistItems: items,
    });

    const roofPatch = t2.patches.find((p) => p.itemId === 'roof-main');
    assert.ok(roofPatch);
    assert.equal(roofPatch.nextStatus, 'conflict');
    assert.equal(roofPatch.transcriptProposal, 'Biberschwanzziegel');

    const garagePatch = t2.patches.find((p) => p.itemId === 'roof-garage');
    assert.ok(garagePatch);
    assert.equal(garagePatch.nextStatus, 'needs_human');
    const asbestosRisk = t2.risks.find((r) => r.relatedItemId === 'roof-garage');
    assert.ok(asbestosRisk);
    assert.match(asbestosRisk.normCode, /TRGS 519/i);

    // humanEdited item MUST NOT be overwritten to conflict or spawn stale risk cards!
    const hwPatch = t2.patches.find((p) => p.itemId === 'hot-water');
    assert.ok(hwPatch);
    assert.equal(hwPatch.protectedHumanEdit, true);
    assert.equal(hwPatch.nextStatus, 'filled');
    assert.equal(hwPatch.proposedValue, 'Warmwasserspeicher (300 l)');
    assert.equal(
      t2.risks.some((r) => r.relatedItemId === 'hot-water'),
      false,
    );

    // Pure photo slot without photo MUST remain missing (never fake a photo!)
    const hakPatch = t2.patches.find((p) => p.itemId === 'hak-photo');
    assert.ok(hakPatch);
    assert.equal(hakPatch.photoStillRequired, true);
    assert.equal(hakPatch.nextStatus, 'missing');

    // Background checklist/scope detection handles German compounds & ignores negated trades
    const pvCompound = detectChecklistFromConversation(
      'Wir planen eine Photovoltaikanlage mit Solarmodulen, aber auf keinen Fall eine Wärmepumpe.',
    );
    assert.deepEqual(pvCompound?.detectedScopes, ['solar']);
    const wallboxOnly = detectChecklistFromConversation(
      'Wir möchten nur eine 11 kW Wallbox fürs Elektroauto.',
    );
    assert.equal(wallboxOnly?.schemaId, 'reonic-wallbox-check-v1');
    assert.deepEqual(wallboxOnly?.detectedScopes, []);
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
  }
});

test('POST /api/voice-live-turn HTTP endpoint validates input, ignores silence, and returns incremental patches', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const sess = await fetch(`http://127.0.0.1:${port}/api/session`);
    assert.equal(sess.status, 200);
    const cookie = (sess.headers.get('set-cookie') ?? '').split(';')[0];

    // 1. Silent WAV chunk -> skipped with 0 model calls and 0 hallucinated patches
    const silentWav = encodePcm16ToWavBytes(new Int16Array(16_000), 16_000);
    const silentRes = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'http-voice-1',
        audioBase64: Buffer.from(silentWav).toString('base64'),
        mimeType: 'audio/wav',
        startSeconds: 5,
        checklistItems: createSampleChecklist(),
      }),
    });
    assert.equal(silentRes.status, 200);
    const silentBody = (await silentRes.json()) as { skipped: boolean; patches: unknown[] };
    assert.equal(silentBody.skipped, true);
    assert.equal(silentBody.patches.length, 0);

    // 2. Spoken turn -> returns verified patch
    const liveRes = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'http-voice-1',
        segmentText: 'Wir haben überall normale Plattenheizkörper im Haus.',
        startSeconds: 18,
        checklistItems: createSampleChecklist(),
      }),
    });
    assert.equal(liveRes.status, 200);
    const liveBody = (await liveRes.json()) as {
      skipped: boolean;
      patches: { itemId: string; nextStatus: string; proposedValue: string }[];
    };
    assert.equal(liveBody.skipped, false);
    assert.equal(liveBody.patches[0]?.itemId, 'heat-distribution');
    assert.equal(liveBody.patches[0]?.nextStatus, 'filled');
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

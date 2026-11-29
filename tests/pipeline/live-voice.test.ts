import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import { openTestSession } from './test-auth.ts';
import {
  detectChecklistFromConversation,
  doesTextAskQuestion,
  processLiveVoiceTurn,
  processLiveVoiceTurnBatch,
  type ActiveQuestionContext,
  type LiveChecklistTarget,
} from '../../server/live-voice-sync.ts';
import { parseWavPcm } from '../../server/media.ts';
import {
  downsampleFloat32ToInt16,
  encodePcm16ToWavBytes,
} from '../../src/components/ui-brainstorming/useContinuousVoiceCopilot.ts';
import {
  expandTradeAbbreviations,
  shouldHoldSpokenPatchForConfirmation,
} from '../../src/components/ui-brainstorming/spokenAnswerPolicy.ts';
import { validateVoiceLiveTurnBody } from '../../server/security.ts';
import type { BrainstormChecklistItem } from '../../src/components/ui-brainstorming/brainstormingData.ts';
import { getQuestionCardState } from '../../src/components/ui-brainstorming/nextQuestion.ts';
import {
  canPreCheckQuestion,
  finalizeUnresolvedPendingAudioEvidence,
  markQuestionAnsweredPendingEvidence,
  settlePendingAudioEvidence,
} from '../../src/components/ui-brainstorming/pendingAudioEvidence.ts';
import {
  compareAcousticVoiceProfiles,
  extractAcousticVoiceProfile,
  resetVisitSpeakerMemory,
  resolveTurnSpeaker,
} from '../../src/components/ui-brainstorming/voiceSpeakerSplit.ts';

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
    const { cookie } = await openTestSession(server, port);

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

test('activeQuestion focus: detects when consultant asks the displayed question and ticks off concise answers immediately', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';

  try {
    const items: LiveChecklistTarget[] = [
      ...createSampleChecklist(),
      {
        id: 'heritage_protection',
        label: 'Is the building listed (heritage protection)?',
        zoneId: 'dach',
        status: 'missing',
        value: [],
      },
      {
        id: 'main_fuse_rating',
        label: 'Hauptsicherung / SLS-Nennstrom (A)',
        zoneId: 'keller',
        status: 'missing',
        value: [],
      },
    ];

    const heritageQ: ActiveQuestionContext = {
      itemId: 'heritage_protection',
      label: 'Is the building listed (heritage protection)?',
      question: 'Steht das Gebäude unter Denkmalschutz?',
    };

    assert.equal(doesTextAskQuestion('Steht das Gebäude unter Denkmalschutz?', heritageQ), true);
    assert.equal(doesTextAskQuestion('Und wie sieht es mit Denkmalschutz aus?', heritageQ), true);
    assert.equal(doesTextAskQuestion('Wir gehen jetzt in den Keller.', heritageQ), false);

    // 1. Consultant asks the displayed question alone -> must NOT fake an answer yet
    const askTurn = await processLiveVoiceTurn({
      visitId: 'visit-focus-q',
      segmentText: 'Steht das Gebäude eigentlich unter Denkmalschutz?',
      startSeconds: 10,
      checklistItems: items,
      activeQuestion: heritageQ,
    });
    assert.equal(askTurn.skipped, false);
    assert.equal(askTurn.patches.length, 0);

    // 2. Customer replies concisely ("Nein") -> matched to activeQuestion and filled immediately
    const ansTurn = await processLiveVoiceTurn({
      visitId: 'visit-focus-q',
      segmentText: 'Nein.',
      startSeconds: 13,
      checklistItems: items,
      recentSegments: [
        {
          timestamp: '00:10',
          speaker: 'Berater (Solo-Notiz)',
          text: 'Steht das Gebäude eigentlich unter Denkmalschutz?',
        },
      ],
      activeQuestion: heritageQ,
    });
    assert.equal(ansTurn.skipped, false);
    assert.equal(ansTurn.patches.length, 1);
    assert.equal(ansTurn.patches[0]?.itemId, 'heritage_protection');
    assert.equal(ansTurn.patches[0]?.nextStatus, 'filled');
    assert.equal(ansTurn.patches[0]?.proposedValue, 'Nein');
    assert.equal(ansTurn.patches[0]?.matchedActiveQuestion, true);

    // 3. Question + spoken-number answer in the SAME audio segment ("... ? Dreiundsechzig")
    const fuseQ: ActiveQuestionContext = {
      itemId: 'main_fuse_rating',
      label: 'Hauptsicherung / SLS-Nennstrom (A)',
      question: 'Wie viel Ampere hat die Hauptsicherung?',
    };
    const inlineQaTurn = await processLiveVoiceTurn({
      visitId: 'visit-focus-q',
      segmentText: 'Wie viel Ampere hat die Hauptsicherung? Dreiundsechzig',
      startSeconds: 22,
      checklistItems: items,
      activeQuestion: fuseQ,
    });
    const fusePatch = inlineQaTurn.patches.find((p) => p.itemId === 'main_fuse_rating');
    assert.ok(fusePatch);
    assert.equal(fusePatch.nextStatus, 'filled');
    assert.equal(fusePatch.proposedValue, '63 A');
    assert.equal(fusePatch.matchedActiveQuestion, true);
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
  }
});

test('POST /api/voice-live-turn-batch processes offline-to-online buffered chunks in one fast pass and advances context chronologically', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const items: LiveChecklistTarget[] = [
      ...createSampleChecklist(),
      {
        id: 'desired_kwp',
        label: 'Desired system size in kWp',
        zoneId: 'dach',
        status: 'missing',
        value: [],
      },
    ];
    const silentWav = encodePcm16ToWavBytes(new Int16Array(16_000), 16_000);

    const { cookie } = await openTestSession(server, port);

    const batchRes = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'offline-catchup-1',
        activeQuestion: {
          itemId: 'desired_kwp',
          label: 'Desired system size in kWp',
          question: 'Welche Anlagengröße in kWp ist gewünscht?',
        },
        checklistItems: items,
        recentSegments: [],
        chunks: [
          {
            clientChunkId: 'vc-1',
            segmentText: 'Welche Anlagengröße in kWp wünschen Sie sich?',
            startSeconds: 30,
          },
          {
            clientChunkId: 'vc-2',
            segmentText: 'Zehn',
            startSeconds: 33,
          },
          {
            clientChunkId: 'vc-3',
            audioBase64: Buffer.from(silentWav).toString('base64'),
            mimeType: 'audio/wav',
            startSeconds: 36,
          },
          {
            clientChunkId: 'vc-4',
            segmentText: 'Und im ganzen Haus haben wir Fußbodenheizung.',
            startSeconds: 40,
          },
        ],
      }),
    });

    assert.equal(batchRes.status, 200);
    const body = (await batchRes.json()) as {
      results: {
        clientChunkId: string;
        turn: Awaited<ReturnType<typeof processLiveVoiceTurnBatch>>['results'][number]['turn'];
      }[];
    };

    assert.equal(body.results.length, 4);
    // Chunk 1: consultant question -> 0 patches, added to rolling context
    assert.equal(body.results[0]?.clientChunkId, 'vc-1');
    assert.equal(body.results[0]?.turn.patches.length, 0);

    // Chunk 2: short answer "Zehn" -> resolved via Chunk 1's question context to "10 kWp"!
    assert.equal(body.results[1]?.clientChunkId, 'vc-2');
    assert.equal(body.results[1]?.turn.patches[0]?.itemId, 'desired_kwp');
    assert.equal(body.results[1]?.turn.patches[0]?.proposedValue, '10 kWp');
    assert.equal(body.results[1]?.turn.patches[0]?.nextStatus, 'filled');

    // Chunk 3: silent WAV -> cleanly skipped
    assert.equal(body.results[2]?.clientChunkId, 'vc-3');
    assert.equal(body.results[2]?.turn.skipped, true);

    // Chunk 4: underfloor heating -> filled
    assert.equal(body.results[3]?.clientChunkId, 'vc-4');
    assert.equal(body.results[3]?.turn.patches[0]?.itemId, 'heat-distribution');
    assert.equal(body.results[3]?.turn.patches[0]?.nextStatus, 'filled');
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('shouldHoldSpokenPatchForConfirmation ticks open questions immediately while protecting existing answers with a confirmation proposal', () => {
  assert.equal(
    expandTradeAbbreviations('FBH (EG) & HK (OG)'),
    'Fußbodenheizung (EG) & Heizkörper (OG)',
  );

  // 1. Open missing item -> ticks off immediately (false = do NOT hold in pendingAnswers)
  assert.equal(
    shouldHoldSpokenPatchForConfirmation(
      { id: 'heat-distribution', status: 'missing', value: [], shortValue: 'Offen' },
      {
        itemId: 'heat-distribution',
        nextStatus: 'filled',
        proposedValue: 'Fußbodenheizung',
        shortValue: 'Fußbodenheizung',
      },
    ),
    false,
  );

  // 2. Already-filled item getting a DIFFERENT answer -> held for consultant confirmation ("vorher … · OK")
  assert.equal(
    shouldHoldSpokenPatchForConfirmation(
      {
        id: 'heat-distribution',
        status: 'filled',
        value: ['Heizkörper'],
        shortValue: 'Heizkörper',
      },
      {
        itemId: 'heat-distribution',
        nextStatus: 'filled',
        proposedValue: 'Fußbodenheizung',
        shortValue: 'Fußbodenheizung',
      },
    ),
    true,
  );

  // 3. Previously flagged review item ("200 A") corrected to "60 A" -> held for confirmation ("vorher 200 A")
  assert.equal(
    shouldHoldSpokenPatchForConfirmation(
      {
        id: 'main_fuse_rating',
        status: 'needs_human',
        value: ['200 A'],
        shortValue: '200 A · prüfen',
      },
      {
        itemId: 'main_fuse_rating',
        nextStatus: 'filled',
        proposedValue: '60 A',
        shortValue: '60 A',
      },
    ),
    true,
  );

  // 4. Explicitly re-asked question (`askAgainItemId`) -> ticks off immediately on new answer
  assert.equal(
    shouldHoldSpokenPatchForConfirmation(
      {
        id: 'heat-distribution',
        status: 'filled',
        value: ['Heizkörper'],
        shortValue: 'Heizkörper',
      },
      {
        itemId: 'heat-distribution',
        nextStatus: 'filled',
        proposedValue: 'Fußbodenheizung',
        shortValue: 'Fußbodenheizung',
      },
      'heat-distribution',
    ),
    false,
  );
});

function synthesizeHarmonicVoicePcm(
  f0Hz: number,
  durationSec = 1.1,
  sampleRate = 16_000,
): Int16Array {
  const len = Math.floor(sampleRate * durationSec);
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const env = 0.45 + 0.55 * Math.abs(Math.sin(2 * Math.PI * 3.5 * t));
    const wave =
      0.55 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.28 * Math.sin(2 * Math.PI * f0Hz * 2 * t) +
      0.14 * Math.sin(2 * Math.PI * f0Hz * 3 * t);
    out[i] = Math.round(Math.max(-1, Math.min(1, env * wave * 0.35)) * 0x7fff);
  }
  return out;
}

function makeUiItem(
  id: string,
  label: string,
  overrides: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    label,
    shortValue: 'Offen',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...overrides,
  };
}

test('Speaker stability: solo_notes locks strictly to Berater, and two_party never flip-flops when a single speaker pauses', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  resetVisitSpeakerMemory();

  try {
    const items = createSampleChecklist();

    // (a1) solo_notes: ALWAYS Berater, even with first-person "wir haben" / "bei uns"
    const solo1 = await processLiveVoiceTurn({
      visitId: 'visit-solo-1',
      recordingMode: 'solo_notes',
      segmentText: 'Im Erdgeschoss haben wir überall Fußbodenheizung.',
      startSeconds: 29,
      checklistItems: items,
    });
    const solo2 = await processLiveVoiceTurn({
      visitId: 'visit-solo-1',
      recordingMode: 'solo_notes',
      segmentText: 'Bei uns im Keller sitzt der Hausanschlusskasten links.',
      startSeconds: 42,
      checklistItems: items,
    });
    assert.equal(solo1.segment?.speakerLabel, 'Berater (Solo-Notiz)');
    assert.equal(solo2.segment?.speakerLabel, 'Berater (Solo-Notiz)');
    assert.equal(solo1.patches[0]?.speakerRole, 'Berater (Solo-Notiz)');

    // (a2) two_party with ONE speaker (~125 Hz) across 00:29, 00:36, 00:42: neutral follow-ups
    //      stay on the same speaker instead of flipping Kunde -> Berater -> Kunde.
    const wav = (f0: number) =>
      Buffer.from(encodePcm16ToWavBytes(synthesizeHarmonicVoicePcm(f0, 1.1), 16_000)).toString(
        'base64',
      );
    const turn29 = await processLiveVoiceTurn({
      visitId: 'visit-single-tester',
      recordingMode: 'two_party',
      audioBase64: wav(125),
      mimeType: 'audio/wav',
      segmentText: 'Im Erdgeschoss haben wir überall Fußbodenheizung.',
      startSeconds: 29,
      checklistItems: items,
    });
    const turn36 = await processLiveVoiceTurn({
      visitId: 'visit-single-tester',
      recordingMode: 'two_party',
      audioBase64: wav(128),
      mimeType: 'audio/wav',
      segmentText: 'Auf dem Garagendach liegen asbestfreie Trapezbleche.',
      startSeconds: 36,
      checklistItems: items,
      recentSegments: [
        { timestamp: '00:29', speaker: turn29.segment!.speakerLabel, text: turn29.transcript },
      ],
    });
    const turn42 = await processLiveVoiceTurn({
      visitId: 'visit-single-tester',
      recordingMode: 'two_party',
      audioBase64: wav(123),
      mimeType: 'audio/wav',
      segmentText: 'Der Hausanschlusskasten hat 63 Ampere.',
      startSeconds: 42,
      checklistItems: items,
      recentSegments: [
        { timestamp: '00:36', speaker: turn36.segment!.speakerLabel, text: turn36.transcript },
      ],
    });
    assert.equal(turn29.segment?.speakerLabel, 'Kunde');
    assert.equal(turn36.segment?.speakerLabel, 'Kunde');
    assert.equal(turn42.segment?.speakerLabel, 'Kunde');

    // (a3) A purely neutral monologue stays honestly neutral ('Gespräch') without alternating
    const neutral1 = resolveTurnSpeaker({
      visitId: 'visit-neutral-mono',
      recordingMode: 'two_party',
      text: 'Zählerschrank im Keller modernisiert mit SLS.',
      acousticProfile: extractAcousticVoiceProfile(synthesizeHarmonicVoicePcm(135)),
    });
    const neutral2 = resolveTurnSpeaker({
      visitId: 'visit-neutral-mono',
      recordingMode: 'two_party',
      text: 'Hauptdach mit Frankfurter Pfanne eingedeckt.',
      acousticProfile: extractAcousticVoiceProfile(synthesizeHarmonicVoicePcm(138)),
      recentSegments: [{ speaker: neutral1.speakerLabel, text: 'Zählerschrank modernisiert.' }],
    });
    assert.equal(neutral1.speakerLabel, 'Gespräch');
    assert.equal(neutral2.speakerLabel, 'Gespräch');

    // (a4) A real two-person switch (112 Hz question -> 215 Hz answer) is still recognised
    const profConsultant = extractAcousticVoiceProfile(synthesizeHarmonicVoicePcm(112));
    const profCustomer = extractAcousticVoiceProfile(synthesizeHarmonicVoicePcm(215));
    assert.equal(compareAcousticVoiceProfiles(profConsultant, profCustomer), 'clear_change');
    const dlg1 = resolveTurnSpeaker({
      visitId: 'visit-real-two-party',
      recordingMode: 'two_party',
      text: 'Wie wird Warmwasser aktuell erzeugt?',
      acousticProfile: profConsultant,
    });
    const dlg2 = resolveTurnSpeaker({
      visitId: 'visit-real-two-party',
      recordingMode: 'two_party',
      text: 'Über einen Durchlauferhitzer im Bad.',
      acousticProfile: profCustomer,
      recentSegments: [
        { speaker: dlg1.speakerLabel, text: 'Wie wird Warmwasser aktuell erzeugt?' },
      ],
    });
    assert.equal(dlg1.speakerLabel, 'Berater (Solo-Notiz)');
    assert.equal(dlg2.speakerLabel, 'Kunde');
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
    resetVisitSpeakerMemory();
  }
});

test('Pending audio evidence (✓ Frage abhaken) advances the card, attaches the later verbatim quote, and flags missing audio honestly', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';

  try {
    const initialUiItems: BrainstormChecklistItem[] = [
      makeUiItem('smart-energy', 'Does the customer want smart energy management?'),
      makeUiItem('heat-distribution', 'Wärmeverteilung'),
      makeUiItem('hot-water', 'Warmwasser', { zoneId: 'keller' }),
      makeUiItem('signature', 'Unterschrift Kunde', { itemType: 'Signature' }),
    ];

    assert.equal(getQuestionCardState(initialUiItems, 'all').item?.id, 'smart-energy');
    assert.equal(canPreCheckQuestion(initialUiItems[0]!), true);
    assert.equal(
      canPreCheckQuestion(initialUiItems[3]!),
      false,
      'signatures are never pre-checked',
    );

    // 1. ✓ at 00:42: point leaves the card, value stays empty, timestamp is kept
    const afterCheck1 = markQuestionAnsweredPendingEvidence(initialUiItems, 'smart-energy', 42);
    const smartPending = afterCheck1.find((i) => i.id === 'smart-energy')!;
    assert.equal(
      smartPending.status,
      'missing',
      'must not fake a filled status before audio proof',
    );
    assert.deepEqual(smartPending.value, [], 'must never invent a fact value');
    assert.equal(smartPending.pendingAudioEvidenceAtSeconds, 42);
    assert.equal(smartPending.pendingAudioEvidenceState, 'pending');
    assert.equal(smartPending.shortValue, 'Im Gespräch geklärt · Beleg folgt');
    assert.match(smartPending.note, /00:42/);
    assert.equal(getQuestionCardState(afterCheck1, 'all').item?.id, 'heat-distribution');
    assert.deepEqual(
      markQuestionAnsweredPendingEvidence(afterCheck1, 'signature', 50).find(
        (i) => i.id === 'signature',
      ),
      initialUiItems[3],
    );

    const afterCheck2 = markQuestionAnsweredPendingEvidence(afterCheck1, 'hot-water', 75);
    const toTargets = (list: BrainstormChecklistItem[]): LiveChecklistTarget[] =>
      list.map((it) => ({
        id: it.id,
        label: it.label,
        zoneId: it.zoneId,
        status: it.status,
        value: it.value,
        pendingAudioEvidenceAtSeconds:
          it.pendingAudioEvidenceState === 'pending' ? it.pendingAudioEvidenceAtSeconds : undefined,
      }));

    // 2. Offline chunk at 00:40 ("Ja, auf jeden Fall gerne.") is matched to the nearest pre-check
    const turn40 = await processLiveVoiceTurn({
      visitId: 'visit-pending-sync',
      segmentText: 'Ja, auf jeden Fall gerne.',
      startSeconds: 40,
      checklistItems: toTargets(afterCheck2),
    });
    assert.equal(turn40.patches.length, 1);
    const smartPatch = turn40.patches[0]!;
    assert.equal(smartPatch.itemId, 'smart-energy');
    assert.equal(smartPatch.nextStatus, 'filled');
    assert.match(smartPatch.proposedValue, /^Ja/);
    assert.ok(turn40.transcript.includes(smartPatch.verbatimQuote));
    assert.equal(turn40.segment?.timestamp, '00:40');

    const filled = afterCheck2.map((it) =>
      it.id === 'smart-energy'
        ? {
            ...it,
            status: 'filled' as const,
            value: [smartPatch.proposedValue],
            evidenceIds: ['ev-40'],
          }
        : it,
    );
    const settled = settlePendingAudioEvidence(filled, new Set(['smart-energy']));
    const syncedSmart = settled.find((i) => i.id === 'smart-energy')!;
    assert.equal(syncedSmart.pendingAudioEvidenceAtSeconds, undefined);
    assert.equal(syncedSmart.pendingAudioEvidenceState, undefined);
    assert.equal(settled.find((i) => i.id === 'hot-water')?.pendingAudioEvidenceState, 'pending');

    // 3. Smalltalk at 01:16 must not be matched to the pending hot-water question
    const turn76 = await processLiveVoiceTurn({
      visitId: 'visit-pending-sync',
      segmentText: 'Danke schön für den Kaffee.',
      startSeconds: 76,
      checklistItems: toTargets(settled),
    });
    assert.equal(turn76.patches.length, 0);

    // 4. Final check before handover: hot-water honestly becomes "Beleg im Ton fehlt"
    const finalized = finalizeUnresolvedPendingAudioEvidence(settled);
    assert.deepEqual(finalized.missingAudioItemIds, ['hot-water']);
    const missingHotWater = finalized.items.find((i) => i.id === 'hot-water')!;
    assert.equal(missingHotWater.status, 'missing');
    assert.deepEqual(missingHotWater.value, []);
    assert.equal(missingHotWater.pendingAudioEvidenceState, 'missing_in_audio');
    assert.equal(missingHotWater.shortValue, 'Beleg im Ton fehlt');
    assert.equal(finalized.items.find((i) => i.id === 'smart-energy')?.status, 'filled');
    assert.equal(
      finalizeUnresolvedPendingAudioEvidence(finalized.items).items,
      finalized.items,
      'nothing pending left: unchanged reference',
    );
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
  }
});

test('Fast deterministic auto-check covers spoken Reonic fields, and the API validates recordingMode and pending timestamps', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  try {
    const items: LiveChecklistTarget[] = [
      { id: 'desired_kwp', label: 'Desired system size (kWp)', status: 'missing', value: [] },
      { id: 'listed_building', label: 'Denkmalschutz?', status: 'missing', value: [] },
    ];
    const kwp = await processLiveVoiceTurn({
      visitId: 'visit-fast-fields',
      segmentText: 'Wir hätten gerne so ungefähr 10 kWp auf dem Dach.',
      startSeconds: 12,
      checklistItems: items,
    });
    const kwpPatch = kwp.patches.find((p) => p.itemId === 'desired_kwp');
    assert.equal(kwpPatch?.nextStatus, 'filled');
    assert.equal(kwpPatch?.proposedValue, '10 kWp');

    const heritage = await processLiveVoiceTurn({
      visitId: 'visit-fast-fields',
      segmentText: 'Das Haus steht nicht unter Denkmalschutz.',
      startSeconds: 20,
      checklistItems: items,
    });
    const heritagePatch = heritage.patches.find((p) => p.itemId === 'listed_building');
    assert.equal(heritagePatch?.nextStatus, 'filled');
    assert.equal(heritagePatch?.proposedValue, 'Nein');
  } finally {
    process.env.DEMO_FORCE_MOCK = prevMock;
  }

  const body = validateVoiceLiveTurnBody({
    visitId: 'visit-validate',
    segmentText: 'Ja.',
    recordingMode: 'solo_notes',
    checklistItems: [
      {
        id: 'smart-energy',
        label: 'Energiemanagement?',
        status: 'missing',
        value: [],
        pendingAudioEvidenceAtSeconds: 42,
      },
      {
        id: 'hot-water',
        label: 'Warmwasser',
        status: 'missing',
        value: [],
        pendingAudioEvidenceAtSeconds: -3,
      },
    ],
  });
  assert.equal(body.recordingMode, 'solo_notes');
  assert.equal(body.checklistItems[0]?.pendingAudioEvidenceAtSeconds, 42);
  assert.equal(body.checklistItems[1]?.pendingAudioEvidenceAtSeconds, undefined);
  assert.equal(
    validateVoiceLiveTurnBody({ visitId: 'v', recordingMode: 'evil', checklistItems: [] })
      .recordingMode,
    undefined,
  );
});

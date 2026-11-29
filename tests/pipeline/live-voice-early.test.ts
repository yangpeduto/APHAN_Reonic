import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import { openTestSession } from './test-auth.ts';
import {
  extractDeterministicLiveTurn,
  processLiveVoiceTurn,
  type LiveChecklistTarget,
  type LiveVoiceTurnResult,
} from '../../server/live-voice-sync.ts';

// Simulated LLM latency: the live Gemini extraction needed 2.7–3.4 s per text turn (measured
// 29.11.2026). The early deterministic answer must not wait for it.
const FAKE_LLM_DELAY_MS = 1500;

function openChecklist(): LiveChecklistTarget[] {
  return [
    { id: 'listed_building', label: 'Denkmalschutz', status: 'missing', value: [] },
    { id: 'scaffolding', label: 'Gerüst stellbar', status: 'missing', value: [] },
    { id: 'main_fuse_rating', label: 'Hauptsicherung Nennstrom', status: 'missing', value: [] },
    {
      id: 'photo_house_connection_box',
      label: 'Foto vom Hausanschlusskasten (HAK)',
      status: 'filled',
      value: ['04_hak.jpg'],
      hasPhotoEvidence: true,
    },
    {
      id: 'visit_signature',
      label: 'Unterschrift Begehungsprotokoll',
      status: 'missing',
      value: [],
    },
  ];
}

const ANSWER =
  'Nein, das Haus steht nicht unter Denkmalschutz, und ein Gerüst kann problemlos gestellt werden. Der Hausanschlusskasten hat 63 Ampere.';

/** Fake Gemini endpoint: answers after FAKE_LLM_DELAY_MS and corrects the scaffolding wording. */
function withFakeGemini(run: () => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  const savedEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    DEMO_FORCE_MOCK: process.env.DEMO_FORCE_MOCK,
  };
  process.env.GEMINI_API_KEY = 'test-key-not-real';
  delete process.env.DEMO_FORCE_MOCK;
  let llmCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('generativelanguage.googleapis.com')) return realFetch(input, init);
    llmCalls++;
    await new Promise((resolve) => setTimeout(resolve, FAKE_LLM_DELAY_MS));
    const payload = {
      speaker: 'Kunde',
      updates: [
        {
          itemId: 'listed_building',
          proposedValue: 'Nein',
          verbatimQuote: 'das Haus steht nicht unter Denkmalschutz',
          hazard: 'none',
        },
        {
          itemId: 'scaffolding',
          proposedValue: 'Ja, problemlos',
          verbatimQuote: 'ein Gerüst kann problemlos gestellt werden',
          hazard: 'none',
        },
      ],
    };
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  return run().finally(() => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    assert.ok(llmCalls > 0, 'the fake LLM was asked (two-phase path really ran)');
  });
}

test('deterministic fast path judges a negation only inside the clause that names the topic', () => {
  const items = openChecklist();
  const byId = (text: string) =>
    new Map(
      (extractDeterministicLiveTurn(text, items).updates ?? []).map((u) => [
        u.itemId,
        u.proposedValue,
      ]),
    );

  const both = byId(ANSWER);
  assert.equal(both.get('listed_building'), 'Nein');
  assert.equal(both.get('scaffolding'), 'Ja', '"nicht" of the heritage clause must not leak');

  assert.equal(
    byId('Ein Gerüst kann leider nicht gestellt werden.').get('scaffolding'),
    'Nein · eingeschränkt',
  );
  assert.equal(byId('Denkmalschutz ist bei uns kein Thema.').get('listed_building'), 'Nein');
  const solar = extractDeterministicLiveTurn('Nein, Solarthermie haben wir keine.', [
    { id: 'solar_thermal', label: 'Solarthermie vorhanden', status: 'missing', value: [] },
  ]);
  assert.equal(solar.updates?.[0]?.proposedValue, 'Nein', 'a bare leading "Nein" still counts');

  const wallbox = extractDeterministicLiveTurn('Wir möchten zweiundzwanzig Kilowatt laden.', [
    { id: 'desired_charging_power', label: 'Ladeleistung', status: 'missing', value: [] },
  ]);
  assert.equal(wallbox.updates?.[0]?.proposedValue, '22 kW (genehmigungspflichtig)');

  // A roof shape is never written into the roof covering field.
  const roof = extractDeterministicLiveTurn('Das ist ein Satteldach.', [
    { id: 'roof-main', label: 'Dacheindeckung Hauptdach', status: 'missing', value: [] },
  ]);
  assert.equal(roof.updates?.length ?? 0, 0);
});

test('two-phase live turn: deterministic answers arrive before the LLM, the LLM verifies the same segment', async () => {
  await withFakeGemini(async () => {
    const t0 = performance.now();
    let earlyAtMs = -1;
    let early: LiveVoiceTurnResult | null = null;
    const final = await processLiveVoiceTurn({
      visitId: 'early-phase-1',
      segmentText: ANSWER,
      startSeconds: 42,
      checklistItems: openChecklist(),
      activeQuestion: {
        itemId: 'listed_building',
        label: 'Denkmalschutz',
        question: 'Steht das Haus unter Denkmalschutz?',
      },
      onEarlyResult: (r) => {
        earlyAtMs = performance.now() - t0;
        early = r;
      },
    });
    const finalAtMs = performance.now() - t0;

    assert.ok(early, 'early result emitted');
    const e = early as LiveVoiceTurnResult;
    assert.equal(e.phase, 'early');
    assert.equal(e.extractionMode, 'deterministic');
    assert.ok(earlyAtMs < 200, `early answer after ${earlyAtMs.toFixed(0)} ms (target < 1 s)`);
    const earlyById = new Map(e.patches.map((p) => [p.itemId, p]));
    assert.equal(earlyById.get('listed_building')?.nextStatus, 'filled');
    assert.equal(earlyById.get('listed_building')?.proposedValue, 'Nein');
    assert.equal(earlyById.get('scaffolding')?.proposedValue, 'Ja');
    // Every early tick carries a verbatim quote from the spoken text (evidence).
    for (const p of e.patches) assert.ok(ANSWER.includes(p.verbatimQuote), p.verbatimQuote);
    assert.equal(e.risks.length, 0, 'early phase does no network norm lookups');
    assert.ok(
      !e.patches.some(
        (p) => p.itemId === 'photo_house_connection_box' || p.itemId === 'visit_signature',
      ),
      'photo slots and signatures never get an early spoken value',
    );

    assert.equal(final.phase, 'final');
    assert.equal(final.extractionMode, 'live-gemini');
    assert.ok(finalAtMs >= FAKE_LLM_DELAY_MS, 'final waits for the LLM');
    assert.equal(final.segment?.id, e.segment?.id, 'same segment: no duplicate transcript line');
    assert.equal(final.segment?.speakerLabel, e.segment?.speakerLabel, 'speaker resolved once');
    const finalById = new Map(final.patches.map((p) => [p.itemId, p]));
    assert.equal(finalById.get('scaffolding')?.proposedValue, 'Ja, problemlos', 'LLM may correct');
  });
});

test('POST /api/voice-live-turn with stream:true answers as NDJSON: early line first, LLM line after', async () => {
  await withFakeGemini(async () => {
    const server = createApiServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const { cookie } = await openTestSession(server, port);
      const authHeaders = { 'Content-Type': 'application/json', Cookie: cookie };
      const body = {
        visitId: 'early-http-1',
        segmentText: ANSWER,
        startSeconds: 12,
        checklistItems: openChecklist(),
        recentSegments: [],
        stream: true,
      };
      const t0 = performance.now();
      const res = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /application\/x-ndjson/);

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const lines: { atMs: number; turn: LiveVoiceTurnResult }[] = [];
      let buffered = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, nl).trim();
          buffered = buffered.slice(nl + 1);
          if (line) lines.push({ atMs: performance.now() - t0, turn: JSON.parse(line) });
        }
      }

      assert.equal(lines.length, 2);
      const [first, second] = lines;
      assert.equal(first.turn.phase, 'early');
      assert.ok(first.atMs < 500, `early line after ${first.atMs.toFixed(0)} ms`);
      assert.deepEqual(first.turn.patches.map((p) => `${p.itemId}=${p.proposedValue}`).sort(), [
        'listed_building=Nein',
        'main_fuse_rating=63 A',
        'scaffolding=Ja',
      ]);
      assert.equal(second.turn.phase, 'final');
      assert.ok(second.atMs >= FAKE_LLM_DELAY_MS);
      assert.equal(second.turn.segment?.id, first.turn.segment?.id);

      // Without `stream` the endpoint keeps its one-shot JSON answer (offline batch, old clients).
      const plain = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...body, stream: undefined, visitId: 'early-http-2' }),
      });
      assert.match(plain.headers.get('content-type') ?? '', /application\/json/);
      const plainTurn = (await plain.json()) as LiveVoiceTurnResult;
      assert.equal(plainTurn.phase, undefined);
      assert.equal(plainTurn.extractionMode, 'live-gemini');

      // Silence never creates a segment, also not in the two-phase mode.
      const silent = await fetch(`http://127.0.0.1:${port}/api/voice-live-turn`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...body, segmentText: ' … ', visitId: 'early-http-3' }),
      });
      const silentText = (await silent.text()).trim().split('\n');
      assert.equal(silentText.length, 1);
      const silentTurn = JSON.parse(silentText[0]!) as LiveVoiceTurnResult;
      assert.equal(silentTurn.skipped, true);
      assert.equal(silentTurn.segment, undefined);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

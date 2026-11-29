import assert from 'node:assert/strict';
import test from 'node:test';
import {
  processLiveVoiceTurn,
  type LiveChecklistTarget,
  type LiveVoiceTurnResult,
} from '../../server/live-voice-sync.ts';
import type {
  BrainstormChecklistItem,
  BrainstormRisk,
} from '../../src/components/ui-brainstorming/brainstormingData.ts';
import { tryInstantMatchActiveQuestion } from '../../src/components/ui-brainstorming/liveRollingTranscript.ts';
import { getQuestionCardState } from '../../src/components/ui-brainstorming/nextQuestion.ts';
import {
  buildSpokenTickUndoEntry,
  confirmSpokenAnswer,
  decideSpokenAnswerHold,
  isBlockingHoldReason,
  isHedgedSpokenAnswer,
  requiresSpokenConfirmation,
  undoSpokenTicks,
} from '../../src/components/ui-brainstorming/spokenAnswerHold.ts';
import { getChecklistRowSubtitle } from '../../src/components/ui-brainstorming/visitCaseHelpers.ts';
import { buildVisitHandover } from '../../src/components/ui-brainstorming/visitHandover.ts';

function item(
  id: string,
  label: string,
  extra: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    label,
    shortValue: 'Offen',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...extra,
  };
}

const HERITAGE = item('listed_building', 'Steht das Gebäude unter Denkmalschutz?');
const HEAT = item('heat-distribution', 'Wärmeverteilung');
const FUSE = item('main_fuse_rating', 'Hauptsicherung / SLS-Nennstrom (A)');
const DISTANCE = item(
  'hp_distance_neighbours',
  'Abstand des Wärmepumpen-Aufstellorts zum Nachbargebäude',
);

function filledPatch(itemId: string, value: string, quote: string) {
  return {
    itemId,
    nextStatus: 'filled' as const,
    proposedValue: value,
    shortValue: value,
    verbatimQuote: quote,
  };
}

/** What the studio does with a decided `filled` patch: tick it (null) or keep it as a proposal. */
function applyDecision(
  items: BrainstormChecklistItem[],
  itemId: string,
  value: string,
  quote: string,
) {
  return items.map((it) =>
    it.id === itemId
      ? {
          ...it,
          status: 'filled' as const,
          value: [value],
          shortValue: value,
          evidenceIds: [`ev-seg-${itemId}`],
          note: `„${quote}“`,
        }
      : it,
  );
}

test('clear answer to an open question ticks off at once and the card moves to the next question', () => {
  const items = [HERITAGE, HEAT];
  assert.equal(getQuestionCardState(items, 'all').item?.id, 'listed_building');

  const text = 'Nein, das Haus steht nicht unter Denkmalschutz.';
  const reason = decideSpokenAnswerHold(
    HERITAGE,
    filledPatch('listed_building', 'Nein', 'das Haus steht nicht unter Denkmalschutz.'),
    { segmentText: text },
  );
  assert.equal(reason, null);

  const after = applyDecision(items, 'listed_building', 'Nein', text);
  assert.equal(after[0]!.status, 'filled');
  assert.equal(getQuestionCardState(after, 'all', null, new Set()).item?.id, 'heat-distribution');
});

test('"Ich denke, so 3 m" is only a proposal: not filled, card still moves on, row says Vorschlag', () => {
  const items = [DISTANCE, HEAT];
  const reason = decideSpokenAnswerHold(DISTANCE, filledPatch(DISTANCE.id, '3 m', 'so 3 m'), {
    segmentText: 'Ja ich denke, so 3 m.',
  });
  assert.equal(reason, 'hedged');
  assert.equal(isBlockingHoldReason(reason!), false, 'a guess must not block the card');

  // The item itself is untouched (no value, not filled); only the proposal list knows the answer.
  const awaiting = new Set([DISTANCE.id]);
  const card = getQuestionCardState(items, 'all', null, awaiting);
  assert.equal(card.item?.id, 'heat-distribution');
  assert.equal(items[0]!.status, 'missing');
  assert.equal(
    getChecklistRowSubtitle(items[0]!, undefined, { answer: '3 m', holdReason: 'hedged' }),
    'Vorschlag · 3 m · OK offen',
  );

  // A guess on an ordinary field is held too (the hedge sits outside the quoted words).
  assert.equal(
    decideSpokenAnswerHold(
      HEAT,
      filledPatch(HEAT.id, 'Fußbodenheizung', 'wir haben Fußbodenheizung.'),
      {
        segmentText: 'Ich glaube, wir haben Fußbodenheizung.',
      },
    ),
    'hedged',
  );
  // Only proposals left: the card says so instead of "Alles erfasst".
  const done = getQuestionCardState([DISTANCE], 'all', null, awaiting);
  assert.equal(done.kind, 'complete');
  assert.equal(done.subline, 'Vorschläge warten auf OK');
});

test('hedge detection: typical guesses vs. clear answers', () => {
  for (const guess of [
    'Ich glaube 63 Ampere',
    'Das müsste ein Durchlauferhitzer sein',
    'ca. 4 Meter',
    'so um die 2 Meter',
    'Keine Ahnung genau, Heizkörper',
    'Vielleicht Biberschwanz',
    '63 Ampere?',
    '3 Meter oder so',
  ]) {
    assert.equal(isHedgedSpokenAnswer(guess), true, guess);
  }
  for (const clear of [
    'Nein, kein Denkmalschutz.',
    'Wir haben Fußbodenheizung.',
    'Ja, so ein Durchlauferhitzer hängt im Bad.',
    'Wir haben etwas Platz im Keller.',
  ]) {
    assert.equal(isHedgedSpokenAnswer(clear), false, clear);
  }
  // A guess in one sentence does not taint a clear answer in another sentence of the same turn.
  const turn = 'Nein, kein Denkmalschutz. Der Abstand ist glaub ich 3 Meter.';
  assert.equal(
    decideSpokenAnswerHold(HERITAGE, filledPatch(HERITAGE.id, 'Nein', 'Nein, kein Denkmalschutz'), {
      segmentText: turn,
    }),
    null,
  );
});

test('a clear answer on a risky point ("63 Ampere") still waits for OK', () => {
  const reason = decideSpokenAnswerHold(
    FUSE,
    filledPatch(FUSE.id, '63 A', 'Die Hauptsicherung hat 63 Ampere.'),
    {
      segmentText: 'Die Hauptsicherung hat 63 Ampere.',
    },
  );
  assert.equal(reason, 'sensitive');
  assert.equal(isBlockingHoldReason(reason!), false);

  for (const risky of [
    { id: 'main_fuse_rating', label: 'x' },
    { id: 'a2aa5384-bca5-49f5-8528-3055955fa440', label: 'How far…' },
    { id: '4de79312-09c1-4786-af04-56ff91d32a12', label: 'narrowest passage' },
    { id: 'cable_route_notes', label: 'Leitungsweg' },
    { id: '9e18fc3f-02f8-4064-bc94-9179ee9393de', label: 'Meter cabinet replacement' },
    { id: 'd9a11fbf-48f0-41ce-a06a-4ff3ad12a64b', label: 'Tile type' },
    { id: 'unknown-1', label: 'Dacheindeckung / Ziegeltyp' },
    { id: 'unknown-2', label: 'Hauptsicherung Nennstrom' },
  ]) {
    assert.equal(requiresSpokenConfirmation(risky), true, risky.label);
  }
  for (const plain of [
    { id: 'listed_building', label: 'Denkmalschutz' },
    { id: 'heat-distribution', label: 'Wärmeverteilung' },
    { id: 'adf45a2f-3f33-4c4f-a737-c1ea25e40034', label: 'Meter cabinet number' },
    { id: '8386b490-4831-4fd2-b8b1-2b2029872d15', label: 'Photo of a roof tile' },
  ]) {
    assert.equal(requiresSpokenConfirmation(plain), false, plain.label);
  }

  // Signature, photo and human edits are never touched by voice, so nothing is held for them.
  assert.equal(
    decideSpokenAnswerHold({ ...FUSE, humanEdited: true }, filledPatch(FUSE.id, '35 A', '35 A'), {
      segmentText: '35 A',
    }),
    null,
  );
});

test('OK on a proposal makes the point filled and humanEdited with the quote as evidence', () => {
  const [confirmed] = confirmSpokenAnswer([FUSE], {
    itemId: FUSE.id,
    answer: '63 A',
    proposedValue: '63 A',
    quote: 'Die Hauptsicherung hat 63 Ampere.',
    speakerLabel: 'Kunde',
    timestamp: '00:42',
    evidenceId: 'ev-seg7-main_fuse_rating',
  });
  assert.equal(confirmed!.status, 'filled');
  assert.equal(confirmed!.humanEdited, true);
  assert.deepEqual(confirmed!.value, ['63 A']);
  assert.equal(confirmed!.evidenceIds[0], 'ev-seg7-main_fuse_rating');
  assert.match(confirmed!.note, /Die Hauptsicherung hat 63 Ampere\./);
});

test('Rückgängig restores the previous state of the point (and its risk), but never a later human edit', () => {
  const before = { ...HEAT, evidenceIds: ['ev-photo-1'] };
  const risk: BrainstormRisk = {
    id: 'risk-heat',
    relatedItemId: HEAT.id,
    severity: 'medium',
    title: 'Vorlauf prüfen',
    explanation: '',
    costMinEur: 100,
    costMaxEur: 200,
    normCode: '',
    normSnippet: '',
    normSource: 'curated-fallback',
  } as unknown as BrainstormRisk;
  const entry = buildSpokenTickUndoEntry(before, 'ev-seg3-heat-distribution', 'Fußbodenheizung', [
    risk,
  ]);
  const ticked = {
    ...before,
    status: 'filled' as const,
    value: ['Fußbodenheizung'],
    shortValue: 'Fußbodenheizung',
    evidenceIds: ['ev-seg3-heat-distribution', 'ev-photo-1'],
  };

  const undone = undoSpokenTicks([ticked], [], [entry]);
  assert.deepEqual(undone.undoneItemIds, [HEAT.id]);
  assert.deepEqual(undone.items[0], before);
  assert.deepEqual(
    undone.risks.map((r) => r.id),
    ['risk-heat'],
  );

  const edited = { ...ticked, humanEdited: true };
  const kept = undoSpokenTicks([edited], [], [entry]);
  assert.deepEqual(kept.undoneItemIds, []);
  assert.equal(kept.items[0], edited);
});

test('proposals never count as done in the handover / summary', () => {
  const items = [HEAT, DISTANCE];
  const doc = buildVisitHandover({
    visit: { id: 'v1', customerName: 'Test', address: 'x', visitReason: 'y', scopes: ['heatpump'] },
    sourceLabel: 'Live',
    items,
    evidenceMap: {},
    risks: [],
    awaitingConfirmationItemIds: [DISTANCE.id],
  });
  assert.equal(doc.counts.filled, 0);
  const distanceOut = doc.items.find((it) => it.id === DISTANCE.id)!;
  assert.equal(distanceOut.status, 'missing');
  assert.deepEqual(distanceOut.value, []);
  assert.equal(distanceOut.shortValue, 'Vorschlag · OK offen');
  assert.ok(doc.openItems.some((it) => it.id === DISTANCE.id));
});

/** Fake Gemini with the given updates, so the early (deterministic) and the LLM phase both run. */
async function runTwoPhaseTurn(
  segmentText: string,
  checklistItems: LiveChecklistTarget[],
  llmUpdates: { itemId: string; proposedValue: string; verbatimQuote: string }[],
  activeQuestion?: { itemId: string; label: string; question: string },
): Promise<{ early?: LiveVoiceTurnResult; final: LiveVoiceTurnResult }> {
  const realFetch = globalThis.fetch;
  const saved = { key: process.env.GEMINI_API_KEY, mock: process.env.DEMO_FORCE_MOCK };
  process.env.GEMINI_API_KEY = 'test-key-not-real';
  delete process.env.DEMO_FORCE_MOCK;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('generativelanguage.googleapis.com')) return realFetch(input, init);
    const payload = {
      speaker: 'Kunde',
      updates: llmUpdates.map((u) => ({ ...u, hazard: 'none' })),
    };
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  try {
    let early: LiveVoiceTurnResult | undefined;
    const final = await processLiveVoiceTurn({
      visitId: 'visit-hold',
      segmentText,
      startSeconds: 20,
      checklistItems,
      activeQuestion: activeQuestion ?? null,
      onEarlyResult: (e) => {
        early = e;
      },
    });
    return { early, final };
  } finally {
    globalThis.fetch = realFetch;
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved.key;
    if (saved.mock === undefined) delete process.env.DEMO_FORCE_MOCK;
    else process.env.DEMO_FORCE_MOCK = saved.mock;
  }
}

function decideTurn(turn: LiveVoiceTurnResult, items: BrainstormChecklistItem[]) {
  const byId = new Map(items.map((it) => [it.id, it]));
  return turn.patches.map((p) => ({
    itemId: p.itemId,
    reason: decideSpokenAnswerHold(byId.get(p.itemId)!, p, { segmentText: turn.segment?.text }),
  }));
}

test('early deterministic answer and LLM result both follow the rule', async () => {
  const toTarget = (it: BrainstormChecklistItem): LiveChecklistTarget => ({
    id: it.id,
    label: it.label,
    status: it.status,
    value: it.value,
  });

  // Guess on a distance: early phase and LLM phase both only propose.
  const guess = await runTwoPhaseTurn(
    'Ja ich denke, so 3 Meter.',
    [toTarget(DISTANCE)],
    [{ itemId: DISTANCE.id, proposedValue: '3 m', verbatimQuote: 'so 3 Meter' }],
    { itemId: DISTANCE.id, label: DISTANCE.label, question: 'Wie groß ist der Abstand?' },
  );
  assert.equal(guess.early?.phase, 'early');
  assert.ok(
    guess.early!.patches.some((p) => p.itemId === DISTANCE.id && p.nextStatus === 'filled'),
  );
  assert.deepEqual(decideTurn(guess.early!, [DISTANCE]), [
    { itemId: DISTANCE.id, reason: 'hedged' },
  ]);
  assert.equal(guess.final.phase, 'final');
  assert.deepEqual(decideTurn(guess.final, [DISTANCE]), [
    { itemId: DISTANCE.id, reason: 'hedged' },
  ]);

  // Clear answer on a risky point: proposal in both phases.
  const fuse = await runTwoPhaseTurn(
    'Die Hauptsicherung hat 63 Ampere.',
    [toTarget(FUSE)],
    [{ itemId: FUSE.id, proposedValue: '63 A', verbatimQuote: 'Die Hauptsicherung hat 63 Ampere' }],
  );
  for (const turn of [fuse.early!, fuse.final]) {
    assert.deepEqual(decideTurn(turn, [FUSE]), [{ itemId: FUSE.id, reason: 'sensitive' }]);
  }

  // Clear answer on an ordinary point: ticks off in both phases.
  const heritage = await runTwoPhaseTurn(
    'Nein, das Haus steht nicht unter Denkmalschutz.',
    [toTarget(HERITAGE)],
    [
      {
        itemId: HERITAGE.id,
        proposedValue: 'Nein',
        verbatimQuote: 'das Haus steht nicht unter Denkmalschutz',
      },
    ],
  );
  for (const turn of [heritage.early!, heritage.final]) {
    assert.deepEqual(decideTurn(turn, [HERITAGE]), [{ itemId: HERITAGE.id, reason: null }]);
  }
});

test('in-speech instant match: the heard sentence travels along, so a guess is held there too', () => {
  const target = {
    id: HEAT.id,
    label: HEAT.label,
    questionText: 'Wie wird die Wärme im Haus verteilt?',
    status: 'missing' as const,
    value: [],
  };
  const guess = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Ich glaube, wir haben überall Fußbodenheizung.',
    startSeconds: 8,
    activeQuestion: target,
  });
  assert.ok(guess, 'expected an instant match');
  assert.equal(guess.nextStatus, 'filled');
  assert.equal(
    decideSpokenAnswerHold(HEAT, guess, { segmentText: guess.answerText ?? guess.verbatimQuote }),
    'hedged',
  );

  const clear = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Wir haben überall Fußbodenheizung.',
    startSeconds: 8,
    activeQuestion: target,
  });
  assert.ok(clear);
  assert.equal(
    decideSpokenAnswerHold(HEAT, clear, { segmentText: clear.answerText ?? clear.verbatimQuote }),
    null,
  );
});

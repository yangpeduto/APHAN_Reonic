import assert from 'node:assert/strict';
import test from 'node:test';
import {
  processLiveVoiceTurn,
  type ActiveQuestionContext,
  type LiveChecklistTarget,
  type LiveVoiceTurnResult,
} from '../../server/live-voice-sync.ts';
import {
  tryInstantMatchActiveQuestion,
  type ActiveQuestionTarget,
} from '../../src/components/ui-brainstorming/liveRollingTranscript.ts';
import { answerAfterQuestionShowsSpeakerChange } from '../../src/components/ui-brainstorming/voiceSpeakerSplit.ts';

// Rule: the consultant's own question is never the answer. Words the same speaker appends to their
// question ("Welche Anlagengröße in kWh ist gewünscht? Bei 1 Stunde.") tick nothing; an answer
// from the other person (next segment, or "Ja, …" after the "?") and `solo_notes` still tick at once.

function checklist(): LiveChecklistTarget[] {
  return [
    {
      id: 'conv_system_size',
      label: 'Welche Anlagengröße in kWp ist gewünscht?',
      status: 'missing',
      value: [],
    },
    {
      id: 'conv_annual_consumption',
      label: 'Wie hoch ist der jährliche Stromverbrauch in kWh?',
      status: 'missing',
      value: [],
    },
    {
      id: 'conv_date_of_birth',
      label: 'Wie lautet Ihr Geburtsdatum?',
      status: 'missing',
      value: [],
    },
    { id: 'listed_building', label: 'Denkmalschutz', status: 'missing', value: [] },
    { id: 'main_fuse_rating', label: 'Hauptsicherung Nennstrom', status: 'missing', value: [] },
  ];
}

const SIZE_Q: ActiveQuestionContext = {
  itemId: 'conv_system_size',
  label: 'Anlagengröße (kWp)',
  question: 'Welche Anlagengröße in kWp ist gewünscht?',
};
const DOB_Q: ActiveQuestionContext = {
  itemId: 'conv_date_of_birth',
  label: 'Geburtsdatum',
  question: 'Wie lautet Ihr Geburtsdatum?',
};

let visitCounter = 0;
async function turn(
  segmentText: string,
  activeQuestion: ActiveQuestionContext,
  extra: Partial<Parameters<typeof processLiveVoiceTurn>[0]> = {},
): Promise<LiveVoiceTurnResult> {
  return processLiveVoiceTurn({
    visitId: `self-question-${visitCounter++}`,
    segmentText,
    startSeconds: 30,
    checklistItems: checklist(),
    activeQuestion,
    ...extra,
  });
}

function withDeterministicOnly(run: () => Promise<void>): () => Promise<void> {
  return async () => {
    const prev = process.env.DEMO_FORCE_MOCK;
    process.env.DEMO_FORCE_MOCK = '1';
    try {
      await run();
    } finally {
      if (prev === undefined) delete process.env.DEMO_FORCE_MOCK;
      else process.env.DEMO_FORCE_MOCK = prev;
    }
  };
}

test('answer cue after a question: only a clear reply opener or homeowner phrase counts', () => {
  assert.equal(answerAfterQuestionShowsSpeakerChange('Bei 1 Stunde.'), false);
  assert.equal(answerAfterQuestionShowsSpeakerChange('Dreiundsechzig'), false);
  assert.equal(answerAfterQuestionShowsSpeakerChange(''), false);
  assert.equal(answerAfterQuestionShowsSpeakerChange('Ja, 16.06.2006.'), true);
  assert.equal(answerAfterQuestionShowsSpeakerChange('Nein, haben wir nicht.'), true);
  assert.equal(answerAfterQuestionShowsSpeakerChange('Bei uns sind das zehn kWp.'), true);
  assert.equal(answerAfterQuestionShowsSpeakerChange('Ähm, ja, zehn kWp.'), true);
});

test(
  "server: the asker's own trailing words never tick the question they just asked",
  withDeterministicOnly(async () => {
    const selfAnswered = await turn(
      'Welche Anlagengröße in kWh ist gewünscht? Bei 1 Stunde.',
      SIZE_Q,
    );
    assert.equal(selfAnswered.skipped, false);
    assert.deepEqual(
      selfAnswered.patches.map((p) => p.itemId),
      [],
      'no patch at all: neither the asked item nor the kWh item',
    );

    const questionOnly = await turn('Welche Anlagengröße in kWh ist gewünscht?', SIZE_Q);
    assert.equal(questionOnly.patches.length, 0);
    assert.equal(questionOnly.segment?.speaker, 'consultant');

    const fragmentOnly = await turn('Eine Stunde.', SIZE_Q);
    assert.equal(fragmentOnly.patches.length, 0);

    // Unpunctuated W-question (no "?" from speech-to-text) + trailing words: same rule.
    const unpunctuated = await turn('Welche Anlagengröße ist gewünscht bei 10 kWp', SIZE_Q);
    assert.equal(
      unpunctuated.patches.some((p) => p.itemId === 'conv_system_size'),
      false,
    );
  }),
);

test(
  'server: a bare value right after the own question is only a proposal (hedged), never a tick',
  withDeterministicOnly(async () => {
    const fuse = await turn('Wie viel Ampere hat die Hauptsicherung? Dreiundsechzig', {
      itemId: 'main_fuse_rating',
      label: 'Hauptsicherung / SLS-Nennstrom (A)',
      question: 'Wie viel Ampere hat die Hauptsicherung?',
    });
    const p = fuse.patches.find((x) => x.itemId === 'main_fuse_rating');
    assert.ok(p);
    assert.equal(p.proposedValue, '63 A');
    assert.equal(p.hedged, true, 'shown as "Vorschlag", the consultant confirms with OK');
  }),
);

test(
  'server: real answers stay instant (next segment, speaker change inside the segment, solo notes)',
  withDeterministicOnly(async () => {
    const nextSegment = await turn('Ja, 16.06.2006.', DOB_Q, {
      recentSegments: [
        {
          timestamp: '00:28',
          speaker: 'Berater (Solo-Notiz)',
          text: 'Wie lautet Ihr Geburtsdatum?',
        },
      ],
    });
    const dob = nextSegment.patches.find((p) => p.itemId === 'conv_date_of_birth');
    assert.equal(dob?.nextStatus, 'filled');
    assert.equal(dob?.hedged, undefined);

    const inline = await turn('Wie lautet Ihr Geburtsdatum? Ja, 16.06.2006.', DOB_Q);
    const inlineDob = inline.patches.find((p) => p.itemId === 'conv_date_of_birth');
    assert.equal(inlineDob?.nextStatus, 'filled');
    assert.equal(inlineDob?.hedged, undefined);
    assert.equal(inlineDob?.speakerRole, 'Kunde', 'the answer after "Ja," is the other person');
    assert.ok(!/\?/.test(inlineDob?.verbatimQuote ?? ''), 'quote comes from the answer part');

    const solo = await turn('Anlagengröße 10 kWp.', SIZE_Q, { recordingMode: 'solo_notes' });
    const soloSize = solo.patches.find((p) => p.itemId === 'conv_system_size');
    assert.equal(soloSize?.nextStatus, 'filled');
    assert.equal(soloSize?.proposedValue, '10 kWp');

    const soloInline = await turn('Welche Anlagengröße ist gewünscht? 10 kWp.', SIZE_Q, {
      recordingMode: 'solo_notes',
    });
    const soloInlineSize = soloInline.patches.find((p) => p.itemId === 'conv_system_size');
    assert.equal(soloInlineSize?.nextStatus, 'filled', 'own notes: question and answer in one go');
    assert.equal(soloInlineSize?.hedged, undefined);
  }),
);

test(
  'server: answers to other questions in the same segment are unchanged',
  withDeterministicOnly(async () => {
    const plain = await turn('Das Haus steht nicht unter Denkmalschutz.', SIZE_Q);
    assert.equal(plain.patches.find((p) => p.itemId === 'listed_building')?.proposedValue, 'Nein');

    const mixed = await turn(
      'Welche Anlagengröße in kWp ist gewünscht? Das Haus steht übrigens nicht unter Denkmalschutz.',
      SIZE_Q,
    );
    assert.equal(mixed.patches.find((p) => p.itemId === 'listed_building')?.proposedValue, 'Nein');
    assert.equal(
      mixed.patches.some((p) => p.itemId === 'conv_system_size'),
      false,
    );
  }),
);

test("server verifier: an LLM quote from the question part or the asker's tail is dropped", async () => {
  const realFetch = globalThis.fetch;
  const savedEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    DEMO_FORCE_MOCK: process.env.DEMO_FORCE_MOCK,
  };
  process.env.GEMINI_API_KEY = 'test-key-not-real';
  delete process.env.DEMO_FORCE_MOCK;
  let llmPayload: unknown = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes('generativelanguage.googleapis.com')) return realFetch(input, init);
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(llmPayload) }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  try {
    llmPayload = {
      speaker: 'Kunde',
      updates: [
        { itemId: 'conv_system_size', proposedValue: '1 kWp', verbatimQuote: 'Bei 1 Stunde' },
        {
          itemId: 'conv_annual_consumption',
          proposedValue: 'kWh',
          verbatimQuote: 'Welche Anlagengröße in kWh',
        },
      ],
    };
    let early: LiveVoiceTurnResult | null = null;
    const final = await turn('Welche Anlagengröße in kWh ist gewünscht? Bei 1 Stunde.', SIZE_Q, {
      onEarlyResult: (r) => {
        early = r;
      },
    });
    assert.ok(early, 'two-phase path ran');
    assert.equal((early as LiveVoiceTurnResult).patches.length, 0, 'no early tick');
    assert.equal(final.patches.length, 0, 'LLM result is dropped by the verifier');

    // The other person answers after the "?": the LLM answer stays and ticks.
    llmPayload = {
      speaker: 'Kunde',
      updates: [
        { itemId: 'conv_system_size', proposedValue: '10 kWp', verbatimQuote: 'Ja, so 10 kWp' },
      ],
    };
    const answered = await turn('Welche Anlagengröße ist gewünscht? Ja, so 10 kWp.', SIZE_Q);
    const size = answered.patches.find((p) => p.itemId === 'conv_system_size');
    assert.equal(size?.nextStatus, 'filled');
    assert.equal(size?.proposedValue, '10 kWp');
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

function dobTarget(): ActiveQuestionTarget {
  return {
    id: 'conv_date_of_birth',
    label: 'Geburtsdatum',
    questionText: 'Wie lautet Ihr Geburtsdatum?',
    itemType: 'Freetext',
    status: 'missing',
    value: [],
  };
}

function sizeTarget(): ActiveQuestionTarget {
  return {
    id: 'conv_system_size',
    label: 'Anlagengröße (kWp)',
    questionText: 'Welche Anlagengröße in kWp ist gewünscht?',
    itemType: 'Freetext',
    status: 'missing',
    value: [],
  };
}

test('browser instant match: own question + trailing words never ticks; real answers still do', () => {
  const sameSlice = 'Wie lautet Ihr Geburtsdatum? 16. Juni 2006';
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: sameSlice,
      latestSliceText: sameSlice,
      startSeconds: 30,
      activeQuestion: dobTarget(),
    }),
    null,
  );

  const sizeSlice = 'Welche Anlagengröße in kWp ist gewünscht? 10 kWp';
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: sizeSlice,
      latestSliceText: sizeSlice,
      startSeconds: 30,
      activeQuestion: sizeTarget(),
    }),
    null,
  );
  const unpunctuated = 'welche Anlagengröße in kWp ist gewünscht 10 kWp';
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: unpunctuated,
      latestSliceText: unpunctuated,
      startSeconds: 30,
      activeQuestion: sizeTarget(),
    }),
    null,
  );

  // Own notes: question and answer in one phrase count.
  const solo = tryInstantMatchActiveQuestion({
    rollingWindowText: sizeSlice,
    latestSliceText: sizeSlice,
    startSeconds: 30,
    activeQuestion: sizeTarget(),
    speakerHint: 'Berater (Solo-Notiz)',
    soloNotes: true,
  });
  assert.equal(solo?.nextStatus, 'filled');
  assert.equal(solo?.proposedValue, '10 kWp');

  // The customer answers in the next phrase: instant as before.
  const nextPhrase = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Welche Anlagengröße in kWp ist gewünscht? 10 kWp',
    latestSliceText: '10 kWp',
    startSeconds: 32,
    activeQuestion: sizeTarget(),
  });
  assert.equal(nextPhrase?.nextStatus, 'filled');
  assert.equal(nextPhrase?.proposedValue, '10 kWp');

  // Speaker change after the "?" in the same phrase ("Ja, …"): instant as before.
  const withCue = 'Welche Anlagengröße in kWp ist gewünscht? Ja, 10 kWp';
  const cue = tryInstantMatchActiveQuestion({
    rollingWindowText: withCue,
    latestSliceText: withCue,
    startSeconds: 30,
    activeQuestion: sizeTarget(),
  });
  assert.equal(cue?.nextStatus, 'filled');
  assert.equal(cue?.proposedValue, '10 kWp');
});

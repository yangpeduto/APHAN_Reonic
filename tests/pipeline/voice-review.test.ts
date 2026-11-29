import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_FORCE_MOCK = '1';

const { validateVoiceReviewChanges, runVoiceReview, locateQuote } =
  await import('../../server/voice-review.ts');
const { validateVoiceReviewBody, InputError } = await import('../../server/security.ts');

type Seg = { startSeconds: number; speaker: string; text: string };
type Item = Parameters<typeof validateVoiceReviewChanges>[1]['items'][number];

function seg(startSeconds: number, text: string, speaker = 'Kunde'): Seg {
  return { startSeconds, speaker, text };
}

function item(id: string, label: string, extra: Partial<Item> = {}): Item {
  return { id, label, status: 'missing', value: [], source: 'none', humanEdited: false, ...extra };
}

// Real turns from a field visit (29.11.2026). Speaker labels from the app are unreliable.
const STROM_FRAGMENT: Seg[] = [
  seg(10, 'Und wie genau sieht es mit dem jährlichen Stromverbrauch aus?', 'Berater'),
  seg(14, 'Das wäre auch ganz gut.', 'Kunde'),
  seg(16, 'zu wissen', 'Kunde'),
  seg(18, 'So, ich bin mir da unsicher.', 'Kunde'),
  seg(21, 'Ja, ich verstehe, ich verstehe.', 'Berater'),
];

test('a value whose quote is not in the transcript is rejected', () => {
  const items = [item('strom', 'Jährlicher Stromverbrauch (kWh)')];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: '4500 kWh',
        quote: 'etwa 4500 Kilowattstunden',
        reason: 'x',
      },
    ],
    { segments: STROM_FRAGMENT, items },
  );
  assert.equal(out.changes.length, 0);
  assert.equal(out.rejected[0]?.why, 'quote_not_in_transcript');
});

test("the consultant's own question is never the evidence", () => {
  const segments = [seg(5, 'Wie hoch ist ihr jährlicher Stromverbrauch?', 'Berater')];
  const items = [item('strom', 'Jährlicher Stromverbrauch (kWh)')];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: 'jährlicher Stromverbrauch',
        quote: 'ihr jährlicher Stromverbrauch',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(out.changes.length, 0);
  assert.equal(out.rejected[0]?.why, 'quote_is_question');
});

test('filler and half sentences never set a value, even stitched across two turns', () => {
  const items = [item('strom', 'Jährlicher Stromverbrauch (kWh)')];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: 'Das wäre auch ganz gut',
        quote: 'Das wäre auch ganz gut zu wissen',
        reason: 'x',
      },
    ],
    { segments: STROM_FRAGMENT, items },
  );
  assert.equal(out.changes.length, 0);
  assert.equal(out.rejected[0]?.why, 'quote_is_filler');
  // The stitched quote itself is found (fragments cut into two turns).
  assert.deepEqual(locateQuote(STROM_FRAGMENT, 'Das wäre auch ganz gut zu wissen'), {
    start: 1,
    end: 2,
  });

  const fragment = validateVoiceReviewChanges(
    [{ itemId: 'strom', action: 'add', value: 'zum', quote: 'zum äh', reason: 'x' }],
    { segments: [seg(3, 'zum äh')], items },
  );
  assert.equal(fragment.changes.length, 0);
});

test('a senseless voice tick may be reverted without a quote', () => {
  const items = [
    item('strom', 'Jährlicher Stromverbrauch (kWh)', {
      status: 'filled',
      value: ['Das wäre auch ganz gut'],
      source: 'voice',
    }),
  ];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'revert',
        quote: '',
        reason: 'Bemerkung des Beraters, keine Antwort',
      },
    ],
    { segments: STROM_FRAGMENT, items },
  );
  assert.equal(out.changes.length, 1);
  assert.equal(out.changes[0]?.action, 'revert');
  assert.equal(out.changes[0]?.value, undefined);
});

test('human edits and photo values are never touched', () => {
  const segments = [
    seg(1, 'Wie hoch ist die Hauptsicherung?', 'Berater'),
    seg(4, 'Die hat 50 Ampere.'),
  ];
  const items = [
    item('fuse', 'Hauptsicherung (A)', {
      status: 'filled',
      value: ['63 A'],
      source: 'human',
      humanEdited: true,
    }),
    item('roof', 'Dacheindeckung', { status: 'filled', value: ['Biberschwanz'], source: 'photo' }),
  ];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'fuse',
        action: 'correct',
        value: '50 A',
        quote: 'Die hat 50 Ampere.',
        reason: 'x',
      },
      { itemId: 'fuse', action: 'revert', quote: '', reason: 'x' },
      { itemId: 'roof', action: 'revert', quote: '', reason: 'x' },
    ],
    { segments, items },
  );
  assert.equal(out.changes.length, 0);
  assert.deepEqual(
    out.rejected.map((r) => r.why),
    ['human_edited', 'human_edited', 'photo_value'],
  );
});

test('a bare number counts right after a question about that number, not out of the blue', () => {
  const asked = [seg(1, 'Wie viel kWp möchten Sie haben?', 'Berater'), seg(4, 'Ja 60')];
  const items = [item('size', 'Gewünschte Anlagengröße (kWp)')];
  const ok = validateVoiceReviewChanges(
    [{ itemId: 'size', action: 'add', value: '60 kWp', quote: 'Ja 60', reason: 'x' }],
    { segments: asked, items },
  );
  assert.equal(ok.changes.length, 1);
  assert.equal(ok.changes[0]?.value, '60 kWp');
  assert.equal(ok.changes[0]?.startSeconds, 4);

  const unasked = [seg(1, 'Wann wurde das Dach zuletzt gedeckt?', 'Berater'), seg(4, 'Ja 60')];
  const no = validateVoiceReviewChanges(
    [{ itemId: 'size', action: 'add', value: '60 kWp', quote: 'Ja 60', reason: 'x' }],
    { segments: unasked, items },
  );
  assert.equal(no.changes.length, 0);
  assert.equal(no.rejected[0]?.why, 'bare_number_without_question');
});

test('numbers of the value must be in the quote; implausible values stay a flagged proposal', () => {
  const segments = [
    seg(1, 'Wie hoch ist ihr jährlicher Stromverbrauch?', 'Berater'),
    seg(4, '400.000 Kilowattstunden für ein kleines Mini-Haus'),
    seg(7, 'Ist das richtig?', 'Berater'),
    seg(9, 'Ich glaube schon.'),
  ];
  const items = [item('strom', 'Jährlicher Stromverbrauch (kWh)')];
  const wrongNumber = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: '4000 kWh',
        quote: '400.000 Kilowattstunden',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(wrongNumber.rejected[0]?.why, 'value_number_not_in_quote');

  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: '400.000 kWh',
        quote: '400.000 Kilowattstunden',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(out.changes.length, 1);
  assert.equal(out.changes[0]?.hedged, true, '"Ich glaube schon" right after makes it vague');
  assert.ok(out.changes[0]?.plausibilityReason, 'implausible value carries its reason');
});

test('vague answers are marked hedged; yes/no needs a yes/no cue', () => {
  const segments = [
    seg(1, 'Wie hoch sind die äh jährliche Stromverbrauch in Kilowattstunden?', 'Berater'),
    seg(5, 'Ja, ungefähr 60 Kilowattstunden ist der jährliche Stromverbrauch.'),
    seg(9, 'Batteriespeicher Batteriespeicher sind auf jeden Fall gewünscht ja'),
  ];
  const items = [
    item('strom', 'Jährlicher Stromverbrauch (kWh)'),
    item('bat', 'Batteriespeicher gewünscht?'),
  ];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'strom',
        action: 'add',
        value: '60 kWh',
        quote: 'ungefähr 60 Kilowattstunden',
        reason: 'x',
      },
      {
        itemId: 'bat',
        action: 'add',
        value: 'Ja',
        quote: 'auf jeden Fall gewünscht ja',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(out.changes.length, 2);
  assert.equal(out.changes[0]?.hedged, true);
  assert.equal(out.changes[1]?.value, 'Ja');
  assert.equal(out.changes[1]?.hedged, false);
});

test('runVoiceReview without a key is honest: no changes, mode unavailable', async () => {
  const out = await runVoiceReview({
    visitId: 'v1',
    segments: STROM_FRAGMENT,
    items: [item('strom', 'Jährlicher Stromverbrauch (kWh)')],
  });
  assert.equal(out.mode, 'unavailable');
  assert.deepEqual(out.changes, []);
});

test('runVoiceReview filters the model output through the code rules', async () => {
  const out = await runVoiceReview(
    {
      visitId: 'v1',
      segments: STROM_FRAGMENT,
      items: [
        item('strom', 'Jährlicher Stromverbrauch (kWh)', {
          status: 'filled',
          value: ['Das wäre auch ganz gut'],
          source: 'voice',
        }),
      ],
    },
    {
      generate: async () => ({
        modelUsed: 'fake',
        data: {
          changes: [
            {
              itemId: 'strom',
              action: 'correct',
              value: 'unsicher',
              quote: 'Das wäre auch ganz gut',
              reason: 'x',
            },
            { itemId: 'strom', action: 'revert', quote: '', reason: 'Kunde ist unsicher' },
          ],
        },
      }),
    },
  );
  assert.equal(out.changes.length, 1);
  assert.equal(out.changes[0]?.action, 'revert');
  // The unproven correction falls back to a revert; the model's own revert is then a duplicate.
  assert.deepEqual(
    out.rejected.map((r) => r.why),
    ['quote_is_filler', 'duplicate_item'],
  );
});

test('a revert never silently drops a plainly stated number: it becomes a proposal', () => {
  const segments = [
    seg(1, 'Wie lautet das Geburtsdatum für den Netzantrag?', 'Berater'),
    seg(4, 'Ja, mein Geburtsdatum ist der 16.06.2006.', 'Berater'),
  ];
  const items = [
    item('geb', 'Wie lautet das Geburtsdatum für den Netzantrag?', {
      status: 'filled',
      value: ['16.06.2006'],
      source: 'voice',
    }),
  ];
  const out = validateVoiceReviewChanges(
    [{ itemId: 'geb', action: 'revert', quote: '', reason: 'Berater hat es gesagt' }],
    { segments, items },
  );
  assert.equal(out.changes[0]?.action, 'revert');
  assert.equal(out.changes[0]?.value, '16.06.2006');
  assert.equal(out.changes[0]?.quote, 'Ja, mein Geburtsdatum ist der 16.06.2006.');
});

test('yes/no with a qualifier may take its "kein" from the turns right before', () => {
  const segments = [
    seg(1, 'Geht es ein Leerrohr vom Dach in den Keller?', 'Berater'),
    seg(4, 'Ähm mein leider gibt es kein ähm Leerrohr und auch bis zum Keller.'),
    seg(7, 'Aber wir haben ein Lehrer'),
    seg(9, 'zum äh'),
    seg(11, 'Wie ist es noch mal von', 'Berater'),
    seg(13, 'von dem Dach bis zum Erdgeschoss'),
  ];
  const items = [
    item('leer', 'Gibt es ein Leerrohr vom Dach in den Keller?', {
      status: 'filled',
      value: ['Aber wir haben ein Lehrer'],
      source: 'voice',
    }),
  ];
  const out = validateVoiceReviewChanges(
    [
      {
        itemId: 'leer',
        action: 'correct',
        value: 'Nein, nur bis Erdgeschoss',
        quote: 'von dem Dach bis zum Erdgeschoss',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(out.changes[0]?.action, 'correct');
  assert.equal(out.changes[0]?.value, 'Nein, nur bis Erdgeschoss');
  // The unfinished "Wie ist es noch mal von" is a question, never evidence.
  const own = validateVoiceReviewChanges(
    [
      {
        itemId: 'leer',
        action: 'correct',
        value: 'Nein, nur bis Erdgeschoss',
        quote: 'Wie ist es noch mal von',
        reason: 'x',
      },
    ],
    { segments, items },
  );
  assert.equal(own.rejected[0]?.why, 'quote_is_question');
  assert.equal(own.changes[0]?.action, 'revert', 'unproven correction falls back to revert');
});

test('voice-review body: caps the transcript, unknown sources count as human', () => {
  const many = Array.from({ length: 450 }, (_, i) => ({
    startSeconds: i,
    speaker: 'Kunde',
    text: `Satz ${i}`,
  }));
  const body = validateVoiceReviewBody({
    visitId: 'v1',
    segments: many,
    items: [{ id: 'a', label: 'A', status: 'filled', value: ['x'], source: 'magic' }],
  });
  assert.equal(body.segments.length, 400);
  assert.equal(body.segments.at(-1)?.text, 'Satz 449', 'the newest segments are kept');
  assert.equal(body.items[0]?.source, 'human');
  assert.throws(() => validateVoiceReviewBody({ segments: [] }), InputError);
  assert.throws(() => validateVoiceReviewBody({ visitId: 'v', segments: 'x' }), InputError);
});

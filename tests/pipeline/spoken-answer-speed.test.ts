import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractDeterministicLiveTurn,
  type LiveChecklistTarget,
} from '../../server/live-voice-sync.ts';
import type { BrainstormChecklistItem } from '../../src/components/ui-brainstorming/brainstormingData.ts';
import { tryInstantMatchActiveQuestion } from '../../src/components/ui-brainstorming/liveRollingTranscript.ts';
import { getQuestionCardState } from '../../src/components/ui-brainstorming/nextQuestion.ts';
import {
  buildSpokenTickUndoEntry,
  decideSpokenAnswerHold,
  undoSpokenTicks,
} from '../../src/components/ui-brainstorming/spokenAnswerHold.ts';
import {
  isBareAcknowledgement,
  shapeSpokenAnswerPatch,
} from '../../src/components/ui-brainstorming/spokenAnswerShape.ts';
import {
  containsSpokenRetraction,
  isSpokenRetractionOnly,
} from '../../src/components/ui-brainstorming/spokenCorrection.ts';
import {
  isDateQuestionItem,
  parseSpokenGermanDate,
} from '../../src/components/ui-brainstorming/spokenDate.ts';

function item(
  id: string,
  label: string,
  extra: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    itemType: 'Freetext',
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

const BIRTH = item('birth', "Customer's date of birth");
const BIRTH_QUESTION = 'Wie lautet Ihr Geburtsdatum für den Netzantrag?';
const HERITAGE = item('listed_building', 'Steht das Gebäude unter Denkmalschutz?');

function filled(itemId: string, value: string, quote = value) {
  return {
    itemId,
    nextStatus: 'filled' as const,
    proposedValue: value,
    shortValue: value,
    verbatimQuote: quote,
  };
}

test('date: digits, month name and spoken words give the same value', () => {
  const forms = [
    'Ja, 16.06.2006.',
    '16.6.2006',
    'Ja, 16. Juni 2006.',
    'sechzehnter Juni zweitausendsechs',
    'Der sechzehnte sechste zweitausendsechs',
    // Gradium heard "Jahr" for "Ja" (measured 29.11.)
    'Jahr 16.06.2006',
  ];
  for (const form of forms) {
    assert.deepEqual(parseSpokenGermanDate(form), { kind: 'date', value: '16.06.2006' }, form);
  }
  assert.deepEqual(parseSpokenGermanDate('am ersten März neunzehnhundertachtundachtzig'), {
    kind: 'date',
    value: '01.03.1988',
  });
});

test('date: vague or broken dates are no complete answer', () => {
  for (const vague of ['Juni 2006', 'irgendwann 2006', '16. Juni', '30.02.2006', '16.06.20']) {
    assert.notEqual(parseSpokenGermanDate(vague)?.kind, 'date', vague);
  }
  assert.equal(parseSpokenGermanDate('Ja'), null);
  assert.equal(parseSpokenGermanDate('63 Ampere'), null);
  assert.ok(isDateQuestionItem(BIRTH));
  assert.ok(!isDateQuestionItem(HERITAGE));
});

test('date field: spoken answer is stored as one value; birth date is not a risky field', () => {
  const shaped = shapeSpokenAnswerPatch(
    BIRTH,
    BIRTH_QUESTION,
    filled('birth', 'Ja, 16. Juni 2006', 'Ja, 16. Juni 2006.'),
  );
  assert.equal(shaped?.proposedValue, '16.06.2006');
  assert.equal(shaped?.shortValue, '16.06.2006');
  // A clear date ticks off at once (no proposal).
  assert.equal(decideSpokenAnswerHold(BIRTH, shaped!, { segmentText: 'Ja, 16. Juni 2006.' }), null);
  // A date without day is only a proposal.
  const vague = shapeSpokenAnswerPatch(BIRTH, BIRTH_QUESTION, filled('birth', 'Im Juni 2006'));
  assert.equal(vague?.hedged, true);
  assert.equal(decideSpokenAnswerHold(BIRTH, vague!, { segmentText: 'Im Juni 2006.' }), 'hedged');
});

test('a bare "Ja" to a W-question is no answer, the card keeps the question', () => {
  assert.ok(isBareAcknowledgement('Ja.'));
  assert.ok(isBareAcknowledgement('Ja, genau'));
  assert.ok(!isBareAcknowledgement('Ja, 16.06.2006'));
  assert.equal(shapeSpokenAnswerPatch(BIRTH, BIRTH_QUESTION, filled('birth', 'Ja')), null);
  const timeline = item('timeline', 'Wann soll das Projekt umgesetzt werden?');
  assert.equal(
    shapeSpokenAnswerPatch(
      timeline,
      'Wann soll das Projekt umgesetzt werden?',
      filled('timeline', 'Ja'),
    ),
    null,
  );
  // Yes/no questions keep their "Ja".
  assert.equal(
    shapeSpokenAnswerPatch(
      HERITAGE,
      'Steht das Gebäude unter Denkmalschutz?',
      filled(HERITAGE.id, 'Ja'),
    )?.proposedValue,
    'Ja',
  );
});

test('self-correction: detected without the LLM, never mistaken for a plain answer', () => {
  for (const t of ['Ja, nee, doch nicht.', 'Moment, falsch.', 'Nein, warte.', 'Doch nicht.']) {
    assert.ok(isSpokenRetractionOnly(t), t);
  }
  for (const t of [
    'Nein.',
    'Ja nee.',
    'Moment.',
    'Nein, keinen Denkmalschutz.',
    'Ja, 16.06.2006.',
  ]) {
    assert.ok(!isSpokenRetractionOnly(t), t);
  }
  assert.ok(containsSpokenRetraction('Ja, 16.06.2006. Ja, nee, doch nicht.'));
  assert.ok(!containsSpokenRetraction('Wir haben einen Warmwasserspeicher.'));
});

test('self-correction in the same statement: the answer is only a dashed proposal', () => {
  const segmentText = 'Ja, 16.06.2006. Ja, nee, doch nicht.';
  // The server's early phase quotes only the answer part; the correction after it still counts.
  const patch = shapeSpokenAnswerPatch(
    BIRTH,
    BIRTH_QUESTION,
    filled('birth', 'Ja, 16.06.2006', 'Ja, 16.06.2006'),
  );
  assert.equal(decideSpokenAnswerHold(BIRTH, patch!, { segmentText }), 'hedged');
});

test('self-correction right after a tick: back to proposal, next question not answered', () => {
  // 1. "Ja, 16.06.2006" ticked the birth date, the card moved on to the next question.
  const ticked = {
    ...BIRTH,
    status: 'filled' as const,
    value: ['16.06.2006'],
    shortValue: '16.06.2006',
    evidenceIds: ['ev-seg1-birth'],
  };
  const undo = [buildSpokenTickUndoEntry(BIRTH, 'ev-seg1-birth', '16.06.2006', [])];
  const afterTick = getQuestionCardState([ticked, HERITAGE], 'all');
  assert.equal(afterTick.item?.id, HERITAGE.id);

  // 2. "Ja, nee, doch nicht": deterministic undo, the point waits as a proposal (not filled).
  assert.ok(isSpokenRetractionOnly('Ja, nee, doch nicht.'));
  const reverted = undoSpokenTicks([ticked, HERITAGE], [], undo);
  assert.deepEqual(reverted.undoneItemIds, ['birth']);
  const birthAfter = reverted.items.find((i) => i.id === 'birth')!;
  assert.equal(birthAfter.status, 'missing');
  const card = getQuestionCardState(reverted.items, 'all', null, new Set(['birth']));
  assert.equal(
    card.item?.id,
    HERITAGE.id,
    'proposal waits in the list, the card stays on the next question',
  );
});

test('server early phase: a clear date answer to the birth date question ticks at once', () => {
  const checklist: LiveChecklistTarget[] = [
    { id: 'birth', label: "Customer's date of birth", status: 'missing', value: [] },
  ];
  const det = extractDeterministicLiveTurn('Ja, 16.06.2006.', checklist, {
    activeQuestion: {
      itemId: 'birth',
      label: "Customer's date of birth",
      question: BIRTH_QUESTION,
    },
    recentSegments: [
      { timestamp: '00:10', speaker: 'Berater', text: 'Okay, wie lautet Ihr Geburtsdatum?' },
    ],
  });
  const upd = det.updates?.find((u) => u.itemId === 'birth');
  assert.ok(upd, 'answer found right after the question');
  const shaped = shapeSpokenAnswerPatch(
    BIRTH,
    BIRTH_QUESTION,
    filled('birth', String(upd!.proposedValue), String(upd!.verbatimQuote)),
  );
  assert.equal(shaped?.proposedValue, '16.06.2006');
});

test('in-speech match of a date: normalised value, waits for a stable interim result', () => {
  const match = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Ja, 16. Juni 2006',
    latestSliceText: 'Ja, 16. Juni 2006',
    startSeconds: 12,
    activeQuestion: {
      id: 'birth',
      label: "Customer's date of birth",
      questionText: BIRTH_QUESTION,
      status: 'missing',
      value: [],
    },
  });
  assert.equal(match?.proposedValue, '16.06.2006');
  assert.equal(match?.nextStatus, 'filled');
  assert.equal(match?.settleBeforeTick, true);
  assert.ok('Ja, 16. Juni 2006'.includes(match!.verbatimQuote));
  const partial = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Ja, 16. Juni 20',
    startSeconds: 12,
    activeQuestion: {
      id: 'birth',
      label: "Customer's date of birth",
      questionText: BIRTH_QUESTION,
      status: 'missing',
      value: [],
    },
  });
  assert.equal(partial, null, 'an unfinished year never ticks');
});

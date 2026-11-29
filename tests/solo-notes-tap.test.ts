import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideQuestionCardTap,
  isNoteQuestionStillOpen,
  pickSoloNoteQuestion,
  planAnswerFlush,
} from '../src/components/ui-brainstorming/soloNotesTap.ts';
import { getSpokenAnswerHoldDecision } from '../src/components/ui-brainstorming/spokenAnswerHold.ts';

const AREA = {
  itemId: 'conv_living_area',
  label: 'Wohnfläche',
  question: 'Wie groß ist die beheizte Wohnfläche in m²?',
};
const YEAR = {
  itemId: 'conv_building_year',
  label: 'Baujahr',
  question: 'In welchem Jahr wurde das Haus gebaut?',
};

test('own notes: the second tap evaluates the answer instead of stopping the recording', () => {
  assert.equal(decideQuestionCardTap({ isListening: false, recordingMode: 'solo_notes' }), 'start');
  assert.equal(
    decideQuestionCardTap({ isListening: true, recordingMode: 'solo_notes' }),
    'flush_answer',
  );
});

test('conversation mode keeps tap to stop', () => {
  assert.equal(decideQuestionCardTap({ isListening: true, recordingMode: 'conversation' }), 'stop');
  assert.equal(decideQuestionCardTap({ isListening: true, recordingMode: undefined }), 'stop');
  assert.equal(
    decideQuestionCardTap({ isListening: false, recordingMode: 'conversation' }),
    'start',
  );
});

test('the tap flushes speech that no pause has cut yet', () => {
  // "140 Quadratmeter" and the tap right after the last syllable: no 460 ms pause yet.
  assert.equal(
    planAnswerFlush({
      inSpeech: true,
      heldSamples: 22_400,
      minSpeechSamples: 4800,
      msSinceSpeechOnset: 1400,
    }),
    'seal',
  );
});

test('nothing said: the tap sends nothing and keeps listening', () => {
  assert.equal(
    planAnswerFlush({
      inSpeech: false,
      heldSamples: 0,
      minSpeechSamples: 4800,
      msSinceSpeechOnset: 0,
    }),
    'nothing',
  );
  // A click that crossed the speech gate long enough ago but holds almost no audio: no answer.
  assert.equal(
    planAnswerFlush({
      inSpeech: true,
      heldSamples: 1200,
      minSpeechSamples: 4800,
      msSinceSpeechOnset: 400,
    }),
    'drop',
  );
});

test('speech begun right at the tap is the next answer and is not cut in two', () => {
  assert.equal(
    planAnswerFlush({
      inSpeech: true,
      heldSamples: 7000,
      minSpeechSamples: 4800,
      msSinceSpeechOnset: 120,
    }),
    'nothing',
  );
});

test('the answer stays bound to the question shown when he began to speak', () => {
  // A late result of an earlier note moved the card to the year while he answered the area.
  const open = new Set(['conv_living_area', 'conv_building_year']);
  assert.deepEqual(
    pickSoloNoteQuestion(AREA, YEAR, (id) => open.has(id)),
    AREA,
  );
});

test('once that question is answered, the next note belongs to the card question', () => {
  // "140 Quadratmeter … 1984" in one go: the first note ticked the area, the card shows the year.
  const open = new Set(['conv_building_year']);
  assert.deepEqual(
    pickSoloNoteQuestion(AREA, YEAR, (id) => open.has(id)),
    YEAR,
  );
  assert.deepEqual(
    pickSoloNoteQuestion(undefined, YEAR, () => true),
    YEAR,
  );
  assert.equal(
    pickSoloNoteQuestion(undefined, null, () => true),
    null,
  );
});

test('open means: not filled, not edited by hand, no proposal waiting for OK', () => {
  assert.equal(isNoteQuestionStillOpen({ status: 'missing' }, false), true);
  assert.equal(isNoteQuestionStillOpen({ status: 'needs_human' }, false), true);
  assert.equal(isNoteQuestionStillOpen({ status: 'filled' }, false), false);
  assert.equal(isNoteQuestionStillOpen({ status: 'missing', humanEdited: true }, false), false);
  assert.equal(isNoteQuestionStillOpen({ status: 'missing' }, true), false);
  assert.equal(isNoteQuestionStillOpen(undefined, false), false);
});

test('a clear own note ticks at once, a vague one stays a proposal', () => {
  const area = {
    id: 'conv_living_area',
    label: 'Wie groß ist die beheizte Wohnfläche in m²?',
    status: 'missing' as const,
    value: [],
    shortValue: '',
  };
  const patch = {
    itemId: 'conv_living_area',
    nextStatus: 'filled' as const,
    proposedValue: '140 m²',
    shortValue: '140 m²',
    verbatimQuote: '140 Quadratmeter',
  };
  assert.equal(getSpokenAnswerHoldDecision(area, patch, { segmentText: '140 Quadratmeter' }), null);
  assert.equal(
    getSpokenAnswerHoldDecision(
      area,
      { ...patch, verbatimQuote: 'so ungefähr 140 Quadratmeter' },
      { segmentText: 'so ungefähr 140 Quadratmeter' },
    )?.reason,
    'hedged',
  );
});

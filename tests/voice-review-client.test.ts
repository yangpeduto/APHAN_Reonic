import test from 'node:test';
import assert from 'node:assert/strict';
import type { PendingAnswer } from '../src/components/ui-brainstorming/AnswerProposal.tsx';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  applyVoiceReviewChanges,
  buildVoiceReviewRequest,
  type VoiceReviewChange,
} from '../src/components/ui-brainstorming/voiceReview.ts';
import { shouldRunVoiceReview } from '../src/components/ui-brainstorming/useVoiceReview.ts';

const VISIT = 'visit-1';

function item(id: string, extra: Partial<BrainstormChecklistItem> = {}): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'house' as BrainstormChecklistItem['zoneId'],
    scopes: [],
    itemType: 'Freetext',
    label: `Frage ${id}`,
    shortValue: '',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...extra,
  };
}

const evidence: Record<string, BrainstormEvidence> = {
  'ev-live-strom': {
    id: 'ev-live-strom',
    type: 'transcript',
    title: 'Kunde · Live-Gespräch (gemini)',
    slotLabel: 'Ton 00:14',
  },
  'ev-pipeline-bau': {
    id: 'ev-pipeline-bau',
    type: 'transcript',
    title: 'Transkript · Kunde',
    slotLabel: '00:42',
  },
  'ev-photo-roof': { id: 'ev-photo-roof', type: 'photo', title: 'Dach', slotLabel: 'Foto 1' },
};

const transcript = [
  {
    id: 's1',
    speaker: 'consultant' as const,
    startSeconds: 10,
    timestamp: '00:10',
    text: 'Und wie sieht es mit dem Stromverbrauch aus?',
  },
  {
    id: 's2',
    speaker: 'homeowner' as const,
    startSeconds: 14,
    timestamp: '00:14',
    text: 'Das wäre auch ganz gut.',
  },
];

function state() {
  const items = [
    item('strom', {
      status: 'filled',
      value: ['Das wäre auch ganz gut'],
      shortValue: 'Das wäre auch ganz gut',
      evidenceIds: ['ev-live-strom'],
    }),
    item('bau', {
      status: 'filled',
      value: ['1945'],
      shortValue: '1945',
      evidenceIds: ['ev-pipeline-bau'],
    }),
    item('roof', { status: 'filled', value: ['Biberschwanz'], evidenceIds: ['ev-photo-roof'] }),
    item('fuse', {
      status: 'filled',
      value: ['63 A'],
      humanEdited: true,
      evidenceIds: ['ev-live-strom'],
    }),
    item('bat'),
    item('sig', { itemType: 'Signature', label: 'Unterschrift Kunde' }),
  ];
  const request = buildVoiceReviewRequest({
    visitId: VISIT,
    items,
    evidenceMap: evidence,
    pendingAnswers: [],
    transcript,
  })!;
  return { items, request };
}

function apply(
  items: BrainstormChecklistItem[],
  changes: VoiceReviewChange[],
  snapshot: Map<string, string>,
  pendingAnswers: PendingAnswer[] = [],
) {
  return applyVoiceReviewChanges({
    visitId: VISIT,
    reviewId: 'r1',
    items,
    evidenceMap: evidence,
    pendingAnswers,
    changes,
    snapshot,
    questionFor: (i) => i.label,
  });
}

test('request: only live spoken values are "voice"; pipeline, photo, human and signatures are protected', () => {
  const { request } = state();
  const sources = Object.fromEntries(request.body.items.map((i) => [i.id, i.source]));
  assert.deepEqual(sources, {
    strom: 'voice',
    bau: 'human',
    roof: 'photo',
    fuse: 'human',
    bat: 'none',
  });
  assert.equal(request.body.segments[1]?.speaker, 'Kunde');
});

test('revert: a senseless spoken tick goes back to open, no proposal, no tick', () => {
  const { items, request } = state();
  const out = apply(
    items,
    [{ itemId: 'strom', action: 'revert', quote: '', reason: 'Füllsatz' }],
    request.snapshot,
  );
  const strom = out.items.find((i) => i.id === 'strom')!;
  assert.equal(strom.status, 'missing');
  assert.deepEqual(strom.value, []);
  assert.deepEqual(strom.evidenceIds, []);
  assert.equal(out.proposals.length, 0);
  assert.deepEqual(out.reopened, [{ itemId: 'strom', value: 'Das wäre auch ganz gut' }]);
});

test('human edits, photo values and pipeline values are never touched', () => {
  const { items, request } = state();
  const out = apply(
    items,
    [
      { itemId: 'fuse', action: 'revert', quote: '', reason: 'x' },
      { itemId: 'roof', action: 'correct', value: 'Ziegel', quote: 'Ziegel', reason: 'x' },
      { itemId: 'bau', action: 'revert', quote: '', reason: 'x' },
      { itemId: 'sig', action: 'add', value: 'Ja', quote: 'ja', reason: 'x' },
    ],
    request.snapshot,
  );
  assert.equal(out.items, items, 'items unchanged');
  assert.equal(out.proposals.length, 0);
});

test('correct and add only ever become dashed proposals; implausible ones carry the reason', () => {
  const { items, request } = state();
  const out = apply(
    items,
    [
      {
        itemId: 'strom',
        action: 'correct',
        value: '400.000 kWh',
        quote: '400.000 Kilowattstunden',
        reason: 'x',
        startSeconds: 14,
        plausibilityReason: 'Ungewöhnlich hoch',
      },
      {
        itemId: 'bat',
        action: 'add',
        value: 'Ja',
        quote: 'auf jeden Fall gewünscht ja',
        reason: 'x',
        startSeconds: 75,
      },
    ],
    request.snapshot,
  );
  assert.equal(out.items.find((i) => i.id === 'strom')!.status, 'missing', 'wrong tick reopened');
  assert.equal(out.items.find((i) => i.id === 'bat')!.status, 'missing', 'no tick for an add');
  const [strom, bat] = out.proposals;
  assert.equal(strom?.holdReason, 'implausible');
  assert.equal(strom?.previousAnswer, 'Das wäre auch ganz gut');
  assert.equal(bat?.holdReason, 'hedged');
  assert.equal(bat?.timestamp, '01:15');
  assert.ok(out.evidence[bat!.evidenceId], 'proposal has its quote as evidence');
});

test('a point that changed since the request is left alone', () => {
  const { items, request } = state();
  // The consultant answered "bat" by hand while the review was running.
  const newer = items.map((i) =>
    i.id === 'bat' ? { ...i, status: 'filled' as const, value: ['Nein'], humanEdited: true } : i,
  );
  const out = apply(
    newer,
    [{ itemId: 'bat', action: 'add', value: 'Ja', quote: 'ja', reason: 'x' }],
    request.snapshot,
  );
  assert.equal(out.proposals.length, 0);
});

test('revert of a waiting proposal drops it; confirm changes nothing visible', () => {
  const { items } = state();
  const pending: PendingAnswer = {
    visitId: VISIT,
    itemId: 'bat',
    question: 'Batteriespeicher?',
    answer: 'zum',
    proposedValue: 'zum',
    quote: 'zum äh',
    speakerLabel: 'Kunde',
    timestamp: '00:20',
    evidenceId: 'ev-x-bat',
    holdReason: 'hedged',
  };
  const request = buildVoiceReviewRequest({
    visitId: VISIT,
    items,
    evidenceMap: evidence,
    pendingAnswers: [pending],
    transcript,
  })!;
  assert.equal(request.body.items.find((i) => i.id === 'bat')?.pendingValue, 'zum');
  const out = apply(
    items,
    [
      { itemId: 'bat', action: 'revert', quote: '', reason: 'Halbsatz' },
      {
        itemId: 'strom',
        action: 'confirm',
        value: 'Das wäre auch ganz gut',
        quote: 'x',
        reason: 'x',
      },
    ],
    request.snapshot,
    [pending],
  );
  assert.deepEqual(out.dropProposalItemIds, ['bat']);
  assert.deepEqual(out.confirmedItemIds, ['strom']);
  assert.equal(out.items, items);
});

test('scheduling: one at a time, interval only on new answers, once after the recording stops', () => {
  const base = {
    inFlight: false,
    isOffline: false,
    hadVoiceActivity: true,
    answerFingerprint: 'strom=60',
    lastAnswerFingerprint: 'strom=60',
    segmentCount: 10,
    lastSegmentCount: 10,
  };
  assert.equal(shouldRunVoiceReview({ ...base, trigger: 'interval' }), false, 'no new answer');
  assert.equal(
    shouldRunVoiceReview({ ...base, trigger: 'interval', answerFingerprint: 'strom=60\nbat=Ja' }),
    true,
  );
  assert.equal(
    shouldRunVoiceReview({ ...base, trigger: 'interval', answerFingerprint: 'x', inFlight: true }),
    false,
  );
  assert.equal(
    shouldRunVoiceReview({ ...base, trigger: 'interval', answerFingerprint: 'x', isOffline: true }),
    false,
  );
  assert.equal(
    shouldRunVoiceReview({ ...base, trigger: 'settled', segmentCount: 12 }),
    true,
    'transcript grew',
  );
  assert.equal(shouldRunVoiceReview({ ...base, trigger: 'settled' }), false, 'nothing new');
  assert.equal(
    shouldRunVoiceReview({
      ...base,
      trigger: 'settled',
      segmentCount: 12,
      hadVoiceActivity: false,
    }),
    false,
  );
});

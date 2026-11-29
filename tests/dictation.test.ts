import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DICTATION_SAMPLE_RATE,
  appendFinalPhrase,
  commitDictationDraft,
  composeDictatedValue,
  createDictationSegmenter,
  joinSpoken,
  pickDictationEngine,
  rebaseDictationDraft,
  splitRecognitionResults,
  startDictationDraft,
} from '../src/components/ui-brainstorming/dictationLogic.ts';
import {
  DICTATION_RELEASE_GUARD_MS,
  beginDictationHold,
  createDictationFrameGate,
  getLiveVisitMicStream,
  isDictationHoldActive,
  publishVisitMicStream,
  resetDictationSessionForTests,
} from '../src/components/ui-brainstorming/dictationSession.ts';

test('dictation: spoken text is appended to what already stands in the field', () => {
  let draft = startDictationDraft('Zählerschrank im Keller');
  draft = { ...draft, interim: 'mit alter' };
  assert.equal(composeDictatedValue(draft), 'Zählerschrank im Keller mit alter');
  draft = appendFinalPhrase(draft, '  mit alter\nHolztafel ');
  assert.equal(composeDictatedValue(draft), 'Zählerschrank im Keller mit alter Holztafel');
  assert.equal(draft.interim, '');
});

test('dictation: interim text is replaced, never accumulated', () => {
  const base = startDictationDraft('');
  const steps = ['gas', 'Gasheizung', 'Gasheizung von 1998'].map((interim) =>
    composeDictatedValue({ ...base, interim }),
  );
  assert.deepEqual(steps, ['gas', 'Gasheizung', 'Gasheizung von 1998']);
});

test('dictation: spacing keeps typed text intact and adds no double spaces', () => {
  assert.equal(joinSpoken('', 'Hallo'), 'Hallo');
  assert.equal(joinSpoken('Dach ', 'Süd'), 'Dach Süd');
  assert.equal(joinSpoken('Dach', '. Süd'), 'Dach. Süd');
  assert.equal(joinSpoken('Dach', '   '), 'Dach');
});

test('dictation: browser results split into finals and interim', () => {
  const out = splitRecognitionResults([
    { isFinal: true, transcript: 'Der Hausanschluss ' },
    { isFinal: true, transcript: ' hat 63 Ampere' },
    { isFinal: false, transcript: ' und ist' },
    { isFinal: false, transcript: ' verplombt' },
  ]);
  assert.deepEqual(out.finals, ['Der Hausanschluss', 'hat 63 Ampere']);
  assert.equal(out.interim, 'und ist verplombt');
});

test('dictation: Android repeating a growing final phrase does not duplicate text', () => {
  const out = splitRecognitionResults([
    { isFinal: true, transcript: 'drei' },
    { isFinal: true, transcript: 'drei Personen' },
    { isFinal: true, transcript: 'drei Personen im Haushalt' },
  ]);
  assert.deepEqual(out.finals, ['drei Personen im Haushalt']);
});

test('dictation: a manual edit wins and earlier results are not written again', () => {
  const results = [
    { isFinal: true, transcript: 'sechzig Ampere' },
    { isFinal: true, transcript: 'im Keller' },
  ];
  // The user corrects "sechzig Ampere" to "63 A" after the first result.
  const draft = rebaseDictationDraft('63 A');
  const after = splitRecognitionResults(results, 1);
  assert.equal(composeDictatedValue({ ...draft, ...after }), '63 A im Keller');
});

test('dictation: a restarted recognition session keeps everything said before', () => {
  let draft = startDictationDraft('Dach');
  draft = { ...draft, finals: ['nach Süden'], interim: 'ohne' };
  draft = commitDictationDraft(draft);
  assert.deepEqual(draft, { base: 'Dach nach Süden', finals: [], interim: '' });
});

test('dictation: with a running visit recording the browser recognizer is never chosen', () => {
  assert.equal(
    pickDictationEngine({
      hasLiveVisitStream: true,
      hasBrowserRecognition: true,
      canCaptureAudio: true,
    }),
    'visit-stream',
  );
  assert.equal(
    pickDictationEngine({
      hasLiveVisitStream: false,
      hasBrowserRecognition: true,
      canCaptureAudio: true,
    }),
    'browser',
  );
  assert.equal(
    pickDictationEngine({
      hasLiveVisitStream: false,
      hasBrowserRecognition: false,
      canCaptureAudio: true,
    }),
    'own-mic',
  );
  assert.equal(
    pickDictationEngine({
      hasLiveVisitStream: false,
      hasBrowserRecognition: false,
      canCaptureAudio: false,
    }),
    null,
  );
});

test('dictation: only a live recording stream is shared, an ended one is not', () => {
  resetDictationSessionForTests();
  assert.equal(getLiveVisitMicStream(), null);
  const track = { readyState: 'live' };
  const stream = { active: true, getAudioTracks: () => [track] };
  publishVisitMicStream(stream);
  assert.equal(getLiveVisitMicStream<typeof stream>(), stream);
  track.readyState = 'ended';
  assert.equal(getLiveVisitMicStream(), null);
  resetDictationSessionForTests();
});

test('dictation hold: stays active until the last dictation ends plus a short guard', () => {
  resetDictationSessionForTests();
  assert.equal(isDictationHoldActive(1_000), false);
  const releaseA = beginDictationHold();
  const releaseB = beginDictationHold();
  releaseA(2_000);
  releaseA(9_000); // double release must not end the other hold
  assert.equal(isDictationHoldActive(2_500), true);
  releaseB(3_000);
  assert.equal(isDictationHoldActive(3_000 + DICTATION_RELEASE_GUARD_MS - 1), true);
  assert.equal(isDictationHoldActive(3_000 + DICTATION_RELEASE_GUARD_MS), false);
  resetDictationSessionForTests();
});

/**
 * Miniature of the frame loop in useContinuousVoiceCopilot: frames are collected into an
 * utterance and sealed utterances go to the conversation analysis (which may tick questions).
 */
test('dictation hold: dictated frames never reach the conversation analysis', () => {
  resetDictationSessionForTests();
  const analysed: string[][] = [];
  let utterance: string[] = [];
  const gate = createDictationFrameGate({
    sealBefore: () => {
      if (utterance.length > 0) analysed.push(utterance);
      utterance = [];
    },
    discardHeld: () => {
      utterance = [];
    },
  });
  const onFrame = (label: string, nowMs: number) => {
    if (gate(nowMs)) return;
    utterance.push(label);
  };

  onFrame('Kunde: wir sind', 100);
  onFrame('Kunde: vier Personen', 200);
  const release = beginDictationHold();
  onFrame('Berater diktiert: 63 Ampere', 300);
  onFrame('Berater diktiert: im Keller', 400);
  release(500);
  onFrame('Nachhall des Diktats', 500 + DICTATION_RELEASE_GUARD_MS - 1);
  onFrame('Kunde: Baujahr 1998', 500 + DICTATION_RELEASE_GUARD_MS + 10);
  if (utterance.length > 0) analysed.push(utterance);

  assert.deepEqual(analysed, [
    ['Kunde: wir sind', 'Kunde: vier Personen'],
    ['Kunde: Baujahr 1998'],
  ]);
  assert.equal(JSON.stringify(analysed).includes('diktiert'), false);
  resetDictationSessionForTests();
});

test('dictation segmenter: cuts phrases at pauses and drops pure silence', () => {
  const phrases: number[] = [];
  const seg = createDictationSegmenter((samples) => phrases.push(samples.length));
  const frame = new Int16Array(DICTATION_SAMPLE_RATE / 50); // 20 ms
  const feed = (ms: number, rms: number) => {
    for (let t = 0; t < ms; t += 20) seg.push(frame, rms, 20);
  };

  feed(1_000, 0.002); // room noise only
  assert.equal(phrases.length, 0);
  feed(1_200, 0.2); // first phrase
  feed(800, 0.002); // pause seals it
  assert.equal(phrases.length, 1);
  assert.ok(phrases[0] >= DICTATION_SAMPLE_RATE * 1.2, 'phrase keeps its speech and pre-roll');
  feed(600, 0.2); // second phrase, user taps stop while speaking
  seg.flush();
  assert.equal(phrases.length, 2);
  feed(100, 0.2); // too short to be a word
  seg.flush();
  assert.equal(phrases.length, 2);
  assert.equal(seg.silentForMs(), 0);
});

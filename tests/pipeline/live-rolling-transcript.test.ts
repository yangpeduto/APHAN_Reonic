import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRollingTranscriptStitcher,
  isSilentOrNoiseTranscript,
  stitchOverlappingTranscriptSlice,
  tryInstantMatchActiveQuestion,
  type ActiveQuestionTarget,
  type RollingTranscriptEntry,
} from '../../src/components/ui-brainstorming/liveRollingTranscript.ts';

test('stitchOverlappingTranscriptSlice deduplicates 1s boundary overlaps and heals mid-word cuts without text loss', () => {
  // 1. Classic 1-2 word overlap from 250 ms audio overlap across 1s slices
  const s1 = stitchOverlappingTranscriptSlice(
    'Also wir haben unten',
    'unten im Keller einen Warmwasserspeicher',
  );
  assert.equal(s1.mergedText, 'Also wir haben unten im Keller einen Warmwasserspeicher');
  assert.equal(s1.appendedText, 'im Keller einen Warmwasserspeicher');
  assert.equal(s1.overlapWordCount, 1);
  assert.equal(s1.wasDuplicate, false);

  // 2. Multi-word overlap even when STT placed an artificial period at the end of slice 1
  const s2 = stitchOverlappingTranscriptSlice(
    'Oben auf dem Hauptdach liegen.',
    'Auf dem Hauptdach liegen rote Biberschwanzziegel.',
  );
  assert.equal(s2.mergedText, 'Oben auf dem Hauptdach liegen rote Biberschwanzziegel.');
  assert.equal(s2.overlapWordCount, 4);

  // 3. Clipped compound word at the tail of slice 1 healed by full word in slice 2
  const s3 = stitchOverlappingTranscriptSlice(
    'Im ganzen Erdgeschoss liegt Fußboden',
    'liegt Fußbodenheizung unter den Fliesen',
  );
  assert.equal(s3.mergedText, 'Im ganzen Erdgeschoss liegt Fußbodenheizung unter den Fliesen');

  // 4. Cumulative browser SpeechRecognition interim -> final expansion
  const s4 = stitchOverlappingTranscriptSlice(
    'Also wir haben unten',
    'Also wir haben unten im Keller einen Warmwasserspeicher',
  );
  assert.equal(s4.mergedText, 'Also wir haben unten im Keller einen Warmwasserspeicher');
  assert.equal(s4.wasDuplicate, false);

  // 5. Exact tail repeat produces zero duplicate words
  const s5 = stitchOverlappingTranscriptSlice(
    'Also wir haben unten im Keller einen Warmwasserspeicher',
    'im Keller einen Warmwasserspeicher',
  );
  assert.equal(s5.mergedText, 'Also wir haben unten im Keller einen Warmwasserspeicher');
  assert.equal(s5.wasDuplicate, true);
  assert.equal(s5.appendedText, '');
});

test('question across two 1s slices is answered immediately mid-stream without pause and links verbatim quote + timestamp', () => {
  const stitcher = createRollingTranscriptStitcher({ windowSeconds: 12 });
  let history: RollingTranscriptEntry[] = [];

  const hotWaterQuestion: ActiveQuestionTarget = {
    id: 'hot-water',
    label: 'Warmwasser',
    questionText: 'Wie wird Warmwasser aktuell erzeugt?',
    zoneId: 'keller',
    status: 'missing',
    value: [],
  };

  // Slice 1 (t = 4s): incomplete lead-in -> must NOT prematurely guess an answer
  const step1 = stitcher.ingestSlice(
    {
      visitId: 'visit-fast-1',
      text: 'Also wir haben unten',
      startSeconds: 4,
      durationSeconds: 1.2,
    },
    history,
  );
  history = step1.history;
  assert.equal(step1.ignored, false);
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: step1.rollingWindowText,
      latestSliceText: 'Also wir haben unten',
      startSeconds: step1.startSeconds,
      activeQuestion: hotWaterQuestion,
    }),
    null,
  );

  // Slice 2 (t = 5.1s, NO speech pause, speaker continues mid-sentence!):
  // "unten im Keller einen Warmwasserspeicher und gehen gleich weiter..."
  const step2 = stitcher.ingestSlice(
    {
      visitId: 'visit-fast-1',
      text: 'unten im Keller einen Warmwasserspeicher und im Erdgeschoss',
      startSeconds: 5.1,
      durationSeconds: 1.3,
    },
    history,
  );
  history = step2.history;

  assert.equal(
    step2.rollingWindowText,
    'Also wir haben unten im Keller einen Warmwasserspeicher und im Erdgeschoss',
  );
  assert.equal(
    history.length,
    1,
    'Ongoing sentence must update in-place without fragmenting history',
  );

  const matchHw = tryInstantMatchActiveQuestion({
    rollingWindowText: step2.rollingWindowText,
    latestSliceText: 'unten im Keller einen Warmwasserspeicher und im Erdgeschoss',
    startSeconds: step2.startSeconds,
    activeQuestion: hotWaterQuestion,
  });
  assert.ok(matchHw, 'Expected immediate match mid-sentence without waiting for pause or LLM');
  assert.equal(matchHw.nextStatus, 'filled');
  assert.equal(matchHw.proposedValue, 'Warmwasserspeicher');
  assert.equal(matchHw.timestamp, '00:04');
  assert.equal(matchHw.statusAnnouncement, 'Beantwortet: Warmwasserspeicher · Beleg angehängt');
  assert.ok(step2.rollingWindowText.includes(matchHw.verbatimQuote));
  assert.ok(!/[—–]/.test(matchHw.statusAnnouncement));
  assert.ok(!/[—–]/.test(matchHw.note));

  // Slice 3 (t = 6.3s, still the SAME unbroken monologue, UI already advanced to heat-distribution!):
  const heatDistQuestion: ActiveQuestionTarget = {
    id: 'heat-distribution',
    label: 'Wärmeverteilung',
    questionText: 'Wie wird die Wärme im Haus verteilt?',
    zoneId: 'wohnraum',
    status: 'missing',
    value: [],
  };
  const step3 = stitcher.ingestSlice(
    {
      visitId: 'visit-fast-1',
      text: 'im Erdgeschoss liegt überall Fußbodenheizung',
      startSeconds: 6.3,
      durationSeconds: 1.2,
    },
    history,
  );
  history = step3.history;
  assert.equal(history.length, 1);

  const matchHeat = tryInstantMatchActiveQuestion({
    rollingWindowText: step3.rollingWindowText,
    latestSliceText: 'im Erdgeschoss liegt überall Fußbodenheizung',
    startSeconds: step3.startSeconds,
    activeQuestion: heatDistQuestion,
  });
  assert.ok(matchHeat);
  assert.equal(matchHeat.nextStatus, 'filled');
  assert.equal(matchHeat.proposedValue, 'Fußbodenheizung (EG)');
  assert.ok(step3.rollingWindowText.includes(matchHeat.verbatimQuote));
});

test('cross-slice boiler year, Yes/No scoping, and consultant question-echo guard work reliably', () => {
  const stitcher = createRollingTranscriptStitcher();
  let history: RollingTranscriptEntry[] = [];

  const nameplateQuestion: ActiveQuestionTarget = {
    id: 'nameplate',
    label: 'Typenschild',
    questionText: 'Welches Modell und Baujahr hat die Heizung?',
    status: 'missing',
    value: [],
  };

  // Consultant asks the question aloud -> MUST NOT self-trigger!
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: 'Haben Sie unten einen Warmwasserspeicher oder einen Durchlauferhitzer?',
      startSeconds: 2,
      activeQuestion: {
        id: 'hot-water',
        label: 'Warmwasser',
        status: 'missing',
        value: [],
      },
    }),
    null,
  );

  // Slice A ends right on "Baujahr" -> waits 1s for the 4-digit year instead of truncating
  const np1 = stitcher.ingestSlice(
    {
      visitId: 'visit-np',
      text: 'Das ist eine Viessmann Vitocal 200-A Baujahr',
      startSeconds: 12,
    },
    history,
  );
  history = np1.history;
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: np1.rollingWindowText,
      startSeconds: np1.startSeconds,
      activeQuestion: nameplateQuestion,
    }),
    null,
  );

  // Slice B delivers "Baujahr 2022" -> stitches cleanly & matches model + year immediately
  const np2 = stitcher.ingestSlice(
    {
      visitId: 'visit-np',
      text: 'Baujahr 2022 hier links im Keller.',
      startSeconds: 13.2,
    },
    history,
  );
  history = np2.history;
  const matchNp = tryInstantMatchActiveQuestion({
    rollingWindowText: np2.rollingWindowText,
    startSeconds: np2.startSeconds,
    activeQuestion: nameplateQuestion,
  });
  assert.ok(matchNp);
  assert.equal(matchNp.proposedValue, 'Viessmann Vitocal 200-A · Bj. 2022');
  assert.equal(matchNp.timestamp, '00:12');

  // Active Yes/No question: earlier "Ja" before question switch does NOT bleed when `questionScopedText` is empty,
  // and fresh "Nein, steht nicht unter Denkmalschutz" matches immediately!
  const heritageQuestion: ActiveQuestionTarget = {
    id: 'listed_building',
    label: 'Steht das Gebäude unter Denkmalschutz?',
    options: ['Nein', 'Ja', 'Unklar'],
    status: 'missing',
    value: [],
  };
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: 'Ja, wir haben im Keller einen Warmwasserspeicher',
      questionScopedText: '',
      startSeconds: 16,
      activeQuestion: heritageQuestion,
    }),
    null,
  );
  const matchHeritage = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Nein, das Haus steht nicht unter Denkmalschutz.',
    questionScopedText: 'Nein, das Haus steht nicht unter Denkmalschutz.',
    startSeconds: 18,
    activeQuestion: heritageQuestion,
  });
  assert.ok(matchHeritage);
  assert.equal(matchHeritage.proposedValue, 'Nein');
  assert.equal(matchHeritage.nextStatus, 'filled');
});

test('TranscriptHistory folds interim + server slices without duplicates and splits only on real sentence/speaker boundaries', () => {
  const stitcher = createRollingTranscriptStitcher();
  let history: RollingTranscriptEntry[] = [];

  // Interim updates from SpeechRecognition followed by Gradium STT + Server Turn -> still 1 single entry!
  history = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Auf dem Hauptdach',
      startSeconds: 8,
      isInterim: true,
      mode: 'browser-speech-de',
    },
    history,
  ).history;
  history = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Auf dem Hauptdach liegen Frankfurter',
      startSeconds: 8,
      isInterim: true,
      mode: 'browser-speech-de',
    },
    history,
  ).history;
  history = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Auf dem Hauptdach liegen Frankfurter Pfannen.',
      startSeconds: 8,
      isInterim: false,
      mode: 'live-gradium-stt',
      appliedLabels: ['✓ Dacheindeckung Hauptdach'],
    },
    history,
  ).history;
  // Server verification echoes the exact same text -> must NOT add a duplicate history item!
  const dupServer = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Auf dem Hauptdach liegen Frankfurter Pfannen.',
      startSeconds: 8,
      speakerLabel: 'Kunde',
      isInterim: false,
      mode: 'live-gradium-stt',
      appliedLabels: ['✓ Dacheindeckung Hauptdach'],
    },
    history,
  );
  history = dupServer.history;

  assert.equal(history.length, 1);
  assert.equal(history[0]?.text, 'Auf dem Hauptdach liegen Frankfurter Pfannen.');
  assert.deepEqual(history[0]?.appliedLabels, ['✓ Dacheindeckung Hauptdach']);

  // Distinct topic after completed sentence + pause creates entry #2
  history = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Im Zählerschrank sind noch alte Schraubsicherungen verbaut.',
      startSeconds: 13.5,
      speakerLabel: 'Kunde',
      isInterim: false,
      mode: 'live-gradium-stt',
    },
    history,
  ).history;
  assert.equal(history.length, 2);

  // Speaker switch (Berater) creates entry #3
  history = stitcher.ingestSlice(
    {
      visitId: 'v-hist',
      text: 'Berater-Notiz vor Ort geprüft: SLS fehlt.',
      startSeconds: 15.0,
      speakerLabel: 'Berater (Solo-Notiz)',
      isInterim: false,
      mode: 'live-gradium-stt',
    },
    history,
  ).history;
  assert.equal(history.length, 3);
  assert.equal(history[2]?.speakerLabel, 'Berater (Solo-Notiz)');
});

test('CONTRACT.md invariants: silence/noise ignored, humanEdited protected, photo conflicts stay conflict, photo-only & signatures never filled via speech', () => {
  const stitcher = createRollingTranscriptStitcher();
  let history: RollingTranscriptEntry[] = [];

  // 1. Silence, noise markers, coughs, and pure hesitation fillers never enter history or match
  for (const noise of [
    '',
    '   ',
    '[Stille]',
    '(Rauschen)',
    'silence',
    'no speech',
    'ähm',
    'hm',
    '...',
  ]) {
    assert.equal(
      isSilentOrNoiseTranscript(noise, { hasActiveContext: true }),
      true,
      `Noise "${noise}"`,
    );
    const out = stitcher.ingestSlice(
      { visitId: 'v-contract', text: noise, startSeconds: 3 },
      history,
    );
    assert.equal(out.ignored, true);
    assert.equal(out.history.length, 0);
  }

  const openHw: ActiveQuestionTarget = {
    id: 'hot-water',
    label: 'Warmwasser',
    status: 'missing',
    value: [],
  };
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: '[Stille]',
      startSeconds: 3,
      activeQuestion: openHw,
    }),
    null,
  );

  // 2. humanEdited item is strictly protected
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: 'Wir haben einen Durchlauferhitzer.',
      startSeconds: 10,
      activeQuestion: {
        ...openHw,
        status: 'filled',
        value: ['Warmwasserspeicher (300 l)'],
        humanEdited: true,
      },
    }),
    null,
  );

  // 3. Contradiction against existing photo evidence MUST stay `conflict` (never `filled`!)
  const conflictMatch = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Unter der Spüle macht ein Durchlauferhitzer das Warmwasser.',
    startSeconds: 14,
    activeQuestion: {
      id: 'hot-water',
      label: 'Warmwasser',
      status: 'filled',
      value: ['Warmwasserspeicher (300 l)'],
      hasPhotoEvidence: true,
      photoProposal: 'Warmwasserspeicher (300 l)',
    },
  });
  assert.ok(conflictMatch);
  assert.equal(conflictMatch.nextStatus, 'conflict');
  assert.equal(conflictMatch.contradictsPhoto, true);

  // 4. Pure photo-only items and signature items are NEVER marked `filled` via speech
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText:
        'Der Hausanschlusskasten hängt unten links neben der Kellertür mit 63 Ampere.',
      startSeconds: 20,
      activeQuestion: {
        id: 'hak-photo',
        label: 'Hausanschlusskasten',
        requiresPhoto: true,
        status: 'missing',
        value: [],
      },
    }),
    null,
  );
  assert.equal(
    tryInstantMatchActiveQuestion({
      rollingWindowText: 'Ja, das Begehungsprotokoll unterschreibe ich sofort.',
      startSeconds: 25,
      activeQuestion: {
        id: 'visit_signature',
        label: 'Unterschrift Begehungsprotokoll',
        itemType: 'Signature',
        status: 'missing',
        value: [],
      },
    }),
    null,
  );
});

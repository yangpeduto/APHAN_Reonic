import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendRecordingChunk,
  clearMemoryRecordingStoreForTests,
  computeVisitRecordingMetrics,
  createRecordingPart,
  deleteVisitRecording,
  extractLiveSegmentIdFromEvidenceId,
  finalizeRecordingPart,
  getRecordingFileExtension,
  getVisitRecordingSummary,
  inspectTranscriptEvidenceAudio,
  loadRecordingPartBlob,
  parseTimestampToSeconds,
  pickSupportedRecordingMimeType,
  resolveTimelinePosition,
  saveRecordedSegmentLink,
  type VisitRecordingPartMeta,
} from '../../src/components/ui-brainstorming/visitRecordingStore.ts';

function makePart(
  overrides: Partial<VisitRecordingPartMeta> & { id: string },
): VisitRecordingPartMeta {
  return {
    visitId: 'appt-berger',
    partIndex: 0,
    mimeType: 'audio/webm;codecs=opus',
    startOffsetSec: 0,
    durationSec: 10,
    startedAt: '2026-11-28T10:30:00.000Z',
    chunkCount: 4,
    byteSize: 40_000,
    ...overrides,
  };
}

test('resolveTimelinePosition maps multi-session visit timestamps accurately and never crosses backwards into an earlier part on lead-in', () => {
  const parts: VisitRecordingPartMeta[] = [
    makePart({ id: 'p0', partIndex: 0, startOffsetSec: 0, durationSec: 12 }),
    makePart({ id: 'p1', partIndex: 1, startOffsetSec: 12, durationSec: 18 }),
    // Empty 0-byte part must be ignored completely
    makePart({
      id: 'p-empty',
      partIndex: 2,
      startOffsetSec: 30,
      durationSec: 5,
      chunkCount: 0,
      byteSize: 0,
    }),
  ];

  // Mid-part 0 with 2s lead-in
  const at8 = resolveTimelinePosition(parts, 8, { leadInSeconds: 2 });
  assert.ok(at8);
  assert.equal(at8.part.id, 'p0');
  assert.equal(at8.partIndex, 0);
  assert.equal(at8.offsetInPartSec, 6);
  assert.equal(at8.startPlaybackTimelineSec, 6);

  // Near start of part 0 clamps cleanly to 0
  const at1 = resolveTimelinePosition(parts, 1, { leadInSeconds: 2 });
  assert.ok(at1);
  assert.equal(at1.part.id, 'p0');
  assert.equal(at1.offsetInPartSec, 0);

  // Exact contiguous boundary (12s) belongs to part 1 starting at 12s, NOT end of part 0
  const at12 = resolveTimelinePosition(parts, 12, { leadInSeconds: 2 });
  assert.ok(at12);
  assert.equal(at12.part.id, 'p1');
  assert.equal(at12.partIndex, 1);
  assert.equal(at12.offsetInPartSec, 0);
  assert.equal(at12.startPlaybackTimelineSec, 12);

  // 1s into part 1 (13s): 2s lead-in MUST clamp to part 1 start (0s), never jump into part 0!
  const at13 = resolveTimelinePosition(parts, 13, { leadInSeconds: 2 });
  assert.ok(at13);
  assert.equal(at13.part.id, 'p1');
  assert.equal(at13.offsetInPartSec, 0);
  assert.equal(at13.startPlaybackTimelineSec, 12);

  // Deeper into part 1 (20s -> 8s in part 1 -> 6s with lead-in -> 18s timeline)
  const at20 = resolveTimelinePosition(parts, 20, { leadInSeconds: 2 });
  assert.ok(at20);
  assert.equal(at20.part.id, 'p1');
  assert.equal(at20.offsetInPartSec, 6);
  assert.equal(at20.startPlaybackTimelineSec, 18);

  // Small tail rounding tolerance (30.6s when part 1 ends at 30s) still resolves to part 1 tail
  const at306 = resolveTimelinePosition(parts, 30.6, { leadInSeconds: 2 });
  assert.ok(at306);
  assert.equal(at306.part.id, 'p1');
  assert.equal(at306.offsetInPartSec, 16);

  // Clearly out of range (35s) MUST return null (never silently play the wrong passage)
  assert.equal(resolveTimelinePosition(parts, 35, { leadInSeconds: 2 }), null);
  assert.equal(resolveTimelinePosition(parts, -1), null);
});

test('resolveTimelinePosition rejects timestamps inside a timeline gap between parts', () => {
  const parts: VisitRecordingPartMeta[] = [
    makePart({ id: 'p0', partIndex: 0, startOffsetSec: 0, durationSec: 10 }),
    makePart({ id: 'p1', partIndex: 1, startOffsetSec: 20, durationSec: 10 }),
  ];

  // Inside gap well past tail tolerance -> null
  assert.equal(resolveTimelinePosition(parts, 15, { leadInSeconds: 2 }), null);
  // Start of second part works cleanly
  const at21 = resolveTimelinePosition(parts, 21, { leadInSeconds: 2 });
  assert.ok(at21);
  assert.equal(at21.part.id, 'p1');
  assert.equal(at21.offsetInPartSec, 0);
});

test('inspectTranscriptEvidenceAudio refuses to play demo, example, or deleted-recording quotes even when another recording exists', () => {
  const activeParts: VisitRecordingPartMeta[] = [
    makePart({ id: 'rec-live-2', partIndex: 0, startOffsetSec: 0, durationSec: 60 }),
  ];

  // 1. Demo-Tests live dialogue (`direct-text`) at 00:12 MUST NOT play real recording at 00:12
  const demoStatus = inspectTranscriptEvidenceAudio({
    evidence: {
      id: 'ev-live-seg-1700000000000-ab12-heat-distribution',
      title: 'Kunde · Live-Gespräch (direct-text)',
      timestamp: '00:12',
    },
    parts: activeParts,
    segmentLinks: [],
    isRecorderSupported: true,
  });
  assert.equal(demoStatus.playable, false);
  if (!demoStatus.playable) {
    assert.equal(demoStatus.reason, 'demo_dialogue');
    assert.match(demoStatus.note, /Demo-Gespräch/);
  }

  // 2. Static Beispielfall evidence (`ev-audio-dhw` at 00:42) MUST NOT play real recording at 00:42
  const exampleStatus = inspectTranscriptEvidenceAudio({
    evidence: {
      id: 'ev-audio-dhw',
      title: 'Kundenaussage · Warmwasser Küche/Bad',
      timestamp: '00:42',
    },
    parts: activeParts,
    segmentLinks: [],
    isRecorderSupported: true,
  });
  assert.equal(exampleStatus.playable, false);
  if (!exampleStatus.playable) {
    assert.equal(exampleStatus.reason, 'example_case');
  }

  // 3. Real live segment linked to an OLD deleted part (`rec-live-1`) MUST NOT play new recording `rec-live-2`
  const stalePartStatus = inspectTranscriptEvidenceAudio({
    evidence: {
      id: 'ev-live-seg-1700000000001-cd34-hot-water',
      title: 'Kunde · Live-Gespräch (live-gradium-stt)',
      timestamp: '00:15',
    },
    parts: activeParts,
    segmentLinks: [
      {
        segmentId: 'live-seg-1700000000001-cd34',
        visitId: 'appt-berger',
        partId: 'rec-live-1',
        startSeconds: 15,
        offsetInPartSec: 15,
      },
    ],
    isRecorderSupported: true,
  });
  assert.equal(stalePartStatus.playable, false);
  if (!stalePartStatus.playable) {
    assert.equal(stalePartStatus.reason, 'not_in_recording');
  }

  // 4. Real live segment captured when MediaRecorder was unavailable (`partId: ''`) reports unsupported
  const unsupportedStatus = inspectTranscriptEvidenceAudio({
    evidence: {
      id: 'ev-live-seg-1700000000002-ef56-hot-water',
      title: 'Kunde · Live-Gespräch (live-gradium-stt)',
      timestamp: '00:08',
    },
    parts: [],
    segmentLinks: [
      {
        segmentId: 'live-seg-1700000000002-ef56',
        visitId: 'appt-berger',
        partId: '',
        startSeconds: 8,
        offsetInPartSec: 8,
      },
    ],
    isRecorderSupported: false,
  });
  assert.equal(unsupportedStatus.playable, false);
  if (!unsupportedStatus.playable) {
    assert.equal(unsupportedStatus.reason, 'recorder_unsupported');
  }

  // 5. Real live segment linked to current recording `rec-live-2` plays with 2s lead-in
  const playableStatus = inspectTranscriptEvidenceAudio({
    evidence: {
      id: 'ev-live-seg-1700000000003-gh78-heat-distribution',
      title: 'Kunde · Live-Gespräch (live-gradium-stt)',
      timestamp: '00:19',
    },
    parts: activeParts,
    segmentLinks: [
      {
        segmentId: 'live-seg-1700000000003-gh78',
        visitId: 'appt-berger',
        partId: 'rec-live-2',
        startSeconds: 19,
        offsetInPartSec: 19,
      },
    ],
    isRecorderSupported: true,
  });
  assert.equal(playableStatus.playable, true);
  if (playableStatus.playable) {
    assert.equal(playableStatus.partId, 'rec-live-2');
    assert.equal(playableStatus.offsetInPartSec, 17);
    assert.equal(playableStatus.startPlaybackTimelineSec, 17);
  }
});

test('MIME feature detection, timestamp parsing, and evidence ID extraction cover Chrome, Safari, and edge inputs', () => {
  assert.equal(
    pickSupportedRecordingMimeType((m) => m === 'audio/webm;codecs=opus'),
    'audio/webm;codecs=opus',
  );
  assert.equal(
    pickSupportedRecordingMimeType((m) => m === 'audio/mp4'),
    'audio/mp4',
  );
  assert.equal(
    pickSupportedRecordingMimeType(() => false),
    '',
  );
  // In Node where global MediaRecorder is undefined, returns null
  assert.equal(pickSupportedRecordingMimeType(), null);

  assert.equal(getRecordingFileExtension('audio/webm;codecs=opus'), 'webm');
  assert.equal(getRecordingFileExtension('audio/mp4;codecs=mp4a.40.2'), 'm4a');
  assert.equal(getRecordingFileExtension('audio/ogg;codecs=opus'), 'ogg');

  assert.equal(parseTimestampToSeconds('00:42'), 42);
  assert.equal(parseTimestampToSeconds('02:05'), 125);
  assert.equal(parseTimestampToSeconds('1:02:03'), 3723);
  assert.equal(parseTimestampToSeconds('00:75'), null);
  assert.equal(parseTimestampToSeconds('invalid'), null);
  assert.equal(parseTimestampToSeconds(undefined), null);

  assert.equal(
    extractLiveSegmentIdFromEvidenceId('ev-live-seg-1732820000000-ab12-heat-distribution'),
    'live-seg-1732820000000-ab12',
  );
  assert.equal(
    extractLiveSegmentIdFromEvidenceId('ev-live-seg-1732820000000-ab12'),
    'live-seg-1732820000000-ab12',
  );
  assert.equal(extractLiveSegmentIdFromEvidenceId('ev-audio-dhw'), null);
});

test('incremental recording store persists multi-part slices per visit, drops empty parts, and isolates deletion by visitId', async () => {
  clearMemoryRecordingStoreForTests();

  try {
    // Visit A: Part 0 with 2 chunks
    await createRecordingPart({
      id: 'rec-a-0',
      visitId: 'visit-a',
      partIndex: 0,
      mimeType: 'audio/webm;codecs=opus',
      startOffsetSec: 0,
      durationSec: 0,
      startedAt: '2026-11-28T10:00:00.000Z',
      chunkCount: 0,
      byteSize: 0,
    });
    await appendRecordingChunk({
      partId: 'rec-a-0',
      visitId: 'visit-a',
      seq: 0,
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm;codecs=opus' }),
      mimeType: 'audio/webm;codecs=opus',
      durationSec: 2.5,
    });
    await appendRecordingChunk({
      partId: 'rec-a-0',
      visitId: 'visit-a',
      seq: 1,
      blob: new Blob([new Uint8Array([5, 6, 7])], { type: 'audio/webm;codecs=opus' }),
      mimeType: 'audio/webm;codecs=opus',
      durationSec: 5.0,
    });
    await finalizeRecordingPart('rec-a-0', 5.2);

    // Visit A: Empty Part 1 (stopped before any chunk) -> must be dropped on finalize
    await createRecordingPart({
      id: 'rec-a-empty',
      visitId: 'visit-a',
      partIndex: 1,
      mimeType: 'audio/webm;codecs=opus',
      startOffsetSec: 5.2,
      durationSec: 0,
      startedAt: '2026-11-28T10:01:00.000Z',
      chunkCount: 0,
      byteSize: 0,
    });
    const dropped = await finalizeRecordingPart('rec-a-empty', 0.2);
    assert.equal(dropped, null);

    // Visit A: Segment link
    await saveRecordedSegmentLink({
      segmentId: 'live-seg-1700000000009-zz99',
      visitId: 'visit-a',
      partId: 'rec-a-0',
      startSeconds: 3,
      offsetInPartSec: 3,
    });

    // Visit B: Independent part
    await createRecordingPart({
      id: 'rec-b-0',
      visitId: 'visit-b',
      partIndex: 0,
      mimeType: 'audio/mp4',
      startOffsetSec: 0,
      durationSec: 0,
      startedAt: '2026-11-28T11:00:00.000Z',
      chunkCount: 0,
      byteSize: 0,
    });
    await appendRecordingChunk({
      partId: 'rec-b-0',
      visitId: 'visit-b',
      seq: 0,
      blob: new Blob([new Uint8Array([9, 8, 7, 6, 5])], { type: 'audio/mp4' }),
      mimeType: 'audio/mp4',
      durationSec: 4.0,
    });
    await finalizeRecordingPart('rec-b-0', 4.0);

    const summaryA = await getVisitRecordingSummary('visit-a');
    assert.equal(summaryA.hasRecording, true);
    assert.equal(summaryA.partCount, 1);
    assert.equal(summaryA.totalBytes, 7);
    assert.equal(summaryA.nextStartOffsetSec, 5.2);
    assert.equal(summaryA.segmentLinks.length, 1);

    const blobLoaded = await loadRecordingPartBlob('rec-a-0');
    assert.ok(blobLoaded);
    const bytes = new Uint8Array(await blobLoaded.blob.arrayBuffer());
    assert.deepEqual(Array.from(bytes), [1, 2, 3, 4, 5, 6, 7]);

    const metrics = computeVisitRecordingMetrics(summaryA.parts);
    assert.equal(metrics.totalDurationSec, 5.2);

    // Deleting Visit A MUST NOT touch Visit B
    await deleteVisitRecording('visit-a');
    const summaryAAfter = await getVisitRecordingSummary('visit-a');
    assert.equal(summaryAAfter.hasRecording, false);
    assert.equal(summaryAAfter.partCount, 0);
    assert.equal(summaryAAfter.segmentLinks.length, 0);

    const summaryBAfter = await getVisitRecordingSummary('visit-b');
    assert.equal(summaryBAfter.hasRecording, true);
    assert.equal(summaryBAfter.partCount, 1);
    assert.equal(summaryBAfter.totalBytes, 5);
  } finally {
    clearMemoryRecordingStoreForTests();
  }
});

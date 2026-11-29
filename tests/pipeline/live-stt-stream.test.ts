import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendLiveSttChunk,
  discardLiveSttStream,
  openLiveSttStreamCount,
  takeLiveSttStream,
} from '../../server/live-stt-stream.ts';
import type { GradiumWordStream, SttWord } from '../../server/partners/gradium.ts';
import { createLiveSttStreamer } from '../../src/components/ui-brainstorming/liveSttStreamer.ts';

function pcm(samples: number[]): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => out.writeInt16LE(v, i * 2));
  return out;
}

function wav(data: Buffer, sampleRate = 16_000): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'latin1');
  h.write('fmt ', 12, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Fake Gradium stream: records what it hears, answers with fixed words. */
function fakeGradium(words: SttWord[]) {
  const heard: Buffer[] = [];
  const state = { aborted: false, finished: false };
  const open = (): GradiumWordStream => ({
    write: (p) => heard.push(Buffer.from(p)),
    finish: async () => {
      state.finished = true;
      return words;
    },
    abort: () => {
      state.aborted = true;
    },
  });
  return { open, heard, state };
}

const WORDS: SttWord[] = [
  { text: 'Ja,', startSeconds: 0.4, endSeconds: 0.6 },
  { text: '16.06.2006.', startSeconds: 0.7, endSeconds: 2.4 },
];

test('stream: words come from the stream only when it is exactly the start of the WAV', async () => {
  const g = fakeGradium(WORDS);
  const a = pcm([1, 2, 3, 4]);
  const b = pcm([5, 6]);
  const tail = pcm([7, 8, 0, 0, 0]);
  assert.deepEqual(
    appendLiveSttChunk(
      { streamId: 'stream-ok-1', visitId: 'v1', seq: 0, pcm: a },
      { open: g.open },
    ),
    { accepted: true },
  );
  // Out of order piece waits for its predecessor.
  assert.equal(
    appendLiveSttChunk(
      { streamId: 'stream-ok-1', visitId: 'v1', seq: 2, pcm: pcm([99]) },
      { open: g.open },
    ).accepted,
    true,
  );
  assert.equal(
    appendLiveSttChunk({ streamId: 'stream-ok-1', visitId: 'v1', seq: 1, pcm: b }, { open: g.open })
      .accepted,
    true,
  );
  // seq 2 ([99]) is not part of the final audio below: mismatch → normal path.
  const mismatch = await takeLiveSttStream('stream-ok-1', 'v1', wav(Buffer.concat([a, b, tail])));
  assert.equal(mismatch, null);
  assert.equal(g.state.aborted, true);

  const g2 = fakeGradium(WORDS);
  appendLiveSttChunk({ streamId: 'stream-ok-2', visitId: 'v1', seq: 0, pcm: a }, { open: g2.open });
  appendLiveSttChunk({ streamId: 'stream-ok-2', visitId: 'v1', seq: 1, pcm: b }, { open: g2.open });
  const out = await takeLiveSttStream('stream-ok-2', 'v1', wav(Buffer.concat([a, b, tail])));
  assert.equal(out?.text, 'Ja, 16.06.2006.');
  // Gradium heard exactly the stored audio: streamed part plus the rest of the WAV.
  assert.deepEqual(Buffer.concat(g2.heard), Buffer.concat([a, b, tail]));
  assert.equal(openLiveSttStreamCount(), 0);
});

test('stream: other visit, unknown stream, cancel and busy all fall back safely', async () => {
  const g = fakeGradium(WORDS);
  assert.equal(
    appendLiveSttChunk(
      { streamId: 'stream-late-1', visitId: 'v1', seq: 3, pcm: pcm([1]) },
      { open: g.open },
    ).reason,
    'unknown_stream',
  );
  appendLiveSttChunk(
    { streamId: 'stream-visit-1', visitId: 'v1', seq: 0, pcm: pcm([1, 2]) },
    { open: g.open },
  );
  assert.equal(await takeLiveSttStream('stream-visit-1', 'other-visit', wav(pcm([1, 2, 3]))), null);
  assert.equal(await takeLiveSttStream('never-opened', 'v1', wav(pcm([1, 2, 3]))), null);

  const g2 = fakeGradium(WORDS);
  appendLiveSttChunk(
    { streamId: 'stream-cancel-1', visitId: 'v1', seq: 0, pcm: pcm([1]) },
    { open: g2.open },
  );
  // Another visit cannot cancel this stream.
  assert.equal(
    appendLiveSttChunk({ streamId: 'stream-cancel-1', visitId: 'v2', seq: 0, cancel: true }).reason,
    'visit_mismatch',
  );
  assert.equal(g2.state.aborted, false);
  appendLiveSttChunk({ streamId: 'stream-cancel-1', visitId: 'v1', seq: 0, cancel: true });
  assert.equal(g2.state.aborted, true);
  assert.equal(openLiveSttStreamCount(), 0);

  // At most 2 open streams (one Gradium session stays free for voice notes and videos).
  appendLiveSttChunk(
    { streamId: 'stream-busy-1', visitId: 'v1', seq: 0, pcm: pcm([1]) },
    { open: fakeGradium(WORDS).open },
  );
  appendLiveSttChunk(
    { streamId: 'stream-busy-2', visitId: 'v1', seq: 0, pcm: pcm([1]) },
    { open: fakeGradium(WORDS).open },
  );
  assert.equal(
    appendLiveSttChunk(
      { streamId: 'stream-busy-3', visitId: 'v1', seq: 0, pcm: pcm([1]) },
      { open: fakeGradium(WORDS).open },
    ).reason,
    'busy',
  );
  discardLiveSttStream('stream-busy-1');
  discardLiveSttStream('stream-busy-2');

  // Idle streams are dropped (no Gradium session held for a turn that never comes).
  const g3 = fakeGradium(WORDS);
  appendLiveSttChunk(
    { streamId: 'stream-idle-1', visitId: 'v1', seq: 0, pcm: pcm([1]) },
    { open: g3.open, now: 1_000 },
  );
  appendLiveSttChunk(
    { streamId: 'stream-other-1', visitId: 'v1', seq: 0, cancel: true },
    { now: 60_000 },
  );
  assert.equal(g3.state.aborted, true);
  assert.equal(openLiveSttStreamCount(), 0);
});

test('browser streamer: sends exactly the utterance frames, gives the id only for a usable stream', async () => {
  const sent: { seq: number; pcmBase64?: string; cancel?: boolean; streamId: string }[] = [];
  let accept = true;
  const streamer = createLiveSttStreamer({
    visitId: 'v1',
    isEnabled: () => true,
    post: async (body) => {
      sent.push(body);
      return accept;
    },
    newId: () => 'stream-client-1',
    minStartSamples: 4,
    sendEverySamples: 3,
  });
  // A cough (below the start size) opens no stream at all.
  streamer.begin([new Int16Array([1, 2])]);
  assert.equal(streamer.end(), undefined);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.length, 0);

  streamer.begin([new Int16Array([1, 2]), new Int16Array([3, 4])]);
  streamer.push(new Int16Array([5]));
  streamer.push(new Int16Array([6, 7, 8]));
  const id = streamer.end();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(id, 'stream-client-1');
  const all = sent.flatMap((s) => [
    ...new Int16Array(new Uint8Array(Buffer.from(s.pcmBase64 ?? '', 'base64')).buffer),
  ]);
  assert.deepEqual(all, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(
    sent.map((s) => s.seq),
    [0, 1],
  );

  // Server refused a piece (old server, busy): no id, the turn goes the normal way.
  sent.length = 0;
  accept = false;
  streamer.begin([new Int16Array([1, 2, 3, 4])]);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(streamer.end(), undefined);
});

test('stream route input: id, sequence and audio size are checked', async () => {
  const { validateVoiceSttStreamBody, validateVoiceLiveTurnBody } =
    await import('../../server/security.ts');
  const ok = validateVoiceSttStreamBody({
    streamId: '3f2a9c1e-1111-4222-8333-444455556666',
    visitId: 'v1',
    seq: 0,
    pcmBase64: Buffer.from([1, 0, 2, 0]).toString('base64'),
  });
  assert.equal(ok.pcm?.length, 4);
  assert.throws(() =>
    validateVoiceSttStreamBody({ streamId: '../etc', seq: 0, pcmBase64: 'AAAA' }),
  );
  assert.throws(() =>
    validateVoiceSttStreamBody({ streamId: 'stream-abc-1', seq: -1, pcmBase64: 'AAAA' }),
  );
  assert.throws(() =>
    validateVoiceSttStreamBody({
      streamId: 'stream-abc-1',
      seq: 0,
      pcmBase64: 'A'.repeat(100_000),
    }),
  );
  assert.throws(() =>
    validateVoiceSttStreamBody({ streamId: 'stream-abc-1', seq: 0, pcmBase64: 'not base64!' }),
  );
  assert.equal(
    validateVoiceSttStreamBody({ streamId: 'stream-abc-1', seq: 0, cancel: true }).cancel,
    true,
  );
  // Older clients send no stream id; a broken one is ignored, never an error.
  assert.equal(validateVoiceLiveTurnBody({ checklistItems: [] }).sttStreamId, undefined);
  assert.equal(
    validateVoiceLiveTurnBody({ checklistItems: [], sttStreamId: '<x>' }).sttStreamId,
    undefined,
  );
  assert.equal(
    validateVoiceLiveTurnBody({ checklistItems: [], sttStreamId: 'stream-abc-1' }).sttStreamId,
    'stream-abc-1',
  );
});

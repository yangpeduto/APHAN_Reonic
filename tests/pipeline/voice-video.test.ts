import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// No partner may be called from this file: every speech model is injected as a fake.
process.env.DEMO_FORCE_MOCK = '1';

const media = await import('../../server/media.ts');
const gradium = await import('../../server/partners/gradium.ts');
const security = await import('../../server/security.ts');
const { ingestVideo } = await import('../../server/video-ingest.ts');
const { createApiServer } = await import('../../server/index.ts');
const { openTestSession } = await import('./test-auth.ts');
const { runSiteVisitPipeline } = await import('../../src/pipeline/analyze.ts');

type Deps = import('../../server/partners/gradium.ts').TranscriptionDeps;

/** 16-bit mono PCM WAV from a sample generator (values -1..1). */
function makeWav(seconds: number, sampleAt: (t: number) => number, sampleRate = 24000): Buffer {
  const n = Math.floor(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, sampleAt(i / sampleRate)));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

const silence = (seconds: number) => makeWav(seconds, () => 0);
/** Loud enough to pass the speech gate (about -14 dBFS), but one steady level like a hum. */
const tone = (seconds: number) => makeWav(seconds, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t));
/** Level moves like speech: 150-ms "syllables" with 100-ms pauses. */
const speechLike = (seconds: number) =>
  makeWav(seconds, (t) => (t % 0.25 < 0.15 ? 0.2 * Math.sin(2 * Math.PI * 220 * t) : 0));

/** Fakes that record every call, so "no model was asked" can be asserted. */
function spyDeps(opts: {
  gradium?: () => Promise<{
    text: string;
    segments: { text: string; startSeconds: number; endSeconds: number }[];
  }>;
  gemini?: () => Promise<{ text: string }>;
}): { deps: Deps; calls: string[]; wavs: Buffer[] } {
  const calls: string[] = [];
  const wavs: Buffer[] = [];
  return {
    calls,
    wavs,
    deps: {
      gradiumStt: opts.gradium
        ? async (wav) => {
            calls.push('gradium');
            wavs.push(wav);
            return opts.gradium!();
          }
        : null,
      geminiAudio: opts.gemini
        ? async () => {
            calls.push('gemini');
            return opts.gemini!();
          }
        : null,
    },
  };
}

const HALLUCINATION = 'Wohnzimmer: Hier befindet sich ein Kamin mit einem Marmorrahmen.';
const hallucinatingDeps = () =>
  spyDeps({
    gradium: async () => ({
      text: HALLUCINATION,
      segments: [{ text: HALLUCINATION, startSeconds: 0, endSeconds: 3 }],
    }),
    gemini: async () => ({ text: HALLUCINATION }),
  });

test('silent 9-s audio track yields an empty transcript and never reaches a speech model', async () => {
  const spy = hallucinatingDeps();
  const out = await gradium.transcribeSoloVoiceNote(
    { audioBase64: silence(9).toString('base64'), mimeType: 'audio/wav' },
    spy.deps,
  );
  assert.equal(out.text, '');
  assert.equal(out.mode, 'no-speech');
  assert.equal(out.reason, 'silent');
  assert.deepEqual(out.segments, []);
  assert.deepEqual(spy.calls, []);
});

test('too short, empty and near-silent noise audio are rejected before any model call', async () => {
  const cases: [string, Buffer, string][] = [
    ['0.2 s tone', tone(0.2), 'too_short'],
    ['empty body', Buffer.alloc(0), 'too_short'],
    ['WAV header only', silence(0), 'too_short'],
    // Room noise far below speech level (about -72 dBFS).
    ['quiet noise', makeWav(5, () => (Math.random() - 0.5) * 0.0005), 'silent'],
    // One loud click in otherwise silent audio is not speech either.
    ['single click', makeWav(5, (t) => (t > 2 && t < 2.01 ? 0.8 : 0)), 'silent'],
  ];
  for (const [name, audio, reason] of cases) {
    const spy = hallucinatingDeps();
    const out = await gradium.transcribeAudioBuffer({ audio, mimeType: 'audio/wav' }, spy.deps);
    assert.equal(out.text, '', name);
    assert.equal(out.reason, reason, name);
    assert.deepEqual(spy.calls, [], name);
  }
});

test('audible audio goes to Gradium STT first and keeps word timestamps', async () => {
  const spy = spyDeps({
    gradium: async () => ({
      text: 'Der Zählerschrank ist alt.',
      segments: [{ text: 'Der Zählerschrank ist alt.', startSeconds: 1.1, endSeconds: 3.2 }],
    }),
    gemini: async () => ({ text: 'sollte nie gefragt werden' }),
  });
  const out = await gradium.transcribeAudioBuffer(
    { audio: tone(4), mimeType: 'audio/wav' },
    spy.deps,
  );
  assert.equal(out.mode, 'live-gradium-stt');
  assert.equal(out.text, 'Der Zählerschrank ist alt.');
  assert.equal(out.segments[0].startSeconds, 1.1);
  assert.deepEqual(spy.calls, ['gradium']);
  assert.ok((out.level?.activeSeconds ?? 0) > 3);
});

test('Gradium hearing no words means no speech: Gemini is not asked for a second opinion', async () => {
  const spy = spyDeps({
    gradium: async () => ({ text: '', segments: [] }),
    gemini: async () => ({ text: HALLUCINATION }),
  });
  const out = await gradium.transcribeAudioBuffer(
    { audio: tone(4), mimeType: 'audio/wav' },
    spy.deps,
  );
  assert.equal(out.text, '');
  assert.equal(out.mode, 'live-gradium-stt');
  assert.equal(out.reason, 'no_speech_detected');
  assert.deepEqual(spy.calls, ['gradium']);
});

test('Gemini is the fallback when Gradium fails or is not configured', async () => {
  const failing = spyDeps({
    gradium: async () => {
      throw new Error('Gradium STT HTTP 400');
    },
    gemini: async () => ({ text: 'Hausanschlusskasten ist verplombt.' }),
  });
  const viaFallback = await gradium.transcribeAudioBuffer(
    { audio: speechLike(3), mimeType: 'audio/wav' },
    failing.deps,
  );
  assert.equal(viaFallback.mode, 'live-gemini-audio');
  assert.equal(viaFallback.gradiumFailed, true);
  assert.equal(viaFallback.text, 'Hausanschlusskasten ist verplombt.');
  assert.deepEqual(failing.calls, ['gradium', 'gemini']);

  const geminiOnly = spyDeps({ gemini: async () => ({ text: '' }) });
  const emptyFallback = await gradium.transcribeAudioBuffer(
    { audio: speechLike(3), mimeType: 'audio/wav' },
    geminiOnly.deps,
  );
  assert.equal(emptyFallback.text, '');
  assert.equal(emptyFallback.mode, 'live-gemini-audio');
  assert.deepEqual(emptyFallback.segments, []);

  // No speech service at all: typed text is kept, otherwise nothing — never a placeholder sentence.
  const none = spyDeps({});
  const typed = await gradium.transcribeSoloVoiceNote(
    { audioBase64: tone(3).toString('base64'), mimeType: 'audio/wav', fallbackText: 'Getippt.' },
    none.deps,
  );
  assert.equal(typed.text, 'Getippt.');
  const nothing = await gradium.transcribeSoloVoiceNote(
    { audioBase64: tone(3).toString('base64'), mimeType: 'audio/wav' },
    none.deps,
  );
  assert.equal(nothing.text, '');
  assert.equal(nothing.reason, 'no_stt_available');
});

test('Gemini never hears steady noise, hum, or audio whose level could not be measured', async () => {
  // Measured live: Gemini invents sentences on exactly these inputs, even with a strict prompt.
  const steady: [string, Buffer][] = [
    ['hum', tone(6)],
    ['hiss', makeWav(6, () => (Math.random() - 0.5) * 0.1)],
    ['very quiet speech-like', makeWav(6, (t) => (t % 0.25 < 0.15 ? 0.005 : 0))],
  ];
  for (const [name, audio] of steady) {
    const spy = spyDeps({ gemini: async () => ({ text: HALLUCINATION }) });
    const out = await gradium.transcribeAudioBuffer({ audio, mimeType: 'audio/wav' }, spy.deps);
    assert.equal(out.text, '', name);
    assert.equal(out.reason, 'no_speech_detected', name);
    assert.deepEqual(spy.calls, [], name);
  }

  // WebM without ffmpeg: nothing can check the level, so nothing is transcribed.
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4000, 1)]);
  const spy = hallucinatingDeps();
  const unverified = await gradium.transcribeAudioBuffer(
    { audio: webm, mimeType: 'audio/webm;codecs=opus' },
    { ...spy.deps, normalizeAudio: null },
  );
  assert.equal(unverified.text, '');
  assert.equal(unverified.reason, 'unverified_audio');
  assert.deepEqual(spy.calls, []);
});

test('a model transcript counts only when two independent runs agree', () => {
  const r = gradium.reconcileModelTranscripts;
  // The two answers Gemini really gave for the same silent track.
  assert.equal(r({ text: '' }, { text: 'Hier sieht man den Sicherungskasten.' }).text, '');
  const diverging = r(
    { text: 'Halle 13, Riss in Wand.' },
    { text: 'Hier sieht man den Sicherungskasten.' },
  );
  assert.equal(diverging.text, '');
  assert.equal(diverging.rejected, 'implausible_transcript');
  // Same words, different punctuation / units: accepted.
  assert.equal(
    r(
      { text: 'Der Zählerschrank ist eine alte Holztafel. Wallbox mit 11 Kilowatt.' },
      { text: 'der Zählerschrank ist eine alte Holztafel, Wallbox mit 11 kW' },
    ).text,
    'Der Zählerschrank ist eine alte Holztafel. Wallbox mit 11 Kilowatt.',
  );
  // One run heard a lead-in the other missed: the shorter, fully confirmed transcript counts.
  assert.equal(
    r(
      { text: 'Sprich natürlich und locker auf Deutsch. Das ist Baujahr 1984.' },
      { text: 'Das ist Baujahr 1984.' },
    ).text,
    'Das ist Baujahr 1984.',
  );
  assert.equal(gradium.transcriptContainment('a b', 'x a y b z'), 1);
  assert.equal(gradium.transcriptAgreement('a b c d', 'a b c d'), 1);
  assert.equal(gradium.transcriptAgreement('a a a a', 'a b c d'), 0.25);
  assert.equal(gradium.transcriptAgreement('', 'a'), 0);
});

test('plausibility check rejects model transcripts without verified speech', () => {
  const s = gradium.sanitizeModelTranscript;
  assert.equal(s({ hasSpeech: false, transcript: HALLUCINATION }, 9).text, '');
  assert.equal(s({ transcript: HALLUCINATION }, 9).text, '');
  assert.equal(s(null, 9).text, '');
  for (const marker of ['[Stille]', '(silence)', '...', '[Musik]', ' — ', 'Keine Sprache.']) {
    assert.equal(s({ hasSpeech: true, transcript: marker }, 9).text, '', marker);
  }
  // 40 words in one second cannot have been spoken.
  const tooMany = s({ hasSpeech: true, transcript: 'wort '.repeat(40) }, 1);
  assert.equal(tooMany.text, '');
  assert.equal(tooMany.rejected, 'implausible_transcript');
  assert.equal(
    s({ hasSpeech: true, transcript: ' Der Zähler ist alt. ' }, 3).text,
    'Der Zähler ist alt.',
  );
});

test('Gradium NDJSON stream is parsed into timestamped segments; silence and garbage give no words', () => {
  const stream = [
    '{"type":"ready","request_id":"x","sample_rate":24000,"frame_size":1920}',
    '{"type":"step","vad":[{"horizon_s":0.5,"inactivity_prob":0.6}],"step_idx":0}',
    '{"type":"text","text":"Notiz","start_s":0,"stream_id":0}',
    '{"type":"end_text","stop_s":0.48,"stream_id":0}',
    '{"type":"text","text":"vom","start_s":0.48,"stream_id":0}',
    '{"type":"end_text","stop_s":0.72,"stream_id":0}',
    '{"type":"text","text":"Keller.","start_s":0.72,"stream_id":0}',
    '{"type":"end_text","stop_s":1.2,"stream_id":0}',
    'not json at all',
    '{"type":"text","text":"Der","start_s":4.4,"stream_id":0}',
    '{"type":"end_text","stop_s":4.6,"stream_id":0}',
    '{"type":"text","text":"Zähler","start_s":4.6,"stream_id":0}',
    '{"type":"end_text","stop_s":5.1,"stream_id":0}',
    '{"type":"end_of_stream"}',
  ].join('\n');
  const { words, error } = gradium.parseGradiumAsrNdjson(stream);
  assert.equal(error, undefined);
  assert.equal(words.length, 5);
  assert.deepEqual(gradium.groupWordsIntoSegments(words), [
    { text: 'Notiz vom Keller.', startSeconds: 0, endSeconds: 1.2 },
    { text: 'Der Zähler', startSeconds: 4.4, endSeconds: 5.1 },
  ]);

  const silent = gradium.parseGradiumAsrNdjson(
    '{"type":"ready"}\n{"type":"step","vad":[]}\n{"type":"end_of_stream"}\n',
  );
  assert.deepEqual(silent.words, []);
  assert.equal(
    gradium.parseGradiumAsrNdjson('{"type":"error","message":"bad audio"}').error,
    'bad audio',
  );
});

test('long audio is cut inside pauses, never in the middle of a word', () => {
  // 60 s of "speech" with two real pauses near (not at) the even split points 20 s and 40 s.
  const pauses: [number, number][] = [
    [18.4, 19.0],
    [41.2, 41.8],
  ];
  const audio = makeWav(60, (t) =>
    pauses.some(([a, b]) => t >= a && t < b) || t % 0.25 >= 0.15
      ? 0
      : 0.2 * Math.sin(2 * Math.PI * 220 * t),
  );
  const info = media.parseWavPcm(audio)!;
  const chunks = media.splitWavAtQuietPoints(audio, info);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].offsetSeconds, 0);
  for (const [i, [from, to]] of pauses.entries()) {
    const cut = chunks[i + 1].offsetSeconds;
    assert.ok(cut > from && cut < to, `cut ${i + 1} at ${cut} s must be inside ${from}–${to} s`);
  }
  const total = chunks.reduce((sum, c) => sum + c.durationSeconds, 0);
  assert.ok(Math.abs(total - 60) < 0.001, `no audio lost or doubled (${total} s)`);
  for (const c of chunks) {
    const parsed = media.parseWavPcm(c.wav);
    assert.equal(parsed?.sampleRate, 24000);
    assert.ok(Math.abs((parsed?.durationSeconds ?? 0) - c.durationSeconds) < 0.001);
  }

  // Short notes stay in one piece; 30 s gives two.
  assert.equal(
    media.splitWavAtQuietPoints(speechLike(20), media.parseWavPcm(speechLike(20))!).length,
    1,
  );
  assert.equal(
    media.splitWavAtQuietPoints(speechLike(30), media.parseWavPcm(speechLike(30))!).length,
    2,
  );
});

test('parallel pieces are merged on one time line; a failed piece fails the whole transcript', async () => {
  const chunks = [
    { wav: Buffer.alloc(0), offsetSeconds: 0, durationSeconds: 20 },
    { wav: Buffer.alloc(0), offsetSeconds: 20, durationSeconds: 21.5 },
    { wav: Buffer.alloc(0), offsetSeconds: 41.5, durationSeconds: 18.5 },
  ];
  const local = [
    [
      // A sentence that continues across the cut at 20 s.
      { text: 'Der', startSeconds: 19, endSeconds: 19.2 },
      { text: 'Zähler', startSeconds: 19.2, endSeconds: 19.8 },
    ],
    [{ text: 'ist alt.', startSeconds: 0.1, endSeconds: 0.9 }],
    [{ text: 'Wallbox.', startSeconds: 3, endSeconds: 3.6 }],
  ];
  // The last piece answers first: order must still follow the audio.
  const out = await gradium.transcribeChunksInParallel(chunks, async (chunk) => {
    const i = chunks.indexOf(chunk);
    await new Promise((r) => setTimeout(r, (3 - i) * 5));
    return local[i];
  });
  assert.deepEqual(out.segments, [
    { text: 'Der Zähler ist alt.', startSeconds: 19, endSeconds: 20.9 },
    { text: 'Wallbox.', startSeconds: 44.5, endSeconds: 45.1 },
  ]);
  assert.equal(out.text, 'Der Zähler ist alt. Wallbox.');

  await assert.rejects(
    gradium.transcribeChunksInParallel(chunks, async (chunk) => {
      if (chunk.offsetSeconds === 20) throw new Error('Gradium STT HTTP 400');
      return local[0];
    }),
    /HTTP 400/,
  );
});

test('at most 3 Gradium sessions run at once, the rest wait their turn', async () => {
  const limit = gradium.createLimiter(gradium.GRADIUM_MAX_PARALLEL_SESSIONS);
  let running = 0;
  let maxRunning = 0;
  const done: number[] = [];
  await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      limit(async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 5));
        if (i === 2) {
          running--;
          throw new Error('one task fails');
        }
        running--;
        done.push(i);
      }).catch(() => {}),
    ),
  );
  assert.equal(maxRunning, 3);
  assert.equal(done.length, 7);
});

test('empty transcript segments never reach the analysis', async () => {
  const kept = { id: 's1', speaker: 'voice_note' as const, startSeconds: 0, timestamp: '00:00' };
  const seen: string[][] = [];
  const hooks = {
    extractTranscriptFactsWithGemini: async (segments: { id: string }[]) => {
      seen.push(segments.map((s) => s.id));
      return { facts: [], modelUsed: 'spy' };
    },
  };
  const empties = [
    { ...kept, id: 'empty', text: '' },
    { ...kept, id: 'blank', text: '   \n ' },
  ];
  await runSiteVisitPipeline({
    visitId: 'v-empty-segments',
    photos: [],
    transcript: [...empties, { ...kept, text: 'Der Zählerschrank ist eine alte Holztafel.' }],
    hooks,
  });
  assert.deepEqual(seen, [['s1']]);

  // Only empty segments: the transcript model is not called at all, nothing is cited.
  const onlyEmpty = await runSiteVisitPipeline({
    visitId: 'v-only-empty-segments',
    photos: [],
    transcript: empties,
    hooks,
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(
    onlyEmpty.evidence.filter((e) => e.type === 'transcript'),
    [],
  );

  assert.doesNotThrow(() => security.validateAnalyzeBody({ transcript: [{ id: 'e', text: '' }] }));
  assert.deepEqual(security.dropEmptyTranscriptSegments([{ text: '' }, { text: ' a ' }]), [
    { text: ' a ' },
  ]);
});

test('voice-note and video validation: MediaRecorder MIME, languages, formats, rate limit', () => {
  const v = security.validateVoiceNoteBody({
    audioBase64: 'AAAA',
    mimeType: 'audio/webm;codecs=opus',
    language: 'EN',
  });
  assert.equal(v.mimeType, 'audio/webm');
  assert.equal(v.language, 'en');
  assert.throws(() => security.validateVoiceNoteBody({ language: 'xx' }), security.InputError);
  assert.throws(
    () => security.validateVoiceNoteBody({ mimeType: 'video/mp4' }),
    security.InputError,
  );

  assert.equal(security.validateVideoMime('video/webm;codecs=vp9'), 'video/webm');
  for (const bad of ['video/x-msvideo', 'application/x-mpegURL', 'image/jpeg', undefined]) {
    assert.throws(() => security.validateVideoMime(bad), security.InputError);
  }
  assert.throws(
    () => security.validateVideoIngestBody({ mimeType: 'video/mp4' }),
    security.InputError,
  );
  assert.throws(
    () => security.validateVideoIngestBody({ mimeType: 'video/mp4', base64Data: '<script>' }),
    security.InputError,
  );
  assert.throws(
    () =>
      security.validateVideoIngestBody({
        mimeType: 'video/mp4',
        base64Data: 'A'.repeat(security.LIMITS.maxVideoBase64Chars + 4),
      }),
    security.InputError,
  );
  assert.ok(security.ROUTE_LIMITS['/api/video-ingest'], 'video route must be rate limited');
});

test('still selection prefers the sharpest frame per window and skips repeated pictures', () => {
  const flat = new Uint8Array(160 * 90).fill(120);
  const checker = Uint8Array.from({ length: 160 * 90 }, (_, i) =>
    ((i % 160) + Math.floor(i / 160)) % 2 ? 230 : 20,
  );
  assert.equal(media.scoreGrayFrame(flat, 160, 90).sharpness, 0);
  assert.ok(media.scoreGrayFrame(checker, 160, 90).sharpness > 1000);

  const frame = (index: number, sharpness: number, gray?: Uint8Array, brightness = 120) => ({
    index,
    atSeconds: index / 2,
    jpegPath: `f${index}.jpg`,
    sharpness,
    brightness,
    gray,
  });
  // 8 s at 2 fps → 4 windows of 4 candidates.
  const candidates = Array.from({ length: 16 }, (_, i) => frame(i, i === 5 ? 900 : 100 + i));
  const picked = media.selectSharpestFrames(candidates, 2, { maxFrames: 8, secondsPerFrame: 2.5 });
  assert.deepEqual(
    picked.map((f) => f.index),
    [3, 5, 11, 15],
  );

  // 60 s clip: never more than 8 stills.
  const long = Array.from({ length: 60 }, (_, i) => frame(i, 50));
  assert.equal(
    media.selectSharpestFrames(long, 1, { maxFrames: 8, secondsPerFrame: 2.5 }).length,
    8,
  );

  // Camera not moved: the same picture is returned once. A black frame loses against a normal one.
  const still = Array.from({ length: 12 }, (_, i) => frame(i, 500, flat));
  assert.equal(
    media.selectSharpestFrames(still, 2, { maxFrames: 8, secondsPerFrame: 2.5 }).length,
    1,
  );
  const dark = [frame(0, 800, undefined, 4), frame(1, 300)];
  assert.equal(
    media.selectSharpestFrames(dark, 2, { maxFrames: 1, secondsPerFrame: 2.5 })[0].index,
    1,
  );
});

test('container sniffing follows magic bytes, not the claimed type', () => {
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom0000mp42')]);
  assert.equal(media.sniffContainer(mp4), 'mov');
  assert.equal(
    media.sniffContainer(
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0xf7, 0x81]),
    ),
    'matroska',
  );
  assert.equal(media.sniffContainer(silence(1)), 'wav');
  // HLS playlist renamed to .mp4 — the classic ffmpeg local-file / SSRF trick.
  assert.equal(media.sniffContainer(Buffer.from('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n')), null);
});

test('HTTP: silent voice note returns empty text; missing ffmpeg gives a clean 501 for videos', async () => {
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const prevFfmpeg = process.env.FFMPEG_PATH;
  try {
    const { cookie } = await openTestSession(server, port);

    const note = await fetch(`http://127.0.0.1:${port}/api/voice-note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ audioBase64: silence(9).toString('base64'), mimeType: 'audio/wav' }),
    });
    assert.equal(note.status, 200);
    const noteBody = (await note.json()) as { text: string; mode: string; reason: string };
    assert.equal(noteBody.text, '');
    assert.equal(noteBody.reason, 'silent');

    const analyze = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-http-empty',
        transcript: [{ id: 'note-1', speaker: 'voice_note', text: noteBody.text }],
      }),
    });
    assert.equal(analyze.status, 200);
    const analysis = (await analyze.json()) as { evidence: { type: string }[] };
    assert.deepEqual(
      analysis.evidence.filter((e) => e.type === 'transcript'),
      [],
    );

    const wrongType = await fetch(`http://127.0.0.1:${port}/api/video-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mimeType: 'video/x-msvideo', base64Data: 'AAAA' }),
    });
    assert.equal(wrongType.status, 400);

    process.env.FFMPEG_PATH = path.join(os.tmpdir(), 'no-such-dir', 'ffmpeg-missing');
    const noFfmpeg = await fetch(`http://127.0.0.1:${port}/api/video-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4', Cookie: cookie },
      body: new Uint8Array(64),
    });
    assert.equal(noFfmpeg.status, 501);
    assert.equal(((await noFfmpeg.json()) as { code: string }).code, 'FFMPEG_MISSING');
  } finally {
    if (prevFfmpeg === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevFfmpeg;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ---------------------------------------------------------------------------
// Real ffmpeg round trips (skipped on machines without ffmpeg, e.g. plain CI runners)
// ---------------------------------------------------------------------------

const hasFfmpeg = await media.isFfmpegAvailable();
const skip = hasFfmpeg ? false : 'ffmpeg not installed';

function makeTestVideo(dir: string, name: string, audioFilter: string, seconds = 6): string {
  const out = path.join(dir, name);
  const container = name.endsWith('.webm')
    ? ['-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus']
    : ['-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac'];
  execFileSync(
    process.env.FFMPEG_PATH || 'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x240:rate=10:duration=${seconds}`,
      '-f',
      'lavfi',
      '-i',
      audioFilter,
      '-t',
      String(seconds),
      ...container,
      out,
    ],
    { stdio: 'ignore' },
  );
  return out;
}

test(
  'video with a silent track: stills come back, transcript stays empty, temp files are removed',
  { skip },
  async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-test-'));
    const tmpRoot = path.join(work, 'tmp');
    fs.mkdirSync(tmpRoot);
    try {
      const video = makeTestVideo(work, 'still.mp4', 'anullsrc=r=44100:cl=stereo');
      const spy = hallucinatingDeps();
      const out = await ingestVideo(
        {
          mimeType: 'video/mp4',
          fileName: '../../etc/Rund gang.mp4',
          writeInput: (target) => fs.promises.copyFile(video, target),
        },
        { tmpRoot, transcriptionDeps: spy.deps },
      );
      assert.ok(out.photos.length >= 2 && out.photos.length <= 8, `${out.photos.length} stills`);
      for (const p of out.photos) {
        assert.equal(p.mimeType, 'image/jpeg');
        assert.match(p.id, /^[a-zA-Z0-9_-]+$/);
        assert.match(p.fileName, /^[a-zA-Z0-9_-]+\.jpg$/);
        // JPEG magic bytes.
        assert.equal(Buffer.from(p.base64Data!, 'base64').readUInt16BE(0), 0xffd8);
      }
      assert.equal(out.video.hasAudio, true);
      assert.ok(Math.abs(out.video.durationSeconds - 6) < 1);
      assert.deepEqual(out.transcript, []);
      assert.equal(out.audio.text, '');
      assert.equal(out.audio.reason, 'silent');
      assert.deepEqual(spy.calls, []);
      // The stills are accepted as-is by the analyze validation.
      assert.doesNotThrow(() =>
        security.validateAnalyzeBody({ photos: out.photos, transcript: out.transcript }),
      );
      assert.deepEqual(fs.readdirSync(tmpRoot), []);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test(
  'video with an audible track (WebM): sound goes to Gradium as 24-kHz mono WAV and becomes segments',
  { skip },
  async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-test-'));
    try {
      const video = makeTestVideo(work, 'talk.webm', 'sine=frequency=220:sample_rate=48000', 5);
      const spy = spyDeps({
        gradium: async () => ({
          text: 'Notiz vom Keller. Der Zähler ist alt.',
          segments: [
            { text: 'Notiz vom Keller.', startSeconds: 0.2, endSeconds: 1.2 },
            { text: 'Der Zähler ist alt.', startSeconds: 62.4, endSeconds: 64 },
          ],
        }),
      });
      const out = await ingestVideo(
        {
          mimeType: 'video/webm',
          id: 'rundgang-1',
          writeInput: (target) => fs.promises.copyFile(video, target),
        },
        { tmpRoot: work, transcriptionDeps: spy.deps },
      );
      assert.deepEqual(spy.calls, ['gradium']);
      const sent = media.parseWavPcm(spy.wavs[0]);
      assert.equal(sent?.sampleRate, 24000);
      assert.equal(sent?.channels, 1);
      assert.equal(out.audio.mode, 'live-gradium-stt');
      assert.deepEqual(out.transcript, [
        {
          id: 'rundgang-1-audio-1',
          speaker: 'voice_note',
          startSeconds: 0,
          timestamp: '00:00',
          text: 'Notiz vom Keller.',
        },
        {
          id: 'rundgang-1-audio-2',
          speaker: 'voice_note',
          startSeconds: 62,
          timestamp: '01:02',
          text: 'Der Zähler ist alt.',
        },
      ]);
      assert.equal(out.photos[0].id, 'rundgang-1-f01');
      assert.deepEqual(
        fs.readdirSync(work).filter((f) => f.startsWith('aphan-media-')),
        [],
      );
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test(
  'fake videos (playlist text, wrong container, audio only) are rejected and leave no temp files',
  { skip },
  async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-test-'));
    try {
      const cases: [string, string, Buffer][] = [
        ['playlist as mp4', 'video/mp4', Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n')],
        ['wav as mp4', 'video/mp4', tone(2)],
        [
          'mp4 header, garbage body',
          'video/mp4',
          Buffer.concat([
            Buffer.from([0, 0, 0, 0x18]),
            Buffer.from('ftypisom0000isommp41'),
            Buffer.alloc(512, 7),
          ]),
        ],
      ];
      for (const [name, mimeType, data] of cases) {
        await assert.rejects(
          ingestVideo(
            { mimeType, writeInput: (target) => fs.promises.writeFile(target, data) },
            { tmpRoot: work, transcriptionDeps: hallucinatingDeps().deps },
          ),
          security.InputError,
          name,
        );
      }
      await assert.rejects(
        ingestVideo({ mimeType: 'video/x-msvideo', writeInput: async () => {} }, { tmpRoot: work }),
        security.InputError,
      );
      assert.deepEqual(fs.readdirSync(work), []);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
);

test('HTTP: raw and base64 video upload both return stills', { skip }, async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-test-'));
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);

    const video = fs.readFileSync(makeTestVideo(work, 'clip.mp4', 'anullsrc=r=44100:cl=mono', 4));
    const raw = await fetch(
      `http://127.0.0.1:${port}/api/video-ingest?id=clip-raw&fileName=clip.mp4&language=de`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'video/mp4', Cookie: cookie },
        body: new Uint8Array(video),
      },
    );
    assert.equal(raw.status, 200);
    const rawBody = (await raw.json()) as import('../../server/video-ingest.ts').VideoIngestResult;
    assert.ok(rawBody.photos.length >= 1);
    assert.equal(rawBody.photos[0].id, 'clip-raw-f01');
    assert.deepEqual(rawBody.transcript, []);

    const json = await fetch(`http://127.0.0.1:${port}/api/video-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mimeType: 'video/mp4', base64Data: video.toString('base64') }),
    });
    assert.equal(json.status, 200);
    const jsonBody = (await json.json()) as { photos: unknown[]; audio: { reason: string } };
    assert.equal(jsonBody.photos.length, rawBody.photos.length);
    assert.equal(jsonBody.audio.reason, 'silent');

    const notAVideo = await fetch(`http://127.0.0.1:${port}/api/video-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4', Cookie: cookie },
      body: '#EXTM3U\nfile:///etc/passwd\n',
    });
    assert.equal(notAVideo.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(work, { recursive: true, force: true });
  }
});

import crypto from 'node:crypto';
import { getServerConfig } from '../env.ts';
import { openSafeCache } from '../safe-cache.ts';
import {
  MediaToolError,
  classifyAudioLevel,
  isFfmpegAvailable,
  looksLikeSpeech,
  measureWavLevel,
  normalizeAudioToSpeechWav,
  parseWavPcm,
  sniffContainer,
  splitWavAtQuietPoints,
  type AudioLevel,
  type ContainerFormat,
  type WavChunk,
} from '../media.ts';
import type {
  VoiceNoteResponse,
  VoiceTranscriptionMode,
  VoiceTranscriptionReason,
  VoiceTranscriptionSegment,
} from '../../src/pipeline/types.ts';
import { generateGeminiJson } from './gemini.ts';

/**
 * Official German voices from Gradium (`GET /api/voices?include_catalog=true` + `gradium/phonon-voices`).
 * Selected by Yang after listening test (28.11.): `anton` (`3ZKKapPOvuWFcw9f`) with natural original spelling.
 */
export const GRADIUM_GERMAN_VOICES: Readonly<Record<string, string>> = {
  anton: '3ZKKapPOvuWFcw9f',
  valerie: 'POGjiVFGry6yTV2R',
  mats: 'Kf5m22mROozoMWj3',
  carlotta: 'KTGOT2zKx4qk7BbF',
  nele: '2A2fFf8SkDEJ8nzx',
  jule: 'MxhgvuHuUER7qjmL',
};

export function resolveGradiumVoiceId(configuredVoice: string): string {
  const clean = configuredVoice.trim();
  const mapped = GRADIUM_GERMAN_VOICES[clean.toLowerCase()];
  return mapped ?? (clean || GRADIUM_GERMAN_VOICES.anton);
}

/**
 * Pre-TTS German pronunciation table (applied ONLY to the spoken string sent to Gradium TTS;
 * UI text remains untouched). With German voice `anton` + `rewrite_rules: "de", temp: 0.25`,
 * full German compounds ("Zählerschrank", "Hausanschlusskasten", "Schraubsicherungen", "Wärmepumpe")
 * sound best in natural original spelling — only technical acronyms (HAK, ÜSS, SLS) are expanded!
 */
export const GERMAN_TTS_PRONUNCIATIONS: readonly [RegExp, string][] = [
  [/(?<![\p{L}\p{N}])HAK(?![\p{L}\p{N}])/gu, 'Hausanschlusskasten'],
  [/(?<![\p{L}\p{N}])ÜSS(?![\p{L}\p{N}])/gu, 'Überspannungsschutz'],
  [/(?<![\p{L}\p{N}])SLS(?![\p{L}\p{N}])/gu, 'S L S'],
];

export function applyGermanTtsPronunciation(uiText: string): string {
  let spoken = uiText;
  for (const [pattern, replacement] of GERMAN_TTS_PRONUNCIATIONS) {
    spoken = spoken.replace(pattern, replacement);
  }
  return spoken;
}

function buildDemoWav(): Buffer {
  const sampleRate = 8000;
  const samples = Math.floor(sampleRate * 0.5);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, (samples - i) / (sampleRate * 0.1));
    buf.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 520 * i) / sampleRate) * 3500 * fade),
      44 + i * 2,
    );
  }
  return buf;
}

/**
 * F4: Gradium TTS — speaks a concise hands-free warning before the consultant leaves the house.
 * Caches WAV responses on disk in `.cache/gradium/` to conserve credits.
 */
export async function synthesizeBasementWarning(rawText: string): Promise<{
  audioBase64: string;
  mimeType: 'audio/wav';
  mode: 'live-gradium' | 'demo-wav';
  cached: boolean;
}> {
  const cfg = getServerConfig();
  const text = (typeof rawText === 'string' ? rawText : '').trim().slice(0, 400);
  if (!cfg.gradiumKey || !text) {
    return {
      audioBase64: buildDemoWav().toString('base64'),
      mimeType: 'audio/wav',
      mode: 'demo-wav',
      cached: false,
    };
  }

  const voiceId = resolveGradiumVoiceId(cfg.gradiumVoiceId);
  const spokenText = applyGermanTtsPronunciation(text);
  const ttsJsonConfig = { rewrite_rules: 'de', temp: 0.25 } as const;

  const cache = openSafeCache('gradium', { entryPattern: /^[0-9a-f]{28}\.wav$/, maxEntries: 200 });
  const hash = crypto
    .createHash('sha256')
    .update(`v2:${voiceId}:de:t0.25:${spokenText}`)
    .digest('hex')
    .slice(0, 28);
  const cacheFileName = `${hash}.wav`;
  const cachedWav = cache?.read(cacheFileName);
  if (cachedWav) {
    return {
      audioBase64: cachedWav.toString('base64'),
      mimeType: 'audio/wav',
      mode: 'live-gradium',
      cached: true,
    };
  }

  const res = await fetch('https://api.gradium.ai/api/speech/tts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': cfg.gradiumKey,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(18000),
    body: JSON.stringify({
      text: spokenText,
      voice_id: voiceId,
      model_name: 'default',
      output_format: 'wav',
      only_audio: true,
      json_config: ttsJsonConfig,
    }),
  });

  if (!res.ok) {
    throw new Error(`Gradium HTTP ${res.status}`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  cache?.write(cacheFileName, buf);
  return {
    audioBase64: buf.toString('base64'),
    mimeType: 'audio/wav',
    mode: 'live-gradium',
    cached: false,
  };
}

// ---------------------------------------------------------------------------
// Speech-to-text: Gradium STT first, Gemini audio as fallback, speech gate before both
// ---------------------------------------------------------------------------

export const GRADIUM_STT_LANGUAGES = ['de', 'en', 'fr', 'es', 'pt', 'any'] as const;
export type SttLanguage = (typeof GRADIUM_STT_LANGUAGES)[number];

/** Longest audio (voice note or video sound track) that is sent to a speech model. */
export const MAX_SPEECH_SECONDS = 120;

export type SttWord = { text: string; startSeconds: number; endSeconds: number };
export type SttSegment = VoiceTranscriptionSegment;

/**
 * Parses Gradium's `application/x-ndjson` ASR stream: `text` (word + `start_s`), `end_text` (`stop_s`),
 * `step` (VAD, ignored), `error`. Unknown or broken lines are skipped — never turned into words.
 */
export function parseGradiumAsrNdjson(raw: string): { words: SttWord[]; error?: string } {
  const words: SttWord[] = [];
  let error: string | undefined;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('{"type":"step"')) continue;
    let msg: {
      type?: string;
      text?: unknown;
      start_s?: unknown;
      stop_s?: unknown;
      message?: unknown;
    };
    try {
      msg = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
      const start = Number(msg.start_s);
      const startSeconds = Number.isFinite(start) && start >= 0 ? start : 0;
      words.push({ text: msg.text.trim(), startSeconds, endSeconds: startSeconds });
    } else if (msg.type === 'end_text' && words.length > 0) {
      const stop = Number(msg.stop_s);
      const last = words[words.length - 1];
      if (Number.isFinite(stop) && stop >= last.startSeconds) last.endSeconds = stop;
    } else if (msg.type === 'error') {
      error = String(msg.message ?? 'unknown error').slice(0, 200);
    }
  }
  return { words, error };
}

/** Groups timestamped words into sentence-like segments (sentence end, pause > 1.5 s, or 40 words). */
export function groupWordsIntoSegments(words: SttWord[]): SttSegment[] {
  const segments: SttSegment[] = [];
  let current: SttWord[] = [];
  const flush = () => {
    if (current.length === 0) return;
    segments.push({
      text: current.map((w) => w.text).join(' '),
      startSeconds: Math.round(current[0].startSeconds * 100) / 100,
      endSeconds: Math.round(current[current.length - 1].endSeconds * 100) / 100,
    });
    current = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    current.push(w);
    const next = words[i + 1];
    const sentenceEnd = /[.!?…]$/.test(w.text);
    const longPause = next ? next.startSeconds - w.endSeconds > 1.5 : false;
    if (sentenceEnd || longPause || current.length >= 40) flush();
  }
  flush();
  return segments;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Our Gradium plan allows 3 parallel STT sessions (HTTP 400 "Concurrency limit exceeded" above). */
export const GRADIUM_MAX_PARALLEL_SESSIONS = 3;

/** Lets at most `max` tasks run at once; the rest wait in order. */
export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next waiter, so nobody can slip in between.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** One limiter for the whole server: voice notes and video sound tracks share the 3 sessions. */
const gradiumSession = createLimiter(GRADIUM_MAX_PARALLEL_SESSIONS);

/** One Gradium STT request (REST `POST /api/speech/asr`, raw WAV body, NDJSON answer). */
async function requestGradiumWords(
  wav: Buffer,
  opts: { language?: SttLanguage; durationSeconds: number },
): Promise<SttWord[]> {
  const cfg = getServerConfig();
  if (!cfg.gradiumKey) throw new Error('GRADIUM_NOT_CONFIGURED');
  const apiKey = cfg.gradiumKey;

  const url = new URL('https://api.gradium.ai/api/speech/asr');
  url.searchParams.set(
    'json_config',
    JSON.stringify({ language: opts.language ?? 'de', delay_in_frames: 16 }),
  );
  const timeoutMs = Math.min(100_000, 12_000 + Math.round(opts.durationSeconds * 700));

  return gradiumSession(async () => {
    let lastError = 'Gradium STT failed';
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav', 'x-api-key': apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        body: new Uint8Array(wav),
      });
      const body = await res.text();
      if (!res.ok) {
        lastError = `Gradium STT HTTP ${res.status}`;
        // Sessions of another process on the same account: wait once, then let the caller fall back.
        if (attempt === 0 && /concurrency/i.test(body)) {
          await sleep(1500);
          continue;
        }
        throw new Error(lastError);
      }
      const parsed = parseGradiumAsrNdjson(body);
      if (parsed.error) throw new Error(`Gradium STT stream error: ${parsed.error}`);
      return parsed.words;
    }
    throw new Error(lastError);
  });
}

/** One Gradium STT request whose WAV body is written while the person is still speaking. */
export type GradiumWordStream = {
  /** Appends raw PCM (format of the header given at open). */
  write: (pcm: Uint8Array) => void;
  /** Ends the body and waits for the words. */
  finish: () => Promise<SttWord[]>;
  /** Drops the request (the speech was too short, a hum, or the turn never came). */
  abort: () => void;
};

/**
 * Live answers: Gradium reads a request body while it arrives, so audio sent during speech is
 * already transcribed when the person stops. Measured 29.11.2026 on a 3.4 s answer: 1.8 s from the
 * end of the upload to the words with one WAV in one piece, 0.5 s when the same audio was written
 * in real time. Shares the session limiter with every other Gradium call.
 */
export function openGradiumWordStream(opts: {
  sampleRate: number;
  language?: SttLanguage;
  maxSeconds: number;
}): GradiumWordStream {
  const cfg = getServerConfig();
  if (!cfg.gradiumKey) throw new Error('GRADIUM_NOT_CONFIGURED');
  const apiKey = cfg.gradiumKey;

  // Streaming WAV header: unknown length (Gradium and `parseWavPcm` accept 0xFFFFFFFF).
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(0xffffffff, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(opts.sampleRate, 24);
  header.writeUInt32LE(opts.sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(0xffffffff - 36, 40);

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  controller.enqueue(new Uint8Array(header));
  let open = true;
  const aborter = new AbortController();

  const url = new URL('https://api.gradium.ai/api/speech/asr');
  url.searchParams.set(
    'json_config',
    JSON.stringify({ language: opts.language ?? 'de', delay_in_frames: 16 }),
  );
  const timeoutMs = 12_000 + Math.round(opts.maxSeconds * 1000);
  const words = gradiumSession(async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', 'x-api-key': apiKey },
      redirect: 'error',
      signal: AbortSignal.any([aborter.signal, AbortSignal.timeout(timeoutMs)]),
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    const text = await res.text();
    if (!res.ok) throw new Error(`Gradium STT HTTP ${res.status}`);
    const parsed = parseGradiumAsrNdjson(text);
    if (parsed.error) throw new Error(`Gradium STT stream error: ${parsed.error}`);
    return parsed.words;
  });
  words.catch(() => {});

  return {
    write: (pcm) => {
      if (open && pcm.byteLength > 0) controller.enqueue(pcm);
    },
    finish: () => {
      if (open) {
        open = false;
        controller.close();
      }
      return words;
    },
    abort: () => {
      if (open) {
        open = false;
        try {
          controller.error(new Error('aborted'));
        } catch {
          // already closed
        }
      }
      aborter.abort();
    },
  };
}

/**
 * Transcribes audio piece by piece in parallel and puts the words back on one time line.
 * `requestWords` returns words with times relative to its own piece. If one piece fails,
 * the whole transcription fails (no transcript with a hole in the middle).
 */
export async function transcribeChunksInParallel(
  chunks: WavChunk[],
  requestWords: (chunk: WavChunk) => Promise<SttWord[]>,
): Promise<{ text: string; segments: SttSegment[] }> {
  const perChunk = await Promise.all(
    chunks.map(async (chunk) =>
      (await requestWords(chunk)).map((w) => ({
        text: w.text,
        startSeconds: w.startSeconds + chunk.offsetSeconds,
        endSeconds: w.endSeconds + chunk.offsetSeconds,
      })),
    ),
  );
  const segments = groupWordsIntoSegments(perChunk.flat());
  return { text: segments.map((s) => s.text).join(' '), segments };
}

/**
 * Gradium STT with word timestamps. Measured 28.11.2026: one request needs about 1 s + 0.36 s per
 * second of audio, so audio from 24 s on is cut at pauses into up to 3 pieces that run in parallel.
 */
export async function transcribeWavViaGradiumStt(
  wav: Buffer,
  opts: { language?: SttLanguage; durationSeconds?: number } = {},
): Promise<{ text: string; segments: SttSegment[] }> {
  const info = parseWavPcm(wav);
  const chunks: WavChunk[] = info
    ? splitWavAtQuietPoints(wav, info)
    : [{ wav, offsetSeconds: 0, durationSeconds: opts.durationSeconds ?? 30 }];
  return transcribeChunksInParallel(chunks, (chunk) =>
    requestGradiumWords(chunk.wav, {
      language: opts.language,
      durationSeconds: chunk.durationSeconds,
    }),
  );
}

const NON_SPEECH_ONLY =
  /^[\s[\](){}*<>"'„“.…–—-]*(stille|silence|silent|no speech|keine sprache|kein ton|musik|music|rauschen|noise|inaudible|unverständlich|n\/a|none|leer|empty)?[\s[\](){}*<>"'„“.…–—-]*$/i;

export type TranscriptRejection = 'no_speech_detected' | 'implausible_transcript';

/**
 * Plausibility check for a model transcript. Returns '' when the model itself reports no speech,
 * when the "transcript" is only a non-speech marker, or when it contains more words than anyone
 * can speak in the given time (typical for invented text on near-silent audio).
 */
export function sanitizeModelTranscript(
  raw: { hasSpeech?: unknown; transcript?: unknown } | null | undefined,
  durationSeconds?: number,
): { text: string; rejected?: TranscriptRejection } {
  if (!raw || raw.hasSpeech !== true) return { text: '', rejected: 'no_speech_detected' };
  const text = typeof raw.transcript === 'string' ? raw.transcript.trim() : '';
  if (!text || NON_SPEECH_ONLY.test(text)) return { text: '', rejected: 'no_speech_detected' };
  if (durationSeconds !== undefined && Number.isFinite(durationSeconds)) {
    const words = text.split(/\s+/).length;
    if (words > 3 + durationSeconds * 5) return { text: '', rejected: 'implausible_transcript' };
  }
  return { text };
}

const GEMINI_TRANSCRIBE_SYSTEM = [
  'You are a strict speech-to-text transcriber for German or English site-visit conversations.',
  'Write down every clearly audible spoken word, verbatim, in the spoken language.',
  'If nobody speaks (silence, noise, hum, wind, music), the transcript is an empty string.',
  'NEVER describe a scene, NEVER guess, NEVER complete or invent sentences, NEVER translate.',
  'Return JSON {"transcript": string}.',
].join('\n');

const transcriptWords = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/**
 * Share of words two transcripts have in common (0..1, counted with repetitions).
 * Two honest transcriptions of the same audio agree almost word for word; two inventions do not.
 */
export function transcriptAgreement(a: string, b: string): number {
  const common = commonWordCount(a, b);
  return common === null ? 0 : common.common / Math.max(common.lengthA, common.lengthB);
}

/** Share of the SHORTER transcript's words that the longer one also contains (0..1). */
export function transcriptContainment(a: string, b: string): number {
  const common = commonWordCount(a, b);
  return common === null ? 0 : common.common / Math.min(common.lengthA, common.lengthB);
}

function commonWordCount(
  a: string,
  b: string,
): { common: number; lengthA: number; lengthB: number } | null {
  const wordsA = transcriptWords(a);
  const wordsB = transcriptWords(b);
  if (wordsA.length === 0 || wordsB.length === 0) return null;
  const counts = new Map<string, number>();
  for (const w of wordsA) counts.set(w, (counts.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of wordsB) {
    const left = counts.get(w) ?? 0;
    if (left > 0) {
      common++;
      counts.set(w, left - 1);
    }
  }
  return { common, lengthA: wordsA.length, lengthB: wordsB.length };
}

/** Two independent model transcripts must share at least this share of words. */
export const MIN_TRANSCRIPT_AGREEMENT = 0.6;

/** The shorter of two transcripts counts when this share of its words is in the longer one. */
export const MIN_TRANSCRIPT_CONTAINMENT = 0.85;

/**
 * Accepts a model transcript only when two independent runs both heard speech and agree.
 * Measured live 28.11.2026: on silence Gemini answered "" in one run and an invented sentence in
 * the next — a single run cannot be trusted, agreement of two can.
 */
export function reconcileModelTranscripts(
  first: { text: string; rejected?: TranscriptRejection },
  second: { text: string; rejected?: TranscriptRejection },
): { text: string; rejected?: TranscriptRejection } {
  if (!first.text || !second.text) {
    return { text: '', rejected: first.rejected ?? second.rejected ?? 'no_speech_detected' };
  }
  if (transcriptAgreement(first.text, second.text) >= MIN_TRANSCRIPT_AGREEMENT) {
    return { text: first.text };
  }
  // One run heard a few words more (a quiet lead-in, a filler): the shorter transcript is fully
  // confirmed by the other run, so it counts. Measured 29.11.2026: without this, about one live
  // answer in five was dropped although both runs had the answer word for word.
  if (transcriptContainment(first.text, second.text) >= MIN_TRANSCRIPT_CONTAINMENT) {
    const firstWords = transcriptWords(first.text).length;
    const secondWords = transcriptWords(second.text).length;
    return { text: firstWords <= secondWords ? first.text : second.text };
  }
  return { text: '', rejected: 'implausible_transcript' };
}

/**
 * Gemini speech-to-text. Two parallel runs with an "empty when no speech" prompt + schema; the
 * transcript counts only when two runs agree (a third run decides a split). Never cached.
 */
async function transcribeViaGeminiAudio(params: {
  audioBase64: string;
  mimeType: string;
  durationSeconds?: number;
}): Promise<{ text: string; rejected?: TranscriptRejection }> {
  const run = async () => {
    // Transcript only: with an extra "hasSpeech" flag the small model answered "no speech" for
    // about half of clearly spoken answers (measured 29.11.2026); empty text means no speech.
    const out = await generateGeminiJson<{ transcript?: string }>({
      systemInstruction: GEMINI_TRANSCRIBE_SYSTEM,
      parts: [
        { inlineData: { mimeType: params.mimeType, data: params.audioBase64 } },
        { text: 'Transcribe verbatim.' },
      ],
      responseJsonSchema: {
        type: 'object',
        properties: { transcript: { type: 'string' } },
        required: ['transcript'],
      },
      thinkingLevel: 'MINIMAL',
      // Small flash-lite model: measured 29.11.2026 at 0.8 to 1.4 s for a 3 to 6 s German answer,
      // the big default model needed 4 to 8 s (it rejects MINIMAL and thinks on LOW).
      models: getServerConfig().geminiSttModels,
      timeoutMs: 6000,
      // Never cached: a transcript must always be produced fresh from exactly this audio.
      useCache: false,
    });
    const transcript = typeof out.data?.transcript === 'string' ? out.data.transcript : '';
    return sanitizeModelTranscript(
      { hasSpeech: transcript.trim().length > 0, transcript },
      params.durationSeconds,
    );
  };
  const [first, second] = await Promise.all([run(), run()]);
  const agreed = reconcileModelTranscripts(first, second);
  if (agreed.text || (!first.text && !second.text)) return agreed;
  // One run heard words, the other nothing or something else (the small model now and then
  // answers "" on clear speech): a third run decides, two of three must agree.
  const third = await run();
  const withFirst = reconcileModelTranscripts(third, first);
  if (withFirst.text) return withFirst;
  const withSecond = reconcileModelTranscripts(third, second);
  return withSecond.text ? withSecond : agreed;
}

export type TranscriptionMode = VoiceTranscriptionMode;
export type TranscriptionReason = VoiceTranscriptionReason;
/** Same shape as the `/api/voice-note` answer (`VoiceNoteResponse` in `src/pipeline/types.ts`). */
export type TranscriptionResult = VoiceNoteResponse;

/** Injectable partner calls (tests run without network; `null` = partner not available). */
export type TranscriptionDeps = {
  gradiumStt?:
    | ((
        wav: Buffer,
        opts: { language?: SttLanguage; durationSeconds?: number },
      ) => Promise<{ text: string; segments: SttSegment[] }>)
    | null;
  geminiAudio?:
    | ((params: {
        audioBase64: string;
        mimeType: string;
        durationSeconds?: number;
      }) => Promise<{ text: string; rejected?: TranscriptRejection }>)
    | null;
  normalizeAudio?:
    ((audio: Buffer, format: ContainerFormat, maxSeconds: number) => Promise<Buffer>) | null;
};

const MIME_TO_CONTAINER: Record<string, ContainerFormat> = {
  'audio/webm': 'matroska',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

const emptyResult = (
  mode: TranscriptionMode,
  reason: TranscriptionReason,
  extra: Partial<TranscriptionResult> = {},
): TranscriptionResult => ({ text: '', mode, reason, segments: [], ...extra });

/**
 * Transcribes one audio buffer. Order:
 *  1. Decode to 24 kHz mono WAV (as-is for PCM WAV, else via ffmpeg) and measure the level.
 *     Silent / too short / undecodable audio returns '' WITHOUT any model call.
 *  2. Gradium STT (word timestamps). No words from Gradium = no speech = '' (no second opinion
 *     from a generative model, which is where invented transcripts come from).
 *  3. Gemini audio only when Gradium is not configured or failed technically, and only for audio
 *     whose measured level moves like speech; two runs must agree (see `transcribeViaGeminiAudio`).
 */
export async function transcribeAudioBuffer(
  params: { audio: Buffer; mimeType?: string; language?: SttLanguage },
  deps: TranscriptionDeps = {},
): Promise<TranscriptionResult> {
  const cfg = getServerConfig();
  const gradiumStt =
    deps.gradiumStt !== undefined
      ? deps.gradiumStt
      : cfg.gradiumKey
        ? transcribeWavViaGradiumStt
        : null;
  const geminiAudio =
    deps.geminiAudio !== undefined
      ? deps.geminiAudio
      : cfg.geminiKey
        ? transcribeViaGeminiAudio
        : null;

  const mimeType = (params.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (params.audio.length < 64) return emptyResult('no-speech', 'too_short');

  // 1. Get measurable PCM.
  let wav: Buffer | null = null;
  let info = parseWavPcm(params.audio);
  if (info && info.durationSeconds <= MAX_SPEECH_SECONDS) {
    wav = params.audio;
  } else {
    const normalizeAudio =
      deps.normalizeAudio !== undefined
        ? deps.normalizeAudio
        : (await isFfmpegAvailable())
          ? normalizeAudioToSpeechWav
          : null;
    info = null;
    if (normalizeAudio) {
      const format = sniffContainer(params.audio.subarray(0, 16)) ?? MIME_TO_CONTAINER[mimeType];
      if (!format) return emptyResult('no-speech', 'unreadable_audio');
      try {
        wav = await normalizeAudio(params.audio, format, MAX_SPEECH_SECONDS);
        info = parseWavPcm(wav);
      } catch (e) {
        if (!(e instanceof MediaToolError) || e.code === 'FFMPEG_MISSING') throw e;
        return emptyResult('no-speech', 'unreadable_audio');
      }
      if (!info) return emptyResult('no-speech', 'unreadable_audio');
    }
    // Without ffmpeg (e.g. WebM on a machine without it) the level stays unknown and no speech
    // model is asked at all (`unverified_audio`): an unchecked recording could be silent.
  }

  let level: AudioLevel | undefined;
  if (wav && info) {
    level = measureWavLevel(wav, info);
    const verdict = classifyAudioLevel(level);
    if (verdict !== 'ok') {
      return emptyResult('no-speech', verdict, { durationSeconds: level.durationSeconds, level });
    }
  }
  const durationSeconds = level?.durationSeconds;
  const meta = { durationSeconds, level };

  // 2. Gradium STT.
  let gradiumFailed = false;
  if (gradiumStt && wav) {
    try {
      const out = await gradiumStt(wav, { language: params.language, durationSeconds });
      const text = out.text.trim();
      if (!text) return emptyResult('live-gradium-stt', 'no_speech_detected', meta);
      return { text, mode: 'live-gradium-stt', segments: out.segments, ...meta };
    } catch (e) {
      gradiumFailed = true;
      console.warn(`[stt] Gradium STT failed, falling back to Gemini: ${(e as Error).message}`);
    }
  }

  // 3. Gemini audio fallback. A generative model invents sentences on silence and steady noise,
  //    so it only ever hears audio whose level was measured and moves like speech.
  if (geminiAudio) {
    if (!wav || !level) {
      return emptyResult('no-speech', 'unverified_audio', { gradiumFailed });
    }
    if (!looksLikeSpeech(level)) {
      return emptyResult('no-speech', 'no_speech_detected', { ...meta, gradiumFailed });
    }
    const out = await geminiAudio({
      audioBase64: wav.toString('base64'),
      mimeType: 'audio/wav',
      durationSeconds,
    });
    if (!out.text) {
      return emptyResult('live-gemini-audio', out.rejected ?? 'no_speech_detected', {
        ...meta,
        gradiumFailed,
      });
    }
    return {
      text: out.text,
      mode: 'live-gemini-audio',
      segments: [{ text: out.text, startSeconds: 0, endSeconds: durationSeconds ?? 0 }],
      ...meta,
      gradiumFailed,
    };
  }

  return emptyResult('no-speech', 'no_stt_available', { ...meta, gradiumFailed });
}

/**
 * F4: Solo voice note transcription (§ 201 StGB safe — consultant's own short voice memo).
 * Gradium STT first, Gemini audio fallback. Silent / empty / too short audio always yields `text: ''`.
 */
export async function transcribeSoloVoiceNote(
  params: {
    audioBase64?: string;
    mimeType?: string;
    fallbackText?: string;
    language?: SttLanguage;
  },
  deps: TranscriptionDeps = {},
): Promise<TranscriptionResult> {
  const fallback = typeof params.fallbackText === 'string' ? params.fallbackText.trim() : '';
  if (!params.audioBase64) {
    // No recording at all: typed text or the clearly labelled demo note.
    const text =
      fallback ||
      'Zählerschrank im Keller auf alter Holztafel, Hausanschlusskasten noch verplombt.';
    return {
      text,
      mode: 'demo-note',
      segments: [{ text, startSeconds: 0, endSeconds: 0 }],
    };
  }

  const out = await transcribeAudioBuffer(
    {
      audio: Buffer.from(params.audioBase64, 'base64'),
      mimeType: params.mimeType,
      language: params.language,
    },
    deps,
  );
  // No speech service reachable: keep what the consultant typed, never a placeholder sentence.
  if (out.reason === 'no_stt_available' && fallback) {
    return {
      ...out,
      text: fallback,
      mode: 'demo-note',
      reason: undefined,
      segments: [{ text: fallback, startSeconds: 0, endSeconds: 0 }],
    };
  }
  return out;
}

export async function probeGradiumLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.gradiumKey) return { ok: false, detail: 'No Gradium API key configured' };
  try {
    const wav = await synthesizeBasementWarning('Hausanschlusskasten prüfen.');
    return {
      ok: wav.mode === 'live-gradium' && wav.audioBase64.length > 100,
      detail: `Live (${wav.cached ? 'cached WAV' : 'synthesized WAV'}, voice ${cfg.gradiumVoiceId})`,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

/**
 * Real STT round trip: Gradium TTS speaks a known German sentence, Gradium STT must hear it back.
 * Costs a few credits per run (about 2 s of audio).
 */
export async function probeGradiumSttLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.gradiumKey) return { ok: false, detail: 'No Gradium API key configured' };
  try {
    const spoken = await synthesizeBasementWarning('Hausanschlusskasten prüfen.');
    if (spoken.mode !== 'live-gradium') return { ok: false, detail: 'TTS sample unavailable' };
    const wav = Buffer.from(spoken.audioBase64, 'base64');
    const started = Date.now();
    const out = await transcribeWavViaGradiumStt(wav, {
      language: 'de',
      durationSeconds: parseWavPcm(wav)?.durationSeconds,
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    return {
      ok: /hausanschluss/i.test(out.text),
      detail: `STT round trip heard "${out.text.slice(0, 80)}" in ${seconds} s (language de, word timestamps)`,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

/**
 * Speech-to-text that starts while the person is still speaking (live answers only).
 *
 * The browser sends the PCM of an utterance in small pieces (`POST /api/voice-stt-stream`) while
 * it is being spoken; the pieces are written straight into one open Gradium request. When the
 * utterance ends, the normal live turn (`/api/voice-live-turn`) arrives with the complete WAV and
 * the stream id. Only if the streamed audio is byte for byte the start of that WAV, the rest is
 * appended and the words of the open request are used; otherwise the stream is dropped and the
 * WAV goes the normal way. The transcript therefore always belongs to exactly the stored audio.
 *
 * Measured 29.11.2026 (3.4 s answer): words 1.8 s after the end of the upload in one piece,
 * 0.5 s when the audio was already written during speech.
 */
import { getServerConfig } from './env.ts';
import { parseWavPcm } from './media.ts';
import {
  groupWordsIntoSegments,
  openGradiumWordStream,
  type GradiumWordStream,
  type SttSegment,
} from './partners/gradium.ts';

export const LIVE_STT_SAMPLE_RATE = 16_000;
/** Leaves one of Gradium's 3 sessions for voice notes and videos. */
const MAX_OPEN_STREAMS = 2;
const MAX_STREAM_SECONDS = 12;
const MAX_STREAM_BYTES = MAX_STREAM_SECONDS * LIVE_STT_SAMPLE_RATE * 2;
/** A stream without a new piece or its turn for this long is dropped. */
const IDLE_MS = 8_000;
const MAX_AGE_MS = 30_000;
const FINISH_TIMEOUT_MS = 8_000;

type LiveSttStream = {
  visitId: string;
  createdAt: number;
  lastAt: number;
  nextSeq: number;
  outOfOrder: Map<number, Buffer>;
  received: Buffer[];
  bytes: number;
  gradium: GradiumWordStream;
};

type OpenStream = typeof openGradiumWordStream;

const streams = new Map<string, LiveSttStream>();

function drop(id: string): void {
  const s = streams.get(id);
  if (!s) return;
  streams.delete(id);
  s.gradium.abort();
}

function sweep(now: number): void {
  for (const [id, s] of streams) {
    if (now - s.lastAt > IDLE_MS || now - s.createdAt > MAX_AGE_MS) drop(id);
  }
}

export type LiveSttChunkResult = { accepted: boolean; reason?: string };

/** One piece of an utterance (`seq` 0, 1, 2 …), or `cancel` when the utterance was discarded. */
export function appendLiveSttChunk(
  input: { streamId: string; visitId: string; seq: number; pcm?: Buffer; cancel?: boolean },
  deps: { open?: OpenStream; now?: number } = {},
): LiveSttChunkResult {
  const now = deps.now ?? Date.now();
  sweep(now);
  const existing = streams.get(input.streamId);
  if (input.cancel) {
    // Only the visit that opened a stream may cancel it.
    if (existing && existing.visitId !== input.visitId) {
      return { accepted: false, reason: 'visit_mismatch' };
    }
    drop(input.streamId);
    return { accepted: true };
  }
  const pcm = input.pcm ?? Buffer.alloc(0);
  if (pcm.length % 2 !== 0) return { accepted: false, reason: 'odd_pcm' };

  let s = existing;
  if (!s) {
    if (input.seq !== 0) return { accepted: false, reason: 'unknown_stream' };
    if (streams.size >= MAX_OPEN_STREAMS) return { accepted: false, reason: 'busy' };
    // Live answers go to Gemini (LIVE_STT_ENGINE): no Gradium session is opened at all.
    if (!deps.open && getServerConfig().liveSttEngine !== 'gradium') {
      return { accepted: false, reason: 'unavailable' };
    }
    let gradium: GradiumWordStream;
    try {
      gradium = (deps.open ?? openGradiumWordStream)({
        sampleRate: LIVE_STT_SAMPLE_RATE,
        language: 'de',
        maxSeconds: MAX_STREAM_SECONDS,
      });
    } catch {
      return { accepted: false, reason: 'unavailable' };
    }
    s = {
      visitId: input.visitId,
      createdAt: now,
      lastAt: now,
      nextSeq: 0,
      outOfOrder: new Map(),
      received: [],
      bytes: 0,
      gradium,
    };
    streams.set(input.streamId, s);
  }
  if (s.visitId !== input.visitId) return { accepted: false, reason: 'visit_mismatch' };
  s.lastAt = now;
  if (input.seq < s.nextSeq || s.outOfOrder.has(input.seq)) return { accepted: true };

  s.outOfOrder.set(input.seq, pcm);
  while (s.outOfOrder.has(s.nextSeq)) {
    const piece = s.outOfOrder.get(s.nextSeq)!;
    s.outOfOrder.delete(s.nextSeq);
    s.received.push(piece);
    s.bytes += piece.length;
    s.gradium.write(new Uint8Array(piece));
    s.nextSeq++;
  }
  if (s.bytes > MAX_STREAM_BYTES || s.outOfOrder.size > 16) {
    drop(input.streamId);
    return { accepted: false, reason: 'too_long' };
  }
  return { accepted: true };
}

/**
 * Words for the complete utterance `wav` from its open stream, or `null` (no stream, other audio,
 * Gradium error): then the caller transcribes `wav` the normal way.
 */
export async function takeLiveSttStream(
  streamId: string,
  visitId: string,
  wav: Buffer,
): Promise<{ text: string; segments: SttSegment[] } | null> {
  const s = streams.get(streamId);
  if (!s) return null;
  streams.delete(streamId);
  const info = parseWavPcm(wav);
  if (
    s.visitId !== visitId ||
    !info ||
    info.sampleRate !== LIVE_STT_SAMPLE_RATE ||
    info.channels !== 1 ||
    info.bitsPerSample !== 16
  ) {
    s.gradium.abort();
    return null;
  }
  const pcm = wav.subarray(info.dataOffset, info.dataOffset + info.dataLength);
  const streamed = Buffer.concat(s.received);
  if (streamed.length > pcm.length || !pcm.subarray(0, streamed.length).equals(streamed)) {
    s.gradium.abort();
    return null;
  }
  s.gradium.write(new Uint8Array(pcm.subarray(streamed.length)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const words = await Promise.race([
      s.gradium.finish(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('stream timeout')), FINISH_TIMEOUT_MS);
      }),
    ]);
    const segments = groupWordsIntoSegments(words);
    return { text: segments.map((seg) => seg.text).join(' '), segments };
  } catch {
    s.gradium.abort();
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Frees the Gradium session of a stream that was not used (silent audio, no turn). */
export function discardLiveSttStream(streamId: string): void {
  drop(streamId);
}

/** Tests only. */
export function openLiveSttStreamCount(): number {
  return streams.size;
}

/**
 * Sends the PCM of the utterance being spoken to the server in small pieces, so speech-to-text
 * runs during speech (`server/live-stt-stream.ts`). The sealed WAV still goes the normal way with
 * the stream id; the server only uses the stream when it is exactly the start of that WAV.
 * Anything going wrong (offline, server busy, old server) just means: no stream id, normal path.
 *
 * Switch off with `localStorage.setItem('aphan.sttStream', '0')`.
 */

export type LiveSttStreamPost = (body: {
  streamId: string;
  visitId: string;
  seq: number;
  pcmBase64?: string;
  cancel?: boolean;
}) => Promise<boolean>;

export type LiveSttStreamer = {
  /** Speech started: the pre-roll and the first frame(s). */
  begin: (initial: Int16Array[]) => void;
  /** One more frame of the same utterance (exactly what goes into the sealed WAV). */
  push: (pcm: Int16Array) => void;
  /** Utterance sealed: the stream id to send with the turn, if the stream is usable. */
  end: () => string | undefined;
  /** Utterance discarded (too short, hum, dictation): frees the server stream. */
  cancel: () => void;
};

const SAMPLE_RATE = 16_000;

export function isLiveSttStreamingSwitchedOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('aphan.sttStream') === '0';
  } catch {
    return false;
  }
}

export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function merge(parts: Int16Array[], total: number): Int16Array {
  const out = new Int16Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function createLiveSttStreamer(opts: {
  visitId: string;
  isEnabled: () => boolean;
  post: LiveSttStreamPost;
  newId?: () => string;
  /** No stream for coughs and clicks: start once this much audio is there. */
  minStartSamples?: number;
  sendEverySamples?: number;
  maxSamples?: number;
}): LiveSttStreamer {
  const minStart = opts.minStartSamples ?? Math.round(SAMPLE_RATE * 0.6);
  const sendEvery = opts.sendEverySamples ?? Math.round(SAMPLE_RATE * 0.3);
  const maxSamples = opts.maxSamples ?? Math.round(SAMPLE_RATE * 11);
  const newId = opts.newId ?? (() => crypto.randomUUID());

  let streamId: string | null = null;
  let seq = 0;
  let pending: Int16Array[] = [];
  let pendingCount = 0;
  let total = 0;
  let broken = false;
  let chain: Promise<void> = Promise.resolve();

  const reset = () => {
    streamId = null;
    seq = 0;
    pending = [];
    pendingCount = 0;
    total = 0;
    broken = false;
  };

  const send = (body: Parameters<LiveSttStreamPost>[0]) => {
    chain = chain
      .then(() => opts.post(body))
      .then((ok) => {
        if (!ok && streamId === body.streamId) broken = true;
      })
      .catch(() => {
        if (streamId === body.streamId) broken = true;
      });
  };

  const flush = () => {
    if (!streamId || broken || pendingCount === 0) return;
    const piece = merge(pending, pendingCount);
    pending = [];
    pendingCount = 0;
    send({ streamId, visitId: opts.visitId, seq: seq++, pcmBase64: int16ToBase64(piece) });
  };

  const maybeFlush = () => {
    if (total > maxSamples) {
      broken = true;
      return;
    }
    if (total < minStart) return;
    if (seq === 0 || pendingCount >= sendEvery) flush();
  };

  return {
    begin(initial) {
      if (streamId && seq > 0) send({ streamId, visitId: opts.visitId, seq: 0, cancel: true });
      reset();
      if (!opts.isEnabled()) return;
      streamId = newId();
      for (const part of initial) {
        pending.push(part);
        pendingCount += part.length;
        total += part.length;
      }
      maybeFlush();
    },
    push(pcm) {
      if (!streamId || broken) return;
      pending.push(pcm);
      pendingCount += pcm.length;
      total += pcm.length;
      maybeFlush();
    },
    end() {
      const id = streamId && seq > 0 && !broken ? streamId : undefined;
      if (streamId && seq > 0 && !id) {
        send({ streamId, visitId: opts.visitId, seq: 0, cancel: true });
      }
      reset();
      return id;
    },
    cancel() {
      if (streamId && seq > 0) send({ streamId, visitId: opts.visitId, seq: 0, cancel: true });
      reset();
    },
  };
}

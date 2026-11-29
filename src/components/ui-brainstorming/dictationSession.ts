/**
 * Shared ground between field dictation and the continuous visit recording.
 *
 * Two promises towards the consultant:
 *  1. Dictation never takes the microphone away from a running visit recording. The recording
 *     publishes its `MediaStream` here and dictation listens on that same stream.
 *  2. What the consultant dictates into a field is NOT a customer statement. While a dictation
 *     hold is active, the conversation analysis skips the microphone frames: nothing reaches the
 *     transcript, no answer is proposed and no question is ticked. The original recording file
 *     itself keeps running untouched (original evidence stays complete).
 *
 * No DOM access at module level, so the hold logic is testable in Node.
 */

/** Room echo and the last syllable after the stop tap still belong to the dictation. */
export const DICTATION_RELEASE_GUARD_MS = 400;

type AudioTrackLike = { readyState: string };
type MicStreamLike = { active: boolean; getAudioTracks: () => AudioTrackLike[] };

let visitMicStream: MicStreamLike | null = null;
let openHolds = 0;
let lastReleaseAtMs = Number.NEGATIVE_INFINITY;

/** Called by the visit recording once its microphone stream is open (and with `null` on stop). */
export function publishVisitMicStream(stream: MicStreamLike | null): void {
  visitMicStream = stream;
}

/** The microphone stream of the running visit recording, or `null` when nothing is recording. */
export function getLiveVisitMicStream<T extends MicStreamLike = MediaStream>(): T | null {
  const stream = visitMicStream;
  if (!stream || !stream.active) return null;
  if (!stream.getAudioTracks().some((t) => t.readyState === 'live')) return null;
  return stream as T;
}

/** Starts a hold; the returned function ends it (safe to call more than once). */
export function beginDictationHold(): (nowMs?: number) => void {
  openHolds += 1;
  let released = false;
  return (nowMs = Date.now()) => {
    if (released) return;
    released = true;
    openHolds = Math.max(0, openHolds - 1);
    lastReleaseAtMs = nowMs;
  };
}

export function isDictationHoldActive(nowMs = Date.now()): boolean {
  if (openHolds > 0) return true;
  return nowMs - lastReleaseAtMs < DICTATION_RELEASE_GUARD_MS;
}

/**
 * Gate for the frame loop of the conversation analysis. Call it once per microphone frame:
 * `true` means "skip this frame".
 *  - First held frame: `sealBefore` closes what was said BEFORE the dictation, so the customer's
 *    last words are still analysed normally.
 *  - First frame after the hold: `discardHeld` clears every buffer, so no dictated audio can
 *    leak into the next utterance through a pre-roll.
 */
export function createDictationFrameGate(
  hooks: { sealBefore: () => void; discardHeld: () => void },
  isHeld: (nowMs?: number) => boolean = isDictationHoldActive,
): (nowMs?: number) => boolean {
  let wasHeld = false;
  return (nowMs) => {
    if (isHeld(nowMs)) {
      if (!wasHeld) {
        wasHeld = true;
        hooks.sealBefore();
      }
      return true;
    }
    if (wasHeld) {
      wasHeld = false;
      hooks.discardHeld();
    }
    return false;
  };
}

export function resetDictationSessionForTests(): void {
  visitMicStream = null;
  openHolds = 0;
  lastReleaseAtMs = Number.NEGATIVE_INFINITY;
}

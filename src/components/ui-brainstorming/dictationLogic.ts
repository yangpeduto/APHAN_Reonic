/**
 * Pure logic for field dictation (no DOM, no network), so it can be tested in Node.
 *
 * A dictation never saves anything: it only writes text into the draft of an input field.
 * The consultant still reads, corrects and saves the value himself.
 */

// ---------------------------------------------------------------------------
// Draft: text that was in the field + finished phrases + the phrase still being spoken
// ---------------------------------------------------------------------------

export type DictationDraft = {
  /** Text that was in the field before dictation started (or after the last manual edit). */
  base: string;
  /** Phrases the recognizer has finished. */
  finals: string[];
  /** Phrase still being spoken; replaced by every newer interim result. */
  interim: string;
};

/** Single-line fields: collapse line breaks and repeated spaces of a recognized phrase. */
export function cleanSpokenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Joins two text parts with exactly one space, without touching what the user typed. */
export function joinSpoken(left: string, right: string): string {
  const addition = cleanSpokenText(right);
  if (!addition) return left;
  if (!left.trim()) return addition;
  if (/\s$/.test(left) || /^[.,;:!?)]/.test(addition)) return left + addition;
  return `${left} ${addition}`;
}

export function startDictationDraft(currentValue: string): DictationDraft {
  return { base: currentValue, finals: [], interim: '' };
}

/** The value shown in the field while dictating. */
export function composeDictatedValue(draft: DictationDraft): string {
  let value = draft.base;
  for (const phrase of draft.finals) value = joinSpoken(value, phrase);
  return joinSpoken(value, draft.interim);
}

/** A finished phrase arrives (server transcription): it is appended, the interim text ends. */
export function appendFinalPhrase(draft: DictationDraft, text: string): DictationDraft {
  const phrase = cleanSpokenText(text);
  if (!phrase) return { ...draft, interim: '' };
  return { base: draft.base, finals: [...draft.finals, phrase], interim: '' };
}

/**
 * The user typed into the field while dictating: his text wins and becomes the new base.
 * Phrases recognized before this moment are already part of that text and are dropped.
 */
export function rebaseDictationDraft(typedValue: string): DictationDraft {
  return { base: typedValue, finals: [], interim: '' };
}

/** Folds the finished phrases into the base (used when a recognition session restarts). */
export function commitDictationDraft(draft: DictationDraft): DictationDraft {
  return {
    base: composeDictatedValue({ ...draft, interim: '' }),
    finals: [],
    interim: '',
  };
}

export type RecognitionResultLike = { isFinal: boolean; transcript: string };

/**
 * Browser `SpeechRecognition` delivers one cumulative result list per session. Results before
 * `skipCount` were already taken over (manual edit in between) and are ignored.
 * Android Chrome repeats a growing final phrase as several final results; a final that only
 * extends the previous one replaces it instead of being added a second time.
 */
export function splitRecognitionResults(
  results: readonly RecognitionResultLike[],
  skipCount = 0,
): { finals: string[]; interim: string } {
  const finals: string[] = [];
  const interimParts: string[] = [];
  for (let i = Math.max(0, skipCount); i < results.length; i++) {
    const text = cleanSpokenText(results[i].transcript);
    if (!text) continue;
    if (!results[i].isFinal) {
      interimParts.push(text);
      continue;
    }
    const previous = finals[finals.length - 1];
    if (previous !== undefined && text.toLowerCase().startsWith(previous.toLowerCase())) {
      finals[finals.length - 1] = text;
    } else {
      finals.push(text);
    }
  }
  return { finals, interim: interimParts.join(' ') };
}

// ---------------------------------------------------------------------------
// Which way the speech is recognized
// ---------------------------------------------------------------------------

export type DictationEngine =
  /** Continuous visit recording is running: listen on ITS microphone stream, transcribe on the server. */
  | 'visit-stream'
  /** Browser speech recognition with live interim results. */
  | 'browser'
  /** Own short microphone capture, transcribed on the server. */
  | 'own-mic';

/**
 * While the visit recording holds the microphone, dictation must never open a second capture
 * (mobile browsers hand the microphone to the newest consumer and the recording would go silent).
 */
export function pickDictationEngine(caps: {
  hasLiveVisitStream: boolean;
  hasBrowserRecognition: boolean;
  canCaptureAudio: boolean;
}): DictationEngine | null {
  if (caps.hasLiveVisitStream) return caps.canCaptureAudio ? 'visit-stream' : null;
  if (caps.hasBrowserRecognition) return 'browser';
  if (caps.canCaptureAudio) return 'own-mic';
  return null;
}

// ---------------------------------------------------------------------------
// Phrase segmenter for the server way: cut the microphone signal at natural pauses
// ---------------------------------------------------------------------------

export const DICTATION_SAMPLE_RATE = 16_000;
const PRE_ROLL_SAMPLES = Math.round(DICTATION_SAMPLE_RATE * 0.3);
const MIN_PHRASE_SAMPLES = Math.round(DICTATION_SAMPLE_RATE * 0.35);
const PAUSE_MS = 650;
const MAX_PHRASE_SEC = 12;

export type DictationSegmenter = {
  /** Feed one 16 kHz mono frame with its RMS level (0..1) and duration. */
  push: (pcm: Int16Array, rms: number, frameMs: number) => void;
  /** Seal what is being spoken right now (user tapped stop). */
  flush: () => void;
  /** Milliseconds since the last voiced frame (for the calm auto-stop). */
  silentForMs: () => number;
};

export function createDictationSegmenter(
  onPhrase: (samples: Int16Array) => void,
): DictationSegmenter {
  let noiseFloor = 0.006;
  let preRoll: Int16Array[] = [];
  let preRollCount = 0;
  let active: Int16Array[] = [];
  let activeCount = 0;
  let inSpeech = false;
  let voicedHoldMs = 0;
  let pauseMs = 0;
  let quietMs = 0;

  const seal = () => {
    const count = activeCount;
    const chunks = active;
    active = [];
    activeCount = 0;
    inSpeech = false;
    pauseMs = 0;
    voicedHoldMs = 0;
    if (count < MIN_PHRASE_SAMPLES) return;
    const merged = new Int16Array(count);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    onPhrase(merged);
  };

  return {
    push(pcm, rms, frameMs) {
      if (!inSpeech) noiseFloor = noiseFloor * 0.95 + Math.min(rms, 0.08) * 0.05;
      const threshold = Math.max(0.012, Math.min(0.14, noiseFloor * 2.4));
      const voiced = rms >= threshold;
      quietMs = voiced ? 0 : quietMs + frameMs;

      if (!inSpeech) {
        voicedHoldMs = voiced ? voicedHoldMs + frameMs : Math.max(0, voicedHoldMs - frameMs * 0.5);
        if (voiced && voicedHoldMs >= 90) {
          inSpeech = true;
          pauseMs = 0;
          active = [...preRoll, pcm];
          activeCount = preRollCount + pcm.length;
          preRoll = [];
          preRollCount = 0;
          return;
        }
        preRoll.push(pcm);
        preRollCount += pcm.length;
        while (preRoll.length > 1 && preRollCount - preRoll[0].length >= PRE_ROLL_SAMPLES) {
          preRollCount -= preRoll[0].length;
          preRoll.shift();
        }
        return;
      }

      active.push(pcm);
      activeCount += pcm.length;
      pauseMs = voiced ? 0 : pauseMs + frameMs;
      if (pauseMs >= PAUSE_MS || activeCount / DICTATION_SAMPLE_RATE >= MAX_PHRASE_SEC) seal();
    },
    flush() {
      if (inSpeech) seal();
    },
    silentForMs: () => quietMs,
  };
}

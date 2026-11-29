import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeVoiceNoteViaServer } from '../../pipeline/client';
import {
  DICTATION_SAMPLE_RATE,
  appendFinalPhrase,
  commitDictationDraft,
  composeDictatedValue,
  createDictationSegmenter,
  pickDictationEngine,
  rebaseDictationDraft,
  splitRecognitionResults,
  startDictationDraft,
  type DictationDraft,
  type DictationEngine,
} from './dictationLogic.ts';
import { beginDictationHold, getLiveVisitMicStream } from './dictationSession.ts';
import { downsampleFloat32ToInt16, encodePcm16ToWavBytes } from './useContinuousVoiceCopilot';

export type DictationState = 'idle' | 'listening' | 'finishing';

/** Forgotten microphone: stop calmly after this much silence, and after this total time. */
const AUTO_STOP_SILENCE_MS = 15_000;
const MAX_DICTATION_MS = 120_000;

const HINT_MIC_BLOCKED = 'Mikrofon ist nicht freigegeben.';
const HINT_NO_SERVICE = 'Spracherkennung ist gerade nicht erreichbar.';
const HINT_NOTHING_HEARD = 'Nichts verstanden. Bitte noch einmal sprechen.';

type BrowserRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult:
    | ((ev: {
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function getRecognitionCtor(): (new () => BrowserRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  return (
    ((w.SpeechRecognition ?? w.webkitSpeechRecognition) as new () => BrowserRecognition) ?? null
  );
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ??
    null
  );
}

function detectCapabilities() {
  const hasAudioContext = getAudioContextCtor() !== null;
  return {
    hasBrowserRecognition: getRecognitionCtor() !== null,
    canOpenOwnMic:
      hasAudioContext &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function',
    hasAudioContext,
  };
}

/**
 * Dictation for one text field. `value` / `onChange` are the field's own draft state:
 * spoken text appears there, stays editable and is never saved automatically.
 */
export function useDictation(params: { value: string; onChange: (next: string) => void }): {
  /** False when neither a microphone nor a recognizer exists: hide the button. */
  available: boolean;
  state: DictationState;
  /** Short calm note (e.g. microphone not allowed); never a popup. */
  hint: string | null;
  toggle: () => void;
  stop: () => void;
} {
  const [state, setState] = useState<DictationState>('idle');
  const [hint, setHint] = useState<string | null>(null);
  const [available] = useState(() => {
    const caps = detectCapabilities();
    return caps.hasBrowserRecognition || caps.canOpenOwnMic;
  });

  const paramsRef = useRef(params);
  paramsRef.current = params;

  const draftRef = useRef<DictationDraft>(startDictationDraft(''));
  /** Values this hook wrote itself; anything else arriving in `value` was typed by the user. */
  const ownValuesRef = useRef<string[]>([]);
  const stateRef = useRef<DictationState>('idle');
  /** Bumped on every start/stop so late callbacks of an old run are ignored. */
  const runRef = useRef(0);
  const stopRunRef = useRef<(() => void) | null>(null);
  const skipResultsRef = useRef(0);
  const seenResultsRef = useRef(0);

  const setRunState = useCallback((next: DictationState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const emit = useCallback((draft: DictationDraft) => {
    draftRef.current = draft;
    const next = composeDictatedValue(draft);
    ownValuesRef.current = [...ownValuesRef.current.slice(-7), next];
    if (next !== paramsRef.current.value) paramsRef.current.onChange(next);
  }, []);

  // The user typed while dictating: his text wins and becomes the new base.
  useEffect(() => {
    if (stateRef.current === 'idle') return;
    if (ownValuesRef.current.includes(params.value)) return;
    draftRef.current = rebaseDictationDraft(params.value);
    ownValuesRef.current = [params.value];
    skipResultsRef.current = seenResultsRef.current;
  }, [params.value]);

  const startServerEngine = useCallback(
    async (engine: Exclude<DictationEngine, 'browser'>, run: number, releaseHold: () => void) => {
      const AudioCtx = getAudioContextCtor();
      if (!AudioCtx) {
        releaseHold();
        setRunState('idle');
        return;
      }
      // Create the context inside the tap (Safari keeps contexts created later suspended).
      const audioCtx = new AudioCtx();
      void audioCtx.resume().catch(() => {});

      let stream: MediaStream | null = getLiveVisitMicStream();
      const ownsStream = engine === 'own-mic' || !stream;
      if (ownsStream) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        } catch {
          void audioCtx.close().catch(() => {});
          releaseHold();
          if (runRef.current === run) {
            setHint(HINT_MIC_BLOCKED);
            setRunState('idle');
          }
          return;
        }
      }
      const micStream = stream as MediaStream;
      const stopOwnTracks = () => {
        if (ownsStream) micStream.getTracks().forEach((t) => t.stop());
      };
      if (runRef.current !== run) {
        stopOwnTracks();
        void audioCtx.close().catch(() => {});
        releaseHold();
        return;
      }

      let pending = 0;
      let heardAnything = false;
      let serviceFailed = false;
      let stopped = false;
      let chain: Promise<void> = Promise.resolve();

      const settle = () => {
        if (!stopped || pending > 0 || runRef.current !== run) return;
        if (serviceFailed) setHint(HINT_NO_SERVICE);
        else if (!heardAnything) setHint(HINT_NOTHING_HEARD);
        setRunState('idle');
      };

      const segmenter = createDictationSegmenter((samples) => {
        pending += 1;
        const wav = new Blob([encodePcm16ToWavBytes(samples, DICTATION_SAMPLE_RATE)], {
          type: 'audio/wav',
        });
        chain = chain.then(async () => {
          try {
            const out = await transcribeVoiceNoteViaServer({ audioBlob: wav, language: 'de' });
            if (runRef.current !== run) return;
            if (out.text.trim()) {
              heardAnything = true;
              emit(appendFinalPhrase(draftRef.current, out.text));
            } else if (out.reason === 'no_stt_available') {
              serviceFailed = true;
            }
          } catch {
            serviceFailed = true;
          } finally {
            pending -= 1;
            settle();
          }
        });
      });

      const source = audioCtx.createMediaStreamSource(micStream);
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentSink = audioCtx.createGain();
      silentSink.gain.value = 0;
      source.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(audioCtx.destination);

      const startedAt = Date.now();
      const stopRun = () => {
        if (stopped) return;
        stopped = true;
        processor.onaudioprocess = null;
        segmenter.flush();
        try {
          source.disconnect();
          processor.disconnect();
          silentSink.disconnect();
        } catch {
          // already disconnected
        }
        void audioCtx.close().catch(() => {});
        micStream.getAudioTracks().forEach((t) => t.removeEventListener('ended', stopRun));
        stopOwnTracks();
        releaseHold();
        if (stopRunRef.current === stopRun) stopRunRef.current = null;
        if (runRef.current === run) setRunState('finishing');
        settle();
      };
      stopRunRef.current = stopRun;
      // The visit recording was stopped while dictating: end calmly with what was said.
      micStream.getAudioTracks().forEach((t) => t.addEventListener('ended', stopRun));

      processor.onaudioprocess = (ev) => {
        const channel = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < channel.length; i++) sumSq += channel[i] * channel[i];
        const rms = Math.sqrt(sumSq / Math.max(1, channel.length));
        const frameMs = (channel.length / audioCtx.sampleRate) * 1000;
        segmenter.push(
          downsampleFloat32ToInt16(channel, audioCtx.sampleRate, DICTATION_SAMPLE_RATE),
          rms,
          frameMs,
        );
        if (
          segmenter.silentForMs() >= AUTO_STOP_SILENCE_MS ||
          Date.now() - startedAt >= MAX_DICTATION_MS
        ) {
          stopRun();
        }
      };
    },
    [emit, setRunState],
  );

  const startBrowserEngine = useCallback(
    (run: number, releaseHold: () => void, onUnavailable: () => void) => {
      const Ctor = getRecognitionCtor();
      if (!Ctor) {
        onUnavailable();
        return;
      }
      let wanted = true;
      let rec: BrowserRecognition | null = null;
      let sessionStartedAt = 0;
      let silenceTimer: number | undefined;
      const startedAt = Date.now();

      const finish = (nextHint?: string) => {
        wanted = false;
        window.clearTimeout(silenceTimer);
        releaseHold();
        if (stopRunRef.current === stopRun) stopRunRef.current = null;
        if (runRef.current !== run) return;
        if (nextHint) setHint(nextHint);
        setRunState('idle');
      };
      const armSilenceTimer = () => {
        window.clearTimeout(silenceTimer);
        silenceTimer = window.setTimeout(() => stopRun(), AUTO_STOP_SILENCE_MS);
      };
      const stopRun = () => {
        if (!wanted) return;
        wanted = false;
        window.clearTimeout(silenceTimer);
        if (runRef.current === run) setRunState('finishing');
        try {
          rec?.stop();
        } catch {
          finish();
        }
      };
      stopRunRef.current = stopRun;

      const openSession = () => {
        const session = new Ctor();
        rec = session;
        session.lang = 'de-DE';
        session.interimResults = true;
        // Android Chrome repeats phrases in continuous mode; short sessions are restarted instead.
        session.continuous = !/Android/i.test(navigator.userAgent);
        session.maxAlternatives = 1;
        skipResultsRef.current = 0;
        seenResultsRef.current = 0;
        sessionStartedAt = Date.now();

        session.onresult = (ev) => {
          if (runRef.current !== run) return;
          const results = Array.from(ev.results, (r) => ({
            isFinal: r.isFinal,
            transcript: r[0]?.transcript ?? '',
          }));
          seenResultsRef.current = results.length;
          const { finals, interim } = splitRecognitionResults(results, skipResultsRef.current);
          emit({ base: draftRef.current.base, finals, interim });
          if (wanted) armSilenceTimer();
        };
        session.onerror = (ev) => {
          if (ev.error === 'no-speech' || ev.error === 'aborted') return;
          session.onend = null;
          if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
            finish(HINT_MIC_BLOCKED);
            return;
          }
          // Recognition service unreachable (offline, unsupported language): use the server way.
          wanted = false;
          window.clearTimeout(silenceTimer);
          if (stopRunRef.current === stopRun) stopRunRef.current = null;
          onUnavailable();
        };
        session.onend = () => {
          // Keep what is in the field (also a last interim phrase) as the new base.
          draftRef.current = commitDictationDraft({
            ...draftRef.current,
            finals: draftRef.current.interim
              ? [...draftRef.current.finals, draftRef.current.interim]
              : draftRef.current.finals,
          });
          const ranLongEnough = Date.now() - sessionStartedAt > 800;
          if (wanted && ranLongEnough && Date.now() - startedAt < MAX_DICTATION_MS) {
            try {
              openSession();
              return;
            } catch {
              // fall through and end calmly
            }
          }
          finish();
        };
        session.start();
      };

      try {
        openSession();
        armSilenceTimer();
      } catch {
        wanted = false;
        window.clearTimeout(silenceTimer);
        if (stopRunRef.current === stopRun) stopRunRef.current = null;
        onUnavailable();
      }
    },
    [emit, setRunState],
  );

  const stop = useCallback(() => {
    stopRunRef.current?.();
  }, []);

  const start = useCallback(() => {
    const caps = detectCapabilities();
    const hasLiveVisitStream = getLiveVisitMicStream() !== null;
    const engine = pickDictationEngine({
      hasLiveVisitStream,
      hasBrowserRecognition: caps.hasBrowserRecognition,
      canCaptureAudio: hasLiveVisitStream ? caps.hasAudioContext : caps.canOpenOwnMic,
    });
    if (!engine) {
      setHint(HINT_NO_SERVICE);
      return;
    }

    const run = ++runRef.current;
    setHint(null);
    draftRef.current = startDictationDraft(paramsRef.current.value);
    ownValuesRef.current = [paramsRef.current.value];
    setRunState('listening');
    // From this moment the conversation analysis ignores the microphone (see dictationSession).
    const releaseHold = beginDictationHold();

    if (engine === 'browser') {
      startBrowserEngine(run, releaseHold, () => {
        if (runRef.current !== run) {
          releaseHold();
          return;
        }
        if (detectCapabilities().canOpenOwnMic) {
          void startServerEngine('own-mic', run, releaseHold);
        } else {
          releaseHold();
          setHint(HINT_NO_SERVICE);
          setRunState('idle');
        }
      });
      return;
    }
    void startServerEngine(engine, run, releaseHold);
  }, [setRunState, startBrowserEngine, startServerEngine]);

  const toggle = useCallback(() => {
    if (stateRef.current === 'listening') stop();
    else if (stateRef.current === 'idle') start();
  }, [start, stop]);

  // Field closed while dictating: release microphone and hold, write nothing anymore.
  useEffect(() => {
    return () => {
      runRef.current += 1;
      stopRunRef.current?.();
    };
  }, []);

  return { available, state, hint, toggle, stop };
}

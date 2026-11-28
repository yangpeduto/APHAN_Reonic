import { useCallback, useEffect, useRef, useState } from 'react';
import type { Status } from '../../domain.ts';
import {
  enqueueVoiceChunk,
  listPendingVoiceChunks,
  removeVoiceChunk,
  type QueuedVoiceChunk,
} from './voiceChunkStore.ts';

const IDLE_BARS = [4, 4, 8, 5, 11, 6, 16, 26, 14, 22, 9, 18, 12, 6, 10, 5, 4, 4];

const ENVELOPE = [
  0.18, 0.25, 0.36, 0.45, 0.58, 0.72, 0.86, 0.96, 1.0, 1.0, 0.96, 0.86, 0.72, 0.58, 0.45, 0.36,
  0.25, 0.18,
];

const TARGET_SAMPLE_RATE = 16_000;
const PRE_ROLL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.35); // 350 ms pre-speech pad
const TAIL_PAD_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.36); // 360 ms zero-PCM pad so Gradium delay_in_frames=16 never clips final syllable
const MIN_SPEECH_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.42); // allow crisp short answers ("Ja, Fußbodenheizung")
const NATURAL_PAUSE_SILENCE_MS = 680; // cut cleanly after ~0.68 s sentence pause
const BREATH_PAUSE_AFTER_SEC = 6.5; // after 6.5 s, cut on 360 ms breath pause
const BREATH_PAUSE_SILENCE_MS = 360;
const HARD_MAX_UTTERANCE_SEC = 13.0; // cap non-stop monologue at 13 s

export type LiveVoiceChecklistSnapshot = {
  id: string;
  label: string;
  zoneId?: string;
  status: Status;
  value: string[];
  hasPhotoEvidence?: boolean;
  requiresPhoto?: boolean;
  photoProposal?: string;
  humanEdited?: boolean;
};

export type LiveTranscriptEntry = {
  id: string;
  visitId: string;
  timestamp: string;
  startSeconds: number;
  speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)';
  text: string;
  appliedLabels: string[];
  mode: string;
};

export type LiveTurnServerResponse = {
  skipped: boolean;
  transcript: string;
  transcriptionMode: string;
  extractionMode: string;
  detectedChecklist?: {
    schemaId: 'reonic-pv-heatpump-v1' | 'reonic-wallbox-check-v1';
    label: string;
    detectedScopes: ('solar' | 'heatpump')[];
  };
  segment?: {
    id: string;
    timestamp: string;
    startSeconds: number;
    speaker: 'homeowner' | 'consultant' | 'voice_note';
    speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)';
    text: string;
  };
  patches: {
    itemId: string;
    nextStatus: Status;
    proposedValue: string;
    shortValue: string;
    verbatimQuote: string;
    speakerRole: 'Kunde' | 'Berater (Solo-Notiz)';
    note: string;
    transcriptProposal?: string;
    protectedHumanEdit?: boolean;
    photoStillRequired?: boolean;
  }[];
  risks: {
    id: string;
    relatedItemId: string;
    severity: 'high' | 'medium';
    title: string;
    explanation: string;
    costMinEur: number;
    costMaxEur: number;
    normCode: string;
    normSnippet: string;
    normUrl?: string;
    normSource: 'tavily-live' | 'curated-fallback';
  }[];
};

class HttpTurnError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/**
 * Encodes 16-bit signed mono PCM samples into a standalone, universally decodable
 * 44-byte RIFF/WAVE (`audio/wav`) binary Uint8Array (no WebM header-loss across chunks!).
 */
export function encodePcm16ToWavBytes(
  samples: Int16Array,
  sampleRate = TARGET_SAMPLE_RATE,
): Uint8Array<ArrayBuffer> {
  const dataByteLen = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLen);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLen, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    view.setInt16(offset, samples[i], true);
  }

  return new Uint8Array(buffer);
}

export function downsampleFloat32ToInt16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
    }
    const sample = sum / (end - start);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

function appendTrailingSilence(samples: Int16Array, padSamples = TAIL_PAD_SAMPLES): Int16Array {
  const padded = new Int16Array(samples.length + padSamples);
  padded.set(samples, 0);
  return padded;
}

function applyPatchesToSnapshot(
  snapshot: LiveVoiceChecklistSnapshot[],
  patches: LiveTurnServerResponse['patches'],
): LiveVoiceChecklistSnapshot[] {
  if (!patches.length) return snapshot;
  return snapshot.map((item) => {
    const patch = patches.find((p) => p.itemId === item.id);
    if (!patch || item.humanEdited || patch.protectedHumanEdit) return item;
    if (patch.photoStillRequired) {
      return { ...item, status: patch.nextStatus };
    }
    return {
      ...item,
      status: patch.nextStatus,
      value:
        patch.nextStatus === 'conflict' && item.photoProposal
          ? [item.photoProposal, patch.proposedValue]
          : [patch.proposedValue],
    };
  });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function formatDurationMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function useContinuousVoiceCopilot(params: {
  visitId: string;
  isOffline: boolean;
  getChecklistSnapshot: () => LiveVoiceChecklistSnapshot[];
  onTurnEvaluated: (visitId: string, turn: LiveTurnServerResponse) => string[];
  onNotify?: (message: string) => void;
}) {
  const [isListening, setIsListening] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isProcessingChunk, setIsProcessingChunk] = useState(false);
  const [queuedOfflineCount, setQueuedOfflineCount] = useState(0);
  const [waveBars, setWaveBars] = useState<number[]>(IDLE_BARS);
  const [allTranscriptHistory, setAllTranscriptHistory] = useState<LiveTranscriptEntry[]>([]);
  const [statusBadgeByVisit, setStatusBadgeByVisit] = useState<Record<string, string>>({});

  const isListeningRef = useRef(false);
  const elapsedRef = useRef(0);
  const seqRef = useRef(1);
  const drainingRef = useRef(false);
  const turnChainRef = useRef<Promise<void>>(Promise.resolve());
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const historyRef = useRef<LiveTranscriptEntry[]>([]);
  historyRef.current = allTranscriptHistory;

  const audioResourcesRef = useRef<{
    stream: MediaStream | null;
    audioCtx: AudioContext | null;
    rafId: number;
    fallbackWaveTimer: number;
    flushCurrentUtterance: (() => void) | null;
  }>({
    stream: null,
    audioCtx: null,
    rafId: 0,
    fallbackWaveTimer: 0,
    flushCurrentUtterance: null,
  });

  const setVisitBadge = useCallback((visitId: string, badge: string) => {
    setStatusBadgeByVisit((prev) => ({ ...prev, [visitId]: badge }));
  }, []);

  const refreshOfflineCount = useCallback(async () => {
    const pending = await listPendingVoiceChunks(paramsRef.current.visitId);
    setQueuedOfflineCount(pending.length);
  }, []);

  const submitSingleTurnPayload = useCallback(
    async (payload: {
      targetVisitId: string;
      audioBase64?: string;
      mimeType?: string;
      segmentText?: string;
      startSeconds: number;
      overrideChecklist?: LiveVoiceChecklistSnapshot[];
      overrideRecent?: { timestamp: string; speaker: string; text: string }[];
    }): Promise<LiveTurnServerResponse | null> => {
      const checklistItems = payload.overrideChecklist ?? paramsRef.current.getChecklistSnapshot();
      const recentSegments =
        payload.overrideRecent ??
        historyRef.current
          .filter((h) => h.visitId === payload.targetVisitId)
          .slice(-5)
          .map((h) => ({
            timestamp: h.timestamp,
            speaker: h.speakerLabel,
            text: h.text,
          }));

      const res = await fetch('/api/voice-live-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitId: payload.targetVisitId,
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType,
          segmentText: payload.segmentText,
          startSeconds: payload.startSeconds,
          checklistItems,
          recentSegments,
        }),
      });

      if (!res.ok) {
        throw new HttpTurnError(res.status);
      }

      const data = (await res.json()) as LiveTurnServerResponse;
      if (data.skipped || !data.segment) {
        return data;
      }

      const appliedLabels = paramsRef.current.onTurnEvaluated(payload.targetVisitId, data);
      const entry: LiveTranscriptEntry = {
        id: data.segment.id,
        visitId: payload.targetVisitId,
        timestamp: data.segment.timestamp,
        startSeconds: data.segment.startSeconds,
        speakerLabel: data.segment.speakerLabel,
        text: data.segment.text,
        appliedLabels,
        mode: data.transcriptionMode,
      };

      setAllTranscriptHistory((prev) => [...prev, entry]);

      if (appliedLabels.length > 0) {
        setVisitBadge(payload.targetVisitId, appliedLabels.join(' · '));
      } else {
        setVisitBadge(payload.targetVisitId, `Transkribiert (${data.segment.timestamp})`);
      }

      return data;
    },
    [setVisitBadge],
  );

  const drainQueue = useCallback(async () => {
    if (drainingRef.current || paramsRef.current.isOffline) return;
    drainingRef.current = true;
    const drainVisitId = paramsRef.current.visitId;
    try {
      let workingChecklist = paramsRef.current.getChecklistSnapshot();
      let workingRecent = historyRef.current
        .filter((h) => h.visitId === drainVisitId)
        .slice(-5)
        .map((h) => ({ timestamp: h.timestamp, speaker: h.speakerLabel, text: h.text }));

      while (!paramsRef.current.isOffline && paramsRef.current.visitId === drainVisitId) {
        const pending = await listPendingVoiceChunks(drainVisitId);
        setQueuedOfflineCount(pending.length);
        if (pending.length === 0) break;

        const nextChunk = pending[0];
        setIsProcessingChunk(true);
        try {
          const audioBase64 = await blobToBase64(nextChunk.wavBlob);
          const turnOut = await submitSingleTurnPayload({
            targetVisitId: nextChunk.visitId,
            audioBase64,
            mimeType: nextChunk.mimeType,
            startSeconds: nextChunk.startSeconds,
            overrideChecklist: workingChecklist,
            overrideRecent: workingRecent,
          });
          if (turnOut && !turnOut.skipped && turnOut.segment) {
            workingChecklist = applyPatchesToSnapshot(workingChecklist, turnOut.patches);
            workingRecent = [
              ...workingRecent,
              {
                timestamp: turnOut.segment.timestamp,
                speaker: turnOut.segment.speakerLabel,
                text: turnOut.segment.text,
              },
            ].slice(-5);
          }
          await removeVoiceChunk(nextChunk.id);
          const remaining = await listPendingVoiceChunks(drainVisitId);
          setQueuedOfflineCount(remaining.length);
        } catch (err) {
          // Drop malformed 400/422 chunks so a single bad payload can never poison-pill the queue
          if (
            err instanceof HttpTurnError &&
            err.status >= 400 &&
            err.status < 500 &&
            err.status !== 429
          ) {
            await removeVoiceChunk(nextChunk.id);
            continue;
          }
          setVisitBadge(
            drainVisitId,
            `${pending.length} ${pending.length === 1 ? 'Segment' : 'Segmente'} gepuffert · warte auf API-Server`,
          );
          break;
        }
      }
    } finally {
      setIsProcessingChunk(false);
      drainingRef.current = false;
    }
  }, [submitSingleTurnPayload, setVisitBadge]);

  useEffect(() => {
    void refreshOfflineCount();
    if (!params.isOffline) {
      void drainQueue();
    }
  }, [params.isOffline, params.visitId, drainQueue, refreshOfflineCount]);

  useEffect(() => {
    if (queuedOfflineCount === 0 || params.isOffline) return;
    const retryTimer = window.setInterval(() => {
      if (!paramsRef.current.isOffline && !drainingRef.current) {
        void drainQueue();
      }
    }, 3500);
    return () => window.clearInterval(retryTimer);
  }, [queuedOfflineCount, params.isOffline, drainQueue]);

  useEffect(() => {
    if (!isListening) return;
    const t = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSeconds(elapsedRef.current);
    }, 1000);
    return () => window.clearInterval(t);
  }, [isListening]);

  const handleSealedWavChunk = useCallback(
    async (samples: Int16Array, startSeconds: number, capturedVisitId: string) => {
      if (samples.length < MIN_SPEECH_SAMPLES) return;
      const paddedSamples = appendTrailingSilence(samples, TAIL_PAD_SAMPLES);
      const wavBytes = encodePcm16ToWavBytes(paddedSamples, TARGET_SAMPLE_RATE);
      const wavBlob = new Blob([wavBytes], { type: 'audio/wav' });
      const durationMs = Math.round((samples.length / TARGET_SAMPLE_RATE) * 1000);

      const chunk: QueuedVoiceChunk = {
        id: `vc-${Date.now()}-${seqRef.current}`,
        visitId: capturedVisitId,
        seq: seqRef.current++,
        createdAt: new Date().toISOString(),
        startSeconds,
        durationMs,
        mimeType: 'audio/wav',
        wavBlob,
      };

      await enqueueVoiceChunk(chunk);
      const pending = await listPendingVoiceChunks(capturedVisitId);
      if (paramsRef.current.visitId === capturedVisitId) {
        setQueuedOfflineCount(pending.length);
      }

      if (paramsRef.current.isOffline) {
        setVisitBadge(
          capturedVisitId,
          `${pending.length} ${pending.length === 1 ? 'Sprachsegment' : 'Sprachsegmente'} lokal gesichert`,
        );
        return;
      }

      void drainQueue();
    },
    [drainQueue, setVisitBadge],
  );

  const teardownAudio = useCallback((flushTail: boolean) => {
    const res = audioResourcesRef.current;
    if (flushTail && res.flushCurrentUtterance) {
      res.flushCurrentUtterance();
    }
    res.flushCurrentUtterance = null;

    if (res.rafId) {
      window.cancelAnimationFrame(res.rafId);
      res.rafId = 0;
    }
    if (res.fallbackWaveTimer) {
      window.clearInterval(res.fallbackWaveTimer);
      res.fallbackWaveTimer = 0;
    }
    if (res.stream) {
      res.stream.getTracks().forEach((t) => t.stop());
      res.stream = null;
    }
    if (res.audioCtx) {
      void res.audioCtx.close().catch(() => {});
      res.audioCtx = null;
    }
    setWaveBars(IDLE_BARS);
  }, []);

  const stopListening = useCallback(() => {
    if (!isListeningRef.current) return;
    isListeningRef.current = false;
    setIsListening(false);
    teardownAudio(true);
  }, [teardownAudio]);

  const startListening = useCallback(async () => {
    if (isListeningRef.current) return;
    const sessionVisitId = paramsRef.current.visitId;
    isListeningRef.current = true;
    setIsListening(true);
    setVisitBadge(sessionVisitId, 'Hört dauerhaft zu · wertet bei Sprechpause sofort aus');

    const startAnimatedFallbackWave = () => {
      let tick = 0;
      audioResourcesRef.current.fallbackWaveTimer = window.setInterval(() => {
        tick += 0.35;
        setWaveBars(
          ENVELOPE.map((w, i) => {
            const wave = Math.abs(Math.sin(tick + i * 0.55) * Math.cos(tick * 0.7 - i * 0.3));
            return Math.round(4 + w * (6 + wave * 24));
          }),
        );
      }, 80);
    };

    if (!navigator.mediaDevices?.getUserMedia) {
      startAnimatedFallbackWave();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (!isListeningRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      audioResourcesRef.current.stream = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        startAnimatedFallbackWave();
        return;
      }

      const audioCtx = new AudioCtx();
      audioResourcesRef.current.audioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);

      // 1. Live 18-bar symmetrical waveform throttled to ~16 fps (~60 ms) to avoid 120 Hz React re-renders
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const smoothed = new Float32Array(ENVELOPE.length).fill(4);
      let lastWavePaint = 0;
      const renderWave = (now: number) => {
        if (!isListeningRef.current) return;
        if (now - lastWavePaint >= 60) {
          lastWavePaint = now;
          analyser.getByteFrequencyData(freqData);
          const half = ENVELOPE.length / 2;
          const next = new Array<number>(ENVELOPE.length);
          for (let i = 0; i < half; i++) {
            const binIdx = Math.min(freqData.length - 1, 2 + i * 2);
            const raw = freqData[binIdx] / 255;
            const boosted = Math.min(1, Math.pow(raw * 1.45, 0.85));
            const leftIdx = half - 1 - i;
            const rightIdx = half + i;
            const targetL = 4 + ENVELOPE[leftIdx] * boosted * 30;
            const targetR = 4 + ENVELOPE[rightIdx] * boosted * 30;
            smoothed[leftIdx] = smoothed[leftIdx] * 0.45 + targetL * 0.55;
            smoothed[rightIdx] = smoothed[rightIdx] * 0.45 + targetR * 0.55;
            next[leftIdx] = Math.round(smoothed[leftIdx]);
            next[rightIdx] = Math.round(smoothed[rightIdx]);
          }
          setWaveBars(next);
        }
        audioResourcesRef.current.rafId = window.requestAnimationFrame(renderWave);
      };
      audioResourcesRef.current.rafId = window.requestAnimationFrame(renderWave);

      // 2. Boiler-room-safe Adaptive Speech/Silence VAD + 16 kHz Mono PCM Ringbuffer
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentSink = audioCtx.createGain();
      silentSink.gain.value = 0;
      source.connect(processor);
      processor.connect(silentSink);
      silentSink.connect(audioCtx.destination);

      let preRollRing = new Int16Array(PRE_ROLL_SAMPLES);
      let preRollWritePos = 0;
      let preRollFilled = 0;

      let activeChunks: Int16Array[] = [];
      let activeSampleCount = 0;
      let inSpeech = false;
      let speechStartSec = 0;
      let speechHoldMs = 0;
      let silenceMs = 0;
      let noiseFloor = 0.006;
      let utterancePeakRms = 0;
      let utteranceMinRms = 1;

      const pushToPreRoll = (pcm: Int16Array) => {
        for (let i = 0; i < pcm.length; i++) {
          preRollRing[preRollWritePos] = pcm[i];
          preRollWritePos = (preRollWritePos + 1) % PRE_ROLL_SAMPLES;
          if (preRollFilled < PRE_ROLL_SAMPLES) preRollFilled++;
        }
      };

      const readOrderedPreRoll = (): Int16Array => {
        if (preRollFilled === 0) return new Int16Array(0);
        const out = new Int16Array(preRollFilled);
        const start = preRollFilled < PRE_ROLL_SAMPLES ? 0 : preRollWritePos;
        for (let i = 0; i < preRollFilled; i++) {
          out[i] = preRollRing[(start + i) % PRE_ROLL_SAMPLES];
        }
        return out;
      };

      const resetUtteranceTracking = () => {
        activeChunks = [];
        activeSampleCount = 0;
        inSpeech = false;
        silenceMs = 0;
        speechHoldMs = 0;
        utterancePeakRms = 0;
        utteranceMinRms = 1;
        preRollRing = new Int16Array(PRE_ROLL_SAMPLES);
        preRollWritePos = 0;
        preRollFilled = 0;
      };

      const sealCurrentUtterance = (keepOverlapTail: boolean) => {
        if (activeSampleCount < MIN_SPEECH_SAMPLES) {
          resetUtteranceTracking();
          return;
        }

        // Reject steady unmodulated boiler/fan hum (<4.5 dB crest between syllable peaks and valleys)
        const modulationRatio = utterancePeakRms / Math.max(0.002, utteranceMinRms);
        if (keepOverlapTail && modulationRatio < 1.7) {
          noiseFloor = Math.min(0.08, utterancePeakRms * 0.85);
          resetUtteranceTracking();
          return;
        }

        const merged = new Int16Array(activeSampleCount);
        let offset = 0;
        for (const c of activeChunks) {
          merged.set(c, offset);
          offset += c.length;
        }
        const capturedStart = speechStartSec;

        if (keepOverlapTail) {
          const tailLen = Math.min(merged.length, Math.round(TARGET_SAMPLE_RATE * 0.2));
          const tail = merged.slice(merged.length - tailLen);
          activeChunks = [tail];
          activeSampleCount = tail.length;
          speechStartSec = elapsedRef.current;
          silenceMs = 0;
          utterancePeakRms = 0;
          utteranceMinRms = 1;
        } else {
          resetUtteranceTracking();
        }

        void handleSealedWavChunk(merged, capturedStart, sessionVisitId);
      };

      audioResourcesRef.current.flushCurrentUtterance = () => {
        if (inSpeech && activeSampleCount >= MIN_SPEECH_SAMPLES) {
          sealCurrentUtterance(false);
        } else {
          resetUtteranceTracking();
        }
      };

      processor.onaudioprocess = (ev) => {
        if (!isListeningRef.current) return;
        const channel = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < channel.length; i++) {
          sumSq += channel[i] * channel[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(1, channel.length));
        const frameDurationMs = (channel.length / audioCtx.sampleRate) * 1000;
        const pcm16 = downsampleFloat32ToInt16(channel, audioCtx.sampleRate, TARGET_SAMPLE_RATE);

        if (!inSpeech) {
          noiseFloor = noiseFloor * 0.95 + Math.min(rms, 0.08) * 0.05;
        } else if (rms < noiseFloor * 1.6) {
          // Track ambient baseline slowly even inside active window so steady boiler hum adapts
          noiseFloor = noiseFloor * 0.985 + Math.min(rms, 0.08) * 0.015;
        }
        const threshold = Math.max(0.012, Math.min(0.14, noiseFloor * 2.4));
        const isVoiceFrame = rms >= threshold;

        if (!inSpeech) {
          if (isVoiceFrame) {
            speechHoldMs += frameDurationMs;
            if (speechHoldMs >= 95) {
              inSpeech = true;
              silenceMs = 0;
              utterancePeakRms = rms;
              utteranceMinRms = rms;
              speechStartSec = Math.max(0, elapsedRef.current);
              // Read pre-roll BEFORE pushing current frame -> 0 ms duplicated audio!
              const preRoll = readOrderedPreRoll();
              activeChunks = preRoll.length > 0 ? [preRoll, pcm16] : [pcm16];
              activeSampleCount = preRoll.length + pcm16.length;
              return;
            }
          } else {
            speechHoldMs = Math.max(0, speechHoldMs - frameDurationMs * 0.5);
          }
          pushToPreRoll(pcm16);
          return;
        }

        activeChunks.push(pcm16);
        activeSampleCount += pcm16.length;
        utterancePeakRms = Math.max(utterancePeakRms, rms);
        utteranceMinRms = Math.min(utteranceMinRms, rms);
        const utteranceSec = activeSampleCount / TARGET_SAMPLE_RATE;

        if (isVoiceFrame) {
          silenceMs = 0;
        } else {
          silenceMs += frameDurationMs;
        }

        if (
          (utteranceSec >= 0.65 && silenceMs >= NATURAL_PAUSE_SILENCE_MS) ||
          (utteranceSec >= BREATH_PAUSE_AFTER_SEC && silenceMs >= BREATH_PAUSE_SILENCE_MS)
        ) {
          sealCurrentUtterance(false);
        } else if (utteranceSec >= HARD_MAX_UTTERANCE_SEC) {
          sealCurrentUtterance(true);
        }
      };
    } catch {
      startAnimatedFallbackWave();
      paramsRef.current.onNotify?.(
        'Mikrofon im Browser blockiert — nutze „Demo-Tests → Live-Gespräch testen“',
      );
    }
  }, [handleSealedWavChunk, setVisitBadge]);

  useEffect(() => {
    return () => {
      isListeningRef.current = false;
      teardownAudio(false);
    };
  }, [teardownAudio]);

  /**
   * Serialized turn injector so sequential simulated utterances never read stale state.
   */
  const injectSimulatedUtterance = useCallback(
    async (segmentText: string, customStartSec?: number) => {
      const targetVisitId = paramsRef.current.visitId;
      const run = turnChainRef.current.then(async () => {
        setIsProcessingChunk(true);
        try {
          const sec = customStartSec ?? elapsedRef.current;
          elapsedRef.current = Math.max(elapsedRef.current, sec + 6);
          setElapsedSeconds(elapsedRef.current);
          await submitSingleTurnPayload({
            targetVisitId,
            segmentText,
            startSeconds: sec,
          });
        } finally {
          setIsProcessingChunk(false);
        }
      });
      turnChainRef.current = run.catch(() => {});
      return run;
    },
    [submitSingleTurnPayload],
  );

  const visitTranscriptHistory = allTranscriptHistory.filter((h) => h.visitId === params.visitId);
  const lastStatusBadge = statusBadgeByVisit[params.visitId] ?? '';

  return {
    isListening,
    elapsedSeconds,
    formattedTimer: formatDurationMmSs(elapsedSeconds),
    isProcessingChunk,
    queuedOfflineCount,
    interimPreview: '',
    waveBars,
    transcriptHistory: visitTranscriptHistory,
    lastStatusBadge,
    startListening,
    stopListening,
    injectSimulatedUtterance,
  };
}

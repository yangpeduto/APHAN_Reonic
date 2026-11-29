import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isAccessCodeRequired } from '../../apiAccess.ts';
import type { Status } from '../../domain.ts';
import type { ResolvedSpeakerLabel, VoiceRecordingMode } from './voiceSpeakerSplit.ts';
import {
  enqueueVoiceChunk,
  listPendingVoiceChunks,
  removeVoiceChunk,
  removeVoiceChunksForVisit,
  type QueuedVoiceChunk,
} from './voiceChunkStore.ts';
import {
  appendRecordingChunk,
  createRecordingPart,
  createRecordingPartId,
  deleteVisitRecording,
  finalizeRecordingPart,
  getRecordingFileExtension,
  getVisitRecordingSummary,
  inspectTranscriptEvidenceAudio,
  loadRecordingPartBlob,
  pickSupportedRecordingMimeType,
  QUOTE_PLAYBACK_LEAD_IN_SEC,
  resolveTimelinePosition,
  saveRecordedSegmentLink,
  type EvidenceAudioStatus,
  type VisitRecordingPartMeta,
  type VisitRecordingSummary,
} from './visitRecordingStore.ts';
import {
  createDictationFrameGate,
  isDictationHoldActive,
  publishVisitMicStream,
} from './dictationSession.ts';
import {
  createRollingTranscriptStitcher,
  isSilentOrNoiseTranscript,
  sanitizeNoDashes,
  stitchOverlappingTranscriptSlice,
  tryInstantMatchActiveQuestion,
  type ActiveQuestionTarget,
  type InstantQuestionMatchResult,
  type RollingTranscriptEntry,
} from './liveRollingTranscript.ts';
import {
  createLiveSttStreamer,
  isLiveSttStreamingSwitchedOff,
  type LiveSttStreamPost,
} from './liveSttStreamer.ts';
import { pickSoloNoteQuestion, planAnswerFlush } from './soloNotesTap.ts';
import { isSpokenRetractionOnly } from './spokenCorrection.ts';
import { markVoiceTiming } from './voiceTiming.ts';

const IDLE_BARS = [4, 4, 8, 5, 11, 6, 16, 26, 14, 22, 9, 18, 12, 6, 10, 5, 4, 4];

const ENVELOPE = [
  0.18, 0.25, 0.36, 0.45, 0.58, 0.72, 0.86, 0.96, 1.0, 1.0, 0.96, 0.86, 0.72, 0.58, 0.45, 0.36,
  0.25, 0.18,
];

const TARGET_SAMPLE_RATE = 16_000;
const PRE_ROLL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.35); // 350 ms pre-speech pad
// Zero-PCM pad so Gradium (delay_in_frames=16) hears the last syllable. The pause detector counts
// a soft word end ("…sechs") as silence already; with 360 ms Gradium heard "16.06.20" instead of
// "16.06.2006" (measured 29.11.), 100 ms more was enough, 300 ms more leaves margin. Costs ~0.05 s STT.
const TAIL_PAD_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.66);
export const MIN_SPEECH_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.3); // allow crisp short answers ("Ja", "Nein", "63 Ampere")
export const NATURAL_PAUSE_SILENCE_MS = 460; // cut briskly after ~0.46 s sentence pause
export const BREATH_PAUSE_AFTER_SEC = 4.0; // after 4.0 s, cut on 300 ms breath pause
export const BREATH_PAUSE_SILENCE_MS = 300;
export const HARD_MAX_UTTERANCE_SEC = 9.0; // cap non-stop monologue at 9 s for responsive live ticking

const MAX_BATCH_CHUNKS = 5;
const MAX_BATCH_WAV_BYTES = 2_400_000;
const INITIAL_RECONNECT_RETRY_MS = 700;
const MAX_RECONNECT_RETRY_MS = 2800;

const MEDIA_RECORDER_BITRATE_BPS = 32_000;
const MEDIA_RECORDER_TIMESLICE_MS = 2500;
const RECORDER_STOP_TIMEOUT_MS = 1500;
/** A tap-flush waits for the next audio frame (the last syllable); this long at most. */
const ANSWER_FLUSH_MAX_WAIT_MS = 200;

/** The live caption under the question card fades once nobody has spoken for this long. */
const INTERIM_PREVIEW_IDLE_MS = 6000;
/** An interim date ("16. Juni 2000" → "2006") ticks once it stood still this long. */
const INSTANT_MATCH_SETTLE_MS = 400;

type BrowserSpeechRecognitionEvent = {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: { isFinal: boolean; 0?: { transcript: string } };
  };
};

type BrowserSpeechRecognitionInstance = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives?: number;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognitionInstance;

/**
 * Progressive in-speech recognition for the instant tick of the displayed question.
 * Only on desktop Chromium: there it runs next to the visit recording without taking the
 * microphone away. Mobile browsers hand the microphone to the newest consumer (the original
 * recording would go silent, see `dictationSession.ts`), Safari can mute the running track.
 * Everywhere else the server's early deterministic phase does the instant tick.
 */
function getDesktopChromiumSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  const isMobile =
    /Android|iPad|iPhone|iPod|Mobile/i.test(ua) ||
    (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
  const isChromium = /\b(?:Chrome|Chromium|Edg)\//.test(ua) && !/\bOPR\//.test(ua);
  if (isMobile || !isChromium) return null;
  const win = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export type LiveTurnPhaseMeta = {
  /** `early`: deterministic answer right after STT; `final`: LLM verification of the same segment. */
  phase?: 'early' | 'final';
};

export type ActiveQuestionContext = {
  itemId: string;
  label: string;
  question: string;
};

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
  /** Recording second of a `✓` pre-check whose spoken answer is still being matched. */
  pendingAudioEvidenceAtSeconds?: number;
};

export type LiveTranscriptEntry = {
  id: string;
  visitId: string;
  timestamp: string;
  startSeconds: number;
  speakerLabel: ResolvedSpeakerLabel;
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
    speakerLabel: ResolvedSpeakerLabel;
    text: string;
  };
  patches: {
    itemId: string;
    nextStatus: Status;
    proposedValue: string;
    shortValue: string;
    verbatimQuote: string;
    speakerRole: ResolvedSpeakerLabel;
    note: string;
    transcriptProposal?: string;
    protectedHumanEdit?: boolean;
    photoStillRequired?: boolean;
    matchedActiveQuestion?: boolean;
    /** Set on the client (`spokenAnswerShape.ts`) or by a newer server: the answer is vague. */
    hedged?: boolean;
  }[];
  /** Two-phase turns: `early` (deterministic, before the LLM) and `final` (same segment id). */
  phase?: 'early' | 'final';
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

export type ResolvedRecordingPlayback = {
  part: VisitRecordingPartMeta;
  partIndex: number;
  blob: Blob;
  offsetInPartSec: number;
  startPlaybackTimelineSec: number;
};

export type VisitRecordingApi = {
  isSupported: boolean;
  hasRecording: boolean;
  isRecording: boolean;
  totalDurationSec: number;
  formattedDuration: string;
  totalBytes: number;
  partCount: number;
  parts: VisitRecordingPartMeta[];
  unavailableReason: string | null;
  inspectEvidenceAudio: (evidence: {
    id: string;
    title: string;
    timestamp?: string;
  }) => EvidenceAudioStatus;
  resolveEvidencePlayback: (evidence: {
    id: string;
    title: string;
    timestamp?: string;
  }) => Promise<ResolvedRecordingPlayback | null>;
  getPlaybackSourceAt: (
    timelineSeconds: number,
    options?: { leadInSeconds?: number },
  ) => Promise<ResolvedRecordingPlayback | null>;
  getPartPlaybackSource: (partIndex: number) => Promise<ResolvedRecordingPlayback | null>;
  downloadRecording: (fileLabel?: string) => Promise<boolean>;
  deleteRecording: (options?: { silent?: boolean }) => Promise<void>;
};

class HttpTurnError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

function createEmptyRecordingSummary(visitId: string): VisitRecordingSummary {
  return {
    visitId,
    parts: [],
    playableParts: [],
    totalDurationSec: 0,
    nextStartOffsetSec: 0,
    totalBytes: 0,
    partCount: 0,
    hasRecording: false,
    segmentLinks: [],
  };
}

function sanitizeFileSlug(label?: string): string {
  const base = (label ?? 'hausbesuch')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'hausbesuch';
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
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

async function stitchPartsToWavBlob(blobs: Blob[]): Promise<Blob | null> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) return null;

  const ctx = new AudioCtx();
  try {
    const pcmChunks: Int16Array[] = [];
    let totalSamples = 0;
    for (const blob of blobs) {
      const arrayBuf = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const ch0 = decoded.getChannelData(0);
      let mono: Float32Array;
      if (decoded.numberOfChannels > 1) {
        mono = new Float32Array(ch0.length);
        for (let c = 0; c < decoded.numberOfChannels; c++) {
          const data = decoded.getChannelData(c);
          for (let i = 0; i < data.length; i++) {
            mono[i] += data[i] / decoded.numberOfChannels;
          }
        }
      } else {
        mono = ch0;
      }
      const pcm16 = downsampleFloat32ToInt16(mono, decoded.sampleRate, TARGET_SAMPLE_RATE);
      pcmChunks.push(pcm16);
      totalSamples += pcm16.length;
    }
    if (totalSamples === 0) return null;
    const merged = new Int16Array(totalSamples);
    let offset = 0;
    for (const chunk of pcmChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const wavBytes = encodePcm16ToWavBytes(merged, TARGET_SAMPLE_RATE);
    return new Blob([wavBytes], { type: 'audio/wav' });
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** One piece of the speech-to-text stream; `false` = stream not usable (old server, busy, offline). */
const postLiveSttPiece: LiveSttStreamPost = async (body) => {
  try {
    const res = await fetch('/api/voice-stt-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return false;
    const out = (await res.json()) as { accepted?: boolean };
    return out.accepted === true;
  } catch {
    return false;
  }
};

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
  getActiveQuestion?: () => ActiveQuestionContext | null;
  /** Own notes: is this question still unanswered? Binds a note to the question it began on. */
  isQuestionStillOpen?: (itemId: string) => boolean;
  /** Consent mode of a visit; `solo_notes` makes every turn a consultant note. */
  getRecordingMode?: (visitId: string) => VoiceRecordingMode | undefined;
  /**
   * Hard gate before the microphone opens (signed consent or own notes). Without it nothing is
   * recorded; there is no silent recording.
   */
  canStartListening?: (visitId: string) => boolean;
  /** Richer view of the displayed question for the in-speech instant matcher. */
  getInstantQuestionTarget?: () => ActiveQuestionTarget | null;
  /**
   * In-speech instant match of the displayed question (provisional, server verifies it).
   * Returns `false` when the answer was not ticked (e.g. kept as a proposal that waits for OK).
   */
  onInstantQuestionMatched?: (
    visitId: string,
    match: InstantQuestionMatchResult,
    segmentId: string,
  ) => boolean | void;
  onTurnEvaluated: (
    visitId: string,
    turn: LiveTurnServerResponse,
    meta?: LiveTurnPhaseMeta,
  ) => string[];
  /** In-speech self-correction ("Ja, nee, doch nicht") right after an answer. */
  onSpokenRetraction?: (visitId: string, text: string) => void;
  onNotify?: (message: string) => void;
}) {
  const [isListening, setIsListening] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isProcessingChunk, setIsProcessingChunk] = useState(false);
  const [queuedOfflineCount, setQueuedOfflineCount] = useState(0);
  const [interimPreview, setInterimPreview] = useState('');
  const [waveBars, setWaveBars] = useState<number[]>(IDLE_BARS);
  const [allTranscriptHistory, setAllTranscriptHistory] = useState<LiveTranscriptEntry[]>([]);
  const [statusBadgeByVisit, setStatusBadgeByVisit] = useState<Record<string, string>>({});

  const [recordingSummary, setRecordingSummary] = useState<VisitRecordingSummary>(() =>
    createEmptyRecordingSummary(params.visitId),
  );
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [isRecordingSupported, setIsRecordingSupported] = useState<boolean>(
    () => pickSupportedRecordingMimeType() !== null,
  );
  const [recordingUnavailableReason, setRecordingUnavailableReason] = useState<string | null>(() =>
    pickSupportedRecordingMimeType() === null ? 'Aufnahme in diesem Browser nicht verfügbar' : null,
  );

  const isListeningRef = useRef(false);
  const elapsedRef = useRef(0);
  const seqRef = useRef(1);
  const drainingRef = useRef(false);
  const pendingDrainRef = useRef(false);
  const inFlightAbortRef = useRef<AbortController | null>(null);
  const retryDelayMsRef = useRef(INITIAL_RECONNECT_RETRY_MS);
  const prevOfflineRef = useRef(params.isOffline);
  const turnChainRef = useRef<Promise<void>>(Promise.resolve());
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const historyRef = useRef<LiveTranscriptEntry[]>([]);
  historyRef.current = allTranscriptHistory;

  // Finals (LLM verification) of two-phase turns are applied strictly in request order.
  const verifyChainRef = useRef<Promise<void>>(Promise.resolve());
  // Progressive browser recognition: stitched in its own shadow history (never shown as transcript:
  // the server segments stay the transcript of record, linked to the original recording).
  const rollingStitcherRef = useRef(createRollingTranscriptStitcher({ windowSeconds: 12 }));
  const speechShadowHistoryRef = useRef<RollingTranscriptEntry[]>([]);
  const instantMatchedValuesRef = useRef<Map<string, string>>(new Map());
  const questionScopedWindowRef = useRef<{
    visitId: string;
    questionId: string | null;
    text: string;
  }>({ visitId: '', questionId: null, text: '' });
  const interimPreviewTimerRef = useRef(0);
  const settlingInstantMatchRef = useRef<{ key: string; timer: number } | null>(null);

  const recordingSummaryRef = useRef<VisitRecordingSummary>(recordingSummary);
  recordingSummaryRef.current = recordingSummary;

  const simulatedSegmentIdsRef = useRef<Set<string>>(new Set());
  const lastRecorderStopRef = useRef<Promise<void>>(Promise.resolve());

  const audioResourcesRef = useRef<{
    stream: MediaStream | null;
    audioCtx: AudioContext | null;
    mediaRecorder: MediaRecorder | null;
    activeRecordingPartId: string | null;
    activeRecordingVisitId: string | null;
    sessionStartOffsetSec: number;
    sessionStartedAtMs: number;
    partWriteChain: Promise<void>;
    pendingDataResolvers: (() => void)[];
    rafId: number;
    fallbackWaveTimer: number;
    flushCurrentUtterance: (() => void) | null;
    flushReadyPauseUtterance: (() => void) | null;
    flushAnswerWindow: (() => void) | null;
    speechRecognition: BrowserSpeechRecognitionInstance | null;
    speechRestartTimer: number;
    cancelSttStream: (() => void) | null;
  }>({
    stream: null,
    audioCtx: null,
    mediaRecorder: null,
    activeRecordingPartId: null,
    activeRecordingVisitId: null,
    sessionStartOffsetSec: 0,
    sessionStartedAtMs: 0,
    partWriteChain: Promise.resolve(),
    pendingDataResolvers: [],
    rafId: 0,
    fallbackWaveTimer: 0,
    flushCurrentUtterance: null,
    flushReadyPauseUtterance: null,
    flushAnswerWindow: null,
    speechRecognition: null,
    speechRestartTimer: 0,
    cancelSttStream: null,
  });

  const getCurrentTimelineSec = useCallback((): number => {
    const res = audioResourcesRef.current;
    if (res.sessionStartedAtMs > 0) {
      return res.sessionStartOffsetSec + Math.max(0, (Date.now() - res.sessionStartedAtMs) / 1000);
    }
    return elapsedRef.current;
  }, []);

  const refreshVisitRecordingSummary = useCallback(async (visitId: string) => {
    const summary = await getVisitRecordingSummary(visitId);
    if (paramsRef.current.visitId === visitId) {
      recordingSummaryRef.current = summary;
      setRecordingSummary(summary);
      if (!isListeningRef.current) {
        elapsedRef.current = summary.nextStartOffsetSec;
        setElapsedSeconds(Math.floor(summary.nextStartOffsetSec));
      }
    }
    return summary;
  }, []);

  const flushActiveRecordingSlice = useCallback(async (): Promise<void> => {
    const res = audioResourcesRef.current;
    const recorder = res.mediaRecorder;
    if (!recorder || recorder.state !== 'recording') {
      await lastRecorderStopRef.current;
      return;
    }

    await new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 500);
      res.pendingDataResolvers.push(done);
      try {
        recorder.requestData();
      } catch {
        done();
      }
    });

    await res.partWriteChain;
    if (res.activeRecordingVisitId) {
      await refreshVisitRecordingSummary(res.activeRecordingVisitId);
    }
  }, [refreshVisitRecordingSummary]);

  const setVisitBadge = useCallback((visitId: string, badge: string) => {
    const cleanBadge = sanitizeNoDashes(badge);
    setStatusBadgeByVisit((prev) => ({ ...prev, [visitId]: cleanBadge }));
  }, []);

  const showInterimPreview = useCallback((visitId: string, text: string) => {
    if (visitId !== paramsRef.current.visitId) return;
    setInterimPreview(text);
    window.clearTimeout(interimPreviewTimerRef.current);
    if (text) {
      interimPreviewTimerRef.current = window.setTimeout(
        () => setInterimPreview(''),
        INTERIM_PREVIEW_IDLE_MS,
      );
    }
  }, []);

  /**
   * Ticks the displayed question from an in-speech match (verbatim quote + recording timestamp).
   * Returns the question now on the card, or `null` when nothing was ticked.
   */
  const commitInstantMatch = useCallback(
    (opts: {
      visitId: string;
      questionId: string;
      match: InstantQuestionMatchResult;
      segmentId: string;
      startSeconds: number;
      recordingPartId: string | null;
      offsetInPartSec: number;
      isInterim: boolean;
    }): ActiveQuestionTarget | null => {
      const { match } = opts;
      if (opts.visitId !== paramsRef.current.visitId) return null;
      // A settled match fires later: the card must still show the same question.
      const current = paramsRef.current.getInstantQuestionTarget?.() ?? null;
      if (!current || current.id !== opts.questionId) return null;

      const dedupeKey = `${opts.visitId}::${match.itemId}`;
      const normVal = match.proposedValue.trim().toLowerCase();
      if (instantMatchedValuesRef.current.get(dedupeKey) === normVal) return null;
      instantMatchedValuesRef.current.set(dedupeKey, normVal);

      if (opts.recordingPartId) {
        void saveRecordedSegmentLink({
          segmentId: opts.segmentId,
          visitId: opts.visitId,
          partId: opts.recordingPartId,
          startSeconds: opts.startSeconds,
          offsetInPartSec: Math.max(0, opts.offsetInPartSec),
        }).then(() => refreshVisitRecordingSummary(opts.visitId));
      }

      markVoiceTiming('instant_match', {
        itemId: match.itemId,
        value: match.proposedValue,
        interim: opts.isInterim,
      });
      const ticked = paramsRef.current.onInstantQuestionMatched?.(
        opts.visitId,
        match,
        opts.segmentId,
      );
      if (ticked !== false) setVisitBadge(opts.visitId, match.statusAnnouncement);

      // A bare "Ja"/"Nein" for the just answered question must not bleed into the next one.
      const nextFront = paramsRef.current.getInstantQuestionTarget?.() ?? null;
      questionScopedWindowRef.current = {
        visitId: opts.visitId,
        questionId: nextFront?.id ?? null,
        text: '',
      };
      return nextFront;
    },
    [refreshVisitRecordingSummary, setVisitBadge],
  );

  const cancelSettlingInstantMatch = useCallback(() => {
    const pending = settlingInstantMatchRef.current;
    settlingInstantMatchRef.current = null;
    if (pending) window.clearTimeout(pending.timer);
  }, []);

  /**
   * Progressive browser recognition slice (desktop Chromium, online only):
   * 1. Stitches overlapping interim/final results into the ongoing sentence (live caption).
   * 2. Runs `tryInstantMatchActiveQuestion` on the rolling window and ticks the displayed
   *    question at once, with verbatim quote + recording timestamp. The server turn for the
   *    same audio arrives later and verifies (and may correct) it.
   * 3. A self-correction right after a tick ("Ja, nee, doch nicht") turns that tick back into a
   *    proposal and answers nothing else.
   * Dictation holds and silence never reach this path.
   */
  const applyBrowserSpeechSlice = useCallback(
    (slice: {
      visitId: string;
      text: string;
      startSeconds: number;
      durationSeconds: number;
      isInterim: boolean;
      recordingPartId: string | null;
      offsetInPartSec: number;
    }) => {
      if (isDictationHoldActive()) return;
      if (isSilentOrNoiseTranscript(slice.text, { hasActiveContext: true })) return;

      const stitched = rollingStitcherRef.current.ingestSlice(
        {
          visitId: slice.visitId,
          text: slice.text,
          startSeconds: slice.startSeconds,
          durationSeconds: slice.durationSeconds,
          mode: 'browser-speech-de',
          isInterim: slice.isInterim,
        },
        speechShadowHistoryRef.current,
      );
      if (stitched.ignored) return;
      speechShadowHistoryRef.current = stitched.history.slice(-12);
      showInterimPreview(slice.visitId, stitched.activeSentenceText);

      if (isSpokenRetractionOnly(slice.text)) {
        cancelSettlingInstantMatch();
        paramsRef.current.onSpokenRetraction?.(slice.visitId, slice.text);
        const front = paramsRef.current.getInstantQuestionTarget?.() ?? null;
        questionScopedWindowRef.current = {
          visitId: slice.visitId,
          questionId: front?.id ?? null,
          text: '',
        };
        return;
      }

      const soloNotes = paramsRef.current.getRecordingMode?.(slice.visitId) === 'solo_notes';
      // Up to 2 passes: one sentence may answer the displayed question and the one after it.
      for (let pass = 0; pass < 2; pass++) {
        if (slice.visitId !== paramsRef.current.visitId) break;
        const activeQuestion = paramsRef.current.getInstantQuestionTarget?.() ?? null;
        if (!activeQuestion) break;

        const qWin = questionScopedWindowRef.current;
        if (qWin.visitId !== slice.visitId || qWin.questionId !== activeQuestion.id) {
          questionScopedWindowRef.current = {
            visitId: slice.visitId,
            questionId: activeQuestion.id,
            text: pass === 0 ? slice.text : '',
          };
        } else if (pass === 0) {
          questionScopedWindowRef.current = {
            ...qWin,
            text: stitchOverlappingTranscriptSlice(qWin.text, slice.text).mergedText,
          };
        }

        const match = tryInstantMatchActiveQuestion({
          rollingWindowText: stitched.rollingWindowText,
          latestSliceText: slice.text,
          questionScopedText: questionScopedWindowRef.current.text,
          startSeconds: stitched.startSeconds,
          activeQuestion,
          speakerHint: soloNotes ? 'Berater (Solo-Notiz)' : undefined,
          soloNotes,
        });
        if (!match) break;

        const commitOpts = {
          visitId: slice.visitId,
          questionId: activeQuestion.id,
          match,
          segmentId: stitched.segmentId,
          startSeconds: stitched.startSeconds,
          recordingPartId: slice.recordingPartId,
          offsetInPartSec: slice.offsetInPartSec,
          isInterim: slice.isInterim,
        };
        if (match.settleBeforeTick && slice.isInterim) {
          // "16. Juni 2000" may still become "2006": tick once the interim value stood still.
          const key = `${slice.visitId}::${match.itemId}::${match.proposedValue}`;
          if (settlingInstantMatchRef.current?.key === key) break;
          cancelSettlingInstantMatch();
          settlingInstantMatchRef.current = {
            key,
            timer: window.setTimeout(() => {
              settlingInstantMatchRef.current = null;
              commitInstantMatch(commitOpts);
            }, INSTANT_MATCH_SETTLE_MS),
          };
          break;
        }
        cancelSettlingInstantMatch();

        const nextFront = commitInstantMatch(commitOpts);
        if (!nextFront || nextFront.id === activeQuestion.id) break;
      }
    },
    [cancelSettlingInstantMatch, commitInstantMatch, showInterimPreview],
  );

  const refreshOfflineCount = useCallback(async () => {
    const pending = await listPendingVoiceChunks(paramsRef.current.visitId);
    setQueuedOfflineCount(pending.length);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const targetVisitId = params.visitId;
    void getVisitRecordingSummary(targetVisitId).then((summary) => {
      if (cancelled || paramsRef.current.visitId !== targetVisitId) return;
      recordingSummaryRef.current = summary;
      setRecordingSummary(summary);
      if (!isListeningRef.current) {
        elapsedRef.current = summary.nextStartOffsetSec;
        setElapsedSeconds(Math.floor(summary.nextStartOffsetSec));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [params.visitId]);

  const applyEvaluatedTurnResult = useCallback(
    async (opts: {
      targetVisitId: string;
      data: LiveTurnServerResponse;
      isSimulated?: boolean;
      hasAudioPayload: boolean;
      recordingPartId?: string;
      offsetInPartSec?: number;
    }): Promise<LiveTranscriptEntry | null> => {
      const {
        targetVisitId,
        data,
        isSimulated,
        hasAudioPayload,
        recordingPartId,
        offsetInPartSec,
      } = opts;
      if (data.skipped || !data.segment) {
        return null;
      }
      const isFinalVerification = data.phase === 'final';

      if (isSimulated || data.transcriptionMode === 'direct-text') {
        simulatedSegmentIdsRef.current.add(data.segment.id);
      } else if (hasAudioPayload && !isFinalVerification) {
        // The early phase already linked this segment id to the recording.
        await saveRecordedSegmentLink({
          segmentId: data.segment.id,
          visitId: targetVisitId,
          partId: recordingPartId ?? '',
          startSeconds: data.segment.startSeconds,
          offsetInPartSec: Math.max(0, offsetInPartSec ?? data.segment.startSeconds),
        });
      }

      const appliedLabels = paramsRef.current.onTurnEvaluated(targetVisitId, data, {
        phase: data.phase,
      });
      const entry: LiveTranscriptEntry = {
        id: data.segment.id,
        visitId: targetVisitId,
        timestamp: data.segment.timestamp,
        startSeconds: data.segment.startSeconds,
        speakerLabel: data.segment.speakerLabel,
        text: data.segment.text,
        appliedLabels,
        mode: data.transcriptionMode,
      };

      if (appliedLabels.length > 0) {
        setVisitBadge(targetVisitId, appliedLabels.join(' · '));
      } else if (!isFinalVerification) {
        setVisitBadge(targetVisitId, `Transkribiert (${data.segment.timestamp})`);
      }

      return entry;
    },
    [setVisitBadge],
  );

  const submitSingleTurnPayload = useCallback(
    async (payload: {
      targetVisitId: string;
      audioBase64?: string;
      mimeType?: string;
      segmentText?: string;
      startSeconds: number;
      recordingPartId?: string;
      offsetInPartSec?: number;
      isSimulated?: boolean;
      overrideChecklist?: LiveVoiceChecklistSnapshot[];
      overrideRecent?: { timestamp: string; speaker: string; text: string }[];
      overrideActiveQuestion?: ActiveQuestionContext | null;
      recordingMode?: VoiceRecordingMode;
      signal?: AbortSignal;
      /** Chunk id for the opt-in latency marks (`voiceTiming.ts`). */
      timingKey?: string;
      sttStreamId?: string;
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
      const activeQuestion =
        payload.overrideActiveQuestion !== undefined
          ? payload.overrideActiveQuestion
          : (paramsRef.current.getActiveQuestion?.() ?? null);

      const res = await fetch('/api/voice-live-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: payload.signal,
        body: JSON.stringify({
          visitId: payload.targetVisitId,
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType,
          segmentText: payload.segmentText,
          startSeconds: payload.startSeconds,
          recordingMode:
            payload.recordingMode ?? paramsRef.current.getRecordingMode?.(payload.targetVisitId),
          checklistItems,
          recentSegments,
          activeQuestion: activeQuestion ?? undefined,
          // Two-phase answer: deterministic ticks right after STT, LLM verification afterwards.
          stream: true,
          // Speech-to-text already started during speech (server checks it is this exact audio).
          ...(payload.sttStreamId ? { sttStreamId: payload.sttStreamId } : {}),
        }),
      });

      if (!res.ok) {
        throw new HttpTurnError(res.status);
      }
      markVoiceTiming('http_headers', { chunkId: payload.timingKey });

      const applyTurn = async (data: LiveTurnServerResponse) => {
        markVoiceTiming('line', {
          chunkId: payload.timingKey,
          phase: data.phase ?? 'single',
          text: data.segment?.text ?? '',
          skipped: Boolean(data.skipped),
          speaker: data.segment?.speakerLabel,
          patches: data.patches.map((p) => `${p.itemId}:${p.nextStatus}:${p.proposedValue}`),
        });
        const entry = await applyEvaluatedTurnResult({
          targetVisitId: payload.targetVisitId,
          data,
          isSimulated: payload.isSimulated,
          hasAudioPayload: Boolean(payload.audioBase64),
          recordingPartId: payload.recordingPartId,
          offsetInPartSec: payload.offsetInPartSec,
        });
        markVoiceTiming('applied', { chunkId: payload.timingKey, phase: data.phase ?? 'single' });
        if (!entry) return;
        if (data.phase === 'final') {
          // Same segment: the transcript line stays, only new labels are added.
          setAllTranscriptHistory((prev) =>
            prev.map((h) =>
              h.id === entry.id
                ? {
                    ...h,
                    appliedLabels: Array.from(
                      new Set([...h.appliedLabels, ...entry.appliedLabels]),
                    ),
                  }
                : h,
            ),
          );
          return;
        }
        if (payload.audioBase64) {
          void refreshVisitRecordingSummary(payload.targetVisitId);
        }
        setAllTranscriptHistory((prev) => [...prev, entry]);
      };

      const isNdjson = (res.headers.get('content-type') ?? '').includes('ndjson');
      if (!isNdjson || !res.body) {
        const data = (await res.json()) as LiveTurnServerResponse;
        await applyTurn(data);
        return data;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffered = '';
      let streamDone = false;
      const nextTurn = async (): Promise<LiveTurnServerResponse | null> => {
        for (;;) {
          const newline = buffered.indexOf('\n');
          if (newline >= 0) {
            const line = buffered.slice(0, newline).trim();
            buffered = buffered.slice(newline + 1);
            if (line) return JSON.parse(line) as LiveTurnServerResponse;
            continue;
          }
          if (streamDone) {
            const rest = buffered.trim();
            buffered = '';
            return rest ? (JSON.parse(rest) as LiveTurnServerResponse) : null;
          }
          const { value, done } = await reader.read();
          if (done) streamDone = true;
          else buffered += decoder.decode(value, { stream: true });
        }
      };

      const first = await nextTurn();
      if (!first) throw new HttpTurnError(502);
      await applyTurn(first);

      if (first.phase === 'early') {
        // The queue moves on right away; the LLM verification lands in the background, in order.
        const previous = verifyChainRef.current;
        const verification = (async () => {
          const final = await nextTurn().catch(() => null);
          await previous;
          if (final && paramsRef.current.visitId === payload.targetVisitId) {
            await applyTurn(final);
          }
        })();
        verifyChainRef.current = verification.catch(() => {});
      }

      return first;
    },
    [applyEvaluatedTurnResult, refreshVisitRecordingSummary],
  );

  const submitBatchTurnPayload = useCallback(
    async (payload: {
      targetVisitId: string;
      chunks: QueuedVoiceChunk[];
      checklistItems: LiveVoiceChecklistSnapshot[];
      recentSegments: { timestamp: string; speaker: string; text: string }[];
      activeQuestion: ActiveQuestionContext | null;
      signal?: AbortSignal;
    }): Promise<{ clientChunkId: string; turn: LiveTurnServerResponse }[] | null> => {
      const encodedChunks = await Promise.all(
        payload.chunks.map(async (c) => ({
          clientChunkId: c.id,
          audioBase64: await blobToBase64(c.wavBlob),
          mimeType: c.mimeType,
          startSeconds: c.startSeconds,
        })),
      );

      const res = await fetch('/api/voice-live-turn-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: payload.signal,
        body: JSON.stringify({
          visitId: payload.targetVisitId,
          chunks: encodedChunks,
          recordingMode:
            payload.chunks.find((c) => c.recordingMode)?.recordingMode ??
            paramsRef.current.getRecordingMode?.(payload.targetVisitId),
          checklistItems: payload.checklistItems,
          recentSegments: payload.recentSegments,
          activeQuestion: payload.activeQuestion ?? undefined,
        }),
      });

      if (res.status === 404) {
        return null; // Fallback to single-turn calls on older mock servers
      }
      if (!res.ok) {
        throw new HttpTurnError(res.status);
      }

      const body = (await res.json()) as {
        results: { clientChunkId: string; turn: LiveTurnServerResponse }[];
      };
      const chunkById = new Map(payload.chunks.map((c) => [c.id, c]));
      const addedEntries: LiveTranscriptEntry[] = [];

      for (const item of body.results ?? []) {
        const sourceChunk = chunkById.get(item.clientChunkId);
        markVoiceTiming('line', {
          chunkId: item.clientChunkId,
          phase: 'batch',
          text: item.turn.segment?.text ?? '',
          skipped: Boolean(item.turn.skipped),
          patches: item.turn.patches.map((p) => `${p.itemId}:${p.nextStatus}:${p.proposedValue}`),
        });
        const entry = await applyEvaluatedTurnResult({
          targetVisitId: payload.targetVisitId,
          data: item.turn,
          hasAudioPayload: true,
          recordingPartId: sourceChunk?.recordingPartId,
          offsetInPartSec: sourceChunk?.offsetInPartSec,
        });
        if (entry) {
          addedEntries.push(entry);
        }
      }

      if (addedEntries.length > 0) {
        void refreshVisitRecordingSummary(payload.targetVisitId);
        setAllTranscriptHistory((prev) => [...prev, ...addedEntries]);
      }

      return body.results ?? [];
    },
    [applyEvaluatedTurnResult, refreshVisitRecordingSummary],
  );

  const drainQueue = useCallback(async () => {
    if (paramsRef.current.isOffline) return;
    if (drainingRef.current) {
      pendingDrainRef.current = true;
      return;
    }

    drainingRef.current = true;
    try {
      do {
        pendingDrainRef.current = false;
        const drainVisitId = paramsRef.current.visitId;
        let workingChecklist = paramsRef.current.getChecklistSnapshot();
        let workingRecent = historyRef.current
          .filter((h) => h.visitId === drainVisitId)
          .slice(-5)
          .map((h) => ({ timestamp: h.timestamp, speaker: h.speakerLabel, text: h.text }));

        while (!paramsRef.current.isOffline && paramsRef.current.visitId === drainVisitId) {
          const pending = await listPendingVoiceChunks(drainVisitId);
          setQueuedOfflineCount(pending.length);
          if (pending.length === 0) {
            retryDelayMsRef.current = INITIAL_RECONNECT_RETRY_MS;
            break;
          }

          setIsProcessingChunk(true);
          const abortCtrl = new AbortController();
          inFlightAbortRef.current = abortCtrl;

          try {
            // Fast offline-to-online catch-up: process up to 5 queued chunks in one parallel-STT batch
            if (pending.length >= 2) {
              const batch: QueuedVoiceChunk[] = [];
              let batchBytes = 0;
              for (const candidate of pending) {
                if (batch.length >= MAX_BATCH_CHUNKS) break;
                const size = candidate.wavBlob.size || 0;
                if (batch.length > 0 && batchBytes + size > MAX_BATCH_WAV_BYTES) break;
                batch.push(candidate);
                batchBytes += size;
              }

              if (batch.length >= 2) {
                markVoiceTiming('submit_batch', { chunkIds: batch.map((c) => c.id) });
                const batchResults = await submitBatchTurnPayload({
                  targetVisitId: drainVisitId,
                  chunks: batch,
                  checklistItems: workingChecklist,
                  recentSegments: workingRecent,
                  activeQuestion: paramsRef.current.getActiveQuestion?.() ?? null,
                  signal: abortCtrl.signal,
                });

                if (batchResults !== null) {
                  for (const r of batchResults) {
                    if (!r.turn.skipped && r.turn.segment) {
                      workingChecklist = applyPatchesToSnapshot(workingChecklist, r.turn.patches);
                      workingRecent = [
                        ...workingRecent,
                        {
                          timestamp: r.turn.segment.timestamp,
                          speaker: r.turn.segment.speakerLabel,
                          text: r.turn.segment.text,
                        },
                      ].slice(-5);
                    }
                  }
                  await Promise.all(batch.map((c) => removeVoiceChunk(c.id)));
                  const remaining = await listPendingVoiceChunks(drainVisitId);
                  setQueuedOfflineCount(remaining.length);
                  retryDelayMsRef.current = INITIAL_RECONNECT_RETRY_MS;
                  // Refresh checklist snapshot from latest React ref in case onTurnEvaluated mutated state
                  workingChecklist = paramsRef.current.getChecklistSnapshot();
                  continue;
                }
              }
            }

            const nextChunk = pending[0];
            markVoiceTiming('submit', { chunkId: nextChunk.id, queued: pending.length });
            const currentQuestion = paramsRef.current.getActiveQuestion?.() ?? null;
            // Own notes: the note answers the question it began on while that is still open.
            const turnQuestion =
              nextChunk.recordingMode === 'solo_notes' && paramsRef.current.isQuestionStillOpen
                ? pickSoloNoteQuestion(
                    nextChunk.askedQuestion,
                    currentQuestion,
                    paramsRef.current.isQuestionStillOpen,
                  )
                : currentQuestion;
            const audioBase64 = await blobToBase64(nextChunk.wavBlob);
            const turnOut = await submitSingleTurnPayload({
              targetVisitId: nextChunk.visitId,
              audioBase64,
              mimeType: nextChunk.mimeType,
              startSeconds: nextChunk.startSeconds,
              recordingPartId: nextChunk.recordingPartId,
              offsetInPartSec: nextChunk.offsetInPartSec,
              recordingMode: nextChunk.recordingMode,
              overrideChecklist: workingChecklist,
              overrideRecent: workingRecent,
              overrideActiveQuestion: turnQuestion,
              signal: abortCtrl.signal,
              timingKey: nextChunk.id,
              sttStreamId: nextChunk.sttStreamId,
            });
            if (turnOut && !turnOut.skipped && turnOut.segment) {
              workingChecklist = paramsRef.current.getChecklistSnapshot();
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
            retryDelayMsRef.current = INITIAL_RECONNECT_RETRY_MS;
          } catch (err) {
            if (abortCtrl.signal.aborted || paramsRef.current.isOffline) {
              break;
            }
            if (err instanceof HttpTurnError && err.status === 401 && isAccessCodeRequired()) {
              setVisitBadge(drainVisitId, 'Zugangscode fehlt · bitte Jury-Link öffnen');
              break;
            }
            // Drop malformed 400/422 chunks so a single bad payload can never poison-pill the queue
            if (
              err instanceof HttpTurnError &&
              err.status >= 400 &&
              err.status < 500 &&
              err.status !== 429
            ) {
              await removeVoiceChunk(pending[0].id);
              continue;
            }
            setVisitBadge(
              drainVisitId,
              `${pending.length} ${pending.length === 1 ? 'Segment' : 'Segmente'} gepuffert · warte auf API-Server`,
            );
            break;
          } finally {
            if (inFlightAbortRef.current === abortCtrl) {
              inFlightAbortRef.current = null;
            }
          }
        }
      } while (pendingDrainRef.current && !paramsRef.current.isOffline);
    } finally {
      setIsProcessingChunk(false);
      drainingRef.current = false;
    }
  }, [submitBatchTurnPayload, submitSingleTurnPayload, setVisitBadge]);

  useEffect(() => {
    const wasOffline = prevOfflineRef.current;
    prevOfflineRef.current = params.isOffline;

    if (params.isOffline) {
      // Immediately cancel any stalled in-flight HTTP turn so the chunk stays queued and drainingRef frees up
      inFlightAbortRef.current?.abort();
      void refreshOfflineCount();
      return;
    }

    if (wasOffline) {
      // Coming back online: seal any already-spoken utterance waiting in a brief pause and flush immediately
      audioResourcesRef.current.flushReadyPauseUtterance?.();
      retryDelayMsRef.current = INITIAL_RECONNECT_RETRY_MS;
    }

    void refreshOfflineCount();
    void drainQueue();
  }, [params.isOffline, params.visitId, drainQueue, refreshOfflineCount]);

  useEffect(() => {
    const handleBrowserOnline = () => {
      if (!paramsRef.current.isOffline) {
        retryDelayMsRef.current = INITIAL_RECONNECT_RETRY_MS;
        audioResourcesRef.current.flushReadyPauseUtterance?.();
        void drainQueue();
      }
    };
    window.addEventListener('online', handleBrowserOnline);
    return () => window.removeEventListener('online', handleBrowserOnline);
  }, [drainQueue]);

  useEffect(() => {
    if (queuedOfflineCount === 0 || params.isOffline) return;
    let cancelled = false;
    let timerId = 0;

    const scheduleRetry = () => {
      const delay = retryDelayMsRef.current;
      timerId = window.setTimeout(() => {
        if (cancelled || paramsRef.current.isOffline) return;
        retryDelayMsRef.current = Math.min(MAX_RECONNECT_RETRY_MS, Math.round(delay * 1.7));
        void drainQueue().finally(() => {
          if (!cancelled && !paramsRef.current.isOffline) {
            scheduleRetry();
          }
        });
      }, delay);
    };

    scheduleRetry();
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [queuedOfflineCount, params.isOffline, drainQueue]);

  useEffect(() => {
    if (!isListening) return;
    const tick = () => {
      const nowSec = getCurrentTimelineSec();
      elapsedRef.current = nowSec;
      setElapsedSeconds(Math.floor(nowSec));
    };
    const t = window.setInterval(tick, 500);
    return () => window.clearInterval(t);
  }, [isListening, getCurrentTimelineSec]);

  useEffect(() => {
    if (!isListening) return;
    const handlePageHide = () => {
      const recorder = audioResourcesRef.current.mediaRecorder;
      if (recorder && recorder.state === 'recording') {
        try {
          recorder.requestData();
        } catch {
          // Best-effort flush on tab close/reload
        }
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [isListening]);

  const handleSealedWavChunk = useCallback(
    async (
      samples: Int16Array,
      startSeconds: number,
      capturedVisitId: string,
      recordingMeta?: { partId: string | null; offsetInPartSec: number },
      timing?: { lastVoiceAtMs: number; sealedAtMs: number },
      sttStreamId?: string,
      askedQuestion?: ActiveQuestionContext | null,
    ) => {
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
        recordingPartId: recordingMeta?.partId ?? undefined,
        offsetInPartSec: recordingMeta?.offsetInPartSec,
        recordingMode: paramsRef.current.getRecordingMode?.(capturedVisitId),
        ...(sttStreamId ? { sttStreamId } : {}),
        ...(askedQuestion
          ? {
              askedQuestion: {
                itemId: askedQuestion.itemId,
                label: askedQuestion.label,
                question: askedQuestion.question,
              },
            }
          : {}),
      };

      markVoiceTiming('seal', {
        chunkId: chunk.id,
        lastVoiceAt: timing?.lastVoiceAtMs,
        sealedAt: timing?.sealedAtMs,
        audioMs: durationMs,
        streamed: Boolean(sttStreamId),
      });
      await enqueueVoiceChunk(chunk);
      markVoiceTiming('enqueued', { chunkId: chunk.id });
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

  const stopBrowserSpeechRecognition = useCallback(() => {
    const res = audioResourcesRef.current;
    if (res.speechRestartTimer) {
      window.clearTimeout(res.speechRestartTimer);
      res.speechRestartTimer = 0;
    }
    const recognition = res.speechRecognition;
    res.speechRecognition = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // already stopped
      }
    }
  }, []);

  const teardownAudio = useCallback(
    (flushTail: boolean) => {
      const res = audioResourcesRef.current;
      stopBrowserSpeechRecognition();
      cancelSettlingInstantMatch();
      window.clearTimeout(interimPreviewTimerRef.current);
      setInterimPreview('');
      if (flushTail && res.flushCurrentUtterance) {
        res.flushCurrentUtterance();
      }
      res.flushCurrentUtterance = null;
      res.flushReadyPauseUtterance = null;
      res.flushAnswerWindow = null;
      res.cancelSttStream?.();
      res.cancelSttStream = null;

      if (res.rafId) {
        window.cancelAnimationFrame(res.rafId);
        res.rafId = 0;
      }
      if (res.fallbackWaveTimer) {
        window.clearInterval(res.fallbackWaveTimer);
        res.fallbackWaveTimer = 0;
      }

      const streamToStop = res.stream;
      const audioCtxToClose = res.audioCtx;
      const recorderToStop = res.mediaRecorder;
      const partIdToFinalize = res.activeRecordingPartId;
      const visitIdToRefresh = res.activeRecordingVisitId;
      const startedAtMs = res.sessionStartedAtMs;
      const writeChainSnapshot = () => res.partWriteChain;

      res.stream = null;
      res.audioCtx = null;
      res.mediaRecorder = null;
      res.activeRecordingPartId = null;
      res.activeRecordingVisitId = null;
      res.sessionStartedAtMs = 0;
      for (const resolvePending of res.pendingDataResolvers.splice(0)) {
        resolvePending();
      }

      setIsRecordingAudio(false);
      setWaveBars(IDLE_BARS);

      if (audioCtxToClose) {
        void audioCtxToClose.close().catch(() => {});
      }

      const stopStreamTracks = () => {
        if (streamToStop) {
          streamToStop.getTracks().forEach((t) => t.stop());
        }
      };

      if (recorderToStop && recorderToStop.state !== 'inactive') {
        const stopPromise = new Promise<void>((resolve) => {
          let settled = false;
          const finish = async () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(safetyTimer);
            try {
              await writeChainSnapshot();
              if (partIdToFinalize) {
                const finalSec =
                  startedAtMs > 0 ? Math.max(0.1, (Date.now() - startedAtMs) / 1000) : 0.1;
                await finalizeRecordingPart(partIdToFinalize, finalSec);
              }
            } finally {
              stopStreamTracks();
              if (visitIdToRefresh) {
                await refreshVisitRecordingSummary(visitIdToRefresh);
              }
              resolve();
            }
          };

          const safetyTimer = window.setTimeout(() => {
            void finish();
          }, RECORDER_STOP_TIMEOUT_MS);

          const prevOnStop = recorderToStop.onstop;
          recorderToStop.onstop = (ev) => {
            prevOnStop?.call(recorderToStop, ev);
            void finish();
          };

          try {
            recorderToStop.stop();
          } catch {
            void finish();
          }
        });
        lastRecorderStopRef.current = stopPromise;
      } else {
        stopStreamTracks();
        if (partIdToFinalize) {
          const finalSec = startedAtMs > 0 ? Math.max(0.1, (Date.now() - startedAtMs) / 1000) : 0;
          lastRecorderStopRef.current = writeChainSnapshot()
            .then(() => finalizeRecordingPart(partIdToFinalize, finalSec))
            .then(() => {
              if (visitIdToRefresh) return refreshVisitRecordingSummary(visitIdToRefresh);
              return undefined;
            })
            .then(() => {});
        }
      }
    },
    [cancelSettlingInstantMatch, refreshVisitRecordingSummary, stopBrowserSpeechRecognition],
  );

  // Offline: no cloud recognition; the original recording and the local queue keep running.
  useEffect(() => {
    if (params.isOffline) stopBrowserSpeechRecognition();
  }, [params.isOffline, stopBrowserSpeechRecognition]);

  /**
   * Own notes: the tap on the card while recording. Seals what was said since the last cut and
   * evaluates it now; the recording keeps running. Silence: nothing happens.
   */
  const flushAnswerNow = useCallback(() => {
    if (!isListeningRef.current) return;
    audioResourcesRef.current.flushAnswerWindow?.();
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
    if (
      paramsRef.current.canStartListening &&
      !paramsRef.current.canStartListening(sessionVisitId)
    ) {
      return;
    }
    isListeningRef.current = true;
    setIsListening(true);
    setVisitBadge(sessionVisitId, 'Hört live mit · klare Antworten werden sofort abgehakt');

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

    // Safari only lets an AudioContext run when it is created (and resumed) inside the tap.
    // Created after awaiting the microphone it stays "suspended": no waveform, no segments.
    const AudioCtxClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    let gestureAudioCtx: AudioContext | null = null;
    if (AudioCtxClass) {
      try {
        gestureAudioCtx = new AudioCtxClass();
        void gestureAudioCtx.resume().catch(() => {});
      } catch {
        gestureAudioCtx = null;
      }
    }
    const discardGestureAudioCtx = () => {
      if (gestureAudioCtx && audioResourcesRef.current.audioCtx !== gestureAudioCtx) {
        void gestureAudioCtx.close().catch(() => {});
      }
    };

    try {
      const [stream, existingSummary] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }),
        lastRecorderStopRef.current.then(() => getVisitRecordingSummary(sessionVisitId)),
      ]);

      if (!isListeningRef.current || paramsRef.current.visitId !== sessionVisitId) {
        stream.getTracks().forEach((t) => t.stop());
        discardGestureAudioCtx();
        return;
      }

      const sessionStartOffsetSec = existingSummary.nextStartOffsetSec;
      const sessionStartedAtMs = Date.now();
      elapsedRef.current = sessionStartOffsetSec;
      setElapsedSeconds(Math.floor(sessionStartOffsetSec));

      audioResourcesRef.current.stream = stream;
      // Field dictation listens on this same stream instead of opening a second microphone.
      publishVisitMicStream(stream);
      audioResourcesRef.current.sessionStartOffsetSec = sessionStartOffsetSec;
      audioResourcesRef.current.sessionStartedAtMs = sessionStartedAtMs;
      audioResourcesRef.current.activeRecordingVisitId = sessionVisitId;
      audioResourcesRef.current.activeRecordingPartId = null;
      audioResourcesRef.current.partWriteChain = Promise.resolve();

      // Continuous compressed visit recording on the SAME MediaStream (never a second getUserMedia)
      const detectedMime = pickSupportedRecordingMimeType();
      if (detectedMime === null) {
        setIsRecordingSupported(false);
        setRecordingUnavailableReason('Aufnahme in diesem Browser nicht verfügbar');
        setIsRecordingAudio(false);
      } else {
        try {
          const recorderOptions: MediaRecorderOptions = {
            audioBitsPerSecond: MEDIA_RECORDER_BITRATE_BPS,
          };
          if (detectedMime) {
            recorderOptions.mimeType = detectedMime;
          }

          let recorder: MediaRecorder;
          try {
            recorder = new MediaRecorder(stream, recorderOptions);
          } catch {
            recorder = new MediaRecorder(stream);
          }

          const partId = createRecordingPartId();
          const initialMime = recorder.mimeType || detectedMime || 'audio/webm';
          let sliceSeq = 0;

          audioResourcesRef.current.mediaRecorder = recorder;
          audioResourcesRef.current.activeRecordingPartId = partId;
          setIsRecordingSupported(true);
          setRecordingUnavailableReason(null);
          setIsRecordingAudio(true);

          audioResourcesRef.current.partWriteChain = audioResourcesRef.current.partWriteChain
            .then(() =>
              createRecordingPart({
                id: partId,
                visitId: sessionVisitId,
                partIndex: existingSummary.parts.length,
                mimeType: initialMime,
                startOffsetSec: sessionStartOffsetSec,
                durationSec: 0,
                startedAt: new Date(sessionStartedAtMs).toISOString(),
                chunkCount: 0,
                byteSize: 0,
              }),
            )
            .catch(() => {});

          recorder.ondataavailable = (ev) => {
            const resolvers = audioResourcesRef.current.pendingDataResolvers.splice(0);
            if (!ev.data || ev.data.size === 0) {
              resolvers.forEach((r) => r());
              return;
            }
            const currentSeq = sliceSeq++;
            const sliceDurationSec = Math.max(0.1, (Date.now() - sessionStartedAtMs) / 1000);
            const sliceMime = ev.data.type || recorder.mimeType || initialMime;
            const blob = ev.data;

            audioResourcesRef.current.partWriteChain = audioResourcesRef.current.partWriteChain
              .then(() =>
                appendRecordingChunk({
                  partId,
                  visitId: sessionVisitId,
                  seq: currentSeq,
                  blob,
                  mimeType: sliceMime,
                  durationSec: sliceDurationSec,
                }),
              )
              .then(() => refreshVisitRecordingSummary(sessionVisitId))
              .then(() => {})
              .catch(() => {});

            resolvers.forEach((r) => r());
          };

          recorder.onerror = () => {
            setIsRecordingAudio(false);
            setRecordingUnavailableReason('Aufnahme unterbrochen (Live-Analyse läuft weiter)');
            if (audioResourcesRef.current.activeRecordingPartId === partId) {
              audioResourcesRef.current.activeRecordingPartId = null;
            }
          };

          recorder.start(MEDIA_RECORDER_TIMESLICE_MS);
        } catch {
          setIsRecordingSupported(false);
          setRecordingUnavailableReason('Aufnahme in diesem Browser nicht verfügbar');
          setIsRecordingAudio(false);
          audioResourcesRef.current.mediaRecorder = null;
          audioResourcesRef.current.activeRecordingPartId = null;
        }
      }

      if (!gestureAudioCtx) {
        startAnimatedFallbackWave();
        return;
      }

      const audioCtx = gestureAudioCtx;
      audioResourcesRef.current.audioCtx = audioCtx;
      if (audioCtx.state !== 'running') {
        await audioCtx.resume().catch(() => {});
      }
      if (audioCtx.state !== 'running') {
        paramsRef.current.onNotify?.(
          'Audio im Browser angehalten: bitte die Karte noch einmal antippen',
        );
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
      let speechStartSec = sessionStartOffsetSec;
      let speechHoldMs = 0;
      let silenceMs = 0;
      let noiseFloor = 0.006;
      let utterancePeakRms = 0;
      let utteranceMinRms = 1;
      let lastVoiceFrameAt = 0;
      // The card question when this note began (own notes bind the answer to it, `soloNotesTap.ts`).
      let speechQuestion: ActiveQuestionContext | null = null;
      let speechOnsetAtMs = 0;
      // A tap asked to evaluate now: the next audio frame (the last syllable) seals the note.
      let answerFlushRequested = false;
      let answerFlushTimer = 0;
      const captureSpeechQuestion = () => {
        speechQuestion = paramsRef.current.getActiveQuestion?.() ?? null;
      };
      // Speech-to-text during speech: the same frames that go into the sealed WAV, in order.
      const sttStreamer = createLiveSttStreamer({
        visitId: sessionVisitId,
        isEnabled: () =>
          !paramsRef.current.isOffline &&
          paramsRef.current.visitId === sessionVisitId &&
          !isLiveSttStreamingSwitchedOff(),
        post: postLiveSttPiece,
      });
      audioResourcesRef.current.cancelSttStream = () => sttStreamer.cancel();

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
        sttStreamer.cancel();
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
        const capturedPartId = audioResourcesRef.current.activeRecordingPartId;
        const capturedOffsetInPart = Math.max(0, capturedStart - sessionStartOffsetSec);
        const sttStreamId = sttStreamer.end();
        const capturedQuestion = speechQuestion;

        if (keepOverlapTail) {
          const tailLen = Math.min(merged.length, Math.round(TARGET_SAMPLE_RATE * 0.2));
          const tail = merged.slice(merged.length - tailLen);
          sttStreamer.begin([tail]);
          activeChunks = [tail];
          activeSampleCount = tail.length;
          speechStartSec = getCurrentTimelineSec();
          silenceMs = 0;
          utterancePeakRms = 0;
          utteranceMinRms = 1;
          captureSpeechQuestion();
        } else {
          resetUtteranceTracking();
        }

        void handleSealedWavChunk(
          merged,
          capturedStart,
          sessionVisitId,
          { partId: capturedPartId, offsetInPartSec: capturedOffsetInPart },
          { lastVoiceAtMs: lastVoiceFrameAt, sealedAtMs: performance.now() },
          sttStreamId,
          capturedQuestion,
        );
      };

      audioResourcesRef.current.flushCurrentUtterance = () => {
        if (inSpeech && activeSampleCount >= MIN_SPEECH_SAMPLES) {
          sealCurrentUtterance(false);
        } else {
          resetUtteranceTracking();
        }
      };

      audioResourcesRef.current.flushReadyPauseUtterance = () => {
        if (inSpeech && activeSampleCount >= MIN_SPEECH_SAMPLES && silenceMs >= 200) {
          sealCurrentUtterance(false);
        }
      };

      // Own notes, tap while recording: evaluate what was said since the last cut right now,
      // without waiting for a pause. Silence: nothing happens and the pre-roll stays.
      const runAnswerFlush = () => {
        answerFlushRequested = false;
        window.clearTimeout(answerFlushTimer);
        const plan = planAnswerFlush({
          inSpeech,
          heldSamples: activeSampleCount,
          minSpeechSamples: MIN_SPEECH_SAMPLES,
          msSinceSpeechOnset: performance.now() - speechOnsetAtMs,
        });
        markVoiceTiming('tap_flush', { plan, audioMs: Math.round(activeSampleCount / 16) });
        if (plan === 'seal') sealCurrentUtterance(false);
        else if (plan === 'drop') resetUtteranceTracking();
      };
      audioResourcesRef.current.flushAnswerWindow = () => {
        if (answerFlushRequested) return;
        answerFlushRequested = true;
        answerFlushTimer = window.setTimeout(() => {
          if (answerFlushRequested && isListeningRef.current) runAnswerFlush();
        }, ANSWER_FLUSH_MAX_WAIT_MS);
      };

      // Field dictation is the consultant filling a form, not a customer statement: while it
      // runs, no microphone frame reaches the conversation analysis (see dictationSession.ts).
      const skipFrameForDictation = createDictationFrameGate({
        sealBefore: () => audioResourcesRef.current.flushCurrentUtterance?.(),
        discardHeld: resetUtteranceTracking,
      });

      processor.onaudioprocess = (ev) => {
        if (!isListeningRef.current) return;
        if (skipFrameForDictation()) return;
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
        if (isVoiceFrame) lastVoiceFrameAt = performance.now();

        if (!inSpeech) {
          if (isVoiceFrame) {
            speechHoldMs += frameDurationMs;
            if (speechHoldMs >= 95) {
              markVoiceTiming('vad_start');
              inSpeech = true;
              silenceMs = 0;
              utterancePeakRms = rms;
              utteranceMinRms = rms;
              const nowTimelineSec = getCurrentTimelineSec();
              const preRollSec = preRollFilled / TARGET_SAMPLE_RATE;
              speechStartSec = Math.max(sessionStartOffsetSec, nowTimelineSec - preRollSec);
              // Read pre-roll BEFORE pushing current frame -> 0 ms duplicated audio!
              const preRoll = readOrderedPreRoll();
              activeChunks = preRoll.length > 0 ? [preRoll, pcm16] : [pcm16];
              activeSampleCount = preRoll.length + pcm16.length;
              sttStreamer.begin(activeChunks);
              captureSpeechQuestion();
              speechOnsetAtMs = performance.now();
              if (answerFlushRequested) runAnswerFlush();
              return;
            }
          } else {
            speechHoldMs = Math.max(0, speechHoldMs - frameDurationMs * 0.5);
          }
          pushToPreRoll(pcm16);
          if (answerFlushRequested) runAnswerFlush();
          return;
        }

        activeChunks.push(pcm16);
        activeSampleCount += pcm16.length;
        sttStreamer.push(pcm16);
        utterancePeakRms = Math.max(utterancePeakRms, rms);
        utteranceMinRms = Math.min(utteranceMinRms, rms);
        const utteranceSec = activeSampleCount / TARGET_SAMPLE_RATE;

        if (isVoiceFrame) {
          silenceMs = 0;
        } else {
          silenceMs += frameDurationMs;
        }

        if (answerFlushRequested) {
          runAnswerFlush();
        } else if (
          (utteranceSec >= 0.42 && silenceMs >= NATURAL_PAUSE_SILENCE_MS) ||
          (utteranceSec >= BREATH_PAUSE_AFTER_SEC && silenceMs >= BREATH_PAUSE_SILENCE_MS)
        ) {
          sealCurrentUtterance(false);
        } else if (utteranceSec >= HARD_MAX_UTTERANCE_SEC) {
          sealCurrentUtterance(true);
        }
      };

      // 3. Progressive in-speech recognition (desktop Chromium, online) for the instant tick of
      //    the displayed question. The original recording above stays the source of truth.
      const SpeechRecCtor = paramsRef.current.isOffline
        ? null
        : getDesktopChromiumSpeechRecognitionCtor();
      if (SpeechRecCtor && paramsRef.current.getInstantQuestionTarget) {
        try {
          const recognition = new SpeechRecCtor();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = 'de-DE';
          recognition.maxAlternatives = 1;
          let fatalError = false;
          let lastInterimMs = 0;
          let utteranceStartSec: number | null = null;
          // An utterance that overlapped a field dictation is dropped as a whole (its final
          // result can arrive after the hold ended and would still contain dictated words).
          let utteranceTouchedDictation = false;
          const isCurrent = () =>
            audioResourcesRef.current.speechRecognition === recognition &&
            isListeningRef.current &&
            !paramsRef.current.isOffline;

          // Safety net: if the browser ever mutes the recording track, recognition yields at once.
          stream.getAudioTracks()[0]?.addEventListener(
            'mute',
            () => {
              if (audioResourcesRef.current.speechRecognition !== recognition) return;
              fatalError = true;
              stopBrowserSpeechRecognition();
            },
            { once: true },
          );

          recognition.onresult = (ev) => {
            if (!isCurrent()) return;
            let interimText = '';
            let finalText = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const item = ev.results[i];
              const piece = item?.[0]?.transcript ?? '';
              if (!piece) continue;
              if (item.isFinal) finalText += ` ${piece}`;
              else interimText += ` ${piece}`;
            }
            markVoiceTiming('speech_result', {
              final: finalText.trim(),
              interim: interimText.trim(),
            });
            const nowMs = Date.now();
            if (isDictationHoldActive(nowMs)) utteranceTouchedDictation = true;
            if (utteranceTouchedDictation) {
              if (finalText.trim()) {
                utteranceTouchedDictation = false;
                utteranceStartSec = null;
              }
              return;
            }
            if (utteranceStartSec === null) {
              utteranceStartSec = Math.max(sessionStartOffsetSec, getCurrentTimelineSec() - 0.8);
            }
            const startSec = utteranceStartSec;
            const partId = audioResourcesRef.current.activeRecordingPartId;
            if (finalText.trim()) {
              utteranceStartSec = null;
              lastInterimMs = nowMs;
              applyBrowserSpeechSlice({
                visitId: sessionVisitId,
                text: finalText.trim(),
                startSeconds: startSec,
                durationSeconds: 1.2,
                isInterim: false,
                recordingPartId: partId,
                offsetInPartSec: startSec - sessionStartOffsetSec,
              });
            } else if (interimText.trim() && nowMs - lastInterimMs >= 220) {
              lastInterimMs = nowMs;
              applyBrowserSpeechSlice({
                visitId: sessionVisitId,
                text: interimText.trim(),
                startSeconds: startSec,
                durationSeconds: 0.9,
                isInterim: true,
                recordingPartId: partId,
                offsetInPartSec: startSec - sessionStartOffsetSec,
              });
            }
          };

          recognition.onerror = (ev) => {
            const code = ev?.error ?? '';
            if (
              code === 'not-allowed' ||
              code === 'service-not-allowed' ||
              code === 'audio-capture' ||
              code === 'language-not-supported' ||
              code === 'network'
            ) {
              fatalError = true;
            }
          };

          recognition.onend = () => {
            if (fatalError || !isCurrent()) return;
            // Chromium ends continuous recognition after a while; restart quietly.
            audioResourcesRef.current.speechRestartTimer = window.setTimeout(() => {
              if (fatalError || !isCurrent()) return;
              try {
                recognition.start();
              } catch {
                stopBrowserSpeechRecognition();
              }
            }, 240);
          };

          audioResourcesRef.current.speechRecognition = recognition;
          recognition.start();
        } catch {
          stopBrowserSpeechRecognition();
        }
      }
    } catch {
      discardGestureAudioCtx();
      // Not a fake waveform: with a blocked microphone nothing is heard, so nothing may move.
      isListeningRef.current = false;
      setIsListening(false);
      setWaveBars(IDLE_BARS);
      paramsRef.current.onNotify?.(
        'Mikrofon blockiert. In Safari: Einstellungen für 127.0.0.1 → Mikrofon „Erlauben“',
      );
    }
  }, [
    applyBrowserSpeechSlice,
    getCurrentTimelineSec,
    handleSealedWavChunk,
    refreshVisitRecordingSummary,
    setVisitBadge,
    stopBrowserSpeechRecognition,
  ]);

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
          setElapsedSeconds(Math.floor(elapsedRef.current));
          await submitSingleTurnPayload({
            targetVisitId,
            segmentText,
            startSeconds: sec,
            isSimulated: true,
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

  const inspectEvidenceAudio = useCallback(
    (evidence: { id: string; title: string; timestamp?: string }): EvidenceAudioStatus => {
      return inspectTranscriptEvidenceAudio({
        evidence,
        parts: recordingSummary.playableParts,
        segmentLinks: recordingSummary.segmentLinks,
        simulatedSegmentIds: simulatedSegmentIdsRef.current,
        isRecorderSupported: isRecordingSupported,
      });
    },
    [recordingSummary, isRecordingSupported],
  );

  const getPartPlaybackSource = useCallback(
    async (partIndex: number): Promise<ResolvedRecordingPlayback | null> => {
      await flushActiveRecordingSlice();
      const summary = await refreshVisitRecordingSummary(paramsRef.current.visitId);
      const part = summary.playableParts[partIndex];
      if (!part) return null;
      const loaded = await loadRecordingPartBlob(part.id);
      if (!loaded) return null;
      return {
        part: loaded.part,
        partIndex,
        blob: loaded.blob,
        offsetInPartSec: 0,
        startPlaybackTimelineSec: loaded.part.startOffsetSec,
      };
    },
    [flushActiveRecordingSlice, refreshVisitRecordingSummary],
  );

  const getPlaybackSourceAt = useCallback(
    async (
      timelineSeconds: number,
      options?: { leadInSeconds?: number },
    ): Promise<ResolvedRecordingPlayback | null> => {
      await flushActiveRecordingSlice();
      const summary = await refreshVisitRecordingSummary(paramsRef.current.visitId);
      const resolved = resolveTimelinePosition(summary.playableParts, timelineSeconds, {
        leadInSeconds: options?.leadInSeconds ?? 0,
      });
      if (!resolved) return null;
      const loaded = await loadRecordingPartBlob(resolved.part.id);
      if (!loaded) return null;
      return {
        part: loaded.part,
        partIndex: resolved.partIndex,
        blob: loaded.blob,
        offsetInPartSec: resolved.offsetInPartSec,
        startPlaybackTimelineSec: resolved.startPlaybackTimelineSec,
      };
    },
    [flushActiveRecordingSlice, refreshVisitRecordingSummary],
  );

  const resolveEvidencePlayback = useCallback(
    async (evidence: {
      id: string;
      title: string;
      timestamp?: string;
    }): Promise<ResolvedRecordingPlayback | null> => {
      await flushActiveRecordingSlice();
      const summary = await refreshVisitRecordingSummary(paramsRef.current.visitId);
      const status = inspectTranscriptEvidenceAudio({
        evidence,
        parts: summary.playableParts,
        segmentLinks: summary.segmentLinks,
        simulatedSegmentIds: simulatedSegmentIdsRef.current,
        isRecorderSupported: isRecordingSupported,
      });
      if (!status.playable) return null;

      const loaded = await loadRecordingPartBlob(status.partId);
      if (!loaded) return null;
      return {
        part: loaded.part,
        partIndex: status.partIndex,
        blob: loaded.blob,
        offsetInPartSec: status.offsetInPartSec,
        startPlaybackTimelineSec: status.startPlaybackTimelineSec,
      };
    },
    [flushActiveRecordingSlice, refreshVisitRecordingSummary, isRecordingSupported],
  );

  const downloadRecording = useCallback(
    async (fileLabel?: string): Promise<boolean> => {
      await flushActiveRecordingSlice();
      const summary = await refreshVisitRecordingSummary(paramsRef.current.visitId);
      if (!summary.hasRecording) return false;

      const loadedParts: { part: VisitRecordingPartMeta; blob: Blob }[] = [];
      for (const part of summary.playableParts) {
        const loaded = await loadRecordingPartBlob(part.id);
        if (loaded) loadedParts.push(loaded);
      }
      if (loadedParts.length === 0) return false;

      const slug = sanitizeFileSlug(fileLabel || paramsRef.current.visitId);

      if (loadedParts.length === 1) {
        const single = loadedParts[0];
        const ext = getRecordingFileExtension(single.blob.type || single.part.mimeType);
        triggerBlobDownload(single.blob, `aphan-${slug}-aufnahme.${ext}`);
        return true;
      }

      const stitchedWav = await stitchPartsToWavBlob(loadedParts.map((p) => p.blob));
      if (stitchedWav) {
        triggerBlobDownload(stitchedWav, `aphan-${slug}-aufnahme.wav`);
        return true;
      }

      // Fallback when browser audio decoding fails: download parts individually
      loadedParts.forEach((entry, idx) => {
        const ext = getRecordingFileExtension(entry.blob.type || entry.part.mimeType);
        triggerBlobDownload(entry.blob, `aphan-${slug}-aufnahme-teil-${idx + 1}.${ext}`);
      });
      return true;
    },
    [flushActiveRecordingSlice, refreshVisitRecordingSummary],
  );

  /**
   * Consent withdrawn: stops at once without sealing the current utterance and deletes the audio
   * of this visit that was buffered but not processed yet. Returns the number of deleted chunks.
   */
  const stopAndDiscardPendingAudio = useCallback(async (): Promise<number> => {
    const targetVisitId = paramsRef.current.visitId;
    if (isListeningRef.current) {
      isListeningRef.current = false;
      setIsListening(false);
      teardownAudio(false);
    }
    await lastRecorderStopRef.current;
    const removed = await removeVoiceChunksForVisit(targetVisitId);
    if (paramsRef.current.visitId === targetVisitId) setQueuedOfflineCount(0);
    return removed;
  }, [teardownAudio]);

  /** Removes the live transcript lines ("Verlauf") of one visit. */
  const clearVisitTranscript = useCallback((targetVisitId: string) => {
    setAllTranscriptHistory((prev) => prev.filter((h) => h.visitId !== targetVisitId));
    setStatusBadgeByVisit((prev) => {
      if (!(targetVisitId in prev)) return prev;
      const next = { ...prev };
      delete next[targetVisitId];
      return next;
    });
  }, []);

  const deleteRecording = useCallback(
    async (options?: { silent?: boolean }): Promise<void> => {
      const targetVisitId = paramsRef.current.visitId;
      if (isListeningRef.current) {
        stopListening();
      }
      await lastRecorderStopRef.current;
      await deleteVisitRecording(targetVisitId);
      const empty = createEmptyRecordingSummary(targetVisitId);
      if (paramsRef.current.visitId === targetVisitId) {
        recordingSummaryRef.current = empty;
        setRecordingSummary(empty);
        elapsedRef.current = 0;
        setElapsedSeconds(0);
      }
      if (!options?.silent) paramsRef.current.onNotify?.('Aufnahme gelöscht');
    },
    [stopListening],
  );

  const recording = useMemo<VisitRecordingApi>(
    () => ({
      isSupported: isRecordingSupported,
      hasRecording: recordingSummary.hasRecording,
      isRecording: isRecordingAudio,
      totalDurationSec: recordingSummary.totalDurationSec,
      formattedDuration: formatDurationMmSs(recordingSummary.totalDurationSec),
      totalBytes: recordingSummary.totalBytes,
      partCount: recordingSummary.partCount,
      parts: recordingSummary.playableParts,
      unavailableReason: recordingUnavailableReason,
      inspectEvidenceAudio,
      resolveEvidencePlayback,
      getPlaybackSourceAt,
      getPartPlaybackSource,
      downloadRecording,
      deleteRecording,
    }),
    [
      isRecordingSupported,
      recordingSummary,
      isRecordingAudio,
      recordingUnavailableReason,
      inspectEvidenceAudio,
      resolveEvidencePlayback,
      getPlaybackSourceAt,
      getPartPlaybackSource,
      downloadRecording,
      deleteRecording,
    ],
  );

  /**
   * Final sync before the visit summary: seals an utterance waiting in a pause, then waits (bounded)
   * until every locally buffered chunk has been evaluated, so pre-checked questions get their quote.
   */
  const flushAndSyncPendingAudio = useCallback(async (): Promise<void> => {
    if (paramsRef.current.isOffline) return;
    audioResourcesRef.current.flushReadyPauseUtterance?.();
    await drainQueue();
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !paramsRef.current.isOffline) {
      const pending = await listPendingVoiceChunks(paramsRef.current.visitId);
      if (pending.length === 0 && !drainingRef.current) break;
      if (!drainingRef.current) await drainQueue();
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
    // LLM verifications of already ticked answers (bounded, the early answers are applied already).
    await Promise.race([
      verifyChainRef.current,
      new Promise((resolve) => window.setTimeout(resolve, Math.max(0, deadline - Date.now()))),
    ]);
  }, [drainQueue]);

  const visitTranscriptHistory = allTranscriptHistory.filter((h) => h.visitId === params.visitId);
  const lastStatusBadge = statusBadgeByVisit[params.visitId] ?? '';

  return {
    isListening,
    elapsedSeconds,
    formattedTimer: formatDurationMmSs(elapsedSeconds),
    isProcessingChunk,
    queuedOfflineCount,
    interimPreview,
    waveBars,
    transcriptHistory: visitTranscriptHistory,
    lastStatusBadge,
    recording,
    startListening,
    stopListening,
    flushAnswerNow,
    injectSimulatedUtterance,
    /** Current position on the visit recording timeline in seconds. */
    getCurrentTimelineSeconds: getCurrentTimelineSec,
    flushAndSyncPendingAudio,
    stopAndDiscardPendingAudio,
    clearVisitTranscript,
  };
}

export { QUOTE_PLAYBACK_LEAD_IN_SEC };

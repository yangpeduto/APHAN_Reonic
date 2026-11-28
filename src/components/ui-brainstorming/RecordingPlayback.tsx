import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Pause, Play, Trash2 } from 'lucide-react';
import {
  formatDurationMmSs,
  type ResolvedRecordingPlayback,
  type VisitRecordingApi,
} from './useContinuousVoiceCopilot';
import './recordingPlayback.css';

export type VisitRecordingPlayer = {
  isPlaying: boolean;
  isLoading: boolean;
  activeSourceKey: string | null;
  currentTimelineSec: number;
  errorMessage: string | null;
  toggleVisitPlayback: () => Promise<void>;
  toggleEvidencePlayback: (evidence: {
    id: string;
    title: string;
    timestamp?: string;
  }) => Promise<void>;
  seekToTimeline: (timelineSec: number) => Promise<void>;
  stop: () => void;
};

function waitForEventOrTimeout(
  target: EventTarget,
  eventNames: string[],
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      for (const name of eventNames) {
        target.removeEventListener(name, done);
      }
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    for (const name of eventNames) {
      target.addEventListener(name, done, { once: true });
    }
  });
}

/**
 * Shared single `<audio>` playback controller for one studio screen so whole-visit
 * playback and quote-timestamp playback never overlap, survive multi-part boundaries,
 * and properly seek Chrome MediaRecorder WebM blobs (which often report `duration = Infinity`).
 */
export function useVisitRecordingPlayer(
  visitId: string,
  recording: VisitRecordingApi,
): VisitRecordingPlayer {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [activeSourceKey, setActiveSourceKey] = useState<string | null>(null);
  const [currentTimelineSec, setCurrentTimelineSec] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recordingRef = useRef(recording);
  recordingRef.current = recording;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const activePartRef = useRef<{ partIndex: number; startOffsetSec: number } | null>(null);
  const activeSourceKeyRef = useRef<string | null>(null);
  const sessionTokenRef = useRef(0);
  const isPreparingRef = useRef(false);

  const revokeObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    sessionTokenRef.current += 1;
    isPreparingRef.current = false;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    revokeObjectUrl();
    activePartRef.current = null;
    activeSourceKeyRef.current = null;
    setIsPlaying(false);
    setIsLoading(false);
    setActiveSourceKey(null);
    setCurrentTimelineSec(0);
    setErrorMessage(null);
  }, [revokeObjectUrl]);

  const loadAndPlayResolved = useCallback(
    async (resolved: ResolvedRecordingPlayback, sourceKey: string, autoPlay: boolean) => {
      const token = ++sessionTokenRef.current;
      setIsLoading(true);
      setErrorMessage(null);

      let audio = audioRef.current;
      if (!audio) {
        audio = new Audio();
        audio.preload = 'auto';
        audioRef.current = audio;

        audio.addEventListener('timeupdate', () => {
          if (isPreparingRef.current || !activePartRef.current) return;
          const pos = activePartRef.current.startOffsetSec + (audio?.currentTime ?? 0);
          if (Number.isFinite(pos)) {
            setCurrentTimelineSec(Math.max(0, pos));
          }
        });

        audio.addEventListener('pause', () => {
          if (isPreparingRef.current) return;
          setIsPlaying(false);
        });

        audio.addEventListener('playing', () => {
          if (isPreparingRef.current) return;
          setIsPlaying(true);
        });

        audio.addEventListener('ended', () => {
          if (isPreparingRef.current) return;
          const currentPart = activePartRef.current;
          const currentKey = activeSourceKeyRef.current;
          if (!currentPart || !currentKey) {
            setIsPlaying(false);
            return;
          }
          const nextIndex = currentPart.partIndex + 1;
          if (nextIndex < recordingRef.current.parts.length) {
            void recordingRef.current.getPartPlaybackSource(nextIndex).then((nextResolved) => {
              if (!nextResolved) {
                setIsPlaying(false);
                setActiveSourceKey(null);
                activeSourceKeyRef.current = null;
                return;
              }
              void loadAndPlayResolved(nextResolved, currentKey, true);
            });
          } else {
            setIsPlaying(false);
            setActiveSourceKey(null);
            activeSourceKeyRef.current = null;
            setCurrentTimelineSec(0);
          }
        });
      }

      isPreparingRef.current = true;
      try {
        audio.pause();
        revokeObjectUrl();

        const url = URL.createObjectURL(resolved.blob);
        objectUrlRef.current = url;
        activePartRef.current = {
          partIndex: resolved.partIndex,
          startOffsetSec: resolved.part.startOffsetSec,
        };
        activeSourceKeyRef.current = sourceKey;
        setActiveSourceKey(sourceKey);

        audio.src = url;
        audio.load();

        if (audio.readyState < 1) {
          await waitForEventOrTimeout(audio, ['loadedmetadata', 'canplay', 'error'], 2500);
        }
        if (sessionTokenRef.current !== token) return;
        if (audio.error) {
          throw new Error('Audiodatei konnte nicht geladen werden.');
        }

        const targetOffset = Math.max(0, resolved.offsetInPartSec);
        if (targetOffset > 0.05) {
          // Chrome MediaRecorder WebM blobs often expose Infinity duration until EOF is probed once
          if (!Number.isFinite(audio.duration)) {
            audio.currentTime = 1e101;
            await waitForEventOrTimeout(audio, ['durationchange', 'seeked', 'timeupdate'], 600);
            if (sessionTokenRef.current !== token) return;
          }

          const maxSeekable =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.max(0, audio.duration - 0.15)
              : targetOffset;
          const clampedOffset = Math.min(targetOffset, maxSeekable);
          audio.currentTime = clampedOffset;
          await waitForEventOrTimeout(audio, ['seeked', 'canplay'], 600);
          if (sessionTokenRef.current !== token) return;
        }

        setCurrentTimelineSec(resolved.part.startOffsetSec + (audio.currentTime || targetOffset));
        isPreparingRef.current = false;

        if (autoPlay) {
          await audio.play();
          if (sessionTokenRef.current !== token) return;
          setIsPlaying(true);
        } else {
          setIsPlaying(false);
        }
      } catch {
        if (sessionTokenRef.current !== token) return;
        isPreparingRef.current = false;
        setIsPlaying(false);
        setErrorMessage('Wiedergabe nicht möglich');
      } finally {
        if (sessionTokenRef.current === token) {
          setIsLoading(false);
        }
      }
    },
    [revokeObjectUrl],
  );

  const toggleVisitPlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (isPlaying && activeSourceKeyRef.current === 'visit' && audio) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    if (
      !isPlaying &&
      activeSourceKeyRef.current === 'visit' &&
      audio &&
      objectUrlRef.current &&
      !audio.ended
    ) {
      try {
        await audio.play();
        setIsPlaying(true);
        return;
      } catch {
        // Fall through to fresh load
      }
    }

    const startAt =
      currentTimelineSec > 0 &&
      currentTimelineSec < Math.max(0, recordingRef.current.totalDurationSec - 0.3)
        ? currentTimelineSec
        : 0;
    const resolved = await recordingRef.current.getPlaybackSourceAt(startAt, { leadInSeconds: 0 });
    if (!resolved) {
      setErrorMessage('Keine Aufnahme verfügbar');
      return;
    }
    await loadAndPlayResolved(resolved, 'visit', true);
  }, [currentTimelineSec, isPlaying, loadAndPlayResolved]);

  const toggleEvidencePlayback = useCallback(
    async (evidence: { id: string; title: string; timestamp?: string }) => {
      const audio = audioRef.current;
      if (isPlaying && activeSourceKeyRef.current === evidence.id && audio) {
        audio.pause();
        setIsPlaying(false);
        return;
      }

      if (
        !isPlaying &&
        activeSourceKeyRef.current === evidence.id &&
        audio &&
        objectUrlRef.current &&
        !audio.ended
      ) {
        try {
          await audio.play();
          setIsPlaying(true);
          return;
        } catch {
          // Fall through to reload at quote timestamp
        }
      }

      const resolved = await recordingRef.current.resolveEvidencePlayback(evidence);
      if (!resolved) {
        setErrorMessage('Keine passende Aufnahmestelle');
        return;
      }
      await loadAndPlayResolved(resolved, evidence.id, true);
    },
    [isPlaying, loadAndPlayResolved],
  );

  const seekToTimeline = useCallback(
    async (timelineSec: number) => {
      const clamped = Math.max(0, Math.min(timelineSec, recordingRef.current.totalDurationSec));
      setCurrentTimelineSec(clamped);
      const shouldResume = isPlaying;

      // Fast-path: if seeking within the already loaded part, adjust currentTime in place
      const audio = audioRef.current;
      const currentPart = activePartRef.current;
      const loadedPartMeta =
        currentPart !== null ? recordingRef.current.parts[currentPart.partIndex] : undefined;
      if (
        audio &&
        objectUrlRef.current &&
        loadedPartMeta &&
        clamped >= loadedPartMeta.startOffsetSec &&
        clamped <= loadedPartMeta.startOffsetSec + loadedPartMeta.durationSec
      ) {
        const localOffset = Math.max(0, clamped - loadedPartMeta.startOffsetSec);
        if (audio.readyState >= 1) {
          const maxSeekable =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.max(0, audio.duration - 0.1)
              : localOffset;
          audio.currentTime = Math.min(localOffset, maxSeekable);
          activeSourceKeyRef.current = 'visit';
          setActiveSourceKey('visit');
          return;
        }
      }

      const resolved = await recordingRef.current.getPlaybackSourceAt(clamped, {
        leadInSeconds: 0,
      });
      if (!resolved) return;
      await loadAndPlayResolved(resolved, 'visit', shouldResume);
    },
    [isPlaying, loadAndPlayResolved],
  );

  useEffect(() => {
    stop();
  }, [visitId, stop]);

  useEffect(() => {
    if (!recording.hasRecording && (isPlaying || activeSourceKey)) {
      stop();
    }
  }, [recording.hasRecording, isPlaying, activeSourceKey, stop]);

  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  return {
    isPlaying,
    isLoading,
    activeSourceKey,
    currentTimelineSec,
    errorMessage,
    toggleVisitPlayback,
    toggleEvidencePlayback,
    seekToTimeline,
    stop,
  };
}

export function VisitRecordingRow({
  recording,
  player,
  visitLabel,
}: {
  recording: VisitRecordingApi;
  player: VisitRecordingPlayer;
  visitLabel?: string;
}) {
  const [downloading, setDownloading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  useEffect(() => {
    setConfirmDelete(false);
  }, [visitLabel, recording.hasRecording]);

  if (!recording.hasRecording) {
    if (recording.unavailableReason) {
      return (
        <div className="ap-rec-muted-row" role="status" data-testid="visit-recording-unavailable">
          {recording.unavailableReason}
        </div>
      );
    }
    return null;
  }

  const isVisitPlaying = player.isPlaying && player.activeSourceKey === 'visit';
  const showActiveTime =
    player.activeSourceKey === 'visit' && (player.isPlaying || player.currentTimelineSec > 0.2);
  const maxDuration = Math.max(1, Math.ceil(recording.totalDurationSec));
  const clampedPos = Math.min(maxDuration, Math.max(0, player.currentTimelineSec));

  async function handleDownload() {
    if (downloading) return;
    setDownloading(true);
    try {
      await recording.downloadRecording(visitLabel);
    } finally {
      setDownloading(false);
    }
  }

  async function handleDeleteClick() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    player.stop();
    await recording.deleteRecording();
  }

  return (
    <div className="ap-rec-row" data-testid="visit-recording-row">
      <div className="ap-rec-row-main">
        <button
          type="button"
          className="ap-rec-play-btn"
          data-testid="visit-recording-play"
          disabled={player.isLoading}
          aria-label={isVisitPlaying ? 'Aufnahme pausieren' : 'Aufnahme abspielen'}
          onClick={() => void player.toggleVisitPlayback()}
        >
          {isVisitPlaying ? (
            <Pause size={14} strokeWidth={2.2} />
          ) : (
            <Play size={14} strokeWidth={2.2} />
          )}
        </button>

        <div className="ap-rec-meta">
          <span className="ap-rec-title">Aufnahme · {recording.formattedDuration}</span>
          {recording.partCount > 1 && (
            <span className="ap-rec-sub">{recording.partCount} Abschnitte lokal gesichert</span>
          )}
        </div>

        <div className="ap-rec-actions">
          <button
            type="button"
            className="ap-rec-download-btn"
            data-testid="visit-recording-download"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            <Download size={13} strokeWidth={2} />
            <span>{downloading ? 'Lädt …' : 'Herunterladen'}</span>
          </button>

          {!recording.isRecording && (
            <button
              type="button"
              className={`ap-rec-delete-btn ${confirmDelete ? 'is-confirm' : ''}`}
              data-testid="visit-recording-delete"
              aria-label={confirmDelete ? 'Löschen bestätigen' : 'Aufnahme löschen'}
              title={confirmDelete ? 'Erneut tippen zum Löschen' : 'Aufnahme löschen'}
              onClick={() => void handleDeleteClick()}
            >
              {confirmDelete ? 'Löschen?' : <Trash2 size={14} strokeWidth={2} />}
            </button>
          )}
        </div>
      </div>

      <div className="ap-rec-scrubber-wrap">
        <input
          type="range"
          className="ap-rec-scrubber"
          data-testid="visit-recording-scrubber"
          aria-label="Position in der Aufnahme"
          min={0}
          max={maxDuration}
          step={0.5}
          value={showActiveTime ? clampedPos : 0}
          onChange={(e) => void player.seekToTimeline(Number(e.target.value))}
        />
        <span className="ap-rec-scrubber-time">
          {formatDurationMmSs(showActiveTime ? clampedPos : 0)} / {recording.formattedDuration}
        </span>
      </div>

      {player.errorMessage && player.activeSourceKey === 'visit' && (
        <p className="ap-rec-error" role="status">
          {player.errorMessage}
        </p>
      )}
    </div>
  );
}

export function QuoteAudioControl({
  evidence,
  recording,
  player,
}: {
  evidence: { id: string; title: string; timestamp?: string };
  recording: VisitRecordingApi;
  player: VisitRecordingPlayer;
}) {
  const status = recording.inspectEvidenceAudio(evidence);

  if (!status.playable) {
    return (
      <div className="ap-quote-audio" data-testid="quote-audio-unavailable">
        <p className="ap-quote-audio-note">{status.note}</p>
      </div>
    );
  }

  const isQuotePlaying = player.isPlaying && player.activeSourceKey === evidence.id;
  const isQuoteActive = player.activeSourceKey === evidence.id;

  return (
    <div className="ap-quote-audio" data-testid="quote-audio-control">
      <button
        type="button"
        className="ap-quote-play-btn"
        data-testid="quote-audio-play"
        disabled={player.isLoading && isQuoteActive}
        aria-label={
          isQuotePlaying
            ? 'Zitat-Wiedergabe pausieren'
            : `Stelle ab ${formatDurationMmSs(status.startPlaybackTimelineSec)} abspielen`
        }
        onClick={() => void player.toggleEvidencePlayback(evidence)}
      >
        {isQuotePlaying ? (
          <Pause size={13} strokeWidth={2.3} />
        ) : (
          <Play size={13} strokeWidth={2.3} />
        )}
        <span>{isQuotePlaying ? 'Pause' : 'Abspielen'}</span>
      </button>

      <span className="ap-quote-audio-time">
        {isQuoteActive
          ? `${formatDurationMmSs(player.currentTimelineSec)} / ${recording.formattedDuration}`
          : `ab ${formatDurationMmSs(status.startPlaybackTimelineSec)}`}
      </span>

      {player.errorMessage && isQuoteActive && (
        <span className="ap-quote-audio-note" role="status">
          {player.errorMessage}
        </span>
      )}
    </div>
  );
}

/**
 * Video intake: one walkthrough clip in → stills (as normal pipeline photos) + transcript segments out.
 *
 * Uses the system `ffmpeg` (see `server/media.ts`). The sound track runs through exactly the same
 * speech gate + Gradium STT + Gemini fallback as a voice note, so a silent clip yields NO transcript.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  InputPhoto,
  InputTranscriptSegment,
  VideoIngestResponse,
} from '../src/pipeline/types.ts';
import {
  MediaToolError,
  extractCandidateFrames,
  extractSpeechWav,
  isFfmpegAvailable,
  probeMedia,
  selectSharpestFrames,
  sniffContainer,
  withTempDir,
  type ContainerFormat,
} from './media.ts';
import {
  MAX_SPEECH_SECONDS,
  transcribeAudioBuffer,
  type SttLanguage,
  type TranscriptionDeps,
  type TranscriptionResult,
} from './partners/gradium.ts';
import { InputError, LIMITS } from './security.ts';

export const VIDEO_LIMITS = {
  /** Only the first N seconds are used (stills + sound track); `video.truncated` reports the cut. */
  maxSeconds: MAX_SPEECH_SECONDS,
  maxFrames: 8,
  /** Target spacing of the returned stills. */
  secondsPerFrame: 2.5,
  maxParallelJobs: 2,
};

const VIDEO_MIME_TO_CONTAINER: Record<string, ContainerFormat> = {
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/webm': 'matroska',
};

/** Thrown when too many videos are processed at once → HTTP 429. */
export class BusyError extends Error {}

/** Same shape as the HTTP answer (`VideoIngestResponse` in `src/pipeline/types.ts`). */
export type VideoIngestResult = VideoIngestResponse;

const formatClock = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

function safeVideoId(raw: string | undefined): string {
  const cleaned = (raw ?? '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 40);
  return cleaned.replace(/^_+|_+$/g, '') || `video-${Date.now()}`;
}

let activeJobs = 0;

/**
 * Processes one uploaded video. `writeInput` must write the upload to the given path
 * (buffer or request stream) and may throw `InputError` for oversized bodies.
 */
export async function ingestVideo(
  params: {
    mimeType: string;
    writeInput: (targetPath: string) => Promise<void>;
    id?: string;
    fileName?: string;
    language?: SttLanguage;
  },
  opts: { tmpRoot?: string; transcriptionDeps?: TranscriptionDeps } = {},
): Promise<VideoIngestResult> {
  const mimeType = params.mimeType.split(';')[0].trim().toLowerCase();
  const expected = VIDEO_MIME_TO_CONTAINER[mimeType];
  if (!expected) throw new InputError('Nur MP4, MOV oder WebM erlaubt.');

  if (!(await isFfmpegAvailable())) {
    throw new MediaToolError(
      'FFMPEG_MISSING',
      'Video-Verarbeitung nicht verfügbar: ffmpeg ist auf diesem Rechner nicht installiert.',
    );
  }
  if (activeJobs >= VIDEO_LIMITS.maxParallelJobs) {
    throw new BusyError('Es werden gerade andere Videos verarbeitet. Bitte kurz warten.');
  }

  activeJobs++;
  const started = Date.now();
  try {
    return await withTempDir(async (dir) => {
      // Fixed file name: nothing from the client ever reaches a path or an ffmpeg argument.
      const inputPath = path.join(dir, 'input.bin');
      await params.writeInput(inputPath);

      const head = Buffer.alloc(16);
      const handle = await fs.promises.open(inputPath, 'r');
      try {
        await handle.read(head, 0, 16, 0);
      } finally {
        await handle.close();
      }
      if (sniffContainer(head) !== expected) {
        throw new InputError('Datei ist kein gültiges MP4-, MOV- oder WebM-Video.');
      }

      let probe;
      try {
        probe = await probeMedia(inputPath, expected);
      } catch (e) {
        if (e instanceof MediaToolError && e.code === 'MEDIA_UNREADABLE') {
          throw new InputError('Video konnte nicht gelesen werden.');
        }
        throw e;
      }
      if (!probe.hasVideo) throw new InputError('Die Datei enthält keine Bildspur.');

      const videoId = safeVideoId(params.id || params.fileName);
      const knownDuration = probe.durationSeconds;
      // More candidates for short clips, so that "sharpest per window" has a real choice.
      const candidateFps = knownDuration !== null && knownDuration <= 40 ? 2 : 1;

      const framesJob = (async () => {
        const t0 = Date.now();
        const candidates = await extractCandidateFrames({
          inputPath,
          format: expected,
          dir,
          candidateFps,
          maxSeconds: VIDEO_LIMITS.maxSeconds,
        });
        const picked = selectSharpestFrames(candidates, candidateFps, {
          maxFrames: VIDEO_LIMITS.maxFrames,
          secondsPerFrame: VIDEO_LIMITS.secondsPerFrame,
        });
        const photos: InputPhoto[] = [];
        const frames: VideoIngestResult['frames'] = [];
        let totalBase64 = 0;
        for (const [i, frame] of picked.entries()) {
          const base64Data = (await fs.promises.readFile(frame.jpegPath)).toString('base64');
          totalBase64 += base64Data.length;
          if (
            base64Data.length > LIMITS.maxPhotoBase64Chars ||
            totalBase64 > LIMITS.maxTotalPhotoBase64Chars
          ) {
            continue; // would be rejected by /api/analyze anyway
          }
          const photoId = `${videoId}-f${String(i + 1).padStart(2, '0')}`;
          photos.push({
            id: photoId,
            fileName: `${videoId}-t${String(Math.round(frame.atSeconds)).padStart(4, '0')}s.jpg`,
            mimeType: 'image/jpeg',
            base64Data,
          });
          frames.push({
            photoId,
            atSeconds: frame.atSeconds,
            sharpness: frame.sharpness,
            brightness: frame.brightness,
          });
        }
        return {
          photos,
          frames,
          candidateSeconds: candidates.length / candidateFps,
          ms: Date.now() - t0,
        };
      })();

      const audioJob = (async (): Promise<{ result: TranscriptionResult; ms: number }> => {
        const t0 = Date.now();
        if (!probe.hasAudio) {
          return {
            result: { text: '', mode: 'no-speech', reason: 'silent', segments: [] },
            ms: 0,
          };
        }
        let wav: Buffer;
        try {
          wav = await extractSpeechWav({
            inputPath,
            format: expected,
            outputPath: path.join(dir, 'speech.wav'),
            maxSeconds: VIDEO_LIMITS.maxSeconds,
          });
        } catch (e) {
          if (e instanceof MediaToolError && e.code === 'MEDIA_UNREADABLE') {
            return {
              result: { text: '', mode: 'no-speech', reason: 'unreadable_audio', segments: [] },
              ms: Date.now() - t0,
            };
          }
          throw e;
        }
        const result = await transcribeAudioBuffer(
          { audio: wav, mimeType: 'audio/wav', language: params.language },
          opts.transcriptionDeps,
        );
        return { result, ms: Date.now() - t0 };
      })();

      // Wait for BOTH jobs before leaving (and deleting) the temp directory, even when one failed:
      // a still-running ffmpeg must not write into a directory that is being removed.
      const [framesSettled, audioSettled] = await Promise.allSettled([framesJob, audioJob]);
      if (framesSettled.status === 'rejected') throw framesSettled.reason;
      if (audioSettled.status === 'rejected') throw audioSettled.reason;
      const framesOut = framesSettled.value;
      const audioOut = audioSettled.value;
      if (framesOut.photos.length === 0) {
        throw new InputError('Aus dem Video konnten keine Standbilder gewonnen werden.');
      }

      const transcript: InputTranscriptSegment[] = audioOut.result.segments
        .filter((s) => s.text.trim().length > 0)
        .map((s, i) => ({
          id: `${videoId}-audio-${i + 1}`,
          speaker: 'voice_note' as const,
          startSeconds: Math.floor(s.startSeconds),
          timestamp: formatClock(s.startSeconds),
          text: s.text.trim(),
        }));

      const durationSeconds =
        knownDuration ?? Math.max(framesOut.candidateSeconds, audioOut.result.durationSeconds ?? 0);
      const { segments: _segments, ...audio } = audioOut.result;
      return {
        video: {
          id: videoId,
          fileName: (params.fileName ?? '').slice(0, LIMITS.maxIdChars) || `${videoId}.video`,
          durationSeconds: Math.round(durationSeconds * 10) / 10,
          truncated: durationSeconds > VIDEO_LIMITS.maxSeconds + 0.5,
          hasAudio: probe.hasAudio,
          width: probe.width,
          height: probe.height,
        },
        photos: framesOut.photos,
        frames: framesOut.frames,
        transcript,
        audio,
        timingsMs: { total: Date.now() - started, frames: framesOut.ms, audio: audioOut.ms },
      };
    }, opts.tmpRoot);
  } finally {
    activeJobs--;
  }
}

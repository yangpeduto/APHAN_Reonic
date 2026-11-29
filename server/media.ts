/**
 * Media helpers for voice notes and walkthrough videos.
 *
 * - Pure-JS WAV parsing + level measurement (no dependency, works without ffmpeg): the speech gate
 *   that keeps silent / empty / too short audio away from any speech model.
 * - Thin, hardened wrappers around the system `ffmpeg` / `ffprobe` binaries:
 *   `execFile` with argument lists (never a shell), forced demuxer per validated container
 *   (blocks playlist / concat tricks), hard timeouts, private temp directories that are always removed.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerEnv } from './env.ts';

/** ffmpeg / ffprobe missing or failed. `code` is safe to show to clients. */
export class MediaToolError extends Error {
  code: 'FFMPEG_MISSING' | 'MEDIA_UNREADABLE' | 'MEDIA_TIMEOUT';
  constructor(code: MediaToolError['code'], message: string) {
    super(message);
    this.name = 'MediaToolError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// WAV parsing + speech gate (pure JS)
// ---------------------------------------------------------------------------

export type WavInfo = {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataOffset: number;
  dataLength: number;
  durationSeconds: number;
};

/** Parses a RIFF/WAVE header. Returns null unless it is integer PCM (8/16/24/32 bit). */
export function parseWavPcm(buf: Buffer): WavInfo | null {
  if (buf.length < 44) return null;
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
    return null;
  }
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      let format = buf.readUInt16LE(body);
      // WAVE_FORMAT_EXTENSIBLE: real format is the first 2 bytes of the sub-format GUID.
      if (format === 0xfffe && size >= 26 && body + 26 <= buf.length) {
        format = buf.readUInt16LE(body + 24);
      }
      fmt = {
        format,
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt || fmt.format !== 1) return null;
      if (![8, 16, 24, 32].includes(fmt.bits)) return null;
      if (fmt.channels < 1 || fmt.channels > 8 || fmt.sampleRate < 4000) return null;
      // Streaming writers leave 0 / 0xFFFFFFFF as size: clamp to what is really there.
      const available = buf.length - body;
      const dataLength = size === 0 || size > available ? available : size;
      const frameBytes = (fmt.bits / 8) * fmt.channels;
      return {
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bits,
        dataOffset: body,
        dataLength: dataLength - (dataLength % frameBytes),
        durationSeconds: dataLength / frameBytes / fmt.sampleRate,
      };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

export type AudioLevel = {
  durationSeconds: number;
  /** Overall RMS in dBFS (-120 = digital silence). */
  rmsDb: number;
  /** Absolute peak in dBFS. */
  peakDb: number;
  /** Seconds of 20-ms frames louder than `SPEECH_GATE.activeFrameDb`. */
  activeSeconds: number;
  /** Spread between loud and quiet 20-ms frames (95th − 10th percentile) in dB. */
  dynamicRangeDb: number;
};

/**
 * Speech gate thresholds. Deliberately lenient: quiet real speech must pass (dropping a real note is
 * also a failure); only audio that cannot contain intelligible speech is rejected before any model call.
 * Reference points: muted video track = -91 dBFS, normal phone speech = -30 … -12 dBFS.
 */
export const SPEECH_GATE = {
  minDurationSeconds: 0.4,
  activeFrameDb: -50,
  minActiveSeconds: 0.2,
  /** Only for the generative fallback, see `looksLikeSpeech`. */
  minSpeechDynamicRangeDb: 12,
  minSpeechPeakDb: -35,
};

const toDb = (linear: number): number =>
  linear <= 1e-6 ? -120 : Math.round(20 * Math.log10(linear) * 10) / 10;

/** Measures RMS / peak / active time of integer-PCM WAV data. */
export function measureWavLevel(buf: Buffer, info: WavInfo): AudioLevel {
  const bytesPerSample = info.bitsPerSample / 8;
  const totalSamples = Math.floor(info.dataLength / bytesPerSample);
  const frameSamples = Math.max(1, Math.round(info.sampleRate * 0.02) * info.channels);
  const frameSeconds = frameSamples / info.channels / info.sampleRate;
  const activeThreshold = 10 ** (SPEECH_GATE.activeFrameDb / 20);

  const read = (i: number): number => {
    const o = info.dataOffset + i * bytesPerSample;
    if (bytesPerSample === 2) return buf.readInt16LE(o) / 32768;
    if (bytesPerSample === 1) return (buf.readUInt8(o) - 128) / 128;
    if (bytesPerSample === 3) return buf.readIntLE(o, 3) / 8388608;
    return buf.readInt32LE(o) / 2147483648;
  };

  let sumSquares = 0;
  let peak = 0;
  let activeFrames = 0;
  const frameDbs: number[] = [];
  for (let start = 0; start < totalSamples; start += frameSamples) {
    const end = Math.min(totalSamples, start + frameSamples);
    let frameSquares = 0;
    for (let i = start; i < end; i++) {
      const v = read(i);
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      frameSquares += v * v;
    }
    sumSquares += frameSquares;
    const frameRms = Math.sqrt(frameSquares / (end - start));
    if (frameRms > activeThreshold) activeFrames++;
    if (end - start === frameSamples) frameDbs.push(toDb(frameRms));
  }

  // Speech alternates between loud syllables and pauses; hum, hiss and wind stay at one level.
  frameDbs.sort((a, b) => a - b);
  const percentile = (p: number) => frameDbs[Math.floor((frameDbs.length - 1) * p)];
  const dynamicRangeDb =
    frameDbs.length >= 10 ? Math.round((percentile(0.95) - percentile(0.1)) * 10) / 10 : 0;

  return {
    durationSeconds: Math.round(info.durationSeconds * 100) / 100,
    rmsDb: totalSamples > 0 ? toDb(Math.sqrt(sumSquares / totalSamples)) : -120,
    peakDb: toDb(peak),
    activeSeconds: Math.round(activeFrames * frameSeconds * 100) / 100,
    dynamicRangeDb,
  };
}

export type SpeechGateVerdict = 'ok' | 'too_short' | 'silent';

/** Decides whether audio may be sent to a speech model at all. */
export function classifyAudioLevel(level: AudioLevel): SpeechGateVerdict {
  if (level.durationSeconds < SPEECH_GATE.minDurationSeconds) return 'too_short';
  if (level.activeSeconds < SPEECH_GATE.minActiveSeconds) return 'silent';
  return 'ok';
}

/**
 * Stricter test for the generative fallback (Gemini), which invents sentences on silence and on
 * steady noise (measured live 28.11.2026, even with a strict prompt): the level must move like
 * speech (loud syllables vs. pauses) and reach a normal speaking level. Real ASR (Gradium) does
 * not need this — it returns no words for noise.
 */
export function looksLikeSpeech(level: AudioLevel): boolean {
  return (
    level.dynamicRangeDb >= SPEECH_GATE.minSpeechDynamicRangeDb &&
    level.peakDb >= SPEECH_GATE.minSpeechPeakDb
  );
}

export type WavChunk = { wav: Buffer; offsetSeconds: number; durationSeconds: number };

/** Chunking rules for parallel speech-to-text (see `splitWavAtQuietPoints`). */
export const SPEECH_CHUNKS = {
  /** Shorter pieces are not worth a cut (every cut can cost a word). */
  minChunkSeconds: 12,
  maxChunks: 3,
  /** How far a cut may move away from the even split to land in a pause. */
  searchSeconds: 3,
};

function buildPcm16Wav(pcm: Buffer, sampleRate: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Cuts long 16-bit PCM audio into up to `maxChunks` pieces of similar length so they can be
 * transcribed in parallel. Every cut is moved to the quietest 200 ms within ±`searchSeconds`
 * of the even split, i.e. into a pause between words whenever there is one.
 * Returns the audio unchanged (one chunk) when it is short or not 16-bit PCM.
 */
export function splitWavAtQuietPoints(
  wav: Buffer,
  info: WavInfo,
  opts: { maxChunks?: number } = {},
): WavChunk[] {
  const whole: WavChunk[] = [{ wav, offsetSeconds: 0, durationSeconds: info.durationSeconds }];
  const count = Math.min(
    opts.maxChunks ?? SPEECH_CHUNKS.maxChunks,
    Math.floor(info.durationSeconds / SPEECH_CHUNKS.minChunkSeconds),
  );
  if (info.bitsPerSample !== 16 || count < 2) return whole;

  const blockBytes = 2 * info.channels;
  const totalBlocks = Math.floor(info.dataLength / blockBytes);
  const hop = Math.max(1, Math.round(info.sampleRate * 0.02)); // 20-ms steps
  const window = hop * 10; // 200-ms pause window
  const energyAt = (startBlock: number): number => {
    let sum = 0;
    const from = info.dataOffset + startBlock * blockBytes;
    const to = from + window * blockBytes;
    for (let o = from; o < to; o += 2) {
      const v = wav.readInt16LE(o);
      sum += v * v;
    }
    return sum;
  };

  const cuts: number[] = [];
  const search = Math.round(SPEECH_CHUNKS.searchSeconds * info.sampleRate);
  for (let k = 1; k < count; k++) {
    const ideal = Math.round((k * totalBlocks) / count);
    const lo = Math.max((cuts.at(-1) ?? 0) + hop, ideal - search);
    const hi = Math.min(totalBlocks - window - hop, ideal + search);
    let best = Math.min(Math.max(ideal, lo), Math.max(lo, hi));
    let bestEnergy = Number.POSITIVE_INFINITY;
    for (let start = lo; start <= hi; start += hop) {
      // Prefer the pause closest to the even split when several are equally quiet.
      const energy = energyAt(start) + Math.abs(start + window / 2 - ideal) * 1e-6;
      if (energy < bestEnergy) {
        bestEnergy = energy;
        best = start + window / 2;
      }
    }
    cuts.push(Math.round(best));
  }

  const bounds = [0, ...cuts, totalBlocks];
  const chunks: WavChunk[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const pcm = wav.subarray(
      info.dataOffset + bounds[i] * blockBytes,
      info.dataOffset + bounds[i + 1] * blockBytes,
    );
    chunks.push({
      wav: buildPcm16Wav(pcm, info.sampleRate, info.channels),
      offsetSeconds: bounds[i] / info.sampleRate,
      durationSeconds: (bounds[i + 1] - bounds[i]) / info.sampleRate,
    });
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Container sniffing (magic bytes) — never trust the client-supplied MIME type alone
// ---------------------------------------------------------------------------

export type ContainerFormat = 'mov' | 'matroska' | 'wav' | 'ogg' | 'mp3';

const QUICKTIME_TOP_ATOMS = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/** Detects the container from the first bytes. Value doubles as the forced ffmpeg demuxer name. */
export function sniffContainer(head: Buffer): ContainerFormat | null {
  if (head.length < 12) return null;
  if (QUICKTIME_TOP_ATOMS.has(head.toString('latin1', 4, 8))) return 'mov';
  if (head.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') {
    return 'wav';
  }
  if (head.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (head.toString('latin1', 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) {
    return 'mp3';
  }
  return null;
}

// ---------------------------------------------------------------------------
// ffmpeg / ffprobe wrappers
// ---------------------------------------------------------------------------

function ffmpegBin(): string {
  loadServerEnv();
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

function ffprobeBin(): string {
  loadServerEnv();
  const explicit = process.env.FFPROBE_PATH?.trim();
  if (explicit) return explicit;
  const ff = process.env.FFMPEG_PATH?.trim();
  if (ff && path.basename(ff).toLowerCase().startsWith('ffmpeg')) {
    return path.join(path.dirname(ff), path.basename(ff).replace(/^ffmpeg/i, 'ffprobe'));
  }
  return 'ffprobe';
}

function runTool(
  bin: string,
  args: string[],
  opts: { timeoutMs: number; maxBuffer?: number },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        timeout: opts.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: String(stdout), stderr: String(stderr) });
          return;
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        if (e.code === 'ENOENT' || e.code === 'EACCES') {
          reject(new MediaToolError('FFMPEG_MISSING', 'ffmpeg/ffprobe not found on this machine'));
        } else if (e.killed) {
          reject(new MediaToolError('MEDIA_TIMEOUT', 'ffmpeg timed out'));
        } else {
          const tail = String(stderr).trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 300);
          reject(new MediaToolError('MEDIA_UNREADABLE', `ffmpeg failed: ${tail || e.message}`));
        }
      },
    );
  });
}

const availability = new Map<string, { at: number; ok: boolean }>();

/** True when both ffmpeg and ffprobe can be started. Result cached for 60 s per binary path. */
export async function isFfmpegAvailable(): Promise<boolean> {
  const key = `${ffmpegBin()}|${ffprobeBin()}`;
  const hit = availability.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  let ok = true;
  try {
    await Promise.all([
      runTool(ffmpegBin(), ['-hide_banner', '-version'], { timeoutMs: 5000 }),
      runTool(ffprobeBin(), ['-hide_banner', '-version'], { timeoutMs: 5000 }),
    ]);
  } catch {
    ok = false;
  }
  availability.set(key, { at: Date.now(), ok });
  return ok;
}

/** Runs `fn` with a private temp directory that is removed afterwards — also on errors. */
export async function withTempDir<T>(
  fn: (dir: string) => Promise<T>,
  tmpRoot = os.tmpdir(),
): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(tmpRoot, 'aphan-media-'));
  try {
    return await fn(dir);
  } finally {
    await fs.promises
      .rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
      .catch(() => {});
  }
}

const COMMON_INPUT_ARGS = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];

export type MediaProbe = {
  durationSeconds: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  width: number | null;
  height: number | null;
};

/** Reads stream layout + duration (duration is null for e.g. browser-recorded WebM). */
export async function probeMedia(filePath: string, format: ContainerFormat): Promise<MediaProbe> {
  const { stdout } = await runTool(
    ffprobeBin(),
    [
      '-v',
      'error',
      '-f',
      format,
      '-show_entries',
      'format=duration:stream=codec_type,width,height',
      '-of',
      'json',
      filePath,
    ],
    { timeoutMs: 15_000 },
  );
  let parsed: {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new MediaToolError('MEDIA_UNREADABLE', 'ffprobe returned no stream info');
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  const duration = Number(parsed.format?.duration);
  return {
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    hasVideo: Boolean(video),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    width: video?.width ?? null,
    height: video?.height ?? null,
  };
}

/** Sample format every speech path uses: 24 kHz mono 16-bit PCM WAV (Gradium's native rate). */
export const SPEECH_WAV_SAMPLE_RATE = 24000;

/** Decodes the first audio stream of a file into 24 kHz mono 16-bit WAV (at most `maxSeconds`). */
export async function extractSpeechWav(params: {
  inputPath: string;
  format: ContainerFormat;
  outputPath: string;
  maxSeconds: number;
}): Promise<Buffer> {
  await runTool(
    ffmpegBin(),
    [
      ...COMMON_INPUT_ARGS,
      '-t',
      String(params.maxSeconds),
      '-f',
      params.format,
      '-i',
      params.inputPath,
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-ac',
      '1',
      '-ar',
      String(SPEECH_WAV_SAMPLE_RATE),
      '-c:a',
      'pcm_s16le',
      '-f',
      'wav',
      params.outputPath,
    ],
    { timeoutMs: 60_000 },
  );
  return fs.promises.readFile(params.outputPath);
}

/** Convenience for in-memory audio (voice notes): temp file in, WAV buffer out, temp dir removed. */
export async function normalizeAudioToSpeechWav(
  audio: Buffer,
  format: ContainerFormat,
  maxSeconds: number,
): Promise<Buffer> {
  return withTempDir(async (dir) => {
    const inputPath = path.join(dir, 'input.bin');
    await fs.promises.writeFile(inputPath, audio);
    return extractSpeechWav({
      inputPath,
      format,
      outputPath: path.join(dir, 'speech.wav'),
      maxSeconds,
    });
  });
}

export const GRAY_FRAME = { width: 160, height: 90 };
/** Mean absolute luma difference below which two stills count as the same picture. */
const DUPLICATE_FRAME_DIFF = 2.5;

export type CandidateFrame = {
  index: number;
  atSeconds: number;
  jpegPath: string;
  /** Variance of the Laplacian on a 160×90 grayscale thumbnail (higher = sharper). */
  sharpness: number;
  /** Mean luma 0..255. */
  brightness: number;
  /** 160×90 grayscale thumbnail, used to skip near-identical stills. */
  gray?: Uint8Array;
};

/** Mean absolute luma difference of two equally sized thumbnails (0 = identical). */
export function grayDifference(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 255;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] > b[i] ? a[i] - b[i] : b[i] - a[i];
  return sum / n;
}

/** Laplacian variance + mean brightness of one raw 8-bit grayscale frame. */
export function scoreGrayFrame(
  gray: Uint8Array,
  width: number,
  height: number,
): { sharpness: number; brightness: number } {
  let sum = 0;
  for (let i = 0; i < gray.length; i++) sum += gray[i];
  let lapSum = 0;
  let lapSquares = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      lapSum += lap;
      lapSquares += lap * lap;
      n++;
    }
  }
  const mean = n > 0 ? lapSum / n : 0;
  return {
    sharpness: n > 0 ? Math.round((lapSquares / n - mean * mean) * 10) / 10 : 0,
    brightness: gray.length > 0 ? Math.round(sum / gray.length) : 0,
  };
}

/**
 * One decode pass: writes candidate stills (JPEG, max. 1280 px wide) at `candidateFps` plus tiny
 * grayscale thumbnails that are scored for sharpness in JS.
 */
export async function extractCandidateFrames(params: {
  inputPath: string;
  format: ContainerFormat;
  dir: string;
  candidateFps: number;
  maxSeconds: number;
}): Promise<CandidateFrame[]> {
  const grayPath = path.join(params.dir, 'gray.raw');
  const filter =
    `[0:v:0]fps=${params.candidateFps},split=2[full][small];` +
    `[full]scale='min(1280,iw)':-2[jpg];` +
    `[small]scale=${GRAY_FRAME.width}:${GRAY_FRAME.height},format=gray[gray]`;
  await runTool(
    ffmpegBin(),
    [
      ...COMMON_INPUT_ARGS,
      '-t',
      String(params.maxSeconds),
      '-f',
      params.format,
      '-i',
      params.inputPath,
      '-filter_complex',
      filter,
      '-map',
      '[jpg]',
      '-q:v',
      '4',
      '-f',
      'image2',
      path.join(params.dir, 'cand_%04d.jpg'),
      '-map',
      '[gray]',
      '-f',
      'rawvideo',
      grayPath,
    ],
    { timeoutMs: 90_000 },
  );

  const gray = await fs.promises.readFile(grayPath);
  const frameBytes = GRAY_FRAME.width * GRAY_FRAME.height;
  const count = Math.floor(gray.length / frameBytes);
  const frames: CandidateFrame[] = [];
  for (let i = 0; i < count; i++) {
    const jpegPath = path.join(params.dir, `cand_${String(i + 1).padStart(4, '0')}.jpg`);
    if (!fs.existsSync(jpegPath)) break;
    const thumb = gray.subarray(i * frameBytes, (i + 1) * frameBytes);
    frames.push({
      index: i,
      atSeconds: Math.round((i / params.candidateFps) * 10) / 10,
      jpegPath,
      ...scoreGrayFrame(thumb, GRAY_FRAME.width, GRAY_FRAME.height),
      gray: thumb,
    });
  }
  return frames;
}

/**
 * Picks up to `maxFrames` stills: the clip is cut into equal time windows (about one per
 * `secondsPerFrame`), and the sharpest candidate of every window wins. Nearly black frames only
 * win when the whole window is black. A still that looks the same as an already picked one
 * (camera not moved) is skipped, so the analysis is not paid twice for the same picture.
 */
export function selectSharpestFrames(
  candidates: CandidateFrame[],
  candidateFps: number,
  opts: { maxFrames: number; secondsPerFrame: number },
): CandidateFrame[] {
  if (candidates.length === 0) return [];
  const duration = candidates.length / candidateFps;
  const windows = Math.max(
    1,
    Math.min(opts.maxFrames, candidates.length, Math.ceil(duration / opts.secondsPerFrame)),
  );
  const picked: CandidateFrame[] = [];
  for (let w = 0; w < windows; w++) {
    const from = Math.floor((w * candidates.length) / windows);
    const to = Math.max(from + 1, Math.floor(((w + 1) * candidates.length) / windows));
    const ranked = candidates
      .slice(from, to)
      .map((c) => ({ c, score: c.brightness < 15 ? c.sharpness * 0.05 : c.sharpness }))
      .sort((a, b) => b.score - a.score);
    const fresh = ranked.find(
      ({ c }) =>
        !picked.some(
          (p) => c.gray && p.gray && grayDifference(c.gray, p.gray) < DUPLICATE_FRAME_DIFF,
        ),
    );
    if (fresh) picked.push(fresh.c);
  }
  return picked;
}

export type QuarterTurn = 0 | 90 | 180 | 270;

/**
 * The same photo in four quarter turns (clockwise), small JPEGs for an orientation question.
 * One ffmpeg run; throws a MediaToolError when ffmpeg is missing or the image is unreadable.
 */
export async function quarterTurnJpegs(
  jpeg: Buffer,
  maxSide = 448,
): Promise<Record<QuarterTurn, Buffer>> {
  return withTempDir(async (dir) => {
    const input = path.join(dir, 'in.jpg');
    await fs.promises.writeFile(input, jpeg);
    const out = (turn: QuarterTurn) => path.join(dir, `r${turn}.jpg`);
    await runTool(
      ffmpegBin(),
      [
        ...COMMON_INPUT_ARGS,
        '-i',
        input,
        '-filter_complex',
        `[0:v]scale=${maxSide}:${maxSide}:force_original_aspect_ratio=decrease,split=4[a][b][c][d];` +
          '[b]transpose=1[b1];[c]transpose=1,transpose=1[c1];[d]transpose=2[d1]',
        ...['-map', '[a]', '-q:v', '5', out(0)],
        ...['-map', '[b1]', '-q:v', '5', out(90)],
        ...['-map', '[c1]', '-q:v', '5', out(180)],
        ...['-map', '[d1]', '-q:v', '5', out(270)],
      ],
      { timeoutMs: 5000 },
    );
    const [r0, r90, r180, r270] = await Promise.all(
      ([0, 90, 180, 270] as const).map((t) => fs.promises.readFile(out(t))),
    );
    return { 0: r0, 90: r90, 180: r180, 270: r270 };
  });
}

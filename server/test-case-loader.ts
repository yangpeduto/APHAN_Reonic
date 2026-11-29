import fs from 'node:fs';
import path from 'node:path';
import type { Status } from '../src/domain.ts';
import type { SyntheticBenchmarkCase } from '../src/pipeline/fixtures.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { formatSeconds } from './reonic-loader.ts';
import {
  isContainedRegularFile,
  openRegularFileSafe,
  readRegularFileSafe,
  readRegularFileSafeAsync,
} from './safe-cache.ts';

const MIN_JPEG_LONG_EDGE = 640;
const MIN_JPEG_SHORT_EDGE = 480;
const MIN_JPEG_SCAN_BYTES_PER_PIXEL = 0.01;
const MIN_JPEG_SCAN_BYTES_FLOOR = 512;

/**
 * Validates JPEG structure (SOI + valid SOF0..SOF3 dimensions >= 640x480 + valid SOS header +
 * sufficient entropy-coded scan data relative to pixel count + EOI) and computes physical
 * bits-per-pixel sharpness strictly from the entropy-coded scan bytes (ignoring EXIF/COM padding).
 * Rejects non-images, 1x1 stubs, and headers with empty/minimal scan payloads.
 */
export function inspectJpegBuffer(buf: Buffer): {
  decodable: boolean;
  width: number;
  height: number;
  scanBytes: number;
  sharpness: number;
  brightness: number;
} {
  let width = 0;
  let height = 0;
  let hasSos = false;
  let hasEoi = false;
  let scanBytes = 0;

  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 2 <= buf.length) {
      if (buf[offset] !== 0xff) {
        break;
      }
      // Skip fill 0xFF bytes before marker code
      while (offset + 1 < buf.length && buf[offset + 1] === 0xff) {
        offset++;
      }
      if (offset + 1 >= buf.length) break;
      const marker = buf[offset + 1];

      // EOI
      if (marker === 0xd9) {
        hasEoi = true;
        break;
      }
      // Standalone markers without length payload (TEM=0x01, RST0..RST7=0xD0..0xD7, SOI=0xD8)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      if (offset + 4 > buf.length) break;
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buf.length) break;

      // SOS (Start of Scan): validate header, then walk entropy-coded scan data until next real marker
      if (marker === 0xda) {
        if (segLen < 6) break;
        const numScanComponents = buf[offset + 4];
        if (numScanComponents < 1 || segLen !== 6 + 2 * numScanComponents) break;
        hasSos = true;
        let i = offset + 2 + segLen;
        let nextMarkerOffset = -1;
        while (i < buf.length) {
          if (buf[i] === 0xff) {
            let j = i + 1;
            while (j < buf.length && buf[j] === 0xff) j++;
            if (j >= buf.length) break;
            const m = buf[j];
            if (m === 0x00) {
              // Byte-stuffed 0xFF data byte inside entropy-coded stream
              scanBytes += 1;
              i = j + 1;
              continue;
            }
            if (m >= 0xd0 && m <= 0xd7) {
              // Restart marker inside entropy-coded stream
              i = j + 1;
              continue;
            }
            nextMarkerOffset = j - 1;
            break;
          }
          scanBytes += 1;
          i++;
        }
        if (nextMarkerOffset === -1) break;
        offset = nextMarkerOffset;
        continue;
      }

      // SOF0 (baseline), SOF1 (extended), SOF2 (progressive), SOF3 (lossless)
      if (
        (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) &&
        segLen >= 8
      ) {
        const precision = buf[offset + 4];
        const h = buf.readUInt16BE(offset + 5);
        const w = buf.readUInt16BE(offset + 7);
        const numComponents = buf[offset + 9];
        if (
          (precision === 8 || precision === 12 || precision === 16) &&
          numComponents >= 1 &&
          segLen >= 8 + 3 * numComponents &&
          w > 0 &&
          h > 0
        ) {
          height = h;
          width = w;
        }
      }
      offset += 2 + segLen;
    }
  }

  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  const meetsMinResolution = longEdge >= MIN_JPEG_LONG_EDGE && shortEdge >= MIN_JPEG_SHORT_EDGE;
  const pixels = width * height;
  const minScanBytes = Math.max(
    MIN_JPEG_SCAN_BYTES_FLOOR,
    Math.floor(pixels * MIN_JPEG_SCAN_BYTES_PER_PIXEL),
  );
  const decodable = meetsMinResolution && hasSos && hasEoi && scanBytes >= minScanBytes;

  if (decodable) {
    const bpp = (scanBytes * 8) / pixels;
    const sharpness = Math.max(8, Math.min(98, Math.round(bpp * 68)));
    return { decodable: true, width, height, scanBytes, sharpness, brightness: 115 };
  }

  return { decodable: false, width, height, scanBytes, sharpness: 0, brightness: 0 };
}

/**
 * Pure-JS JPEG SOF0/SOF2 parser: extracts image dimensions directly from JPEG header bytes
 * and computes physical bits-per-pixel (`bpp = (bytes * 8) / (width * height)`).
 * Heavily blurred photos lack high-frequency DCT coefficients and compress below 0.45 bpp,
 * allowing deterministic physical blur detection without native image libs or filename inspection!
 */
export function estimateJpegQualityFromBuffer(buf: Buffer): {
  sharpness: number;
  brightness: number;
} {
  const info = inspectJpegBuffer(buf);
  if (info.decodable) {
    return { sharpness: info.sharpness, brightness: info.brightness };
  }
  return { sharpness: 0, brightness: 0 };
}

function isRealDirectory(p: string): boolean {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

type RawExpectedFile = {
  caseId: string;
  title: string;
  checklistType?: string;
  items: Record<
    string,
    {
      id: string;
      title?: string;
      type?: string;
      value: string | string[] | null;
      status: Status;
    }
  >;
  flags?: {
    level: string;
    code: string;
    text: string;
  }[];
};

/**
 * Untainted server-side discovery of `TC-01..TC-05` under `data/test-cases/`.
 * Never passes user-controlled strings into `fs.*` (Aikido SAST safe).
 */
export function listGroundTruthCaseDirs(rootDir = process.cwd()): string[] {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  if (!isRealDirectory(baseDir)) return [];
  return fs
    .readdirSync(baseDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^TC-\d{2}-[a-z0-9-]+$/i.test(d.name))
    .map((d) => d.name)
    .sort();
}

function mimeFromImageExt(fileName: string): 'image/jpeg' | 'image/png' | 'image/webp' {
  const ext = path.extname(fileName).toLowerCase();
  return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
}

export function resolveSafeTestCasePhotoPath(
  requestedCaseId: string,
  requestedFile: string,
  rootDir = process.cwd(),
): string | null {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const validCaseDir = listGroundTruthCaseDirs(rootDir).find(
    (dir) =>
      dir === requestedCaseId || dir.toLowerCase().startsWith(`${requestedCaseId.toLowerCase()}-`),
  );
  if (!validCaseDir) return null;

  const photosDir = path.resolve(baseDir, validCaseDir, 'photos');
  if (!photosDir.startsWith(baseDir + path.sep) || !isRealDirectory(photosDir)) return null;

  const availableFiles = fs
    .readdirSync(photosDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'));
  const targetName = path.basename(requestedFile);
  const diskFile = availableFiles.find((f) => f === targetName);
  if (!diskFile) return null;

  const full = path.resolve(photosDir, diskFile);
  if (!full.startsWith(photosDir + path.sep) || !isContainedRegularFile(full, baseDir)) return null;
  return full;
}

/**
 * Single-open TOCTOU-safe opener for test-case photos: resolves the untainted filename,
 * opens ONCE with `O_NOFOLLOW`, verifies `fstat(fd).isFile()` and realpath containment, and
 * returns `{ fd, size, mime }`. Callers must stream/read from `fd` without re-opening by path.
 */
export function openSafeTestCasePhoto(
  requestedCaseId: string,
  requestedFile: string,
  rootDir = process.cwd(),
): { fd: number; size: number; mime: 'image/jpeg' | 'image/png' | 'image/webp' } | null {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const validCaseDir = listGroundTruthCaseDirs(rootDir).find(
    (dir) =>
      dir === requestedCaseId || dir.toLowerCase().startsWith(`${requestedCaseId.toLowerCase()}-`),
  );
  if (!validCaseDir) return null;

  const photosDir = path.resolve(baseDir, validCaseDir, 'photos');
  if (!photosDir.startsWith(baseDir + path.sep) || !isRealDirectory(photosDir)) return null;

  const availableFiles = fs
    .readdirSync(photosDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'));
  const targetName = path.basename(requestedFile);
  const diskFile = availableFiles.find((f) => f === targetName);
  if (!diskFile) return null;

  const full = path.resolve(photosDir, diskFile);
  if (!full.startsWith(photosDir + path.sep)) return null;
  const opened = openRegularFileSafe(full, baseDir);
  if (!opened) return null;
  return { ...opened, mime: mimeFromImageExt(diskFile) };
}

export type GroundTruthTestCasePhotoMeta = {
  id: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  sizeBytes: number;
  estimatedBase64Chars: number;
};

export type GroundTruthTestCaseMeta = {
  id: string;
  dirName: string;
  title: string;
  schemaId: string;
  photoFiles: GroundTruthTestCasePhotoMeta[];
  transcript: InputTranscriptSegment[];
  expectedFlags: string[];
};

const loadedCasesCache = new Map<string, { signature: string; cases: SyntheticBenchmarkCase[] }>();
const loadedMetaCache = new Map<string, { signature: string; cases: GroundTruthTestCaseMeta[] }>();

function mtimeOf(p: string): number {
  try {
    return fs.lstatSync(p).mtimeMs;
  } catch {
    return -1;
  }
}

function buildCasesSignature(baseDir: string, dirs: string[]): string {
  return dirs
    .map((d) => {
      const caseDir = path.resolve(baseDir, d);
      return [
        d,
        mtimeOf(caseDir),
        mtimeOf(path.resolve(caseDir, 'expected.json')),
        mtimeOf(path.resolve(caseDir, 'transcript.json')),
        mtimeOf(path.resolve(caseDir, 'photos')),
      ].join(':');
    })
    .join('|');
}

/**
 * Lightweight metadata-only listing of ground-truth test cases: reads ONLY `expected.json`,
 * `transcript.json`, and photo file sizes via `lstat` (ZERO photo bytes read or base64-encoded).
 * Used by `GET /api/test-cases` and by `POST /api/analyze` to enforce media budgets BEFORE
 * loading any photo bytes from disk.
 */
export function listGroundTruthTestCaseMetadata(
  rootDir = process.cwd(),
  schemaId = 'reonic-official-h360-offer',
): GroundTruthTestCaseMeta[] {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const dirs = listGroundTruthCaseDirs(rootDir);
  const signature = buildCasesSignature(baseDir, dirs);
  const cacheKey = `${baseDir}|${schemaId}`;
  const hit = loadedMetaCache.get(cacheKey);
  if (hit && hit.signature === signature) return hit.cases;

  const out: GroundTruthTestCaseMeta[] = [];
  for (const dirName of dirs) {
    const caseDir = path.resolve(baseDir, dirName);
    if (!caseDir.startsWith(baseDir + path.sep)) continue;

    const expectedPath = path.resolve(caseDir, 'expected.json');
    const transcriptPath = path.resolve(caseDir, 'transcript.json');
    const photosDir = path.resolve(caseDir, 'photos');

    const expectedBuf = readRegularFileSafe(expectedPath, baseDir);
    const transcriptBuf = readRegularFileSafe(transcriptPath, baseDir);
    if (!expectedBuf || !transcriptBuf) continue;

    const rawExpected = JSON.parse(expectedBuf.toString('utf8')) as RawExpectedFile;
    const rawTranscript = JSON.parse(transcriptBuf.toString('utf8')) as {
      meetingName?: string;
      segments?: { timeSeconds: number; speaker: string; text: string }[];
    };

    const transcript: InputTranscriptSegment[] = (rawTranscript.segments ?? []).map((seg, idx) => ({
      id: `seg-${idx}`,
      speaker: seg.speaker === 'Speaker 1' ? 'consultant' : 'homeowner',
      startSeconds: Number(seg.timeSeconds ?? 0),
      timestamp: formatSeconds(Number(seg.timeSeconds ?? 0)),
      text: String(seg.text ?? ''),
    }));

    const photoFiles: GroundTruthTestCasePhotoMeta[] = [];
    if (isRealDirectory(photosDir)) {
      const files = fs
        .readdirSync(photosDir)
        .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'))
        .sort();
      for (const f of files) {
        const full = path.resolve(photosDir, f);
        if (!full.startsWith(photosDir + path.sep) || !isContainedRegularFile(full, baseDir)) {
          continue;
        }
        try {
          const st = fs.lstatSync(full);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          photoFiles.push({
            id: f.replace(/\.[^.]+$/, ''),
            fileName: f,
            mimeType: mimeFromImageExt(f),
            sizeBytes: st.size,
            estimatedBase64Chars: Math.ceil(st.size / 3) * 4,
          });
        } catch {
          continue;
        }
      }
    }

    out.push({
      id: rawExpected.caseId || dirName,
      dirName,
      title: rawExpected.title || dirName,
      schemaId,
      photoFiles,
      transcript,
      expectedFlags: (rawExpected.flags ?? []).map((fl) => fl.code),
    });
  }

  loadedMetaCache.set(cacheKey, { signature, cases: out });
  return out;
}

export function findGroundTruthTestCaseMetadata(
  requestedCaseId: string,
  rootDir = process.cwd(),
  schemaId = 'reonic-official-h360-offer',
): GroundTruthTestCaseMeta | undefined {
  const lower = requestedCaseId.toLowerCase();
  return listGroundTruthTestCaseMetadata(rootDir, schemaId).find(
    (c) =>
      c.id === requestedCaseId ||
      c.dirName === requestedCaseId ||
      c.id.toLowerCase().startsWith(`${lower}-`) ||
      c.dirName.toLowerCase().startsWith(`${lower}-`),
  );
}

/**
 * Asynchronously reads and base64-encodes ONLY the photos of one selected test case (never bulk-loads
 * other cases and never blocks the event loop with synchronous photo reads in the request path).
 */
export async function loadTestCasePhotosByDirAsync(
  requestedDirName: string,
  rootDir = process.cwd(),
): Promise<InputPhoto[]> {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const validDir = listGroundTruthCaseDirs(rootDir).find((d) => d === requestedDirName);
  if (!validDir) return [];
  const photosDir = path.resolve(baseDir, validDir, 'photos');
  if (!photosDir.startsWith(baseDir + path.sep) || !isRealDirectory(photosDir)) return [];

  const entries = (await fs.promises.readdir(photosDir))
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'))
    .sort();
  const out: InputPhoto[] = [];
  for (const f of entries) {
    const full = path.resolve(photosDir, f);
    if (!full.startsWith(photosDir + path.sep)) continue;
    const buf = await readRegularFileSafeAsync(full, baseDir);
    if (!buf) continue;
    const mimeType = mimeFromImageExt(f);
    out.push({
      id: f.replace(/\.[^.]+$/, ''),
      fileName: f,
      mimeType,
      base64Data: buf.toString('base64'),
      quality: mimeType === 'image/jpeg' ? estimateJpegQualityFromBuffer(buf) : undefined,
    });
  }
  return out;
}

/**
 * Cached full view of all ground-truth cases (with base64 photos) for benchmark evaluation runs.
 * HTTP request handlers use `listGroundTruthTestCaseMetadata()` + `loadTestCasePhotosByDirAsync()`
 * instead so photo bytes are never loaded before budget checks.
 */
export function loadGroundTruthTestCases(
  rootDir = process.cwd(),
  schemaId = 'reonic-official-h360-offer',
): SyntheticBenchmarkCase[] {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const dirs = listGroundTruthCaseDirs(rootDir);
  const signature = buildCasesSignature(baseDir, dirs);
  const cacheKey = `${baseDir}|${schemaId}`;
  const hit = loadedCasesCache.get(cacheKey);
  if (hit && hit.signature === signature) return hit.cases;
  const cases = readGroundTruthTestCases(baseDir, dirs, schemaId);
  loadedCasesCache.set(cacheKey, { signature, cases });
  return cases;
}

function readGroundTruthTestCases(
  baseDir: string,
  dirs: string[],
  schemaId: string,
): SyntheticBenchmarkCase[] {
  const out: SyntheticBenchmarkCase[] = [];

  for (const dirName of dirs) {
    const caseDir = path.resolve(baseDir, dirName);
    if (!caseDir.startsWith(baseDir + path.sep)) continue;

    const expectedPath = path.resolve(caseDir, 'expected.json');
    const transcriptPath = path.resolve(caseDir, 'transcript.json');
    const photosDir = path.resolve(caseDir, 'photos');

    const expectedBuf = readRegularFileSafe(expectedPath, baseDir);
    const transcriptBuf = readRegularFileSafe(transcriptPath, baseDir);
    if (!expectedBuf || !transcriptBuf) {
      continue;
    }

    const rawExpected = JSON.parse(expectedBuf.toString('utf8')) as RawExpectedFile;
    const rawTranscript = JSON.parse(transcriptBuf.toString('utf8')) as {
      meetingName?: string;
      segments?: { timeSeconds: number; speaker: string; text: string }[];
    };

    const transcript: InputTranscriptSegment[] = (rawTranscript.segments ?? []).map((seg, idx) => ({
      id: `seg-${idx}`,
      speaker: seg.speaker === 'Speaker 1' ? 'consultant' : 'homeowner',
      startSeconds: Number(seg.timeSeconds ?? 0),
      timestamp: formatSeconds(Number(seg.timeSeconds ?? 0)),
      text: String(seg.text ?? ''),
    }));

    const photos: InputPhoto[] = [];
    if (isRealDirectory(photosDir)) {
      const photoFiles = fs
        .readdirSync(photosDir)
        .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'))
        .sort();
      for (const f of photoFiles) {
        const full = path.resolve(photosDir, f);
        if (!full.startsWith(photosDir + path.sep)) continue;
        const buf = readRegularFileSafe(full, baseDir);
        if (!buf) continue;
        const ext = path.extname(f).toLowerCase();
        const mimeType =
          ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        photos.push({
          id: f.replace(/\.[^.]+$/, ''),
          fileName: f,
          mimeType,
          base64Data: buf.toString('base64'),
          quality: mimeType === 'image/jpeg' ? estimateJpegQualityFromBuffer(buf) : undefined,
        });
      }
    }

    const expected: SyntheticBenchmarkCase['expected'] = {};
    for (const [fieldId, exp] of Object.entries(rawExpected.items ?? {})) {
      const normalizedVal =
        exp.value === null || exp.value === ''
          ? []
          : Array.isArray(exp.value)
            ? exp.value
            : [String(exp.value)];
      expected[fieldId] = {
        status: exp.status,
        value: normalizedVal,
        title: exp.title,
      };
    }

    out.push({
      id: rawExpected.caseId || dirName,
      title: rawExpected.title || dirName,
      schemaId,
      photos,
      transcript,
      expected,
      expectedFlags: (rawExpected.flags ?? []).map((fl) => fl.code),
    });
  }

  return out;
}

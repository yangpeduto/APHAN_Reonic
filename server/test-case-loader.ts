import fs from 'node:fs';
import path from 'node:path';
import type { Status } from '../src/domain.ts';
import type { SyntheticBenchmarkCase } from '../src/pipeline/fixtures.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { formatSeconds } from './reonic-loader.ts';
import { isContainedRegularFile, readRegularFileSafe } from './safe-cache.ts';

/**
 * Validates JPEG structure (SOI + valid SOF0..SOF3 dimensions + SOS + EOI) and computes
 * physical bits-per-pixel sharpness. Rejects non-images that merely spoof the 3-byte FF D8 FF header.
 */
export function inspectJpegBuffer(buf: Buffer): {
  decodable: boolean;
  width: number;
  height: number;
  sharpness: number;
  brightness: number;
} {
  let width = 0;
  let height = 0;
  let hasSos = false;
  let hasEoi = false;

  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd9) {
        hasEoi = true;
        break;
      }
      if (marker === 0xda) {
        hasSos = true;
        // Scan remainder for EOI (FF D9)
        for (let i = offset + 2; i + 1 < buf.length; i++) {
          if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
            hasEoi = true;
            break;
          }
        }
        break;
      }
      if (offset + 4 > buf.length) break;
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buf.length) break;

      // SOF0 (baseline), SOF1 (extended), SOF2 (progressive), SOF3 (lossless)
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) && segLen >= 7) {
        height = buf.readUInt16BE(offset + 5);
        width = buf.readUInt16BE(offset + 7);
      }
      offset += 2 + segLen;
    }
  }

  const decodable = width > 0 && height > 0 && hasSos && hasEoi;
  if (decodable) {
    const bpp = (buf.length * 8) / (width * height);
    const sharpness = Math.max(8, Math.min(98, Math.round(bpp * 68)));
    return { decodable: true, width, height, sharpness, brightness: 115 };
  }

  return { decodable: false, width: 0, height: 0, sharpness: 0, brightness: 0 };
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

const loadedCasesCache = new Map<string, { signature: string; cases: SyntheticBenchmarkCase[] }>();

function mtimeOf(p: string): number {
  try {
    return fs.lstatSync(p).mtimeMs;
  } catch {
    return -1;
  }
}

/**
 * Cached view of the ground-truth cases: the 46 photos are read and base64-encoded once and
 * reused until a case directory, its JSON files or its photo folder change on disk. Keeps
 * `GET /api/test-cases` from blocking the event loop with synchronous file reads per request.
 */
export function loadGroundTruthTestCases(
  rootDir = process.cwd(),
  schemaId = 'reonic-official-h360-offer',
): SyntheticBenchmarkCase[] {
  const baseDir = path.resolve(rootDir, 'data', 'test-cases');
  const dirs = listGroundTruthCaseDirs(rootDir);
  const signature = dirs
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

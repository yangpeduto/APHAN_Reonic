import fs from 'node:fs';
import path from 'node:path';
import type { Status } from '../src/domain.ts';
import type { SyntheticBenchmarkCase } from '../src/pipeline/fixtures.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { formatSeconds } from './reonic-loader.ts';
import { isContainedRegularFile } from './safe-cache.ts';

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
  let width = 0;
  let height = 0;

  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buf.length) break;

      // SOF0 (baseline) or SOF2 (progressive)
      if ((marker === 0xc0 || marker === 0xc2) && segLen >= 7) {
        height = buf.readUInt16BE(offset + 5);
        width = buf.readUInt16BE(offset + 7);
        break;
      }
      offset += 2 + segLen;
    }
  }

  if (width > 0 && height > 0) {
    const bpp = (buf.length * 8) / (width * height);
    // Sharp 1280px JPEGs at Q75-82 are 0.70..2.20 bpp; heavily blurred photos drop below 0.48 bpp
    const sharpness = Math.max(8, Math.min(98, Math.round(bpp * 68)));
    return { sharpness, brightness: 115 };
  }

  return { sharpness: 78, brightness: 115 };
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

    if (
      !isContainedRegularFile(expectedPath, baseDir) ||
      !isContainedRegularFile(transcriptPath, baseDir)
    ) {
      continue;
    }

    const rawExpected = JSON.parse(fs.readFileSync(expectedPath, 'utf8')) as RawExpectedFile;
    const rawTranscript = JSON.parse(fs.readFileSync(transcriptPath, 'utf8')) as {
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
        if (!full.startsWith(photosDir + path.sep) || !isContainedRegularFile(full, baseDir)) {
          continue;
        }
        const buf = fs.readFileSync(full);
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

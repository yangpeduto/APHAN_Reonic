import fs from 'node:fs';
import path from 'node:path';
import type { OfficialChecklist } from '../src/pipeline/reonic-checklist.types.ts';
import { getBuiltInSchemas, getSchemaById } from '../src/pipeline/schema.ts';
import {
  isContainedRegularFile,
  openRegularFileSafe,
  readRegularFileSafe,
  readRegularFileSafeAsync,
} from './safe-cache.ts';
import type {
  ChecklistBlockSchema,
  ChecklistItemSchema,
  ChecklistSchema,
  ChecklistSegmentSchema,
  InputPhoto,
  InputTranscriptSegment,
} from '../src/pipeline/types.ts';

/**
 * Converts Reonic's official `checklist.example.en.json` (`checklist.types.ts` contract)
 * into our universal `ChecklistSchema`, preserving exact official UUIDs on every item
 * (including `Image` items with `optionParts`) + `conditionalAction`!
 */
export function convertOfficialReonicChecklist(
  raw: OfficialChecklist,
  id = 'reonic-official-h360-offer',
): ChecklistSchema {
  const blocks: ChecklistBlockSchema[] = raw.blocks.map((block, bIdx) => {
    const segments: ChecklistSegmentSchema[] = block.segments.map((seg, sIdx) => {
      const items: ChecklistItemSchema[] = [];

      for (const item of seg.items) {
        if (
          item.type === 'Title' ||
          item.type === 'Description' ||
          item.type === 'PlannedLayout' ||
          item.type === 'Datasheets' ||
          item.type === 'ComponentList' ||
          item.type === 'CircuitPlan'
        ) {
          items.push({
            id: item.id,
            label: item.title || 'Section',
            type: 'Title',
            hint: item.description || undefined,
            conditionalAction: item.conditionalAction,
          });
          continue;
        }

        if (item.type === 'Radio') {
          items.push({
            id: item.id,
            label: item.title || item.id,
            type: 'Radio',
            options: item.parts.map((p) => p.text).filter(Boolean),
            optionParts: item.parts.map((p) => ({ id: p.id, text: p.text })),
            required: Boolean(item.required),
            hint: item.description || undefined,
            conditionalAction: item.conditionalAction,
          });
          continue;
        }

        if (item.type === 'Checkbox') {
          items.push({
            id: item.id,
            label: item.title || item.id,
            type: 'Checkbox',
            options: item.parts.map((p) => p.text).filter(Boolean),
            optionParts: item.parts.map((p) => ({
              id: p.id,
              text: p.text,
              required: p.required,
            })),
            required: item.parts.some((p) => p.required),
            hint: item.description || undefined,
            conditionalAction: item.conditionalAction,
          });
          continue;
        }

        if (item.type === 'Image') {
          const parts = item.parts ?? [];
          const partHint = parts
            .map((p) => p.title)
            .filter(Boolean)
            .join('; ');
          items.push({
            id: item.id,
            parentItemId: item.id,
            partId: parts[0]?.id,
            label: item.title || parts[0]?.title || item.id,
            type: 'Image',
            optionParts: parts.map((p) => ({
              id: p.id,
              text: p.title || p.id,
              required: Boolean(p.required),
            })),
            required: parts.some((p) => p.required),
            hint:
              [item.description, partHint ? `Parts: ${partHint}` : '']
                .filter(Boolean)
                .join(' — ') || undefined,
            conditionalAction: item.conditionalAction,
          });
          continue;
        }

        if (item.type === 'Freetext') {
          items.push({
            id: item.id,
            label: item.title || item.id,
            type: 'Freetext',
            required: Boolean(item.required),
            hint: item.description || undefined,
            conditionalAction: item.conditionalAction,
          });
          continue;
        }

        if (item.type === 'Signature') {
          items.push({
            id: item.id,
            label: item.title || 'Signature',
            type: 'Signature',
            required: Boolean(item.required),
            hint: item.description || undefined,
            conditionalAction: item.conditionalAction,
          });
        }
      }

      return {
        id: `seg-${bIdx}-${sIdx}`,
        title: seg.name,
        conditionalAction: seg.conditionalAction,
        items,
      };
    });

    return {
      id: `block-${bIdx}`,
      title: block.name,
      conditionalAction: block.conditionalAction,
      segments,
    };
  });

  return {
    id,
    name: raw.name || `Reonic Official Example (${raw.type})`,
    version: '2026.11',
    source: 'reonic-package',
    blocks,
  };
}

const OFFICIAL_CHECKLIST_CANDIDATES: readonly (readonly string[])[] = [
  ['data', 'reonic-challenge', 'checklist.example.en.json'],
  ['data', 'reonic-challenge', 'checklist', 'examples', 'checklist.example.en.json'],
  ['data', 'reonic-challenge', 'data_reonic_big_hack', 'checklist.example.en.json'],
];

const OFFICIAL_TRANSCRIPT_DIRS: readonly (readonly string[])[] = [
  ['data', 'reonic-challenge'],
  ['data', 'reonic-challenge', 'transcripts'],
  ['data', 'reonic-challenge', 'data_reonic_big_hack'],
];

const OFFICIAL_PHOTO_DIRS: readonly (readonly string[])[] = [
  ['data', 'reonic-challenge', 'images', 'Hackathon Images'],
  ['data', 'reonic-challenge', 'images'],
];

function resolveOfficialPhotoDir(rootDir: string): string | null {
  for (const segments of OFFICIAL_PHOTO_DIRS) {
    const dir = path.resolve(rootDir, ...segments);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const hasImages = fs
      .readdirSync(dir)
      .some((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('._') && !f.startsWith('.'));
    if (hasImages) return dir;
  }
  return null;
}

export function hasOfficialReonicSchema(schemas: ChecklistSchema[]): boolean {
  return schemas.some((s) => s.id === 'reonic-official-h360-offer');
}

export function loadAllServerSchemas(rootDir = process.cwd()): ChecklistSchema[] {
  const extra: ChecklistSchema[] = [];
  for (const segments of OFFICIAL_CHECKLIST_CANDIDATES) {
    const officialPath = path.resolve(rootDir, ...segments);
    if (!fs.existsSync(officialPath) || !fs.statSync(officialPath).isFile()) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(officialPath, 'utf8')) as OfficialChecklist;
      if (Array.isArray(raw.blocks)) {
        extra.push(convertOfficialReonicChecklist(raw));
        break;
      }
    } catch {
      // Ignore malformed file and try next layout
    }
  }
  return [...extra, ...getBuiltInSchemas()];
}

export function resolveServerSchema(schemaId?: string, rootDir = process.cwd()): ChecklistSchema {
  const all = loadAllServerSchemas(rootDir);
  if (!schemaId) return all[0];
  return all.find((s) => s.id === schemaId) ?? getSchemaById(schemaId, all);
}

export function formatSeconds(sec: number): string {
  const safe = Number.isFinite(sec) && sec >= 0 ? sec : 0;
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const ALLOWED_TRANSCRIPTS = new Map<string, string>([
  ['transcript-1.json', 'transcript-1.json'],
  ['transcript-2.json', 'transcript-2.json'],
  ['transcript-3.json', 'transcript-3.json'],
]);

export function loadOfficialReonicTranscript(
  fileName = 'transcript-1.json',
  rootDir = process.cwd(),
): { meetingName: string; segments: InputTranscriptSegment[] } | null {
  const canonicalName = ALLOWED_TRANSCRIPTS.get(fileName);
  if (!canonicalName) return null;
  let buf: Buffer | null = null;
  for (const segments of OFFICIAL_TRANSCRIPT_DIRS) {
    const baseDir = path.resolve(rootDir, ...segments);
    const candidate = path.resolve(baseDir, canonicalName);
    if (candidate.startsWith(baseDir + path.sep)) {
      const read = readRegularFileSafe(candidate, baseDir);
      if (read) {
        buf = read;
        break;
      }
    }
  }
  if (!buf) return null;
  const raw = JSON.parse(buf.toString('utf8')) as {
    meetingName?: string;
    segments?: { timeSeconds: number; speaker: string; text: string }[];
  };
  const segments: InputTranscriptSegment[] = (raw.segments ?? []).map((seg, idx) => ({
    id: `seg-${idx}`,
    speaker: seg.speaker === 'Speaker 1' ? 'consultant' : 'homeowner',
    startSeconds: Number(seg.timeSeconds ?? 0),
    timestamp: formatSeconds(Number(seg.timeSeconds ?? 0)),
    text: String(seg.text ?? ''),
  }));
  return {
    meetingName: raw.meetingName ?? canonicalName,
    segments,
  };
}

export function listOfficialReonicPhotos(rootDir = process.cwd()): string[] {
  const imgDir = resolveOfficialPhotoDir(rootDir);
  if (!imgDir) return [];
  return fs
    .readdirSync(imgDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('._') && !f.startsWith('.'))
    .sort();
}

export function resolveSafeOfficialReonicPhotoPath(
  fileName: string,
  rootDir = process.cwd(),
): string | null {
  const baseDir = resolveOfficialPhotoDir(rootDir);
  if (!baseDir) return null;
  const target = path.basename(fileName);
  const diskName = listOfficialReonicPhotos(rootDir).find((f) => f === target);
  if (!diskName) return null;
  const full = path.resolve(baseDir, diskName);
  if (!full.startsWith(baseDir + path.sep) || !isContainedRegularFile(full, baseDir)) return null;
  return full;
}

/**
 * Single-open TOCTOU-safe opener for official Reonic photos: opens ONCE with `O_NOFOLLOW`,
 * verifies `fstat(fd).isFile()` and realpath containment, and returns `{ fd, size, mime }`.
 */
export function openSafeOfficialReonicPhoto(
  fileName: string,
  rootDir = process.cwd(),
): { fd: number; size: number; mime: 'image/jpeg' | 'image/png' | 'image/webp' } | null {
  const baseDir = resolveOfficialPhotoDir(rootDir);
  if (!baseDir) return null;
  const target = path.basename(fileName);
  const diskName = listOfficialReonicPhotos(rootDir).find((f) => f === target);
  if (!diskName) return null;
  const full = path.resolve(baseDir, diskName);
  if (!full.startsWith(baseDir + path.sep)) return null;
  const opened = openRegularFileSafe(full, baseDir);
  if (!opened) return null;
  const ext = path.extname(diskName).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return { ...opened, mime };
}

/**
 * Pre-load budget check using `lstatSync` only (zero file bytes read into RAM).
 * Allows `/api/analyze` to enforce photo count and base64 byte caps BEFORE reading/encoding files.
 */
export function estimateOfficialReonicPhotoSubsetBudget(
  fileNames: string[],
  rootDir = process.cwd(),
): { count: number; estimatedBase64Chars: number; maxSingleBase64Chars: number } {
  const baseDir = resolveOfficialPhotoDir(rootDir);
  if (!baseDir) return { count: 0, estimatedBase64Chars: 0, maxSingleBase64Chars: 0 };
  const requested = new Set(fileNames.map((n) => path.basename(n)));
  const availableOnDisk = listOfficialReonicPhotos(rootDir);
  let count = 0;
  let estimatedBase64Chars = 0;
  let maxSingleBase64Chars = 0;
  for (const diskName of availableOnDisk) {
    if (!requested.has(diskName)) continue;
    const full = path.resolve(baseDir, diskName);
    if (!full.startsWith(baseDir + path.sep) || !isContainedRegularFile(full, baseDir)) continue;
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const singleChars = Math.ceil(st.size / 3) * 4;
      count += 1;
      estimatedBase64Chars += singleChars;
      if (singleChars > maxSingleBase64Chars) maxSingleBase64Chars = singleChars;
    } catch {
      continue;
    }
  }
  return { count, estimatedBase64Chars, maxSingleBase64Chars };
}

export function loadOfficialReonicPhotoSubset(
  fileNames: string[],
  rootDir = process.cwd(),
): InputPhoto[] {
  const baseDir = resolveOfficialPhotoDir(rootDir);
  if (!baseDir) return [];
  const requested = new Set(fileNames.map((n) => path.basename(n)));
  const availableOnDisk = listOfficialReonicPhotos(rootDir);
  const out: InputPhoto[] = [];
  for (const diskName of availableOnDisk) {
    if (!requested.has(diskName)) continue;
    const full = path.resolve(baseDir, diskName);
    if (!full.startsWith(baseDir + path.sep)) continue;
    const buf = readRegularFileSafe(full, baseDir);
    if (!buf) continue;
    const ext = path.extname(diskName).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    out.push({
      id: diskName.replace(/\.[^.]+$/, ''),
      fileName: diskName,
      mimeType,
      base64Data: buf.toString('base64'),
    });
  }
  return out;
}

export async function loadOfficialReonicPhotoSubsetAsync(
  fileNames: string[],
  rootDir = process.cwd(),
): Promise<InputPhoto[]> {
  const baseDir = resolveOfficialPhotoDir(rootDir);
  if (!baseDir) return [];
  const requested = new Set(fileNames.map((n) => path.basename(n)));
  const availableOnDisk = listOfficialReonicPhotos(rootDir);
  const out: InputPhoto[] = [];
  for (const diskName of availableOnDisk) {
    if (!requested.has(diskName)) continue;
    const full = path.resolve(baseDir, diskName);
    if (!full.startsWith(baseDir + path.sep)) continue;
    const buf = await readRegularFileSafeAsync(full, baseDir);
    if (!buf) continue;
    const ext = path.extname(diskName).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    out.push({
      id: diskName.replace(/\.[^.]+$/, ''),
      fileName: diskName,
      mimeType,
      base64Data: buf.toString('base64'),
    });
  }
  return out;
}

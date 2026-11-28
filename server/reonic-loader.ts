import fs from 'node:fs';
import path from 'node:path';
import type { OfficialChecklist } from '../src/pipeline/reonic-checklist.types.ts';
import { getBuiltInSchemas, getSchemaById } from '../src/pipeline/schema.ts';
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

export function loadAllServerSchemas(rootDir = process.cwd()): ChecklistSchema[] {
  const extra: ChecklistSchema[] = [];
  const officialPath = path.join(rootDir, 'data', 'reonic-challenge', 'checklist.example.en.json');
  if (fs.existsSync(officialPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(officialPath, 'utf8')) as OfficialChecklist;
      if (Array.isArray(raw.blocks)) {
        extra.push(convertOfficialReonicChecklist(raw));
      }
    } catch {
      // Ignore malformed file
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
  const baseDir = path.resolve(rootDir, 'data', 'reonic-challenge');
  const full = path.resolve(baseDir, canonicalName);
  if (!full.startsWith(baseDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(full, 'utf8')) as {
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
  const imgDir = path.resolve(rootDir, 'data', 'reonic-challenge', 'images', 'Hackathon Images');
  if (!fs.existsSync(imgDir) || !fs.statSync(imgDir).isDirectory()) return [];
  return fs
    .readdirSync(imgDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('._') && !f.startsWith('.'))
    .sort();
}

export function resolveSafeOfficialReonicPhotoPath(
  fileName: string,
  rootDir = process.cwd(),
): string | null {
  const baseDir = path.resolve(rootDir, 'data', 'reonic-challenge', 'images', 'Hackathon Images');
  const target = path.basename(fileName);
  const diskName = listOfficialReonicPhotos(rootDir).find((f) => f === target);
  if (!diskName) return null;
  const full = path.resolve(baseDir, diskName);
  if (!full.startsWith(baseDir + path.sep) || !fs.statSync(full).isFile()) return null;
  return full;
}

export function loadOfficialReonicPhotoSubset(
  fileNames: string[],
  rootDir = process.cwd(),
): InputPhoto[] {
  const baseDir = path.resolve(rootDir, 'data', 'reonic-challenge', 'images', 'Hackathon Images');
  const requested = new Set(fileNames.map((n) => path.basename(n)));
  const availableOnDisk = listOfficialReonicPhotos(rootDir);
  const out: InputPhoto[] = [];
  for (const diskName of availableOnDisk) {
    if (!requested.has(diskName)) continue;
    const full = path.resolve(baseDir, diskName);
    if (!full.startsWith(baseDir + path.sep) || !fs.statSync(full).isFile()) continue;
    const buf = fs.readFileSync(full);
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

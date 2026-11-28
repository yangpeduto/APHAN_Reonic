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
 * into our universal `ChecklistSchema`, preserving `optionParts`, `partId`, and `conditionalAction`!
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
          if (parts.length <= 1) {
            const p0 = parts[0];
            items.push({
              id: p0 ? `${item.id}::${p0.id}` : item.id,
              parentItemId: item.id,
              partId: p0?.id,
              label: p0?.title ? `${item.title || 'Photo'}: ${p0.title}` : item.title || item.id,
              type: 'Image',
              required: Boolean(p0?.required),
              hint: p0?.description || item.description || undefined,
              conditionalAction: item.conditionalAction,
            });
          } else {
            for (const p of parts) {
              items.push({
                id: `${item.id}::${p.id}`,
                parentItemId: item.id,
                partId: p.id,
                label: `${item.title ? `${item.title} — ` : ''}${p.title || p.id}`,
                type: 'Image',
                required: Boolean(p.required),
                hint: p.description || item.description || undefined,
                conditionalAction: item.conditionalAction,
              });
            }
          }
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

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function loadOfficialReonicTranscript(
  fileName = 'transcript-1.json',
  rootDir = process.cwd(),
): { meetingName: string; segments: InputTranscriptSegment[] } | null {
  const safeName = path.basename(fileName);
  const full = path.join(rootDir, 'data', 'reonic-challenge', safeName);
  if (!fs.existsSync(full)) return null;
  const raw = JSON.parse(fs.readFileSync(full, 'utf8')) as {
    meetingName?: string;
    segments?: { timeSeconds: number; speaker: string; text: string }[];
  };
  const segments: InputTranscriptSegment[] = (raw.segments ?? []).map((seg, idx) => ({
    id: `seg-${idx + 1}`,
    speaker: seg.speaker === 'Speaker 1' ? 'consultant' : 'homeowner',
    startSeconds: Number(seg.timeSeconds ?? 0),
    timestamp: formatSeconds(Number(seg.timeSeconds ?? 0)),
    text: String(seg.text ?? ''),
  }));
  return {
    meetingName: raw.meetingName ?? safeName,
    segments,
  };
}

export function listOfficialReonicPhotos(rootDir = process.cwd()): string[] {
  const imgDir = path.join(rootDir, 'data', 'reonic-challenge', 'images', 'Hackathon Images');
  if (!fs.existsSync(imgDir)) return [];
  return fs
    .readdirSync(imgDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('._'))
    .sort();
}

export function loadOfficialReonicPhotoSubset(
  fileNames: string[],
  rootDir = process.cwd(),
): InputPhoto[] {
  const imgDir = path.join(rootDir, 'data', 'reonic-challenge', 'images', 'Hackathon Images');
  const out: InputPhoto[] = [];
  for (const name of fileNames) {
    const safeName = path.basename(name);
    const full = path.join(imgDir, safeName);
    if (!fs.existsSync(full)) continue;
    const buf = fs.readFileSync(full);
    out.push({
      id: safeName.replace(/\.[^.]+$/, ''),
      fileName: safeName,
      mimeType: 'image/jpeg',
      base64Data: buf.toString('base64'),
    });
  }
  return out;
}

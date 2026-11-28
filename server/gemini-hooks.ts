import type { LlmProviderHooks } from '../src/pipeline/analyze.ts';
import type {
  BoundingBox2D,
  ChecklistItemSchema,
  InputPhoto,
  InputTranscriptSegment,
  PhotoFactObservation,
  PhotoTriageItem,
  TranscriptFactObservation,
} from '../src/pipeline/types.ts';
import { getServerConfig } from './env.ts';
import { generateGeminiJson, type GeminiInlinePart } from './partners/gemini.ts';
import { lookupNormViaTavily } from './partners/tavily.ts';

function sanitizeBox2d(raw: unknown): BoundingBox2D | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n)))));
  if (nums.some((n) => Number.isNaN(n))) return undefined;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function unwrapArray<T>(val: unknown, key: string): T[] {
  if (Array.isArray(val)) return val as T[];
  if (val && typeof val === 'object' && Array.isArray((val as Record<string, unknown>)[key])) {
    return (val as Record<string, unknown>)[key] as T[];
  }
  return [];
}

/**
 * Short-alias mapping (`P1..Pn`, `I1..Im`, `S1..Sk`) eliminates LLM UUID typos on Reonic's 36-char UUIDs
 * and reduces prompt size by >60%.
 */
export function createLiveServerHooks(): LlmProviderHooks {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) {
    return { lookupNorm: lookupNormViaTavily };
  }

  return {
    lookupNorm: lookupNormViaTavily,

    async triagePhotosWithGemini(photos: InputPhoto[], imageSlotItems: ChecklistItemSchema[]) {
      const photoAliasToReal = new Map<string, InputPhoto>();
      const slotAliasToReal = new Map<string, string>();

      const parts: GeminiInlinePart[] = [];
      photos.forEach((p, idx) => {
        const pCode = `P${idx + 1}`;
        photoAliasToReal.set(pCode, p);
        parts.push({ text: `PHOTO="${pCode}"` });
        if (p.base64Data) {
          parts.push({ inlineData: { mimeType: p.mimeType, data: p.base64Data } });
        }
      });

      const slotCatalog = imageSlotItems.map((s, idx) => {
        const sCode = `SLOT${idx + 1}`;
        slotAliasToReal.set(sCode, s.id);
        return { code: sCode, label: s.label, hint: s.hint };
      });
      parts.push({ text: `Image Upload Slots:\n${JSON.stringify(slotCatalog)}` });

      const { data, modelUsed } = await generateGeminiJson<unknown>({
        systemInstruction:
          'Stage 1 Photo Triage for a PV & heat pump site visit. Inspect each photo visually and assign matching SLOT codes (e.g. ["SLOT2"]). Set qualityPassed=false ONLY if severely blurry or pitch-dark/unreadable. Add qualityIssues from ["blurry","too_dark","closed_cover","obstructed"] if applicable, and write a concise 1-sentence summary of what the photo shows. Return JSON {"triage":[{"photo":"P1","slots":["SLOT1"],"qualityPassed":true,"qualityIssues":[],"summary":"..."}]}.',
        parts,
        timeoutMs: 30000,
      });

      const rows = unwrapArray<{
        photo?: string;
        photoId?: string;
        slots?: string[];
        assignedSlotItemIds?: string[];
        qualityPassed?: boolean;
        qualityIssues?: ('blurry' | 'too_dark' | 'closed_cover' | 'obstructed')[];
        summary?: string;
      }>(data, 'triage');

      const triage: PhotoTriageItem[] = photos.map((p, idx) => {
        const pCode = `P${idx + 1}`;
        const found = rows.find(
          (r) => r.photo === pCode || r.photoId === pCode || r.photoId === p.id,
        );
        const rawSlots = found?.slots ?? found?.assignedSlotItemIds ?? [];
        const mappedSlots = rawSlots
          .map((code) => slotAliasToReal.get(code) ?? code)
          .filter((id) => imageSlotItems.some((s) => s.id === id));

        const localBlur = p.quality && p.quality.sharpness < 35;
        const localDark = p.quality && p.quality.brightness < 45;
        const issues = new Set(found?.qualityIssues ?? []);
        if (localBlur) issues.add('blurry');
        if (localDark) issues.add('too_dark');

        return {
          photoId: p.id,
          fileName: p.fileName,
          assignedSlotItemIds: mappedSlots,
          qualityPassed: (found?.qualityPassed ?? true) && !localBlur && !localDark,
          qualityIssues: Array.from(issues),
          summary: found?.summary || `Aufnahme ${p.fileName}`,
        };
      });

      return { triage, modelUsed };
    },

    async extractPhotoFactsWithGemini(photos: InputPhoto[], items: ChecklistItemSchema[]) {
      const targetItems = items.filter(
        (i) => i.type !== 'Title' && i.type !== 'Signature' && i.type !== 'Image',
      );
      const photoCodeToId = new Map<string, string>();
      const itemCodeToItem = new Map<string, ChecklistItemSchema>();

      const parts: GeminiInlinePart[] = [];
      photos.forEach((p, idx) => {
        const pCode = `P${idx + 1}`;
        photoCodeToId.set(pCode, p.id);
        parts.push({ text: `PHOTO="${pCode}"` });
        if (p.base64Data) {
          parts.push({ inlineData: { mimeType: p.mimeType, data: p.base64Data } });
        }
      });

      const itemCatalog = targetItems.map((it, idx) => {
        const iCode = `F${idx + 1}`;
        itemCodeToItem.set(iCode, it);
        return {
          code: iCode,
          label: it.label,
          type: it.type,
          options: it.options,
        };
      });
      parts.push({ text: `Checklist Questions:\n${JSON.stringify(itemCatalog)}` });

      const { data, modelUsed } = await generateGeminiJson<unknown>({
        systemInstruction:
          'Stage 2 Visual Fact & Bounding-Box Extractor for PV & heat pump site visits. Extract ONLY answers visibly proven in the photos. For Radio/Checkbox questions, proposedValues MUST use exact option strings from `options`. If a value (like main fuse amperage) is hidden behind a closed/sealed cover, set closedOrUnreadable=true and proposedValues=[]. Include box_2d as [ymin, xmin, ymax, xmax] (0..1000) around the visual evidence, and optional hazardTags from ["corrugated_fibre_cement_asbestos","old_meter_cabinet_screw_fuses","narrow_access_stairs","hp_distance_under_5m"]. Return JSON {"facts":[{"item":"F1","photo":"P1","proposedValues":["..."],"confidence":0.9,"box_2d":[100,100,800,800],"observation":"...","closedOrUnreadable":false,"hazardTags":[]}]}.',
        parts,
        timeoutMs: 35000,
      });

      const rows = unwrapArray<{
        item?: string;
        itemId?: string;
        photo?: string;
        photoId?: string;
        proposedValues?: string[];
        confidence?: number;
        box_2d?: number[];
        observation?: string;
        closedOrUnreadable?: boolean;
        hazardTags?: PhotoFactObservation['hazardTags'];
      }>(data, 'facts');

      const facts: PhotoFactObservation[] = [];
      for (const r of rows) {
        const itemObj = itemCodeToItem.get(r.item ?? r.itemId ?? '');
        const realPhotoId = photoCodeToId.get(r.photo ?? r.photoId ?? '');
        if (!itemObj || !realPhotoId) continue;
        facts.push({
          itemId: itemObj.id,
          photoId: realPhotoId,
          proposedValues: Array.isArray(r.proposedValues) ? r.proposedValues.map(String) : [],
          confidence: Number(r.confidence ?? 0.85),
          box_2d: sanitizeBox2d(r.box_2d),
          observation: String(r.observation ?? ''),
          closedOrUnreadable: Boolean(r.closedOrUnreadable),
          hazardTags: r.hazardTags,
        });
      }

      return { facts, modelUsed };
    },

    async extractTranscriptFactsWithGemini(
      transcript: InputTranscriptSegment[],
      items: ChecklistItemSchema[],
    ) {
      const targetItems = items.filter(
        (i) => i.type !== 'Title' && i.type !== 'Signature' && i.type !== 'Image',
      );
      const segCodeToId = new Map<string, string>();
      const itemCodeToItem = new Map<string, ChecklistItemSchema>();

      const compactTranscript = transcript.map((s, idx) => {
        const sCode = `S${idx + 1}`;
        segCodeToId.set(sCode, s.id);
        return { seg: sCode, speaker: s.speaker, text: s.text };
      });

      const itemCatalog = targetItems.map((it, idx) => {
        const iCode = `F${idx + 1}`;
        itemCodeToItem.set(iCode, it);
        return {
          code: iCode,
          label: it.label,
          type: it.type,
          options: it.options,
        };
      });

      const { data, modelUsed } = await generateGeminiJson<unknown>({
        systemInstruction:
          'Stage 3 Transcript Fact Extractor. Find answers explicitly stated in the conversation segments. CRITICAL RULE: verbatimQuote MUST be copied character-for-character as an exact substring of that segment `text` (no ellipsis, no paraphrasing!). For Radio/Checkbox items, proposedValues MUST use exact option strings from `options`. Return JSON {"facts":[{"item":"F1","seg":"S5","proposedValues":["..."],"verbatimQuote":"exact substring","confidence":0.9}]}.',
        parts: [
          {
            text: `Segments:\n${JSON.stringify(compactTranscript)}\n\nChecklist Questions:\n${JSON.stringify(itemCatalog)}`,
          },
        ],
        timeoutMs: 30000,
      });

      const rows = unwrapArray<{
        item?: string;
        itemId?: string;
        seg?: string;
        segmentId?: string;
        proposedValues?: string[];
        verbatimQuote?: string;
        confidence?: number;
      }>(data, 'facts');

      const facts: TranscriptFactObservation[] = [];
      for (const r of rows) {
        const itemObj = itemCodeToItem.get(r.item ?? r.itemId ?? '');
        const realSegId = segCodeToId.get(r.seg ?? r.segmentId ?? '');
        if (!itemObj || !realSegId) continue;
        facts.push({
          itemId: itemObj.id,
          segmentId: realSegId,
          proposedValues: Array.isArray(r.proposedValues) ? r.proposedValues.map(String) : [],
          verbatimQuote: String(r.verbatimQuote ?? ''),
          confidence: Number(r.confidence ?? 0.85),
        });
      }

      return { facts, modelUsed };
    },
  };
}

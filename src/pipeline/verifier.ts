import type {
  BoundingBox2D,
  ChecklistItemSchema,
  FieldEvidence,
  GroundedEvidence,
  InputTranscriptSegment,
  PipelineItemResult,
} from './types.ts';

/**
 * Maximum fraction of image area (0..1000 × 0..1000) allowed for a component highlight box.
 * Any box covering > 76% of the frame (e.g. [60, 60, 940, 940] = 77.4% or [0, 0, 1000, 1000])
 * is discarded as a full-photo frame (`box_2d: undefined`, `wholeImage: true`).
 */
export const MAX_COMPONENT_BOX_AREA_RATIO = 0.76;

export function computeBox2dAreaRatio(box: BoundingBox2D): number {
  const height = Math.max(0, Math.min(1000, box[2]) - Math.max(0, box[0]));
  const width = Math.max(0, Math.min(1000, box[3]) - Math.max(0, box[1]));
  return (width * height) / 1_000_000;
}

export function normalizeComponentBox2d(raw?: BoundingBox2D): {
  box_2d?: BoundingBox2D;
  wholeImage?: boolean;
} {
  if (!raw || !Array.isArray(raw) || raw.length !== 4) {
    return { wholeImage: true };
  }
  const ymin = Math.max(0, Math.min(1000, Math.round(Number(raw[0]))));
  const xmin = Math.max(0, Math.min(1000, Math.round(Number(raw[1]))));
  const ymax = Math.max(0, Math.min(1000, Math.round(Number(raw[2]))));
  const xmax = Math.max(0, Math.min(1000, Math.round(Number(raw[3]))));
  if (
    [ymin, xmin, ymax, xmax].some((n) => Number.isNaN(n)) ||
    ymax - ymin < 20 ||
    xmax - xmin < 20
  ) {
    return { wholeImage: true };
  }
  const candidate: BoundingBox2D = [ymin, xmin, ymax, xmax];
  if (computeBox2dAreaRatio(candidate) > MAX_COMPONENT_BOX_AREA_RATIO) {
    return { wholeImage: true };
  }
  return { box_2d: candidate };
}

function normalizeForQuoteMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[„“”"‚‘’']/g, '')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic verbatim quote verifier (Point 4 & F1):
 * An LLM-extracted quote only counts if it literally appears inside the transcript segment.
 */
export function verifyQuoteIsVerbatim(
  quote: string,
  segment: InputTranscriptSegment | undefined,
): boolean {
  if (!segment || !quote.trim()) return false;
  const normQuote = normalizeForQuoteMatch(quote);
  if (normQuote.length < 4) return false;
  const normSeg = normalizeForQuoteMatch(segment.text);
  return normSeg.includes(normQuote);
}

export function matchAllowedOptions(
  proposedValues: string[],
  allowedOptions: string[] | undefined,
  singleChoice: boolean,
): string[] | null {
  if (!allowedOptions || allowedOptions.length === 0) return null;
  const matched: string[] = [];
  for (const val of proposedValues) {
    const clean = val.trim().toLowerCase().replace(/[–—]/g, '-');
    const exact = allowedOptions.find(
      (opt) => opt.trim().toLowerCase().replace(/[–—]/g, '-') === clean,
    );
    if (exact) {
      if (!matched.includes(exact)) matched.push(exact);
      continue;
    }
    return null;
  }
  if (matched.length === 0) return null;
  return singleChoice ? [matched[0]] : matched;
}

function mapSelectedPartIds(item: ChecklistItemSchema, values: string[]): string[] | undefined {
  if (!item.optionParts || item.optionParts.length === 0) return undefined;
  const ids: string[] = [];
  for (const v of values) {
    const clean = v.trim().toLowerCase().replace(/[–—]/g, '-');
    const found = item.optionParts.find(
      (p) => p.text.trim().toLowerCase().replace(/[–—]/g, '-') === clean,
    );
    if (found) ids.push(found.id);
  }
  return ids;
}

function isUncertainOptionValue(values: string[]): boolean {
  return (
    values.length === 1 &&
    /^(not sure|nicht sicher|unsure|unbekannt|unklar)$/i.test(values[0].trim())
  );
}

function toInlineFieldEvidence(ev: GroundedEvidence): FieldEvidence | null {
  if (ev.type === 'photo' && ev.photoId && ev.file) {
    const normBox = normalizeComponentBox2d(ev.box_2d);
    return {
      type: 'photo',
      id: ev.id,
      photoId: ev.photoId,
      file: ev.file,
      ...(normBox.box_2d ? { box_2d: normBox.box_2d } : {}),
      ...(normBox.wholeImage || ev.wholeImage ? { wholeImage: true } : {}),
      observation: ev.label,
    };
  }
  if (ev.type === 'transcript' && ev.segmentId && ev.verbatimVerified && ev.excerpt) {
    return {
      type: 'transcript',
      id: ev.id,
      segmentId: ev.segmentId,
      segmentIndex: ev.segmentIndex ?? 0,
      speaker: ev.label.split('·')[0]?.trim() || 'Speaker',
      timestamp: ev.timestamp ?? '00:00',
      quote: ev.excerpt,
      verbatimVerified: true,
    };
  }
  return null;
}

/**
 * Deterministic Code Guardrail:
 * 1. Signature items ALWAYS remain empty (`value: []`, `status: 'needs_human'`).
 * 2. Missing items ALWAYS have `value: []` (0% hallucination), while preserving explanatory context evidence if any.
 * 3. Radio/Checkbox values MUST match allowed options, else degrade to `needs_human` with `value: []` (never guess!).
 *    If a valid option is "Not sure" / "Nicht sicher", status is set to `needs_human` with that option retained.
 * 4. Filled/conflict items MUST carry verified inline `evidence` (`photo`+`box_2d` or `transcript`+verbatim quote).
 */
export function enforceItemGuardrails(
  item: ChecklistItemSchema,
  draft: PipelineItemResult,
  evidenceMap: Map<string, GroundedEvidence>,
): PipelineItemResult {
  if (item.type === 'Signature') {
    return {
      ...draft,
      value: [],
      selectedPartIds: undefined,
      partValues: undefined,
      status: 'needs_human',
      confidence: 0,
      evidence: [],
      evidenceIds: [],
      note: 'Unterschriften bleiben grundsätzlich leer und müssen vor Ort manuell geleistet werden.',
    };
  }

  const validEvObjects: GroundedEvidence[] = [];
  for (const id of draft.evidenceIds) {
    const ev = evidenceMap.get(id);
    if (!ev) continue;
    if (ev.type === 'transcript' && ev.verbatimVerified === false) continue;
    validEvObjects.push(ev);
  }
  const validEvidenceIds = validEvObjects.map((e) => e.id);
  const inlineEvidence = validEvObjects
    .map(toInlineFieldEvidence)
    .filter((x): x is FieldEvidence => x !== null);

  if (draft.status === 'missing') {
    return {
      ...draft,
      value: [],
      selectedPartIds: undefined,
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
      confidence: 0,
    };
  }

  if (draft.status === 'needs_human') {
    if (item.type === 'Image') {
      return {
        ...draft,
        evidence: inlineEvidence,
        evidenceIds: validEvidenceIds,
      };
    }
    if ((item.type === 'Radio' || item.type === 'Checkbox') && draft.value.length > 0) {
      const validated = matchAllowedOptions(draft.value, item.options, item.type === 'Radio');
      if (validated) {
        return {
          ...draft,
          value: validated,
          selectedPartIds: mapSelectedPartIds(item, validated),
          evidence: inlineEvidence,
          evidenceIds: validEvidenceIds,
        };
      }
    }
    return {
      ...draft,
      value: [],
      selectedPartIds: undefined,
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
    };
  }

  if (inlineEvidence.length === 0) {
    return {
      ...draft,
      value: [],
      selectedPartIds: undefined,
      status: item.required ? 'missing' : 'needs_human',
      confidence: 0,
      evidence: [],
      evidenceIds: [],
      note: 'Unbelegter KI-Vorschlag verworfen (keine verifizierte Originalquelle).',
    };
  }

  if (item.type === 'Radio' || item.type === 'Checkbox') {
    const validated = matchAllowedOptions(draft.value, item.options, item.type === 'Radio');
    if (!validated) {
      return {
        ...draft,
        value: [],
        selectedPartIds: undefined,
        status: 'needs_human',
        confidence: 0,
        evidence: inlineEvidence,
        evidenceIds: validEvidenceIds,
        note: `Vorschlag (${draft.value.join(', ') || 'leer'}) entspricht keiner erlaubten Auswahloption — bitte manuell prüfen.`,
      };
    }
    const status =
      draft.status === 'filled' && isUncertainOptionValue(validated) ? 'needs_human' : draft.status;
    return {
      ...draft,
      status,
      value: validated,
      selectedPartIds: mapSelectedPartIds(item, validated),
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
    };
  }

  return {
    ...draft,
    evidence: inlineEvidence,
    evidenceIds: validEvidenceIds,
  };
}

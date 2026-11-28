import type {
  ChecklistItemSchema,
  FieldEvidence,
  GroundedEvidence,
  InputTranscriptSegment,
  PipelineItemResult,
} from './types.ts';

function normalizeForQuoteMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[„“”"‚‘’']/g, '')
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
    const clean = val.trim().toLowerCase();
    const exact = allowedOptions.find((opt) => opt.toLowerCase() === clean);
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
    const found = item.optionParts.find((p) => p.text.toLowerCase() === v.toLowerCase());
    if (found) ids.push(found.id);
  }
  return ids;
}

function toInlineFieldEvidence(ev: GroundedEvidence): FieldEvidence | null {
  if (ev.type === 'photo' && ev.photoId && ev.file) {
    return {
      type: 'photo',
      id: ev.id,
      photoId: ev.photoId,
      file: ev.file,
      box_2d: ev.box_2d,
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
 * 1. Signature items ALWAYS remain empty (`value: []`, `status: 'missing'`).
 * 2. Missing items ALWAYS have `value: []` (0% hallucination).
 * 3. Radio/Checkbox values MUST match allowed options, else degrade to `needs_human` (never guess!).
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
      status: 'missing',
      confidence: 0,
      evidence: [],
      evidenceIds: [],
      note: 'Unterschriften werden niemals automatisch durch KI gesetzt.',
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
      evidence: [],
      evidenceIds: [],
      confidence: 0,
    };
  }

  if (draft.status === 'needs_human') {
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
    return {
      ...draft,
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

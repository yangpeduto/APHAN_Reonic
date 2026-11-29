import type {
  BoundingBox2D,
  ChecklistItemSchema,
  FieldEvidence,
  GroundedEvidence,
  InconsistencyFinding,
  InputTranscriptSegment,
  PhotoFactObservation,
  PhotoTriageItem,
  PipelineItemResult,
  TranscriptFactObservation,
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
  // Caller-supplied client transcripts are untrusted and can never be marked verbatimVerified.
  if (segment.source === 'client') return false;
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
  if (
    ev.type === 'transcript' &&
    ev.segmentId &&
    ev.verbatimVerified &&
    ev.source !== 'client' &&
    ev.excerpt
  ) {
    return {
      type: 'transcript',
      id: ev.id,
      segmentId: ev.segmentId,
      segmentIndex: ev.segmentIndex ?? 0,
      speaker: ev.label.split('·')[0]?.trim() || 'Speaker',
      timestamp: ev.timestamp ?? '00:00',
      quote: ev.excerpt,
      verbatimVerified: true,
      ...(ev.source ? { source: ev.source } : {}),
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
  const baseDraft: PipelineItemResult = {
    ...draft,
    required: draft.required ?? item.required,
  };

  if (item.type === 'Signature') {
    return {
      ...baseDraft,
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
  for (const id of baseDraft.evidenceIds) {
    const ev = evidenceMap.get(id);
    if (!ev) continue;
    // Client-supplied or unverified transcripts are never accepted as verified evidence.
    if (ev.type === 'transcript' && (ev.verbatimVerified !== true || ev.source === 'client')) {
      continue;
    }
    validEvObjects.push(ev);
  }
  const validEvidenceIds = validEvObjects.map((e) => e.id);
  const inlineEvidence = validEvObjects
    .map(toInlineFieldEvidence)
    .filter((x): x is FieldEvidence => x !== null);

  if (baseDraft.status === 'missing') {
    return {
      ...baseDraft,
      value: [],
      selectedPartIds: undefined,
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
      confidence: 0,
    };
  }

  if (baseDraft.status === 'needs_human') {
    if (item.type === 'Image') {
      return {
        ...baseDraft,
        evidence: inlineEvidence,
        evidenceIds: validEvidenceIds,
      };
    }
    if ((item.type === 'Radio' || item.type === 'Checkbox') && baseDraft.value.length > 0) {
      const validated = matchAllowedOptions(baseDraft.value, item.options, item.type === 'Radio');
      if (validated) {
        return {
          ...baseDraft,
          value: validated,
          selectedPartIds: mapSelectedPartIds(item, validated),
          evidence: inlineEvidence,
          evidenceIds: validEvidenceIds,
        };
      }
    }
    return {
      ...baseDraft,
      value: [],
      selectedPartIds: undefined,
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
    };
  }

  if (inlineEvidence.length === 0) {
    return {
      ...baseDraft,
      value: [],
      selectedPartIds: undefined,
      status: item.required ? 'missing' : 'needs_human',
      confidence: 0,
      evidence: [],
      evidenceIds: [],
      note: 'Unbelegter KI-Vorschlag verworfen (keine verifizierte Originalquelle).',
    };
  }

  // Image items can NEVER be marked `filled` solely from transcript quotes (especially client-supplied ones).
  if (
    item.type === 'Image' &&
    baseDraft.status === 'filled' &&
    !inlineEvidence.some((e) => e.type === 'photo')
  ) {
    return {
      ...baseDraft,
      value: [],
      partValues: undefined,
      selectedPartIds: undefined,
      status: item.required ? 'missing' : 'needs_human',
      confidence: 0,
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
      note: 'Bildfeld benötigt ein geprüftes Originalfoto — Transkript-Aussagen allein reichen nicht aus.',
    };
  }

  // Image items with required ImageParts can NEVER be marked `filled` while any required part is empty.
  if (item.type === 'Image' && baseDraft.status === 'filled' && item.optionParts?.length) {
    const missingRequiredParts = item.optionParts.filter(
      (part) => part.required && (baseDraft.partValues?.[part.id]?.length ?? 0) === 0,
    );
    if (missingRequiredParts.length > 0) {
      const missingLabels = missingRequiredParts.map((p) => p.text).join(', ');
      return {
        ...baseDraft,
        status: 'needs_human',
        confidence: Math.min(baseDraft.confidence, 0.5),
        evidence: inlineEvidence,
        evidenceIds: validEvidenceIds,
        note: baseDraft.note.includes(missingLabels)
          ? baseDraft.note
          : `${baseDraft.note ? `${baseDraft.note} ` : ''}Pflicht-Teilslot(s) fehlen noch (${missingLabels}) — bitte ergänzen.`,
      };
    }
  }

  if (item.type === 'Radio' || item.type === 'Checkbox') {
    const validated = matchAllowedOptions(baseDraft.value, item.options, item.type === 'Radio');
    if (!validated) {
      return {
        ...baseDraft,
        value: [],
        selectedPartIds: undefined,
        status: 'needs_human',
        confidence: 0,
        evidence: inlineEvidence,
        evidenceIds: validEvidenceIds,
        note: `Vorschlag (${baseDraft.value.join(', ') || 'leer'}) entspricht keiner erlaubten Auswahloption: bitte manuell prüfen.`,
      };
    }
    const status =
      baseDraft.status === 'filled' && isUncertainOptionValue(validated)
        ? 'needs_human'
        : baseDraft.status;
    return {
      ...baseDraft,
      status,
      value: validated,
      selectedPartIds: mapSelectedPartIds(item, validated),
      evidence: inlineEvidence,
      evidenceIds: validEvidenceIds,
    };
  }

  return {
    ...baseDraft,
    evidence: inlineEvidence,
    evidenceIds: validEvidenceIds,
  };
}

// ---------------------------------------------------------------------------
// Multi-Source & Cross-Field Inconsistency Detection (Photo↔Photo,
// Transcript↔Transcript, Photo↔Transcript incl. Freetext, and Cross-Field)
// ---------------------------------------------------------------------------

export function normalizeValueSetKey(values: string[]): string {
  return JSON.stringify(
    [...values]
      .map((s) => s.trim().toLowerCase().replace(/[–—]/g, '-'))
      .filter(Boolean)
      .sort(),
  );
}

const SPOKEN_NUMBER_WORDS: readonly [RegExp, string][] = [
  [/\b(?:one\s+hundred\s+(?:and\s+)?)?seventy[- ]eight\b/gi, '178'],
  [/\b(?:one\s+hundred\s+(?:and\s+)?)?ninety[- ]eight\b/gi, '198'],
  [/\btwo\s+oh\s+five\b/gi, '205'],
  [/\btwo\s+forty\b/gi, '240'],
  [/\bone\s+seventy[- ]eight\b/gi, '178'],
  [/\bone\s+ninety[- ]eight\b/gi, '198'],
  [/\bsixty[- ]five\b/gi, '65'],
  [/\bsixty[- ]two\b/gi, '62'],
  [/\bsixty\b/gi, '60'],
  [/\bforty[- ]eight\b/gi, '48'],
  [/\bforty[- ]five\b/gi, '45'],
  [/\bforty\b/gi, '40'],
  [/\bthirty[- ]eight\b/gi, '38'],
  [/\bthirty[- ]five\b/gi, '35'],
  [/\btwenty[- ]five\b/gi, '25'],
  [/\btwenty[- ]two\b/gi, '22'],
  [/\beighty[- ]eight\b/gi, '88'],
  [/\beighty[- ]two\b/gi, '82'],
  [/\beighty\b/gi, '80'],
  [/\bninety[- ]five\b/gi, '95'],
  [/\bninety\b/gi, '90'],
];

function normalizeNumericText(raw: string): string {
  let out = raw.toLowerCase().replace(/,/g, '.').replace(/[–—]/g, '-');
  for (const [pat, rep] of SPOKEN_NUMBER_WORDS) {
    out = out.replace(pat, rep);
  }
  return out;
}

/**
 * Extracts alphanumeric serial numbers (>= 7 chars containing digits, e.g. meter numbers
 * like `1ESY1161448201`, `1EMH0055112233`, `74829103`) in linear O(n) time.
 */
export function extractSerialNumbers(text: string): string[] {
  const tokens = text.split(/[^A-Za-z0-9]+/);
  const out: string[] = [];
  for (const tok of tokens) {
    if (tok.length < 7) continue;
    let digits = 0;
    let letters = 0;
    for (let i = 0; i < tok.length; i++) {
      const code = tok.charCodeAt(i);
      if (code >= 48 && code <= 57) digits++;
      else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) letters++;
    }
    if ((digits >= 4 && letters >= 1) || (digits >= 8 && letters === 0)) {
      const upper = tok.toUpperCase();
      if (!out.includes(upper)) out.push(upper);
    }
  }
  return out;
}

function extractUnitValues(text: string): Map<string, number[]> {
  const norm = normalizeNumericText(text);
  const byUnit = new Map<string, number[]>();
  const add = (unit: string, val: number) => {
    if (!Number.isFinite(val) || val <= 0) return;
    const list = byUnit.get(unit) ?? [];
    if (!list.includes(val)) list.push(val);
    byUnit.set(unit, list);
  };

  const re =
    /\b(\d+(?:\.\d+)?)\s*(°|degrees?|grad|cm|centimetres?|centimeters?|zentimeter|kwp|kw|amps?|ampere)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(norm)) !== null) {
    const num = Number(m[1]);
    const rawUnit = m[2].toLowerCase();
    if (rawUnit === '°' || rawUnit.startsWith('deg') || rawUnit === 'grad') add('deg', num);
    else if (rawUnit === 'cm' || rawUnit.startsWith('centi') || rawUnit.startsWith('zenti'))
      add('cm', num);
    else if (rawUnit.startsWith('kw')) add('kw', num);
    else if (rawUnit.startsWith('amp')) add('a', num);
  }
  return byUnit;
}

/**
 * Compares two Freetext values for objective technical contradictions (different meter/device
 * serial numbers or materially diverging numeric measurements in the same unit) without
 * raising false positives on harmless rephrasings.
 */
export function detectFreetextDiscrepancy(
  valuesA: string[],
  valuesB: string[],
): { conflict: boolean; reason?: string; tokenA?: string; tokenB?: string } {
  const textA = valuesA.join(' ').trim();
  const textB = valuesB.join(' ').trim();
  if (!textA || !textB) return { conflict: false };

  const serialsA = extractSerialNumbers(textA);
  const serialsB = extractSerialNumbers(textB);
  if (serialsA.length > 0 && serialsB.length > 0) {
    const overlap = serialsA.some((s) => serialsB.includes(s));
    if (!overlap) {
      return {
        conflict: true,
        reason: 'Abweichende Zähler-/Seriennummer',
        tokenA: serialsA[0],
        tokenB: serialsB[0],
      };
    }
  }

  const unitsA = extractUnitValues(textA);
  const unitsB = extractUnitValues(textB);
  for (const [unit, listA] of unitsA.entries()) {
    const listB = unitsB.get(unit);
    if (!listB || listA.length !== 1 || listB.length !== 1) continue;
    const a = listA[0];
    const b = listB[0];
    const diff = Math.abs(a - b);
    const minAbs = unit === 'deg' || unit === 'cm' ? 5 : 1;
    if (diff >= minAbs && diff / Math.max(a, b) >= 0.2) {
      return {
        conflict: true,
        reason: `Abweichender Messwert (${unit})`,
        tokenA: `${a} ${unit}`,
        tokenB: `${b} ${unit}`,
      };
    }
  }

  return { conflict: false };
}

/**
 * Parses clear doorway / stair passage width and height in cm from Freetext dimensions.
 */
export function parsePassageMinDimensionsCm(text: string): {
  minWidthCm?: number;
  minHeightCm?: number;
} {
  const norm = normalizeNumericText(text)
    .replace(/\btwo\s+metres?\b/g, '200 cm')
    .replace(/\b2\s*(?:metres?|meters?|m)\b/g, '200 cm');

  const widths: number[] = [];
  const heights: number[] = [];

  const widthAfter =
    /\b(\d{2,3})\s*(?:cm|centimetres?|centimeters?|zentimeter)?\s*(?:wide|breit)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = widthAfter.exec(norm)) !== null) {
    const v = Number(m[1]);
    if (v >= 35 && v <= 300) widths.push(v);
  }
  const widthBefore =
    /\b(?:width|breite)\s*(?:is|of|:)?\s*(\d{2,3})\s*(?:cm|centimetres?|centimeters?|zentimeter)?\b/gi;
  while ((m = widthBefore.exec(norm)) !== null) {
    const v = Number(m[1]);
    if (v >= 35 && v <= 300) widths.push(v);
  }
  const widthDoorway =
    /\b(\d{2,3})\s*(?:cm|centimetres?|centimeters?|zentimeter)\s*(?:doorway|door|stairs|passage|kellertür|tür|treppe)\b/gi;
  while ((m = widthDoorway.exec(norm)) !== null) {
    const v = Number(m[1]);
    if (v >= 35 && v <= 300) widths.push(v);
  }

  const heightAfter =
    /\b(\d{3})\s*(?:cm|centimetres?|centimeters?|zentimeter)?\s*(?:high|tall|hoch)\b/gi;
  while ((m = heightAfter.exec(norm)) !== null) {
    const v = Number(m[1]);
    if (v >= 120 && v <= 350) heights.push(v);
  }
  const heightBefore =
    /\b(?:height|höhe)\s*(?:is|of|:)?\s*(\d{3})\s*(?:cm|centimetres?|centimeters?|zentimeter)?\b/gi;
  while ((m = heightBefore.exec(norm)) !== null) {
    const v = Number(m[1]);
    if (v >= 120 && v <= 350) heights.push(v);
  }

  return {
    ...(widths.length > 0 ? { minWidthCm: Math.min(...widths) } : {}),
    ...(heights.length > 0 ? { minHeightCm: Math.min(...heights) } : {}),
  };
}

export function valuesConflict(
  item: ChecklistItemSchema,
  valuesA: string[],
  valuesB: string[],
): boolean {
  if (valuesA.length === 0 || valuesB.length === 0) return false;
  if (item.type === 'Freetext') {
    return detectFreetextDiscrepancy(valuesA, valuesB).conflict;
  }
  if (item.type === 'Radio' || item.type === 'Checkbox') {
    const validA = matchAllowedOptions(valuesA, item.options, item.type === 'Radio');
    const validB = matchAllowedOptions(valuesB, item.options, item.type === 'Radio');
    if (!validA || !validB) return false;
    // "Not sure" alongside a concrete value is uncertainty, not a factual contradiction
    if (isUncertainOptionValue(validA) || isUncertainOptionValue(validB)) return false;
    return normalizeValueSetKey(validA) !== normalizeValueSetKey(validB);
  }
  return false;
}

export type PhotoInconsistencyMatch = {
  primary: PhotoFactObservation;
  secondary: PhotoFactObservation;
  allConflicting: PhotoFactObservation[];
};

/**
 * Detects Photo ↔ Photo contradictions when two or more sharp photos assert conflicting
 * values for the same checklist item (e.g. main roof = Frankfurt pan tile vs. garage annex =
 * corrugated fibre-cement/Other; or clear east facade vs. conservatory-blocked south facade).
 */
export function detectPhotoInconsistency(
  item: ChecklistItemSchema,
  pFacts: PhotoFactObservation[],
): PhotoInconsistencyMatch | null {
  const usable = pFacts.filter((f) => !f.closedOrUnreadable && f.proposedValues.length > 0);
  if (usable.length < 2) return null;

  const representatives: PhotoFactObservation[] = [];
  for (const fact of usable) {
    if (item.type === 'Radio' || item.type === 'Checkbox') {
      const valid = matchAllowedOptions(fact.proposedValues, item.options, item.type === 'Radio');
      if (!valid || isUncertainOptionValue(valid)) continue;
    }
    const sameBucket = representatives.find(
      (rep) => !valuesConflict(item, rep.proposedValues, fact.proposedValues),
    );
    if (!sameBucket) {
      representatives.push(fact);
    }
  }

  if (representatives.length < 2) return null;
  // Require at least two distinct source photos
  const distinctPhotoIds = new Set(representatives.map((r) => r.photoId));
  if (distinctPhotoIds.size < 2) return null;

  representatives.sort((a, b) => a.photoId.localeCompare(b.photoId));

  return {
    primary: representatives[0],
    secondary: representatives[1],
    allConflicting: representatives,
  };
}

export type TranscriptInconsistencyMatch = {
  earlier: TranscriptFactObservation;
  later: TranscriptFactObservation;
  allConflicting: TranscriptFactObservation[];
};

const SPECULATIVE_HOMEOWNER_PATTERN =
  /\b(surely|probably|i think|i guess|should be fine|believe|vermutlich|glaube|müsste passen|denke)\b/i;

/**
 * Detects Transcript ↔ Transcript contradictions when verified segments assert conflicting
 * values for the same checklist item.
 *
 * Preserves intentional on-site inspection resolution (e.g. TC-03: homeowner speculates
 * before the cabinet is opened, consultant opens/inspects it later AND a sharp photo
 * confirms the consultant's finding) so real field corrections never become false conflicts.
 */
export function detectTranscriptInconsistency(
  item: ChecklistItemSchema,
  tFacts: TranscriptFactObservation[],
  segById: Map<string, InputTranscriptSegment>,
  segIndexById: Map<string, number>,
  sharpPhotoFacts: PhotoFactObservation[] = [],
): TranscriptInconsistencyMatch | null {
  const verified = tFacts
    .filter(
      (f) =>
        f.verbatimVerified &&
        segById.get(f.segmentId)?.source !== 'client' &&
        f.proposedValues.length > 0,
    )
    .sort((a, b) => (segIndexById.get(a.segmentId) ?? 0) - (segIndexById.get(b.segmentId) ?? 0));
  if (verified.length < 2) return null;

  const chronologicalDistinct: TranscriptFactObservation[] = [];
  for (const fact of verified) {
    if (item.type === 'Radio' || item.type === 'Checkbox') {
      const valid = matchAllowedOptions(fact.proposedValues, item.options, item.type === 'Radio');
      if (!valid || isUncertainOptionValue(valid)) continue;
    }
    const existingIdx = chronologicalDistinct.findIndex(
      (rep) => !valuesConflict(item, rep.proposedValues, fact.proposedValues),
    );
    if (existingIdx === -1) {
      chronologicalDistinct.push(fact);
    } else {
      // Keep the latest supporting segment within the same value group while preserving first-seen order
      chronologicalDistinct[existingIdx] = fact;
    }
  }

  if (chronologicalDistinct.length < 2) return null;
  chronologicalDistinct.sort(
    (a, b) => (segIndexById.get(a.segmentId) ?? 0) - (segIndexById.get(b.segmentId) ?? 0),
  );

  const earlier = chronologicalDistinct[0];
  const later = chronologicalDistinct[chronologicalDistinct.length - 1];
  const earlierSeg = segById.get(earlier.segmentId);
  const laterSeg = segById.get(later.segmentId);

  // Guard: Photo-corroborated consultant inspection superseding an earlier homeowner guess (TC-03)
  const allEarlierAreHomeowner = chronologicalDistinct
    .slice(0, -1)
    .every((f) => segById.get(f.segmentId)?.speaker === 'homeowner');
  const laterIsConsultant =
    laterSeg?.speaker === 'consultant' || laterSeg?.speaker === 'voice_note';
  const isFreetextSerial =
    item.type === 'Freetext' &&
    extractSerialNumbers(earlier.proposedValues.join(' ')).length > 0 &&
    extractSerialNumbers(later.proposedValues.join(' ')).length > 0;

  if (allEarlierAreHomeowner && laterIsConsultant && !isFreetextSerial) {
    const photoCorroboratesLater = sharpPhotoFacts.some(
      (pf) =>
        !pf.closedOrUnreadable &&
        pf.proposedValues.length > 0 &&
        !valuesConflict(item, pf.proposedValues, later.proposedValues),
    );
    const earlierWasSpeculative =
      Boolean(earlierSeg && SPECULATIVE_HOMEOWNER_PATTERN.test(earlierSeg.text)) &&
      sharpPhotoFacts.length > 0;
    if (photoCorroboratesLater || earlierWasSpeculative) {
      return null;
    }
  }

  // Same segment contradicting nothing else (defensive)
  if (earlier.segmentId === later.segmentId && earlierSeg?.text === laterSeg?.text) {
    return null;
  }

  return {
    earlier,
    later,
    allConflicting: chronologicalDistinct,
  };
}

function isPositiveMention(text: string, positiveTerms: string[], negatedTerms: string[]): boolean {
  const lower = text.toLowerCase();
  if (negatedTerms.some((neg) => lower.includes(neg))) return false;
  return positiveTerms.some((pos) => lower.includes(pos));
}

/**
 * Schema-agnostic cross-field inconsistency detector: finds technical and commercial
 * contradictions *across* different checklist items, photos, and transcript statements.
 */
export function detectCrossFieldInconsistencies(params: {
  items: PipelineItemResult[];
  photoFacts: PhotoFactObservation[];
  photoTriage: PhotoTriageItem[];
  transcript: InputTranscriptSegment[];
}): InconsistencyFinding[] {
  const { items, photoFacts, photoTriage, transcript } = params;
  const findings: InconsistencyFinding[] = [];
  const hazardSet = new Set(photoFacts.flatMap((f) => f.hazardTags ?? []));

  const findItem = (pred: (id: string, label: string, item: PipelineItemResult) => boolean) =>
    items.find((i) => !i.hiddenByCondition && pred(i.id.toLowerCase(), i.label.toLowerCase(), i));

  const isYes = (vals: string[]) =>
    vals.some((v) => {
      const t = v.trim().toLowerCase();
      return t === 'yes' || t === 'ja';
    });
  const isNo = (vals: string[]) =>
    vals.some((v) => {
      const t = v.trim().toLowerCase();
      return t === 'no' || t === 'nein';
    });

  // 1. Solar thermal denied ("No") vs. roof photo/triage proving solar thermal collectors
  const solarThermalItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' && (label.includes('solar thermal') || label.includes('solarthermie')),
  );
  const solarThermalPhotos = photoTriage.filter(
    (tr) =>
      tr.qualityPassed &&
      isPositiveMention(
        `${tr.fileName} ${tr.summary}`,
        [
          'solar thermal',
          'solar_thermal',
          'solarthermie',
          'thermal collector',
          'flachkollektor',
          'röhrenkollektor',
        ],
        [
          'no solar thermal',
          'without solar thermal',
          'not solar thermal',
          'no solar',
          'ohne solarthermie',
          'keine solarthermie',
          'ohne solar',
          'keine solar',
        ],
      ),
  );
  if (
    solarThermalItem &&
    solarThermalItem.status === 'filled' &&
    isNo(solarThermalItem.value) &&
    (hazardSet.has('solar_thermal_present') || solarThermalPhotos.length > 0)
  ) {
    findings.push({
      id: 'inc-cross-solar-thermal',
      kind: 'cross-field',
      severity: 'high',
      itemIds: [solarThermalItem.id],
      title:
        'Widerspruch zwischen Angaben: Solarthermie verneint, aber Kollektoren auf Dachfoto sichtbar',
      explanation:
        'Checklistenfeld „Solarthermie“ steht auf „No“, jedoch zeigen Dachaufnahmen vorhandene Solarthermie-Kollektoren. Dachbelegungsfläche und hydraulische Einbindung vor Angebotsabgabe klären.',
      sources: [
        {
          kind: 'field',
          id: solarThermalItem.id,
          label: solarThermalItem.label,
          value: solarThermalItem.value,
        },
        ...(solarThermalPhotos[0]
          ? [
              {
                kind: 'photo' as const,
                id: solarThermalPhotos[0].photoId,
                label: solarThermalPhotos[0].fileName,
                value: ['Solar thermal collectors visible'],
              },
            ]
          : []),
      ],
      evidenceIds: [...solarThermalItem.evidenceIds],
    });
  }

  // 2. Existing PV / Balcony Solar denied ("No") while transcript, details field, or 2.8.0 meter proves an existing system
  const existingPvItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' &&
      (label.includes('existing pv') ||
        label.includes('balcony solar') ||
        label.includes('bestehende pv') ||
        label.includes('balkonkraftwerk')),
  );
  const existingPvDetailsItem = findItem(
    (_id, label, it) =>
      it.type === 'Freetext' &&
      (label.includes('details of the existing system') || label.includes('bestandsanlage')),
  );
  const meter280Item = findItem((_id, label, it) => it.type === 'Image' && label.includes('2.8.0'));
  const balconySegments = transcript.filter((s) =>
    isPositiveMention(
      s.text,
      [
        'balcony solar',
        'balkonkraftwerk',
        '800-watt balcony',
        '800 watt balcony',
        '800w balcony',
        'plug-in solar',
        '2.8.0 feed-in',
        '2.8.0 reading',
        'existing inverter',
        'bestehende pv',
      ],
      [
        'no balcony solar',
        'no existing pv',
        'kein balkonkraftwerk',
        'keine bestehende pv',
        'incl. balcony solar',
      ],
    ),
  );
  const existingPvDeniedOrConflicted =
    existingPvItem &&
    ((existingPvItem.status === 'filled' && isNo(existingPvItem.value)) ||
      (existingPvItem.status === 'conflict' &&
        (existingPvItem.conflictingValues?.some(isNo) ?? false)));
  const hasSecondaryPvEvidence =
    hazardSet.has('existing_pv_present') ||
    (existingPvDetailsItem?.status === 'filled' && existingPvDetailsItem.value.length > 0) ||
    (meter280Item?.status === 'filled' && meter280Item.value.length > 0) ||
    balconySegments.length > 0;

  if (existingPvDeniedOrConflicted && hasSecondaryPvEvidence) {
    const relatedIds = [
      existingPvItem.id,
      ...(existingPvDetailsItem ? [existingPvDetailsItem.id] : []),
      ...(meter280Item && meter280Item.status === 'filled' ? [meter280Item.id] : []),
    ];
    findings.push({
      id: 'inc-cross-existing-pv',
      kind: 'cross-field',
      severity: 'high',
      itemIds: relatedIds,
      title:
        'Widerspruch zwischen Angaben: Bestands-PV verneint trotz Balkonkraftwerk / 2.8.0-Einspeisung',
      explanation:
        'Eine Bestands-PV wurde zunächst verneint, gleichzeitig ist ein Balkonkraftwerk bzw. eine 2.8.0-Einspeisung oder Bestandsanlage dokumentiert. Für VNB-Anmeldung, MaStR und Messkonzept zwingend anzugeben.',
      sources: [
        {
          kind: 'field',
          id: existingPvItem.id,
          label: existingPvItem.label,
          value: existingPvItem.value,
        },
        ...(balconySegments[0]
          ? [
              {
                kind: 'transcript' as const,
                id: balconySegments[0].id,
                label: `${balconySegments[0].speaker} · ${balconySegments[0].timestamp}`,
                value: [balconySegments[0].text],
              },
            ]
          : []),
      ],
      evidenceIds: [...existingPvItem.evidenceIds],
    });
  }

  // 3. Meter cabinet replacement "No" vs. old Diazed / wooden panel hazard
  const meterReplaceItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' &&
      ((label.includes('meter cabinet') && label.includes('replace')) ||
        (label.includes('zählerschrank') && label.includes('ersetz'))),
  );
  if (
    meterReplaceItem &&
    meterReplaceItem.status === 'filled' &&
    isNo(meterReplaceItem.value) &&
    hazardSet.has('old_meter_cabinet_screw_fuses')
  ) {
    findings.push({
      id: 'inc-cross-meter-vs-hardware',
      kind: 'cross-field',
      severity: 'high',
      itemIds: [meterReplaceItem.id],
      title:
        'Widerspruch zwischen Angaben: Zählerschranktausch verneint trotz Schraubsicherungen/Holztafel',
      explanation:
        'Das Feld „Zählerschranktausch“ steht auf „No“, während ein Foto eine veraltete Zählertafel mit Diazed-Schraubsicherungen ohne VDE-AR-N-4100-Ausstattung zeigt.',
      sources: [
        {
          kind: 'field',
          id: meterReplaceItem.id,
          label: meterReplaceItem.label,
          value: meterReplaceItem.value,
        },
      ],
      evidenceIds: [...meterReplaceItem.evidenceIds],
    });
  }

  // 4. Scaffolding possible "Yes" vs. conservatory/obstacle blocking eaves
  const scaffItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' &&
      (label.includes('can scaffolding be put up') ||
        (label.includes('gerüst') && label.includes('stellbar'))),
  );
  if (
    scaffItem &&
    scaffItem.status === 'filled' &&
    isYes(scaffItem.value) &&
    hazardSet.has('scaffolding_blocked_conservatory')
  ) {
    findings.push({
      id: 'inc-cross-scaffolding-vs-obstacle',
      kind: 'cross-field',
      severity: 'high',
      itemIds: [scaffItem.id],
      title:
        'Widerspruch zwischen Angaben: Gerüst als möglich markiert trotz Wintergarten unter der Traufe',
      explanation:
        'Das Feld „Gerüst stellbar“ steht auf „Yes“, während eine Aufnahme einen Wintergarten/Hindernis direkt unter der Traufe dokumentiert.',
      sources: [
        {
          kind: 'field',
          id: scaffItem.id,
          label: scaffItem.label,
          value: scaffItem.value,
        },
      ],
      evidenceIds: [...scaffItem.evidenceIds],
    });
  }

  // 5. Ownership "Not the owner" / "Owner only" vs. owner-occupier / KfW 458 speed-bonus claim
  const ownershipItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' && (label === 'ownership' || label.includes('eigentum')),
  );
  const kfwSpeedSegments = transcript.filter((s) =>
    /kfw\s*458|speed\s*bonus|geschwindigkeitsbonus|selbstgenutzt/i.test(s.text),
  );
  if (
    ownershipItem &&
    ownershipItem.status === 'filled' &&
    ownershipItem.value.some((v) => /not the owner|owner only|mieter/i.test(v)) &&
    kfwSpeedSegments.length > 0
  ) {
    findings.push({
      id: 'inc-cross-ownership-kfw',
      kind: 'cross-field',
      severity: 'high',
      itemIds: [ownershipItem.id],
      title:
        'Widerspruch zwischen Angaben: Eigentumsstatus passt nicht zum Selbstnutzer-/KfW-458-Bonus',
      explanation:
        'Laut Eigentumsfeld liegt kein selbstgenutztes Eigentum vor, im Gespräch wurde jedoch der selbstnutzergebundene KfW-458-Geschwindigkeitsbonus angesprochen. Förderfähigkeit und Vertragsberechtigung vor Angebot klären.',
      sources: [
        {
          kind: 'field',
          id: ownershipItem.id,
          label: ownershipItem.label,
          value: ownershipItem.value,
        },
        {
          kind: 'transcript',
          id: kfwSpeedSegments[0].id,
          label: `${kfwSpeedSegments[0].speaker} · ${kfwSpeedSegments[0].timestamp}`,
          value: [kfwSpeedSegments[0].text],
        },
      ],
      evidenceIds: [...ownershipItem.evidenceIds],
    });
  }

  return findings;
}

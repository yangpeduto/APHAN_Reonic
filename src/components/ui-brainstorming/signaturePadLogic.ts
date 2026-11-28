import type { BrainstormChecklistItem } from './brainstormingData.ts';
import { formatManualEntryTime } from './detailManualAndExampleLogic.ts';
import { isSignatureItem } from './visitCaseHelpers.ts';

/** One sampled pointer position, normalised to the pad size (0..1) so strokes survive resizes. */
export type SignaturePoint = { x: number; y: number; pressure?: number };
export type SignatureStroke = SignaturePoint[];

/** A stroke only counts as a human signature stroke once the pen really travelled this far. */
export const MIN_HUMAN_STROKE_TRAVEL_PX = 6;

export const HAND_SIGNATURE_VALUE = 'Eigenhändig unterschrieben';

const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;

export function isHumanStroke(stroke: SignatureStroke, widthPx: number, heightPx: number): boolean {
  if (stroke.length < 2) return false;
  let travel = 0;
  for (let i = 1; i < stroke.length; i += 1) {
    const dx = (stroke[i].x - stroke[i - 1].x) * widthPx;
    const dy = (stroke[i].y - stroke[i - 1].y) * heightPx;
    travel += Math.hypot(dx, dy);
    if (travel >= MIN_HUMAN_STROKE_TRAVEL_PX) return true;
  }
  return false;
}

export function countHumanStrokes(
  strokes: readonly SignatureStroke[],
  widthPx: number,
  heightPx: number,
): number {
  return strokes.filter((stroke) => isHumanStroke(stroke, widthPx, heightPx)).length;
}

export function isValidSignatureDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length > 64 && PNG_DATA_URL.test(value);
}

/**
 * Stores a hand-drawn signature on a signature checklist item.
 * Returns `null` (nothing saved) when the item is not a signature, when no human stroke was drawn,
 * or when the proof image is not a PNG data URL. This is the only path that may fill a signature.
 */
export function applyHandSignature(
  item: BrainstormChecklistItem,
  input: { dataUrl: string; humanStrokeCount: number; now?: Date },
): BrainstormChecklistItem | null {
  if (!isSignatureItem(item)) return null;
  if (!Number.isFinite(input.humanStrokeCount) || input.humanStrokeCount < 1) return null;
  if (!isValidSignatureDataUrl(input.dataUrl)) return null;

  const now = input.now ?? new Date();
  const time = formatManualEntryTime(now);
  return {
    ...item,
    status: 'filled',
    value: [HAND_SIGNATURE_VALUE],
    shortValue: `${HAND_SIGNATURE_VALUE} · ${time} Uhr`,
    humanEdited: true,
    note: `${HAND_SIGNATURE_VALUE} (${time} Uhr). Beleg lokal gespeichert.`,
    signatureDataUrl: input.dataUrl,
    signedAt: now.toISOString(),
  };
}

/** True only for a signature that a human actually drew and saved. */
export function isHandSignedItem(item: BrainstormChecklistItem): boolean {
  return (
    isSignatureItem(item) &&
    item.status === 'filled' &&
    item.humanEdited &&
    isValidSignatureDataUrl(item.signatureDataUrl)
  );
}

export function formatSignedAtLabel(signedAt: string | undefined): string | null {
  if (!signedAt) return null;
  const date = new Date(signedAt);
  if (Number.isNaN(date.getTime())) return null;
  return `${formatManualEntryTime(date)} Uhr`;
}

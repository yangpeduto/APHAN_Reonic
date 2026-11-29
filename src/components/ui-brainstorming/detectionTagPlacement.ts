import type { BoundingBox2D } from './brainstormingData';

/**
 * Where the tag that names the marked part sits on the photo. All values are in the
 * 0..1000 photo space of `box_2d` (`[ymin, xmin, ymax, xmax]`).
 *
 * - above the box when there is room for one line of text,
 * - otherwise below the box when there is room there,
 * - otherwise inside the box at its top edge, so a box that fills the photo never pushes
 *   the tag out of the frame where it would be cut off.
 * Horizontally the tag hangs from the side the box sits on, so a long tag wraps towards
 * the open side instead of running off the photo.
 */
export type DetectionTagPlacement = {
  vertical: 'above' | 'below' | 'inside';
  /** For `above`: distance of the tag's bottom edge from the photo bottom. */
  bottom?: number;
  /** For `below` and `inside`: distance of the tag's top edge from the photo top. */
  top?: number;
  horizontal: 'left' | 'right';
  /** Distance from the anchored photo edge (left or right). */
  inset: number;
};

/** One line of the tag needs about this much photo height on a phone stage (~260 px). */
export const TAG_ROOM = 130;

export function computeDetectionTagPlacement(box: BoundingBox2D): DetectionTagPlacement {
  const [ymin, xmin, ymax, xmax] = box;
  const anchorRight = (xmin + xmax) / 2 > 500;
  const horizontal = anchorRight ? 'right' : 'left';
  const edgeInset = anchorRight ? 1000 - xmax : xmin;

  if (ymin >= TAG_ROOM) {
    return { vertical: 'above', bottom: 1000 - ymin, horizontal, inset: edgeInset };
  }
  if (1000 - ymax >= TAG_ROOM) {
    return { vertical: 'below', top: ymax, horizontal, inset: edgeInset };
  }
  return { vertical: 'inside', top: ymin, horizontal, inset: edgeInset };
}

export type StageRect = { left: number; top: number; width: number; height: number };

export type TagStageStyle = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  maxWidth: number;
};

/** One line of tag text with padding, in CSS pixels. */
const TAG_LINE_PX = 30;
const TAG_GAP_PX = 6;
const TAG_EDGE_PX = 8;
const TAG_MAX_WIDTH_PX = 300;

/**
 * Pixel position of the tag on the whole stage (photo plus the dark bars around a letterboxed
 * photo). A portrait photo in the 4:3 stage is narrow: positioned inside the photo only, the tag
 * wrapped into three or four lines and ran out at the top (F-03, F-39 runde 1). On the stage it
 * may use the dark bars beside the photo.
 */
export function computeTagStageStyle(
  box: BoundingBox2D,
  photo: StageRect,
  stage: { width: number; height: number },
): TagStageStyle {
  const [ymin, xmin, ymax, xmax] = box;
  const boxTop = photo.top + (ymin / 1000) * photo.height;
  const boxBottom = photo.top + (ymax / 1000) * photo.height;
  const boxLeft = photo.left + (xmin / 1000) * photo.width;
  const boxRight = photo.left + (xmax / 1000) * photo.width;
  const anchorRight = (xmin + xmax) / 2 > 500;

  let vertical: Pick<TagStageStyle, 'top' | 'bottom'>;
  let inside = false;
  if (boxTop >= TAG_LINE_PX + TAG_GAP_PX) {
    vertical = { bottom: stage.height - boxTop + TAG_GAP_PX };
  } else if (stage.height - boxBottom >= TAG_LINE_PX + TAG_GAP_PX) {
    vertical = { top: boxBottom + TAG_GAP_PX };
  } else {
    vertical = { top: boxTop + TAG_EDGE_PX };
    inside = true;
  }

  const maxWidth = Math.min(TAG_MAX_WIDTH_PX, stage.width - 2 * TAG_EDGE_PX);
  // The tag hangs from the box edge but keeps at least 60 % of the stage width to grow into,
  // so it never gets squeezed into a narrow column next to the far edge.
  const maxOffset = Math.max(
    TAG_EDGE_PX,
    stage.width - TAG_EDGE_PX - Math.min(maxWidth, stage.width * 0.6),
  );
  const offset = (edgeDistance: number) =>
    Math.min(maxOffset, Math.max(TAG_EDGE_PX, edgeDistance + (inside ? TAG_EDGE_PX : 0)));
  const horizontal = anchorRight
    ? { right: offset(stage.width - boxRight) }
    : { left: offset(boxLeft) };
  return { ...vertical, ...horizontal, maxWidth };
}

/**
 * The tag on the box names the part, not the whole sentence (that stays in the caption under
 * the photo). Cut at a clause or relation word, never mid-word, no ellipsis. A first clause
 * of a single word ("Moderner, geöffneter Zählerschrank …") is joined with the next one.
 */
export function shortenDetectionTag(text: string): string {
  const clauses = text
    .split(/[,.;:(]/)
    .map((c) => c.trim())
    .filter(Boolean);
  let tag = clauses[0] ?? '';
  for (let i = 1; i < clauses.length && tag.split(/\s+/).length < 2; i++) {
    tag = `${tag} ${clauses[i]}`;
  }
  tag = tag.replace(
    /\s(der|des|die|dem|den)\s(bestehenden|vorhandenen|geplanten|aktuellen)\s/gi,
    ' ',
  );
  if (tag.length > 30) {
    const relation = tag.search(
      /\s(neben|mit|an|am|im|auf|unter|über|hinter|vor|zum|zur|bei|für|aus|vorhanden|sichtbar|erkennbar)\s/i,
    );
    if (relation > 8) tag = tag.slice(0, relation).trim();
  }
  if (tag.length > 40) {
    const words = tag.split(/\s+/);
    tag = '';
    for (const w of words) {
      if ((tag + ' ' + w).trim().length > 40) break;
      tag = (tag + ' ' + w).trim();
    }
  }
  return tag || text;
}

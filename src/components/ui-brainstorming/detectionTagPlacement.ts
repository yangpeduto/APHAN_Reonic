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

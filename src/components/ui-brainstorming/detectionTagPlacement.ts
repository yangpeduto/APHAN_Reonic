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

/** Tag metrics at 11.5 px / 600 weight: one line with padding, line height, dot and padding. */
const TAG_PAD_Y_PX = 10;
const TAG_LINE_HEIGHT_PX = 14.5;
const TAG_CHROME_X_PX = 33;
const TAG_CHAR_PX = 6.6;
const TAG_GAP_PX = 6;
const TAG_EDGE_PX = 8;
/** The stage has 24 px round corners: a tag near the top or bottom edge keeps away from them. */
const STAGE_CORNER_PX = 24;
const TAG_MAX_WIDTH_PX = 300;

/**
 * Pixel position of the tag on the whole stage (photo plus the dark bars around a letterboxed
 * photo). A portrait photo in the 4:3 stage is narrow: positioned inside the photo only, the tag
 * wrapped into three or four lines and ran out at the top (F-03, F-39 runde 1). On the stage it
 * may use the dark bars beside the photo. The tag height is estimated from its text, so a tag
 * that needs two lines is not put into room for one (F-70 runde 2).
 */
export function computeTagStageStyle(
  box: BoundingBox2D,
  photo: StageRect,
  stage: { width: number; height: number },
  tagText = 'x'.repeat(28),
): TagStageStyle {
  const [ymin, xmin, ymax, xmax] = box;
  const boxTop = photo.top + (ymin / 1000) * photo.height;
  const boxBottom = photo.top + (ymax / 1000) * photo.height;
  const boxLeft = photo.left + (xmin / 1000) * photo.width;
  const boxRight = photo.left + (xmax / 1000) * photo.width;
  const anchorRight = (xmin + xmax) / 2 > 500;
  const textWidth = TAG_CHROME_X_PX + tagText.length * TAG_CHAR_PX;

  // Try above, below, then inside the box top. Near the top or bottom edge the whole tag (both
  // ends, F-90 runde 4) keeps 24 px from the round corners; it may wrap to fit.
  type Layout = { top?: number; bottom?: number; inside: boolean; edge: number; avail: number };
  let layout: Layout | null = null;
  for (const place of ['above', 'below', 'inside'] as const) {
    for (const edge of [TAG_EDGE_PX, STAGE_CORNER_PX]) {
      const avail = Math.min(TAG_MAX_WIDTH_PX, stage.width - 2 * edge);
      const height = TAG_PAD_Y_PX + Math.max(1, Math.ceil(textWidth / avail)) * TAG_LINE_HEIGHT_PX;
      const tagTop =
        place === 'above'
          ? boxTop - TAG_GAP_PX - height
          : place === 'below'
            ? boxBottom + TAG_GAP_PX
            : Math.max(TAG_EDGE_PX, boxTop + TAG_EDGE_PX);
      if (place !== 'inside') {
        if (tagTop < TAG_EDGE_PX || tagTop + height > stage.height - TAG_EDGE_PX) break;
      }
      const nearCorner =
        tagTop < STAGE_CORNER_PX || tagTop + height > stage.height - STAGE_CORNER_PX;
      if (nearCorner && edge < STAGE_CORNER_PX) continue;
      layout = {
        ...(place === 'above' ? { bottom: stage.height - boxTop + TAG_GAP_PX } : { top: tagTop }),
        inside: place === 'inside',
        edge,
        avail,
      };
      break;
    }
    if (layout) break;
  }
  const { inside, edge, avail, ...vertical } = layout ?? {
    top: TAG_EDGE_PX,
    inside: true,
    edge: STAGE_CORNER_PX,
    avail: Math.min(TAG_MAX_WIDTH_PX, stage.width - 2 * STAGE_CORNER_PX),
  };

  // Hang from the box edge, but slide towards the middle so the tag keeps room for its whole
  // text (one line where the width allows) and both ends stay `edge` away from the sides.
  const maxOffset = Math.max(edge, stage.width - edge - Math.min(avail, textWidth));
  const offset = (edgeDistance: number) =>
    Math.min(maxOffset, Math.max(edge, edgeDistance + (inside ? TAG_EDGE_PX : 0)));
  const horizontal = anchorRight
    ? { right: offset(stage.width - boxRight) }
    : { left: offset(boxLeft) };
  return { ...vertical, ...horizontal, maxWidth: avail };
}

const GENERIC_AREA =
  /^(?:außenbereich|heizungsraum|heizungskeller|keller|kellerraum|nebengebäude|garten|hof|raum|innenraum)$/i;

/**
 * The tag on the box names the part, not the whole sentence (that stays in the caption under
 * the photo). Cut at a clause or relation word, never mid-word, no ellipsis. A first clause
 * of a single word ("Moderner, geöffneter Zählerschrank …") is joined with the next one.
 */
export function shortenDetectionTag(text: string): string {
  const clauses = text
    .split(/[,.;:()]/)
    .map((c) => c.trim())
    .filter(Boolean);
  let tag = clauses[0] ?? '';
  for (let i = 1; i < clauses.length && tag.split(/\s+/).length < 2; i++) {
    tag = `${tag} ${clauses[i]}`;
  }
  const photoPrefix =
    /^(?:foto|bild|aufnahme|detailaufnahme|nahaufnahme|übersicht)\s+(?:eines|einer|des|der|vom|von)\s+/i;
  if (photoPrefix.test(tag)) {
    // "Foto eines Typenschilds der Buderus …" -> "Typenschild Buderus …"
    tag = tag
      .replace(photoPrefix, '')
      .replace(/^(\S+?(?:schild|kasten|schrank|kessel|speicher|dach))e?s\s+(?:der|des)\s+/i, '$1 ');
  }
  tag = tag
    .replace(/\s(der|des|die|dem|den)\s(bestehenden|vorhandenen|geplanten|aktuellen)\s/gi, ' ')
    .replace(/\s(einer|eines|einem)\s/gi, ' ');
  if (tag) tag = tag[0].toUpperCase() + tag.slice(1);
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
  // A lone area word says nothing about the part: "Außenbereich mit neu gegossenem
  // Betonfundament …" -> "Außenbereich mit Betonfundament" (nouns are capitalised).
  if (GENERIC_AREA.test(tag)) {
    const after = text.match(/\smit\s+(.+)/i)?.[1] ?? '';
    const nouns = after.match(/(?:^|\s)((?:[A-ZÄÖÜ][\wäöüß-]*)(?:\s+[A-ZÄÖÜ0-9][\wäöüß-]*)?)/);
    if (nouns) tag = `${tag} mit ${nouns[1]}`;
  }
  // Never end on a joining word: "Buderus Heizkessel und" -> "Buderus Heizkessel" (F-11).
  tag = tag
    .replace(
      /(?:\s+(?:und|oder|mit|der|die|das|des|dem|den|an|am|im|auf|für|von|vom|zum|zur))+$/i,
      '',
    )
    .trim();
  return tag || text;
}

export type ScreenRect = { left: number; top: number; right: number; bottom: number };

/** Keeps a 24 px round stage corner clear of a rectangular tag. */
export const TAG_SCREEN_MARGIN_PX = 12;
const TAG_SCREEN_GAP_PX = 6;

/**
 * Final on-screen position of the tag, in pixels relative to the visible stage. Unlike the
 * layout estimate above it works from MEASURED sizes: where the box really is right now (also
 * while the photo is zoomed or dragged), how big the tag really is, and which area the round
 * buttons cover. The result is always completely inside the stage: above the box, else below,
 * else inside its top edge, then clamped; never under the buttons.
 */
export function computeTagScreenPosition(params: {
  box: ScreenRect;
  stage: { width: number; height: number };
  tag: { width: number; height: number };
  /** Area of the round buttons on the photo (relative to the stage); the tag stays out of it. */
  avoid?: ScreenRect | null;
}): { left: number; top: number } {
  const { box, stage, tag, avoid } = params;
  const m = TAG_SCREEN_MARGIN_PX;
  const maxLeft = Math.max(m, stage.width - m - tag.width);
  const maxTop = Math.max(m, stage.height - m - tag.height);
  const clampLeft = (v: number) => Math.min(maxLeft, Math.max(m, v));
  const clampTop = (v: number) => Math.min(maxTop, Math.max(m, v));

  const anchorRight = (box.left + box.right) / 2 > stage.width / 2;
  const left = clampLeft(anchorRight ? box.right - tag.width : box.left);

  const fits = (top: number) => top >= m && top + tag.height <= stage.height - m;
  const above = box.top - TAG_SCREEN_GAP_PX - tag.height;
  const below = box.bottom + TAG_SCREEN_GAP_PX;
  let top = fits(above) ? above : fits(below) ? below : clampTop(box.top + 8);

  if (avoid) {
    // With a little air around the buttons, so the tag never touches them.
    const g = TAG_SCREEN_GAP_PX;
    const overlaps =
      left < avoid.right + g &&
      left + tag.width > avoid.left - g &&
      top < avoid.bottom + g &&
      top + tag.height > avoid.top - g;
    if (overlaps) {
      const aboveButtons = avoid.top - g - tag.height - 1;
      top = aboveButtons >= m ? aboveButtons : clampTop(m);
    }
  }
  return { left: Math.round(left), top: Math.round(top) };
}

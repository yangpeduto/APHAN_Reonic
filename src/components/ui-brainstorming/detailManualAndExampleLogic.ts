import { checkAnswerPlausibility } from './answerPlausibility.ts';
import type { BrainstormChecklistItem, BrainstormEvidence } from './brainstormingData.ts';

export type ExamplePhotoKey =
  | 'hak'
  | 'meter_cabinet'
  | 'outdoor_location'
  | 'roof_overview'
  | 'roof_tile'
  | 'heating_system'
  | 'nameplate';

/**
 * Canonical keyword passed to `inferCameraGuideForItem` if the original item id/label
 * uses wording that falls through the camera modal's built-in keyword branches.
 */
export const EXAMPLE_PHOTO_GUIDE_QUERY: Record<ExamplePhotoKey, string> = {
  hak: 'hak',
  meter_cabinet: 'meter',
  outdoor_location: 'outdoor',
  roof_overview: 'roof',
  roof_tile: 'roof tile',
  heating_system: 'boiler',
  nameplate: 'nameplate',
};

const PHOTO_UNAVAILABLE_PREFIX = 'Vor Ort nicht möglich: ';

export function isSignatureChecklistItem(item: { id: string; label: string }): boolean {
  return /\b(signature|unterschrift)\b/i.test(`${item.id} ${item.label}`);
}

/**
 * True when a checklist point can only be fulfilled by an actual photo on site
 * (never by typing an answer by hand).
 */
export function isPhotoOnlyChecklistItem(
  item: { id: string; label: string },
  strictPhotoOnlyHint = false,
): boolean {
  if (isSignatureChecklistItem(item)) return false;
  if (strictPhotoOnlyHint) return true;

  const idLower = item.id.trim().toLowerCase();
  const labelTrimmed = item.label.trim();
  const labelLower = labelTrimmed.toLowerCase();

  if (
    labelLower.includes('quality check') ||
    labelLower.includes('qualitätsprüfung') ||
    labelLower.includes('fotoqualität')
  ) {
    return false;
  }

  if (
    idLower === 'hak-photo' ||
    idLower === 'outdoor-location' ||
    idLower.startsWith('photo_') ||
    idLower.startsWith('photos_')
  ) {
    return true;
  }

  if (/^fotos?\b/i.test(labelTrimmed)) return true;
  if (/^photos?\s+(of|or)\b/i.test(labelTrimmed)) return true;

  return (
    labelLower === 'heat pump location outdoors' ||
    labelLower === 'scaffolding area' ||
    labelLower.startsWith('wall penetration,') ||
    labelLower.startsWith("location of the new heat pump's indoor unit")
  );
}

export function formatManualEntryTime(now: Date = new Date()): string {
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function getInitialManualDraft(
  item: Pick<BrainstormChecklistItem, 'id' | 'label' | 'status' | 'value' | 'humanEdited'>,
  isPhotoOnly?: boolean,
): string {
  const photoOnly = isPhotoOnly ?? isPhotoOnlyChecklistItem(item);
  if (photoOnly) {
    if (item.humanEdited && item.status === 'needs_human' && item.value.length > 0) {
      const raw = item.value[0].trim();
      return raw.startsWith(PHOTO_UNAVAILABLE_PREFIX)
        ? raw.slice(PHOTO_UNAVAILABLE_PREFIX.length).trim()
        : raw;
    }
    return '';
  }

  if (item.status === 'filled' || item.humanEdited) {
    return item.value.join(', ').trim();
  }
  return '';
}

function truncateShortValue(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Returns the calm one-line German plausibility hint shown below the manual editor before saving,
 * or `null` when the draft is empty, photo-only, a signature, or plausible.
 */
export function getManualDraftPlausibilityReason(
  item: Pick<BrainstormChecklistItem, 'id' | 'label' | 'itemType'>,
  rawInput: string,
  options?: { isPhotoOnly?: boolean; now?: Date },
): string | null {
  if (isSignatureChecklistItem(item)) return null;
  const photoOnly = options?.isPhotoOnly ?? isPhotoOnlyChecklistItem(item);
  if (photoOnly) return null;
  const trimmed = (rawInput ?? '').trim();
  if (!trimmed) return null;
  const verdict = checkAnswerPlausibility(
    item,
    trimmed,
    options?.now ? { now: options.now } : undefined,
  );
  return verdict.ok ? null : verdict.reason;
}

/**
 * Applies a consultant's manual input to a checklist item:
 * - Non-photo-only items run through `checkAnswerPlausibility` (saving stays allowed because the
 *   consultant on site may know better) and become `filled` with `humanEdited: true` (confirmed,
 *   no `!` icon).
 * - Photo-only items NEVER become `filled` without a photo; they become `needs_human`
 *   with the required short reason recorded in `note` and `humanEdited: true`.
 * - Empty input or signature items return `null`.
 */
export function applyManualChecklistEntry(
  item: BrainstormChecklistItem,
  rawInput: string,
  options?: { isPhotoOnly?: boolean; now?: Date },
): BrainstormChecklistItem | null {
  if (isSignatureChecklistItem(item)) return null;

  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const photoOnly = options?.isPhotoOnly ?? isPhotoOnlyChecklistItem(item);
  const timeLabel = formatManualEntryTime(options?.now);

  if (photoOnly) {
    return {
      ...item,
      status: 'needs_human',
      shortValue: `Vor Ort nicht möglich · ${truncateShortValue(trimmed, 24)}`,
      value: [`${PHOTO_UNAVAILABLE_PREFIX}${trimmed}`],
      evidenceIds: [...item.evidenceIds],
      humanEdited: true,
      note: `Vor Ort nicht möglich (${timeLabel} Uhr): ${trimmed}`,
    };
  }

  // Every manual answer passes through the central plausibility check, while saving stays allowed.
  checkAnswerPlausibility(item, trimmed, options?.now ? { now: options.now } : undefined);

  return {
    ...item,
    status: 'filled',
    shortValue: truncateShortValue(trimmed, 42),
    value: [trimmed],
    evidenceIds: [...item.evidenceIds],
    humanEdited: true,
    note: `Vom Berater eingetragen (${timeLabel} Uhr).`,
  };
}

export function removePendingAnswersForItem<T extends { visitId: string; itemId: string }>(
  pending: readonly T[],
  visitId: string,
  itemId: string,
): T[] {
  return pending.filter((entry) => !(entry.visitId === visitId && entry.itemId === itemId));
}

function isNonPhotoMetadataQuestion(idLower: string, labelTrimmed: string): boolean {
  if (labelTrimmed.endsWith('?')) return true;
  const labelLower = labelTrimmed.toLowerCase();
  const combined = `${idLower} ${labelLower}`;

  if (
    combined.includes('quality check') ||
    combined.includes('qualitätsprüfung') ||
    combined.includes('power of attorney') ||
    combined.includes('vollmacht') ||
    combined.includes('date of birth') ||
    combined.includes('geburtsdatum') ||
    combined.includes('meter_cabinet_replacement') ||
    combined.includes('meter cabinet replacement') ||
    combined.includes('meter number') ||
    combined.includes('meter cabinet number') ||
    combined.includes('meter location') ||
    combined.includes('both meter numbers') ||
    combined.includes('zählernummer') ||
    combined.includes('main_fuse_rating') ||
    combined.includes('nennstrom') ||
    combined.includes('hp_distance') ||
    combined.includes('roof_tile_type') ||
    labelLower === 'tile type' ||
    combined.includes('ziegeltyp') ||
    combined.includes('roof pitch') ||
    combined.includes('dachneigung') ||
    combined.includes('more information') ||
    combined.includes('anything else') ||
    combined.includes('cable_route') ||
    combined.includes('leitungsweg') ||
    combined.includes('heat-distribution') ||
    combined.includes('heating_distribution') ||
    combined.includes('wärmeverteilung') ||
    combined.includes('desired_charging') ||
    combined.includes('ladeleistung') ||
    combined.includes('implementation_timeline') ||
    combined.includes('listed_building') ||
    combined.includes('denkmalschutz') ||
    combined.includes('ownership') ||
    combined.includes('14a enwg') ||
    combined.includes('control box') ||
    combined.includes('steuerbox') ||
    combined.includes('existing pv') ||
    combined.includes('existing system') ||
    combined.includes('scaffolding') ||
    combined.includes('gerüst') ||
    combined.includes('wall penetration') ||
    combined.includes('wanddurchbruch') ||
    combined.includes('indoor unit') ||
    combined.includes('inneneinheit') ||
    combined.includes('solar thermal') ||
    combined.includes('solarthermie')
  ) {
    return true;
  }

  return false;
}

/**
 * Matches a checklist item (German or English, demo or official Reonic UUID item)
 * to one of the 7 offline-bundled example photos. Returns `null` when no photo fits.
 */
export function matchExamplePhotoKey(item: { id: string; label: string }): ExamplePhotoKey | null {
  if (isSignatureChecklistItem(item)) return null;

  const idLower = item.id.trim().toLowerCase();
  const labelTrimmed = item.label.trim();
  if (isNonPhotoMetadataQuestion(idLower, labelTrimmed)) return null;

  const labelLower = labelTrimmed.toLowerCase();
  const combined = `${idLower} ${labelLower}`;

  if (combined.includes('nameplate') || combined.includes('typenschild')) {
    return 'nameplate';
  }

  if (
    /\bhak\b/.test(combined) ||
    combined.includes('hak-') ||
    combined.includes('hausanschluss') ||
    combined.includes('service connection') ||
    combined.includes('service_connection') ||
    combined.includes('house_connection') ||
    combined.includes('house connection')
  ) {
    return 'hak';
  }

  if (
    combined.includes('meter cabinet') ||
    combined.includes('meter_cabinet') ||
    combined.includes('meter-cabinet') ||
    combined.includes('zählerschrank') ||
    combined.includes('zaehlerschrank') ||
    /\bphotos?\s+of\s+meter\b/.test(labelLower) ||
    /\bfotos?\s+vom\s+zähler\b/.test(labelLower)
  ) {
    return 'meter_cabinet';
  }

  if (
    combined.includes('outdoor') ||
    combined.includes('aufstellort') ||
    combined.includes('hp_location') ||
    combined.includes('außenaufstellort')
  ) {
    return 'outdoor_location';
  }

  if (
    combined.includes('roof_tile') ||
    combined.includes('roof tile') ||
    combined.includes('dachziegel') ||
    combined.includes('ziegelprofil')
  ) {
    return 'roof_tile';
  }

  if (
    combined.includes('roof') ||
    combined.includes('dachfläche') ||
    combined.includes('dachflaeche') ||
    combined.includes('hauptdach') ||
    combined.includes('dacheindeckung')
  ) {
    return 'roof_overview';
  }

  if (
    combined.includes('heating_system') ||
    combined.includes('heating system') ||
    combined.includes('heizungsanlage') ||
    combined.includes('heizkessel') ||
    combined.includes('wärmeerzeuger') ||
    combined.includes('boiler') ||
    combined.includes('warmwasserspeicher') ||
    combined.includes('storage tank')
  ) {
    return 'heating_system';
  }

  return null;
}

/**
 * Returns the example photo key only when the checklist point currently lacks a photo
 * (`status !== 'filled'`, not a two-source conflict, not manually deferred, and no photo evidence).
 */
export function shouldShowExamplePhoto(
  item: Pick<BrainstormChecklistItem, 'id' | 'label' | 'status' | 'evidenceIds' | 'humanEdited'>,
  evidenceMap: Record<string, Pick<BrainstormEvidence, 'type'>>,
): ExamplePhotoKey | null {
  if (item.status === 'filled' || item.status === 'conflict') return null;
  if (item.humanEdited && item.status === 'needs_human') return null;

  const hasPhotoEvidence = item.evidenceIds.some((id) => evidenceMap[id]?.type === 'photo');
  if (hasPhotoEvidence) return null;

  return matchExamplePhotoKey(item);
}

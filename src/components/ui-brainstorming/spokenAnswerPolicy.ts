import type { Status } from '../../domain.ts';

const TRADE_ABBREVIATIONS: [RegExp, string][] = [
  [/\bFBH\b/g, 'Fußbodenheizung'],
  [/\bHK\b/g, 'Heizkörper'],
  [/\bDLE\b/g, 'Durchlauferhitzer'],
  [/\bWW\b/g, 'Warmwasser'],
  [/\bWP\b/g, 'Wärmepumpe'],
  [/\bHAK\b/g, 'Hausanschlusskasten'],
];

/**
 * Expands trade abbreviations ("FBH", "HK (OG)") into readable German component names.
 * Floor abbreviations (EG, OG, DG, KG) stay concise.
 */
export function expandTradeAbbreviations(text: string): string {
  return TRADE_ABBREVIATIONS.reduce((out, [pattern, word]) => out.replace(pattern, word), text);
}

/**
 * Decides whether a verified `filled` voice patch ticks off immediately or waits as a proposal:
 * - Unanswered open items (`status === 'missing'`) and explicitly re-asked items (`askAgainItemId`)
 *   tick off immediately so the checklist and question card advance without manual friction.
 * - Existing answers or prior review flags (`status !== 'missing'` with an existing value) wait for
 *   consultant confirmation (`OK` / `vorher …`) so prior values are never silently overwritten.
 */
export function shouldHoldSpokenPatchForConfirmation(
  beforeItem: {
    id: string;
    status: Status;
    value: string[];
    shortValue: string;
    humanEdited?: boolean;
  },
  patch: {
    itemId: string;
    nextStatus: Status;
    proposedValue: string;
    shortValue: string;
    protectedHumanEdit?: boolean;
    photoStillRequired?: boolean;
  },
  askAgainItemId?: string | null,
): boolean {
  if (beforeItem.humanEdited) return false;
  if (patch.nextStatus !== 'filled' || patch.protectedHumanEdit || patch.photoStillRequired) {
    return false;
  }

  const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const expandedProposed = expandTradeAbbreviations(patch.proposedValue);
  const expandedShort = expandTradeAbbreviations(patch.shortValue || patch.proposedValue);
  const repeatsCurrentAnswer =
    beforeItem.status === 'filled' &&
    (beforeItem.value.some(
      (v) => sameText(v, patch.proposedValue) || sameText(v, expandedProposed),
    ) ||
      sameText(beforeItem.shortValue, patch.shortValue) ||
      sameText(beforeItem.shortValue, expandedShort));
  if (repeatsCurrentAnswer) return false;

  if (beforeItem.status === 'missing' || askAgainItemId === beforeItem.id) {
    return false;
  }

  return beforeItem.value.length > 0;
}

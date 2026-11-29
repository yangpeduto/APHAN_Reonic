import type { BrainstormChecklistItem } from './brainstormingData.ts';

/**
 * The local example visit (Demo) uses short UI ids; the pipeline answers with Reonic schema ids.
 * These aliases let a later analysis find the matching local point.
 */
export const UI_TO_SCHEMA_ID_ALIASES: Record<string, string[]> = {
  'hot-water': ['hot-water', 'hot_water_supply', 'b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a'],
  'hak-photo': ['hak-photo', 'photo_house_connection_box', '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287'],
  'meter-cabinet': [
    'meter-cabinet',
    'meter_cabinet_replacement',
    'photo_meter_cabinet',
    '9b1143a1-f60c-4c6a-8344-c20a9f6817ee',
    '9e18fc3f-02f8-4064-bc94-9179ee9393de',
  ],
  'outdoor-location': [
    'outdoor-location',
    'photos_hp_location',
    'hp_outdoor_location',
    'aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9',
  ],
  'heat-distribution': ['heat-distribution', 'heating_distribution'],
  nameplate: [
    'nameplate',
    'photos_heating_system',
    'current_heating_system',
    '1c1070c9-1532-4fcd-bc3c-a12f0ea383b0',
  ],
  'roof-main': [
    'roof-main',
    'roof_tile_type',
    'photo_roof_overview',
    '1aa2942f-cf3c-4dbc-bd41-354d75390a11',
    '8386b490-4831-4fd2-b8b1-2b2029872d15',
    'd9a11fbf-48f0-41ce-a06a-4ff3ad12a64b',
  ],
  'roof-garage': ['roof-garage', 'roof_asbestos_check'],
};

/** Label of the local example visit. It is a demo and must stay marked as one. */
export const DEMO_SOURCE_LABEL = 'Beispielfall · Demo (Fallback)';

export function isDemoSourceLabel(label: string | undefined | null): boolean {
  return typeof label === 'string' && label.startsWith('Beispielfall');
}

/**
 * Source label after a sync: a demo visit stays labelled as demo even when live results were
 * mixed in, everything else shows where the latest analysis came from.
 */
export function sourceLabelAfterSync(previous: string, incoming: string): string {
  return isDemoSourceLabel(previous) ? previous : incoming;
}

function unionIds(first: string[], second: string[]): string[] {
  return Array.from(new Set([...first, ...second]));
}

function matchesId(local: BrainstormChecklistItem, incomingId: string): boolean {
  if (local.id === incomingId) return true;
  return UI_TO_SCHEMA_ID_ALIASES[local.id]?.includes(incomingId) ?? false;
}

function conflictHint(incoming: BrainstormChecklistItem): string {
  return `Hinweis aus Neu-Analyse: ${incoming.note}`;
}

/**
 * Merges the checklist of a fresh `/api/analyze` answer into the checklist the consultant sees.
 *
 * A sync after a new photo or video only ever adds knowledge (`docs/CONTRACT.md`):
 * - human corrections (`humanEdited`) are kept; a new conflict on them is shown as a note,
 * - a point with a status other than `missing` never falls back to `missing`,
 * - an open conflict stays visible until a human resolves it,
 * - evidence is never dropped: the consultant's own photo assignment stays on the chosen point,
 * - local points the server does not know are kept.
 *
 * Otherwise the newer server result wins for status and value.
 */
export function mergeSyncedChecklist(
  current: BrainstormChecklistItem[],
  incoming: BrainstormChecklistItem[],
): BrainstormChecklistItem[] {
  const consumed = new Set<number>();

  const findLocal = (incomingId: string): BrainstormChecklistItem | undefined => {
    let idx = current.findIndex((c, i) => !consumed.has(i) && c.id === incomingId);
    if (idx < 0) idx = current.findIndex((c, i) => !consumed.has(i) && matchesId(c, incomingId));
    if (idx < 0) return undefined;
    consumed.add(idx);
    return current[idx];
  };

  const merged = incoming.map((next): BrainstormChecklistItem => {
    const local = findLocal(next.id);
    if (!local) return next;

    const evidenceIds = unionIds(local.evidenceIds, next.evidenceIds);

    if (local.humanEdited) {
      const hint = conflictHint(next);
      const note =
        next.status === 'conflict' && !local.note.includes(hint)
          ? `${local.note} (${hint})`
          : local.note;
      return { ...local, itemType: local.itemType ?? next.itemType, evidenceIds, note };
    }

    if (next.status === 'missing') {
      return { ...local, itemType: local.itemType ?? next.itemType, evidenceIds };
    }

    if (local.status === 'conflict' && next.status !== 'conflict') {
      return { ...local, itemType: local.itemType ?? next.itemType, evidenceIds };
    }

    const keepPending =
      next.status !== 'filled' && local.pendingAudioEvidenceState !== undefined
        ? {
            pendingAudioEvidenceAtSeconds: local.pendingAudioEvidenceAtSeconds,
            pendingAudioEvidenceState: local.pendingAudioEvidenceState,
          }
        : {};

    return { ...next, ...keepPending, evidenceIds };
  });

  const untouchedLocal = current.filter((_, i) => !consumed.has(i));
  return [...merged, ...untouchedLocal];
}

export type LatestRequestGate = {
  /** Starts a request; `isLatest()` is false as soon as a newer request started or `invalidate` ran. */
  begin: () => { isLatest: () => boolean };
  /** Drops every running request, e.g. when another visit or test case replaces the checklist. */
  invalidate: () => void;
};

/**
 * Photo sync and video import both call `/api/analyze`. Only the answer of the request that
 * started last may change the checklist; an older answer that arrives late is dropped.
 */
export function createLatestRequestGate(): LatestRequestGate {
  let seq = 0;
  return {
    begin() {
      const id = ++seq;
      return { isLatest: () => id === seq };
    },
    invalidate() {
      seq += 1;
    },
  };
}

/**
 * The server takes at most ~24 MB of inline photos per request. Photos are given newest first;
 * the newest ones that fit are sent. Older photos that are left out lose nothing: their evidence
 * is already on the checklist and `mergeSyncedChecklist` keeps it.
 */
export function pickPhotosWithinBudget<T extends { base64Data?: string }>(
  newestFirst: T[],
  maxCount = 18,
  maxBase64Chars = 20 * 1024 * 1024,
): T[] {
  const picked: T[] = [];
  let total = 0;
  for (const photo of newestFirst) {
    if (picked.length >= maxCount) break;
    const size = photo.base64Data?.length ?? 0;
    if (total + size > maxBase64Chars) continue;
    picked.push(photo);
    total += size;
  }
  return picked;
}

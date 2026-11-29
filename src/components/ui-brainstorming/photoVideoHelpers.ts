import type { PhotoQualityReport } from '../photoQuality.ts';
import type {
  PipelineItemResult,
  SiteVisitPipelineResult,
  VideoIngestResponse,
} from '../../pipeline/types.ts';
import type { BrainstormChecklistItem, BrainstormEvidence } from './brainstormingData.ts';
import {
  MANUAL_KEPT_PHOTO_SUBTITLE,
  getItemDisplayLabel,
  isPhotoChecklistItem,
  isRawImageFilename,
  isSignatureItem,
  localizePhotoObservation,
} from './visitCaseHelpers.ts';

export const KEPT_FILE_PREFIX = 'kept-';

const ENGLISH_SCALAR_VALUE_TRANSLATIONS: Record<string, string> = {
  'flat tile': 'Flachziegel',
  pantile: 'Ton-Hohlpfannen',
  'frankfurt pan': 'Frankfurter Pfanne',
  'beaver tail': 'Biberschwanzziegel',
  'hot water storage tank': 'Warmwasserspeicher',
  'instantaneous water heater': 'Durchlauferhitzer',
  'combi boiler': 'Kombitherme',
  'heat pump boiler': 'Brauchwasser-Wärmepumpe',
  'owner and primary residence': 'Eigentümer (Hauptwohnsitz)',
  yes: 'Ja',
  no: 'Nein',
};

function cleanUiText(text: string): string {
  return text
    .replace(/\s+[—–]\s+|—|–/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function truncateClean(text: string, maxLen = 42): string {
  const clean = cleanUiText(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function isKeptAnywayCapture(
  file: { name: string },
  options?: { keepAnyway?: boolean },
): boolean {
  if (options?.keepAnyway) return true;
  return file.name.toLowerCase().startsWith(KEPT_FILE_PREFIX);
}

export function markFileAsKeptAnyway(file: File): File {
  if (file.name.toLowerCase().startsWith(KEPT_FILE_PREFIX)) return file;
  return new File([file], `${KEPT_FILE_PREFIX}${file.name}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

export function isDemoPhotoFileName(name: string): boolean {
  const lower = name.toLowerCase().replace(/^kept-/, '');
  return lower.startsWith('demo-') || lower.startsWith('beispiel-');
}

export function formatVideoClock(atSeconds: number): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(atSeconds) ? atSeconds : 0));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function formatVideoTimestampLabel(atSeconds: number): string {
  return `Video ${formatVideoClock(atSeconds)}`;
}

/**
 * Preserves `frames[].atSeconds` from `/api/video-ingest` under both `photoId` and `fileName`
 * so downstream `/api/analyze` evidence items resolve their exact video second.
 */
export function buildVideoFrameSecondsMap(
  ingested: Pick<VideoIngestResponse, 'frames' | 'photos'>,
  existing: Record<string, number> = {},
): Record<string, number> {
  const next: Record<string, number> = { ...existing };
  const fileByPhotoId = new Map(ingested.photos.map((p) => [p.id, p.fileName]));
  for (const frame of ingested.frames) {
    next[frame.photoId] = frame.atSeconds;
    const fileName = fileByPhotoId.get(frame.photoId);
    if (fileName) {
      next[fileName] = frame.atSeconds;
    }
  }
  return next;
}

function stripTrailingGenericVerbs(text: string): string {
  return text
    .replace(
      /\s+(?:im\s+\S+foto\s+)?(?:klar\s+|eindeutig\s+)?(?:erkennbar|sichtbar|vorhanden)\.?$/i,
      '',
    )
    .replace(/\.$/, '')
    .trim();
}

/**
 * Extracts a human-readable value or concise German component description for a photo checklist
 * item strictly from the pipeline evaluation (never from speaking filenames). Falls back to
 * `"Foto vorhanden"`.
 */
export function derivePhotoItemValueFromEvaluation(
  rawItem: PipelineItemResult | undefined,
  fallbackValues: readonly string[],
  result: SiteVisitPipelineResult,
): { value: string[]; shortValue: string } {
  const nonFilenameValues = fallbackValues
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && !isRawImageFilename(v))
    .map((v) => ENGLISH_SCALAR_VALUE_TRANSLATIONS[v.toLowerCase()] ?? cleanUiText(v));

  if (nonFilenameValues.length > 0) {
    const joined = nonFilenameValues.join(' · ');
    return {
      value: nonFilenameValues,
      shortValue: truncateClean(joined, 42),
    };
  }

  const photoEvidences = (rawItem?.evidence ?? []).filter(
    (ev): ev is Extract<PipelineItemResult['evidence'][number], { type: 'photo' }> =>
      ev.type === 'photo',
  );

  // 1. Direct observation from the pipeline's photo fact / slot evaluation
  const localizedObservations: string[] = [];
  for (const ev of photoEvidences) {
    const loc = localizePhotoObservation(ev.observation);
    if (
      loc &&
      loc !== 'Originalaufnahme' &&
      loc !== 'Foto vorhanden' &&
      !loc.includes('bitte neu aufnehmen')
    ) {
      const concise = stripTrailingGenericVerbs(cleanUiText(loc));
      if (concise && !localizedObservations.includes(concise)) {
        localizedObservations.push(concise);
      }
    }
  }

  if (localizedObservations.length > 0) {
    const primary =
      localizedObservations.length > 1
        ? localizedObservations.slice(0, 2).join(' · ')
        : localizedObservations[0]!;
    return {
      value: [primary],
      shortValue: truncateClean(primary, 42),
    };
  }

  // 2. Non-boolean scalar value extracted from the exact same photoId on a sibling field
  const linkedPhotoIds = new Set(photoEvidences.map((ev) => ev.photoId));
  if (linkedPhotoIds.size > 0) {
    for (const sibling of result.items) {
      if (sibling.id === rawItem?.id || sibling.type === 'Image' || sibling.type === 'Title') {
        continue;
      }
      if (sibling.status !== 'filled' || sibling.value.length === 0) continue;
      const sharesPhoto = sibling.evidence.some(
        (ev) => ev.type === 'photo' && linkedPhotoIds.has(ev.photoId),
      );
      if (!sharesPhoto) continue;
      const scalar = sibling.value
        .map((v) => v.trim())
        .filter((v) => v.length > 0 && !/^(yes|no|ja|nein)$/i.test(v) && !isRawImageFilename(v))
        .map((v) => ENGLISH_SCALAR_VALUE_TRANSLATIONS[v.toLowerCase()] ?? cleanUiText(v));
      if (scalar.length > 0) {
        const joined = scalar.join(' · ');
        return {
          value: [joined],
          shortValue: truncateClean(joined, 42),
        };
      }
    }

    // 3. Triage summary from step 1 (ignoring generic filename placeholders)
    for (const tr of result.photoTriage) {
      if (!linkedPhotoIds.has(tr.photoId) || !tr.qualityPassed) continue;
      const loc = localizePhotoObservation(tr.summary);
      if (loc && loc !== 'Originalaufnahme' && loc !== 'Foto vorhanden') {
        const concise = stripTrailingGenericVerbs(cleanUiText(loc));
        if (concise) {
          return {
            value: [concise],
            shortValue: truncateClean(concise, 42),
          };
        }
      }
    }
  }

  return {
    value: ['Foto vorhanden'],
    shortValue: 'Foto vorhanden',
  };
}

/**
 * Formats the confirmed value shown inside `.ap-confirmed-box` in the detail card, guaranteeing
 * that raw image filenames never appear in visible UI text.
 */
export function formatChecklistConfirmedValue(
  item: BrainstormChecklistItem,
  evidenceMap: Record<string, BrainstormEvidence>,
): string {
  const cleanValues = item.value
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && !isRawImageFilename(v))
    .map((v) => ENGLISH_SCALAR_VALUE_TRANSLATIONS[v.toLowerCase()] ?? cleanUiText(v));

  if (cleanValues.length > 0) {
    return cleanValues.join(' · ');
  }

  for (const evId of item.evidenceIds) {
    const ev = evidenceMap[evId];
    if (ev?.type !== 'photo') continue;
    const loc = localizePhotoObservation(ev.boxLabel);
    if (
      loc &&
      loc !== 'Originalaufnahme' &&
      loc !== 'Foto vorhanden' &&
      !loc.includes('bitte neu aufnehmen')
    ) {
      return stripTrailingGenericVerbs(cleanUiText(loc));
    }
  }

  return isPhotoChecklistItem(item) ? 'Foto vorhanden' : cleanUiText(item.shortValue || 'Belegt');
}

export type LocalPhotoAssignmentResult = {
  items: BrainstormChecklistItem[];
  evidenceId: string;
  evidence: BrainstormEvidence;
  linkedItemId: string;
};

/**
 * Pure state update when a captured or Demo photo is assigned to a checklist item:
 * - `keepAnyway: true` (even when `report.status === 'warn'`): marks the item as
 *   `status: 'needs_human'`, `humanEdited: true`, `shortValue: 'Foto · manuell übernommen'`,
 *   per `docs/CONTRACT.md` (unreadable/warned photo is not a verified `filled` proof, while
 *   `humanEdited: true` protects the consultant's conscious decision across server syncs).
 * - Normal `good` capture: sets clean German component description (if recognized) or
 *   `"Foto vorhanden"` without leaking filenames.
 */
export function applyLocalPhotoCaptureToState(params: {
  items: BrainstormChecklistItem[];
  captureId: string;
  fileName: string;
  url: string;
  report: PhotoQualityReport;
  linkedItemId: string;
  isStrictPhotoSlot: (item: BrainstormChecklistItem) => boolean;
  keepAnyway?: boolean;
  recognizedComponent?: string;
}): LocalPhotoAssignmentResult {
  const {
    items,
    captureId,
    fileName,
    url,
    report,
    linkedItemId,
    isStrictPhotoSlot,
    keepAnyway = false,
    recognizedComponent,
  } = params;

  const evId = `ev-local-${captureId}`;
  const targetItem = items.find((it) => it.id === linkedItemId);
  const itemDisplayTitle = targetItem ? getItemDisplayLabel(targetItem) : 'Aufnahme';
  const isDemo = isDemoPhotoFileName(fileName);
  const cleanedComponent = recognizedComponent
    ? cleanUiText(recognizedComponent)
        .replace(/\b[a-z0-9_.-]+\.(?:jpe?g|png|webp)\b/gi, '')
        .trim()
    : '';

  if (keepAnyway) {
    const issueSummary =
      report.status === 'warn' && report.summary ? cleanUiText(report.summary) : 'Warnung';
    const evidence: BrainstormEvidence = {
      id: evId,
      type: 'photo',
      title: `${isDemo ? 'Demo-Foto' : 'Vor-Ort-Foto'} · ${itemDisplayTitle}`,
      slotLabel: isDemo ? 'Demo · Manuell übernommen' : 'Kamera · Manuell übernommen',
      customImageUrl: url,
      boxLabel: isDemo ? 'Demo · Manuell übernommen' : 'Manuell übernommen',
      boxTone: 'warn',
    };

    const nextItems = items.map((it) => {
      if (it.id !== linkedItemId) return it;
      const updatedEvidenceIds = [evId, ...it.evidenceIds.filter((id) => id !== evId)];
      return {
        ...it,
        status: 'needs_human' as const,
        shortValue: MANUAL_KEPT_PHOTO_SUBTITLE,
        value: [MANUAL_KEPT_PHOTO_SUBTITLE],
        evidenceIds: updatedEvidenceIds,
        humanEdited: true,
        note: isDemo
          ? `Demo: Foto trotz Hinweis (${issueSummary}) manuell übernommen.`
          : `Foto trotz Hinweis (${issueSummary}) manuell übernommen.`,
      };
    });

    return { items: nextItems, evidenceId: evId, evidence, linkedItemId };
  }

  const valueText = cleanedComponent || 'Foto vorhanden';
  const shortValueText = isDemo
    ? `Demo · ${truncateClean(valueText, 34)}`
    : truncateClean(valueText, 42);

  const evidence: BrainstormEvidence = {
    id: evId,
    type: 'photo',
    title: `${isDemo ? 'Demo-Foto' : 'Vor-Ort-Foto'} · ${itemDisplayTitle}`,
    slotLabel: isDemo ? 'Demo · Testfoto' : 'Foto 01',
    customImageUrl: url,
    boxLabel: cleanedComponent
      ? isDemo
        ? `Demo · ${cleanedComponent}`
        : cleanedComponent
      : isDemo
        ? `Demo · ${itemDisplayTitle}`
        : itemDisplayTitle,
    boxTone: 'ok',
  };

  const nextItems = items.map((it) => {
    if (it.id !== linkedItemId) return it;
    const updatedEvidenceIds = [evId, ...it.evidenceIds.filter((id) => id !== evId)];
    if (
      it.status === 'missing' ||
      (it.status === 'needs_human' && isStrictPhotoSlot(it) && !it.humanEdited)
    ) {
      return {
        ...it,
        status: 'filled' as const,
        shortValue: shortValueText,
        value: [valueText],
        evidenceIds: updatedEvidenceIds,
        humanEdited: false,
        note: isDemo ? 'Demo: Testfoto geprüft, Auswertung mit Server läuft.' : '',
      };
    }
    return {
      ...it,
      evidenceIds: updatedEvidenceIds,
    };
  });

  return { items: nextItems, evidenceId: evId, evidence, linkedItemId };
}

/**
 * Copies `box_2d` and localized server observations onto matching `ev-local-*` entries that point
 * to the exact same `customImageUrl`, so the active stage immediately renders the server's
 * bounding box while keeping any `Demo` marker intact.
 */
export function mergeServerEvidenceIntoLocalMap(
  prevMap: Record<string, BrainstormEvidence>,
  incomingMap: Record<string, BrainstormEvidence>,
): Record<string, BrainstormEvidence> {
  const merged: Record<string, BrainstormEvidence> = { ...prevMap, ...incomingMap };
  const serverPhotos = Object.values(incomingMap).filter(
    (ev) => ev.type === 'photo' && Boolean(ev.customImageUrl),
  );

  for (const [id, existing] of Object.entries(prevMap)) {
    if (!id.startsWith('ev-local-') || existing.type !== 'photo' || !existing.customImageUrl) {
      continue;
    }
    const matchingServer =
      serverPhotos.find((s) => s.customImageUrl === existing.customImageUrl && Boolean(s.box_2d)) ??
      serverPhotos.find((s) => s.customImageUrl === existing.customImageUrl);
    if (!matchingServer) continue;

    const isDemo = /^Demo\b/i.test(existing.slotLabel);
    const serverObs = localizePhotoObservation(matchingServer.boxLabel);
    const nextBoxLabel =
      serverObs && serverObs !== 'Originalaufnahme'
        ? isDemo
          ? `Demo · ${serverObs}`
          : serverObs
        : existing.boxLabel;

    merged[id] = {
      ...existing,
      ...(matchingServer.box_2d ? { box_2d: matchingServer.box_2d } : {}),
      ...(matchingServer.boxTone && existing.boxTone !== 'warn'
        ? { boxTone: matchingServer.boxTone }
        : {}),
      boxLabel: nextBoxLabel,
    };
  }

  return merged;
}

/**
 * Filters duplicate photo evidence IDs on a single item when both `ev-local-*` and `ev-photo-*`
 * point to the identical `customImageUrl`, avoiding two identical tabs in `.ap-source-pills`.
 */
export function deduplicateVisibleEvidenceIds(
  evidenceIds: readonly string[],
  evidenceMap: Record<string, BrainstormEvidence>,
): string[] {
  const seenPhotoUrls = new Set<string>();
  const result: string[] = [];
  for (const id of evidenceIds) {
    const ev = evidenceMap[id];
    if (!ev) continue;
    if (ev.type === 'photo' && ev.customImageUrl) {
      if (seenPhotoUrls.has(ev.customImageUrl)) continue;
      seenPhotoUrls.add(ev.customImageUrl);
    }
    result.push(id);
  }
  return result;
}

/**
 * Picks the target photo item for "Demo-Foto für diesen Punkt":
 * uses `selectedItem` when it is already a photo slot, otherwise picks the next open photo slot.
 */
export function pickTargetPhotoItemForDemo(
  scopedItems: readonly BrainstormChecklistItem[],
  selectedItem?: BrainstormChecklistItem,
): BrainstormChecklistItem | undefined {
  if (selectedItem && !isSignatureItem(selectedItem) && isPhotoChecklistItem(selectedItem)) {
    return selectedItem;
  }
  return (
    scopedItems.find(
      (it) => !isSignatureItem(it) && isPhotoChecklistItem(it) && it.status === 'missing',
    ) ??
    scopedItems.find(
      (it) => !isSignatureItem(it) && isPhotoChecklistItem(it) && it.status !== 'filled',
    ) ??
    scopedItems.find((it) => !isSignatureItem(it) && isPhotoChecklistItem(it))
  );
}

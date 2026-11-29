import assert from 'node:assert/strict';
import test from 'node:test';
import tc03Snapshot from '../data/test-cases/TC-03-old-meter-cabinet/live-result.json' with { type: 'json' };
import tc04Snapshot from '../data/test-cases/TC-04-hot-water-conflict/live-result.json' with { type: 'json' };
import type { PhotoQualityReport } from '../src/components/photoQuality.ts';
import type { SiteVisitPipelineResult } from '../src/pipeline/types.ts';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import { mergeSyncedChecklist } from '../src/components/ui-brainstorming/checklistSyncMerge.ts';
import {
  applyLocalPhotoCaptureToState,
  buildVideoFrameSecondsMap,
  deduplicateVisibleEvidenceIds,
  formatChecklistConfirmedValue,
  formatVideoTimestampLabel,
  isKeptAnywayCapture,
  markFileAsKeptAnyway,
  mergeServerEvidenceIntoLocalMap,
  pickTargetPhotoItemForDemo,
} from '../src/components/ui-brainstorming/photoVideoHelpers.ts';
import { adaptPipelineResultForUi } from '../src/components/ui-brainstorming/studioPipelineBridge.ts';
import {
  MANUAL_KEPT_PHOTO_SUBTITLE,
  VIDEO_ANALYZING_SUBTITLE,
  formatEvidencePillLabel,
  getChecklistRowSubtitle,
  getDetailStatusEyebrow,
  getItemDisplayLabel,
} from '../src/components/ui-brainstorming/visitCaseHelpers.ts';

const FILENAME_PATTERN = /\b[a-z0-9_.-]+\.(?:jpe?g|png|webp|heic|mp4|mov|webm)\b/i;

function makePhotoItem(
  overrides: Partial<BrainstormChecklistItem> & { id: string; label: string },
): BrainstormChecklistItem {
  return {
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    itemType: 'Image',
    shortValue: 'Foto fehlt',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...overrides,
  };
}

const WARN_BLURRY_REPORT: PhotoQualityReport = {
  status: 'warn',
  issues: ['blurry'],
  summary: 'Unscharf / verwackelt',
  guidance: 'Handy ruhig halten.',
  metrics: { width: 1280, height: 960, brightness: 80, sharpness: 24, glareRatio: 0 },
};

test('Wert statt Dateiname: TC-03 und TC-04 Foto-Punkte zeigen erkannte Bauteilbeschreibung statt Dateinamen', () => {
  for (const [caseId, snap] of [
    ['TC-03-old-meter-cabinet', tc03Snapshot],
    ['TC-04-hot-water-conflict', tc04Snapshot],
  ] as const) {
    const mapped = adaptPipelineResultForUi(snap as unknown as SiteVisitPipelineResult, {
      testCaseId: caseId,
      isSnapshot: true,
    });

    const filledImages = mapped.items.filter(
      (it) => it.itemType === 'Image' && it.status === 'filled',
    );
    assert.ok(filledImages.length >= 4, `${caseId}: erwartet belegte Foto-Punkte`);

    for (const item of filledImages) {
      const subtitle = getChecklistRowSubtitle(item);
      const confirmedBox = formatChecklistConfirmedValue(item, mapped.evidenceMap);

      assert.doesNotMatch(
        subtitle,
        FILENAME_PATTERN,
        `${caseId} ${item.label}: Dateiname im Untertitel: ${subtitle}`,
      );
      assert.doesNotMatch(
        confirmedBox,
        FILENAME_PATTERN,
        `${caseId} ${item.label}: Dateiname in Detail-Box: ${confirmedBox}`,
      );
      assert.doesNotMatch(
        item.shortValue,
        FILENAME_PATTERN,
        `${caseId} ${item.label}: Dateiname in shortValue: ${item.shortValue}`,
      );
      for (const v of item.value) {
        assert.doesNotMatch(
          v,
          FILENAME_PATTERN,
          `${caseId} ${item.label}: Dateiname in value: ${v}`,
        );
      }
      assert.doesNotMatch(subtitle, /[—–]/, 'keine Gedankenstriche im Untertitel');

      for (const evId of item.evidenceIds) {
        const ev = mapped.evidenceMap[evId];
        if (!ev) continue;
        const pill = formatEvidencePillLabel(ev);
        assert.doesNotMatch(pill, FILENAME_PATTERN, `Dateiname in Beleg-Tab: ${pill}`);
      }
    }

    // Concrete spot checks: real evaluated descriptions appear instead of generic placeholders
    if (caseId === 'TC-04-hot-water-conflict') {
      const meterPhoto = filledImages.find((i) => i.label === 'Photos of the meter cabinet');
      assert.ok(meterPhoto);
      assert.equal(getItemDisplayLabel(meterPhoto), 'Zählerschrank');
      assert.match(getChecklistRowSubtitle(meterPhoto), /Zählerschrank/i);

      const heatingPhoto = filledImages.find(
        (i) => i.label === 'Photos of the current heating system',
      );
      assert.ok(heatingPhoto);
      assert.match(getChecklistRowSubtitle(heatingPhoto), /Gastherme|Vitodens|Typenschild/i);
    }
  }
});

test('Wert statt Dateiname: Fallback auf "Foto vorhanden", wenn nur Dateinamen ohne Beobachtung vorliegen', () => {
  const itemWithRawFiles = makePhotoItem({
    id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
    label: 'Photo of the service connection box',
    status: 'filled',
    shortValue: 'upload-1-IMG_4829.jpg',
    value: ['upload-1-IMG_4829.jpg', 'rundgang-t0004s.jpg'],
    evidenceIds: ['ev-raw'],
  });
  const evMap: Record<string, BrainstormEvidence> = {
    'ev-raw': {
      id: 'ev-raw',
      type: 'photo',
      title: 'upload-1-IMG_4829.jpg',
      slotLabel: 'Foto 01 · upload-1-IMG_4829.jpg',
      boxLabel: 'upload-1-IMG_4829.jpg',
    },
  };

  assert.equal(getChecklistRowSubtitle(itemWithRawFiles), 'Foto vorhanden');
  assert.equal(formatChecklistConfirmedValue(itemWithRawFiles, evMap), 'Foto vorhanden');
  assert.equal(formatEvidencePillLabel(evMap['ev-raw']!), 'Foto 01');
});

test('Behalten-Zuordnung: Lokal abgelehntes Foto wird mit Kennzeichen gespeichert, dem Punkt als "Foto · manuell übernommen" zugeordnet und überlebt Server-Sync', () => {
  const rawFile = new File([new Uint8Array([1, 2, 3])], 'zaehlerschrank-unscharf.jpg', {
    type: 'image/jpeg',
  });
  assert.equal(isKeptAnywayCapture(rawFile), false);
  assert.equal(isKeptAnywayCapture(rawFile, { keepAnyway: true }), true);

  const markedFile = markFileAsKeptAnyway(rawFile);
  assert.equal(markedFile.name, 'kept-zaehlerschrank-unscharf.jpg');
  assert.equal(isKeptAnywayCapture(markedFile), true);

  const initialItems: BrainstormChecklistItem[] = [
    makePhotoItem({
      id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
      label: 'Photo of the service connection box',
      status: 'missing',
    }),
  ];

  const assigned = applyLocalPhotoCaptureToState({
    items: initialItems,
    captureId: 'cap-keep-1',
    fileName: markedFile.name,
    url: 'blob:kept-hak-1',
    report: WARN_BLURRY_REPORT,
    linkedItemId: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
    isStrictPhotoSlot: () => true,
    keepAnyway: isKeptAnywayCapture(markedFile),
  });

  const updated = assigned.items[0]!;
  assert.equal(updated.status, 'needs_human');
  assert.equal(updated.humanEdited, true);
  assert.equal(updated.shortValue, MANUAL_KEPT_PHOTO_SUBTITLE);
  assert.deepEqual(updated.value, ['Foto · manuell übernommen']);
  assert.deepEqual(updated.evidenceIds, ['ev-local-cap-keep-1']);
  assert.equal(getChecklistRowSubtitle(updated), 'Foto · manuell übernommen');
  assert.equal(getDetailStatusEyebrow(updated), 'Foto · manuell übernommen');
  assert.doesNotMatch(assigned.evidence.title, FILENAME_PATTERN);

  // Even when `/api/analyze` returns `missing` or `needs_human` for the blurry photo,
  // `mergeSyncedChecklist` keeps "Foto · manuell übernommen" and attaches server evidence.
  const serverItems: BrainstormChecklistItem[] = [
    makePhotoItem({
      id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
      label: 'Photo of the service connection box',
      status: 'needs_human',
      shortValue: 'Manuell prüfen',
      value: [],
      evidenceIds: ['ev-photo-server-kept'],
      note: 'Foto unscharf. Kein Wert geraten.',
    }),
  ];
  const merged = mergeSyncedChecklist(assigned.items, serverItems);
  assert.equal(merged[0]!.status, 'needs_human');
  assert.equal(merged[0]!.humanEdited, true);
  assert.equal(merged[0]!.shortValue, 'Foto · manuell übernommen');
  assert.equal(getChecklistRowSubtitle(merged[0]!), 'Foto · manuell übernommen');
  assert.deepEqual(merged[0]!.evidenceIds, ['ev-local-cap-keep-1', 'ev-photo-server-kept']);
});

test('Video-Beleg mit Zeitstempel & ruhiger Status: frames[].atSeconds wird zu "Video mm:ss", offene Foto-Punkte zeigen ruhig "Video wird ausgewertet"', () => {
  assert.equal(formatVideoTimestampLabel(0), 'Video 00:00');
  assert.equal(formatVideoTimestampLabel(12.7), 'Video 00:12');
  assert.equal(formatVideoTimestampLabel(75), 'Video 01:15');

  const frameMap = buildVideoFrameSecondsMap({
    photos: [{ id: 'vid-f01', fileName: 'vid-t0012s.jpg', mimeType: 'image/jpeg' }],
    frames: [{ photoId: 'vid-f01', atSeconds: 12.4, sharpness: 140, brightness: 118 }],
  });
  assert.equal(frameMap['vid-f01'], 12.4);
  assert.equal(frameMap['vid-t0012s.jpg'], 12.4);

  const syntheticPipelineResult: SiteVisitPipelineResult = {
    ...(tc04Snapshot as unknown as SiteVisitPipelineResult),
    evidence: [
      {
        id: 'ev-video-frame-hak',
        type: 'photo',
        photoId: 'vid-f01',
        file: 'vid-t0012s.jpg',
        label: 'vid-t0012s.jpg: Hausanschlusskasten · 63 A',
        box_2d: [180, 220, 780, 760],
      },
    ],
  };

  const mapped = adaptPipelineResultForUi(syntheticPipelineResult, {
    localPhotoUrlsByPhotoId: { 'vid-f01': 'data:image/jpeg;base64,AAA' },
    videoFrameSeconds: frameMap,
  });

  const videoEv = mapped.evidenceMap['ev-video-frame-hak']!;
  assert.equal(videoEv.slotLabel, 'Video 00:12');
  assert.equal(videoEv.timestamp, '00:12');
  assert.equal(formatEvidencePillLabel(videoEv), 'Video 00:12');

  const openPhoto = makePhotoItem({
    id: 'hak-photo',
    label: 'Hausanschlusskasten',
    status: 'missing',
  });
  assert.equal(
    getChecklistRowSubtitle(openPhoto, undefined, undefined, { videoAnalyzing: true }),
    VIDEO_ANALYZING_SUBTITLE,
  );
  assert.equal(
    getChecklistRowSubtitle(openPhoto, undefined, undefined, { videoAnalyzing: false }),
    'Foto fehlt',
  );
});

test('Demo-Foto Zielauswahl & box_2d-Übernahme: wählt nächsten offenen Foto-Punkt und übernimmt Server-Markierung ohne doppelte Tabs', () => {
  const textItem: BrainstormChecklistItem = {
    id: 'hot-water',
    zoneId: 'keller',
    scopes: ['heatpump'],
    itemType: 'Checkbox',
    label: 'Warmwasser',
    shortValue: 'Offen',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
  };
  const filledPhoto = makePhotoItem({
    id: '9b1143a1-f60c-4c6a-8344-c20a9f6817ee',
    label: 'Photos of the meter cabinet',
    status: 'filled',
    shortValue: 'Zählerschrank',
    value: ['Zählerschrank'],
  });
  const openHak = makePhotoItem({
    id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
    label: 'Photo of the service connection box',
    status: 'missing',
  });

  // Non-photo selected -> picks next open photo item
  assert.equal(
    pickTargetPhotoItemForDemo([textItem, filledPhoto, openHak], textItem)?.id,
    openHak.id,
  );
  // Photo item explicitly selected -> keeps selected photo item
  assert.equal(
    pickTargetPhotoItemForDemo([textItem, filledPhoto, openHak], filledPhoto)?.id,
    filledPhoto.id,
  );

  // Server box_2d enriches local Demo capture evidence & deduplicates identical URLs in pills
  const localMap: Record<string, BrainstormEvidence> = {
    'ev-local-demo1': {
      id: 'ev-local-demo1',
      type: 'photo',
      title: 'Demo-Foto · Hausanschlusskasten',
      slotLabel: 'Demo · Testfoto',
      customImageUrl: 'blob:demo-hak-1',
      boxLabel: 'Demo · Hausanschlusskasten',
      boxTone: 'ok',
    },
  };
  const incomingServerMap: Record<string, BrainstormEvidence> = {
    'ev-photo-upload-1': {
      id: 'ev-photo-upload-1',
      type: 'photo',
      title: 'demo-05_service_connection_box_hak_63a.jpg: Hausanschlusskasten · 63 A',
      slotLabel: 'Foto 01 · demo-05_service_connec',
      customImageUrl: 'blob:demo-hak-1',
      box_2d: [210, 250, 810, 740],
      boxLabel: 'Hausanschlusskasten · 63 A',
      boxTone: 'ok',
    },
  };

  const enriched = mergeServerEvidenceIntoLocalMap(localMap, incomingServerMap);
  assert.deepEqual(enriched['ev-local-demo1']!.box_2d, [210, 250, 810, 740]);
  assert.equal(enriched['ev-local-demo1']!.slotLabel, 'Demo · Testfoto');
  assert.match(enriched['ev-local-demo1']!.boxLabel ?? '', /^Demo · Hausanschlusskasten/);
  assert.deepEqual(
    deduplicateVisibleEvidenceIds(['ev-local-demo1', 'ev-photo-upload-1'], enriched),
    ['ev-local-demo1'],
  );
});

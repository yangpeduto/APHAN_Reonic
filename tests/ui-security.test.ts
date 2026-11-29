import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import tc04Snapshot from '../data/test-cases/TC-04-hot-water-conflict/live-result.json' with { type: 'json' };
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION_PX,
  MAX_IMAGE_PIXELS,
  analyzeImageBlob,
  parseImageDimensionsFromHeader,
  validateImageLimits,
} from '../src/components/photoQuality.ts';
import {
  canStartExplicitMediaAnalysis,
  collectCapturesReadyForUpload,
  isRecordingSessionActive,
  partitionSelectedMediaFiles,
  removePendingItemById,
  shouldDeliverRecordedVideo,
} from '../src/components/ui-brainstorming/mediaUploadGuard.ts';
import {
  adaptPipelineResultForUi,
  mergeStudioItemsPreservingHumanEdits,
} from '../src/components/ui-brainstorming/studioPipelineBridge.ts';
import {
  CLIENT_PHOTO_LIMITS,
  filesToInputPhotos,
  mediaToInputPhotos,
  validatePhotoBatchLimits,
} from '../src/pipeline/client.ts';
import type { SiteVisitPipelineResult } from '../src/pipeline/types.ts';

function buildPngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR length = 13
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  // "IHDR"
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function buildJpegSof0Header(width: number, height: number, exifPaddingBytes = 0): Uint8Array {
  const app1Len = exifPaddingBytes > 0 ? 2 + exifPaddingBytes : 0;
  const app1Total = app1Len > 0 ? 2 + app1Len : 0;
  const bytes = new Uint8Array(2 + app1Total + 11);
  let pos = 0;
  // SOI
  bytes[pos++] = 0xff;
  bytes[pos++] = 0xd8;
  // Optional APP1 (EXIF) segment before SOF0
  if (app1Len > 0) {
    bytes[pos++] = 0xff;
    bytes[pos++] = 0xe1;
    bytes[pos++] = (app1Len >> 8) & 0xff;
    bytes[pos++] = app1Len & 0xff;
    pos += exifPaddingBytes;
  }
  // SOF0 marker + length (9) + precision (8) + height + width
  bytes[pos++] = 0xff;
  bytes[pos++] = 0xc0;
  bytes[pos++] = 0x00;
  bytes[pos++] = 0x09;
  bytes[pos++] = 0x08;
  bytes[pos++] = (height >> 8) & 0xff;
  bytes[pos++] = height & 0xff;
  bytes[pos++] = (width >> 8) & 0xff;
  bytes[pos++] = width & 0xff;
  return bytes;
}

function buildWebpVp8xHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  bytes[24] = wMinus1 & 0xff;
  bytes[25] = (wMinus1 >> 8) & 0xff;
  bytes[26] = (wMinus1 >> 16) & 0xff;
  bytes[27] = hMinus1 & 0xff;
  bytes[28] = (hMinus1 >> 8) & 0xff;
  bytes[29] = (hMinus1 >> 16) & 0xff;
  return bytes;
}

// ---------------------------------------------------------------------------
// Finding 1: Cancelled camera recordings are never uploaded/transcribed
// ---------------------------------------------------------------------------

test('Aikido UI #1: cancelled or stale camera recording is never delivered on stop', () => {
  assert.equal(
    shouldDeliverRecordedVideo({
      aborted: false,
      captureSession: 3,
      currentSession: 3,
      chunkCount: 4,
    }),
    true,
  );

  // Explicit cancel via Escape / X button / thumbnail close sets aborted=true
  assert.equal(
    shouldDeliverRecordedVideo({
      aborted: true,
      captureSession: 3,
      currentSession: 3,
      chunkCount: 4,
    }),
    false,
  );

  // Unmount or modal re-open bumps sessionRef
  assert.equal(
    shouldDeliverRecordedVideo({
      aborted: false,
      captureSession: 3,
      currentSession: 4,
      chunkCount: 4,
    }),
    false,
  );

  // In-flight getUserMedia check after close
  assert.equal(
    isRecordingSessionActive({ aborted: true, captureSession: 2, currentSession: 2 }),
    false,
  );
  assert.equal(
    isRecordingSessionActive({ aborted: false, captureSession: 2, currentSession: 3 }),
    false,
  );
  assert.equal(
    shouldDeliverRecordedVideo({
      aborted: false,
      captureSession: 3,
      currentSession: 3,
      chunkCount: 0,
    }),
    false,
  );
});

test('Aikido UI #1: CameraViewfinderModal routes all close triggers through handleCloseModal and guards onstop', () => {
  const modalPath = path.resolve(
    process.cwd(),
    'src/components/ui-brainstorming/CameraViewfinderModal.tsx',
  );
  const src = fs.readFileSync(modalPath, 'utf8');

  assert.match(src, /const videoAbortedRef = useRef\(false\);/);
  assert.match(src, /function handleCloseModal\(\)/);
  assert.match(src, /if \(e\.key === 'Escape'\) handleCloseModal\(\);/);
  assert.match(src, /className="apc-icon-btn"\s+onClick=\{handleCloseModal\}/);
  assert.match(src, /className="apc-thumb"\s+onClick=\{handleCloseModal\}/);
  assert.match(src, /shouldDeliverRecordedVideo\(/);
  assert.doesNotMatch(src, /if \(e\.key === 'Escape'\) latest\.current\.onClose\(\);/);
});

// ---------------------------------------------------------------------------
// Finding 2: Online batch selection never uploads before explicit "Analysieren"
// ---------------------------------------------------------------------------

test('Aikido UI #2: media staging gate keeps mixed batches local, removable, and blocks analyze when offline or empty', () => {
  const photoA = new File([new Uint8Array([1, 2, 3])], 'zaehlerschrank.jpg', {
    type: 'image/jpeg',
  });
  const photoB = new File([new Uint8Array([4, 5, 6])], 'privat-versehentlich.jpg', {
    type: 'image/jpeg',
  });
  const videoA = new File([new Uint8Array([7, 8, 9])], 'rundgang.mp4', { type: 'video/mp4' });

  const { images, videos } = partitionSelectedMediaFiles([photoA, videoA, photoB]);
  assert.equal(images.length, 2);
  assert.equal(videos.length, 1);

  const captures = [
    { id: 'c1', report: { status: 'good' as const } },
    { id: 'c2', report: { status: 'good' as const } },
    { id: 'c3', report: { status: 'warn' as const } },
  ];

  // Removing accidental photo c2 before clicking Analysieren excludes it from upload
  const afterRemove = removePendingItemById(captures, 'c2');
  const ready = collectCapturesReadyForUpload(afterRemove, new Set(['c1', 'c2', 'c3']));
  assert.deepEqual(
    ready.map((c) => c.id),
    ['c1'],
  );

  // Explicit analyze button gate
  assert.equal(
    canStartExplicitMediaAnalysis({
      isOffline: false,
      pipelineBusy: false,
      pendingGoodPhotoCount: 1,
      pendingVideoCount: 0,
    }),
    true,
  );
  assert.equal(
    canStartExplicitMediaAnalysis({
      isOffline: true,
      pipelineBusy: false,
      pendingGoodPhotoCount: 2,
      pendingVideoCount: 1,
    }),
    false,
  );
  assert.equal(
    canStartExplicitMediaAnalysis({
      isOffline: false,
      pipelineBusy: true,
      pendingGoodPhotoCount: 1,
      pendingVideoCount: 0,
    }),
    false,
  );
  assert.equal(
    canStartExplicitMediaAnalysis({
      isOffline: false,
      pipelineBusy: false,
      pendingGoodPhotoCount: 0,
      pendingVideoCount: 0,
    }),
    false,
  );
});

test('Aikido UI #2: AphanFieldStudio never auto-uploads on file selection, camera close, or reconnect', () => {
  const studioPath = path.resolve(
    process.cwd(),
    'src/components/ui-brainstorming/AphanFieldStudio.tsx',
  );
  const src = fs.readFileSync(studioPath, 'utf8');

  assert.doesNotMatch(src, /runAutoPipelineSync/);
  assert.doesNotMatch(src, /pendingOfflineVideosRef/);
  assert.match(src, /async function handleAnalyzePendingMedia\(\)/);
  assert.match(src, /onClick=\{\(\) => void handleAnalyzePendingMedia\(\)\}/);

  // handleFiles must not call ingestVideoViaServer or analyzeUploadedPayloadsForUi
  const handleFilesStart = src.indexOf('async function handleFiles(');
  const handleFilesEnd = src.indexOf('async function testOfflinePreset(', handleFilesStart);
  assert.ok(handleFilesStart > 0 && handleFilesEnd > handleFilesStart);
  const handleFilesBody = src.slice(handleFilesStart, handleFilesEnd);
  assert.doesNotMatch(handleFilesBody, /ingestVideoViaServer\(/);
  assert.doesNotMatch(handleFilesBody, /analyzeUploadedPayloadsForUi\(/);
  assert.doesNotMatch(handleFilesBody, /analyzeLocalCapturesForUi\(/);
});

// ---------------------------------------------------------------------------
// Finding 3: Oversized files and pixel bombs rejected before browser decoding
// ---------------------------------------------------------------------------

test('Aikido UI #3: binary header parser reads PNG IHDR, JPEG SOF (with EXIF), and WebP VP8X dimensions', () => {
  assert.deepEqual(parseImageDimensionsFromHeader(buildPngHeader(1920, 1080)), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(parseImageDimensionsFromHeader(buildJpegSof0Header(4032, 3024, 128)), {
    width: 4032,
    height: 3024,
  });
  assert.deepEqual(parseImageDimensionsFromHeader(buildWebpVp8xHeader(3840, 2160)), {
    width: 3840,
    height: 2160,
  });

  // Limit boundaries
  assert.equal(
    validateImageLimits({ byteLength: MAX_IMAGE_BYTES, width: 4000, height: 3000 }).ok,
    true,
  );
  assert.equal(validateImageLimits({ byteLength: MAX_IMAGE_BYTES + 1 }).ok, false);
  assert.equal(
    validateImageLimits({ byteLength: 1024, width: MAX_IMAGE_DIMENSION_PX + 1, height: 100 }).ok,
    false,
  );
  assert.equal(
    validateImageLimits({ byteLength: 1024, width: 8000, height: 6000 }).ok, // 48 MP > 40 MP
    false,
  );
  assert.equal(MAX_IMAGE_PIXELS, 40_000_000);
});

test('Aikido UI #3: analyzeImageBlob rejects >15 MB files and compressed pixel bombs BEFORE createImageBitmap is called', async () => {
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  let decodeCalls = 0;
  // Install a spy to prove browser decoding is never invoked for oversized files or pixel bombs.
  globalThis.createImageBitmap = (async () => {
    decodeCalls += 1;
    throw new Error('createImageBitmap must not be called for oversized input');
  }) as unknown as typeof globalThis.createImageBitmap;

  try {
    // 1. Byte-size bomb (> 15 MB)
    const fakeLargeBlob = {
      size: MAX_IMAGE_BYTES + 1,
      slice() {
        throw new Error('slice must not be called when blob.size exceeds MAX_IMAGE_BYTES');
      },
    } as unknown as Blob;
    const sizeReport = await analyzeImageBlob(fakeLargeBlob);
    assert.equal(sizeReport.status, 'warn');
    assert.match(sizeReport.summary, /15 MB/);
    assert.equal(decodeCalls, 0);

    // 2. Tiny PNG decompression bomb (24 bytes claiming 20000x20000 = 400 MP)
    const pngBomb = new Blob([buildPngHeader(20_000, 20_000)], { type: 'image/png' });
    const pngReport = await analyzeImageBlob(pngBomb);
    assert.equal(pngReport.status, 'warn');
    assert.equal(pngReport.metrics.width, 20_000);
    assert.equal(pngReport.metrics.height, 20_000);
    assert.match(pngReport.summary, /40 MP/);
    assert.equal(decodeCalls, 0);

    // 3. Tiny JPEG decompression bomb (8000x6000 = 48 MP > 40 MP, despite edge <= 12000 px)
    const jpegBomb = new Blob([buildJpegSof0Header(8_000, 6_000, 64)], { type: 'image/jpeg' });
    const jpegReport = await analyzeImageBlob(jpegBomb);
    assert.equal(jpegReport.status, 'warn');
    assert.equal(jpegReport.metrics.width, 8_000);
    assert.equal(jpegReport.metrics.height, 6_000);
    assert.equal(decodeCalls, 0);
  } finally {
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

// ---------------------------------------------------------------------------
// Finding 4: Conditional re-analysis preserves humanEdited: true in Studio path
// ---------------------------------------------------------------------------

test('Aikido UI #4: adaptPipelineResultForUi preserves humanEdited items even when hiddenByCondition is true on re-analysis', () => {
  const baseResult = structuredClone(tc04Snapshot) as unknown as SiteVisitPipelineResult;
  const firstPass = adaptPipelineResultForUi(baseResult, {
    testCaseId: 'TC-04-hot-water-conflict',
  });

  const targetItem =
    firstPass.items.find((it) => it.id === 'hot_water_supply') ?? firstPass.items[0];
  assert.ok(targetItem);

  const editedCurrent = firstPass.items.map((it) =>
    it.id === targetItem.id
      ? {
          ...it,
          status: 'filled' as const,
          shortValue: 'Warmwasserspeicher (manuell bestätigt)',
          value: ['Warmwasserspeicher (manuell bestätigt)'],
          humanEdited: true,
          note: 'Manuell vom Planer vor Ort verifiziert.',
        }
      : it,
  );

  // Re-analysis hides the edited item via conditionalAction (hiddenByCondition: true)
  const conditionalResult = structuredClone(baseResult);
  for (const raw of conditionalResult.items) {
    if (raw.id === targetItem.id) {
      raw.hiddenByCondition = true;
    }
  }

  const reanalyzed = adaptPipelineResultForUi(conditionalResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    currentItems: editedCurrent,
  });

  const survived = reanalyzed.items.filter((it) => it.id === targetItem.id);
  assert.equal(survived.length, 1, 'protected human-edited item must survive exactly once');
  assert.equal(survived[0].humanEdited, true);
  assert.equal(survived[0].status, 'filled');
  assert.deepEqual(survived[0].value, ['Warmwasserspeicher (manuell bestätigt)']);
  assert.equal(survived[0].note, 'Manuell vom Planer vor Ort verifiziert.');
});

test('Aikido UI #4: aliased humanEdited UI item survives conditional hiding without duplication and mergeStudioItemsPreservingHumanEdits retains hidden edits', () => {
  const baseResult = structuredClone(tc04Snapshot) as unknown as SiteVisitPipelineResult;
  const aliasedHumanEdit = {
    id: 'hot-water',
    zoneId: 'keller' as const,
    scopes: ['heatpump' as const],
    label: 'Warmwasserbereitung',
    shortValue: 'Beide Systeme bestätigt',
    value: ['Durchlauferhitzer', 'Warmwasserspeicher'],
    status: 'filled' as const,
    evidenceIds: ['ev-manual-1'],
    note: 'Vom Planer geklärt.',
    humanEdited: true,
  };

  // 1. Visible in pipeline under schema alias hot_water_supply -> preserved once, no duplicate
  const visibleReanalysis = adaptPipelineResultForUi(baseResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    currentItems: [aliasedHumanEdit],
  });
  const hotWaterMatches = visibleReanalysis.items.filter(
    (it) => it.id === 'hot-water' || it.id === 'hot_water_supply',
  );
  assert.equal(hotWaterMatches.length, 1);
  assert.equal(hotWaterMatches[0].humanEdited, true);
  assert.deepEqual(hotWaterMatches[0].value, ['Durchlauferhitzer', 'Warmwasserspeicher']);

  // 2. Hidden by condition on re-analysis -> still preserved once
  const hiddenResult = structuredClone(baseResult);
  for (const raw of hiddenResult.items) {
    if (raw.id === 'hot_water_supply') raw.hiddenByCondition = true;
  }
  const hiddenReanalysis = adaptPipelineResultForUi(hiddenResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    currentItems: [aliasedHumanEdit],
  });
  const hiddenMatches = hiddenReanalysis.items.filter(
    (it) => it.id === 'hot-water' || it.id === 'hot_water_supply',
  );
  assert.equal(hiddenMatches.length, 1);
  assert.equal(hiddenMatches[0].humanEdited, true);

  // 3. Direct React state merge helper preserves human edits missing from nextItems
  const merged = mergeStudioItemsPreservingHumanEdits([aliasedHumanEdit], []);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'hot-water');
  assert.equal(merged[0].humanEdited, true);
});

test('Aikido UI #4 bonus: adaptPipelineResultForUi forwards localPhotoUrlsByPhotoId for duplicate filenames', () => {
  const result = structuredClone(tc04Snapshot) as unknown as SiteVisitPipelineResult;
  result.photoTriage = [
    {
      photoId: 'upload-1-IMG_0001_jpg',
      fileName: 'IMG_0001.jpg',
      category: 'meter_cabinet',
      quality: 'ok',
      summary: 'Zählerschrank',
    },
    {
      photoId: 'upload-2-IMG_0001_jpg',
      fileName: 'IMG_0001.jpg',
      category: 'heating_system',
      quality: 'ok',
      summary: 'Warmwasserspeicher',
    },
  ];
  result.evidence = [
    {
      id: 'ev-p1',
      type: 'photo',
      photoId: 'upload-1-IMG_0001_jpg',
      file: 'IMG_0001.jpg',
      label: 'Zählerschrank',
    },
    {
      id: 'ev-p2',
      type: 'photo',
      photoId: 'upload-2-IMG_0001_jpg',
      file: 'IMG_0001.jpg',
      label: 'Warmwasserspeicher',
    },
  ];

  const mapped = adaptPipelineResultForUi(result, {
    localPhotoUrlsByPhotoId: {
      'upload-1-IMG_0001_jpg': 'blob:first-cabinet',
      'upload-2-IMG_0001_jpg': 'blob:second-tank',
    },
    localPhotoUrlsByFileName: {
      'IMG_0001.jpg': 'blob:ambiguous-last-wins',
    },
  });

  assert.equal(mapped.evidenceMap['ev-p1']?.customImageUrl, 'blob:first-cabinet');
  assert.equal(mapped.evidenceMap['ev-p2']?.customImageUrl, 'blob:second-tank');
});

// ---------------------------------------------------------------------------
// Aikido Retest 3: Studio conflict surfacing, fail-closed image headers, batch limits
// ---------------------------------------------------------------------------

test('Aikido retest3 #1: Studio re-analysis (adaptPipelineResultForUi + mergeStudioItemsPreservingHumanEdits) surfaces conflicts on humanEdited items without overwriting value', () => {
  const baseResult = structuredClone(tc04Snapshot) as unknown as SiteVisitPipelineResult;
  const firstPass = adaptPipelineResultForUi(baseResult, {
    testCaseId: 'TC-04-hot-water-conflict',
  });
  const target = firstPass.items.find((it) => it.status === 'conflict') ?? firstPass.items[0];
  assert.ok(target);

  const humanResolved = firstPass.items.map((it) =>
    it.id === target.id
      ? {
          ...it,
          status: 'filled' as const,
          shortValue: 'Warmwasserspeicher',
          value: ['Warmwasserspeicher'],
          humanEdited: true,
          note: 'Vom Planer geklärt.',
        }
      : it,
  );

  // 1. Re-analysis with SAME evidenceIds where model proposes a different value (status: 'filled')
  const sameEvidenceResult = structuredClone(baseResult);
  for (const raw of sameEvidenceResult.items) {
    if (raw.id === target.id) {
      raw.status = 'filled';
      raw.value = ['Durchlauferhitzer'];
      raw.evidenceIds = [...target.evidenceIds];
      raw.note = 'Re-Analyse schlägt Durchlauferhitzer vor.';
    }
  }
  const adapted = adaptPipelineResultForUi(sameEvidenceResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    currentItems: humanResolved,
  });
  const adaptedTarget = adapted.items.find((it) => it.id === target.id)!;
  assert.equal(adaptedTarget.humanEdited, true);
  assert.deepEqual(adaptedTarget.value, ['Warmwasserspeicher']);
  assert.equal(adaptedTarget.status, 'conflict');
  assert.deepEqual(adaptedTarget.conflictingProposal?.value, ['Durchlauferhitzer']);
  assert.match(adaptedTarget.note, /Vom Planer geklärt\./);
  assert.match(adaptedTarget.note, /Neuer Konflikt aus Re-Analyse/);

  // 2. React state merge (mergeStudioItemsPreservingHumanEdits) MUST NOT restore old 'filled' status
  const stateMerged = mergeStudioItemsPreservingHumanEdits(humanResolved, adapted.items);
  const mergedTarget = stateMerged.find((it) => it.id === target.id)!;
  assert.equal(mergedTarget.humanEdited, true);
  assert.deepEqual(mergedTarget.value, ['Warmwasserspeicher']);
  assert.equal(mergedTarget.status, 'conflict');
  assert.deepEqual(mergedTarget.conflictingProposal?.value, ['Durchlauferhitzer']);
  assert.match(mergedTarget.note, /Neuer Konflikt aus Re-Analyse/);

  // 3. Direct mergeStudioItemsPreservingHumanEdits with a raw unmerged conflicting nextItem also surfaces conflict
  const rawConflictNext = humanResolved.map((it) =>
    it.id === target.id
      ? {
          ...it,
          status: 'filled' as const,
          value: ['Zentrale Wärmepumpe'],
          humanEdited: false,
          note: 'Neuer Vorschlag',
        }
      : it,
  );
  const directMerged = mergeStudioItemsPreservingHumanEdits(humanResolved, rawConflictNext);
  const directTarget = directMerged.find((it) => it.id === target.id)!;
  assert.equal(directTarget.humanEdited, true);
  assert.deepEqual(directTarget.value, ['Warmwasserspeicher']);
  assert.equal(directTarget.status, 'conflict');
  assert.deepEqual(directTarget.conflictingProposal?.value, ['Zentrale Wärmepumpe']);
});

test('Aikido retest3 #2a: analyzeImageBlob refuses to decode unknown/unparseable image headers', async () => {
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  let decodeCalls = 0;
  globalThis.createImageBitmap = (async () => {
    decodeCalls += 1;
    throw new Error(
      'createImageBitmap must NOT be called when header parsing yields no dimensions',
    );
  }) as unknown as typeof globalThis.createImageBitmap;

  try {
    // 1. SVG payload (not a raster header with verifiable dimensions)
    const svgBlob = new Blob(
      ['<svg xmlns="http://www.w3.org/2000/svg" width="50000" height="50000"></svg>'],
      {
        type: 'image/svg+xml',
      },
    );
    const svgReport = await analyzeImageBlob(svgBlob);
    assert.equal(svgReport.status, 'warn');
    assert.match(svgReport.summary, /Format nicht prüfbar/);
    assert.equal(decodeCalls, 0);

    // 2. Truncated JPEG without SOF marker
    const truncatedJpeg = new Blob(
      [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0, 0, 0, 0, 0, 0])],
      {
        type: 'image/jpeg',
      },
    );
    const jpegReport = await analyzeImageBlob(truncatedJpeg);
    assert.equal(jpegReport.status, 'warn');
    assert.match(jpegReport.summary, /Format nicht prüfbar/);
    assert.equal(decodeCalls, 0);

    // 3. Unknown binary format (e.g. AVIF/HEIC/random bytes)
    const unknownBlob = new Blob([new Uint8Array(64).fill(0x42)], { type: 'image/avif' });
    const unknownReport = await analyzeImageBlob(unknownBlob);
    assert.equal(unknownReport.status, 'warn');
    assert.match(unknownReport.summary, /Format nicht prüfbar/);
    assert.equal(decodeCalls, 0);
  } finally {
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test('Aikido retest3 #2b: Studio batch path & filesToInputPhotos enforce count and total size limits BEFORE base64 conversion without silent slicing', async () => {
  let arrayBufferCalls = 0;
  const makeFakeImageFile = (name: string, size: number) =>
    ({
      name,
      size,
      type: 'image/jpeg',
      arrayBuffer() {
        arrayBufferCalls += 1;
        throw new Error('arrayBuffer must NOT be called when photo batch exceeds limits');
      },
    }) as unknown as File;

  // 1. Photo count > 40 rejected before reading any file bytes
  const tooMany = Array.from({ length: CLIENT_PHOTO_LIMITS.maxPhotosPerVisit + 1 }, (_, i) =>
    makeFakeImageFile(`p_${i}.jpg`, 1024),
  );
  await assert.rejects(() => filesToInputPhotos(tooMany), /Zu viele Fotos/);
  assert.equal(arrayBufferCalls, 0);

  // 2. Single photo > 6 MiB (~8 MiB base64) rejected before reading any file bytes
  const oversizedSingle = [makeFakeImageFile('huge.jpg', CLIENT_PHOTO_LIMITS.maxPhotoBytes + 1024)];
  await assert.rejects(() => filesToInputPhotos(oversizedSingle), /Einzel-Limit|6,0 MB/);
  assert.equal(arrayBufferCalls, 0);

  // 3. Combined batch > 18 MiB (~24 MiB base64) rejected before reading any file bytes (4 x 5 MiB = 20 MiB)
  const oversizedBatch = Array.from({ length: 4 }, (_, i) =>
    makeFakeImageFile(`batch_${i}.jpg`, 5 * 1024 * 1024),
  );
  await assert.rejects(() => filesToInputPhotos(oversizedBatch), /Gesamtgröße/);
  assert.equal(arrayBufferCalls, 0);

  // 4. Existing ingested video base64 chars count toward the combined batch budget
  const withVideoBudget = validatePhotoBatchLimits([{ name: 'extra.jpg', size: 4 * 1024 * 1024 }], {
    photoCount: 8,
    base64Chars: 20 * 1024 * 1024,
  });
  assert.equal(withVideoBudget.ok, false);
  if (!withVideoBudget.ok) {
    assert.equal(withVideoBudget.code, 'TOTAL_SIZE_EXCEEDED');
    assert.match(withVideoBudget.error, /Gesamtgröße/);
  }

  // 5. mediaToInputPhotos also enforces batch limits before arrayBuffer()
  await assert.rejects(
    () =>
      mediaToInputPhotos(
        oversizedBatch.map((f, idx) => ({
          id: `m-${idx}`,
          name: f.name,
          type: 'image/jpeg',
          bytes: f.size,
          blob: f as unknown as Blob,
          createdAt: '2026-11-29',
        })),
      ),
    /Gesamtgröße/,
  );
  assert.equal(arrayBufferCalls, 0);

  // 6. AphanFieldStudio enforces validatePhotoBatchLimits before decoding/base64 and does not silently slice photosToAnalyze
  const studioPath = path.resolve(
    process.cwd(),
    'src/components/ui-brainstorming/AphanFieldStudio.tsx',
  );
  const studioSrc = fs.readFileSync(studioPath, 'utf8');
  assert.match(studioSrc, /validatePhotoBatchLimits\(/);
  assert.doesNotMatch(studioSrc, /photosToAnalyze\s*=\s*\[[^\]]+\]\.slice\(/);
});

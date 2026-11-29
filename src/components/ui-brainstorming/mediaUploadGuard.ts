export type RecordingGuardParams = {
  aborted: boolean;
  captureSession: number;
  currentSession: number;
};

export type VideoDeliveryGuardParams = RecordingGuardParams & {
  chunkCount: number;
};

export type PendingVideoItem = {
  id: string;
  file: File;
  name: string;
  sizeBytes: number;
  targetItemId?: string;
};

/**
 * Returns true only while a recording session is still active and has not been cancelled
 * via Escape, close button, modal unmount, or session change.
 */
export function isRecordingSessionActive(params: RecordingGuardParams): boolean {
  return !params.aborted && params.captureSession === params.currentSession;
}

/**
 * Guards `MediaRecorder.onstop`: a cancelled or stale recording must never be packaged
 * or passed to `onCaptureFiles` / `/api/video-ingest`.
 */
export function shouldDeliverRecordedVideo(params: VideoDeliveryGuardParams): boolean {
  return isRecordingSessionActive(params) && params.chunkCount > 0;
}

/**
 * Splits a user-selected file batch into image and video files without dropping either type.
 */
export function partitionSelectedMediaFiles(files: readonly File[]): {
  images: File[];
  videos: File[];
} {
  const images: File[] = [];
  const videos: File[] = [];
  for (const file of files) {
    if (file.type.startsWith('video/')) {
      videos.push(file);
    } else if (file.type.startsWith('image/')) {
      images.push(file);
    }
  }
  return { images, videos };
}

export function removePendingItemById<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T[] {
  return items.filter((item) => item.id !== id);
}

/**
 * Selects only sharp (`status === 'good'`) locally staged captures that are still queued
 * for explicit user-triggered analysis.
 */
export function collectCapturesReadyForUpload<
  T extends { id: string; report: { status: 'good' | 'warn' } },
>(captures: readonly T[], pendingIds: ReadonlySet<string>): T[] {
  return captures.filter((cap) => pendingIds.has(cap.id) && cap.report.status === 'good');
}

/**
 * Explicit analyze button gate: upload and AI analysis only run when the user is online,
 * no analysis is already running, and at least one staged sharp photo or video exists.
 */
export function canStartExplicitMediaAnalysis(params: {
  isOffline: boolean;
  pipelineBusy: boolean;
  pendingGoodPhotoCount: number;
  pendingVideoCount: number;
}): boolean {
  if (params.isOffline || params.pipelineBusy) return false;
  return params.pendingGoodPhotoCount + params.pendingVideoCount > 0;
}

import type { PhotoQualityReport } from '../photoQuality';

/**
 * Second, local sharpness check on the middle of the photo.
 *
 * The general check (`photoQuality.ts`) measures sharpness over the whole picture at 320 px.
 * A sharp background (ceiling, pipes, wall edges) then hides a smeared subject in the middle:
 * a photo taken while turning quickly passed as sharp (29.11.2026, offline in the cellar).
 * This check looks at the middle half of the photo at 640 px in 3 x 3 fields.
 *
 * Calibrated 29.11.2026 on the media lab's 97 test photos plus smeared variants:
 * - blurry and shaken photos: median 2 to 112, best field at most 300
 * - every photo that should pass: median at least 430, best field at least 1480
 */
export const CENTER_SHARPNESS_MEDIAN_LIMIT = 150;
export const CENTER_SHARPNESS_BEST_FIELD_LIMIT = 600;
const SAMPLE_MAX_SIDE = 640;

export type CenterSharpness = { median: number; best: number };

function laplacianVariance(
  luma: Float32Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  height: number,
): number {
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = Math.max(1, y0); y < Math.min(height - 1, y1); y++) {
    const row = y * width;
    for (let x = Math.max(1, x0); x < Math.min(width - 1, x1); x++) {
      const i = row + x;
      const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

/** Median and best Laplacian variance of the 3 x 3 fields in the middle half of the picture. */
export function measureCenterSharpness(
  luma: Float32Array,
  width: number,
  height: number,
): CenterSharpness {
  const cx0 = Math.round(width * 0.25);
  const cy0 = Math.round(height * 0.25);
  const cx1 = Math.round(width * 0.75);
  const cy1 = Math.round(height * 0.75);
  const fields: number[] = [];
  for (let ty = 0; ty < 3; ty++) {
    for (let tx = 0; tx < 3; tx++) {
      fields.push(
        laplacianVariance(
          luma,
          width,
          cx0 + Math.round(((cx1 - cx0) * tx) / 3),
          cy0 + Math.round(((cy1 - cy0) * ty) / 3),
          cx0 + Math.round(((cx1 - cx0) * (tx + 1)) / 3),
          cy0 + Math.round(((cy1 - cy0) * (ty + 1)) / 3),
          height,
        ),
      );
    }
  }
  fields.sort((a, b) => a - b);
  return { median: Math.round(fields[4]), best: Math.round(fields[8]) };
}

/** Blurry only when the middle is smeared AND no field there has real detail (plain walls pass). */
export function isCenterBlurry(m: CenterSharpness): boolean {
  return m.median < CENTER_SHARPNESS_MEDIAN_LIMIT && m.best < CENTER_SHARPNESS_BEST_FIELD_LIMIT;
}

/** Turns a passing report into the same "blurry" warning the general check would give. */
export function withCenterBlurWarning(report: PhotoQualityReport): PhotoQualityReport {
  if (report.issues.includes('blurry')) return report;
  return {
    ...report,
    status: 'warn',
    issues: [...report.issues, 'blurry'],
    summary: 'Unscharf / verwackelt',
    guidance: 'Handy ruhig halten und scharf stellen.',
  };
}

async function decodeLuma(
  blob: Blob,
): Promise<{ luma: Float32Array; width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, SAMPLE_MAX_SIDE / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const luma = new Float32Array(width * height);
    for (let i = 0; i < luma.length; i++) {
      const o = i * 4;
      luma[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    }
    return { luma, width, height };
  } finally {
    bitmap.close();
  }
}

/**
 * Adds the middle-of-the-photo check to a local quality report. Dark photos keep their own
 * warning; a decoding problem leaves the report as it is.
 */
export async function addCenterSharpnessCheck(
  blob: Blob,
  report: PhotoQualityReport,
): Promise<PhotoQualityReport> {
  if (report.status === 'warn') return report;
  try {
    const decoded = await decodeLuma(blob);
    if (!decoded) return report;
    const m = measureCenterSharpness(decoded.luma, decoded.width, decoded.height);
    // Last measurement for diagnosis in the browser console (no image data, numbers only).
    (window as unknown as { __aphanLastCenterSharpness?: unknown }).__aphanLastCenterSharpness = {
      ...m,
      generalSharpness: report.metrics.sharpness,
      blurry: isCenterBlurry(m),
    };
    return isCenterBlurry(m) ? withCenterBlurWarning(report) : report;
  } catch {
    return report;
  }
}

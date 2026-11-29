export type QualityIssueCode = 'too_dark' | 'blurry' | 'glare' | 'low_resolution';

export type PhotoQualityStatus = 'good' | 'warn';

export type PhotoQualityReport = {
  status: PhotoQualityStatus;
  issues: QualityIssueCode[];
  summary: string;
  guidance: string;
  metrics: {
    width: number;
    height: number;
    brightness: number;
    sharpness: number;
    glareRatio: number;
  };
};

const MIN_DIMENSION_PX = 480;
const DARK_LUMA_THRESHOLD = 46;
const GLARE_LUMA_THRESHOLD = 246;
const GLARE_RATIO_THRESHOLD = 0.18;
const BLUR_LAPLACIAN_THRESHOLD = 90;
/**
 * A flash or torch hotspot on a label: one burnt-out patch inside the photo (not touching the
 * edge like sky or a window) near the middle. Measured on the media lab set (29.11.2026): the
 * flash hotspots cover 2.9 % and 4.6 % of the photo, no accepted photo has such a patch
 * above 1.5 %; bright sky always touches the edge.
 */
const GLARE_BLOB_MIN_RATIO = 0.025;

const ISSUE_LABELS: Record<QualityIssueCode, string> = {
  too_dark: 'Zu dunkel',
  blurry: 'Unscharf',
  glare: 'Zu hell oder Spiegelung',
  low_resolution: 'Foto zu klein',
};

const ISSUE_GUIDANCE: Record<QualityIssueCode, string> = {
  too_dark:
    'Kellerlicht oder Taschenlampe einschalten, damit Klemmen und Beschriftungen lesbar sind.',
  blurry: 'Handy ruhig halten und auf das Bauteil scharf stellen.',
  glare: 'Leicht schräg fotografieren, damit Blitz oder Lampe nicht auf Glas oder Metall spiegeln.',
  low_resolution: 'Näher herangehen und das Foto in voller Größe aufnehmen.',
};

export function getIssueLabel(code: QualityIssueCode): string {
  return ISSUE_LABELS[code];
}

export function assessRgbaPixels(
  rgba: Uint8ClampedArray,
  sampleWidth: number,
  sampleHeight: number,
  originalWidth = sampleWidth,
  originalHeight = sampleHeight,
): PhotoQualityReport {
  const pixelCount = sampleWidth * sampleHeight;
  if (pixelCount === 0 || rgba.length < pixelCount * 4) {
    return {
      status: 'warn',
      issues: ['low_resolution'],
      summary: 'Foto konnte nicht gelesen werden',
      guidance: 'Bitte erneut aufnehmen.',
      metrics: {
        width: originalWidth,
        height: originalHeight,
        brightness: 0,
        sharpness: 0,
        glareRatio: 0,
      },
    };
  }

  const luma = new Float32Array(pixelCount);
  let lumaSum = 0;
  let glarePixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = y;
    lumaSum += y;

    const maxChannel = Math.max(r, g, b);
    const minChannel = Math.min(r, g, b);
    if (y >= GLARE_LUMA_THRESHOLD && maxChannel - minChannel < 18) {
      glarePixels++;
    }
  }

  const brightness = lumaSum / pixelCount;
  const hotspot = largestInnerHotspotRatio(rgba, sampleWidth, sampleHeight);
  const glareRatio = glarePixels / pixelCount;

  // 2D Laplacian variance across interior pixels (focus / edge sharpness metric)
  let lapSum = 0;
  let lapSqSum = 0;
  let interiorCount = 0;

  if (sampleWidth >= 3 && sampleHeight >= 3) {
    for (let y = 1; y < sampleHeight - 1; y++) {
      const row = y * sampleWidth;
      for (let x = 1; x < sampleWidth - 1; x++) {
        const idx = row + x;
        const lap =
          4 * luma[idx] -
          luma[idx - 1] -
          luma[idx + 1] -
          luma[idx - sampleWidth] -
          luma[idx + sampleWidth];
        lapSum += lap;
        lapSqSum += lap * lap;
        interiorCount++;
      }
    }
  }

  const meanLap = interiorCount > 0 ? lapSum / interiorCount : 0;
  const sharpness =
    interiorCount > 0 ? Math.max(0, lapSqSum / interiorCount - meanLap * meanLap) : 0;

  const issues: QualityIssueCode[] = [];
  if (Math.min(originalWidth, originalHeight) < MIN_DIMENSION_PX) {
    issues.push('low_resolution');
  }
  if (brightness < DARK_LUMA_THRESHOLD) {
    issues.push('too_dark');
  }
  if (glareRatio > GLARE_RATIO_THRESHOLD || hotspot >= GLARE_BLOB_MIN_RATIO) {
    issues.push('glare');
  }
  if (brightness >= DARK_LUMA_THRESHOLD * 0.65 && sharpness < BLUR_LAPLACIAN_THRESHOLD) {
    issues.push('blurry');
  }

  const metrics = {
    width: originalWidth,
    height: originalHeight,
    brightness: Math.round(brightness),
    sharpness: Math.round(sharpness),
    glareRatio: Number(glareRatio.toFixed(2)),
  };

  if (issues.length === 0) {
    return {
      status: 'good',
      issues: [],
      summary: 'Schärfe und Licht ok',
      guidance: 'Der Inhalt wird online geprüft.',
      metrics,
    };
  }

  return {
    status: 'warn',
    issues,
    summary: issues.map((code) => ISSUE_LABELS[code]).join(' · '),
    guidance: issues.map((code) => ISSUE_GUIDANCE[code]).join(' '),
    metrics,
  };
}

/**
 * Size of the largest burnt-out patch (near white, colourless) that does not touch the photo
 * edge and whose centre lies in the middle half of the photo, as a share of all pixels.
 */
export function largestInnerHotspotRatio(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  const total = width * height;
  if (total === 0 || rgba.length < total * 4) return 0;
  const hot = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y >= GLARE_LUMA_THRESHOLD && Math.max(r, g, b) - Math.min(r, g, b) < 18) hot[i] = 1;
  }
  const seen = new Uint8Array(total);
  const stack: number[] = [];
  const visit = (q: number) => {
    if (hot[q] && !seen[q]) {
      seen[q] = 1;
      stack.push(q);
    }
  };
  let best = 0;
  for (let start = 0; start < total; start++) {
    if (!hot[start] || seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    let count = 0;
    let touchesEdge = false;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    while (stack.length > 0) {
      const k = stack.pop()!;
      count++;
      const x = k % width;
      const y = (k - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0) visit(k - 1);
      if (x < width - 1) visit(k + 1);
      if (y > 0) visit(k - width);
      if (y < height - 1) visit(k + width);
    }
    if (touchesEdge) continue;
    const cx = (minX + maxX) / 2 / width;
    const cy = (minY + maxY) / 2 / height;
    if (cx < 0.25 || cx > 0.75 || cy < 0.25 || cy > 0.75) continue;
    if (count > best) best = count;
  }
  return best / total;
}

async function decodeImageDimensionsAndDraw(
  blob: Blob,
  maxSide = 320,
): Promise<{
  rgba: Uint8ClampedArray;
  sampleWidth: number;
  sampleHeight: number;
  width: number;
  height: number;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      const scale = Math.min(1, maxSide / Math.max(width, height, 1));
      const sampleWidth = Math.max(1, Math.round(width * scale));
      const sampleHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = sampleWidth;
      canvas.height = sampleHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas-Kontext nicht verfügbar');
      ctx.drawImage(bitmap, 0, 0, sampleWidth, sampleHeight);
      const { data } = ctx.getImageData(0, 0, sampleWidth, sampleHeight);
      return { rgba: data, sampleWidth, sampleHeight, width, height };
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Bild konnte nicht geladen werden'));
      element.src = url;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const scale = Math.min(1, maxSide / Math.max(width, height, 1));
    const sampleWidth = Math.max(1, Math.round(width * scale));
    const sampleHeight = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = sampleWidth;
    canvas.height = sampleHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas-Kontext nicht verfügbar');
    ctx.drawImage(img, 0, 0, sampleWidth, sampleHeight);
    const { data } = ctx.getImageData(0, 0, sampleWidth, sampleHeight);
    return { rgba: data, sampleWidth, sampleHeight, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function analyzeImageBlob(blob: Blob): Promise<PhotoQualityReport> {
  const { rgba, sampleWidth, sampleHeight, width, height } =
    await decodeImageDimensionsAndDraw(blob);
  return assessRgbaPixels(rgba, sampleWidth, sampleHeight, width, height);
}

export type SamplePhotoPreset = 'dark_cellar' | 'blurry_plate' | 'sharp_cabinet';

export async function createSampleTestPhoto(preset: SamplePhotoPreset): Promise<File> {
  const width = 640;
  const height = 480;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas nicht verfügbar');

  if (preset === 'dark_cellar') {
    ctx.fillStyle = '#0d1114';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#1b2329';
    ctx.fillRect(140, 90, 360, 300);
    ctx.strokeStyle = '#26313a';
    ctx.lineWidth = 4;
    ctx.strokeRect(160, 110, 320, 260);
  } else if (preset === 'blurry_plate') {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#9aa6ad');
    grad.addColorStop(0.5, '#b2bec4');
    grad.addColorStop(1, '#8c989f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.filter = 'blur(14px)';
    ctx.fillStyle = '#5d6970';
    ctx.fillRect(150, 140, 340, 200);
    ctx.fillStyle = '#cfd8dc';
    ctx.fillRect(180, 190, 260, 30);
    ctx.fillRect(180, 245, 210, 24);
    ctx.filter = 'none';
  } else {
    ctx.fillStyle = '#e7ecef';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#1f3642';
    ctx.lineWidth = 3;
    ctx.strokeRect(60, 40, 520, 400);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 8; col++) {
        const x = 95 + col * 56;
        const y = 80 + row * 115;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x, y, 42, 82);
        ctx.strokeRect(x, y, 42, 82);
        ctx.fillStyle = '#1f3642';
        ctx.fillRect(x + 10, y + 34, 22, 12);
      }
    }
    ctx.font = 'bold 20px sans-serif';
    ctx.fillStyle = '#1f3642';
    ctx.fillText('ZÄHLERSCHRANK · BEISPIELTEST', 95, 425);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Beispielbild konnte nicht erzeugt werden'));
    }, 'image/png');
  });

  const fileNames: Record<SamplePhotoPreset, string> = {
    dark_cellar: 'beispiel-keller-zu-dunkel.png',
    blurry_plate: 'beispiel-typenschild-verwackelt.png',
    sharp_cabinet: 'beispiel-zaehlerschrank-scharf.png',
  };

  return new File([blob], fileNames[preset], { type: 'image/png' });
}

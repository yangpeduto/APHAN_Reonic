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

const ISSUE_LABELS: Record<QualityIssueCode, string> = {
  too_dark: 'Zu dunkel',
  blurry: 'Unscharf / verwackelt',
  glare: 'Spiegelung / Überbelichtung',
  low_resolution: 'Auflösung zu gering',
};

const ISSUE_GUIDANCE: Record<QualityIssueCode, string> = {
  too_dark:
    'Kellerlicht oder Taschenlampe einschalten, damit Klemmen und Beschriftungen lesbar sind.',
  blurry: 'Handy ruhig halten und auf Typenschild bzw. Sicherungen fokussieren.',
  glare: 'Leicht schräg fotografieren, damit Blitz oder Lampe nicht auf Glas oder Metall spiegeln.',
  low_resolution: 'Näher herangehen und Originalauflösung statt Vorschaubild verwenden.',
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
      summary: 'Bilddaten konnten lokal nicht gelesen werden',
      guidance: 'Bitte Aufnahme prüfen oder erneut aufnehmen.',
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
  if (glareRatio > GLARE_RATIO_THRESHOLD) {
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
      summary: 'Technisch gut lesbar (Helligkeit & Schärfe ok)',
      guidance: 'Lokale Bildprüfung bestanden. Fachliche Auswertung folgt bei Verbindung.',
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

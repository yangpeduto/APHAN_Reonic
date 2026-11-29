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

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_IMAGE_DIMENSION_PX = 12_000;
export const MAX_IMAGE_PIXELS = 40_000_000; // 40 MP

const HEADER_SCAN_INITIAL_BYTES = 256 * 1024;
const HEADER_SCAN_EXTENDED_BYTES = 2 * 1024 * 1024;

const MIN_DIMENSION_PX = 480;
const DARK_LUMA_THRESHOLD = 46;
const GLARE_LUMA_THRESHOLD = 246;
const GLARE_RATIO_THRESHOLD = 0.18;
const BLUR_LAPLACIAN_THRESHOLD = 90;

export type ImageDimensions = {
  width: number;
  height: number;
};

export type ImageLimitValidation =
  { ok: true } | { ok: false; reason: string; width: number; height: number };

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)
  );
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

/**
 * Parses image dimensions directly from common binary headers (PNG IHDR, JPEG SOF,
 * GIF, WebP, BMP) before passing untrusted files to browser image decoders.
 */
export function parseImageDimensionsFromHeader(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;

  // PNG: 8-byte signature + IHDR chunk (width/height at bytes 16..23)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // JPEG: SOI (FF D8) followed by marker segments up to SOF0..SOF15
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 1 < bytes.length) {
      if (bytes[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
      if (pos >= bytes.length) break;
      const marker = bytes[pos];
      pos += 1;

      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        continue;
      }
      if (pos + 1 >= bytes.length) break;
      const segLength = readUint16BE(bytes, pos);
      if (segLength < 2) break;

      if (isJpegSofMarker(marker)) {
        if (pos + 6 >= bytes.length) break;
        const height = readUint16BE(bytes, pos + 3);
        const width = readUint16BE(bytes, pos + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      pos += segLength;
    }
    return null;
  }

  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    const width = readUint16LE(bytes, 6);
    const height = readUint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP + VP8X / VP8L / VP8
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readUint16LE(bytes, 26) & 0x3fff;
      const height = readUint16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // BMP: "BM" + DIB header
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dibSize = readInt32LE(bytes, 14);
    if (dibSize >= 40) {
      const width = Math.abs(readInt32LE(bytes, 18));
      const height = Math.abs(readInt32LE(bytes, 22));
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  return null;
}

export function validateImageLimits(params: {
  byteLength: number;
  width?: number;
  height?: number;
}): ImageLimitValidation {
  if (
    !Number.isFinite(params.byteLength) ||
    params.byteLength <= 0 ||
    params.byteLength > MAX_IMAGE_BYTES
  ) {
    return {
      ok: false,
      width: params.width ?? 0,
      height: params.height ?? 0,
      reason: 'Bilddatei überschreitet das lokale Größenlimit (max. 15 MB)',
    };
  }
  const width = params.width ?? 0;
  const height = params.height ?? 0;
  if (
    width > MAX_IMAGE_DIMENSION_PX ||
    height > MAX_IMAGE_DIMENSION_PX ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    return {
      ok: false,
      width,
      height,
      reason: 'Bildauflösung überschreitet das lokale Limit (max. 40 MP / 12.000 px)',
    };
  }
  return { ok: true };
}

function oversizeReport(width = 0, height = 0, reason: string): PhotoQualityReport {
  return {
    status: 'warn',
    issues: ['low_resolution'],
    summary: reason,
    guidance: 'Bitte ein normales Kamerafoto (max. 15 MB / 40 MP) aufnehmen oder verkleinern.',
    metrics: { width, height, brightness: 0, sharpness: 0, glareRatio: 0 },
  };
}

async function readBlobHeaderDimensions(blob: Blob): Promise<ImageDimensions | null> {
  const initialLen = Math.min(blob.size, HEADER_SCAN_INITIAL_BYTES);
  const initialBytes = new Uint8Array(await blob.slice(0, initialLen).arrayBuffer());
  const parsed = parseImageDimensionsFromHeader(initialBytes);
  if (parsed) return parsed;

  // JPEG files with very large EXIF/ICC APP segments can place SOF beyond 256 KB.
  if (
    initialBytes.length >= 2 &&
    initialBytes[0] === 0xff &&
    initialBytes[1] === 0xd8 &&
    blob.size > HEADER_SCAN_INITIAL_BYTES
  ) {
    const extendedLen = Math.min(blob.size, HEADER_SCAN_EXTENDED_BYTES);
    const extendedBytes = new Uint8Array(await blob.slice(0, extendedLen).arrayBuffer());
    return parseImageDimensionsFromHeader(extendedBytes);
  }
  return null;
}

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
      const limitCheck = validateImageLimits({ byteLength: blob.size, width, height });
      if (!limitCheck.ok) {
        return { rgba: new Uint8ClampedArray(0), sampleWidth: 0, sampleHeight: 0, width, height };
      }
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
    const limitCheck = validateImageLimits({ byteLength: blob.size, width, height });
    if (!limitCheck.ok) {
      return { rgba: new Uint8ClampedArray(0), sampleWidth: 0, sampleHeight: 0, width, height };
    }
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

function unverifiedFormatReport(): PhotoQualityReport {
  return {
    status: 'warn',
    issues: ['low_resolution'],
    summary: 'Format nicht prüfbar – bitte JPEG/PNG/WebP',
    guidance:
      'Bildabmessungen konnten vorab nicht sicher aus dem Datei-Header gelesen werden. Bitte ein reguläres JPEG-, PNG- oder WebP-Foto verwenden.',
    metrics: { width: 0, height: 0, brightness: 0, sharpness: 0, glareRatio: 0 },
  };
}

export async function analyzeImageBlob(blob: Blob): Promise<PhotoQualityReport> {
  const sizeCheck = validateImageLimits({ byteLength: blob.size });
  if (!sizeCheck.ok) {
    return oversizeReport(sizeCheck.width, sizeCheck.height, sizeCheck.reason);
  }

  // Inspect header dimensions before decoding so unknown formats and compressed pixel bombs
  // NEVER hit createImageBitmap, Image, or Canvas.
  const headerDimensions = await readBlobHeaderDimensions(blob);
  if (!headerDimensions) {
    return unverifiedFormatReport();
  }
  const headerCheck = validateImageLimits({
    byteLength: blob.size,
    width: headerDimensions.width,
    height: headerDimensions.height,
  });
  if (!headerCheck.ok) {
    return oversizeReport(headerCheck.width, headerCheck.height, headerCheck.reason);
  }

  const { rgba, sampleWidth, sampleHeight, width, height } =
    await decodeImageDimensionsAndDraw(blob);
  const decodedCheck = validateImageLimits({ byteLength: blob.size, width, height });
  if (!decodedCheck.ok) {
    return oversizeReport(decodedCheck.width, decodedCheck.height, decodedCheck.reason);
  }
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

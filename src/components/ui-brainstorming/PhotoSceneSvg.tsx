import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TransformWrapper,
  TransformComponent,
  type ReactZoomPanPinchRef,
} from 'react-zoom-pan-pinch';
import { Camera, ImageOff, ScanSearch } from 'lucide-react';
import type { BoundingBox2D } from './brainstormingData';
import {
  computeDetectionTagPlacement,
  computeTagStageStyle,
  shortenDetectionTag,
} from './detectionTagPlacement';
import { localizePhotoObservation } from './visitCaseHelpers';

export type SceneKind = 'nameplate' | 'tank' | 'cabinet' | 'roof' | 'hak';

const textureCache = new Map<string, string>();

/**
 * Generates realistic, matte, photographic-feeling technical textures on an HTML5 canvas
 * (brushed aluminum nameplate like the reference photo, realistic dark cellar lighting, zero cartoon clip-art).
 */
function getRealisticSceneDataUrl(kind: SceneKind): string {
  const cached = textureCache.get(kind);
  if (cached) return cached;

  const w = 720;
  const h = 500;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  if (kind === 'nameplate') {
    // Dark appliance casing background
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#2c2b29');
    bg.addColorStop(1, '#181715');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle drop shadow under aluminum plate
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;

    // Brushed aluminum plate
    const px = 64;
    const py = 42;
    const pw = w - 128;
    const ph = h - 84;
    const metal = ctx.createLinearGradient(px, py, px + pw, py + ph);
    metal.addColorStop(0, '#dcdfdd');
    metal.addColorStop(0.35, '#c7cbca');
    metal.addColorStop(0.68, '#b4b9b7');
    metal.addColorStop(1, '#9ea4a2');
    roundRect(ctx, px, py, pw, ph, 22);
    ctx.fillStyle = metal;
    ctx.fill();
    ctx.restore();

    // Fine horizontal brushed metal grain
    ctx.save();
    roundRect(ctx, px, py, pw, ph, 22);
    ctx.clip();
    for (let y = py; y < py + ph; y += 2) {
      ctx.fillStyle = y % 4 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.045)';
      ctx.fillRect(px, y, pw, 1);
    }
    ctx.restore();

    // Plate border bevel
    roundRect(ctx, px, py, pw, ph, 22);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 4 Corner rivets
    for (const [rx, ry] of [
      [px + 28, py + 28],
      [px + pw - 28, py + 28],
      [px + 28, py + ph - 28],
      [px + pw - 28, py + ph - 28],
    ]) {
      const rg = ctx.createRadialGradient(rx - 3, ry - 3, 1, rx, ry, 10);
      rg.addColorStop(0, '#f3f4f4');
      rg.addColorStop(0.6, '#8d9290');
      rg.addColorStop(1, '#4c504e');
      ctx.beginPath();
      ctx.arc(rx, ry, 9, 0, Math.PI * 2);
      ctx.fillStyle = rg;
      ctx.fill();
    }

    // Engraved nameplate typography (matches uploaded screenshot closely)
    ctx.fillStyle = '#1b1d1c';
    ctx.font = '800 32px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('VIESSMANN', px + 48, py + 84);

    ctx.strokeStyle = 'rgba(27,29,28,0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px + 48, py + 104);
    ctx.lineTo(px + pw - 48, py + 104);
    ctx.stroke();

    ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('Vitocal 200-A', px + 48, py + 150);

    const rows: [string, string][] = [
      ['Typ', 'AWO-E-AC 201.A'],
      ['SN', '772398560134'],
      ['Baujahr', '2022'],
      ['Anschluss', '400 V ~ 50 Hz · R290'],
    ];
    const qx = px + pw - 134;
    const qy = py + ph - 132;
    const qs = 84;
    const valueX = px + 168;
    const maxValueWidth = qx - valueX - 18;
    rows.forEach(([k, v], i) => {
      const y = py + 198 + i * 38;
      ctx.fillStyle = '#383c3a';
      ctx.font = '500 19px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(k, px + 48, y, 108);
      ctx.fillStyle = '#141615';
      ctx.font = '600 19px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(v, valueX, y, maxValueWidth);
    });

    // Crisp QR matrix bottom-right
    ctx.fillStyle = '#1b1d1c';
    const cells = 11;
    const cs = qs / cells;
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        const finder = (r < 3 && c < 3) || (r < 3 && c >= cells - 3) || (r >= cells - 3 && c < 3);
        const hash = (r * 17 + c * 31) % 3 === 0;
        if (finder || hash) {
          ctx.fillRect(qx + c * cs, qy + r * cs, cs - 1, cs - 1);
        }
      }
    }
  } else if (kind === 'tank') {
    // Realistic cellar wall & floor lighting
    const wall = ctx.createLinearGradient(0, 0, 0, h);
    wall.addColorStop(0, '#2a2926');
    wall.addColorStop(0.75, '#1e1d1b');
    wall.addColorStop(0.76, '#151412');
    wall.addColorStop(1, '#100f0e');
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, w, h);

    // Copper & insulated pipes
    ctx.strokeStyle = '#9a6b4c';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(360, 74);
    ctx.lineTo(360, 28);
    ctx.lineTo(590, 28);
    ctx.stroke();

    ctx.strokeStyle = '#5a6268';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(475, 165);
    ctx.lineTo(610, 165);
    ctx.lineTo(610, 360);
    ctx.stroke();

    // Cylindrical brushed enamel cylinder with 3D shading
    const tx = 225;
    const ty = 68;
    const tw = 270;
    const th = 368;
    const cyl = ctx.createLinearGradient(tx, ty, tx + tw, ty);
    cyl.addColorStop(0, '#8d918e');
    cyl.addColorStop(0.28, '#dfe2df');
    cyl.addColorStop(0.55, '#cfd3d0');
    cyl.addColorStop(0.88, '#909491');
    cyl.addColorStop(1, '#6c706d');

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 32;
    roundRect(ctx, tx, ty, tw, th, 44);
    ctx.fillStyle = cyl;
    ctx.fill();
    ctx.restore();

    // Thermometer dial
    ctx.beginPath();
    ctx.arc(360, 168, 28, 0, Math.PI * 2);
    ctx.fillStyle = '#f6f6f4';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#3c403e';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(360, 168);
    ctx.lineTo(376, 154);
    ctx.strokeStyle = '#b84a39';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Spec badge on cylinder (generous width, centered typography, never clipped)
    const badgeW = 196;
    const badgeH = 68;
    const badgeX = tx + (tw - badgeW) / 2;
    const badgeY = 234;
    const badgeCenterX = badgeX + badgeW / 2;
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 10);
    ctx.fillStyle = '#1c1d1e';
    ctx.fill();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '700 17px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('VITOCELL 100', badgeCenterX, badgeY + 23, badgeW - 20);
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '500 13.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('300 Liter · 58 °C', badgeCenterX, badgeY + 48, badgeW - 20);
    ctx.restore();
  } else if (kind === 'cabinet') {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#252422');
    bg.addColorStop(1, '#151413');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Steel cabinet frame
    roundRect(ctx, 130, 34, 460, 432, 14);
    ctx.fillStyle = '#c8cac6';
    ctx.fill();
    roundRect(ctx, 152, 54, 416, 392, 8);
    ctx.fillStyle = '#232524';
    ctx.fill();

    // Ferraris meter casing
    roundRect(ctx, 196, 78, 328, 156, 10);
    ctx.fillStyle = '#171918';
    ctx.fill();
    ctx.strokeStyle = '#454947';
    ctx.lineWidth = 2;
    ctx.stroke();

    roundRect(ctx, 232, 104, 256, 44, 5);
    ctx.fillStyle = '#e7e5de';
    ctx.fill();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#181816';
    ctx.font = '700 24px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('0 2 7 5 1 9 , 4', 360, 127, 236);
    ctx.restore();

    // Spinning rotor disc slot
    roundRect(ctx, 250, 172, 220, 18, 9);
    ctx.fillStyle = '#3a3d3b';
    ctx.fill();
    roundRect(ctx, 340, 175, 42, 12, 4);
    ctx.fillStyle = '#c97a3d';
    ctx.fill();

    // Diazed ceramic screw fuses row
    roundRect(ctx, 186, 262, 348, 152, 10);
    ctx.fillStyle = '#2d302e';
    ctx.fill();

    [242, 320, 398, 476].forEach((cx) => {
      ctx.beginPath();
      ctx.arc(cx, 328, 28, 0, Math.PI * 2);
      ctx.fillStyle = '#dedcd4';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#6f7370';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, 328, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#9a6338';
      ctx.fill();
    });
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#d4d4d8';
    ctx.font = '500 15px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('DIAZED II · 25A · BJ ~1978', 360, 390, 320);
    ctx.restore();
  } else if (kind === 'roof') {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#3a4046');
    sky.addColorStop(1, '#202326');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Pitched main tile roof
    ctx.fillStyle = '#7a493c';
    ctx.beginPath();
    ctx.moveTo(60, 310);
    ctx.lineTo(220, 100);
    ctx.lineTo(440, 100);
    ctx.lineTo(395, 310);
    ctx.closePath();
    ctx.fill();

    for (let y = 135; y < 305; y += 34) {
      ctx.strokeStyle = 'rgba(0,0,0,0.28)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(110, y);
      ctx.lineTo(415, y);
      ctx.stroke();
    }

    // Adjacent corrugated fibre-cement garage roof
    ctx.fillStyle = '#808582';
    ctx.beginPath();
    ctx.moveTo(400, 310);
    ctx.lineTo(455, 175);
    ctx.lineTo(665, 175);
    ctx.lineTo(650, 310);
    ctx.closePath();
    ctx.fill();

    for (let x = 445; x < 650; x += 24) {
      ctx.strokeStyle = 'rgba(30,32,30,0.38)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(x + 18, 176);
      ctx.lineTo(x, 309);
      ctx.stroke();
    }

    // Facade wall below
    ctx.fillStyle = '#d8d3c8';
    ctx.fillRect(85, 310, 550, 145);
  } else {
    // HAK box
    ctx.fillStyle = '#1d1c1a';
    ctx.fillRect(0, 0, w, h);
    roundRect(ctx, 200, 76, 320, 340, 18);
    ctx.fillStyle = '#cbc9c2';
    ctx.fill();
    roundRect(ctx, 244, 128, 232, 92, 8);
    ctx.fillStyle = '#f2efe8';
    ctx.fill();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1e1d1b';
    ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('HAK · NH00 · 63 A', 360, 174, 208);
    ctx.restore();
    // Lead seal (Plombe)
    ctx.strokeStyle = '#a88434';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(360, 290);
    ctx.lineTo(360, 355);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(360, 362, 16, 0, Math.PI * 2);
    ctx.fillStyle = '#c89d3c';
    ctx.fill();
  }

  const url = canvas.toDataURL('image/jpeg', 0.9);
  textureCache.set(kind, url);
  return url;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function SceneThumbnail({
  kind = 'nameplate',
  customImageUrl,
}: {
  kind?: SceneKind;
  customImageUrl?: string;
}) {
  const fallbackSrc = useMemo(() => getRealisticSceneDataUrl(kind), [kind]);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [customImageUrl]);

  if (customImageUrl && imgFailed) {
    return (
      <span
        className="ap-thumb-offline"
        role="img"
        aria-label="Originalfoto im Offline-Snapshot nicht geladen"
        title="Originalfoto nicht verfügbar (Server offline)"
      >
        <ImageOff size={16} strokeWidth={1.8} />
      </span>
    );
  }

  const src = customImageUrl ? customImageUrl : fallbackSrc;
  return (
    <img
      src={src}
      alt=""
      className="ap-thumb-img"
      loading="lazy"
      onError={() => {
        if (customImageUrl) setImgFailed(true);
      }}
    />
  );
}

function getDetectionTagLabel(kind: SceneKind, boxLabel?: string, isRealImage = false): string {
  if (isRealImage && boxLabel) {
    const localized = localizePhotoObservation(boxLabel) ?? boxLabel;
    const cleaned = localized.replace(/^Ganzes Bild\s*·\s*/i, '').trim();
    return shortenDetectionTag(cleaned);
  }
  if (kind === 'tank') return '300 l Speicher';
  if (kind === 'nameplate') return 'Vitocal 200-A';
  if (kind === 'cabinet') return 'Diazed · kein ÜSS';
  if (kind === 'hak') return 'HAK · 63 A';
  if (kind === 'roof') {
    return boxLabel?.toLowerCase().includes('pfanne') ? 'Frankfurter Pfanne' : 'Wellplatten prüfen';
  }
  return localizePhotoObservation(boxLabel) ?? 'Markiert';
}

export function ZoomablePhotoStage({
  kind = 'nameplate',
  customImageUrl,
  box2d,
  boxLabel,
  slotLabel,
  evidenceKey,
  onRetake,
}: {
  kind?: SceneKind;
  customImageUrl?: string;
  box2d?: BoundingBox2D;
  boxLabel?: string;
  slotLabel?: string;
  evidenceKey: string;
  /** Shown as a camera button on the photo: take this photo again. */
  onRetake?: () => void;
}) {
  const zoomRef = useRef<ReactZoomPanPinchRef>(null);
  // The magnifier toggles: first tap zooms onto the finding, second tap shows the whole photo.
  const [focused, setFocused] = useState(false);
  const generatedSrc = useMemo(() => getRealisticSceneDataUrl(kind), [kind]);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [customImageUrl, evidenceKey]);

  const hasCustomImage = Boolean(customImageUrl);
  const usingRealImage = hasCustomImage && !imgFailed;
  const realImageUnavailable = hasCustomImage && imgFailed;
  const src = usingRealImage ? customImageUrl! : generatedSrc;
  const detectionTag = getDetectionTagLabel(kind, boxLabel, usingRealImage);
  const tagPlacement = box2d ? computeDetectionTagPlacement(box2d) : null;
  const localizedCaption = localizePhotoObservation(boxLabel);

  // The image is letterboxed (object-fit: contain) inside a fixed-ratio stage. Box coordinates
  // are relative to the photo itself, so the overlay must sit exactly on the drawn photo area.
  const imgRef = useRef<HTMLImageElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  // Distance of the drawn photo's bottom-right corner from the shell's, so the buttons sit on
  // the photo itself and not in the letterbox around it.
  const [overlayInset, setOverlayInset] = useState<{ right: number; bottom: number } | null>(null);
  const [photoRect, setPhotoRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    stageWidth: number;
    stageHeight: number;
  } | null>(null);
  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    const measure = () => {
      const cw = img.clientWidth;
      const ch = img.clientHeight;
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!cw || !ch || !nw || !nh) return;
      const ratio = nw / nh;
      const width = cw / ch > ratio ? ch * ratio : cw;
      const height = width / ratio;
      setPhotoRect({
        left: (cw - width) / 2,
        top: (ch - height) / 2,
        width,
        height,
        stageWidth: cw,
        stageHeight: ch,
      });
      const shell = shellRef.current;
      if (shell) {
        const imgBox = img.getBoundingClientRect();
        const shellBox = shell.getBoundingClientRect();
        const photoRight = imgBox.left + (cw - width) / 2 + width;
        const photoBottom = imgBox.top + (ch - height) / 2 + height;
        setOverlayInset({
          right: Math.max(0, shellBox.right - photoRight) + 10,
          bottom: Math.max(0, shellBox.bottom - photoBottom) + 10,
        });
      }
    };
    measure();
    img.addEventListener('load', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(img);
    return () => {
      img.removeEventListener('load', measure);
      ro?.disconnect();
    };
  }, [src]);

  // Measured: pixel position on the whole stage, so the tag may use the dark bars beside a
  // portrait photo. Before the photo is measured: percent position inside the photo.
  const tagStageStyle =
    box2d && photoRect
      ? computeTagStageStyle(
          box2d,
          photoRect,
          {
            width: photoRect.stageWidth,
            height: photoRect.stageHeight,
          },
          detectionTag,
        )
      : null;

  useEffect(() => {
    setFocused(false);
    if (!zoomRef.current) return;
    zoomRef.current.resetTransform(160);
  }, [evidenceKey]);

  const videoBadgeMatch = slotLabel?.trim().match(/^Video\s+\d{2}:\d{2}/i);
  const videoBadge = videoBadgeMatch ? videoBadgeMatch[0] : undefined;
  const isDemoStage = Boolean(slotLabel && /^Demo\b/i.test(slotLabel.trim()));

  if (realImageUnavailable) {
    return (
      <div className="ap-stage-shell">
        <div className="ap-stage-offline" role="status">
          <span className="ap-stage-offline-icon" aria-hidden="true">
            <ImageOff size={22} strokeWidth={1.8} />
          </span>
          <strong>Originalfoto im Offline-Snapshot nicht geladen</strong>
          <p>
            Der API-Server ist nicht erreichbar, deshalb kann die Bilddatei nicht nachgeladen
            werden.
          </p>
          {localizedCaption && <span className="ap-stage-offline-file">{localizedCaption}</span>}
        </div>
        <div className="ap-stage-bar">
          <span className="ap-stage-caption">
            {videoBadge
              ? `${videoBadge} · Server offline`
              : localizedCaption
                ? `${localizedCaption} · Server offline`
                : 'Originalfoto · Server offline'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="ap-stage-shell" ref={shellRef}>
      <TransformWrapper ref={zoomRef} minScale={1} maxScale={4} centerOnInit>
        {({ resetTransform }) => (
          <>
            <TransformComponent
              wrapperStyle={{ width: '100%', height: '100%' }}
              contentStyle={{ width: '100%', display: 'flex', justifyContent: 'center' }}
            >
              <div className="ap-stage-media">
                <img
                  ref={imgRef}
                  src={src}
                  alt={localizePhotoObservation(boxLabel) ?? 'Belegaufnahme'}
                  className="ap-stage-img"
                  onError={() => {
                    if (hasCustomImage) setImgFailed(true);
                  }}
                />
                {box2d && tagPlacement && (
                  <>
                    <div
                      className="ap-bbox-frame"
                      style={
                        photoRect
                          ? {
                              left: photoRect.left,
                              top: photoRect.top,
                              width: photoRect.width,
                              height: photoRect.height,
                            }
                          : { inset: 0 }
                      }
                    >
                      <svg
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        className="ap-bbox-svg"
                      >
                        <rect
                          id={`bbox-${evidenceKey}`}
                          x={box2d[1]}
                          y={box2d[0]}
                          width={box2d[3] - box2d[1]}
                          height={box2d[2] - box2d[0]}
                          rx={18}
                          fill="rgba(255, 255, 255, 0.08)"
                          stroke="rgba(255, 255, 255, 0.95)"
                          strokeWidth={2}
                          strokeDasharray="8 6"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    </div>
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        // Above the box, else below it, else inside its top edge: the tag never
                        // leaves the stage, also when the box fills the photo.
                        ...(tagStageStyle
                          ? {
                              top: tagStageStyle.top,
                              bottom: tagStageStyle.bottom,
                              left: tagStageStyle.left,
                              right: tagStageStyle.right,
                              maxWidth: tagStageStyle.maxWidth,
                            }
                          : tagPlacement.vertical === 'above'
                            ? { bottom: `calc(${(tagPlacement.bottom ?? 0) / 10}% + 6px)` }
                            : tagPlacement.vertical === 'below'
                              ? { top: `calc(${(tagPlacement.top ?? 0) / 10}% + 6px)` }
                              : { top: `calc(${(tagPlacement.top ?? 0) / 10}% + 8px)` }),
                        // Anchored on the side the box sits on and bounded by the stage on both
                        // sides, so a long observation wraps instead of running out of the frame.
                        ...(tagStageStyle
                          ? {}
                          : {
                              [tagPlacement.horizontal]:
                                tagPlacement.vertical === 'inside'
                                  ? `calc(${tagPlacement.inset / 10}% + 8px)`
                                  : `max(8px, ${tagPlacement.inset / 10}%)`,
                              maxWidth: 'min(calc(100% - 16px), 300px)',
                            }),
                        display: 'inline-flex',
                        alignItems: 'flex-start',
                        gap: 6,
                        padding: '4px 10px',
                        borderRadius: 12,
                        background: 'rgba(17, 17, 19, 0.88)',
                        color: '#ffffff',
                        border: '1px solid rgba(255, 255, 255, 0.28)',
                        backdropFilter: 'blur(8px)',
                        WebkitBackdropFilter: 'blur(8px)',
                        fontSize: 11.5,
                        fontWeight: 600,
                        letterSpacing: '0.01em',
                        lineHeight: 1.25,
                        whiteSpace: 'normal',
                        // Break only words that do not fit on a line at all, never "Hausanschlus|skasten".
                        overflowWrap: 'break-word',
                        pointerEvents: 'none',
                        boxSizing: 'border-box',
                      }}
                    >
                      <span
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: '50%',
                          background: '#ffffff',
                          flexShrink: 0,
                          marginTop: 5,
                        }}
                      />
                      <span>{detectionTag}</span>
                    </span>
                  </>
                )}
              </div>
            </TransformComponent>

            {/* Only a caption that tells something (video second, demo, illustration); a plain
                original photo needs no "Originalaufnahme" line. */}
            {(() => {
              const caption = !usingRealImage
                ? `${localizedCaption ?? 'Beispielbeleg'} · Demo-Illustration`
                : videoBadge
                  ? localizedCaption &&
                    localizedCaption !== 'Originalaufnahme' &&
                    localizedCaption !== 'Foto vorhanden' &&
                    (!box2d || localizedCaption !== detectionTag)
                    ? `${videoBadge} · ${localizedCaption}`
                    : videoBadge
                  : isDemoStage
                    ? localizedCaption &&
                      localizedCaption !== 'Originalaufnahme' &&
                      (!box2d || localizedCaption !== detectionTag)
                      ? `Demo · ${localizedCaption.replace(/^Demo\s*·\s*/i, '')}`
                      : 'Demo · Testaufnahme'
                    : null;
              return caption ? (
                <span
                  className="ap-stage-chip"
                  style={
                    overlayInset && photoRect
                      ? { bottom: overlayInset.bottom, left: overlayInset.right }
                      : undefined
                  }
                >
                  {caption}
                </span>
              ) : null;
            })()}
            {(box2d || onRetake) && (
              <div
                className="ap-stage-overlay-controls"
                style={overlayInset ? { right: overlayInset.right, bottom: overlayInset.bottom } : undefined}
              >
                {onRetake && (
                  <button type="button" aria-label="Foto neu aufnehmen" title="Neu aufnehmen" onClick={onRetake}>
                    <Camera size={16} strokeWidth={2} />
                  </button>
                )}
                {box2d && (
                  <button
                    type="button"
                    aria-label={focused ? 'Ganzes Foto zeigen' : 'Auf Markierung zoomen'}
                    aria-pressed={focused}
                    title={focused ? 'Ganzes Foto' : 'Fokus'}
                    onClick={() => {
                      if (focused) {
                        resetTransform(240);
                        setFocused(false);
                        return;
                      }
                      const el = document.getElementById(`bbox-${evidenceKey}`);
                      if (el && zoomRef.current) {
                        zoomRef.current.zoomToElement(el, 1.65, 240, 'easeOut');
                        setFocused(true);
                      }
                    }}
                  >
                    <ScanSearch size={16} strokeWidth={2} />
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </TransformWrapper>
    </div>
  );
}

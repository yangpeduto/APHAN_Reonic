import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImagePlus, X } from 'lucide-react';
import { assessRgbaPixels, type PhotoQualityReport } from '../photoQuality';
import type { Status } from '../../domain';

type CaptureMode = 'photo' | 'video';

export type CameraTargetSlot = {
  id: string;
  label: string;
  zoneLabel: string;
  status: Status;
  hint: string;
  frameShape: 'plate' | 'tall' | 'wide';
};

export function inferCameraGuideForItem(item: {
  id: string;
  label: string;
  zoneId?: string;
  note?: string;
}): { hint: string; frameShape: 'plate' | 'tall' | 'wide' } {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) {
    return {
      frameShape: 'plate',
      hint: 'Modell, Seriennr. & Baujahr formatfüllend, leicht schräg gegen Blitzspiegelung',
    };
  }
  if (s.includes('hak') || s.includes('hausanschluss') || s.includes('service connection')) {
    return {
      frameShape: 'tall',
      hint: 'Verplombte Abdeckung geschlossen lassen — Sicherungswert & Zuleitung im Rahmen',
    };
  }
  if (s.includes('meter') || s.includes('zähler') || s.includes('cabinet')) {
    return {
      frameShape: 'tall',
      hint: 'Schranktür öffnen: Zählerfeld, Sicherungen & unterer Anschlussraum komplett erfassen',
    };
  }
  if (s.includes('outdoor') || s.includes('aufstellort') || s.includes('nachbar')) {
    return {
      frameShape: 'wide',
      hint: 'Wandabstand, Lichtschacht/Fenster und Richtung Nachbargrenze zusammen zeigen',
    };
  }
  if (s.includes('roof') || s.includes('dach') || s.includes('garag')) {
    return {
      frameShape: 'wide',
      hint: 'Dachfläche inkl. Ziegelprofil, Dachfenster/Gauben oder Wellplatten aufnehmen',
    };
  }
  if (
    s.includes('water') ||
    s.includes('warmwasser') ||
    s.includes('boiler') ||
    s.includes('tank')
  ) {
    return {
      frameShape: 'tall',
      hint: 'Speicher / Wärmeerzeuger komplett mit Rohranschlüssen ins Bild nehmen',
    };
  }
  return {
    frameShape: 'plate',
    hint: 'Bauteil scharf und gut ausgeleuchtet im Rahmen ausrichten',
  };
}

function drawFallbackNameplate(canvas: HTMLCanvasElement) {
  const w = 720;
  const h = 960;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#52555a');
  bg.addColorStop(0.5, '#3b3e42');
  bg.addColorStop(1, '#26282b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const px = 110;
  const py = 275;
  const pw = 500;
  const ph = 330;

  const plate = ctx.createLinearGradient(px, py, px + pw, py + ph);
  plate.addColorStop(0, '#bfc3c7');
  plate.addColorStop(0.45, '#d8dcdf');
  plate.addColorStop(1, '#9ca1a6');
  ctx.fillStyle = plate;
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, 10);
  ctx.fill();
  ctx.strokeStyle = '#686c70';
  ctx.lineWidth = 2;
  ctx.stroke();

  for (const [rx, ry] of [
    [px + 20, py + 20],
    [px + pw - 20, py + 20],
    [px + 20, py + ph - 20],
    [px + pw - 20, py + ph - 20],
  ]) {
    ctx.fillStyle = '#6c7075';
    ctx.beginPath();
    ctx.arc(rx, ry, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#18191b';
  ctx.font = '700 26px -apple-system, Inter, sans-serif';
  ctx.fillText('Heizkessel', px + 42, py + 58);

  ctx.font = '700 32px -apple-system, Inter, sans-serif';
  ctx.fillText('CE', px + pw - 118, py + 62);

  ctx.font = '500 19px -apple-system, Inter, sans-serif';
  ctx.fillText('Modell: HK 24C', px + 42, py + 88);

  const rows: [string, string][] = [
    ['Serien-Nr.:', '24C-098761'],
    ['Nennwärmeleistung:', '24,0 kW'],
    ['Brennstoff:', 'Erdgas (H)'],
    ['Betriebsdruck max.:', '3,0 bar'],
    ['Baujahr:', '2022'],
  ];

  let y = py + 126;
  for (const [label, val] of rows) {
    ctx.strokeStyle = 'rgba(24, 25, 27, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px + 42, y - 22);
    ctx.lineTo(px + pw - 42, y - 22);
    ctx.stroke();

    ctx.fillStyle = '#232528';
    ctx.font = '500 16px -apple-system, Inter, sans-serif';
    ctx.fillText(label, px + 42, y);
    ctx.font = '600 16px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(val, px + 280, y);
    y += 34;
  }

  ctx.fillStyle = '#18191b';
  for (let bx = px + 115; bx < px + pw - 115; bx += 5) {
    const bw = (bx * 7) % 3 === 0 ? 3 : 1.5;
    ctx.fillRect(bx, py + ph - 42, bw, 22);
  }
}

export function CameraViewfinderModal({
  open,
  targetLabel,
  isOffline = false,
  targetSlots = [],
  activeSlotId,
  onSelectSlot,
  onClose,
  onCaptureFiles,
}: {
  open: boolean;
  targetLabel?: string;
  isOffline?: boolean;
  targetSlots?: CameraTargetSlot[];
  activeSlotId?: string;
  onSelectSlot?: (slotId: string) => void;
  onClose: () => void;
  onCaptureFiles: (files: FileList | File[], targetSlotId?: string) => void;
}) {
  const [mode, setMode] = useState<CaptureMode>('photo');
  const [liveReady, setLiveReady] = useState(false);
  const [recordingVideo, setRecordingVideo] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [liveQuality, setLiveQuality] = useState<PhotoQualityReport | null>(null);
  const [capturedSlotIds, setCapturedSlotIds] = useState<string[]>([]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const currentSlot = useMemo(() => {
    if (!targetSlots.length) return undefined;
    return targetSlots.find((s) => s.id === activeSlotId) ?? targetSlots[0];
  }, [targetSlots, activeSlotId]);

  const openPhotoSlotsCount = useMemo(
    () =>
      targetSlots.filter((s) => s.status !== 'filled' && !capturedSlotIds.includes(s.id)).length,
    [targetSlots, capturedSlotIds],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLiveReady(false);
    setRecordingVideo(false);
    setRecordSec(0);
    setCapturedSlotIds([]);

    if (fallbackCanvasRef.current) {
      drawFallbackNameplate(fallbackCanvasRef.current);
    }

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: false,
        })
        .then((stream) => {
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            void videoRef.current.play().then(() => {
              if (!cancelled) setLiveReady(true);
            });
          }
        })
        .catch(() => {
          if (!cancelled) setLiveReady(false);
        });
    }

    return () => {
      cancelled = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open]);

  // Real-time 0 KB offline frame quality check directly inside the live camera viewfinder!
  useEffect(() => {
    if (!open) return;
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 160;
    probeCanvas.height = 120;
    const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const sampleNow = () => {
      if (liveReady && videoRef.current && videoRef.current.videoWidth > 0) {
        ctx.drawImage(videoRef.current, 0, 0, 160, 120);
        const { data } = ctx.getImageData(0, 0, 160, 120);
        setLiveQuality(
          assessRgbaPixels(
            data,
            160,
            120,
            videoRef.current.videoWidth,
            videoRef.current.videoHeight,
          ),
        );
      } else if (fallbackCanvasRef.current) {
        ctx.drawImage(fallbackCanvasRef.current, 0, 0, 160, 120);
        const { data } = ctx.getImageData(0, 0, 160, 120);
        setLiveQuality(assessRgbaPixels(data, 160, 120, 720, 960));
      }
    };

    sampleNow();
    const timer = window.setInterval(sampleNow, 400);
    return () => window.clearInterval(timer);
  }, [open, liveReady]);

  useEffect(() => {
    if (!recordingVideo) return;
    const t = window.setInterval(() => setRecordSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recordingVideo]);

  if (!open) return null;

  function advanceOrCloseAfterCapture(justCapturedId?: string) {
    if (!justCapturedId || !targetSlots.length || !onSelectSlot) {
      onClose();
      return;
    }
    const nextCaptured = Array.from(new Set([...capturedSlotIds, justCapturedId]));
    setCapturedSlotIds(nextCaptured);

    const remainingOpen = targetSlots.find(
      (s) => s.id !== justCapturedId && s.status !== 'filled' && !nextCaptured.includes(s.id),
    );
    if (remainingOpen) {
      onSelectSlot(remainingOpen.id);
    } else {
      onClose();
    }
  }

  async function triggerShutter() {
    const slotId = currentSlot?.id;
    if (mode === 'video') {
      if (recordingVideo) {
        setRecordingVideo(false);
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        } else {
          await captureStillFrame('video-frame', slotId);
        }
        return;
      }

      if (streamRef.current && typeof MediaRecorder !== 'undefined') {
        chunksRef.current = [];
        const rec = new MediaRecorder(streamRef.current);
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data);
        };
        rec.onstop = () => {
          const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'video/webm' });
          const file = new File([blob], `begehung-video-${Date.now()}.webm`, {
            type: blob.type || 'video/webm',
          });
          onCaptureFiles([file], slotId);
          onClose();
        };
        recorderRef.current = rec;
        rec.start();
        setRecordSec(0);
        setRecordingVideo(true);
      } else {
        setRecordSec(0);
        setRecordingVideo(true);
      }
      return;
    }

    await captureStillFrame(slotId || 'kamera', slotId);
  }

  async function captureStillFrame(prefix: string, slotId?: string) {
    const outCanvas = document.createElement('canvas');
    if (liveReady && videoRef.current && videoRef.current.videoWidth > 0) {
      outCanvas.width = videoRef.current.videoWidth;
      outCanvas.height = videoRef.current.videoHeight;
      const ctx = outCanvas.getContext('2d');
      ctx?.drawImage(videoRef.current, 0, 0);
    } else if (fallbackCanvasRef.current) {
      outCanvas.width = fallbackCanvasRef.current.width;
      outCanvas.height = fallbackCanvasRef.current.height;
      const ctx = outCanvas.getContext('2d');
      ctx?.drawImage(fallbackCanvasRef.current, 0, 0);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92),
    );
    if (!blob) return;
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
    const file = new File([blob], `${safePrefix}-${Date.now()}.jpg`, { type: 'image/jpeg' });
    onCaptureFiles([file], slotId);
    advanceOrCloseAfterCapture(slotId);
  }

  const liveBadgeText = liveQuality
    ? liveQuality.status === 'good'
      ? `Scharf & hell (${liveQuality.metrics.brightness})`
      : liveQuality.summary
    : 'Prüfe Licht & Fokus …';

  return (
    <div className="ap-cam-overlay" role="dialog" aria-modal="true" aria-label="Geführte Kamera">
      <div className="ap-cam-shell">
        {/* Top Bar inside Viewfinder */}
        <div className="ap-cam-topbar">
          <button
            type="button"
            className="ap-cam-icon-btn"
            onClick={onClose}
            aria-label="Kamera schließen"
          >
            <X size={20} />
          </button>

          <span className="ap-cam-target">
            {recordingVideo
              ? `● ${String(Math.floor(recordSec / 60)).padStart(2, '0')}:${String(recordSec % 60).padStart(2, '0')}`
              : currentSlot
                ? `${currentSlot.zoneLabel} · ${openPhotoSlotsCount > 0 ? `${openPhotoSlotsCount} offen` : 'Alle aufgenommen'}`
                : targetLabel
                  ? `${targetLabel} fotografieren`
                  : 'Bauteil im Rahmen ausrichten'}
          </span>

          <label className="ap-cam-upload-btn" title="Vorhandene Datei auswählen">
            <ImagePlus size={16} />
            <span>Datei</span>
            <input
              type="file"
              accept="image/*,video/*"
              multiple
              onChange={(e) => {
                if (e.target.files?.length) {
                  onCaptureFiles(e.target.files, currentSlot?.id);
                  onClose();
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {isOffline && (
          <div
            className="ap-cam-offline-banner"
            role="status"
            style={{
              background: '#18181b',
              color: '#d4d4d8',
              fontSize: 12,
              lineHeight: 1.3,
              padding: '6px 16px',
              textAlign: 'center',
              borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            Offline · Lokal gespeichert &amp; sofort geprüft
          </div>
        )}

        {/* Guided Checklist Slot Strip directly inside Camera! */}
        {targetSlots.length > 0 && (
          <div className="ap-cam-slot-strip" role="tablist" aria-label="Zu fotografierende Punkte">
            {targetSlots.map((slot) => {
              const isSelected = currentSlot?.id === slot.id;
              const isDone = slot.status === 'filled' || capturedSlotIds.includes(slot.id);
              return (
                <button
                  key={slot.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`ap-cam-slot-chip ${isSelected ? 'active' : ''} ${isDone ? 'done' : ''}`}
                  onClick={() => onSelectSlot?.(slot.id)}
                >
                  <span className="ap-cam-slot-dot" aria-hidden="true">
                    {isDone ? <Check size={11} strokeWidth={2.8} /> : '○'}
                  </span>
                  <span>{slot.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Live Viewfinder Stage + Adaptive 4 Corner Brackets + Live Quality Pill */}
        <div className="ap-cam-stage">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`ap-cam-video ${liveReady ? 'visible' : ''}`}
          />
          <canvas
            ref={fallbackCanvasRef}
            className={`ap-cam-fallback ${liveReady ? 'hidden' : ''}`}
          />

          {/* Live 0 KB Offline Quality Indicator */}
          <div
            className={`ap-cam-live-quality ${liveQuality?.status === 'warn' ? 'warn' : 'ok'}`}
            aria-live="polite"
          >
            <span className="ap-cam-quality-dot" aria-hidden="true" />
            <span>{liveBadgeText}</span>
          </div>

          {/* Adaptive 4-Corner Scan Brackets (plate / tall / wide) */}
          <div
            className={`ap-cam-frame shape-${currentSlot?.frameShape ?? 'plate'}`}
            aria-hidden="true"
          >
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
          </div>

          {/* Calm 1-Line Shot Guidance inside Viewfinder */}
          <div className="ap-cam-guide-banner">
            <strong>
              {currentSlot?.label ?? (targetLabel ? `${targetLabel} fotografieren` : 'Aufnahme')}
            </strong>
            <span>
              {currentSlot?.hint ?? 'Bauteil ruhig und gut ausgeleuchtet im Rahmen ausrichten'}
            </span>
          </div>
        </div>

        {/* Bottom Controls: Foto | Video Pill + Big Round White Shutter + Done Shortcut */}
        <div className="ap-cam-controls">
          <div className="ap-cam-mode-pill" role="tablist" aria-label="Aufnahmemodus">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'photo'}
              className={mode === 'photo' ? 'active' : ''}
              onClick={() => setMode('photo')}
            >
              Foto
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'video'}
              className={mode === 'video' ? 'active' : ''}
              onClick={() => setMode('video')}
            >
              Video
            </button>
          </div>

          <div className="ap-cam-shutter-row">
            <span className="ap-cam-side-spacer" aria-hidden="true" />
            <button
              type="button"
              className={`ap-cam-shutter ${mode === 'video' ? 'video' : ''} ${recordingVideo ? 'recording' : ''}`}
              onClick={() => void triggerShutter()}
              aria-label={
                mode === 'photo' ? 'Foto auslösen' : recordingVideo ? 'Stopp' : 'Video starten'
              }
            >
              <span className="ap-cam-shutter-inner" />
            </button>
            <button type="button" className="ap-cam-done-btn" onClick={onClose}>
              Fertig
            </button>
          </div>

          <div className="ap-cam-homebar" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

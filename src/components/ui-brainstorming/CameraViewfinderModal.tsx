import { useEffect, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';

type CaptureMode = 'photo' | 'video';

function drawFallbackNameplate(canvas: HTMLCanvasElement) {
  const w = 720;
  const h = 960;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Brushed dark appliance housing
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#52555a');
  bg.addColorStop(0.5, '#3b3e42');
  bg.addColorStop(1, '#26282b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Metallic nameplate in center (matches reference photo "Heizkessel Modell: HK 24C")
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

  // Corner rivets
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

  // Barcode strip
  ctx.fillStyle = '#18191b';
  for (let bx = px + 115; bx < px + pw - 115; bx += 5) {
    const bw = (bx * 7) % 3 === 0 ? 3 : 1.5;
    ctx.fillRect(bx, py + ph - 42, bw, 22);
  }
}

export function CameraViewfinderModal({
  open,
  targetLabel,
  onClose,
  onCaptureFiles,
}: {
  open: boolean;
  targetLabel?: string;
  onClose: () => void;
  onCaptureFiles: (files: FileList | File[]) => void;
}) {
  const [mode, setMode] = useState<CaptureMode>('photo');
  const [liveReady, setLiveReady] = useState(false);
  const [recordingVideo, setRecordingVideo] = useState(false);
  const [recordSec, setRecordSec] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLiveReady(false);
    setRecordingVideo(false);
    setRecordSec(0);

    if (fallbackCanvasRef.current) {
      drawFallbackNameplate(fallbackCanvasRef.current);
    }

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: true,
        })
        .catch(() =>
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
            audio: false,
          }),
        )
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

  useEffect(() => {
    if (!recordingVideo) return;
    const t = window.setInterval(() => setRecordSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recordingVideo]);

  if (!open) return null;

  async function triggerShutter() {
    if (mode === 'video') {
      if (recordingVideo) {
        setRecordingVideo(false);
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        } else {
          // Fallback: save snapshot frame if MediaRecorder unavailable
          await captureStillFrame('video-frame');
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
          onCaptureFiles([file]);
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

    await captureStillFrame('kamera');
  }

  async function captureStillFrame(prefix: string) {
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
    const file = new File([blob], `${prefix}-${Date.now()}.jpg`, { type: 'image/jpeg' });
    onCaptureFiles([file]);
    onClose();
  }

  return (
    <div className="ap-cam-overlay" role="dialog" aria-modal="true" aria-label="Kamera">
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
              ? `● 00:0${Math.min(recordSec, 9)}`
              : targetLabel || 'Typenschild / Bauteil im Rahmen ausrichten'}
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
                  onCaptureFiles(e.target.files);
                  onClose();
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {/* Live Viewfinder Stage + 4 Corner Brackets */}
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

          {/* White 4-Corner Scan Brackets (1:1 like Reference Photo) */}
          <div className="ap-cam-frame" aria-hidden="true">
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
          </div>
        </div>

        {/* Bottom Controls: Foto | Video Pill + Big Round White Shutter */}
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

          <div className="ap-cam-homebar" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

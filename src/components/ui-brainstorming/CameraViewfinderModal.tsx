import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImagePlus, X } from 'lucide-react';
import { analyzeImageBlob, assessRgbaPixels, type QualityIssueCode } from '../photoQuality';
import type { Status } from '../../domain';
import {
  TOUR_CANVAS_HEIGHT,
  TOUR_CANVAS_WIDTH,
  blobToBase64,
  canvasToJpegBlob,
  drawTourFrame,
  loadTourScenes,
  requestLiveFrameCheck,
  type LiveFrameResponse,
  type LoadedTourScene,
} from './liveFrameCheck';
import './cameraViewfinder.css';

type CaptureMode = 'photo' | 'video';

export type CameraTargetSlot = {
  id: string;
  label: string;
  zoneLabel: string;
  status: Status;
  hint: string;
  frameShape: 'plate' | 'tall' | 'wide';
};

type FrameShape = 'plate' | 'tall' | 'wide';

/**
 * Per checklist point: `hint` is the caption in the viewfinder (max. 4 words),
 * `requirement` is the full expectation the live check judges a frame against.
 */
export function inferCameraGuideForItem(item: {
  id: string;
  label: string;
  zoneId?: string;
  note?: string;
}): { hint: string; requirement: string; frameShape: FrameShape } {
  const s = `${item.id} ${item.label}`.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) {
    return {
      frameShape: 'plate',
      hint: 'Formatfüllend, leicht schräg',
      requirement: 'Modell, Seriennummer und Baujahr formatfüllend und lesbar',
    };
  }
  if (s.includes('hak') || s.includes('hausanschluss') || s.includes('service connection')) {
    return {
      frameShape: 'tall',
      hint: 'Geschlossen mit Plombe zeigen',
      requirement:
        'Geschlossener, verplombter Kasten komplett im Bild; Abdeckung bleibt zu, Sicherungswert und Zuleitung sichtbar',
    };
  }
  if (s.includes('meter') || s.includes('zähler') || s.includes('cabinet')) {
    return {
      frameShape: 'tall',
      hint: 'Tür offen, komplett zeigen',
      requirement: 'Schranktür offen: Zählerfeld, Sicherungen und unterer Anschlussraum komplett',
    };
  }
  if (s.includes('outdoor') || s.includes('aufstellort') || s.includes('nachbar')) {
    return {
      frameShape: 'wide',
      hint: 'Wand und Grenze zeigen',
      requirement: 'Aufstellfläche mit Wandabstand und Richtung Nachbargrenze zusammen im Bild',
    };
  }
  if (s.includes('roof') || s.includes('dach') || s.includes('garag')) {
    return {
      frameShape: 'wide',
      hint: 'Fläche und Ziegel zeigen',
      requirement: 'Dachfläche mit erkennbarem Ziegelprofil bzw. Dacheindeckung',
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
      hint: 'Komplett mit Rohranschlüssen',
      requirement: 'Speicher bzw. Wärmeerzeuger komplett mit Rohranschlüssen',
    };
  }
  return {
    frameShape: 'plate',
    hint: 'Scharf und hell ausrichten',
    requirement: 'Bauteil vollständig, scharf und gut ausgeleuchtet',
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

const QUALITY_WORDS: Record<QualityIssueCode, string> = {
  too_dark: 'Mehr Licht',
  glare: 'Schräg halten',
  blurry: 'Ruhig halten',
  low_resolution: 'Näher ran',
};

function qualityWord(issues: QualityIssueCode[]): string | null {
  for (const code of ['too_dark', 'glare', 'blurry', 'low_resolution'] as const) {
    if (issues.includes(code)) return QUALITY_WORDS[code];
  }
  return null;
}

type ProbeState = { issues: QualityIssueCode[]; steady: boolean };

type LiveStatus =
  | { kind: 'searching' }
  | { kind: 'retry'; label: string; text: string }
  | { kind: 'check'; label: string; nextLabel?: string }
  | { kind: 'known'; label: string; nextLabel?: string }
  | { kind: 'error' }
  | { kind: 'unavailable' }
  | { kind: 'tour-failed' }
  | { kind: 'tour-done'; count: number };

type CameraState = 'pending' | 'live' | 'none';

/** Gap between two live checks after an answer arrived. The check itself takes ~3 s. */
const LIVE_GAP_MS = 500;
/** How long a confirmed point stays on screen before the next one is searched. */
const LIVE_CONFIRM_HOLD_MS = 1700;
/** A steady but soft frame is sent anyway after this time, so the model decides. */
const LIVE_BLUR_PATIENCE_MS = 2500;
const LIVE_FRAME_MAX_SIDE = 896;
const EVIDENCE_MAX_SIDE = 1600;

export function CameraViewfinderModal({
  open,
  targetLabel,
  isOffline = false,
  tour = false,
  targetSlots = [],
  activeSlotId,
  onSelectSlot,
  onClose,
  onCaptureFiles,
}: {
  open: boolean;
  targetLabel?: string;
  isOffline?: boolean;
  /** Office test tour: test-case photos replace the camera, the live check stays real. */
  tour?: boolean;
  targetSlots?: CameraTargetSlot[];
  activeSlotId?: string;
  onSelectSlot?: (slotId: string) => void;
  onClose: () => void;
  onCaptureFiles: (files: FileList | File[], targetSlotId?: string) => void;
}) {
  const [mode, setMode] = useState<CaptureMode>('photo');
  const [cameraState, setCameraState] = useState<CameraState>('pending');
  const [probe, setProbe] = useState<ProbeState | null>(null);
  const [capturedSlotIds, setCapturedSlotIds] = useState<string[]>([]);
  const [captureCount, setCaptureCount] = useState(0);
  const [lastThumbUrl, setLastThumbUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [live, setLive] = useState<LiveStatus>({ kind: 'searching' });
  const [busy, setBusy] = useState(false);
  const [flashKey, setFlashKey] = useState(0);
  const [confirmKey, setConfirmKey] = useState(0);
  const [recordingVideo, setRecordingVideo] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recAudioStreamRef = useRef<MediaStream | null>(null);
  const recChunksRef = useRef<Blob[]>([]);

  // The checklist re-sorts itself when a point gets its photo. Inside the camera the points
  // keep the order they had when it was opened, so the dots never jump around.
  const slotOrderRef = useRef<string[]>([]);
  if (!open) slotOrderRef.current = [];
  else {
    for (const slot of targetSlots) {
      if (!slotOrderRef.current.includes(slot.id)) slotOrderRef.current.push(slot.id);
    }
  }
  const slots = useMemo(() => {
    const order = slotOrderRef.current;
    return [...targetSlots]
      .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
      .map((slot) => ({
        ...slot,
        requirement: inferCameraGuideForItem(slot).requirement,
      }));
  }, [targetSlots]);
  const currentSlot = useMemo(
    () => (slots.length ? (slots.find((s) => s.id === activeSlotId) ?? slots[0]) : undefined),
    [slots, activeSlotId],
  );

  // Async work (camera frames, server answers) always reads the latest props and state.
  const latest = useRef({
    slots,
    currentSlot,
    capturedSlotIds,
    cameraState,
    onSelectSlot,
    onClose,
    onCaptureFiles,
  });
  latest.current = {
    slots,
    currentSlot,
    capturedSlotIds,
    cameraState,
    onSelectSlot,
    onClose,
    onCaptureFiles,
  };

  const sessionRef = useRef(0);
  const inFlightSessionRef = useRef(0);
  const lastAnswerAtRef = useRef(0);
  const holdUntilRef = useRef(0);
  const blurSinceRef = useRef(0);
  const probeRef = useRef<ProbeState | null>(null);
  const prevLumaRef = useRef<Float32Array | null>(null);
  const timersRef = useRef<number[]>([]);
  const thumbUrlRef = useRef<string | null>(null);

  const tourScenesRef = useRef<LoadedTourScene[] | null>(null);
  const tourIndexRef = useRef(0);
  const tourSceneStartRef = useRef(0);
  const tourAdvanceAtRef = useRef(0);
  const tourCheckedRef = useRef(0);
  const [tourEnded, setTourEnded] = useState(false);

  const liveActive =
    open &&
    mode === 'video' &&
    !recordingVideo &&
    !isOffline &&
    !tourEnded &&
    live.kind !== 'unavailable' &&
    live.kind !== 'tour-failed' &&
    cameraState !== 'pending';

  function later(fn: () => void, ms: number) {
    const session = sessionRef.current;
    const id = window.setTimeout(() => {
      if (session === sessionRef.current) fn();
    }, ms);
    timersRef.current.push(id);
  }

  function isSlotDone(slot: { id: string; status: Status }) {
    return slot.status === 'filled' || latest.current.capturedSlotIds.includes(slot.id);
  }

  function nextOpenSlot(afterId: string, alsoDone: string[] = []) {
    return latest.current.slots.find(
      (s) => s.id !== afterId && !alsoDone.includes(s.id) && !isSlotDone(s),
    );
  }

  /* ---------------- Camera, demo image or test tour as frame source ---------------- */

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let raf = 0;
    const session = ++sessionRef.current;

    setMode(tour ? 'video' : 'photo');
    setCameraState('pending');
    setProbe(null);
    setCapturedSlotIds([]);
    setCaptureCount(0);
    setLastThumbUrl(null);
    setNotice(null);
    setLive({ kind: 'searching' });
    setBusy(false);
    setRecordingVideo(false);
    setRecordSeconds(0);
    setTourEnded(false);
    probeRef.current = null;
    prevLumaRef.current = null;
    holdUntilRef.current = 0;
    blurSinceRef.current = 0;
    tourScenesRef.current = null;
    tourIndexRef.current = 0;
    tourAdvanceAtRef.current = 0;
    tourCheckedRef.current = 0;

    if (tour) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = TOUR_CANVAS_WIDTH;
        canvas.height = TOUR_CANVAS_HEIGHT;
      }
      void loadTourScenes()
        .then((scenes) => {
          if (cancelled || !canvasRef.current) return;
          tourScenesRef.current = scenes;
          tourSceneStartRef.current = performance.now();
          setCameraState('none');

          let lastDraw = 0;
          const loop = (now: number) => {
            if (cancelled || session !== sessionRef.current) return;
            const scene = scenes[tourIndexRef.current];
            const elapsed = now - tourSceneStartRef.current;
            const waiting = inFlightSessionRef.current === session;
            const advanceAt = tourAdvanceAtRef.current;
            if ((advanceAt && now >= advanceAt) || (elapsed > scene.maxMs && !waiting)) {
              if (tourIndexRef.current + 1 < scenes.length) {
                tourIndexRef.current += 1;
                tourSceneStartRef.current = now;
                tourAdvanceAtRef.current = 0;
                blurSinceRef.current = 0;
                setLive({ kind: 'searching' });
              } else {
                setTourEnded(true);
                setLive({ kind: 'tour-done', count: tourCheckedRef.current });
                return;
              }
            }
            if (now - lastDraw > 30 && canvasRef.current) {
              lastDraw = now;
              drawTourFrame(
                canvasRef.current,
                scenes[tourIndexRef.current],
                now - tourSceneStartRef.current,
              );
            }
            raf = requestAnimationFrame(loop);
          };
          raf = requestAnimationFrame(loop);
        })
        .catch(() => {
          if (cancelled) return;
          setCameraState('none');
          setLive({ kind: 'tour-failed' });
        });
    } else {
      if (canvasRef.current) drawFallbackNameplate(canvasRef.current);
      const media = navigator.mediaDevices;
      if (!media?.getUserMedia) {
        setCameraState('none');
      } else {
        // An unanswered permission prompt must not leave a black screen: show the labelled
        // demo image meanwhile and switch to the camera as soon as it is granted.
        const pendingTimer = window.setTimeout(() => {
          if (!cancelled) setCameraState((state) => (state === 'pending' ? 'none' : state));
        }, 2500);
        timersRef.current.push(pendingTimer);
        media
          .getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          })
          .then((stream) => {
            if (cancelled) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            streamRef.current = stream;
            const video = videoRef.current;
            if (!video) return;
            video.srcObject = stream;
            return video.play().then(() => {
              if (!cancelled) setCameraState('live');
            });
          })
          .catch(() => {
            if (!cancelled) setCameraState('none');
          });
      }
    }

    return () => {
      cancelled = true;
      sessionRef.current += 1;
      cancelAnimationFrame(raf);
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      }
      recorderRef.current = null;
      recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
      thumbUrlRef.current = null;
    };
  }, [open, tour]);

  function frameSource(): { el: CanvasImageSource; w: number; h: number } | null {
    const video = videoRef.current;
    if (latest.current.cameraState === 'live' && video && video.videoWidth > 0) {
      return { el: video, w: video.videoWidth, h: video.videoHeight };
    }
    const canvas = canvasRef.current;
    if (latest.current.cameraState === 'none' && canvas && canvas.width > 0) {
      return { el: canvas, w: canvas.width, h: canvas.height };
    }
    return null;
  }

  /** The part of the frame that is visible in the viewfinder, scaled to `maxSide`. */
  function grabVisibleFrame(maxSide: number): HTMLCanvasElement | null {
    const src = frameSource();
    if (!src) return null;
    const rect = stageRef.current?.getBoundingClientRect();
    const aspect = rect && rect.height > 0 ? rect.width / rect.height : src.w / src.h;
    let cw = src.w;
    let ch = src.h;
    if (src.w / src.h > aspect) cw = src.h * aspect;
    else ch = src.w / aspect;
    // Very small webcams: keep the full frame instead of an unusable crop.
    if (Math.min(cw, ch) < 480) {
      cw = src.w;
      ch = src.h;
    }
    const scale = Math.min(1, maxSide / Math.max(cw, ch));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(cw * scale));
    out.height = Math.max(1, Math.round(ch * scale));
    const ctx = out.getContext('2d', { willReadFrequently: maxSide <= 200 });
    if (!ctx) return null;
    ctx.drawImage(src.el, (src.w - cw) / 2, (src.h - ch) / 2, cw, ch, 0, 0, out.width, out.height);
    return out;
  }

  /* ---------------- Local 0 KB check: light, sharpness, steadiness ---------------- */

  useEffect(() => {
    if (!open || cameraState === 'pending') return;

    const sample = () => {
      const small = grabVisibleFrame(160);
      const ctx = small?.getContext('2d', { willReadFrequently: true });
      if (!small || !ctx) return;
      const { data } = ctx.getImageData(0, 0, small.width, small.height);
      const report = assessRgbaPixels(data, small.width, small.height, 1280, 1280);

      const pixels = small.width * small.height;
      const luma = new Float32Array(pixels);
      for (let i = 0; i < pixels; i++) {
        luma[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
      }
      const prev = prevLumaRef.current;
      let steady = false;
      if (prev && prev.length === pixels) {
        let diff = 0;
        for (let i = 0; i < pixels; i++) diff += Math.abs(luma[i] - prev[i]);
        steady = diff / pixels < 7;
      }
      prevLumaRef.current = luma;

      const next: ProbeState = { issues: report.issues, steady };
      probeRef.current = next;
      setProbe((old) =>
        old && old.steady === next.steady && old.issues.join() === next.issues.join() ? old : next,
      );
    };

    sample();
    const timer = window.setInterval(sample, 350);
    return () => window.clearInterval(timer);
  }, [open, cameraState]);

  /* ---------------- Live check loop (Video) ---------------- */

  function handleLiveAnswer(
    res: LiveFrameResponse,
    evidence: HTMLCanvasElement,
    session: number,
  ): Promise<void> | void {
    if (res.mode === 'unavailable') {
      setLive({ kind: 'unavailable' });
      return;
    }
    const scene = tourScenesRef.current?.[tourIndexRef.current];
    const endSceneOn = (kind: 'none' | 'retry', afterMs: number) => {
      if (scene?.advanceOn?.includes(kind)) {
        tourAdvanceAtRef.current = performance.now() + afterMs;
      }
    };

    const matched = res.matchedItemId
      ? latest.current.slots.find((s) => s.id === res.matchedItemId)
      : undefined;
    if (!matched || res.verdict === 'none') {
      setLive({ kind: 'searching' });
      endSceneOn('none', 1400);
      return;
    }

    if (isSlotDone(matched)) {
      setLive({
        kind: 'known',
        label: matched.label,
        nextLabel: nextOpenSlot(matched.id)?.label,
      });
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      if (scene) tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      return;
    }

    if (res.verdict === 'retry') {
      latest.current.onSelectSlot?.(matched.id);
      setLive({ kind: 'retry', label: matched.label, text: res.hint });
      endSceneOn('retry', 2800);
      return;
    }

    return (async () => {
      const blob = await canvasToJpegBlob(evidence, 0.9);
      if (!blob || session !== sessionRef.current) return;
      const prefix = tour ? 'demo-rundgang' : cameraState === 'live' ? 'live' : 'demo-live';
      const file = new File([blob], `${prefix}-${safeName(matched.id)}-${Date.now()}.jpg`, {
        type: 'image/jpeg',
      });
      // Same local check the checklist runs on every photo: a frame it would reject is no ✓.
      const report = await analyzeImageBlob(file);
      if (session !== sessionRef.current) return;
      if (report.status === 'warn') {
        latest.current.onSelectSlot?.(matched.id);
        setLive({
          kind: 'retry',
          label: matched.label,
          text: qualityWord(report.issues) ?? 'Nochmal ruhig halten',
        });
        return;
      }

      latest.current.onCaptureFiles([file], matched.id);
      rememberCapture(matched.id, blob);
      const next = nextOpenSlot(matched.id, [matched.id]);
      setLive({ kind: 'check', label: matched.label, nextLabel: next?.label });
      setConfirmKey((k) => k + 1);
      navigator.vibrate?.(30);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      if (scene) {
        tourCheckedRef.current += 1;
        tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      }
      later(() => {
        if (next) latest.current.onSelectSlot?.(next.id);
        setLive((s) => (s.kind === 'check' ? { kind: 'searching' } : s));
      }, LIVE_CONFIRM_HOLD_MS);
    })();
  }

  async function sendLiveFrame() {
    const targets = latest.current.slots.map((s) => ({
      id: s.id,
      label: s.label,
      requirement: s.requirement,
    }));
    if (!targets.length) return;
    const small = grabVisibleFrame(LIVE_FRAME_MAX_SIDE);
    const evidence = grabVisibleFrame(EVIDENCE_MAX_SIDE);
    if (!small || !evidence) return;

    const session = sessionRef.current;
    inFlightSessionRef.current = session;
    setBusy(true);
    try {
      const blob = await canvasToJpegBlob(small, 0.72);
      if (!blob) return;
      const res = await requestLiveFrameCheck({
        imageBase64: await blobToBase64(blob),
        mimeType: 'image/jpeg',
        targets,
      });
      if (session !== sessionRef.current) return;
      await handleLiveAnswer(res, evidence, session);
    } catch {
      if (session === sessionRef.current) setLive({ kind: 'error' });
    } finally {
      if (inFlightSessionRef.current === session) inFlightSessionRef.current = 0;
      if (session === sessionRef.current) {
        lastAnswerAtRef.current = performance.now();
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    if (!liveActive) return;
    const tick = () => {
      const now = performance.now();
      if (inFlightSessionRef.current === sessionRef.current) return;
      if (now < holdUntilRef.current || now - lastAnswerAtRef.current < LIVE_GAP_MS) return;
      const state = probeRef.current;
      if (!state || !state.steady || state.issues.includes('too_dark')) {
        blurSinceRef.current = 0;
        return;
      }
      if (state.issues.includes('blurry')) {
        if (!blurSinceRef.current) blurSinceRef.current = now;
        if (now - blurSinceRef.current < LIVE_BLUR_PATIENCE_MS) return;
      } else {
        blurSinceRef.current = 0;
      }
      void sendLiveFrame();
    };
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
    // sendLiveFrame only reads refs, so the loop does not restart on every render.
  }, [liveActive]);

  useEffect(() => {
    if (!recordingVideo) return;
    const timer = window.setInterval(() => {
      setRecordSeconds((s) => {
        if (s + 1 >= 120) {
          stopVideoRecording(true);
          return 120;
        }
        return s + 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recordingVideo]);

  /* ---------------- Captures ---------------- */

  function stopVideoRecording(deliver = true) {
    const rec = recorderRef.current;
    recorderRef.current = null;
    setRecordingVideo(false);
    if (!rec) {
      recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      return;
    }
    if (!deliver) {
      rec.onstop = null;
      if (rec.state !== 'inactive') rec.stop();
      recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      return;
    }
    if (rec.state !== 'inactive') {
      rec.stop();
    }
  }

  async function startVideoRecording() {
    if (typeof MediaRecorder === 'undefined') {
      showNotice('Videoaufnahme hier nicht unterstützt');
      return;
    }
    const session = sessionRef.current;
    let videoTracks: MediaStreamTrack[] = [];
    let isDemoSource = false;
    if (latest.current.cameraState === 'live' && streamRef.current) {
      videoTracks = streamRef.current.getVideoTracks();
    } else if (canvasRef.current && typeof canvasRef.current.captureStream === 'function') {
      videoTracks = canvasRef.current.captureStream(15).getVideoTracks();
      isDemoSource = true;
    }
    if (!videoTracks.length) {
      showNotice('Keine Videoquelle bereit');
      return;
    }

    let audioStream: MediaStream | null = null;
    if (!isDemoSource && navigator.mediaDevices?.getUserMedia) {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
    }
    if (session !== sessionRef.current) {
      audioStream?.getTracks().forEach((t) => t.stop());
      return;
    }
    recAudioStreamRef.current = audioStream;

    const combined = new MediaStream([...videoTracks, ...(audioStream?.getAudioTracks() ?? [])]);
    const preferredMime = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(
      (m) =>
        typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m),
    );

    try {
      recChunksRef.current = [];
      const rec = preferredMime
        ? new MediaRecorder(combined, { mimeType: preferredMime })
        : new MediaRecorder(combined);
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) recChunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
        recAudioStreamRef.current = null;
        if (isDemoSource) {
          videoTracks.forEach((t) => t.stop());
        }
        if (session !== sessionRef.current) return;
        const mime = rec.mimeType || preferredMime || 'video/webm';
        const blob = new Blob(recChunksRef.current, { type: mime });
        recChunksRef.current = [];
        if (blob.size === 0) {
          showNotice('Video zu kurz · nochmal aufnehmen');
          return;
        }
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const prefix = isDemoSource ? 'demo-rundgang' : 'rundgang';
        const file = new File([blob], `${prefix}-${Date.now()}.${ext}`, { type: mime });
        latest.current.onCaptureFiles([file], latest.current.currentSlot?.id);
        latest.current.onClose();
      };
      recorderRef.current = rec;
      rec.start(250);
      setRecordSeconds(0);
      setNotice(null);
      setRecordingVideo(true);
      navigator.vibrate?.(25);
    } catch {
      audioStream?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      showNotice('Videoaufnahme konnte nicht starten');
    }
  }

  function rememberCapture(slotId: string | undefined, blob: Blob) {
    if (slotId) setCapturedSlotIds((prev) => (prev.includes(slotId) ? prev : [...prev, slotId]));
    setCaptureCount((n) => n + 1);
    if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
    thumbUrlRef.current = URL.createObjectURL(blob);
    setLastThumbUrl(thumbUrlRef.current);
  }

  function showNotice(text: string) {
    setNotice(text);
    later(() => setNotice((current) => (current === text ? null : current)), 2600);
  }

  async function triggerShutter() {
    const frame = grabVisibleFrame(EVIDENCE_MAX_SIDE);
    if (!frame) return;
    const slot = latest.current.currentSlot;
    const session = sessionRef.current;
    setFlashKey((k) => k + 1);

    const blob = await canvasToJpegBlob(frame, 0.92);
    if (!blob || session !== sessionRef.current) return;
    const prefix = tour
      ? 'demo-rundgang'
      : cameraState === 'live'
        ? (slot?.id ?? 'kamera')
        : 'demo';
    const file = new File([blob], `${safeName(prefix)}-${Date.now()}.jpg`, { type: 'image/jpeg' });
    const report = await analyzeImageBlob(file);
    if (session !== sessionRef.current) return;

    // The checklist keeps every original, also the ones the local check complains about.
    latest.current.onCaptureFiles([file], slot?.id);

    if (report.status === 'warn') {
      showNotice(`${qualityWord(report.issues) ?? 'Unscharf'} · nochmal aufnehmen`);
      return;
    }

    rememberCapture(slot?.id, blob);
    navigator.vibrate?.(20);
    if (!slot) {
      later(() => latest.current.onClose(), 450);
      return;
    }
    const next = nextOpenSlot(slot.id, [slot.id]);
    if (mode === 'video') {
      setLive({ kind: 'check', label: slot.label, nextLabel: next?.label });
      setConfirmKey((k) => k + 1);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      later(() => {
        if (next) latest.current.onSelectSlot?.(next.id);
        setLive({ kind: 'searching' });
      }, LIVE_CONFIRM_HOLD_MS);
    } else if (next) {
      latest.current.onSelectSlot?.(next.id);
    } else {
      later(() => latest.current.onClose(), 600);
    }
  }

  function stepSlot(direction: 1 | -1) {
    const list = latest.current.slots;
    if (list.length < 2) return;
    const index = Math.max(
      0,
      list.findIndex((s) => s.id === latest.current.currentSlot?.id),
    );
    const next = list[(index + direction + list.length) % list.length];
    latest.current.onSelectSlot?.(next.id);
    if (mode === 'video') setLive({ kind: 'searching' });
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') latest.current.onClose();
      else if (e.key === 'ArrowRight') stepSlot(1);
      else if (e.key === 'ArrowLeft') stepSlot(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // stepSlot only reads refs and `mode`.
  }, [open, mode]);

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  if (!open) return null;

  /* ---------------- What the person sees ---------------- */

  const warnWord = probe ? qualityWord(probe.issues.filter((c) => c !== 'low_resolution')) : null;
  const fallbackTitle = targetLabel ?? 'Aufnahme';

  let title = currentSlot?.label ?? fallbackTitle;
  let line = notice ?? currentSlot?.hint ?? 'Scharf und hell ausrichten';
  let confirmed = false;

  if (mode === 'video' && !notice) {
    if (recordingVideo) {
      title = 'Videoaufnahme';
      line = 'Sprechen & filmen · Tippen zum Stoppen';
    } else if (isOffline && !tour) {
      line = 'Rundgang filmen · wird lokal gesichert';
    } else {
      switch (live.kind) {
        case 'searching':
          line = tour
            ? busy
              ? 'Prüfe …'
              : 'Suche …'
            : busy
              ? 'Prüft live · Auslöser startet Video'
              : 'Bereit · Auslöser startet Video';
          break;
        case 'retry':
          title = live.label;
          line = live.text;
          break;
        case 'check':
          title = live.label;
          line = live.nextLabel
            ? `Erfasst · weiter zu ${live.nextLabel}`
            : 'Erfasst · alle Punkte fertig';
          confirmed = true;
          break;
        case 'known':
          title = live.label;
          line = live.nextLabel
            ? `Schon erfasst · weiter zu ${live.nextLabel}`
            : 'Schon erfasst · alle Punkte fertig';
          confirmed = true;
          break;
        case 'error':
          line = tour ? 'Verbindung hängt · Auslöser tippen' : 'Rundgang filmen & sprechen';
          break;
        case 'unavailable':
          line = tour ? 'Live-Check nicht verfügbar' : 'Rundgang filmen & sprechen';
          break;
        case 'tour-failed':
          title = 'Test-Rundgang';
          line = 'Testbilder nicht ladbar · Server läuft?';
          break;
        case 'tour-done':
          title = 'Test-Rundgang beendet';
          line = live.count === 1 ? '1 Punkt live erfasst' : `${live.count} Punkte live erfasst`;
          break;
      }
    }
  }

  const tag = recordingVideo
    ? formatDuration(recordSeconds)
    : tour
      ? 'Demo · Testbilder'
      : cameraState === 'none'
        ? 'Demo-Bild · keine Kamera'
        : isOffline
          ? 'Offline'
          : liveActive
            ? 'Live'
            : null;

  const showDots = slots.length > 1 && slots.length <= 9;
  const doneCount = slots.filter((s) => isSlotDone(s)).length;

  return (
    <div className="apc-overlay" role="dialog" aria-modal="true" aria-label="Geführte Kamera">
      <div
        className={`apc-shell ${confirmed ? 'is-confirmed' : ''}`}
        ref={stageRef}
        onPointerDown={(e) => {
          swipeStartRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const start = swipeStartRef.current;
          swipeStartRef.current = null;
          if (!start || (e.target as HTMLElement).closest('button, label')) return;
          const dx = e.clientX - start.x;
          const dy = e.clientY - start.y;
          if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.5) stepSlot(dx < 0 ? 1 : -1);
        }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          className={`apc-media ${cameraState === 'live' ? 'is-visible' : ''}`}
        />
        <canvas
          ref={canvasRef}
          className={`apc-media ${cameraState === 'none' ? 'is-visible' : ''}`}
        />
        <div className="apc-shade apc-shade-top" aria-hidden="true" />
        <div className="apc-shade apc-shade-bottom" aria-hidden="true" />
        {flashKey > 0 && <div key={flashKey} className="apc-flash" aria-hidden="true" />}

        <div className="apc-top">
          <button
            type="button"
            className="apc-icon-btn"
            onClick={() => {
              if (recordingVideo) stopVideoRecording(false);
              onClose();
            }}
            aria-label="Kamera schließen"
          >
            <X size={18} strokeWidth={2.2} />
          </button>

          {showDots ? (
            <div className="apc-dots" role="tablist" aria-label="Aufnahmepunkte">
              {slots.map((slot) => (
                <button
                  key={slot.id}
                  type="button"
                  role="tab"
                  aria-selected={currentSlot?.id === slot.id}
                  aria-label={`${slot.label}${isSlotDone(slot) ? ' (erfasst)' : ''}`}
                  className={`apc-dot ${currentSlot?.id === slot.id ? 'is-active' : ''} ${isSlotDone(slot) ? 'is-done' : ''}`}
                  onClick={() => {
                    onSelectSlot?.(slot.id);
                    if (mode === 'video') setLive({ kind: 'searching' });
                  }}
                >
                  <span />
                </button>
              ))}
            </div>
          ) : slots.length > 9 ? (
            <span className="apc-count">
              {doneCount} / {slots.length}
            </span>
          ) : (
            <span />
          )}

          {tag ? (
            <span className={`apc-tag ${tag === 'Live' || recordingVideo ? 'is-live' : ''}`}>
              {tag}
            </span>
          ) : (
            <span />
          )}
        </div>

        <div
          className={`apc-frame shape-${currentSlot?.frameShape ?? 'plate'}`}
          aria-hidden={!warnWord}
        >
          <span className="corner tl" />
          <span className="corner tr" />
          <span className="corner bl" />
          <span className="corner br" />
          {warnWord && !confirmed && (
            <span className="apc-quality" role="status">
              {warnWord}
            </span>
          )}
          {confirmKey > 0 && (
            <span key={confirmKey} className="apc-confirm">
              <Check size={30} strokeWidth={2.6} />
            </span>
          )}
        </div>

        <div className="apc-bottom">
          <div className="apc-caption" aria-live="polite">
            <strong>
              {confirmed && (
                <span className="apc-caption-check" aria-hidden="true">
                  <Check size={12} strokeWidth={3.2} />
                </span>
              )}
              <span>{title}</span>
            </strong>
            <span className={mode === 'video' && busy && !confirmed ? 'is-busy' : ''}>{line}</span>
          </div>

          <div className="apc-modes" role="tablist" aria-label="Aufnahmemodus">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'photo'}
              disabled={recordingVideo}
              className={`${mode === 'photo' ? 'is-active' : ''} ${recordingVideo ? 'is-disabled' : ''}`}
              onClick={() => {
                setMode('photo');
                setNotice(null);
              }}
            >
              Foto
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'video'}
              disabled={recordingVideo}
              className={mode === 'video' ? 'is-active' : ''}
              onClick={() => {
                setNotice(null);
                setLive((s) => (s.kind === 'unavailable' ? s : { kind: 'searching' }));
                setMode('video');
              }}
            >
              Video
            </button>
          </div>

          <div className="apc-shutter-row">
            <label
              className={`apc-side-btn ${recordingVideo ? 'is-disabled' : ''}`}
              title="Foto oder Video auswählen"
            >
              <ImagePlus size={20} strokeWidth={1.9} />
              <span className="apc-sr">Foto oder Video auswählen</span>
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                disabled={recordingVideo}
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onCaptureFiles(e.target.files, currentSlot?.id);
                    onClose();
                  }
                  e.target.value = '';
                }}
              />
            </label>

            <button
              type="button"
              className={`apc-shutter ${mode === 'video' && !tour ? 'is-video' : ''} ${recordingVideo ? 'is-recording' : ''}`}
              onClick={() => {
                if (mode === 'video' && !tour) {
                  if (recordingVideo) stopVideoRecording(true);
                  else void startVideoRecording();
                } else {
                  void triggerShutter();
                }
              }}
              disabled={cameraState === 'pending'}
              aria-label={
                mode === 'photo'
                  ? 'Foto auslösen'
                  : tour
                    ? 'Jetzt selbst auslösen'
                    : recordingVideo
                      ? 'Videoaufnahme beenden'
                      : 'Videoaufnahme starten'
              }
            >
              <span />
            </button>

            {lastThumbUrl ? (
              <button
                type="button"
                className="apc-thumb"
                onClick={onClose}
                aria-label={`Fertig, ${captureCount} ${captureCount === 1 ? 'Aufnahme' : 'Aufnahmen'} ansehen`}
              >
                <img src={lastThumbUrl} alt="" />
                <span>{captureCount}</span>
              </button>
            ) : (
              <span className="apc-side-spacer" aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function safeName(text: string): string {
  return text.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

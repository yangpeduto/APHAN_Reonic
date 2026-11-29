import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ImagePlus, RotateCcw, SwitchCamera, X } from 'lucide-react';
import { analyzeImageBlob, assessRgbaPixels, type QualityIssueCode } from '../photoQuality';
import { addCenterSharpnessCheck } from './centerSharpness';
import type { Status } from '../../domain';
import {
  TOUR_CANVAS_HEIGHT,
  TOUR_CANVAS_WIDTH,
  blobToBase64,
  canvasToJpegBlob,
  drawTourFrame,
  evaluateCapturedPhotoDecision,
  loadTourScenes,
  requestLiveFrameCheck,
  type LiveFrameResponse,
  type LoadedTourScene,
  type PhotoCheckDecision,
} from './liveFrameCheck';
import {
  allChipsSeen,
  cameraFailLine,
  cameraPartName,
  cameraPassLine,
  cameraShotCount,
  cameraGuideContext,
  cameraRouteRank,
  cameraShotGuide,
  inferCameraPartKind,
  inferCameraGuideForItem,
  liveFrameElements,
  type CameraGuide,
  type FrameShape,
} from './cameraGuide';
import { matchExamplePhotoKey } from './detailManualAndExampleLogic';
import { EXAMPLE_PHOTO_URL_BY_KEY } from './examplePhotos';
import { demoCaptureName, getDemoCameraFeed, setDemoCameraFeed } from './demoCameraSource';
import './cameraViewfinder.css';

export { inferCameraGuideForItem } from './cameraGuide';

type CaptureMode = 'photo' | 'video';

export type CameraTargetSlot = {
  id: string;
  label: string;
  zoneLabel: string;
  status: Status;
  hint: string;
  frameShape: FrameShape;
};

type InternalCameraSlot = CameraTargetSlot & {
  requirement: string;
  /** Guide of the shot being taken now (a roof point can ask for two photos). */
  guide: CameraGuide;
  shotIndex: number;
  shotCount: number;
  /** Every step of the point, in order (one entry for a single photo point). */
  steps: CameraGuide[];
  /** Key for the chips seen: per point and shot. */
  chipKey: string;
  /** Real example photo ("so fotografieren"), when the point has one. */
  exampleUrl?: string;
};

type ChipState = 'ok' | 'missing' | 'open';
type ReviewChip = { name: string; state: ChipState };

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

/** What the review card shows: one line, at most a second line for safety or offline. */
type ReviewView = {
  line: string;
  sub?: string;
  chips: ReviewChip[];
};

type PhotoReviewState =
  | {
      phase: 'checking';
      previewUrl: string;
      slotId?: string;
      slotLabel: string;
      /** Local verdict (sharp and bright) is in, the AI verdict is pending. */
      localOk?: boolean;
    }
  | {
      phase: 'pass';
      previewUrl: string;
      slotId?: string;
      slotLabel: string;
      decision: PhotoCheckDecision;
      view: ReviewView;
    }
  | {
      phase: 'reject';
      previewUrl: string;
      file: File;
      blob: Blob;
      slotId?: string;
      slotLabel: string;
      decision: PhotoCheckDecision;
      view: ReviewView;
    };

/** Gap between two live checks after an answer arrived. The check itself takes ~2–3 s. */
const LIVE_GAP_MS = 500;
/** How long a confirmed point stays green on screen before the next one is searched. */
const LIVE_CONFIRM_HOLD_MS = 1650;
/** How long an accepted photo shows its green e-scooter check before moving on. */
const PHOTO_PASS_HOLD_MS = 1000;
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
  const [greenFlashKey, setGreenFlashKey] = useState(0);
  const [confirmKey, setConfirmKey] = useState(0);
  const [photoReview, setPhotoReview] = useState<PhotoReviewState | null>(null);
  const [recordingVideo, setRecordingVideo] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  /** Chips seen on each point so far (union over live frames). */
  const [seenChips, setSeenChips] = useState<Record<string, string[]>>({});
  const [exampleOpen, setExampleOpen] = useState(false);
  const [pointsOpen, setPointsOpen] = useState(false);
  /** Which shot each point is on (roof: overview, then tile close-up). */
  const [shotBySlot, setShotBySlot] = useState<Record<string, number>>({});
  /** Steps captured in this session, by `slotId#shot`. */
  const [doneSteps, setDoneSteps] = useState<string[]>([]);
  /** Testkamera: a test video or photo is the live feed. Always labelled "Demo". */
  const [demoFeedActive, setDemoFeedActive] = useState(false);
  const demoFeedRef = useRef<ReturnType<typeof getDemoCameraFeed>>(null);

  const photoReviewUrlRef = useRef<string | null>(null);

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
  const slots = useMemo<InternalCameraSlot[]>(() => {
    const order = slotOrderRef.current;
    const context = cameraGuideContext(targetSlots);
    // Walking order: cellar first (service box, meter, heating), then outside (roof, location).
    const rank = (slot: CameraTargetSlot) => cameraRouteRank(inferCameraPartKind(slot));
    return [...targetSlots]
      .sort((a, b) => rank(a) - rank(b) || order.indexOf(a.id) - order.indexOf(b.id))
      .map((slot) => {
        const pointGuide = inferCameraGuideForItem(slot, context);
        const shotCount = cameraShotCount(pointGuide);
        // A point that already had a photo starts on its second step (the overview is there).
        const startIndex = slot.status === 'filled' && shotCount > 1 ? 1 : 0;
        const shotIndex = Math.min(shotBySlot[slot.id] ?? startIndex, shotCount - 1);
        const guide = cameraShotGuide(pointGuide, shotIndex);
        const exampleKey = guide.exampleKey ?? matchExamplePhotoKey(slot);
        return {
          ...slot,
          requirement: guide.requirement,
          guide,
          shotIndex,
          shotCount,
          steps: pointGuide.shots ?? [pointGuide],
          chipKey: `${slot.id}#${shotIndex}`,
          exampleUrl: exampleKey ? EXAMPLE_PHOTO_URL_BY_KEY[exampleKey] : undefined,
        };
      });
  }, [targetSlots, shotBySlot]);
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
    mode,
    seenChips,
    doneSteps,
    onSelectSlot,
    onClose,
    onCaptureFiles,
  });
  latest.current = {
    slots,
    currentSlot,
    capturedSlotIds,
    cameraState,
    mode,
    seenChips,
    doneSteps,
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
  /** Video: the frame that showed the most chips of the current point, for the auto still. */
  const bestFrameRef = useRef<{ slotId: string; canvas: HTMLCanvasElement; score: number } | null>(
    null,
  );

  const tourScenesRef = useRef<LoadedTourScene[] | null>(null);
  const tourIndexRef = useRef(0);
  const tourSceneStartRef = useRef(0);
  const tourAdvanceAtRef = useRef(0);
  const tourCheckedRef = useRef(0);
  const [tourEnded, setTourEnded] = useState(false);

  // Photo and video: the same live loop ticks the chips while aiming. Only video captures by itself.
  const liveActive =
    open &&
    !photoReview &&
    !isOffline &&
    !tourEnded &&
    live.kind !== 'unavailable' &&
    live.kind !== 'tour-failed' &&
    cameraState !== 'pending';

  function updatePhotoReview(next: PhotoReviewState | null) {
    const prevUrl = photoReviewUrlRef.current;
    const nextUrl = next?.previewUrl ?? null;
    if (prevUrl && prevUrl !== nextUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    photoReviewUrlRef.current = nextUrl;
    setPhotoReview(next);
  }

  function later(fn: () => void, ms: number) {
    const session = sessionRef.current;
    const id = window.setTimeout(() => {
      if (session === sessionRef.current) fn();
    }, ms);
    timersRef.current.push(id);
  }

  function selectSlot(slotId: string) {
    latest.current.onSelectSlot?.(slotId);
  }

  /** Live check targets: every point, the chips only for the one being aimed at. */
  function liveTargets(focusId: string | undefined) {
    return latest.current.slots.map((s) => ({
      id: s.id,
      label: s.label,
      requirement: s.requirement,
      ...(s.id === focusId
        ? { elements: liveFrameElements(s.guide), ...(s.guide.shot ? { shot: s.guide.shot } : {}) }
        : {}),
    }));
  }

  function markChipsSeen(slotId: string, names: string[]) {
    const key = latest.current.slots.find((s) => s.id === slotId)?.chipKey ?? slotId;
    const prev = latest.current.seenChips[key] ?? [];
    const union = [...new Set([...prev, ...names])];
    if (union.length === prev.length) return union;
    const next = { ...latest.current.seenChips, [key]: union };
    latest.current.seenChips = next;
    setSeenChips(next);
    return union;
  }

  /** The next shot of a point that asks for several photos, if one is left. */
  function nextShotOf(slotId: string | undefined) {
    const slot = latest.current.slots.find((s) => s.id === slotId);
    if (!slot || slot.shotIndex + 1 >= slot.shotCount) return undefined;
    const pointGuide = inferCameraGuideForItem(slot, cameraGuideContext(latest.current.slots));
    return {
      slot,
      index: slot.shotIndex + 1,
      guide: cameraShotGuide(pointGuide, slot.shotIndex + 1),
    };
  }

  function goToShot(slotId: string, index: number) {
    bestFrameRef.current = null;
    setShotBySlot((prev) => ({ ...prev, [slotId]: index }));
    selectSlot(slotId);
  }

  /**
   * A step is done when it was taken here. A photo from before the camera opened counts for a
   * single photo point and for the first step (overview) of a point with several steps.
   */
  function isStepDone(slot: InternalCameraSlot, index: number) {
    if (latest.current.capturedSlotIds.includes(slot.id)) return true;
    if (latest.current.doneSteps.includes(`${slot.id}#${index}`)) return true;
    return slot.status === 'filled' && (slot.shotCount === 1 || index === 0);
  }

  /** Done when every step that is not optional is done. */
  function isSlotDone(slot: InternalCameraSlot) {
    return slot.steps.every((step, index) => step.optional || isStepDone(slot, index));
  }

  /** First step of a point still to take (0 when all are done). */
  function firstOpenStep(slot: InternalCameraSlot) {
    const open = slot.steps.findIndex((_, index) => !isStepDone(slot, index));
    return open < 0 ? 0 : open;
  }

  function goToPoint(slot: InternalCameraSlot) {
    goToShot(slot.id, firstOpenStep(slot));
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
    updatePhotoReview(null);
    setRecordingVideo(false);
    setRecordSeconds(0);
    setFacingMode('environment');
    setSeenChips({});
    setExampleOpen(false);
    setPointsOpen(false);
    bestFrameRef.current = null;
    setDoneSteps([]);
    setTourEnded(false);
    const demoFeed = tour ? null : getDemoCameraFeed();
    // Testkamera: "Ziegel nah" or "Typenschild nah" start on that step of the point.
    const startStep = demoFeed?.step ?? (demoFeed?.part === 'roof_tile' ? 1 : 0);
    setShotBySlot(startStep && activeSlotId ? { [activeSlotId]: startStep } : {});
    demoFeedRef.current = demoFeed;
    setDemoFeedActive(Boolean(demoFeed));
    let stopDemoFeed: (() => void) | null = null;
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
    } else if (demoFeed) {
      // Testkamera: the test file plays as a camera stream, everything after it is the real path.
      void startDemoFeedStream(demoFeed)
        .then(({ stream, stop }) => {
          stopDemoFeed = stop;
          if (cancelled) {
            stop();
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
          if (cancelled) return;
          if (canvasRef.current) drawFallbackNameplate(canvasRef.current);
          setCameraState('none');
          showNotice('Testdatei nicht ladbar');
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
      stopDemoFeed?.();
      if (demoFeed) setDemoCameraFeed(null);
      demoFeedRef.current = null;
      if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
      thumbUrlRef.current = null;
      if (photoReviewUrlRef.current) URL.revokeObjectURL(photoReviewUrlRef.current);
      photoReviewUrlRef.current = null;
    };
  }, [open, tour]);

  async function flipCamera() {
    if (tour || demoFeedRef.current || recordingVideo || !navigator.mediaDevices?.getUserMedia) {
      return;
    }
    const nextFacing: 'environment' | 'user' =
      facingMode === 'environment' ? 'user' : 'environment';
    const session = sessionRef.current;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      if (session !== sessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      setFacingMode(nextFacing);
      setCameraState('live');
      prevLumaRef.current = null;
    } catch {
      showNotice('Kamera konnte nicht gewechselt werden');
    }
  }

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
    // Very small webcams: keep the full frame instead of an unusable crop. The Testkamera shows
    // its file whole (contain), so the check sees exactly what is on screen.
    if (Math.min(cw, ch) < 480 || demoFeedRef.current) {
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
    focusId: string | undefined,
  ): Promise<void> | void {
    if (res.mode === 'unavailable') {
      setLive({ kind: 'unavailable' });
      return;
    }

    // Chips: a chip gets its check as soon as one frame of this point shows it.
    const focus = latest.current.slots.find((s) => s.id === focusId);
    let chipsComplete = false;
    if (focus && res.matchedItemId === focus.id && res.elements?.length) {
      const visible = res.elements.filter((e) => e.visible).map((e) => e.name);
      const union = markChipsSeen(focus.id, visible);
      const best = bestFrameRef.current;
      if (
        visible.length &&
        (!best || best.slotId !== focus.chipKey || visible.length >= best.score)
      ) {
        bestFrameRef.current = { slotId: focus.chipKey, canvas: evidence, score: visible.length };
      }
      chipsComplete = allChipsSeen(focus.guide, union);
    }
    // Photo mode: the chips are all the live loop does. The shutter stays with the person.
    if (latest.current.mode === 'photo') return;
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

    // A point with several steps is only captured while it is the step being aimed at, so an
    // overview never counts as the close-up. Seeing it elsewhere just brings it up.
    if (matched.shotCount > 1 && matched.id !== focus?.id) {
      selectSlot(matched.id);
      setLive({ kind: 'searching' });
      return;
    }
    // Every chip of the point was seen across frames: take the best still and move on.
    const autoStill = chipsComplete && matched.id === focus?.id && res.verdict !== 'check';
    if (res.verdict === 'retry' && !autoStill) {
      selectSlot(matched.id);
      setLive({ kind: 'retry', label: matched.label, text: res.hint });
      endSceneOn('retry', 2800);
      return;
    }
    const best = bestFrameRef.current;
    const still = autoStill && best?.slotId === matched.chipKey ? best.canvas : evidence;
    if (res.verdict === 'check')
      markChipsSeen(
        matched.id,
        matched.guide.chips.map((c) => c.name),
      );

    return (async () => {
      const blob = await canvasToJpegBlob(still, 0.9);
      if (!blob || session !== sessionRef.current) return;
      const prefix = tour
        ? 'demo-rundgang'
        : demoFeedRef.current
          ? demoCaptureName('live')
          : cameraState === 'live'
            ? 'live'
            : 'demo-live';
      const tag = matched.guide.fileTag ? `-${matched.guide.fileTag}` : '';
      const file = new File([blob], `${prefix}-${safeName(matched.id)}${tag}-${Date.now()}.jpg`, {
        type: 'image/jpeg',
      });
      // Same local check the checklist runs on every photo: a frame it would reject is no ✓.
      const report = await addCenterSharpnessCheck(file, await analyzeImageBlob(file));
      if (session !== sessionRef.current) return;
      if (report.status === 'warn') {
        selectSlot(matched.id);
        setLive({
          kind: 'retry',
          label: matched.label,
          text: qualityWord(report.issues) ?? 'Nochmal ruhig halten',
        });
        return;
      }

      const nextShot = nextShotOf(matched.id);
      latest.current.onCaptureFiles([file], matched.id);
      rememberCapture(matched.id, blob);
      bestFrameRef.current = null;
      if (nextShot) {
        // Same point, next photo (roof: tile close-up after the overview).
        setLive({ kind: 'check', label: matched.label, nextLabel: nextShot.guide.short });
        setConfirmKey((k) => k + 1);
        setGreenFlashKey((k) => k + 1);
        navigator.vibrate?.([30, 40, 30]);
        holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
        later(() => {
          goToShot(matched.id, nextShot.index);
          setLive((s) => (s.kind === 'check' ? { kind: 'searching' } : s));
        }, LIVE_CONFIRM_HOLD_MS);
        return;
      }
      const next = nextOpenSlot(matched.id, [matched.id]);
      setLive({ kind: 'check', label: matched.label, nextLabel: next?.label });
      setConfirmKey((k) => k + 1);
      setGreenFlashKey((k) => k + 1);
      navigator.vibrate?.([30, 40, 30]);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      if (scene) {
        tourCheckedRef.current += 1;
        tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      }
      later(() => {
        if (next) goToPoint(next);
        setLive((s) => (s.kind === 'check' ? { kind: 'searching' } : s));
      }, LIVE_CONFIRM_HOLD_MS);
    })();
  }

  async function sendLiveFrame() {
    const focusId = latest.current.currentSlot?.id;
    const targets = liveTargets(focusId);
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
        mode: 'video-scan',
        focusItemId: focusId,
      });
      if (session !== sessionRef.current) return;
      await handleLiveAnswer(res, evidence, session, focusId);
    } catch {
      if (session === sessionRef.current && latest.current.mode === 'video') {
        setLive({ kind: 'error' });
      }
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
    const fromTestFile = Boolean(demoFeedRef.current);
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
    if (!isDemoSource && !fromTestFile && navigator.mediaDevices?.getUserMedia) {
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
        const prefix = isDemoSource || fromTestFile ? 'demo-rundgang' : 'rundgang';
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
    const stepKey = latest.current.slots.find((s) => s.id === slotId)?.chipKey;
    if (stepKey && !latest.current.doneSteps.includes(stepKey)) {
      const nextDone = [...latest.current.doneSteps, stepKey];
      latest.current.doneSteps = nextDone;
      setDoneSteps(nextDone);
    }
    if (slotId && !nextShotOf(slotId)) {
      setCapturedSlotIds((prev) => (prev.includes(slotId) ? prev : [...prev, slotId]));
    }
    setCaptureCount((n) => n + 1);
    if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
    thumbUrlRef.current = URL.createObjectURL(blob);
    setLastThumbUrl(thumbUrlRef.current);
  }

  function showNotice(text: string) {
    setNotice(text);
    later(() => setNotice((current) => (current === text ? null : current)), 2600);
  }

  function acceptCapturedPhoto(file: File, blob: Blob, slotId: string | undefined) {
    const nextShot = nextShotOf(slotId);
    latest.current.onCaptureFiles([file], slotId);
    rememberCapture(slotId, blob);
    if (slotId && nextShot) {
      later(() => {
        updatePhotoReview(null);
        goToShot(slotId, nextShot.index);
      }, PHOTO_PASS_HOLD_MS);
      return;
    }
    if (!slotId) {
      later(() => {
        updatePhotoReview(null);
        latest.current.onClose();
      }, PHOTO_PASS_HOLD_MS);
      return;
    }
    const next = nextOpenSlot(slotId, [slotId]);
    later(() => {
      updatePhotoReview(null);
      if (next) {
        goToPoint(next);
      } else {
        latest.current.onClose();
      }
    }, PHOTO_PASS_HOLD_MS);
  }

  async function triggerShutter() {
    if (photoReview) return;
    const frame = grabVisibleFrame(EVIDENCE_MAX_SIDE);
    if (!frame) return;
    const checkCanvas = grabVisibleFrame(LIVE_FRAME_MAX_SIDE) ?? frame;
    const slot = latest.current.currentSlot;
    const slotLabel = slot?.label ?? targetLabel ?? 'Aufnahme';
    const session = sessionRef.current;
    setFlashKey((k) => k + 1);

    const blob = await canvasToJpegBlob(frame, 0.92);
    if (!blob || session !== sessionRef.current) return;
    const prefix = tour
      ? 'demo-rundgang'
      : demoFeedRef.current
        ? demoCaptureName(slot?.id ?? 'kamera')
        : cameraState === 'live'
          ? (slot?.id ?? 'kamera')
          : 'demo';
    const tag = slot?.guide.fileTag ? `-${slot.guide.fileTag}` : '';
    const file = new File([blob], `${safeName(prefix)}${tag}-${Date.now()}.jpg`, {
      type: 'image/jpeg',
    });

    // Video-tour manual shutter keeps the instant QR-green capture behavior
    if (mode === 'video') {
      const report = await addCenterSharpnessCheck(file, await analyzeImageBlob(file));
      if (session !== sessionRef.current) return;
      if (report.status === 'warn') {
        showNotice(`${qualityWord(report.issues) ?? 'Unscharf'} · nochmal aufnehmen`);
        return;
      }
      const nextShot = nextShotOf(slot?.id);
      latest.current.onCaptureFiles([file], slot?.id);
      rememberCapture(slot?.id, blob);
      navigator.vibrate?.([25, 35, 25]);
      if (!slot) {
        later(() => latest.current.onClose(), 450);
        return;
      }
      if (nextShot) {
        setLive({ kind: 'check', label: slot.label, nextLabel: nextShot.guide.short });
        setConfirmKey((k) => k + 1);
        setGreenFlashKey((k) => k + 1);
        holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
        later(() => {
          goToShot(slot.id, nextShot.index);
          setLive({ kind: 'searching' });
        }, LIVE_CONFIRM_HOLD_MS);
        return;
      }
      const next = nextOpenSlot(slot.id, [slot.id]);
      setLive({ kind: 'check', label: slot.label, nextLabel: next?.label });
      setConfirmKey((k) => k + 1);
      setGreenFlashKey((k) => k + 1);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      later(() => {
        if (next) goToPoint(next);
        setLive({ kind: 'searching' });
      }, LIVE_CONFIRM_HOLD_MS);
      return;
    }

    // Photo mode: E-scooter parking-check flow (freeze -> check sharpness + AI completeness -> Green ✓ or Red ✕)
    const previewUrl = URL.createObjectURL(blob);
    updatePhotoReview({ phase: 'checking', previewUrl, slotId: slot?.id, slotLabel });

    const localReport = await addCenterSharpnessCheck(file, await analyzeImageBlob(file));
    if (session !== sessionRef.current) {
      URL.revokeObjectURL(previewUrl);
      return;
    }
    // Instant local verdict: sharp and bright. The AI verdict follows (3 to 5 s).
    if (localReport.status === 'good' && !isOffline) {
      updatePhotoReview({
        phase: 'checking',
        previewUrl,
        slotId: slot?.id,
        slotLabel,
        localOk: true,
      });
    }

    let liveResult: LiveFrameResponse | null = null;
    let liveError: string | null = null;
    if (localReport.status === 'good' && !isOffline && latest.current.slots.length > 0) {
      try {
        const smallBlob = await canvasToJpegBlob(checkCanvas, 0.74);
        if (smallBlob && session === sessionRef.current) {
          liveResult = await requestLiveFrameCheck(
            {
              imageBase64: await blobToBase64(smallBlob),
              mimeType: 'image/jpeg',
              targets: liveTargets(slot?.id),
              mode: 'photo-verify',
              focusItemId: slot?.id,
            },
            15_000,
          );
        }
      } catch (err) {
        liveResult = null;
        liveError = err instanceof Error ? err.message : 'Verbindungsfehler';
      }
    }

    if (session !== sessionRef.current) {
      URL.revokeObjectURL(previewUrl);
      return;
    }

    const decision = evaluateCapturedPhotoDecision({
      slotLabel,
      localReport,
      liveResult,
      isOffline,
      liveError,
    });

    const guide = slot?.guide ?? inferCameraGuideForItem({ id: 'aufnahme', label: slotLabel });
    const offlineSub = isOffline ? 'KI prüft, sobald online' : undefined;
    const aiElements = decision.source === 'live-ai' ? liveResult?.elements : undefined;

    if (decision.status === 'pass') {
      setGreenFlashKey((k) => k + 1);
      navigator.vibrate?.([25, 35, 25]);
      if (slot) markChipsSeen(slot.id, aiElements ? guide.chips.map((c) => c.name) : []);
      updatePhotoReview({
        phase: 'pass',
        previewUrl,
        slotId: slot?.id,
        slotLabel,
        decision,
        view: {
          line: cameraPassLine(guide, isOffline),
          sub: offlineSub,
          chips: aiElements ? guide.chips.map((c) => ({ name: c.name, state: 'ok' })) : [],
        },
      });
      acceptCapturedPhoto(file, blob, slot?.id);
    } else {
      navigator.vibrate?.([60, 40, 60]);
      const other =
        decision.matchedItemId && decision.matchedItemId !== slot?.id
          ? latest.current.slots.find((s) => s.id === decision.matchedItemId)
          : undefined;
      const fail = cameraFailLine({
        guide,
        reasons: decision.reasons,
        missing: aiElements?.filter((e) => !e.visible).map((e) => e.name),
        otherShort: other ? cameraPartName(other.guide) : undefined,
      });
      const showChips = Boolean(aiElements?.length) || fail.missingChips.length > 0;
      updatePhotoReview({
        phase: 'reject',
        previewUrl,
        file,
        blob,
        slotId: slot?.id,
        slotLabel,
        decision,
        view: {
          line: fail.line,
          sub: fail.warning ?? offlineSub,
          chips: showChips
            ? guide.chips.map((c) => ({
                name: c.name,
                state: fail.missingChips.includes(c.name)
                  ? 'missing'
                  : aiElements?.find((e) => e.name === c.name)?.visible
                    ? 'ok'
                    : 'open',
              }))
            : [],
        },
      });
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
    selectSlot(next.id);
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

  // A new point starts with its example closed and the point list shut.
  useEffect(() => {
    setExampleOpen(false);
    setPointsOpen(false);
  }, [currentSlot?.chipKey]);

  if (!open) return null;

  /* ---------------- What the person sees ---------------- */

  const warnWord = probe
    ? !probe.steady && mode === 'video' && liveActive
      ? 'Langsamer schwenken'
      : qualityWord(probe.issues.filter((c) => c !== 'low_resolution'))
    : null;
  const fallbackTitle = targetLabel ?? 'Aufnahme';

  let title = currentSlot?.label ?? fallbackTitle;
  // No hint line by default: the chips say what is needed. A line only for a status.
  let line: string | null = notice;
  let confirmed = false;
  let retrying = false;

  if (mode === 'video' && !notice) {
    if (isOffline && !tour) {
      line = recordingVideo ? 'Aufnahme läuft · offline gesichert' : 'Wird offline gesichert';
    } else {
      switch (live.kind) {
        case 'searching':
          line = recordingVideo ? 'Aufnahme läuft · ruhig halten' : busy ? 'Prüft live' : null;
          break;
        case 'retry':
          title = live.label;
          line = live.text;
          retrying = true;
          break;
        case 'check':
          title = live.label;
          line = live.nextLabel
            ? `Erfasst · weiter zu ${live.nextLabel}`
            : 'Erfasst · alles vollständig';
          confirmed = true;
          break;
        case 'known':
          title = live.label;
          line = live.nextLabel
            ? `Schon erfasst · weiter zu ${live.nextLabel}`
            : 'Schon erfasst · alles vollständig';
          confirmed = true;
          break;
        case 'error':
          line = tour ? 'Verbindung hängt · Auslöser tippen' : 'Rundgang filmen und sprechen';
          break;
        case 'unavailable':
          line = tour ? 'Live-Check nicht verfügbar' : 'Rundgang filmen und sprechen';
          break;
        case 'tour-failed':
          title = 'Testrundgang';
          line = 'Testbilder nicht ladbar · Server läuft?';
          break;
        case 'tour-done':
          title = 'Testrundgang beendet';
          line = live.count === 1 ? '1 Punkt live erfasst' : `${live.count} Punkte live erfasst`;
          confirmed = live.count > 0;
          break;
      }
    }
  }

  const tag = recordingVideo
    ? demoFeedActive
      ? `Demo · ${formatDuration(recordSeconds)}`
      : formatDuration(recordSeconds)
    : tour || demoFeedActive
      ? 'Demo'
      : cameraState === 'none'
        ? 'Demo-Bild'
        : isOffline
          ? 'Offline'
          : liveActive
            ? 'Live'
            : null;

  const currentIndex = currentSlot ? slots.findIndex((s) => s.id === currentSlot.id) : -1;
  // The counter runs over every step of the walk ("4/9 · Typenschild nah").
  const totalSteps = slots.reduce((sum, s) => sum + s.shotCount, 0);
  const currentStep =
    currentIndex < 0
      ? 0
      : slots.slice(0, currentIndex).reduce((sum, s) => sum + s.shotCount, 0) +
        (currentSlot?.shotIndex ?? 0) +
        1;
  const currentSeen = currentSlot ? (seenChips[currentSlot.chipKey] ?? []) : [];
  // The chips guide this shot, also on a point that already has a photo: open until seen.
  const liveChips: ReviewChip[] = (currentSlot?.guide.chips ?? []).map((c) => ({
    name: c.name,
    state: currentSeen.includes(c.name) ? 'ok' : 'open',
  }));
  const showExample = Boolean(currentSlot?.exampleUrl) && !photoReview && !confirmed;
  const isPhotoPass = photoReview?.phase === 'pass';
  const isPhotoReject = photoReview?.phase === 'reject';
  const shellToneClass =
    confirmed || isPhotoPass ? 'is-confirmed' : retrying || isPhotoReject ? 'is-rejected' : '';

  return (
    <div className="apc-overlay" role="dialog" aria-modal="true" aria-label="Geführte Kamera">
      <div
        className={`apc-shell ${shellToneClass}`}
        ref={stageRef}
        onPointerDown={(e) => {
          if (photoReview) return;
          swipeStartRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const start = swipeStartRef.current;
          swipeStartRef.current = null;
          if (photoReview || !start || (e.target as HTMLElement).closest('button, label')) return;
          const dx = e.clientX - start.x;
          const dy = e.clientY - start.y;
          if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.5) stepSlot(dx < 0 ? 1 : -1);
        }}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          className={`apc-media ${cameraState === 'live' ? 'is-visible' : ''} ${facingMode === 'user' ? 'is-mirrored' : ''} ${demoFeedActive ? 'is-test-file' : ''}`}
        />
        <canvas
          ref={canvasRef}
          className={`apc-media ${cameraState === 'none' ? 'is-visible' : ''}`}
        />
        {photoReview && (
          <img
            src={photoReview.previewUrl}
            alt={photoReview.slotLabel}
            className={`apc-media is-visible apc-frozen ${demoFeedActive ? 'is-test-file' : ''}`}
          />
        )}
        <div className="apc-shade apc-shade-top" aria-hidden="true" />
        <div className="apc-shade apc-shade-bottom" aria-hidden="true" />
        {flashKey > 0 && <div key={flashKey} className="apc-flash" aria-hidden="true" />}
        {greenFlashKey > 0 && (
          <div key={greenFlashKey} className="apc-green-flash" aria-hidden="true" />
        )}

        <div className="apc-top">
          <button
            type="button"
            className="apc-icon-btn"
            onClick={() => {
              if (recordingVideo) stopVideoRecording(false);
              updatePhotoReview(null);
              onClose();
            }}
            aria-label="Kamera schließen"
          >
            <X size={18} strokeWidth={2} />
          </button>

          {currentSlot ? (
            <button
              type="button"
              className="apc-point-chip"
              aria-haspopup="listbox"
              aria-expanded={pointsOpen}
              aria-label={`Schritt ${currentStep} von ${totalSteps}: ${currentSlot.guide.short}`}
              disabled={Boolean(photoReview) || totalSteps < 2}
              onClick={() => setPointsOpen((v) => !v)}
            >
              <span className="apc-point-count">
                {currentStep}/{totalSteps}
              </span>
              <span className="apc-point-name">{currentSlot.guide.short}</span>
              {totalSteps > 1 && <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />}
            </button>
          ) : (
            <span />
          )}

          <div className="apc-top-right">
            {tag && (
              <span className={`apc-tag ${tag === 'Live' || recordingVideo ? 'is-live' : ''}`}>
                {tag}
              </span>
            )}
            {!tour && !demoFeedActive && cameraState === 'live' && !recordingVideo && (
              <button
                type="button"
                className="apc-icon-btn"
                disabled={Boolean(photoReview)}
                onClick={() => void flipCamera()}
                aria-label="Kamera umdrehen"
                title="Kamera umdrehen"
              >
                <SwitchCamera size={18} strokeWidth={2} />
              </button>
            )}
          </div>
        </div>

        {pointsOpen && !photoReview && (
          <div className="apc-points" role="listbox" aria-label="Aufnahmepunkte">
            {slots.flatMap((slot, slotIndex) =>
              slot.steps.map((step, stepIndex) => {
                const number =
                  slots.slice(0, slotIndex).reduce((sum, s) => sum + s.shotCount, 0) +
                  stepIndex +
                  1;
                const active = currentSlot?.id === slot.id && slot.shotIndex === stepIndex;
                const done = isStepDone(slot, stepIndex);
                return (
                  <button
                    key={`${slot.id}#${stepIndex}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`apc-points-row ${active ? 'is-active' : ''}`}
                    onClick={() => {
                      goToShot(slot.id, stepIndex);
                      setPointsOpen(false);
                      setExampleOpen(false);
                      if (mode === 'video') setLive({ kind: 'searching' });
                    }}
                  >
                    <span className={`apc-points-mark ${done ? 'is-done' : ''}`}>
                      {done ? <Check size={12} strokeWidth={3} /> : number}
                    </span>
                    <span className="apc-points-name">{step.short}</span>
                  </button>
                );
              }),
            )}
          </div>
        )}

        {/* Sucher-Rahmen: vier Ecken, das Beispielfoto liegt klein oben links */}
        {!photoReview && (
          <div
            className={`apc-frame shape-${currentSlot?.frameShape ?? 'plate'} ${mode === 'video' && liveActive && !confirmed && !retrying ? 'is-scanning' : ''}`}
            aria-hidden={!warnWord && !retrying}
          >
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
            {mode === 'video' && liveActive && !confirmed && !retrying && (
              <span className="apc-scan-line" aria-hidden="true" />
            )}
            {(retrying || (warnWord && !confirmed)) && (
              <span className={`apc-quality ${retrying ? 'is-retry' : ''}`} role="status">
                {retrying ? line : warnWord}
              </span>
            )}
            {confirmKey > 0 && (
              <span key={confirmKey} className="apc-confirm">
                <Check size={34} strokeWidth={2.8} />
              </span>
            )}
          </div>
        )}

        {showExample && currentSlot?.exampleUrl && (
          <button
            type="button"
            className={`apc-example ${exampleOpen ? 'is-open' : ''}`}
            onClick={() => setExampleOpen((v) => !v)}
            aria-label={exampleOpen ? 'Beispielfoto schließen' : 'Beispielfoto ansehen'}
            aria-expanded={exampleOpen}
          >
            <img src={currentSlot.exampleUrl} alt="" draggable={false} />
            {exampleOpen && <span className="apc-example-tag">Beispiel</span>}
          </button>
        )}

        {/* Foto-Prüfung: lokal sofort, dann KI. Grün ✓ oder Rot ✕ mit einer Zeile */}
        {photoReview && (
          <div
            className={`apc-photo-review phase-${photoReview.phase}`}
            role="status"
            aria-live="assertive"
          >
            {photoReview.phase === 'checking' && (
              <div className="apc-review-card is-checking">
                <span className="apc-spinner" aria-hidden="true" />
                <strong>Wird geprüft</strong>
                {photoReview.localOk && (
                  <span className="apc-review-local">
                    <Check size={13} strokeWidth={3} aria-hidden="true" />
                    Scharf · hell
                  </span>
                )}
              </div>
            )}

            {photoReview.phase === 'pass' && (
              <div className="apc-review-card is-pass">
                <span className="apc-review-badge is-pass" aria-hidden="true">
                  <Check size={26} strokeWidth={2.6} />
                </span>
                <strong>{photoReview.view.line}</strong>
                {photoReview.view.sub && <span>{photoReview.view.sub}</span>}
                <ChipRow chips={photoReview.view.chips} onCard />
              </div>
            )}

            {photoReview.phase === 'reject' && (
              <div className="apc-review-card is-reject">
                <span className="apc-review-badge is-reject" aria-hidden="true">
                  <X size={26} strokeWidth={2.6} />
                </span>
                <strong>{photoReview.view.line}</strong>
                {photoReview.view.sub && <span>{photoReview.view.sub}</span>}
                <ChipRow chips={photoReview.view.chips} onCard />
                <div className="apc-review-actions">
                  <button
                    type="button"
                    className="apc-retake-btn"
                    onClick={() => updatePhotoReview(null)}
                  >
                    <RotateCcw size={16} strokeWidth={2} />
                    <span>Neu aufnehmen</span>
                  </button>
                  <button
                    type="button"
                    className="apc-keep-anyway-btn"
                    onClick={() => {
                      const kept = photoReview;
                      const keptGuide =
                        slots.find((s) => s.id === kept.slotId)?.guide ??
                        inferCameraGuideForItem({ id: 'aufnahme', label: kept.slotLabel });
                      updatePhotoReview({
                        phase: 'pass',
                        previewUrl: kept.previewUrl,
                        slotId: kept.slotId,
                        slotLabel: kept.slotLabel,
                        decision: {
                          status: 'pass',
                          headline: `Übernommen · ${kept.slotLabel}`,
                          detail: 'Trotz Hinweis gespeichert',
                          source: 'offline-local',
                          reasons: [],
                        },
                        view: { line: `Übernommen · ${keptGuide.short}`, chips: [] },
                      });
                      acceptCapturedPhoto(kept.file, kept.blob, kept.slotId);
                    }}
                  >
                    Trotzdem behalten
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {!photoReview && (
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
              {line && (
                <span className={mode === 'video' && busy && !confirmed ? 'is-busy' : ''}>
                  {line}
                </span>
              )}
              {!retrying && <ChipRow chips={liveChips} />}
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
                <ImagePlus size={20} strokeWidth={1.8} />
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
        )}
      </div>
    </div>
  );
}

/** The point's chips: open, seen (✓) or missing (✕). Monochrome, wraps at 375 px. */
function ChipRow({ chips, onCard = false }: { chips: ReviewChip[]; onCard?: boolean }) {
  if (!chips.length) return null;
  return (
    <ul className={`apc-chips ${onCard ? 'is-on-card' : ''}`} aria-label="Was ins Bild gehört">
      {chips.map((chip) => (
        <li key={chip.name} className={`apc-chip is-${chip.state}`}>
          {chip.state === 'ok' && <Check size={12} strokeWidth={3} aria-hidden="true" />}
          {chip.state === 'missing' && <X size={12} strokeWidth={3} aria-hidden="true" />}
          <span>{chip.name}</span>
          <span className="apc-sr">
            {chip.state === 'ok' ? ' erkannt' : chip.state === 'missing' ? ' fehlt' : ' offen'}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Testkamera: plays a test video (looped) or a test photo (still) as a camera stream. The file is
 * drawn onto a canvas whose stream feeds the viewfinder, so recording and frame grabs run as with
 * a real camera.
 */
async function startDemoFeedStream(feed: {
  kind: 'video' | 'photo';
  url: string;
}): Promise<{ stream: MediaStream; stop: () => void }> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof canvas.captureStream !== 'function') throw new Error('no canvas stream');
  let source: HTMLVideoElement | HTMLImageElement;
  if (feed.kind === 'video') {
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = feed.url;
    await video.play();
    if (!video.videoWidth) {
      await new Promise<void>((resolve) =>
        video.addEventListener('loadedmetadata', () => resolve(), { once: true }),
      );
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    source = video;
  } else {
    const img = new Image();
    img.src = feed.url;
    await img.decode();
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    source = img;
  }
  const draw = () => ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  draw();
  const timer = window.setInterval(draw, feed.kind === 'video' ? 1000 / 30 : 200);
  const stream = canvas.captureStream(feed.kind === 'video' ? 30 : 5);
  return {
    stream,
    stop: () => {
      window.clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      if (source instanceof HTMLVideoElement) {
        source.pause();
        source.removeAttribute('src');
        source.load();
      }
    },
  };
}

function safeName(text: string): string {
  return text.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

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
  confirmedWalkChecks,
  inferCameraPartKind,
  inferCameraGuideForItem,
  isTankStep,
  liveFrameElements,
  loadWalkDone,
  saveWalkDone,
  suggestWalkStep,
  tankStepWanted,
  walkStepKey,
  walkGroups,
  walkTarget,
  type CameraGuide,
  type FrameShape,
  type WalkStep,
} from './cameraGuide';
import { matchExamplePhotoKey } from './detailManualAndExampleLogic';
import { EXAMPLE_PHOTO_URL_BY_KEY } from './examplePhotos';
import { demoCaptureName, getDemoCameraFeed, setDemoCameraFeed } from './demoCameraSource';
import { isRecordingSessionActive, shouldDeliverRecordedVideo } from './mediaUploadGuard';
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

/** `motion`: mean luma change per pixel against the last sample (0 = still). */
type ProbeState = { issues: QualityIssueCode[]; steady: boolean; motion: number };

type LiveStatus =
  | { kind: 'searching' }
  /** Why nothing is captured right now, in a few words ("Unscharf · Handy ruhig halten"). */
  | { kind: 'reason'; text: string }
  /** The fast scan found a step, the stronger photo check confirms it before it counts. */
  | { kind: 'confirming'; label: string }
  | { kind: 'check'; label: string; nextLabel?: string }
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

/** Gap between two live checks after an answer arrived. The check itself takes about 1 s. */
const LIVE_GAP_MS = 250;
/** The suggested step changes by itself (following what is seen) at most this often. */
const FOCUS_FOLLOW_MIN_MS = 4000;
/** No step change for this long: the live check pauses until a tap (cost guard). */
const LIVE_IDLE_PAUSE_MS = 3 * 60_000;
/** A status reason stays at least this long, so the line does not flicker frame by frame. */
const REASON_MIN_MS = 2500;
/** Video walk: frames with more motion than this (mean luma change) are not sent. */
const WALK_MAX_MOTION = 22;
/** A step the photo check turned down is not checked again for this long. */
const VERIFY_COOLDOWN_MS = 6000;
/** How long a confirmed point stays green on screen before the next one is searched. */
const LIVE_CONFIRM_HOLD_MS = 1650;
/** How long an accepted photo shows its green e-scooter check before moving on. */
const PHOTO_PASS_HOLD_MS = 1000;
/** A steady but soft frame is sent anyway after this time, so the model decides. */
const LIVE_BLUR_PATIENCE_MS = 2500;
/** Live frames: 640 px was as good as 896 px on the walk and fault videos, and smaller. */
const LIVE_FRAME_MAX_SIDE = 640;
/** The photo check after the shutter keeps the larger frame. */
const VERIFY_FRAME_MAX_SIDE = 896;
const EVIDENCE_MAX_SIDE = 1600;

export function CameraViewfinderModal({
  open,
  targetLabel,
  isOffline = false,
  tour = false,
  targetSlots = [],
  activeSlotId,
  visitId,
  hotWaterTank,
  onSelectSlot,
  onClose,
  onCaptureFiles,
}: {
  open: boolean;
  /** Steps captured in an earlier camera session of this visit stay done. */
  visitId?: string;
  /** Checklist answer: the house has a hot-water tank (null or undefined: not answered yet). */
  hotWaterTank?: boolean | null;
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
  const [captureCount, setCaptureCount] = useState(0);
  const [lastThumbUrl, setLastThumbUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [live, setLive] = useState<LiveStatus>({ kind: 'searching' });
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
  const [exampleBroken, setExampleBroken] = useState(false);
  const [pointsOpen, setPointsOpen] = useState(false);
  /** Part whose steps the list shows (one part at a time). */
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  /** Which shot each point is on (roof: overview, then tile close-up). */
  const [shotBySlot, setShotBySlot] = useState<Record<string, number>>({});
  /** Steps captured in this or an earlier camera session of the visit, by `slotId#shot`. */
  const [doneSteps, setDoneSteps] = useState<string[]>([]);
  /** The camera saw a hot-water tank (decides the tank step when the checklist has no answer). */
  const [tankSeen, setTankSeen] = useState(false);
  /** Cost guard: no step change for a while, the live check waits for a tap. */
  const [paused, setPaused] = useState(false);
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
  const videoAbortedRef = useRef(false);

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
        const steps = pointGuide.shots ?? [pointGuide];
        // A point starts on its first open step: a photo from before counts for the first step,
        // steps from an earlier camera session of the visit stay done, a hidden tank is skipped.
        const firstOpen = steps.findIndex(
          (step, index) =>
            !doneSteps.includes(walkStepKey(slot.id, index)) &&
            !(slot.status === 'filled' && (shotCount === 1 || index === 0)) &&
            (!isTankStep(step) || tankStepWanted(hotWaterTank, tankSeen)),
        );
        const startIndex = Math.max(0, firstOpen);
        const shotIndex = Math.min(shotBySlot[slot.id] ?? startIndex, shotCount - 1);
        const guide = cameraShotGuide(pointGuide, shotIndex);
        const exampleKey = guide.exampleKey ?? matchExamplePhotoKey(slot);
        return {
          ...slot,
          requirement: guide.requirement,
          guide,
          shotIndex,
          shotCount,
          steps,
          chipKey: `${slot.id}#${shotIndex}`,
          exampleUrl: exampleKey ? EXAMPLE_PHOTO_URL_BY_KEY[exampleKey] : undefined,
        };
      });
    // doneSteps only moves the start step of points nobody picked a step for yet.
  }, [targetSlots, shotBySlot, doneSteps, hotWaterTank, tankSeen]);
  const currentSlot = useMemo(
    () => (slots.length ? (slots.find((s) => s.id === activeSlotId) ?? slots[0]) : undefined),
    [slots, activeSlotId],
  );

  /** Every step of the walk in walking order; the tank only when the house has one. */
  const walk = useMemo<WalkStep[]>(
    () =>
      slots.flatMap((slot) =>
        slot.steps.map((guide, index) => ({
          key: walkStepKey(slot.id, index),
          slotId: slot.id,
          slotLabel: slot.label,
          index,
          guide,
          multi: slot.steps.length > 1,
        })),
      ),
    [slots],
  );
  const visibleWalk = useMemo(
    () =>
      walk.filter(
        (step) =>
          !isTankStep(step.guide) ||
          tankStepWanted(hotWaterTank, tankSeen || doneSteps.includes(step.key)),
      ),
    [walk, hotWaterTank, tankSeen, doneSteps],
  );
  /** What the live check may recognise: also a tank nobody answered for yet. */
  const scanWalk = useMemo(
    () => walk.filter((step) => !isTankStep(step.guide) || hotWaterTank !== false),
    [walk, hotWaterTank],
  );
  const focusKey = currentSlot ? walkStepKey(currentSlot.id, currentSlot.shotIndex) : undefined;

  // Async work (camera frames, server answers) always reads the latest props and state.
  const latest = useRef({
    slots,
    currentSlot,
    walk,
    visibleWalk,
    scanWalk,
    focusKey,
    cameraState,
    mode,
    seenChips,
    doneSteps,
    paused,
    onSelectSlot,
    onClose,
    onCaptureFiles,
  });
  latest.current = {
    slots,
    currentSlot,
    walk,
    visibleWalk,
    scanWalk,
    focusKey,
    cameraState,
    mode,
    seenChips,
    doneSteps,
    paused,
    onSelectSlot,
    onClose,
    onCaptureFiles,
  };

  const sessionRef = useRef(0);
  const inFlightSessionRef = useRef(0);
  const lastAnswerAtRef = useRef(0);
  const holdUntilRef = useRef(0);
  const blurSinceRef = useRef(0);
  /** Video walk: since when the picture keeps swinging too fast to check. */
  const shakeSinceRef = useRef(0);
  const probeRef = useRef<ProbeState | null>(null);
  /** Steps the last live answer saw pass, for the two-in-a-row confirmation. */
  const lastChecksRef = useRef<string[]>([]);
  /** Open step the last answer matched, and when the suggestion last changed by itself. */
  const lastMatchRef = useRef<string | null>(null);
  const focusChangedAtRef = useRef(0);
  /** Last capture, tap or step change: the idle pause counts from here. */
  const progressAtRef = useRef(0);
  /** When the current status reason was set (it stays at least `REASON_MIN_MS`). */
  const reasonAtRef = useRef(0);
  /**
   * Steps whose found frame is in the photo check now. Two at a time, so a part that follows
   * quickly (tank, then nameplate) is not missed while the first one is checked.
   */
  const confirmingRef = useRef(new Set<string>());
  const verifyCooldownRef = useRef(new Map<string, number>());
  /** Failed live requests in a row: the next one waits longer (no hammering a dead server). */
  const liveErrorsRef = useRef(0);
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
    (cameraState === 'live' || tour);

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

  /** Photo check targets: every point, the chips only for the one being aimed at. */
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

  /** Live scan targets: every step of the walk, so whatever part is in view can be captured. */
  function walkTargets(focus: string | undefined) {
    return latest.current.scanWalk.map((step) => walkTarget(step, step.key === focus));
  }

  function stepByKey(key: string | null | undefined) {
    return key ? latest.current.walk.find((s) => s.key === key) : undefined;
  }

  function markChipsSeen(chipKey: string, names: string[]) {
    const prev = latest.current.seenChips[chipKey] ?? [];
    const union = [...new Set([...prev, ...names])];
    if (union.length === prev.length) return union;
    const next = { ...latest.current.seenChips, [chipKey]: union };
    latest.current.seenChips = next;
    setSeenChips(next);
    return union;
  }

  function goToShot(slotId: string, index: number) {
    bestFrameRef.current = null;
    progressAtRef.current = performance.now();
    setShotBySlot((prev) => ({ ...prev, [slotId]: index }));
    selectSlot(slotId);
  }

  function goToStep(step: WalkStep) {
    goToShot(step.slotId, step.index);
  }

  /**
   * A step is done when it was captured in this or an earlier camera session of the visit. A
   * photo from before counts for a single photo point and for the first step of a point.
   */
  function isStepKeyDone(key: string, extraDone: string[] = []) {
    if (extraDone.includes(key) || latest.current.doneSteps.includes(key)) return true;
    const step = stepByKey(key);
    const slot = step && latest.current.slots.find((s) => s.id === step.slotId);
    return Boolean(slot && slot.status === 'filled' && (slot.shotCount === 1 || step.index === 0));
  }

  function isStepDone(slot: InternalCameraSlot, index: number) {
    return isStepKeyDone(walkStepKey(slot.id, index));
  }

  /** The step the pill suggests after `afterKey`, skipping what is done (also `extraDone`). */
  function suggestAfter(afterKey: string | undefined, extraDone: string[] = []) {
    return suggestWalkStep(
      latest.current.visibleWalk,
      (key) => isStepKeyDone(key, extraDone),
      afterKey,
    );
  }

  /** True while no required step of the walk is open. */
  function walkComplete(extraDone: string[] = []) {
    return latest.current.visibleWalk.every(
      (s) => s.guide.optional || isStepKeyDone(s.key, extraDone),
    );
  }

  /* ---------------- Camera, demo image or test tour as frame source ---------------- */

  /**
   * iOS Safari keeps a stale geometry for the live preview when the camera stream changes size
   * (it does when the microphone joins for a video recording): the picture shrinks to a narrow
   * portrait strip instead of filling the viewfinder. Re-attaching the stream and forcing a
   * layout makes `object-fit: cover` apply again. The recording is unaffected: MediaRecorder
   * reads the tracks, not the <video> element.
   */
  function refreshLivePreview(reattach: boolean) {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream || latest.current.cameraState !== 'live') return;
    if (reattach) {
      video.srcObject = null;
      video.srcObject = stream;
      void video.play().catch(() => {});
    }
    video.style.width = '99.9%';
    void video.offsetWidth;
    requestAnimationFrame(() => {
      video.style.width = '';
    });
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!open || !video) return;
    const onResize = () => refreshLivePreview(false);
    video.addEventListener('resize', onResize);
    return () => video.removeEventListener('resize', onResize);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let raf = 0;
    const session = ++sessionRef.current;

    setMode(tour ? 'video' : 'photo');
    setCameraState('pending');
    setProbe(null);
    setCaptureCount(0);
    setLastThumbUrl(null);
    setNotice(null);
    setLive({ kind: 'searching' });
    updatePhotoReview(null);
    videoAbortedRef.current = false;
    recChunksRef.current = [];
    setRecordingVideo(false);
    setRecordSeconds(0);
    setFacingMode('environment');
    setSeenChips({});
    setExampleOpen(false);
    setPointsOpen(false);
    bestFrameRef.current = null;
    const remembered = tour ? [] : loadWalkDone(visitId);
    latest.current.doneSteps = remembered;
    setDoneSteps(remembered);
    setTankSeen(false);
    setPaused(false);
    lastChecksRef.current = [];
    lastMatchRef.current = null;
    liveErrorsRef.current = 0;
    verifyCooldownRef.current.clear();
    confirmingRef.current.clear();
    focusChangedAtRef.current = performance.now();
    progressAtRef.current = performance.now();
    reasonAtRef.current = 0;
    setTourEnded(false);
    const demoFeed = tour ? null : getDemoCameraFeed();
    // Testkamera: "Ziegel nah" or "Typenschild nah" start on that step of the point.
    const startStep = demoFeed?.step ?? (demoFeed?.part === 'roof_tile' ? 1 : 0);
    // A Testkamera photo shows one step on purpose: start there, also on a done overview.
    setShotBySlot(
      activeSlotId && (startStep || demoFeed?.kind === 'photo')
        ? { [activeSlotId]: startStep }
        : {},
    );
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
          setCameraState('none');
          showNotice('Testdatei nicht ladbar');
        });
    } else {
      const media = navigator.mediaDevices;
      if (!media?.getUserMedia) {
        setCameraState('none');
      } else {
        // An unanswered permission prompt switches to the calm no-camera placeholder
        // until the user grants access.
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
      videoAbortedRef.current = true;
      recChunksRef.current = [];
      cancelAnimationFrame(raf);
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
      if (recorderRef.current) {
        recorderRef.current.ondataavailable = null;
        recorderRef.current.onstop = null;
        if (recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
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

  // Opening on a step that is already done (earlier session, photo from before): the pill
  // starts on the next open step instead.
  const openedSessionRef = useRef(0);
  useEffect(() => {
    if (!open || !focusKey || openedSessionRef.current === sessionRef.current) return;
    openedSessionRef.current = sessionRef.current;
    // A Testkamera photo is aimed at its own step on purpose, done or not.
    if (demoFeedRef.current?.kind === 'photo') return;
    const visible = latest.current.visibleWalk.some((s) => s.key === focusKey);
    if (!isStepKeyDone(focusKey) && visible) return;
    const next = suggestAfter(focusKey);
    if (next) goToStep(next);
  }, [open, focusKey]);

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
      let motion = 255;
      if (prev && prev.length === pixels) {
        let diff = 0;
        for (let i = 0; i < pixels; i++) diff += Math.abs(luma[i] - prev[i]);
        motion = diff / pixels;
        steady = motion < 7;
      }
      prevLumaRef.current = luma;

      const next: ProbeState = { issues: report.issues, steady, motion };
      probeRef.current = next;
      setProbe((old) =>
        old && old.steady === next.steady && old.issues.join() === next.issues.join() ? old : next,
      );
    };

    sample();
    const timer = window.setInterval(sample, 350);
    return () => window.clearInterval(timer);
  }, [open, cameraState]);

  /* ---------------- Live check loop (photo: chips, video: assisted walk) ---------------- */

  /** One status reason at a time, kept long enough to read (no flicker between frames). */
  function showReason(text: string) {
    const now = performance.now();
    setLive((s) => {
      if (s.kind === 'reason' && s.text === text) return s;
      if (s.kind === 'check' || s.kind === 'confirming') return s;
      if (s.kind === 'reason' && now - reasonAtRef.current < REASON_MIN_MS) return s;
      reasonAtRef.current = now;
      return { kind: 'reason', text };
    });
  }

  function clearReason() {
    const now = performance.now();
    setLive((s) =>
      s.kind === 'reason' && now - reasonAtRef.current >= REASON_MIN_MS ? { kind: 'searching' } : s,
    );
  }

  /** Short line for a live answer that captures nothing: cause first, then what is seen. */
  function reasonFor(res: LiveFrameResponse, step: WalkStep | undefined): string | null {
    const reasons = res.rejectReasons ?? [];
    if (step && res.verdict === 'retry') {
      return cameraFailLine({
        guide: step.guide,
        reasons,
        missing: res.elements?.filter((e) => !e.visible).map((e) => e.name),
      }).line;
    }
    if (reasons.includes('too_dark')) return 'Zu dunkel · Licht einschalten';
    if (reasons.includes('blurry')) return 'Unscharf · Handy ruhig halten';
    if (res.verdict === 'none' && res.component) {
      return `${res.component.split(' ').slice(0, 3).join(' ')} · nicht gesucht`;
    }
    return null;
  }

  function handleLiveAnswer(
    res: LiveFrameResponse,
    evidence: HTMLCanvasElement,
    session: number,
    focus: string | undefined,
  ): Promise<void> | void {
    if (res.mode === 'unavailable') {
      setLive({ kind: 'unavailable' });
      return;
    }
    const { mode: currentMode } = latest.current;
    const matched = res.verdict !== 'none' ? stepByKey(res.matchedItemId) : undefined;

    // Chips: a chip gets its check as soon as one frame of this step shows it.
    const focusStep = stepByKey(focus);
    let chipsComplete = false;
    if (focusStep && matched?.key === focusStep.key && res.elements?.length) {
      const visible = res.elements.filter((e) => e.visible).map((e) => e.name);
      const union = markChipsSeen(focusStep.key, visible);
      const best = bestFrameRef.current;
      if (
        visible.length &&
        (!best || best.slotId !== focusStep.key || visible.length >= best.score)
      ) {
        bestFrameRef.current = { slotId: focusStep.key, canvas: evidence, score: visible.length };
      }
      chipsComplete = allChipsSeen(focusStep.guide, union);
    }
    // Photo mode: the chips are all the live loop does. The shutter stays with the person.
    if (currentMode === 'photo') return;

    const scene = tourScenesRef.current?.[tourIndexRef.current];
    const endSceneOn = (kind: 'none' | 'retry', afterMs: number) => {
      if (scene?.advanceOn?.includes(kind)) {
        tourAdvanceAtRef.current = performance.now() + afterMs;
      }
    };

    // Steps this frame passes: the main match and what it fulfils too (overview shows the tank).
    const passed =
      res.verdict === 'check' && matched
        ? [matched.key, ...(res.alsoCheckedIds ?? []).filter((k) => stepByKey(k))]
        : [];
    if (passed.some((k) => isTankStep(stepByKey(k)!.guide)) || /speicher/i.test(res.component)) {
      if (res.verdict !== 'none') setTankSeen(true);
    }
    const visibleKeys = (k: string) =>
      latest.current.scanWalk.some((s) => s.key === k) && !isStepKeyDone(k);
    const openPassed = passed.filter(visibleKeys);
    const confirmed = confirmedWalkChecks(lastChecksRef.current, openPassed);
    lastChecksRef.current = openPassed;

    if (confirmed.length) {
      // A step the frame fulfils "too" (the tank in the room overview) is judged by the photo
      // check of the main match: that is what the frame shows as a whole.
      const judge = matched && passed[0] === matched.key ? matched : stepByKey(confirmed[0])!;
      startConfirm(
        confirmed.map((k) => stepByKey(k)!),
        evidence,
        session,
        judge,
      );
      return;
    }
    // Every chip of the suggested step was seen across frames: the best still is checked.
    if (chipsComplete && focusStep && matched?.key === focusStep.key) {
      const best = bestFrameRef.current;
      startConfirm([focusStep], best?.slotId === focusStep.key ? best.canvas : evidence, session);
      return;
    }

    if (!matched) {
      lastMatchRef.current = null;
      const text = reasonFor(res, undefined);
      if (text) showReason(text);
      else clearReason();
      endSceneOn('none', 1400);
      return;
    }

    if (isStepKeyDone(matched.key)) {
      lastMatchRef.current = null;
      showReason(`Schon erfasst · ${matched.guide.short}`);
      if (scene) tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      return;
    }

    // An open step in view that is not the suggested one: the pill follows it, but only when
    // two answers in a row saw it and not more often than every few seconds.
    const now = performance.now();
    if (
      matched.key !== focus &&
      lastMatchRef.current === matched.key &&
      now - focusChangedAtRef.current >= FOCUS_FOLLOW_MIN_MS &&
      latest.current.visibleWalk.some((s) => s.key === matched.key)
    ) {
      focusChangedAtRef.current = now;
      goToStep(matched);
    }
    lastMatchRef.current = matched.key;

    if (res.verdict === 'check') {
      // First of two answers: hold still, the next one captures.
      clearReason();
      return;
    }
    const text = reasonFor(res, matched);
    if (text) showReason(text);
    endSceneOn('retry', 2800);
  }

  /**
   * A step the fast scan found twice in a row is confirmed by the same photo check the shutter
   * uses (`walk-confirm` is the photo-verify request under its own name) before it counts:
   * measured 29.11.2026, it kept every true walk frame and turned down the two false ones
   * (garden view as "Aufstellort", conservatory photo). Scanning goes on meanwhile; at most
   * two checks at a time.
   */
  function startConfirm(
    steps: WalkStep[],
    still: HTMLCanvasElement,
    session: number,
    judge: WalkStep = steps[0],
  ) {
    const now = performance.now();
    const busy = confirmingRef.current;
    const fresh = steps.filter(
      (s) =>
        !isStepKeyDone(s.key) &&
        !busy.has(s.key) &&
        (verifyCooldownRef.current.get(s.key) ?? 0) <= now,
    );
    if (!fresh.length || busy.size >= 2 || busy.has(judge.key)) return;
    if ((verifyCooldownRef.current.get(judge.key) ?? 0) > now) return;
    const keys = [...new Set([judge.key, ...fresh.map((s) => s.key)])];
    keys.forEach((k) => busy.add(k));
    const main = fresh[0];
    setLive({ kind: 'confirming', label: main.guide.short });
    void (async () => {
      try {
        const verdict = await verifyWalkStill(judge, still, session);
        if (session !== sessionRef.current) return;
        if (verdict === true) {
          await captureSteps(fresh, still, session, latest.current.focusKey);
          return;
        }
        verifyCooldownRef.current.set(judge.key, performance.now() + VERIFY_COOLDOWN_MS);
        verifyCooldownRef.current.set(main.key, performance.now() + VERIFY_COOLDOWN_MS);
        lastChecksRef.current = lastChecksRef.current.filter((k) => !keys.includes(k));
        reasonAtRef.current = performance.now();
        setLive((s) =>
          s.kind === 'confirming'
            ? verdict
              ? { kind: 'reason', text: verdict }
              : { kind: 'searching' }
            : s,
        );
      } finally {
        keys.forEach((k) => busy.delete(k));
      }
    })();
  }

  /** True when the still passes the local and the photo check for the step, else the reason. */
  async function verifyWalkStill(
    step: WalkStep,
    still: HTMLCanvasElement,
    session: number,
  ): Promise<true | string> {
    const blob = await canvasToJpegBlob(still, 0.9);
    if (!blob || session !== sessionRef.current) return '';
    const probeFile = new File([blob], 'probe.jpg', { type: 'image/jpeg' });
    // Same local check the checklist runs on every photo: a frame it would reject is no ✓.
    const report = await addCenterSharpnessCheck(probeFile, await analyzeImageBlob(probeFile));
    if (report.status === 'warn') {
      return `${qualityWord(report.issues) ?? 'Unscharf'} · ${step.guide.short} nochmal`;
    }
    const small = document.createElement('canvas');
    const scale = Math.min(1, VERIFY_FRAME_MAX_SIDE / Math.max(still.width, still.height));
    small.width = Math.max(1, Math.round(still.width * scale));
    small.height = Math.max(1, Math.round(still.height * scale));
    small.getContext('2d')?.drawImage(still, 0, 0, small.width, small.height);
    const smallBlob = await canvasToJpegBlob(small, 0.74);
    if (!smallBlob) return '';
    try {
      const res = await requestLiveFrameCheck(
        {
          imageBase64: await blobToBase64(smallBlob),
          mimeType: 'image/jpeg',
          targets: latest.current.slots.map((s) => {
            const guide = s.id === step.slotId ? step.guide : s.guide;
            return {
              id: s.id,
              label: s.label,
              requirement: guide.requirement,
              ...(s.id === step.slotId
                ? {
                    elements: liveFrameElements(guide),
                    ...(guide.shot ? { shot: guide.shot } : {}),
                  }
                : {}),
            };
          }),
          mode: 'walk-confirm',
          focusItemId: step.slotId,
        },
        15_000,
      );
      if (res.verdict === 'check' && res.matchedItemId === step.slotId) return true;
      return cameraFailLine({
        guide: step.guide,
        reasons: res.rejectReasons ?? [],
        missing: res.elements?.filter((e) => !e.visible).map((e) => e.name),
      }).line;
    } catch {
      return '';
    }
  }

  /** Captures one frame for one or more steps, then moves the pill on if needed. */
  async function captureSteps(
    steps: WalkStep[],
    still: HTMLCanvasElement,
    session: number,
    focus: string | undefined,
  ) {
    // Another check may have captured one of them meanwhile.
    steps = steps.filter((s) => !isStepKeyDone(s.key));
    if (!steps.length) return;
    const blob = await canvasToJpegBlob(still, 0.9);
    if (!blob || session !== sessionRef.current) return;
    const prefix = tour
      ? 'demo-rundgang'
      : demoFeedRef.current
        ? demoCaptureName('live')
        : latest.current.cameraState === 'live'
          ? 'live'
          : 'demo-live';
    for (const step of steps) {
      const tag = step.guide.fileTag ? `-${step.guide.fileTag}` : '';
      const file = new File([blob], `${prefix}-${safeName(step.slotId)}${tag}-${Date.now()}.jpg`, {
        type: 'image/jpeg',
      });
      latest.current.onCaptureFiles([file], step.slotId);
      markChipsSeen(
        step.key,
        step.guide.chips.map((c) => c.name),
      );
    }
    const keys = steps.map((s) => s.key);
    rememberCapture(keys, blob);
    // Sightings of other steps stay: a part right after this one still needs only one more.
    lastChecksRef.current = lastChecksRef.current.filter((k) => !keys.includes(k));
    lastMatchRef.current = null;
    const captured = steps[0];
    const focusDone = !focus || keys.includes(focus) || isStepKeyDone(focus);
    const next = focusDone ? suggestAfter(focus ?? captured.key) : stepByKey(focus);
    setLive({
      kind: 'check',
      label: steps.map((s) => s.guide.short).join(' · '),
      nextLabel: walkComplete() ? undefined : next?.guide.short,
    });
    setConfirmKey((k) => k + 1);
    setGreenFlashKey((k) => k + 1);
    navigator.vibrate?.([30, 40, 30]);
    // The scan keeps going while the green check shows: the next part may already be in view.
    if (tourScene()) {
      tourCheckedRef.current += 1;
      tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
    }
    later(() => {
      if (focusDone && next) {
        focusChangedAtRef.current = performance.now();
        goToStep(next);
      }
      setLive((s) => (s.kind === 'check' ? { kind: 'searching' } : s));
    }, LIVE_CONFIRM_HOLD_MS);
  }

  function tourScene() {
    return tourScenesRef.current?.[tourIndexRef.current];
  }

  async function sendLiveFrame() {
    const focus = latest.current.focusKey;
    const targets = walkTargets(focus);
    if (!targets.length) return;
    const small = grabVisibleFrame(LIVE_FRAME_MAX_SIDE);
    const evidence = grabVisibleFrame(EVIDENCE_MAX_SIDE);
    if (!small || !evidence) return;

    const session = sessionRef.current;
    inFlightSessionRef.current = session;
    try {
      const blob = await canvasToJpegBlob(small, 0.72);
      if (!blob) return;
      const res = await requestLiveFrameCheck(
        {
          imageBase64: await blobToBase64(blob),
          mimeType: 'image/jpeg',
          targets,
          mode: 'video-scan',
          focusItemId: focus,
        },
        8_000,
      );
      if (session !== sessionRef.current) return;
      liveErrorsRef.current = 0;
      await handleLiveAnswer(res, evidence, session, focus);
    } catch {
      liveErrorsRef.current += 1;
      if (session === sessionRef.current && latest.current.mode === 'video') {
        setLive({ kind: 'error' });
      }
    } finally {
      if (inFlightSessionRef.current === session) inFlightSessionRef.current = 0;
      if (session === sessionRef.current) {
        lastAnswerAtRef.current = performance.now();
      }
    }
  }

  useEffect(() => {
    if (!liveActive || paused) return;
    const tick = () => {
      const now = performance.now();
      // Cost guard: nothing is sent from a hidden tab, and after a long time without any step
      // change the check pauses until a tap.
      if (document.hidden) return;
      if (now - progressAtRef.current > LIVE_IDLE_PAUSE_MS) {
        setPaused(true);
        return;
      }
      if (inFlightSessionRef.current === sessionRef.current) return;
      const gap = liveErrorsRef.current
        ? Math.min(10_000, 1000 * 2 ** (liveErrorsRef.current - 1))
        : LIVE_GAP_MS;
      if (now < holdUntilRef.current || now - lastAnswerAtRef.current < gap) return;
      const state = probeRef.current;
      if (!state) return;
      const walking = latest.current.mode === 'video';
      if (state.issues.includes('too_dark')) {
        blurSinceRef.current = 0;
        if (walking) showReason('Zu dunkel · Licht einschalten');
        return;
      }
      // Photo: wait for a steady aim. Video walk: the camera moves, only a fast swing waits.
      if (walking ? state.motion > WALK_MAX_MOTION : !state.steady) {
        if (!shakeSinceRef.current) shakeSinceRef.current = now;
        if (walking && now - shakeSinceRef.current > 1500) {
          showReason('Verwackelt · Handy ruhig halten');
        }
        blurSinceRef.current = 0;
        return;
      }
      shakeSinceRef.current = 0;
      if (state.issues.includes('blurry')) {
        if (!blurSinceRef.current) blurSinceRef.current = now;
        if (now - blurSinceRef.current < LIVE_BLUR_PATIENCE_MS) {
          if (walking && now - blurSinceRef.current > 1200) {
            showReason('Unscharf · Handy ruhig halten');
          }
          return;
        }
      } else {
        blurSinceRef.current = 0;
      }
      void sendLiveFrame();
    };
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
    // sendLiveFrame only reads refs, so the loop does not restart on every render.
  }, [liveActive, paused]);

  function resumeLive() {
    progressAtRef.current = performance.now();
    setPaused(false);
  }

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

  function handleCloseModal() {
    sessionRef.current += 1;
    stopVideoRecording(false);
    updatePhotoReview(null);
    latest.current.onClose();
  }

  function stopVideoRecording(deliver = true) {
    const rec = recorderRef.current;
    recorderRef.current = null;
    setRecordingVideo(false);
    if (!deliver) {
      videoAbortedRef.current = true;
      recChunksRef.current = [];
    }
    if (!rec) {
      recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      return;
    }
    if (!deliver) {
      rec.ondataavailable = null;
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
    videoAbortedRef.current = false;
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
    if (
      !isRecordingSessionActive({
        aborted: videoAbortedRef.current,
        captureSession: session,
        currentSession: sessionRef.current,
      })
    ) {
      audioStream?.getTracks().forEach((t) => t.stop());
      if (isDemoSource) {
        videoTracks.forEach((t) => t.stop());
      }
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
        if (
          !isRecordingSessionActive({
            aborted: videoAbortedRef.current,
            captureSession: session,
            currentSession: sessionRef.current,
          })
        ) {
          return;
        }
        if (e.data.size > 0) recChunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
        recAudioStreamRef.current = null;
        if (isDemoSource) {
          videoTracks.forEach((t) => t.stop());
        }
        if (
          !shouldDeliverRecordedVideo({
            aborted: videoAbortedRef.current,
            captureSession: session,
            currentSession: sessionRef.current,
            chunkCount: recChunksRef.current.length,
          })
        ) {
          recChunksRef.current = [];
          return;
        }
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
      if (!isDemoSource) refreshLivePreview(true);
      setRecordSeconds(0);
      setNotice(null);
      setRecordingVideo(true);
      navigator.vibrate?.(25);
    } catch {
      audioStream?.getTracks().forEach((t) => t.stop());
      recAudioStreamRef.current = null;
      if (isDemoSource) {
        videoTracks.forEach((t) => t.stop());
      }
      showNotice('Videoaufnahme konnte nicht starten');
    }
  }

  /** Marks steps as done (also for later camera sessions of this visit) and shows the thumb. */
  function rememberCapture(stepKeys: string[], blob: Blob) {
    const fresh = stepKeys.filter((k) => !latest.current.doneSteps.includes(k));
    if (fresh.length) {
      const nextDone = [...latest.current.doneSteps, ...fresh];
      latest.current.doneSteps = nextDone;
      setDoneSteps(nextDone);
      if (!tour) saveWalkDone(visitId, nextDone);
    }
    progressAtRef.current = performance.now();
    setCaptureCount((n) => n + 1);
    if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
    thumbUrlRef.current = URL.createObjectURL(blob);
    setLastThumbUrl(thumbUrlRef.current);
  }

  function showNotice(text: string) {
    setNotice(text);
    later(() => setNotice((current) => (current === text ? null : current)), 2600);
  }

  /** The step key the shutter captures for: the suggested step of that point. */
  function shutterStepKey(slotId: string | undefined) {
    const slot = latest.current.slots.find((s) => s.id === slotId);
    return slot ? walkStepKey(slot.id, slot.shotIndex) : undefined;
  }

  function acceptCapturedPhoto(file: File, blob: Blob, slotId: string | undefined) {
    const key = shutterStepKey(slotId);
    latest.current.onCaptureFiles([file], slotId);
    rememberCapture(key ? [key] : [], blob);
    if (!slotId || !key) {
      later(() => {
        updatePhotoReview(null);
        latest.current.onClose();
      }, PHOTO_PASS_HOLD_MS);
      return;
    }
    const next = suggestAfter(key, [key]);
    later(() => {
      updatePhotoReview(null);
      if (next) goToStep(next);
      else latest.current.onClose();
    }, PHOTO_PASS_HOLD_MS);
  }

  async function triggerShutter() {
    if (photoReview) return;
    const frame = grabVisibleFrame(EVIDENCE_MAX_SIDE);
    if (!frame) return;
    const checkCanvas = grabVisibleFrame(VERIFY_FRAME_MAX_SIDE) ?? frame;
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
      const key = shutterStepKey(slot?.id);
      latest.current.onCaptureFiles([file], slot?.id);
      rememberCapture(key ? [key] : [], blob);
      navigator.vibrate?.([25, 35, 25]);
      if (!slot || !key) {
        later(() => latest.current.onClose(), 450);
        return;
      }
      const next = suggestAfter(key, [key]);
      setLive({
        kind: 'check',
        label: slot.guide.short,
        nextLabel: walkComplete([key]) ? undefined : next?.guide.short,
      });
      setConfirmKey((k) => k + 1);
      setGreenFlashKey((k) => k + 1);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      later(() => {
        if (next) goToStep(next);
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
      if (slot) markChipsSeen(slot.chipKey, aiElements ? guide.chips.map((c) => c.name) : []);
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

  /** Swipe or arrow key: the previous or next step of the walk. */
  function stepSlot(direction: 1 | -1) {
    const list = latest.current.visibleWalk;
    if (list.length < 2) return;
    const index = Math.max(
      0,
      list.findIndex((s) => s.key === latest.current.focusKey),
    );
    const next = list[(index + direction + list.length) % list.length];
    focusChangedAtRef.current = performance.now();
    goToStep(next);
    setPaused(false);
    if (mode === 'video') setLive({ kind: 'searching' });
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCloseModal();
      else if (e.key === 'ArrowRight') stepSlot(1);
      else if (e.key === 'ArrowLeft') stepSlot(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // stepSlot and handleCloseModal only read refs and `mode`.
  }, [open, mode]);

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  // A new point starts with its example closed and the point list shut.
  useEffect(() => {
    setExampleOpen(false);
    setExampleBroken(false);
    setPointsOpen(false);
  }, [currentSlot?.chipKey]);

  if (!open) return null;

  /* ---------------- What the person sees ---------------- */

  // Photo: a quality word in the frame while aiming. Video: the status line says it instead.
  const warnWord =
    probe && mode === 'photo' && (cameraState === 'live' || tour)
      ? qualityWord(probe.issues.filter((c) => c !== 'low_resolution'))
      : null;
  const fallbackTitle = targetLabel ?? 'Aufnahme';

  // Title: the step being asked for ("Typenschild nah"); the pill names the part.
  let title = currentSlot?.guide.short || currentSlot?.label || fallbackTitle;
  // No hint line by default: the chips say what is needed. A line only for a status.
  let line: string | null = notice;
  let confirmed = false;

  if (paused && liveActive && !notice) {
    line = 'Pausiert · tippen zum Weitermachen';
  } else if (mode === 'video' && !notice) {
    if (isOffline && !tour) {
      line = recordingVideo ? 'Aufnahme läuft · offline gesichert' : 'Wird offline gesichert';
    } else {
      switch (live.kind) {
        case 'searching':
          line = recordingVideo ? 'Aufnahme läuft · ruhig halten' : null;
          break;
        case 'reason':
          line = live.text;
          break;
        case 'confirming':
          line = `Prüft · ${live.label}`;
          break;
        case 'check':
          title = live.label;
          line = live.nextLabel
            ? `Erfasst · weiter zu ${live.nextLabel}`
            : 'Erfasst · alles vollständig';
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
        ? 'Keine Kamera'
        : isOffline
          ? 'Offline'
          : liveActive
            ? 'Live'
            : null;

  // Grouped by part: the pill says "Heizung · 2/4", the list has one row per part.
  const totalSteps = visibleWalk.length;
  const doneKeys = visibleWalk.filter((s) => isStepKeyDone(s.key)).map((s) => s.key);
  const groups = walkGroups(visibleWalk, (key) => doneKeys.includes(key));
  const currentGroup = groups.find((g) => g.slotId === currentSlot?.id);
  const groupStep = currentGroup
    ? Math.max(
        0,
        currentGroup.steps.findIndex((s) => s.key === focusKey),
      ) + 1
    : 0;
  const currentSeen = currentSlot ? (seenChips[currentSlot.chipKey] ?? []) : [];
  // The chips guide this shot, also on a point that already has a photo: open until seen.
  const liveChips: ReviewChip[] = (currentSlot?.guide.chips ?? []).map((c) => ({
    name: c.name,
    state: currentSeen.includes(c.name) ? 'ok' : 'open',
  }));
  const showExample =
    Boolean(currentSlot?.exampleUrl) && !exampleBroken && !photoReview && !confirmed;
  const isPhotoPass = photoReview?.phase === 'pass';
  const isPhotoReject = photoReview?.phase === 'reject';
  const shellToneClass =
    confirmed || isPhotoPass ? 'is-confirmed' : isPhotoReject ? 'is-rejected' : '';

  return (
    <div className="apc-overlay" role="dialog" aria-modal="true" aria-label="Geführte Kamera">
      <div
        className={`apc-shell ${shellToneClass}`}
        ref={stageRef}
        onPointerDown={(e) => {
          if (photoReview) return;
          swipeStartRef.current = { x: e.clientX, y: e.clientY };
        }}
        data-steps={visibleWalk.map((s) => `${s.key}:${s.guide.short}`).join('|')}
        data-done-steps={doneKeys
          .map((k) => `${k}:${visibleWalk.find((s) => s.key === k)?.guide.short ?? ''}`)
          .join('|')}
        onPointerUp={(e) => {
          const start = swipeStartRef.current;
          swipeStartRef.current = null;
          if (photoReview || !start || (e.target as HTMLElement).closest('button, label')) return;
          if (paused) {
            resumeLive();
            return;
          }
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
          className={`apc-media ${tour && cameraState === 'none' ? 'is-visible' : ''}`}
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
            onClick={handleCloseModal}
            aria-label="Kamera schließen"
          >
            <X size={18} strokeWidth={2} />
          </button>

          {currentSlot && currentGroup ? (
            <button
              type="button"
              className="apc-point-chip"
              aria-haspopup="listbox"
              aria-expanded={pointsOpen}
              aria-label={`${currentGroup.name} ${groupStep} von ${currentGroup.steps.length}: ${currentSlot.guide.short}`}
              disabled={Boolean(photoReview) || totalSteps < 2}
              onClick={() => {
                setExpandedGroup(currentGroup.slotId);
                setPointsOpen((v) => !v);
              }}
            >
              <span className="apc-point-name">{currentGroup.name}</span>
              {currentGroup.steps.length > 1 && (
                <span className="apc-point-count">
                  {groupStep}/{currentGroup.steps.length}
                </span>
              )}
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
            {groups.map((group) => {
              const expanded = expandedGroup === group.slotId && group.steps.length > 1;
              const activeGroup = group.slotId === currentSlot?.id;
              return (
                <div key={group.slotId} className="apc-points-group">
                  <button
                    type="button"
                    role="option"
                    aria-selected={activeGroup}
                    aria-expanded={group.steps.length > 1 ? expanded : undefined}
                    className={`apc-points-row ${activeGroup ? 'is-active' : ''}`}
                    onClick={() => {
                      if (group.steps.length > 1) {
                        setExpandedGroup(expanded ? null : group.slotId);
                        return;
                      }
                      focusChangedAtRef.current = performance.now();
                      goToStep(group.steps[0]);
                      setPointsOpen(false);
                      setExampleOpen(false);
                      setPaused(false);
                      if (mode === 'video') setLive({ kind: 'searching' });
                    }}
                  >
                    <span className={`apc-points-mark ${group.complete ? 'is-done' : ''}`}>
                      {group.complete && <Check size={12} strokeWidth={3} />}
                    </span>
                    <span className="apc-points-name">{group.name}</span>
                    <span className="apc-points-dots" aria-hidden="true">
                      {group.steps.map((step) => (
                        <span
                          key={step.key}
                          className={`apc-dot ${doneKeys.includes(step.key) ? 'is-done' : step.guide.optional ? 'is-optional' : ''} ${step.key === focusKey ? 'is-current' : ''}`}
                        />
                      ))}
                    </span>
                    {group.steps.length > 1 && (
                      <span className="apc-points-progress">
                        {group.done}/{group.steps.length}
                      </span>
                    )}
                  </button>
                  {expanded &&
                    group.steps.map((step) => {
                      const done = doneKeys.includes(step.key);
                      return (
                        <button
                          key={step.key}
                          type="button"
                          role="option"
                          aria-selected={step.key === focusKey}
                          className={`apc-points-row is-step ${step.key === focusKey ? 'is-active' : ''}`}
                          onClick={() => {
                            focusChangedAtRef.current = performance.now();
                            goToStep(step);
                            setPointsOpen(false);
                            setExampleOpen(false);
                            setPaused(false);
                            if (mode === 'video') setLive({ kind: 'searching' });
                          }}
                        >
                          <span
                            className={`apc-dot ${done ? 'is-done' : step.guide.optional ? 'is-optional' : ''}`}
                            aria-hidden="true"
                          />
                          <span className="apc-points-name">{step.guide.short}</span>
                          <span className="apc-sr">
                            {done ? ' erfasst' : step.guide.optional ? ' optional' : ' offen'}
                          </span>
                          {done && (
                            <Check
                              className="apc-points-step-check"
                              size={13}
                              strokeWidth={3}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                </div>
              );
            })}
          </div>
        )}

        {/* Sucher-Rahmen: vier Ecken, das Beispielfoto liegt klein oben links */}
        {!photoReview && (
          <div
            className={`apc-frame shape-${currentSlot?.guide.frameShape ?? currentSlot?.frameShape ?? 'plate'} ${mode === 'video' && liveActive && !paused && !confirmed ? 'is-scanning' : ''}`}
            aria-hidden={!warnWord}
          >
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
            {mode === 'video' && liveActive && !paused && !confirmed && (
              <span className="apc-scan-line" aria-hidden="true" />
            )}
            {warnWord && !confirmed && (
              <span className="apc-quality" role="status">
                {warnWord}
              </span>
            )}
            {cameraState === 'none' && !tour && !demoFeedActive && !confirmed && (
              <span className="apc-no-camera" role="status">
                Keine Kamera aktiv · Foto unten wählen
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
            <img
              src={currentSlot.exampleUrl}
              alt=""
              draggable={false}
              onError={() => setExampleBroken(true)}
            />
            {exampleOpen && (
              <>
                <span className="apc-example-tag">Beispiel</span>
                <span className="apc-example-close" aria-hidden="true">
                  <X size={15} strokeWidth={2.4} />
                </span>
              </>
            )}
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
              {line && <span>{line}</span>}
              <ChipRow chips={liveChips} />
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
                      handleCloseModal();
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
                disabled={cameraState === 'pending' || (cameraState === 'none' && !tour)}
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
                  onClick={handleCloseModal}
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

/**
 * Client side of the live camera check (`POST /api/live-frame`) and the office test tour
 * that plays test-case photos through the viewfinder instead of a real camera.
 */

import { componentNameFromLabel } from '../../pipeline/componentName.ts';
import { getIssueLabel, type PhotoQualityReport } from '../photoQuality.ts';

export type LiveFrameTarget = {
  id: string;
  label: string;
  requirement?: string;
  /** The point's chips: the model judges exactly these (see `cameraGuide.ts`). */
  elements?: { name: string; check?: string }[];
  /** Which shot of the point the camera asks for (see `CameraShotKey` in `cameraGuide.ts`). */
  shot?: string;
};

export type LiveFrameMode = 'video-scan' | 'photo-verify' | 'walk-confirm';

export type LiveFrameRejectReason =
  | 'blurry'
  | 'too_dark'
  | 'glare'
  | 'obstructed'
  | 'cropped'
  | 'wrong_subject'
  | 'unreadable_details'
  | 'tilted'
  | 'open_hak';

export type LiveFrameResponse = {
  mode: 'live-gemini' | 'unavailable';
  verdict: 'check' | 'retry' | 'none';
  matchedItemId: string | null;
  component: string;
  hint: string;
  sharpEnough?: boolean;
  infoSufficient?: boolean;
  rejectReasons?: LiveFrameRejectReason[];
  /** The focus point's chips in request order, when the request named them. */
  elements?: { name: string; visible: boolean }[];
  /** video-scan with "check": further targets the same frame fulfils (overview shows the tank). */
  alsoCheckedIds?: string[];
  modelUsed?: string;
  latencyMs: number;
};

export type PhotoCheckDecision = {
  status: 'pass' | 'reject';
  headline: string;
  detail: string;
  source: 'live-ai' | 'offline-local';
  reasons: string[];
  matchedItemId?: string | null;
};

const REJECT_REASON_LABELS: Record<LiveFrameRejectReason, string> = {
  blurry: 'Unscharf',
  too_dark: 'Zu dunkel',
  glare: 'Spiegelung',
  obstructed: 'Verdeckt',
  cropped: 'Abgeschnitten',
  wrong_subject: 'Falsches Motiv',
  unreadable_details: 'Details unlesbar',
  tilted: 'Schief',
  open_hak: 'Hausanschlusskasten offen',
};

/**
 * Pure e-scooter parking-check decision combining the fast local pixel report (sharpness,
 * brightness, glare, resolution) with the online Gemini completeness check (`/api/live-frame`).
 */
export function evaluateCapturedPhotoDecision(params: {
  slotLabel: string;
  localReport: PhotoQualityReport;
  liveResult: LiveFrameResponse | null;
  isOffline: boolean;
  liveError?: string | null;
}): PhotoCheckDecision {
  const { localReport, liveResult, isOffline, liveError } = params;
  // Short title: "Passt · Hausanschlusskasten", not the full checklist label.
  const slotLabel = componentNameFromLabel(params.slotLabel);

  if (localReport.status === 'warn') {
    // Same shape as the online check: reason in the title, one short instruction below.
    const first = localReport.issues[0];
    return {
      status: 'reject',
      headline: first ? `Passt nicht · ${getIssueLabel(first)}` : 'Passt nicht',
      detail: localReport.guidance,
      source: 'offline-local',
      reasons: localReport.issues,
    };
  }

  if (isOffline) {
    return {
      status: 'pass',
      headline: `Gespeichert · ${slotLabel}`,
      detail: 'Schärfe und Licht ok · Inhalt wird online geprüft',
      source: 'offline-local',
      reasons: [],
    };
  }

  if (!liveResult || liveResult.mode === 'unavailable') {
    return {
      status: 'reject',
      headline: 'Prüfung gerade nicht möglich',
      detail: liveError
        ? 'Keine Verbindung zur Prüfung. Bitte erneut aufnehmen.'
        : 'Motiv konnte nicht geprüft werden. Bitte erneut aufnehmen.',
      source: 'live-ai',
      reasons: ['ai_unavailable'],
    };
  }

  if (liveResult.verdict === 'check') {
    return {
      status: 'pass',
      headline: `Passt · ${slotLabel}`,
      detail: liveResult.component
        ? `${liveResult.component} · scharf und vollständig`
        : 'Scharf und alles Wichtige im Bild',
      source: 'live-ai',
      reasons: [],
      matchedItemId: liveResult.matchedItemId,
    };
  }

  const reasonTags = (liveResult.rejectReasons ?? []).map((r) => REJECT_REASON_LABELS[r]);
  // The title already names the reason: "Passt nicht · Schief" + "Schief: Handy gerade halten"
  // would say it twice (runde 5, F-99).
  const hintWithoutTitleReason =
    reasonTags[0] && liveResult.hint.toLowerCase().startsWith(`${reasonTags[0].toLowerCase()}:`)
      ? capitalize(liveResult.hint.slice(reasonTags[0].length + 1).trim())
      : liveResult.hint;
  const detail =
    hintWithoutTitleReason ||
    (reasonTags.length > 0
      ? `${reasonTags.join(' · ')}: bitte neu aufnehmen`
      : 'Wichtige Details fehlen: bitte neu aufnehmen');

  return {
    status: 'reject',
    headline: liveResult.rejectReasons?.includes('open_hak')
      ? 'Achtung · Hausanschlusskasten offen'
      : reasonTags.length > 0
        ? `Passt nicht · ${reasonTags[0]}`
        : 'Foto reicht noch nicht aus',
    detail,
    source: 'live-ai',
    reasons: liveResult.rejectReasons ?? [],
    matchedItemId: liveResult.matchedItemId,
  };
}

function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

export async function requestLiveFrameCheck(
  payload: {
    imageBase64: string;
    mimeType: string;
    targets: LiveFrameTarget[];
    mode?: LiveFrameMode;
    focusItemId?: string;
  },
  timeoutMs = 10_000,
): Promise<LiveFrameResponse> {
  const res = await fetch('/api/live-frame', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as LiveFrameResponse;
}

export function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/* ---------------------------------------------------------------------------------------
   Office test tour: synthetic test-case photos (data/test-cases, generated images, no
   customer data) are drawn into the viewfinder canvas. Every frame is still checked live
   by the server; only the camera is replaced.
   ------------------------------------------------------------------------------------- */

export const TOUR_CANVAS_WIDTH = 720;
export const TOUR_CANVAS_HEIGHT = 960;

export type TourScene = {
  id: string;
  /** Test-case photo served by the API server, or a drawn scene without any component. */
  source: { caseId: string; fileName: string } | 'office';
  /** How much of the photo is shown: 1 = full photo width, higher = closer. */
  zoom: number;
  /** Centre of the view in photo coordinates (0..1). */
  focusX: number;
  focusY: number;
  /** Longest time the scene stays if nothing gets checked. */
  maxMs: number;
  /** Results that end the scene early (a check always does). */
  advanceOn?: ('none' | 'retry')[];
};

export const TOUR_SCENES: TourScene[] = [
  {
    id: 'office',
    source: 'office',
    zoom: 1,
    focusX: 0.5,
    focusY: 0.5,
    maxMs: 8000,
    advanceOn: ['none'],
  },
  {
    id: 'cabinet-blurry',
    source: { caseId: 'TC-05-gaps-and-blurry', fileName: '03_meter_cabinet_blurry.jpg' },
    zoom: 1.5,
    focusX: 0.52,
    focusY: 0.5,
    maxMs: 10000,
    advanceOn: ['retry'],
  },
  {
    id: 'cabinet',
    source: { caseId: 'TC-03-old-meter-cabinet', fileName: '03_meter_cabinet_old_diazed_wood.jpg' },
    zoom: 1.45,
    focusX: 0.46,
    focusY: 0.5,
    maxMs: 12000,
  },
  {
    id: 'hak',
    source: { caseId: 'TC-01-happy-path', fileName: '05_service_connection_box_hak_63a.jpg' },
    zoom: 1.75,
    focusX: 0.5,
    focusY: 0.47,
    maxMs: 12000,
  },
  {
    id: 'nameplate',
    source: { caseId: 'TC-04-hot-water-conflict', fileName: '05_boiler_nameplate_closeup.jpg' },
    zoom: 2.3,
    focusX: 0.54,
    focusY: 0.52,
    maxMs: 12000,
  },
  {
    id: 'outdoor',
    source: { caseId: 'TC-01-happy-path', fileName: '07_heat_pump_outdoor_location_garden.jpg' },
    zoom: 1.35,
    focusX: 0.55,
    focusY: 0.55,
    maxMs: 12000,
  },
];

export type LoadedTourScene = TourScene & { image: HTMLImageElement | null };

/** Case ids and file names are single path segments: no slashes, no `..`. */
const SAFE_PATH_SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;

/**
 * Loads a tour photo from our own API. The request only ever goes to the fixed
 * same-origin path `/api/test-case-photo/`, never to a caller-supplied URL.
 */
async function loadImage(source: { caseId: string; fileName: string }): Promise<HTMLImageElement> {
  if (!SAFE_PATH_SEGMENT.test(source.caseId) || !SAFE_PATH_SEGMENT.test(source.fileName)) {
    throw new Error(`Testbild nicht ladbar: ${source.caseId}/${source.fileName}`);
  }
  const caseId = encodeURIComponent(source.caseId);
  const fileName = encodeURIComponent(source.fileName);
  const url = `/api/test-case-photo/${caseId}/${fileName}`;
  const res = await fetch(`/api/test-case-photo/${caseId}/${fileName}`, {
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`Testbild nicht ladbar: ${url}`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Testbild nicht ladbar: ${url}`));
    };
    img.src = objectUrl;
  });
}

export async function loadTourScenes(): Promise<LoadedTourScene[]> {
  return Promise.all(
    TOUR_SCENES.map(async (scene) => {
      if (scene.source === 'office') return { ...scene, image: null };
      return { ...scene, image: await loadImage(scene.source) };
    }),
  );
}

function drawOfficeScene(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const wall = ctx.createLinearGradient(0, 0, 0, h);
  wall.addColorStop(0, '#d9d6d0');
  wall.addColorStop(1, '#c2beb6');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, w, h);

  // Window light
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.fillRect(w * 0.06, h * 0.08, w * 0.3, h * 0.3);

  // Desk
  ctx.fillStyle = '#8a6f52';
  ctx.fillRect(0, h * 0.66, w, h * 0.05);
  ctx.fillStyle = '#6f5840';
  ctx.fillRect(0, h * 0.71, w, h * 0.29);

  // Monitor
  ctx.fillStyle = '#1d1f22';
  ctx.fillRect(w * 0.3, h * 0.3, w * 0.5, h * 0.27);
  ctx.fillStyle = '#3d4654';
  ctx.fillRect(w * 0.315, h * 0.312, w * 0.47, h * 0.235);
  ctx.fillStyle = '#e8ebef';
  for (let i = 0; i < 6; i++) {
    ctx.fillRect(w * 0.34, h * (0.335 + i * 0.03), w * (0.22 + ((i * 7) % 4) * 0.05), h * 0.01);
  }
  ctx.fillStyle = '#2a2c30';
  ctx.fillRect(w * 0.52, h * 0.57, w * 0.06, h * 0.07);
  ctx.fillRect(w * 0.45, h * 0.635, w * 0.2, h * 0.025);

  // Keyboard, mug, notebook
  ctx.fillStyle = '#d5d7da';
  ctx.fillRect(w * 0.36, h * 0.74, w * 0.38, h * 0.05);
  ctx.fillStyle = '#f2f2f0';
  ctx.fillRect(w * 0.14, h * 0.6, w * 0.09, h * 0.09);
  ctx.strokeStyle = '#f2f2f0';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(w * 0.235, h * 0.645, w * 0.03, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  ctx.fillStyle = '#2f4b63';
  ctx.fillRect(w * 0.08, h * 0.8, w * 0.2, h * 0.12);
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Draws one frame of a tour scene. The first ~1.1 s swing in blurred (like moving the phone
 * to the next component), afterwards the view settles with a very slow push-in.
 */
export function drawTourFrame(
  canvas: HTMLCanvasElement,
  scene: LoadedTourScene,
  elapsedMs: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  const arrive = Math.min(1, elapsedMs / 1100);
  const settle = easeOut(arrive);
  const blurPx = (1 - settle) * 16;
  const swingX = (1 - settle) * w * 0.22;
  const pushIn = 0.86 + 0.14 * settle + Math.min(elapsedMs, 12_000) * 0.000004;

  ctx.save();
  ctx.fillStyle = '#101113';
  ctx.fillRect(0, 0, w, h);

  if (!scene.image) {
    ctx.filter = blurPx > 0.3 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
    ctx.translate(w / 2 + swingX, h / 2);
    ctx.scale(pushIn, pushIn);
    ctx.translate(-w / 2, -h / 2);
    drawOfficeScene(ctx, w, h);
    ctx.restore();
    return;
  }

  const img = scene.image;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;

  // Soft backdrop so a landscape photo never leaves hard black bars in the portrait view.
  const coverScale = Math.max(w / iw, h / ih) * 1.15;
  ctx.filter = 'blur(26px) brightness(0.55)';
  ctx.drawImage(
    img,
    (w - iw * coverScale) / 2,
    (h - ih * coverScale) / 2,
    iw * coverScale,
    ih * coverScale,
  );

  const scale = (w / iw) * scene.zoom * pushIn;
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.filter = blurPx > 0.3 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
  ctx.drawImage(img, w / 2 - scene.focusX * dw + swingX, h / 2 - scene.focusY * dh, dw, dh);
  ctx.restore();
}

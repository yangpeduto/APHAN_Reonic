import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImagePlus, RotateCcw, SwitchCamera, X } from 'lucide-react';
import { analyzeImageBlob, assessRgbaPixels, type QualityIssueCode } from '../photoQuality';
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
import { isRecordingSessionActive, shouldDeliverRecordedVideo } from './mediaUploadGuard';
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

type StencilKind = 'meter' | 'hak' | 'nameplate' | 'roof' | 'outdoor' | 'water' | 'generic';

function inferStencilKind(slot?: { id: string; label: string }): StencilKind {
  if (!slot) return 'generic';
  const s = `${slot.id} ${slot.label}`.toLowerCase();
  if (s.includes('nameplate') || s.includes('typenschild')) return 'nameplate';
  if (s.includes('hak') || s.includes('hausanschluss') || s.includes('service connection'))
    return 'hak';
  if (s.includes('meter') || s.includes('zähler') || s.includes('cabinet')) return 'meter';
  if (s.includes('outdoor') || s.includes('aufstellort') || s.includes('nachbar')) return 'outdoor';
  if (s.includes('roof') || s.includes('dach') || s.includes('garag')) return 'roof';
  if (
    s.includes('water') ||
    s.includes('warmwasser') ||
    s.includes('boiler') ||
    s.includes('tank')
  ) {
    return 'water';
  }
  return 'generic';
}

/**
 * Ausweis-Scan-artige, präzise technische Objekt-Vorlagen im Sucherrahmen
 * (abgeleitet aus echten deutschen Baustellen-Bauteilen, monochrom & unaufdringlich).
 */
function ViewfinderStencil({ kind }: { kind: StencilKind }) {
  const common = {
    className: 'apc-stencil',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };

  switch (kind) {
    case 'meter':
      // Offener deutscher Zählerschrank (Tür links offen, Zählerfeld + SLS/SPD links, Verteilfelder rechts)
      return (
        <svg viewBox="0 0 240 165" {...common}>
          {/* Offene Schranktür links perspektivisch */}
          <path d="M12 16 L46 26 L46 144 L12 154 Z" strokeDasharray="4 3" />
          <line x1="20" y1="78" x2="20" y2="92" strokeWidth="2.2" />
          {/* Hauptkorpus */}
          <rect x="46" y="22" width="182" height="126" rx="5" strokeWidth="2" />
          {/* Spaltentrennung 3 Felder */}
          <line x1="108" y1="22" x2="108" y2="148" />
          <line x1="168" y1="22" x2="168" y2="148" />
          {/* Links oben: Stromzähler mit LCD-Display & optischem Kopf */}
          <rect x="58" y="36" width="38" height="44" rx="3" />
          <rect x="64" y="42" width="26" height="10" rx="1.5" />
          <circle cx="84" cy="60" r="4" />
          {/* Links unten: SLS / Hauptschalter + Überspannungsschutz */}
          <rect x="56" y="102" width="22" height="24" rx="2" />
          <rect x="82" y="102" width="18" height="24" rx="2" />
          <line x1="67" y1="80" x2="67" y2="102" strokeDasharray="2 2" />
          <line x1="88" y1="80" x2="88" y2="102" strokeDasharray="2 2" />
          {/* Mitte: APZ / Kommunikationsfeld */}
          <rect x="118" y="42" width="40" height="20" rx="2" strokeDasharray="3 3" />
          <rect x="122" y="76" width="32" height="26" rx="2" />
          <line x1="128" y1="89" x2="148" y2="89" />
          {/* Rechts: Hutschienen / Sicherungsautomaten */}
          <rect x="176" y="40" width="44" height="16" rx="2" />
          <rect x="176" y="70" width="44" height="16" rx="2" />
          <rect x="176" y="102" width="44" height="24" rx="2" strokeDasharray="3 3" />
          {/* Leitungen oben & unten */}
          <line x1="74" y1="8" x2="74" y2="22" />
          <line x1="138" y1="8" x2="138" y2="22" />
          <line x1="74" y1="148" x2="74" y2="160" />
          <text x="137" y="159" className="apc-stencil-label" textAnchor="middle">
            TÜR OFFEN · ZÄHLER · SICHERUNGEN · ANSCHLUSSRAUM
          </text>
        </svg>
      );
    case 'hak':
      // Quadratischer grauer HAK mit Scharnieren links, 4 Schrauben, NH00-Schild, Warndreieck, Draht-Plombe rechts, Erdkabel links/unten
      return (
        <svg viewBox="0 0 210 185" {...common}>
          {/* Dicke Erdkabel-Zuleitung links in Bogen nach unten */}
          <path d="M16 66 L50 66" strokeWidth="4" />
          <path d="M40 66 C26 98 30 132 52 146 C64 152 76 150 82 138" strokeWidth="3.2" />
          {/* Abgehendes Kabel unten rechts */}
          <line x1="134" y1="138" x2="134" y2="174" strokeWidth="3.2" />
          {/* Kasten-Gehäuse mit Deckel-Falz */}
          <rect x="52" y="24" width="108" height="114" rx="9" strokeWidth="2" />
          <rect x="64" y="36" width="84" height="90" rx="5" strokeDasharray="4 3" />
          {/* Scharniere links */}
          <rect x="46" y="42" width="6" height="16" rx="1.5" />
          <rect x="46" y="102" width="6" height="16" rx="1.5" />
          {/* 4 Deckelschrauben */}
          <circle cx="60" cy="32" r="2.5" />
          <circle cx="152" cy="32" r="2.5" />
          <circle cx="60" cy="130" r="2.5" />
          <circle cx="152" cy="130" r="2.5" />
          {/* Zentrales Nenndaten-Schild (NH00 3x63A) */}
          <rect x="76" y="50" width="60" height="36" rx="3" />
          <line x1="84" y1="60" x2="128" y2="60" strokeWidth="2" />
          <line x1="88" y1="69" x2="124" y2="69" />
          <line x1="92" y1="78" x2="120" y2="78" />
          {/* Blitz-Warndreieck */}
          <path d="M84 114 L94 96 L104 114 Z" />
          <path d="M95 101 L92 107 L96 107 L93 112" />
          {/* Verschlusslasche rechts + hängende Plombe */}
          <rect x="156" y="72" width="12" height="18" rx="2" />
          <path d="M164 81 C178 84 176 98 158 104" strokeDasharray="2 2" />
          <rect x="134" y="98" width="24" height="16" rx="2" transform="rotate(-24 146 106)" />
          <text x="106" y="176" className="apc-stencil-label" textAnchor="middle">
            GESCHLOSSEN LASSEN · PLOMBE &amp; SCHILD
          </text>
        </svg>
      );
    case 'nameplate':
      // Metall-Typenschild mit 4 Nieten, Hersteller-Kopfzeile, CE-Logo, Datenzeilen & Barcode
      return (
        <svg viewBox="0 0 220 135" {...common}>
          <rect x="14" y="14" width="192" height="104" rx="8" strokeWidth="2" />
          <rect x="20" y="20" width="180" height="92" rx="5" strokeDasharray="4 3" />
          <circle cx="28" cy="28" r="3" />
          <circle cx="192" cy="28" r="3" />
          <circle cx="28" cy="104" r="3" />
          <circle cx="192" cy="104" r="3" />
          {/* Kopfzeile + CE */}
          <line x1="40" y1="36" x2="128" y2="36" strokeWidth="2.4" />
          <path d="M166 30 A7 7 0 1 0 166 42" />
          <path d="M180 30 A7 7 0 1 0 180 42" />
          <line x1="173" y1="36" x2="180" y2="36" />
          {/* Tabellen-Zeilen */}
          <line x1="36" y1="52" x2="184" y2="52" strokeDasharray="2 3" />
          <line x1="36" y1="66" x2="184" y2="66" strokeDasharray="2 3" />
          <line x1="36" y1="80" x2="184" y2="80" strokeDasharray="2 3" />
          {/* Barcode unten */}
          <line x1="56" y1="90" x2="56" y2="102" strokeWidth="2.5" />
          <line x1="64" y1="90" x2="64" y2="102" />
          <line x1="72" y1="90" x2="72" y2="102" strokeWidth="2.2" />
          <line x1="82" y1="90" x2="82" y2="102" />
          <line x1="90" y1="90" x2="90" y2="102" strokeWidth="2.6" />
          <line x1="100" y1="90" x2="100" y2="102" />
          <line x1="110" y1="90" x2="110" y2="102" strokeWidth="2" />
          <line x1="120" y1="90" x2="120" y2="102" />
          <line x1="132" y1="90" x2="132" y2="102" strokeWidth="2.5" />
          <line x1="142" y1="90" x2="142" y2="102" />
          <line x1="154" y1="90" x2="154" y2="102" strokeWidth="2" />
          <text x="110" y="131" className="apc-stencil-label" textAnchor="middle">
            MODELL · SERIEN-NR. · BAUJAHR LESBAR
          </text>
        </svg>
      );
    case 'roof':
      // Perspektivisches Satteldach mit Giebel links, First, Ziegelreihen & Regenrinne
      return (
        <svg viewBox="0 0 230 145" {...common}>
          {/* Giebelwand links */}
          <path d="M18 82 L54 20 L102 114" strokeWidth="2" />
          <line x1="30" y1="74" x2="30" y2="122" strokeDasharray="3 3" />
          {/* Firstlinie & Dachfläche rechts */}
          <path d="M54 20 L176 34 L214 96 L102 114" strokeWidth="2" />
          {/* Ziegelreihen auf der Dachfläche */}
          <line x1="66" y1="42" x2="186" y2="54" strokeDasharray="5 3" />
          <line x1="78" y1="64" x2="196" y2="74" strokeDasharray="5 3" />
          <line x1="90" y1="88" x2="206" y2="88" strokeDasharray="5 3" />
          {/* Regenrinne + Fallrohr */}
          <line x1="100" y1="118" x2="214" y2="100" strokeWidth="2.2" />
          <line x1="108" y1="117" x2="108" y2="130" />
          <text x="115" y="140" className="apc-stencil-label" textAnchor="middle">
            DACHFLÄCHE · ZIEGELPROFIL · HINDERNISSE
          </text>
        </svg>
      );
    case 'outdoor':
      // Hauswand rechts perspektivisch, Kiesbett/Standfläche davor, Zaun/Nachbargrenze links + Abstandspfeil
      return (
        <svg viewBox="0 0 230 145" {...common}>
          {/* Nachbarzaun links perspektivisch */}
          <path d="M14 126 L14 66 L76 48 L76 74" strokeDasharray="4 3" />
          <line x1="34" y1="60" x2="34" y2="112" strokeDasharray="2 3" />
          <line x1="54" y1="54" x2="54" y2="96" strokeDasharray="2 3" />
          {/* Hauswand rechts */}
          <path d="M114 18 L216 14 L216 118 L114 82 Z" strokeWidth="2" />
          {/* Kiesbett / Fundamentfläche vor der Hauswand */}
          <path d="M84 96 L132 82 L188 106 L132 124 Z" strokeDasharray="5 3" strokeWidth="1.9" />
          {/* Abstandspfeil Zaun ↔ Aufstellfläche */}
          <line x1="38" y1="108" x2="94" y2="108" strokeWidth="1.8" />
          <path d="M44 103 L38 108 L44 113" />
          <path d="M88 103 L94 108 L88 113" />
          <text x="115" y="139" className="apc-stencil-label" textAnchor="middle">
            HAUSWAND · STANDFLÄCHE · ABSTAND GRENZE
          </text>
        </svg>
      );
    case 'water':
      // Wand-Gastherme links + isolierte Rohre & Ausdehnungsgefäß Mitte + zylindrischer Warmwasserspeicher rechts
      return (
        <svg viewBox="0 0 230 150" {...common}>
          {/* Wand-Heizgerät links */}
          <rect x="20" y="26" width="52" height="68" rx="4" strokeWidth="2" />
          <rect x="34" y="72" width="24" height="14" rx="2" />
          <path d="M46 26 L46 12" strokeWidth="2.4" />
          {/* Rohre & Ausdehnungsgefäß Mitte */}
          <path d="M46 94 L46 114 L138 114" />
          <path d="M98 14 L98 100 L146 100" strokeWidth="2" />
          <rect x="108" y="108" width="22" height="28" rx="9" strokeDasharray="3 3" />
          {/* Großer Warmwasserspeicher rechts */}
          <ellipse cx="176" cy="34" rx="28" ry="8" />
          <path d="M148 34 L148 128 C148 134 204 134 204 128 L204 34" strokeWidth="2" />
          <circle cx="176" cy="60" r="6" />
          <circle cx="176" cy="112" r="10" strokeDasharray="3 3" />
          <line x1="168" y1="12" x2="168" y2="27" />
          <line x1="184" y1="12" x2="184" y2="27" />
          <text x="115" y="145" className="apc-stencil-label" textAnchor="middle">
            HEIZGERÄT · SPEICHER · ROHRANSCHLÜSSE
          </text>
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 180 125" {...common}>
          <rect x="22" y="16" width="136" height="86" rx="10" strokeDasharray="5 4" />
          <line x1="90" y1="46" x2="90" y2="72" />
          <line x1="77" y1="59" x2="103" y2="59" />
          <text x="90" y="118" className="apc-stencil-label" textAnchor="middle">
            BAUTEIL MITTIG AUSRICHTEN
          </text>
        </svg>
      );
  }
}

type InternalCameraSlot = CameraTargetSlot & { requirement: string };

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

type PhotoReviewState =
  | { phase: 'checking'; previewUrl: string; slotId?: string; slotLabel: string }
  | {
      phase: 'pass';
      previewUrl: string;
      slotId?: string;
      slotLabel: string;
      decision: PhotoCheckDecision;
    }
  | {
      phase: 'reject';
      previewUrl: string;
      file: File;
      blob: Blob;
      slotId?: string;
      slotLabel: string;
      decision: PhotoCheckDecision;
    };

/** Gap between two live checks after an answer arrived. The check itself takes ~2–3 s. */
const LIVE_GAP_MS = 500;
/** How long a confirmed point stays green on screen before the next one is searched. */
const LIVE_CONFIRM_HOLD_MS = 1650;
/** How long an accepted photo shows its green e-scooter check before moving on. */
const PHOTO_PASS_HOLD_MS = 1150;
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

  function isSlotDone(slot: { id: string; status: Status }) {
    return slot.status === 'filled' || latest.current.capturedSlotIds.includes(slot.id);
  }

  function nextOpenSlot(afterId: string, alsoDone: string[] = []) {
    return latest.current.slots.find(
      (s) => s.id !== afterId && !alsoDone.includes(s.id) && !isSlotDone(s),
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
    setCapturedSlotIds([]);
    setCaptureCount(0);
    setLastThumbUrl(null);
    setNotice(null);
    setLive({ kind: 'searching' });
    setBusy(false);
    updatePhotoReview(null);
    videoAbortedRef.current = false;
    recChunksRef.current = [];
    setRecordingVideo(false);
    setRecordSeconds(0);
    setFacingMode('environment');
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
      if (thumbUrlRef.current) URL.revokeObjectURL(thumbUrlRef.current);
      thumbUrlRef.current = null;
      if (photoReviewUrlRef.current) URL.revokeObjectURL(photoReviewUrlRef.current);
      photoReviewUrlRef.current = null;
    };
  }, [open, tour]);

  async function flipCamera() {
    if (tour || recordingVideo || !navigator.mediaDevices?.getUserMedia) return;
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
      selectSlot(matched.id);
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
        selectSlot(matched.id);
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
      setGreenFlashKey((k) => k + 1);
      navigator.vibrate?.([30, 40, 30]);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      if (scene) {
        tourCheckedRef.current += 1;
        tourAdvanceAtRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      }
      later(() => {
        if (next) selectSlot(next.id);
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
        mode: 'video-scan',
        focusItemId: latest.current.currentSlot?.id,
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
        const prefix = isDemoSource ? 'demo-rundgang' : 'rundgang';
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

  function rememberCapture(slotId: string | undefined, blob: Blob) {
    if (slotId) {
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
    latest.current.onCaptureFiles([file], slotId);
    rememberCapture(slotId, blob);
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
        selectSlot(next.id);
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
      : cameraState === 'live'
        ? (slot?.id ?? 'kamera')
        : 'demo';
    const file = new File([blob], `${safeName(prefix)}-${Date.now()}.jpg`, { type: 'image/jpeg' });

    // Video-tour manual shutter keeps the instant QR-green capture behavior
    if (mode === 'video') {
      const report = await analyzeImageBlob(file);
      if (session !== sessionRef.current) return;
      if (report.status === 'warn') {
        showNotice(`${qualityWord(report.issues) ?? 'Unscharf'} · nochmal aufnehmen`);
        return;
      }
      latest.current.onCaptureFiles([file], slot?.id);
      rememberCapture(slot?.id, blob);
      navigator.vibrate?.([25, 35, 25]);
      if (!slot) {
        later(() => latest.current.onClose(), 450);
        return;
      }
      const next = nextOpenSlot(slot.id, [slot.id]);
      setLive({ kind: 'check', label: slot.label, nextLabel: next?.label });
      setConfirmKey((k) => k + 1);
      setGreenFlashKey((k) => k + 1);
      holdUntilRef.current = performance.now() + LIVE_CONFIRM_HOLD_MS;
      later(() => {
        if (next) selectSlot(next.id);
        setLive({ kind: 'searching' });
      }, LIVE_CONFIRM_HOLD_MS);
      return;
    }

    // Photo mode: E-scooter parking-check flow (freeze -> check sharpness + AI completeness -> Green ✓ or Red ✕)
    const previewUrl = URL.createObjectURL(blob);
    updatePhotoReview({ phase: 'checking', previewUrl, slotId: slot?.id, slotLabel });

    const localReport = await analyzeImageBlob(file);
    if (session !== sessionRef.current) {
      URL.revokeObjectURL(previewUrl);
      return;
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
              targets: latest.current.slots.map((s) => ({
                id: s.id,
                label: s.label,
                requirement: s.requirement,
              })),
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

    if (decision.status === 'pass') {
      setGreenFlashKey((k) => k + 1);
      navigator.vibrate?.([25, 35, 25]);
      updatePhotoReview({
        phase: 'pass',
        previewUrl,
        slotId: slot?.id,
        slotLabel,
        decision,
      });
      acceptCapturedPhoto(file, blob, slot?.id);
    } else {
      navigator.vibrate?.([60, 40, 60]);
      updatePhotoReview({
        phase: 'reject',
        previewUrl,
        file,
        blob,
        slotId: slot?.id,
        slotLabel,
        decision,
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
      if (e.key === 'Escape') handleCloseModal();
      else if (e.key === 'ArrowRight') stepSlot(1);
      else if (e.key === 'ArrowLeft') stepSlot(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // stepSlot and handleCloseModal only read refs and `mode`.
  }, [open, mode]);

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  if (!open) return null;

  /* ---------------- What the person sees ---------------- */

  const warnWord = probe
    ? !probe.steady && mode === 'video' && liveActive
      ? 'Langsamer schwenken · kurz ruhig halten'
      : qualityWord(probe.issues.filter((c) => c !== 'low_resolution'))
    : null;
  const fallbackTitle = targetLabel ?? 'Aufnahme';
  const stencilKind = inferStencilKind(currentSlot);

  let title = currentSlot?.label ?? fallbackTitle;
  let line = notice ?? currentSlot?.hint ?? 'Scharf und hell ausrichten';
  let confirmed = false;
  let retrying = false;

  if (mode === 'video' && !notice) {
    if (isOffline && !tour) {
      line = recordingVideo
        ? 'Aufnahme läuft · wird offline gesichert (KI-Prüfung folgt online)'
        : 'Rundgang filmen · wird lokal gesichert (KI-Prüfung folgt online)';
    } else {
      switch (live.kind) {
        case 'searching':
          line = recordingVideo
            ? `Aufnahme läuft · 2 Sek. ruhig auf „${currentSlot?.label ?? 'Bauteil'}“ halten bis es grün blitzt`
            : tour
              ? busy
                ? 'Prüfe Schärfe & Infos …'
                : `Anleitung: ${currentSlot?.requirement ?? currentSlot?.hint ?? 'Bauteil ins Bild halten'}`
              : busy
                ? `Prüft live · kurz ruhig halten (${currentSlot?.hint ?? 'scharf zeigen'})`
                : `2 Sek. ruhig in die Vorlage halten · automatisch grün ✓ bei Treffer`;
          break;
        case 'retry':
          title = live.label;
          line = live.text;
          retrying = true;
          break;
        case 'check':
          title = live.label;
          line = live.nextLabel
            ? `Erfasst ✓ · weiter zu ${live.nextLabel}`
            : 'Erfasst ✓ · alle Punkte vollständig';
          confirmed = true;
          break;
        case 'known':
          title = live.label;
          line = live.nextLabel
            ? `Schon erfasst ✓ · weiter zu ${live.nextLabel}`
            : 'Schon erfasst ✓ · alle Punkte fertig';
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
          confirmed = live.count > 0;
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
            ? 'Live-Scan'
            : null;

  const showDots = slots.length > 1 && slots.length <= 9;
  const doneCount = slots.filter((s) => isSlotDone(s)).length;
  const currentStepIdx = currentSlot
    ? Math.max(
        0,
        slots.findIndex((s) => s.id === currentSlot.id),
      ) + 1
    : 1;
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
          className={`apc-media ${cameraState === 'live' ? 'is-visible' : ''} ${facingMode === 'user' ? 'is-mirrored' : ''}`}
        />
        <canvas
          ref={canvasRef}
          className={`apc-media ${cameraState === 'none' ? 'is-visible' : ''}`}
        />
        {photoReview && (
          <img
            src={photoReview.previewUrl}
            alt={photoReview.slotLabel}
            className="apc-media is-visible apc-frozen"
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
                  disabled={Boolean(photoReview)}
                  onClick={() => {
                    selectSlot(slot.id);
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

          <div className="apc-top-right">
            {tag && (
              <span className={`apc-tag ${tag === 'Live-Scan' || recordingVideo ? 'is-live' : ''}`}>
                {tag}
              </span>
            )}
            {!tour && cameraState === 'live' && !recordingVideo && (
              <button
                type="button"
                className="apc-icon-btn"
                disabled={Boolean(photoReview)}
                onClick={() => void flipCamera()}
                aria-label="Kamera umdrehen"
                title="Kamera umdrehen"
              >
                <SwitchCamera size={18} strokeWidth={2.1} />
              </button>
            )}
          </div>
        </div>

        {/* Video-Anleitungs-Banner oben (QR-Scanner-Führung: erklärt konkret WAS & WIE gefilmt wird) */}
        {mode === 'video' && !photoReview && currentSlot && (
          <div
            className={`apc-guide-banner ${confirmed ? 'is-confirmed' : retrying ? 'is-retry' : ''}`}
            role="status"
          >
            <div className="apc-guide-head">
              <span className="apc-guide-step">
                {confirmed ? '✓ Erfasst' : `Schritt ${currentStepIdx}/${Math.max(1, slots.length)}`}
              </span>
              <strong className="apc-guide-title">
                {confirmed ? currentSlot.label : `Jetzt filmen: ${currentSlot.label}`}
              </strong>
            </div>
            <span className="apc-guide-text">
              {confirmed
                ? live.kind === 'check' && live.nextLabel
                  ? `Weiter zu: ${live.nextLabel}`
                  : 'Alle Punkte vollständig'
                : retrying
                  ? line
                  : currentSlot.requirement}
            </span>
          </div>
        )}

        {/* Sucher-Rahmen (Foto & Video mit Ausweis-Scan-Vorlage) */}
        {!photoReview && (
          <div
            className={`apc-frame shape-${currentSlot?.frameShape ?? 'plate'} ${mode === 'video' && liveActive && !confirmed && !retrying ? 'is-scanning' : ''}`}
            aria-hidden={!warnWord && !retrying}
          >
            <span className="corner tl" />
            <span className="corner tr" />
            <span className="corner bl" />
            <span className="corner br" />
            {!confirmed && <ViewfinderStencil kind={stencilKind} />}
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

        {/* E-Roller Foto-Prüf-Overlay (Prüfung → Grün ✓ oder Rot ✕ + Neu aufnehmen) */}
        {photoReview && (
          <div
            className={`apc-photo-review phase-${photoReview.phase}`}
            role="status"
            aria-live="assertive"
          >
            {photoReview.phase === 'checking' && (
              <div className="apc-review-card is-checking">
                <span className="apc-spinner" aria-hidden="true" />
                <strong>Prüfe Schärfe &amp; Infos …</strong>
                <span>{photoReview.slotLabel}</span>
              </div>
            )}

            {photoReview.phase === 'pass' && (
              <div className="apc-review-card is-pass">
                <span className="apc-review-badge is-pass" aria-hidden="true">
                  <Check size={38} strokeWidth={3} />
                </span>
                <strong>{photoReview.decision.headline}</strong>
                <span>{photoReview.decision.detail}</span>
              </div>
            )}

            {photoReview.phase === 'reject' && (
              <div className="apc-review-card is-reject">
                <span className="apc-review-badge is-reject" aria-hidden="true">
                  <X size={38} strokeWidth={3} />
                </span>
                <strong>{photoReview.decision.headline}</strong>
                <span>{photoReview.decision.detail}</span>
                <div className="apc-review-actions">
                  <button
                    type="button"
                    className="apc-retake-btn"
                    onClick={() => updatePhotoReview(null)}
                  >
                    <RotateCcw size={16} strokeWidth={2.2} />
                    <span>Neu aufnehmen</span>
                  </button>
                  <button
                    type="button"
                    className="apc-keep-anyway-btn"
                    onClick={() => {
                      const kept = photoReview;
                      updatePhotoReview({
                        phase: 'pass',
                        previewUrl: kept.previewUrl,
                        slotId: kept.slotId,
                        slotLabel: kept.slotLabel,
                        decision: {
                          status: 'pass',
                          headline: `Übernommen · ${kept.slotLabel}`,
                          detail: 'Manuell trotz Warnung gespeichert',
                          source: 'offline-local',
                          reasons: [],
                        },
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
              <span className={mode === 'video' && busy && !confirmed ? 'is-busy' : ''}>
                {line}
              </span>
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

function safeName(text: string): string {
  return text.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

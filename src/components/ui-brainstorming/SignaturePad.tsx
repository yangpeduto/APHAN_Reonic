import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { countHumanStrokes, type SignaturePoint, type SignatureStroke } from './signaturePadLogic';
import './signaturePad.css';

const EXPORT_INK = '#111113';
const EXPORT_SCALE = 2;

type PadSize = { width: number; height: number };

function strokeWidth(point: SignaturePoint): number {
  // Apple Pencil / stylus pressure gives a slightly livelier line; mouse and finger stay even.
  if (point.pressure === undefined) return 2.4;
  return 1.5 + point.pressure * 2.2;
}

function toPx(point: SignaturePoint, size: PadSize) {
  return { x: point.x * size.width, y: point.y * size.height };
}

function midpoint(a: { x: number; y: number }, b: { x: number; y: number }) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function drawDot(ctx: CanvasRenderingContext2D, point: SignaturePoint, size: PadSize) {
  const p = toPx(point, size);
  ctx.beginPath();
  ctx.arc(p.x, p.y, strokeWidth(point) / 2, 0, Math.PI * 2);
  ctx.fill();
}

/** Draws the smoothed segment that ends at the midpoint between point i-1 and point i. */
function drawSegment(
  ctx: CanvasRenderingContext2D,
  stroke: SignatureStroke,
  i: number,
  size: PadSize,
) {
  const prev = toPx(stroke[i - 1], size);
  const curr = toPx(stroke[i], size);
  const end = midpoint(prev, curr);
  ctx.lineWidth = (strokeWidth(stroke[i - 1]) + strokeWidth(stroke[i])) / 2;
  ctx.beginPath();
  if (i === 1) {
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(end.x, end.y);
  } else {
    const start = midpoint(toPx(stroke[i - 2], size), prev);
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(prev.x, prev.y, end.x, end.y);
  }
  ctx.stroke();
}

function drawTail(ctx: CanvasRenderingContext2D, stroke: SignatureStroke, size: PadSize) {
  const n = stroke.length;
  if (n < 2) return;
  const prev = toPx(stroke[n - 2], size);
  const last = toPx(stroke[n - 1], size);
  const start = midpoint(prev, last);
  ctx.lineWidth = strokeWidth(stroke[n - 1]);
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function drawStroke(ctx: CanvasRenderingContext2D, stroke: SignatureStroke, size: PadSize) {
  if (stroke.length === 0) return;
  if (stroke.length === 1) {
    drawDot(ctx, stroke[0], size);
    return;
  }
  for (let i = 1; i < stroke.length; i += 1) drawSegment(ctx, stroke, i, size);
  drawTail(ctx, stroke, size);
}

function prepareInk(ctx: CanvasRenderingContext2D, ink: string) {
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

export type SignaturePadResult = { dataUrl: string; humanStrokeCount: number };

/**
 * Hand signature field: high resolution canvas driven by pointer events (finger, Apple Pencil,
 * mouse). Saving stays disabled until at least one real human stroke was drawn; synthetic
 * (untrusted) events are ignored, so nothing can sign on the user's behalf.
 */
export function SignaturePad({
  onSave,
  onCancel,
  label = 'Unterschriftsfeld',
}: {
  onSave: (result: SignaturePadResult) => void;
  /** Optional quiet way back, e.g. when replacing an existing signature. */
  onCancel?: () => void;
  label?: string;
}) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<SignatureStroke[]>([]);
  const activePointerRef = useRef<number | null>(null);
  const sizeRef = useRef<PadSize>({ width: 0, height: 0 });
  const [hasInk, setHasInk] = useState(false);
  const [humanStrokeCount, setHumanStrokeCount] = useState(0);

  const getContext = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    prepareInk(ctx, getComputedStyle(canvas).color || EXPORT_INK);
    return ctx;
  }, []);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = getContext();
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const stroke of strokesRef.current) drawStroke(ctx, stroke, sizeRef.current);
  }, [getContext]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const canvas = canvasRef.current;
    if (!surface || !canvas) return;

    const resize = () => {
      const rect = surface.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      sizeRef.current = { width: rect.width, height: rect.height };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      redraw();
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [redraw]);

  function readPoint(e: {
    clientX: number;
    clientY: number;
    pressure: number;
    pointerType: string;
  }) {
    const rect = canvasRef.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const point: SignaturePoint = { x, y };
    if (e.pointerType === 'pen' && e.pressure > 0) point.pressure = e.pressure;
    return point;
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!e.isTrusted || activePointerRef.current !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerRef.current = e.pointerId;
    const stroke: SignatureStroke = [readPoint(e)];
    strokesRef.current = [...strokesRef.current, stroke];
    const ctx = getContext();
    if (ctx) drawDot(ctx, stroke[0], sizeRef.current);
    setHasInk(true);
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!e.isTrusted || activePointerRef.current !== e.pointerId) return;
    e.preventDefault();
    const stroke = strokesRef.current[strokesRef.current.length - 1];
    const ctx = getContext();
    if (!stroke || !ctx) return;
    const samples = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const events = samples.length > 0 ? samples : [e.nativeEvent];
    for (const sample of events) {
      stroke.push(readPoint(sample));
      drawSegment(ctx, stroke, stroke.length - 1, sizeRef.current);
    }
  }

  function finishStroke(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (activePointerRef.current !== e.pointerId) return;
    activePointerRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const stroke = strokesRef.current[strokesRef.current.length - 1];
    const ctx = getContext();
    if (stroke && ctx) drawTail(ctx, stroke, sizeRef.current);
    const { width, height } = sizeRef.current;
    setHumanStrokeCount(countHumanStrokes(strokesRef.current, width, height));
  }

  function clear() {
    strokesRef.current = [];
    activePointerRef.current = null;
    setHasInk(false);
    setHumanStrokeCount(0);
    redraw();
  }

  function save() {
    const { width, height } = sizeRef.current;
    const count = countHumanStrokes(strokesRef.current, width, height);
    if (count < 1 || width <= 0 || height <= 0) return;

    // Export with neutral dark ink on a transparent background, independent of the UI theme.
    const out = document.createElement('canvas');
    out.width = Math.round(width * EXPORT_SCALE);
    out.height = Math.round(height * EXPORT_SCALE);
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(EXPORT_SCALE, 0, 0, EXPORT_SCALE, 0, 0);
    prepareInk(ctx, EXPORT_INK);
    for (const stroke of strokesRef.current) drawStroke(ctx, stroke, sizeRef.current);
    onSave({ dataUrl: out.toDataURL('image/png'), humanStrokeCount: count });
  }

  const canSave = humanStrokeCount > 0;

  return (
    <div className="ap-signature-pad">
      <div ref={surfaceRef} className="ap-signature-surface">
        <canvas
          ref={canvasRef}
          className="ap-signature-canvas"
          role="img"
          aria-label={label}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        />
        <span className="ap-signature-baseline" aria-hidden="true" />
        {!hasInk && (
          <span className="ap-signature-placeholder" aria-hidden="true">
            Hier unterschreiben
          </span>
        )}
      </div>

      <div className="ap-signature-actions">
        <button type="button" className="ap-light-action" onClick={clear} disabled={!hasInk}>
          Löschen
        </button>
        <button type="button" className="ap-dark-action" onClick={save} disabled={!canSave}>
          Unterschrift speichern
        </button>
      </div>

      {onCancel && (
        <button type="button" className="ap-signature-cancel" onClick={onCancel}>
          Abbrechen
        </button>
      )}
    </div>
  );
}

/** Read-only view of a saved hand signature. */
export function SignatureImage({ dataUrl, alt }: { dataUrl: string; alt: string }) {
  return (
    <div className="ap-signature-surface is-saved">
      <img className="ap-signature-image" src={dataUrl} alt={alt} draggable={false} />
      <span className="ap-signature-baseline" aria-hidden="true" />
    </div>
  );
}

import { useEffect, useState } from 'react';

export type DeviceView = 'handy' | 'tablet' | 'pc';
export type TabletOrientation = 'landscape' | 'portrait';
export type TabletLayout = 'landscape' | 'portrait';

/** `< 768px`: full-screen native phone layout. */
export const PHONE_MAX_WIDTH = 768;

/** `768px – 1179px`: tablet layout; `>= 1180px`: two-column PC/planner layout. */
export const PC_MIN_WIDTH = 1180;

/** Minimum width for side-by-side columns when PC mode is manually forced in `?studio=1`. */
const LANDSCAPE_MIN_WIDTH = 1024;

/** Simulated tablet surface size (iPad Air 11", 1180 x 820 CSS px) in `?studio=1` mode only. */
const TABLET_FRAME_LONG = 1180;
const TABLET_FRAME_SHORT = 820;
const FRAME_MARGIN = 32;

/**
 * Checks whether the optional studio/devtools bar (`Handy | Tablet | PC`, demo menu, eval)
 * was explicitly enabled via `?studio=1` or `?devtools=1`.
 * Standard product URLs (`/` without these flags) adapt natively without a switcher bar.
 */
export function isStudioDevtoolsSearch(search: string): boolean {
  const params = new URLSearchParams(search);
  for (const key of ['studio', 'devtools']) {
    if (!params.has(key)) continue;
    const raw = (params.get(key) ?? '').trim().toLowerCase();
    if (raw === '' || raw === '1' || raw === 'true' || raw === 'yes') {
      return true;
    }
  }
  return false;
}

export function detectStudioDevtoolsMode(): boolean {
  if (typeof window === 'undefined') return false;
  return isStudioDevtoolsSearch(window.location.search);
}

/**
 * Pure responsive device resolver from viewport dimensions:
 * - `< 768px` (or a touch phone rotated sideways with `height <= 500px`): `'handy'`
 * - `768px – 1179px`: `'tablet'`
 * - `>= 1180px`: `'pc'`
 */
export function detectDeviceViewForViewport(
  width: number,
  height = 900,
  coarsePointer = false,
): DeviceView {
  if (width < PHONE_MAX_WIDTH) return 'handy';
  if (coarsePointer && height <= 500 && width < 960) return 'handy';
  if (width < PC_MIN_WIDTH) return 'tablet';
  return 'pc';
}

/** Current device view from the live browser viewport. */
export function detectDeviceView(): DeviceView {
  if (typeof window === 'undefined') return 'pc';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return detectDeviceViewForViewport(window.innerWidth, window.innerHeight, coarse);
}

/**
 * Decides the arrangement (`landscape` = two columns, `portrait` = one column + bottom sheet)
 * and whether a simulated tablet preview frame is shown (`studioMode` desktop preview only).
 */
export function resolveDeviceLayout(
  deviceView: DeviceView,
  width: number,
  height: number,
  touchFirst: boolean,
  forcedOrientation: TabletOrientation | null,
  studioMode = false,
): {
  layout: TabletLayout | null;
  framed: boolean;
  orientation: TabletOrientation | null;
} {
  if (deviceView === 'handy') {
    return { layout: null, framed: false, orientation: null };
  }
  const viewportOrientation: TabletOrientation = width >= height ? 'landscape' : 'portrait';
  if (deviceView === 'pc') {
    const sideBySide =
      width >= PC_MIN_WIDTH ||
      (width >= LANDSCAPE_MIN_WIDTH && viewportOrientation === 'landscape');
    return {
      layout: sideBySide ? 'landscape' : 'portrait',
      framed: false,
      orientation: sideBySide ? 'landscape' : viewportOrientation,
    };
  }
  const orientation = studioMode ? (forcedOrientation ?? viewportOrientation) : viewportOrientation;
  const frameWidth = orientation === 'landscape' ? TABLET_FRAME_LONG : TABLET_FRAME_SHORT;
  // Sascha's call (29.11.): a tablet uses the calm one-column arrangement in both
  // orientations (checklist full width, detail as a sheet from below).
  // Native product mode (`!studioMode`) and real touch tablets always fill the screen edge-to-edge.
  return {
    layout: 'portrait',
    framed: studioMode && !touchFirst && width >= frameWidth + FRAME_MARGIN,
    orientation,
  };
}

function readViewportSnapshot() {
  if (typeof window === 'undefined') {
    return { w: 1280, h: 800, touch: false };
  }
  return {
    w: window.innerWidth,
    h: window.innerHeight,
    touch: window.matchMedia?.('(pointer: coarse)').matches ?? false,
  };
}

/** Tracks real viewport size via `window.innerWidth`, `ResizeObserver`, and media queries. */
export function useDeviceLayout(options?: {
  studioMode?: boolean;
  manualDeviceView?: DeviceView | null;
}) {
  const studioMode = options?.studioMode ?? false;
  const manualDeviceView = options?.manualDeviceView ?? null;

  const [viewport, setViewport] = useState(readViewportSnapshot);
  const [forcedOrientation, setForcedOrientation] = useState<TabletOrientation | null>(null);

  useEffect(() => {
    const update = () => {
      const next = readViewportSnapshot();
      setViewport((prev) =>
        prev.w === next.w && prev.h === next.h && prev.touch === next.touch ? prev : next,
      );
    };

    update();
    window.addEventListener('resize', update);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && typeof document !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(document.documentElement);
    }

    const orientMedia = window.matchMedia?.('(orientation: landscape)');
    const pointerMedia = window.matchMedia?.('(pointer: coarse)');
    orientMedia?.addEventListener('change', update);
    pointerMedia?.addEventListener('change', update);

    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
      orientMedia?.removeEventListener('change', update);
      pointerMedia?.removeEventListener('change', update);
    };
  }, []);

  const autoDeviceView = detectDeviceViewForViewport(viewport.w, viewport.h, viewport.touch);
  const effectiveDeviceView: DeviceView =
    studioMode && manualDeviceView ? manualDeviceView : autoDeviceView;

  const resolved = resolveDeviceLayout(
    effectiveDeviceView,
    viewport.w,
    viewport.h,
    viewport.touch,
    forcedOrientation,
    studioMode,
  );

  return {
    deviceView: effectiveDeviceView,
    autoDeviceView,
    ...resolved,
    setOrientation: setForcedOrientation,
    canSwitchOrientation: studioMode && effectiveDeviceView === 'tablet' && resolved.framed,
  };
}

/**
 * Opening a point resizes the checklist region, so the tapped row can end up outside
 * the visible part. Keeps the active row in view; the phone layout is left alone.
 */
export function useActiveRowInView(enabled: boolean, activeKey: string) {
  useEffect(() => {
    if (!enabled) return;
    document
      .querySelector('.ap-list .ap-row.active')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [enabled, activeKey]);
}

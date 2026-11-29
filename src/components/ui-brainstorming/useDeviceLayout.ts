import { useEffect, useState } from 'react';

export type DeviceView = 'handy' | 'tablet' | 'pc';
export type TabletOrientation = 'landscape' | 'portrait';

/** Below this viewport width the phone layout always applies. */
const PHONE_MAX_WIDTH = 768;
/** Narrowest viewport that gets the side-by-side (landscape) layout. */
const LANDSCAPE_MIN_WIDTH = 1024;
/** Simulated tablet surface in the preview frame (logical px, long and short edge). */
const TABLET_FRAME_LONG = 1180;
const TABLET_FRAME_SHORT = 820;
/** Space the preview frame needs around itself before it stops filling the viewport. */
const FRAME_MARGIN = 32;

export interface DeviceLayout {
  /** `null` keeps the phone layout untouched. */
  layout: TabletOrientation | null;
  /** True when the tablet is drawn as a preview frame inside a larger viewport. */
  framed: boolean;
  /** How the device is held (frame shape in the preview); independent of the arrangement. */
  orientation: TabletOrientation | null;
}

export function detectDeviceView(): DeviceView {
  if (window.innerWidth < PHONE_MAX_WIDTH) return 'handy';
  const touchFirst = window.matchMedia('(pointer: coarse)').matches;
  const longEdge = Math.max(window.innerWidth, window.innerHeight);
  return touchFirst && longEdge <= 1400 ? 'tablet' : 'pc';
}

/**
 * Tablet and PC share one layout concept with two arrangements. A real tablet follows its
 * own orientation; the preview frame can force one; the PC view is the landscape
 * arrangement and only falls back to the upright one when the window is too narrow.
 */
export function resolveDeviceLayout(
  deviceView: DeviceView,
  forcedOrientation: TabletOrientation | null,
  width: number,
  height: number,
  touchFirst = false,
): DeviceLayout {
  if (deviceView === 'handy' || width < PHONE_MAX_WIDTH) {
    return { layout: null, framed: false, orientation: null };
  }
  const viewportOrientation: TabletOrientation = width >= height ? 'landscape' : 'portrait';
  if (deviceView === 'pc') {
    const sideBySide = width >= LANDSCAPE_MIN_WIDTH && viewportOrientation === 'landscape';
    return {
      layout: sideBySide ? 'landscape' : 'portrait',
      framed: false,
      orientation: viewportOrientation,
    };
  }
  const orientation = forcedOrientation ?? viewportOrientation;
  const frameWidth = orientation === 'landscape' ? TABLET_FRAME_LONG : TABLET_FRAME_SHORT;
  // Sascha's call (29.11.): a tablet uses the calm one-column arrangement in both
  // orientations (checklist full width, detail as a sheet from below), like the narrow PC view.
  // A real (touch) tablet always fills its screen; the frame is only a desktop preview.
  return {
    layout: 'portrait',
    framed: !touchFirst && width >= frameWidth + FRAME_MARGIN,
    orientation,
  };
}

export function useDeviceLayout(deviceView: DeviceView) {
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [forcedOrientation, setForcedOrientation] = useState<TabletOrientation | null>(null);

  useEffect(() => {
    let wasLandscape = window.innerWidth >= window.innerHeight;
    const sync = () => {
      const isLandscape = window.innerWidth >= window.innerHeight;
      // Turning a real tablet always wins over a manually chosen preview orientation.
      if (isLandscape !== wasLandscape) {
        wasLandscape = isLandscape;
        setForcedOrientation(null);
      }
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    const orientationQuery = window.matchMedia('(orientation: portrait)');
    window.addEventListener('resize', sync);
    orientationQuery.addEventListener('change', sync);
    return () => {
      window.removeEventListener('resize', sync);
      orientationQuery.removeEventListener('change', sync);
    };
  }, []);

  useEffect(() => {
    if (deviceView !== 'tablet') setForcedOrientation(null);
  }, [deviceView]);

  const resolved = resolveDeviceLayout(
    deviceView,
    forcedOrientation,
    viewport.width,
    viewport.height,
    window.matchMedia('(pointer: coarse)').matches,
  );
  return {
    ...resolved,
    // A touch tablet is turned by hand; the switch is for previewing on a desktop.
    canSwitchOrientation:
      deviceView === 'tablet' &&
      resolved.layout !== null &&
      !window.matchMedia('(pointer: coarse)').matches,
    setOrientation: setForcedOrientation,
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

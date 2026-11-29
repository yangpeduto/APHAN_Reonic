/**
 * Testkamera: a test video or photo that the guided camera uses as its live feed instead of
 * the real camera, so the whole path (live chips, shutter, local and AI verdict, auto still)
 * can be tried at a desk. Set right before the camera opens, read once when it opens, cleared
 * when it closes. Everything captured from it is named `demo-…` and labelled as demo.
 * No React, no asset imports, so the camera and tests can import it.
 */

import type { CameraPartKind } from './cameraGuide';

export type DemoCameraFeed = {
  id: string;
  /** Short German name in the picker ("Dach von unten"). */
  title: string;
  kind: 'video' | 'photo';
  url: string;
  /** The checklist point the camera opens on, when the visit has one of this part. */
  part: CameraPartKind;
  /** Step of that point the camera starts on (heating nameplate = 1). */
  step?: number;
};

let currentFeed: DemoCameraFeed | null = null;

export function setDemoCameraFeed(feed: DemoCameraFeed | null): void {
  currentFeed = feed;
}

export function getDemoCameraFeed(): DemoCameraFeed | null {
  return currentFeed;
}

/** File name prefix for captures, so the app labels them as demo. */
export function demoCaptureName(base: string): string {
  return base.startsWith('demo-') ? base : `demo-testkamera-${base}`;
}

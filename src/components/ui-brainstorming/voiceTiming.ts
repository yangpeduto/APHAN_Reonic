/**
 * Opt-in latency marks for the spoken-answer path (end of speech → tick → next question).
 * Off by default; on with `localStorage.setItem('aphan.voiceTiming', '1')` or
 * `window.__APHAN_VOICE_TIMING__ = true`. Marks go to `window.__aphanVoiceTimings` (and the
 * console), with `performance.now()` so they line up with the browser's own timeline.
 * Nothing is sent anywhere and no transcript text is stored unless timing is switched on.
 */
export type VoiceTimingMark = { t: number; event: string } & Record<string, unknown>;

type TimingWindow = {
  __APHAN_VOICE_TIMING__?: boolean;
  __aphanVoiceTimings?: VoiceTimingMark[];
};

export function isVoiceTimingEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as TimingWindow;
  if (w.__APHAN_VOICE_TIMING__ === true) return true;
  try {
    return window.localStorage?.getItem('aphan.voiceTiming') === '1';
  } catch {
    return false;
  }
}

export function markVoiceTiming(event: string, data?: Record<string, unknown>): void {
  if (!isVoiceTimingEnabled()) return;
  const w = window as unknown as TimingWindow;
  const mark: VoiceTimingMark = { t: performance.now(), event, ...data };
  (w.__aphanVoiceTimings ??= []).push(mark);
  if (w.__aphanVoiceTimings.length > 400) w.__aphanVoiceTimings.splice(0, 100);
  console.debug('[voice-timing]', event, data ?? '');
}

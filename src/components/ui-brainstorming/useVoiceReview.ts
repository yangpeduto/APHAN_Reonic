import { useCallback, useEffect, useRef } from 'react';
import type { VoiceReviewRequest, VoiceReviewResponse } from './voiceReview.ts';

/** While recording: one background re-check every 45 s, only if a new spoken answer arrived. */
export const VOICE_REVIEW_INTERVAL_MS = 45_000;
/** After the recording stops (or an offline batch is evaluated): one re-check once things settle. */
export const VOICE_REVIEW_SETTLE_MS = 2_500;

export type VoiceReviewTrigger = 'interval' | 'settled';

/**
 * Decides whether a re-check is due. Pure, so the rules are testable:
 * - never two at a time, never offline;
 * - `interval`: only when the spoken answers changed since the last review;
 * - `settled` (recording stopped, nothing left to evaluate): only after voice activity in this
 *   visit, and only when the answers or the transcript changed since the last review.
 */
export function shouldRunVoiceReview(state: {
  trigger: VoiceReviewTrigger;
  inFlight: boolean;
  isOffline: boolean;
  hadVoiceActivity: boolean;
  answerFingerprint: string;
  lastAnswerFingerprint: string | null;
  segmentCount: number;
  lastSegmentCount: number;
}): boolean {
  if (state.inFlight || state.isOffline) return false;
  const answersChanged = state.answerFingerprint !== state.lastAnswerFingerprint;
  if (state.trigger === 'interval') return answersChanged && state.answerFingerprint !== '';
  if (!state.hadVoiceActivity) return false;
  return answersChanged || state.segmentCount > state.lastSegmentCount;
}

/**
 * Runs the background re-check of the conversation (`POST /api/voice-review`). It never blocks
 * the live flow: one request at a time, results for a visit that is no longer open are dropped,
 * errors are silent (the live answers simply stay as they are).
 */
export function useVoiceReview(params: {
  visitId: string;
  isListening: boolean;
  /** Turns still being evaluated (live chunk in flight or offline queue not empty). */
  isBusy: boolean;
  isOffline: boolean;
  buildRequest: () => VoiceReviewRequest | null;
  /** Fingerprint of the spoken answers right now (after applying a result). */
  currentAnswerFingerprint: () => string;
  onResult: (visitId: string, result: VoiceReviewResponse, request: VoiceReviewRequest) => void;
}) {
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const lastRef = useRef<{ visitId: string; fingerprint: string | null; segmentCount: number }>({
    visitId: params.visitId,
    fingerprint: null,
    segmentCount: 0,
  });
  const activityRef = useRef(false);

  // A new visit starts fresh; a request for the old one is cancelled.
  useEffect(() => {
    lastRef.current = { visitId: params.visitId, fingerprint: null, segmentCount: 0 };
    activityRef.current = false;
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      inFlightRef.current = false;
    };
  }, [params.visitId]);

  useEffect(() => {
    if (params.isListening || params.isBusy) activityRef.current = true;
  }, [params.isListening, params.isBusy]);

  const run = useCallback(async (trigger: VoiceReviewTrigger) => {
    const p = paramsRef.current;
    const request = p.buildRequest();
    if (!request) return;
    const last = lastRef.current;
    if (
      !shouldRunVoiceReview({
        trigger,
        inFlight: inFlightRef.current,
        isOffline: p.isOffline,
        hadVoiceActivity: activityRef.current,
        answerFingerprint: request.answerFingerprint,
        lastAnswerFingerprint: last.visitId === p.visitId ? last.fingerprint : null,
        segmentCount: request.segmentCount,
        lastSegmentCount: last.visitId === p.visitId ? last.segmentCount : 0,
      })
    ) {
      return;
    }
    const visitId = request.body.visitId;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch('/api/voice-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.body),
        signal: controller.signal,
      });
      if (!res.ok) return;
      const result = (await res.json()) as VoiceReviewResponse;
      if (controller.signal.aborted || paramsRef.current.visitId !== visitId) return;
      if (result.visitId !== visitId) return;
      paramsRef.current.onResult(visitId, result, request);
      if (trigger === 'settled') activityRef.current = false;
      // Our own changes (reverts, proposals) are not "new answers" for the next round.
      lastRef.current = {
        visitId,
        fingerprint: paramsRef.current.currentAnswerFingerprint(),
        segmentCount: request.segmentCount,
      };
    } catch {
      // Offline, aborted or server error: the live answers stay; the next round tries again.
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        inFlightRef.current = false;
      }
    }
  }, []);

  // While recording: every 45 s, if a new answer arrived.
  useEffect(() => {
    if (!params.isListening) return;
    const id = window.setInterval(() => void run('interval'), VOICE_REVIEW_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [params.isListening, params.visitId, run]);

  // Recording stopped / offline batch evaluated: once, after the last turns settled.
  useEffect(() => {
    if (params.isListening || params.isBusy || params.isOffline) return;
    if (!activityRef.current) return;
    const id = window.setTimeout(() => void run('settled'), VOICE_REVIEW_SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [params.isListening, params.isBusy, params.isOffline, params.visitId, run]);
}

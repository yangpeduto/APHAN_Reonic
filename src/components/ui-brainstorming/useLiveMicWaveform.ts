import { useEffect, useState } from 'react';

const IDLE_BARS = [4, 4, 8, 5, 11, 6, 16, 26, 14, 22, 9, 18, 12, 6, 10, 5, 4, 4];

// Symmetrical center-weighted envelope (0..1) so middle bars rise highest like Apple Voice Memos
const ENVELOPE = [
  0.18, 0.25, 0.36, 0.45, 0.58, 0.72, 0.86, 0.96, 1.0, 1.0, 0.96, 0.86, 0.72, 0.58, 0.45, 0.36,
  0.25, 0.18,
];

export function useLiveMicWaveform(active: boolean): number[] {
  const [bars, setBars] = useState<number[]>(IDLE_BARS);

  useEffect(() => {
    if (!active) {
      setBars(IDLE_BARS);
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let fallbackTimer = 0;

    const startFallback = () => {
      let tick = 0;
      fallbackTimer = window.setInterval(() => {
        tick += 0.35;
        setBars(
          ENVELOPE.map((w, i) => {
            const wave = Math.abs(Math.sin(tick + i * 0.55) * Math.cos(tick * 0.7 - i * 0.3));
            return Math.round(4 + w * (6 + wave * 24));
          }),
        );
      }, 75);
    };

    if (!navigator.mediaDevices?.getUserMedia) {
      startFallback();
      return () => window.clearInterval(fallbackTimer);
    }

    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((micStream) => {
        if (cancelled) {
          micStream.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = micStream;
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          startFallback();
          return;
        }
        audioCtx = new AudioCtx();
        const source = audioCtx.createMediaStreamSource(micStream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const smoothed = new Float32Array(ENVELOPE.length).fill(4);

        const loop = () => {
          if (cancelled) return;
          analyser.getByteFrequencyData(freqData);

          // Sample voice frequency bins (roughly 100 Hz – 3500 Hz) symmetrically from center
          const half = ENVELOPE.length / 2;
          const next = new Array<number>(ENVELOPE.length);
          for (let i = 0; i < half; i++) {
            const binIdx = Math.min(freqData.length - 1, 2 + i * 2);
            const raw = freqData[binIdx] / 255;
            const boosted = Math.min(1, Math.pow(raw * 1.45, 0.85));
            const leftIdx = half - 1 - i;
            const rightIdx = half + i;

            const targetL = 4 + ENVELOPE[leftIdx] * boosted * 30;
            const targetR = 4 + ENVELOPE[rightIdx] * boosted * 30;
            smoothed[leftIdx] = smoothed[leftIdx] * 0.45 + targetL * 0.55;
            smoothed[rightIdx] = smoothed[rightIdx] * 0.45 + targetR * 0.55;

            next[leftIdx] = Math.round(smoothed[leftIdx]);
            next[rightIdx] = Math.round(smoothed[rightIdx]);
          }
          setBars(next);
          rafId = window.requestAnimationFrame(loop);
        };

        rafId = window.requestAnimationFrame(loop);
      })
      .catch(() => {
        if (!cancelled) startFallback();
      });

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (fallbackTimer) window.clearInterval(fallbackTimer);
      stream?.getTracks().forEach((t) => t.stop());
      if (audioCtx) void audioCtx.close();
    };
  }, [active]);

  return bars;
}

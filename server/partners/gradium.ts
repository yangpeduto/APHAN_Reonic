import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig } from '../env.ts';
import { generateGeminiJson } from './gemini.ts';

function enforceWavCacheCap(cacheDir: string, maxEntries = 200): void {
  try {
    const entries = fs.readdirSync(cacheDir);
    if (entries.length <= maxEntries) return;
    for (const f of entries.slice(0, entries.length - maxEntries)) {
      const p = path.resolve(cacheDir, f);
      if (p.startsWith(cacheDir + path.sep)) fs.unlinkSync(p);
    }
  } catch {
    // Non-critical cache housekeeping
  }
}

function buildDemoWav(): Buffer {
  const sampleRate = 8000;
  const samples = Math.floor(sampleRate * 0.5);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, (samples - i) / (sampleRate * 0.1));
    buf.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 520 * i) / sampleRate) * 3500 * fade),
      44 + i * 2,
    );
  }
  return buf;
}

/**
 * F4: Gradium TTS — speaks a concise hands-free warning before the consultant leaves the house.
 * Caches WAV responses on disk in `.cache/gradium/` to conserve credits.
 */
export async function synthesizeBasementWarning(rawText: string): Promise<{
  audioBase64: string;
  mimeType: 'audio/wav';
  mode: 'live-gradium' | 'demo-wav';
  cached: boolean;
}> {
  const cfg = getServerConfig();
  const text = (typeof rawText === 'string' ? rawText : '').trim().slice(0, 400);
  if (!cfg.gradiumKey || !text) {
    return {
      audioBase64: buildDemoWav().toString('base64'),
      mimeType: 'audio/wav',
      mode: 'demo-wav',
      cached: false,
    };
  }

  const cacheDir = path.resolve(process.cwd(), '.cache', 'gradium');
  fs.mkdirSync(cacheDir, { recursive: true });
  const hash = crypto
    .createHash('sha256')
    .update(`${cfg.gradiumVoiceId}:${text}`)
    .digest('hex')
    .slice(0, 28);
  const cacheFile = path.resolve(cacheDir, `${hash}.wav`);
  if (fs.existsSync(cacheFile)) {
    return {
      audioBase64: fs.readFileSync(cacheFile).toString('base64'),
      mimeType: 'audio/wav',
      mode: 'live-gradium',
      cached: true,
    };
  }

  const res = await fetch('https://api.gradium.ai/api/speech/tts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': cfg.gradiumKey,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(18000),
    body: JSON.stringify({
      text,
      voice_id: cfg.gradiumVoiceId,
      output_format: 'wav',
      only_audio: true,
    }),
  });

  if (!res.ok) {
    throw new Error(`Gradium HTTP ${res.status}`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  enforceWavCacheCap(cacheDir, 200);
  fs.writeFileSync(cacheFile, buf);
  return {
    audioBase64: buf.toString('base64'),
    mimeType: 'audio/wav',
    mode: 'live-gradium',
    cached: false,
  };
}

/**
 * F4: Solo voice note transcription (§ 201 StGB safe — consultant's own short voice memo).
 */
export async function transcribeSoloVoiceNote(params: {
  audioBase64?: string;
  mimeType?: string;
  fallbackText?: string;
}): Promise<{ text: string; mode: 'live-gradium' | 'live-gemini-audio' | 'demo-note' }> {
  const cfg = getServerConfig();
  const fallback = typeof params.fallbackText === 'string' ? params.fallbackText.trim() : '';
  if (!params.audioBase64) {
    return {
      text:
        fallback ||
        'Zählerschrank im Keller auf alter Holztafel, Hausanschlusskasten noch verplombt.',
      mode: 'demo-note',
    };
  }

  if (cfg.geminiKey) {
    const out = await generateGeminiJson<{ transcript: string }>({
      systemInstruction:
        'Transcribe the German or English site-visit voice note verbatim. Return JSON {"transcript":"..."} without inventing anything.',
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType || 'audio/webm',
            data: params.audioBase64,
          },
        },
        { text: 'Transcribe verbatim.' },
      ],
      thinkingLevel: 'MINIMAL',
      timeoutMs: 18000,
    });
    return { text: String(out.data?.transcript ?? '').trim(), mode: 'live-gemini-audio' };
  }

  return {
    text: fallback || 'Sprachnotiz lokal übernommen.',
    mode: 'demo-note',
  };
}

export async function probeGradiumLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.gradiumKey) return { ok: false, detail: 'No Gradium API key configured' };
  try {
    const wav = await synthesizeBasementWarning('Hausanschlusskasten prüfen.');
    return {
      ok: wav.mode === 'live-gradium' && wav.audioBase64.length > 100,
      detail: `Live (${wav.cached ? 'cached WAV' : 'synthesized WAV'}, voice ${cfg.gradiumVoiceId})`,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

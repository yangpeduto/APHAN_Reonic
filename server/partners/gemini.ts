import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig } from '../env.ts';

export type GeminiInlinePart =
  { text: string } | { inlineData: { mimeType: string; data: string } };

export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

export type MediaResolution =
  'MEDIA_RESOLUTION_LOW' | 'MEDIA_RESOLUTION_MEDIUM' | 'MEDIA_RESOLUTION_HIGH';

function extractJsonPayload(raw: string): unknown {
  let cleaned = raw
    .trim()
    .replace(/^```(?:json)?/i, '')
    .trim();
  if (cleaned.endsWith('```')) {
    cleaned = cleaned.slice(0, -3).trim();
  }
  return JSON.parse(cleaned);
}

function enforceCacheCap(cacheDir: string, maxEntries = 300): void {
  try {
    const entries = fs.readdirSync(cacheDir);
    if (entries.length <= maxEntries) return;
    const toRemove = entries.slice(0, entries.length - maxEntries);
    for (const f of toRemove) {
      const p = path.resolve(cacheDir, f);
      if (p.startsWith(cacheDir + path.sep)) {
        fs.unlinkSync(p);
      }
    }
  } catch {
    // Non-critical cache housekeeping
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Multimodal Gemini 3/4 JSON client:
 * - Uses `thinkingConfig: { thinkingLevel }` (NEVER `thinkingBudget`, NEVER Gemini 2.5!)
 * - Supports `mediaResolution` with targeted fallback that preserves `thinkingConfig`
 * - Retries transient Wi-Fi connect/503 errors quickly without starving fallback models
 * - Fast incremental SHA-256 disk cache in `.cache/gemini/` (capped at 300 entries)
 */
export async function generateGeminiJson<T>(params: {
  systemInstruction: string;
  parts: GeminiInlinePart[];
  thinkingLevel?: ThinkingLevel;
  mediaResolution?: MediaResolution;
  responseJsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  useCache?: boolean;
}): Promise<{ data: T; modelUsed: string; cached?: boolean }> {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const thinkingLevel = params.thinkingLevel ?? 'LOW';
  const mediaResolution = params.mediaResolution;
  const cacheEnabled = params.useCache !== false;
  const cacheDir = path.resolve(process.cwd(), '.cache', 'gemini');

  const hasher = crypto
    .createHash('sha256')
    .update(params.systemInstruction)
    .update(`|t:${thinkingLevel}|m:${mediaResolution ?? 'DEFAULT'}|`);
  for (const part of params.parts) {
    if ('text' in part) {
      hasher.update(part.text);
    } else {
      const d = part.inlineData.data;
      hasher.update(`${part.inlineData.mimeType}:${d.length}:${d.slice(0, 128)}:${d.slice(-128)}`);
    }
  }
  const hash = hasher.digest('hex').slice(0, 32);
  const cacheFile = path.resolve(cacheDir, `${hash}.json`);

  if (cacheEnabled && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
        data: T;
        modelUsed: string;
      };
      return { ...cached, cached: true };
    } catch {
      // recompute
    }
  }

  const attemptTimeoutMs = params.timeoutMs ?? 18000;
  let lastErr: Error | null = null;

  for (const model of cfg.geminiModels) {
    if (/2\.5/i.test(model)) continue; // Hard rule: never use Gemini 2.5

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const baseGenConfig: Record<string, unknown> = {
      temperature: 0.1,
      responseMimeType: 'application/json',
      ...(params.responseJsonSchema ? { responseJsonSchema: params.responseJsonSchema } : {}),
    };

    for (let retry = 0; retry < 2; retry++) {
      try {
        let res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cfg.geminiKey,
          },
          redirect: 'error',
          signal: AbortSignal.timeout(attemptTimeoutMs),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.systemInstruction }] },
            contents: [{ role: 'user', parts: params.parts }],
            generationConfig: {
              ...baseGenConfig,
              thinkingConfig: { thinkingLevel },
              ...(mediaResolution ? { mediaResolution } : {}),
            },
          }),
        });

        // Targeted 400 fallback: preserve thinkingLevel if only mediaResolution was rejected!
        if (res.status === 400) {
          const errBody = await res.text().catch(() => '');
          if (/mediaResolution|media_resolution/i.test(errBody) && !/thinking/i.test(errBody)) {
            res = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cfg.geminiKey,
              },
              redirect: 'error',
              signal: AbortSignal.timeout(attemptTimeoutMs),
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: params.systemInstruction }] },
                contents: [{ role: 'user', parts: params.parts }],
                generationConfig: {
                  ...baseGenConfig,
                  thinkingConfig: { thinkingLevel },
                },
              }),
            });
          } else if (/thinking/i.test(errBody) && thinkingLevel !== 'LOW') {
            res = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cfg.geminiKey,
              },
              redirect: 'error',
              signal: AbortSignal.timeout(attemptTimeoutMs),
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: params.systemInstruction }] },
                contents: [{ role: 'user', parts: params.parts }],
                generationConfig: {
                  ...baseGenConfig,
                  thinkingConfig: { thinkingLevel: 'LOW' },
                  ...(mediaResolution ? { mediaResolution } : {}),
                },
              }),
            });
          } else if (/thinking/i.test(errBody)) {
            res = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cfg.geminiKey,
              },
              redirect: 'error',
              signal: AbortSignal.timeout(attemptTimeoutMs),
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: params.systemInstruction }] },
                contents: [{ role: 'user', parts: params.parts }],
                generationConfig: baseGenConfig,
              }),
            });
          } else {
            lastErr = new Error(`Gemini ${model} HTTP 400`);
            break;
          }
        }

        if ((res.status === 429 || res.status === 502 || res.status === 503) && retry === 0) {
          await sleep(600);
          continue;
        }

        if (!res.ok) {
          lastErr = new Error(`Gemini ${model} HTTP ${res.status}`);
          break;
        }

        const json = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
        };
        const text = (json.candidates?.[0]?.content?.parts ?? [])
          .filter((p) => !p.thought)
          .map((p) => p.text ?? '')
          .join('');
        if (!text.trim()) {
          lastErr = new Error(`Gemini ${model} returned empty text`);
          break;
        }

        const parsed = extractJsonPayload(text) as T;
        if (cacheEnabled) {
          fs.mkdirSync(cacheDir, { recursive: true });
          enforceCacheCap(cacheDir, 300);
          fs.writeFileSync(cacheFile, JSON.stringify({ data: parsed, modelUsed: model }));
        }
        return { data: parsed, modelUsed: model };
      } catch (e) {
        lastErr = e instanceof Error ? e : new Error(String(e));
        if (retry === 0) {
          await sleep(400);
          continue;
        }
      }
    }
  }
  throw lastErr ?? new Error('All Gemini models failed');
}

export async function probeGeminiLive(): Promise<{ ok: boolean; model?: string; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) return { ok: false, detail: 'No Gemini API key configured' };
  try {
    const res = await generateGeminiJson<{ status: string }>({
      systemInstruction: 'Return JSON {"status":"ok"}.',
      parts: [{ text: 'ping' }],
      thinkingLevel: 'LOW',
      timeoutMs: 10000,
      useCache: false,
    });
    return {
      ok: res.data?.status === 'ok',
      model: res.modelUsed,
      detail: `Live (${res.modelUsed}, thinkingLevel=LOW)`,
    };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

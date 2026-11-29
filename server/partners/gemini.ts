import crypto from 'node:crypto';
import { getServerConfig } from '../env.ts';
import { openSafeCache } from '../safe-cache.ts';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Models that answered HTTP 400 to `thinkingLevel: MINIMAL` (e.g. gemini-3.8-flash). Later calls
 * send LOW to them right away instead of paying one rejected roundtrip every time.
 */
const modelsWithoutMinimalThinking = new Set<string>();

/**
 * Multimodal Gemini 3/4 JSON client:
 * - Uses `thinkingConfig: { thinkingLevel }` (NEVER `thinkingBudget`, NEVER Gemini 2.5!)
 * - Supports `mediaResolution` with targeted fallback that preserves `thinkingConfig`
 * - Retries transient Wi-Fi connect/503 errors quickly without starving fallback models
 * - Incremental SHA-256 disk cache over the full request in `.cache/gemini/` (symlink-safe,
 *   owner-only file modes, capped at 300 entries)
 */
export async function generateGeminiJson<T>(params: {
  systemInstruction: string;
  parts: GeminiInlinePart[];
  thinkingLevel?: ThinkingLevel;
  mediaResolution?: MediaResolution;
  responseJsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  useCache?: boolean;
  /** Overrides the configured model order (e.g. a small model for speech-to-text). */
  models?: string[];
  /**
   * Tries per model before the next one (default 2). Live calls use 1: an answer that comes
   * after the person moved on is worth nothing, the next model is the better retry.
   */
  attemptsPerModel?: number;
}): Promise<{ data: T; modelUsed: string; cached?: boolean }> {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const requestedThinkingLevel: ThinkingLevel = params.thinkingLevel ?? 'LOW';
  const mediaResolution = params.mediaResolution;
  const cacheEnabled = params.useCache !== false;
  const cache = cacheEnabled
    ? openSafeCache('gemini', { entryPattern: /^[0-9a-f]{32}\.json$/, maxEntries: 300 })
    : null;

  // The key covers every byte that reaches the model (full inline media, schema, part
  // boundaries), so two different photos/recordings can never share a cached answer.
  const hasher = crypto
    .createHash('sha256')
    .update('v2|')
    .update(params.systemInstruction)
    .update(`|t:${requestedThinkingLevel}|m:${mediaResolution ?? 'DEFAULT'}|`)
    // Only calls with their own model list get it in the key, so existing cache entries stay valid.
    .update(params.models?.length ? `models:${params.models.join(',')}|` : '')
    .update(JSON.stringify(params.responseJsonSchema ?? null));
  for (const part of params.parts) {
    if ('text' in part) {
      hasher.update(`|text:${part.text.length}:`).update(part.text);
    } else {
      const d = part.inlineData.data;
      hasher.update(`|inline:${part.inlineData.mimeType}:${d.length}:`).update(d);
    }
  }
  const cacheFileName = `${hasher.digest('hex').slice(0, 32)}.json`;

  const cachedRaw = cache?.read(cacheFileName);
  if (cachedRaw) {
    try {
      const cached = JSON.parse(cachedRaw.toString('utf8')) as {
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

  for (const model of params.models?.length ? params.models : cfg.geminiModels) {
    if (/2\.5/i.test(model)) continue; // Hard rule: never use Gemini 2.5
    const thinkingLevel: ThinkingLevel =
      requestedThinkingLevel === 'MINIMAL' && modelsWithoutMinimalThinking.has(model)
        ? 'LOW'
        : requestedThinkingLevel;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const baseGenConfig: Record<string, unknown> = {
      temperature: 0.1,
      responseMimeType: 'application/json',
      ...(params.responseJsonSchema ? { responseJsonSchema: params.responseJsonSchema } : {}),
    };

    const attempts = Math.max(1, Math.min(2, params.attemptsPerModel ?? 2));
    for (let retry = 0; retry < attempts; retry++) {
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
            if (thinkingLevel === 'MINIMAL') modelsWithoutMinimalThinking.add(model);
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

        if (
          (res.status === 429 || res.status === 502 || res.status === 503) &&
          retry + 1 < attempts
        ) {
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
        cache?.write(cacheFileName, JSON.stringify({ data: parsed, modelUsed: model }));
        return { data: parsed, modelUsed: model };
      } catch (e) {
        lastErr = e instanceof Error ? e : new Error(String(e));
        if (retry + 1 < attempts) {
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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig } from '../env.ts';

export type GeminiInlinePart =
  { text: string } | { inlineData: { mimeType: string; data: string } };

export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

function extractJsonPayload(raw: string): unknown {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(trimmed);
}

/**
 * Multimodal Gemini 3/4 JSON client:
 * - Uses `thinkingConfig: { thinkingLevel }` (NEVER `thinkingBudget`, NEVER Gemini 2.5!)
 * - Header `x-goog-api-key`
 * - Filters `thought: true` parts before JSON parsing
 * - SHA-256 disk cache in `.cache/gemini/` so repeated runs don't burn quota
 */
export async function generateGeminiJson<T>(params: {
  systemInstruction: string;
  parts: GeminiInlinePart[];
  thinkingLevel?: ThinkingLevel;
  responseJsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  useCache?: boolean;
}): Promise<{ data: T; modelUsed: string; cached?: boolean }> {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const thinkingLevel = params.thinkingLevel ?? 'LOW';
  const cacheEnabled = params.useCache !== false;
  const cacheDir = path.join(process.cwd(), '.cache', 'gemini');
  const hash = crypto
    .createHash('sha256')
    .update(params.systemInstruction)
    .update(thinkingLevel)
    .update(JSON.stringify(params.parts))
    .digest('hex')
    .slice(0, 32);
  const cacheFile = path.join(cacheDir, `${hash}.json`);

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

  let lastErr: Error | null = null;
  for (const model of cfg.geminiModels) {
    if (/2\.5/i.test(model)) continue; // Hard rule: never use Gemini 2.5

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const baseGenConfig: Record<string, unknown> = {
      temperature: 0.1,
      responseMimeType: 'application/json',
      ...(params.responseJsonSchema ? { responseJsonSchema: params.responseJsonSchema } : {}),
    };

    try {
      let res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.geminiKey,
        },
        signal: AbortSignal.timeout(params.timeoutMs ?? 28000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: params.systemInstruction }] },
          contents: [{ role: 'user', parts: params.parts }],
          generationConfig: {
            ...baseGenConfig,
            thinkingConfig: { thinkingLevel },
          },
        }),
      });

      // Fallback without thinkingConfig if a fallback alias doesn't accept thinkingLevel
      if (res.status === 400) {
        const errBody = await res.text().catch(() => '');
        if (/thinking/i.test(errBody)) {
          res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': cfg.geminiKey,
            },
            signal: AbortSignal.timeout(params.timeoutMs ?? 28000),
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: params.systemInstruction }] },
              contents: [{ role: 'user', parts: params.parts }],
              generationConfig: baseGenConfig,
            }),
          });
        } else {
          lastErr = new Error(`Gemini ${model} HTTP 400: ${errBody.slice(0, 200)}`);
          continue;
        }
      }

      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 200);
        lastErr = new Error(`Gemini ${model} HTTP ${res.status}: ${body}`);
        continue;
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
        continue;
      }

      const parsed = extractJsonPayload(text) as T;
      if (cacheEnabled) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(cacheFile, JSON.stringify({ data: parsed, modelUsed: model }));
      }
      return { data: parsed, modelUsed: model };
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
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
      timeoutMs: 12000,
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

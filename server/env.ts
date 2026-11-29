import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';

dns.setDefaultResultOrder('ipv4first');

let loaded = false;

export function loadServerEnv(rootDir = process.cwd()): void {
  if (loaded) return;
  loaded = true;
  for (const name of ['.env.local', '.env']) {
    const full = path.join(rootDir, name);
    if (!fs.existsSync(full)) continue;
    for (const rawLine of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, '');
      if (val && !process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

export type ServerPartnerConfig = {
  forceMock: boolean;
  geminiKey: string | null;
  geminiModels: string[];
  /** Models for speech-to-text of live answers (small and fast; MINIMAL thinking). */
  geminiSttModels: string[];
  /** Models for the live camera scan (`video-scan`): fast ones only, one try each. */
  geminiLiveModels: string[];
  /** Who writes down live answers: 'gemini' (default) or 'gradium' (streaming, 3 parallel sessions per account). */
  liveSttEngine: 'gemini' | 'gradium';
  gradiumKey: string | null;
  gradiumVoiceId: string;
  tavilyKey: string | null;
  vonageKey: string | null;
  vonageSecret: string | null;
  smsRedirectTo: string | null;
  clickhouseUrl: string | null;
  clickhouseUser: string;
  clickhousePassword: string | null;
  clickhouseDatabase: string;
};

export function getServerConfig(rootDir = process.cwd()): ServerPartnerConfig {
  loadServerEnv(rootDir);
  const forceMock = process.env.DEMO_FORCE_MOCK === '1' || process.env.DEMO_FORCE_MOCK === 'true';

  const geminiRaw =
    process.env.HACKATHON_GEMINI_API_KEY?.trim() ||
    process.env.APHAN_GEMINI_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    null;

  const primaryModel = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
  const models = Array.from(
    new Set([primaryModel, 'gemini-flash-latest', 'gemini-flash-lite-latest']),
  );

  return {
    forceMock,
    geminiKey: forceMock ? null : geminiRaw,
    geminiModels: models,
    // Only fast models: a live answer after 20 s (measured with the default model as fallback)
    // is worth nothing, the camera has moved on.
    geminiLiveModels: Array.from(
      new Set([
        process.env.GEMINI_LIVE_MODEL?.trim() || 'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
      ]),
    ),
    geminiSttModels: Array.from(
      new Set([
        process.env.GEMINI_STT_MODEL?.trim() || 'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        ...models,
      ]),
    ),
    liveSttEngine:
      process.env.LIVE_STT_ENGINE?.trim().toLowerCase() === 'gradium' ? 'gradium' : 'gemini',
    gradiumKey: forceMock ? null : process.env.GRADIUM_API_KEY?.trim() || null,
    gradiumVoiceId: process.env.GRADIUM_VOICE_ID?.trim() || '3ZKKapPOvuWFcw9f',
    tavilyKey: forceMock ? null : process.env.TAVILY_API_KEY?.trim() || null,
    vonageKey: forceMock ? null : process.env.VONAGE_API_KEY?.trim() || null,
    vonageSecret: forceMock ? null : process.env.VONAGE_API_SECRET?.trim() || null,
    smsRedirectTo: process.env.SMS_REDIRECT_TO?.trim() || null,
    clickhouseUrl: forceMock ? null : process.env.CLICKHOUSE_URL?.trim() || null,
    clickhouseUser: process.env.CLICKHOUSE_USER?.trim() || 'default',
    clickhousePassword: forceMock ? null : process.env.CLICKHOUSE_PASSWORD?.trim() || null,
    clickhouseDatabase: process.env.CLICKHOUSE_DATABASE?.trim() || 'default',
  };
}

import { probeClickHouseLive } from '../server/partners/clickhouse.ts';
import { probeGeminiLive } from '../server/partners/gemini.ts';
import { probeGradiumLive } from '../server/partners/gradium.ts';
import { lookupNormViaTavily } from '../server/partners/tavily.ts';
import { probeVonageLive } from '../server/partners/vonage.ts';

console.log('=== APHAN Reonic — Live Partner Connectivity Check ===');

const [gemini, gradium, tavilyNorm, clickhouse, vonage] = await Promise.all([
  probeGeminiLive(),
  probeGradiumLive(),
  lookupNormViaTavily('asbestos'),
  probeClickHouseLive(),
  probeVonageLive(),
]);

const results = [
  { name: '1. Google DeepMind Gemini', ok: gemini.ok, detail: gemini.detail },
  { name: '2. Gradium Voice AI', ok: gradium.ok, detail: gradium.detail },
  {
    name: '3. Tavily Norm Search',
    ok: tavilyNorm.source === 'tavily-live',
    detail:
      tavilyNorm.source === 'tavily-live'
        ? `Live (${tavilyNorm.url})`
        : 'Curated fallback (no key or offline)',
  },
  { name: '4. ClickHouse Cloud', ok: clickhouse.ok, detail: clickhouse.detail },
  { name: '5. Vonage (SMS + 2FA)', ok: vonage.ok, detail: vonage.detail },
];

let liveCount = 0;
for (const r of results) {
  if (r.ok) liveCount++;
  console.log(`${r.ok ? '[LIVE]' : '[DEMO]'} ${r.name} -> ${r.detail}`);
}
console.log(
  `\nSummary: ${liveCount}/5 API partners live (+ Aikido Security via GitHub = ${liveCount + 1} partners total, min. 4 required).`,
);

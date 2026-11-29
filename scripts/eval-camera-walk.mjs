#!/usr/bin/env node
/**
 * Guided camera walk eval: opens the app in a phone view, starts the Testkamera with one test
 * file and prints which walk steps the camera captured by itself after N seconds, how often the
 * step pill changed, and how fast `/api/live-frame` answered. Real Gemini calls, nothing mocked.
 *
 *   node scripts/eval-camera-walk.mjs --media "Keller Rundgang" --seconds 60
 *   node scripts/eval-camera-walk.mjs --url http://127.0.0.1:5351 --media "Typenschild nah" --mode photo --seconds 12
 *   node scripts/eval-camera-walk.mjs --media "Dach Rundgang" --reopen   (second camera session, same visit)
 *   node scripts/eval-camera-walk.mjs --media "Dach Rundgang" --case TC-05   (roof steps still open)
 *   node scripts/eval-camera-walk.mjs --media "Keller Rundgang" --screenshot /tmp/kamera   (PNG at the end)
 *
 * Options: --url (default http://127.0.0.1:5190), --visit (default "Herr Weber"), --case (test
 * visit to load first, e.g. "TC-05" with roof and Aufstellort still open), --media (title in
 * the Testkamera list), --kind video|photo (which file when titles repeat), --mode video|photo
 * (camera mode, default video), --seconds (default 60), --headed,
 * --json (machine readable summary on the last line), --reopen (close and open the camera once
 * more after the run and report which steps start as done), --hide-at <s> (hide the tab for 10 s
 * at that second and count live requests meanwhile).
 *
 * Needs Google Chrome (the test videos are H.264) and the `playwright` package. Without it in
 * node_modules: `npm i --prefix ~/.cache/aphan-eval-tools playwright@1.56.1` once; the script
 * looks there too.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const next = argv[i + 1];
  return next === undefined || next.startsWith('--') ? true : next;
}

const url = String(opt('url', 'http://127.0.0.1:5190'));
const visit = String(opt('visit', 'Herr Weber'));
const media = String(opt('media', 'Keller Rundgang'));
const mode = String(opt('mode', 'video'));
const seconds = Number(opt('seconds', 60));
const headed = Boolean(opt('headed', false));
const asJson = Boolean(opt('json', false));
const reopen = Boolean(opt('reopen', false));
const hideAt = opt('hide-at', null);
// --case "TC-05": load that test visit first (Demo-Tests, "Testbesuch laden"), e.g. one where
// the roof and the Aufstellort have no photo yet.
const testCase = opt('case', null);
// The Testkamera has a video and a photo with the same title ("Zu dunkel"): --kind picks one.
const kind = String(opt('kind', 'any'));
const card = () => {
  let cards = page.locator('.ap-demo-photo-card', { hasText: media });
  if (kind !== 'any') {
    cards = cards.filter({
      has: page.locator('.ap-demo-photo-chip', { hasText: kind === 'photo' ? 'Foto' : 'Video' }),
    });
  }
  return cards.first();
};

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const places = [
    'playwright',
    path.join(os.homedir(), '.cache/aphan-eval-tools/node_modules/playwright'),
  ];
  for (const place of places) {
    try {
      return require(place);
    } catch {
      // next place
    }
  }
  console.error(
    'playwright fehlt: npm i --prefix ~/.cache/aphan-eval-tools playwright@1.56.1 (einmalig)',
  );
  process.exit(2);
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: 'chrome', headless: !headed });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();

const t0 = { value: 0 };
const since = () => (t0.value ? (Date.now() - t0.value) / 1000 : 0);

// Every live request with its round trip as the browser saw it.
const requests = [];
const pending = new Map();
page.on('request', (req) => {
  if (req.url().endsWith('/api/live-frame')) {
    let body = {};
    try {
      body = JSON.parse(req.postData() ?? '{}');
    } catch {
      // ignore
    }
    pending.set(req, {
      at: since(),
      started: Date.now(),
      mode: body.mode,
      focus: body.focusItemId,
    });
  }
});
page.on('response', async (res) => {
  const req = res.request();
  const entry = pending.get(req);
  if (!entry) return;
  pending.delete(req);
  let json = {};
  try {
    json = await res.json();
  } catch {
    // ignore
  }
  requests.push({
    ...entry,
    ms: Date.now() - entry.started,
    // An error answer (HTTP 500 after a model timeout) is a failed check for the camera too.
    ...(res.ok() ? {} : { failed: true }),
    serverMs: json.latencyMs,
    model: json.modelUsed,
    verdict: json.verdict,
    matched: json.matchedItemId,
  });
});
page.on('requestfailed', (req) => {
  const entry = pending.get(req);
  if (!entry) return;
  pending.delete(req);
  requests.push({ ...entry, ms: Date.now() - entry.started, failed: true });
});

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.getByRole('button', { name: 'Handy', exact: true }).click();
await page.getByText(visit, { exact: false }).first().click();
if (testCase) {
  await page.locator('details.ap-demo-menu summary').click();
  await page
    .locator('.ap-demo-menu-pop button', { hasText: String(testCase) })
    .first()
    .click();
  // The visit is loaded once the case buttons are usable again.
  await page.waitForTimeout(500);
  await page.waitForFunction(
    () => ![...document.querySelectorAll('.ap-demo-menu-pop button')].some((b) => b.disabled),
    null,
    { timeout: 180_000 },
  );
}
await page.locator('details.ap-demo-menu summary').click();
await page.getByRole('button', { name: 'Testkamera', exact: true }).click();
await card().click();
await page.locator('.apc-shell').waitFor({ timeout: 15_000 });
if (mode === 'video') await page.getByRole('tab', { name: 'Video' }).click();
t0.value = Date.now();

/** One snapshot of what the person sees. */
async function snapshot() {
  return page.evaluate(() => {
    const shell = document.querySelector('.apc-shell');
    const pill = document.querySelector('.apc-point-chip');
    const caption = document.querySelector('.apc-caption');
    const lines = caption ? [...caption.querySelectorAll(':scope > span')] : [];
    const review = document.querySelector('.apc-review-card');
    return {
      open: Boolean(shell),
      pill: pill?.getAttribute('aria-label') ?? '',
      line: lines.map((l) => l.textContent).join(' ') || '',
      quality: document.querySelector('.apc-quality')?.textContent ?? '',
      chips: [...document.querySelectorAll('.apc-caption .apc-chip')].map((c) => ({
        name: c.querySelector('span')?.textContent ?? '',
        ok: c.classList.contains('is-ok'),
      })),
      review: review ? review.textContent : '',
      done: shell?.getAttribute('data-done-steps') ?? null,
      steps: shell?.getAttribute('data-steps') ?? null,
      thumbs: Number(document.querySelector('.apc-thumb span')?.textContent ?? 0),
    };
  });
}

const timeline = [];
let last = null;
let hidden = null;
const deadline = Date.now() + seconds * 1000;
while (Date.now() < deadline) {
  if (hideAt !== null && !hidden && since() >= Number(hideAt)) {
    hidden = { from: since(), before: requests.length + pending.size };
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  if (hidden && !hidden.to && since() >= hidden.from + 10) {
    // Requests already in flight when the tab hid are not counted.
    hidden.to = since();
    hidden.during = requests.filter((r) => r.at > hidden.from + 0.2 && r.at < hidden.to).length;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  const snap = await snapshot();
  if (!snap.open) break;
  const keyOf = (x) =>
    JSON.stringify(x && [x.pill, x.line, x.quality, x.done, x.thumbs, x.review, x.chips]);
  if (keyOf(snap) !== keyOf(last)) {
    timeline.push({ t: Number(since().toFixed(1)), ...snap });
  }
  last = snap;
  await page.waitForTimeout(200);
}

// Captures: from the machine-readable list when the camera has it, else from the status line.
const captures = [];
const seenDone = new Set();
for (const e of timeline) {
  for (const step of (e.done ?? '').split('|').filter(Boolean)) {
    if (!seenDone.has(step)) {
      seenDone.add(step);
      captures.push({ t: e.t, step });
    }
  }
}
// Start state: the first snapshot in which the camera listed its steps.
const initialDone = (timeline.find((e) => e.steps)?.done ?? '').split('|').filter(Boolean);
const newCaptures = captures.filter((c) => !initialDone.includes(c.step));
const pillChanges = timeline.filter((e, i) => i > 0 && e.pill !== timeline[i - 1].pill);

// --screenshot <dir>: the camera at the end of the run, and with the step list open.
const shotDir = opt('screenshot', null);
if (shotDir && (await page.locator('.apc-shell').count())) {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(String(shotDir), { recursive: true });
  const base = path.join(String(shotDir), `${media.replace(/\W+/g, '-').toLowerCase()}-${mode}`);
  await page.locator('.apc-shell').screenshot({ path: `${base}.png` });
  const pill = page.locator('.apc-point-chip');
  if (await pill.isEnabled()) {
    await pill.click();
    await page.waitForTimeout(400);
    await page.locator('.apc-shell').screenshot({ path: `${base}-liste.png` });
    await pill.click();
  }
  console.log(`Screenshots: ${base}.png, ${base}-liste.png`);
}

let reopened = null;
if (reopen) {
  await page.getByRole('button', { name: 'Kamera schließen' }).click();
  await page.waitForTimeout(800);
  await page.locator('details.ap-demo-menu summary').click();
  await page.getByRole('button', { name: 'Testkamera', exact: true }).click();
  await card().click();
  await page.locator('.apc-shell').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
  reopened = await snapshot();
}

// Live scan (the loop) and photo check (shutter, or the confirmation of a found walk step).
const isPhotoCheck = (r) => r.mode === 'photo-verify' || r.mode === 'walk-confirm';
const answered = requests.filter((r) => !r.failed && !isPhotoCheck(r));
const verifies = requests.filter((r) => !r.failed && isPhotoCheck(r));
const sorted = (xs) => [...xs].sort((a, b) => a - b);
const pct = (xs, p) =>
  xs.length ? sorted(xs)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null;
const ms = answered.map((r) => r.ms);

const summary = {
  url,
  visit,
  media,
  mode,
  seconds,
  steps: timeline.at(-1)?.steps?.split('|').filter(Boolean) ?? null,
  startDone: initialDone,
  captured: newCaptures,
  pillChanges: pillChanges.map((e) => ({ t: e.t, pill: e.pill })),
  lastLine: timeline.at(-1)?.line ?? '',
  lastQuality: timeline.at(-1)?.quality ?? '',
  lastChips: timeline.at(-1)?.chips ?? [],
  firstChipOkAt: timeline.find((e) => e.chips.some((c) => c.ok))?.t ?? null,
  allChipsOkAt: timeline.find((e) => e.chips.length && e.chips.every((c) => c.ok))?.t ?? null,
  verify: {
    requests: verifies.length,
    medianMs: pct(
      verifies.map((r) => r.ms),
      0.5,
    ),
    passed: verifies.filter((r) => r.verdict === 'check').length,
  },
  live: {
    requests: requests.length - verifies.length,
    failed: requests.filter((r) => r.failed).length,
    medianMs: pct(ms, 0.5),
    p90Ms: pct(ms, 0.9),
    models: [...new Set(answered.map((r) => r.model).filter(Boolean))],
  },
  hidden,
  reopened: reopened && { pill: reopened.pill, done: reopened.done },
};

if (!asJson) {
  console.log(`\n${media} · ${mode} · ${seconds} s · ${visit} · ${url}`);
  if (summary.steps) console.log(`Schritte: ${summary.steps.join(', ')}`);
  if (initialDone.length) console.log(`Schon erledigt beim Start: ${initialDone.join(', ')}`);
  console.log(
    newCaptures.length
      ? `Erfasst: ${newCaptures.map((c) => `${c.step} @${c.t}s`).join(', ')}`
      : 'Erfasst: nichts',
  );
  console.log(
    `Pill-Wechsel: ${pillChanges.length}${pillChanges.length ? ` (${pillChanges.map((c) => `${c.t}s ${c.pill}`).join(' | ')})` : ''}`,
  );
  console.log(
    `Statuszeile zuletzt: ${summary.lastLine || '(leer)'}${summary.lastQuality ? ` · Hinweis im Sucher: ${summary.lastQuality}` : ''}`,
  );
  if (mode === 'photo') {
    console.log(
      `Chips: erster ✓ @${summary.firstChipOkAt ?? '-'}s, alle ✓ @${summary.allChipsOkAt ?? '-'}s (${summary.lastChips.map((c) => `${c.ok ? '✓' : '·'}${c.name}`).join(' ')})`,
    );
  }
  console.log(
    `Live: ${summary.live.requests} Anfragen, ${summary.live.failed} fehlgeschlagen, Median ${summary.live.medianMs} ms, p90 ${summary.live.p90Ms} ms, Modelle ${summary.live.models.join(', ') || '-'}`,
  );
  if (verifies.length) {
    console.log(
      `Fotoprüfung (Bestätigung/Auslöser): ${verifies.length}, davon bestanden ${summary.verify.passed}, Median ${summary.verify.medianMs} ms`,
    );
  }
  if (hidden)
    console.log(
      `Tab versteckt ${hidden.from.toFixed(1)}..${hidden.to?.toFixed(1)} s: ${hidden.during} Anfragen`,
    );
  if (reopened)
    console.log(`Wieder geöffnet: ${reopened.pill} · erledigt: ${reopened.done ?? '-'}`);
}
if (opt('requests', false)) {
  for (const r of requests) {
    console.log(
      `  ${isPhotoCheck(r) ? 'foto' : 'scan'} @${r.at.toFixed(1)}s ${r.ms}ms ${r.verdict ?? (r.failed ? 'failed' : '-')} ${r.matched ?? '-'} (Ziel ${r.focus ?? '-'})`,
    );
  }
}
if (asJson || opt('timeline', false)) {
  if (opt('timeline', false))
    for (const e of timeline) console.log(e.t, e.pill, '|', e.line, '|', e.quality);
  if (asJson) console.log(JSON.stringify(summary));
}

await browser.close();

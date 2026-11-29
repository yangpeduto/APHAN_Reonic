import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import { openTestSession } from './test-auth.ts';
import {
  OPEN_HAK_HINT,
  componentNameFromLabel,
  normalizeLiveFrameAnswer,
  tidyHint,
  rotationFromUprightChoice,
  turnFromChoice,
  validateLiveFrameBody,
  type LiveFrameTarget,
} from '../../server/live-frame-check.ts';
import { InputError } from '../../server/security.ts';
import {
  assessRgbaPixels,
  largestInnerHotspotRatio,
  type PhotoQualityReport,
} from '../../src/components/photoQuality.ts';
import { evaluateCapturedPhotoDecision } from '../../src/components/ui-brainstorming/liveFrameCheck.ts';

const TARGETS: LiveFrameTarget[] = [
  { id: 'hak-photo', label: 'Hausanschlusskasten' },
  { id: 'meter-cabinet', label: 'Zählerschrank' },
  { id: 'nameplate', label: 'Typenschild' },
];

const IMAGE = Buffer.alloc(96, 7).toString('base64');

test('live frame: a checklist point the model invents never becomes a match', () => {
  const out = normalizeLiveFrameAnswer(
    {
      component: 'Sicherungskasten',
      matchedItemId: 'fuse-box-999',
      fullyVisible: true,
      legible: true,
      verdict: 'check',
      hint: '',
    },
    TARGETS,
  );
  assert.equal(out.verdict, 'none');
  assert.equal(out.matchedItemId, null);
});

test('live frame: "check" needs the model to confirm full visibility and legibility', () => {
  const answer = {
    component: 'Zählerschrank',
    matchedItemId: 'meter-cabinet',
    verdict: 'check',
    hint: '',
  };

  const cutOff = normalizeLiveFrameAnswer(
    { ...answer, fullyVisible: false, legible: true },
    TARGETS,
  );
  assert.equal(cutOff.verdict, 'retry');
  assert.equal(cutOff.matchedItemId, 'meter-cabinet');
  assert.ok(cutOff.hint.length > 0, 'a retry always tells the person what to do');

  const unreadable = normalizeLiveFrameAnswer(
    { ...answer, fullyVisible: true, legible: false },
    TARGETS,
  );
  assert.equal(unreadable.verdict, 'retry');

  // Missing flags (truncated answer) are not a pass either.
  assert.equal(normalizeLiveFrameAnswer(answer, TARGETS).verdict, 'retry');

  const good = normalizeLiveFrameAnswer({ ...answer, fullyVisible: true, legible: true }, TARGETS);
  assert.equal(good.verdict, 'check');
  assert.equal(good.matchedItemId, 'meter-cabinet');
});

test('live frame: a sealed service connection box never gets an instruction to open it', () => {
  const out = normalizeLiveFrameAnswer(
    {
      component: 'Hausanschlusskasten',
      matchedItemId: 'hak-photo',
      fullyVisible: true,
      legible: false,
      verdict: 'retry',
      hint: 'Deckel öffnen und Sicherungen zeigen',
    },
    TARGETS,
  );
  assert.equal(out.verdict, 'retry');
  assert.doesNotMatch(out.hint, /öffne/i);
  assert.match(out.hint, /geschlossen/i);

  // The same wording stays allowed for a meter cabinet, where the door has to be open.
  const cabinet = normalizeLiveFrameAnswer(
    {
      component: 'Zählerschrank',
      matchedItemId: 'meter-cabinet',
      fullyVisible: true,
      legible: false,
      verdict: 'retry',
      hint: 'Tür öffnen, Sicherungen zeigen',
    },
    TARGETS,
  );
  assert.equal(cabinet.hint, 'Tür öffnen, Sicherungen zeigen');
});

test('live frame: request validation rejects unusable frames and target lists', () => {
  const ok = validateLiveFrameBody({
    imageBase64: IMAGE,
    mimeType: 'image/jpeg; charset=binary',
    targets: [...TARGETS, { id: 'nameplate', label: 'Typenschild (doppelt)' }],
  });
  assert.equal(ok.mimeType, 'image/jpeg');
  assert.equal(ok.targets.length, 3, 'duplicate ids are sent to the model only once');

  assert.throws(() => validateLiveFrameBody({ targets: TARGETS }), InputError);
  assert.throws(
    () => validateLiveFrameBody({ imageBase64: `${IMAGE.slice(0, 90)}<svg>`, targets: TARGETS }),
    InputError,
  );
  assert.throws(
    () =>
      validateLiveFrameBody({ imageBase64: IMAGE, mimeType: 'image/svg+xml', targets: TARGETS }),
    InputError,
  );
  assert.throws(() => validateLiveFrameBody({ imageBase64: IMAGE, targets: [] }), InputError);
  assert.throws(
    () =>
      validateLiveFrameBody({
        imageBase64: IMAGE,
        targets: Array.from({ length: 41 }, (_, i) => ({ id: `t${i}`, label: 'Punkt' })),
      }),
    InputError,
  );
});

test('POST /api/live-frame without a Gemini key reports "unavailable" instead of a simulated check', async () => {
  const prevMock = process.env.DEMO_FORCE_MOCK;
  process.env.DEMO_FORCE_MOCK = '1';
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const { cookie } = await openTestSession(server, port);

    const res = await fetch(`http://127.0.0.1:${port}/api/live-frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ imageBase64: IMAGE, mimeType: 'image/jpeg', targets: TARGETS }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      mode: string;
      verdict: string;
      matchedItemId: string | null;
    };
    assert.equal(body.mode, 'unavailable');
    assert.equal(body.verdict, 'none');
    assert.equal(body.matchedItemId, null);

    const bad = await fetch(`http://127.0.0.1:${port}/api/live-frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ imageBase64: IMAGE, targets: [] }),
    });
    assert.equal(bad.status, 400);
  } finally {
    if (prevMock === undefined) delete process.env.DEMO_FORCE_MOCK;
    else process.env.DEMO_FORCE_MOCK = prevMock;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('live frame photo-verify: enforces sharpEnough, infoSufficient, rejectReasons and focusItemId match', () => {
  const validated = validateLiveFrameBody({
    imageBase64: IMAGE,
    mimeType: 'image/jpeg',
    targets: TARGETS,
    mode: 'photo-verify',
    focusItemId: 'meter-cabinet',
  });
  assert.equal(validated.mode, 'photo-verify');
  assert.equal(validated.focusItemId, 'meter-cabinet');

  // Wrong subject photographed for meter-cabinet -> rejected with wrong_subject
  const wrongSubject = normalizeLiveFrameAnswer(
    {
      component: 'Hausanschlusskasten',
      matchedItemId: 'hak-photo',
      sharpEnough: true,
      fullyVisible: true,
      legible: true,
      infoSufficient: true,
      rejectReasons: [],
      verdict: 'check',
      hint: '',
    },
    TARGETS,
    { mode: 'photo-verify', focusItemId: 'meter-cabinet' },
  );
  assert.equal(wrongSubject.verdict, 'retry');
  assert.equal(wrongSubject.infoSufficient, false);
  assert.ok(wrongSubject.rejectReasons.includes('wrong_subject'));
  assert.match(wrongSubject.hint, /Hausanschlusskasten.*Zählerschrank/i);

  // Blurry photo -> rejected even if model tried to say "check"
  const blurry = normalizeLiveFrameAnswer(
    {
      component: 'Zählerschrank',
      matchedItemId: 'meter-cabinet',
      sharpEnough: false,
      fullyVisible: true,
      legible: true,
      infoSufficient: true,
      rejectReasons: ['blurry'],
      verdict: 'check',
      hint: '',
    },
    TARGETS,
    { mode: 'photo-verify', focusItemId: 'meter-cabinet' },
  );
  assert.equal(blurry.verdict, 'retry');
  assert.equal(blurry.sharpEnough, false);
  assert.ok(blurry.rejectReasons.includes('blurry'));

  // Sharp, complete & matching target -> check!
  const accepted = normalizeLiveFrameAnswer(
    {
      component: 'Offener Zählerschrank mit SLS',
      matchedItemId: 'meter-cabinet',
      sharpEnough: true,
      fullyVisible: true,
      legible: true,
      infoSufficient: true,
      rejectReasons: [],
      verdict: 'check',
      hint: '',
    },
    TARGETS,
    { mode: 'photo-verify', focusItemId: 'meter-cabinet' },
  );
  assert.equal(accepted.verdict, 'check');
  assert.equal(accepted.sharpEnough, true);
  assert.equal(accepted.infoSufficient, true);
  assert.deepEqual(accepted.rejectReasons, []);
});

test('e-scooter photo decision returns green pass or red reject with clear German reason', () => {
  const goodLocal: PhotoQualityReport = {
    status: 'good',
    issues: [],
    summary: 'Technisch gut lesbar',
    guidance: 'OK',
    metrics: { width: 1280, height: 960, brightness: 130, sharpness: 240, glareRatio: 0.01 },
  };
  const blurryLocal: PhotoQualityReport = {
    status: 'warn',
    issues: ['blurry'],
    summary: 'Unscharf / verwackelt',
    guidance: 'Handy ruhig halten.',
    metrics: { width: 1280, height: 960, brightness: 120, sharpness: 30, glareRatio: 0.01 },
  };

  // 1. Local blur -> instant red reject
  const localReject = evaluateCapturedPhotoDecision({
    slotLabel: 'Zählerschrank',
    localReport: blurryLocal,
    liveResult: null,
    isOffline: false,
  });
  assert.equal(localReject.status, 'reject');
  // Same shape as the online check: reason in the title, short instruction below.
  assert.equal(localReject.headline, 'Passt nicht · Unscharf');
  assert.equal(localReject.detail, 'Handy ruhig halten.');

  // 2. Online AI check pass -> green pass
  const aiPass = evaluateCapturedPhotoDecision({
    slotLabel: 'Zählerschrank',
    localReport: goodLocal,
    liveResult: {
      mode: 'live-gemini',
      verdict: 'check',
      matchedItemId: 'meter-cabinet',
      component: 'Zählerschrank offen',
      hint: '',
      sharpEnough: true,
      infoSufficient: true,
      rejectReasons: [],
      latencyMs: 1200,
    },
    isOffline: false,
  });
  assert.equal(aiPass.status, 'pass');
  assert.equal(aiPass.source, 'live-ai');

  // 3. Online AI check says cut off / wrong subject -> red reject with reason
  const aiReject = evaluateCapturedPhotoDecision({
    slotLabel: 'Zählerschrank',
    localReport: goodLocal,
    liveResult: {
      mode: 'live-gemini',
      verdict: 'retry',
      matchedItemId: 'meter-cabinet',
      component: 'Zählerschrank teilweise',
      hint: 'Unteren Anschlussraum komplett mitzeigen',
      sharpEnough: true,
      infoSufficient: false,
      rejectReasons: ['cropped'],
      latencyMs: 1300,
    },
    isOffline: false,
  });
  assert.equal(aiReject.status, 'reject');
  assert.match(aiReject.headline, /Abgeschnitten/i);
  assert.match(aiReject.detail, /Anschlussraum/i);

  // 4. Offline sharp -> honest offline pass
  const offlinePass = evaluateCapturedPhotoDecision({
    slotLabel: 'Zählerschrank',
    localReport: goodLocal,
    liveResult: null,
    isOffline: true,
  });
  assert.equal(offlinePass.status, 'pass');
  assert.equal(offlinePass.source, 'offline-local');

  // 5. Online when AI check fails/unavailable MUST reject (never silently pass wrong subject!)
  const onlineUnavailable = evaluateCapturedPhotoDecision({
    slotLabel: 'Hausanschlusskasten',
    localReport: goodLocal,
    liveResult: null,
    isOffline: false,
    liveError: 'HTTP 500',
  });
  assert.equal(onlineUnavailable.status, 'reject');
  assert.ok(onlineUnavailable.reasons.includes('ai_unavailable'));
});

test('live frame hints: name the component, stay short, no dashes, no technical words', () => {
  assert.equal(componentNameFromLabel('Foto vom Hausanschlusskasten (HAK)'), 'Hausanschlusskasten');
  assert.equal(componentNameFromLabel('Fotos vom Zählerschrank'), 'Zählerschrank');
  assert.equal(componentNameFromLabel('Fotos der bestehenden Heizungsanlage'), 'Heizungsanlage');
  assert.equal(
    componentNameFromLabel('Fotos des geplanten Außen-Aufstellorts'),
    'Außen-Aufstellort',
  );
  assert.equal(componentNameFromLabel('Zählerschrank'), 'Zählerschrank');

  // Real schema labels as the camera sends them.
  const schemaTargets: LiveFrameTarget[] = [
    { id: 'hak', label: 'Foto vom Hausanschlusskasten (HAK)' },
    { id: 'meter', label: 'Fotos vom Zählerschrank' },
  ];
  const wrong = normalizeLiveFrameAnswer(
    {
      component: 'Zaehlerschrank offen',
      matchedItemId: 'meter',
      sharpEnough: true,
      fullyVisible: true,
      legible: true,
      infoSufficient: true,
      rejectReasons: [],
      verdict: 'check',
    },
    schemaTargets,
    { mode: 'photo-verify', focusItemId: 'hak' },
  );
  assert.equal(wrong.hint, 'Zählerschrank erkannt. Bitte Hausanschlusskasten fotografieren');
  assert.equal(wrong.component, 'Zählerschrank offen', 'umlauts restored in what the model saw');

  const nothing = normalizeLiveFrameAnswer(
    { component: 'Mülltonne', matchedItemId: 'none', verdict: 'none', hint: '' },
    schemaTargets,
    { mode: 'photo-verify', focusItemId: 'hak' },
  );
  assert.equal(nothing.hint, 'Hausanschlusskasten ist nicht zu sehen');

  for (const hint of [wrong.hint, nothing.hint]) {
    assert.ok(hint.length <= 70, hint);
    assert.doesNotMatch(hint, /[—–]|KI|HTTP|Infos/);
  }

  const offline = evaluateCapturedPhotoDecision({
    slotLabel: 'Zählerschrank',
    localReport: {
      status: 'good',
      issues: [],
      summary: 'Schärfe und Licht ok',
      guidance: '',
      metrics: { width: 1280, height: 960, brightness: 130, sharpness: 240, glareRatio: 0 },
    },
    liveResult: null,
    isOffline: false,
    liveError: 'HTTP 500',
  });
  assert.doesNotMatch(`${offline.headline} ${offline.detail}`, /KI|HTTP|500/);
});

function texturedFrame(
  w: number,
  h: number,
  white: (x: number, y: number) => boolean,
): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = white(x, y) ? 255 : (x + y) % 4 < 2 ? 70 : 150; // sharp texture, mid grey
      px[i] = px[i + 1] = px[i + 2] = v;
      px[i + 3] = 255;
    }
  }
  return px;
}

test('local check: a torch hotspot burning out the label is glare, sky at the edge is not', () => {
  const w = 320;
  const h = 180;
  // F-28 (runde 1): white ellipse over the HAK label, ~4.6 % of the photo, accepted by the AI.
  const hotspot = texturedFrame(w, h, (x, y) => ((x - 160) / 40) ** 2 + ((y - 85) / 26) ** 2 <= 1);
  assert.ok(largestInnerHotspotRatio(hotspot, w, h) >= 0.025);
  const report = assessRgbaPixels(hotspot, w, h, 1280, 720);
  assert.equal(report.status, 'warn');
  assert.ok(report.issues.includes('glare'));

  // Bright sky along the top edge (roof photos) and a small reflection stay fine.
  const sky = texturedFrame(w, h, (_x, y) => y < 16);
  assert.equal(largestInnerHotspotRatio(sky, w, h), 0);
  assert.ok(!assessRgbaPixels(sky, w, h, 1280, 720).issues.includes('glare'));
  const small = texturedFrame(w, h, (x, y) => ((x - 160) / 12) ** 2 + ((y - 90) / 10) ** 2 <= 1);
  assert.ok(!assessRgbaPixels(small, w, h, 1280, 720).issues.includes('glare'));
});

test('photo decision title stays short with the full checklist label', () => {
  const decision = evaluateCapturedPhotoDecision({
    slotLabel: 'Fotos des geplanten Außen-Aufstellorts',
    localReport: {
      status: 'good',
      issues: [],
      summary: 'Schärfe und Licht ok',
      guidance: '',
      metrics: { width: 1280, height: 960, brightness: 130, sharpness: 240, glareRatio: 0 },
    },
    liveResult: {
      mode: 'live-gemini',
      verdict: 'check',
      matchedItemId: 'photos_hp_location',
      component: 'Aufstellfläche an Hauswand',
      hint: '',
      latencyMs: 900,
    },
    isOffline: false,
  });
  assert.equal(decision.headline, 'Passt · Außen-Aufstellort');
  assert.ok(decision.headline.length <= 40);
});

test('photo-verify: a part of the requirement the model cannot see, or a turned photo, blocks a pass', () => {
  const t: LiveFrameTarget[] = [
    {
      id: 'hp',
      label: 'Fotos des geplanten Außen-Aufstellorts',
      requirement: 'Fläche und Hauswand',
    },
    { id: 'hak', label: 'Foto vom Hausanschlusskasten (HAK)' },
  ];
  const pass = {
    component: 'Aufstellfläche',
    matchedItemId: 'hp',
    sharpEnough: true,
    fullyVisible: true,
    legible: true,
    infoSufficient: true,
    rejectReasons: [],
    verdict: 'check',
    hint: '',
    textOrientation: 'none',
    upright: true,
  };
  const opts = { mode: 'photo-verify' as const, focusItemId: 'hp' };

  const ok = normalizeLiveFrameAnswer(
    {
      ...pass,
      elements: [
        { name: 'Aufstellfläche', visible: true },
        { name: 'Hauswand', visible: true },
      ],
    },
    t,
    opts,
  );
  assert.equal(ok.verdict, 'check');

  // The model says "check" but marks the wall as not visible (F-37 shape).
  const noWall = normalizeLiveFrameAnswer(
    {
      ...pass,
      elements: [
        { name: 'Aufstellfläche', visible: true },
        { name: 'Hauswand', visible: false },
      ],
    },
    t,
    opts,
  );
  assert.equal(noWall.verdict, 'retry');
  assert.deepEqual(noWall.rejectReasons, ['cropped']);
  assert.equal(noWall.hint, 'Nicht im Bild: Hauswand');

  // Writing upside down (F-40) or sideways (F-63): tilted, whatever the verdict.
  for (const textOrientation of ['upside_down', 'sideways']) {
    const turned = normalizeLiveFrameAnswer(
      { ...pass, matchedItemId: 'hak', textOrientation, elements: [] },
      t,
      { mode: 'photo-verify', focusItemId: 'hak' },
    );
    assert.equal(turned.verdict, 'retry');
    assert.ok(turned.rejectReasons.includes('tilted'));
  }

  // A "tilted" the model contradicts in its own fields (upright, writing normal) is dropped (F-77).
  const contradicted = normalizeLiveFrameAnswer(
    {
      ...pass,
      textOrientation: 'normal',
      rejectReasons: ['tilted'],
      verdict: 'retry',
      elements: [],
    },
    t,
    opts,
  );
  assert.ok(!contradicted.rejectReasons.includes('tilted'));

  // video-scan ignores these photo-only fields.
  const scan = normalizeLiveFrameAnswer(
    { ...pass, upright: false, elements: [{ name: 'Hauswand', visible: false }] },
    t,
  );
  assert.equal(scan.verdict, 'check');
});

test('open service connection box: a warning, never "wrong motif", never a pass', () => {
  const t: LiveFrameTarget[] = [{ id: 'hak', label: 'Foto vom Hausanschlusskasten (HAK)' }];
  for (const verdict of ['check', 'none', 'retry']) {
    const out = normalizeLiveFrameAnswer(
      {
        component: 'Offener Hausanschlusskasten',
        matchedItemId: verdict === 'none' ? 'none' : 'hak',
        sharpEnough: true,
        fullyVisible: true,
        legible: true,
        infoSufficient: true,
        rejectReasons: ['wrong_subject', 'open_hak'],
        verdict,
        hint: 'Deckel schließen',
        elements: [],
        textOrientation: 'normal',
        upright: true,
      },
      t,
      { mode: 'photo-verify', focusItemId: 'hak' },
    );
    assert.equal(out.verdict, 'retry');
    assert.equal(out.hint, OPEN_HAK_HINT);
    assert.equal(out.rejectReasons[0], 'open_hak');
  }
  const decision = evaluateCapturedPhotoDecision({
    slotLabel: 'Foto vom Hausanschlusskasten (HAK)',
    localReport: {
      status: 'good',
      issues: [],
      summary: '',
      guidance: '',
      metrics: { width: 1280, height: 960, brightness: 130, sharpness: 240, glareRatio: 0 },
    },
    liveResult: {
      mode: 'live-gemini',
      verdict: 'retry',
      matchedItemId: 'hak',
      component: 'Offener Hausanschlusskasten',
      hint: OPEN_HAK_HINT,
      rejectReasons: ['open_hak'],
      latencyMs: 900,
    },
    isOffline: false,
  });
  assert.equal(decision.headline, 'Achtung · Hausanschlusskasten offen');
  assert.equal(decision.detail, 'Nicht anfassen. Netzbetreiber informieren.');
});

test('hints: no "bitte", no "leider", no slash; the sealed sentence only without a concrete reason', () => {
  assert.equal(
    tidyHint('Sicherungswert auf dem Etikett ist leider abgerissen/unleserlich.'),
    'Sicherungswert auf dem Etikett ist abgerissen oder unleserlich.',
  );
  assert.equal(tidyHint('Bitte näher herangehen'), 'Näher herangehen');

  // F-42 runde 1: finger in front of the box got "Geschlossen lassen, ganz ins Bild nehmen".
  const finger = normalizeLiveFrameAnswer(
    {
      component: 'Hausanschlusskasten',
      matchedItemId: 'hak-photo',
      fullyVisible: true,
      legible: false,
      rejectReasons: ['obstructed'],
      verdict: 'retry',
      hint: '',
    },
    TARGETS,
  );
  assert.match(finger.hint, /Finger/);
});

test('photo-verify: a finger on the lens is named before what it hides (F-42 runde 2)', () => {
  const out = normalizeLiveFrameAnswer(
    {
      component: 'Hausanschlusskasten',
      matchedItemId: 'hak-photo',
      sharpEnough: true,
      fullyVisible: true,
      legible: false,
      infoSufficient: false,
      rejectReasons: ['obstructed'],
      verdict: 'retry',
      hint: '',
      elements: [{ name: 'Sicherungswert', visible: false }],
      textOrientation: 'normal',
      upright: true,
    },
    TARGETS,
    { mode: 'photo-verify', focusItemId: 'hak-photo' },
  );
  assert.equal(out.hint, 'Verdeckt: Finger oder Hindernis aus dem Bild');
});

test('photo-verify: the separate rotation question blocks a sideways photo the main check passed', () => {
  const answer = {
    component: 'Hausanschlusskasten',
    matchedItemId: 'hak-photo',
    sharpEnough: true,
    fullyVisible: true,
    legible: true,
    infoSufficient: true,
    rejectReasons: [],
    verdict: 'check',
    hint: '',
    elements: [],
    textOrientation: 'normal',
    upright: true,
  };
  const opts = { mode: 'photo-verify' as const, focusItemId: 'hak-photo' };
  // F-63: main check said "check" in 1 of 3 runs, the rotation question said "90" every time.
  const sideways = normalizeLiveFrameAnswer({ ...answer, rotationProbe: '90' }, TARGETS, opts);
  assert.equal(sideways.verdict, 'retry');
  assert.ok(sideways.rejectReasons.includes('tilted'));
  // No answer in time or "unklar": the main check decides.
  for (const rotationProbe of [null, 'unklar', '0']) {
    assert.equal(
      normalizeLiveFrameAnswer({ ...answer, rotationProbe }, TARGETS, opts).verdict,
      'check',
    );
  }
});

test('rotation question: the picked quarter turn maps back through the shuffled order', () => {
  const order = [180, 0, 270, 90] as const;
  assert.equal(turnFromChoice([...order], 'B'), 0, 'B shows the original: it is upright');
  assert.equal(turnFromChoice([...order], 'a'), 180);
  assert.equal(turnFromChoice([...order], 'D'), 90);
  assert.equal(turnFromChoice([...order], 'E'), null);
  assert.equal(turnFromChoice([...order], undefined), null);
});

test('video-scan: "also fulfilled" only lists requested points on a passed frame', () => {
  const targets: LiveFrameTarget[] = [
    { id: 'heating#0', label: 'Heizung · Heizraum', shot: 'heating_overview' },
    { id: 'heating#2', label: 'Heizung · Speicher', shot: 'heating_storage' },
    { id: 'roof#0', label: 'Dach · Dach Übersicht', shot: 'roof_overview' },
  ];
  const pass = {
    component: 'Heizraum mit Speicher',
    matchedItemId: 'heating#0',
    fullyVisible: true,
    legible: true,
    sharpEnough: true,
    infoSufficient: true,
    rejectReasons: [],
    verdict: 'check',
    hint: '',
  };
  const out = normalizeLiveFrameAnswer(
    { ...pass, alsoCheckedIds: ['heating#2', 'heating#0', 'invented#9', 'heating#2'] },
    targets,
    { mode: 'video-scan', focusItemId: 'roof#0' },
  );
  assert.equal(out.verdict, 'check');
  assert.deepEqual(out.alsoCheckedIds, ['heating#2']);
  const retry = normalizeLiveFrameAnswer(
    { ...pass, verdict: 'retry', rejectReasons: ['blurry'], alsoCheckedIds: ['heating#2'] },
    targets,
    { mode: 'video-scan' },
  );
  assert.equal(retry.alsoCheckedIds, undefined, 'a frame that does not pass captures nothing');
  const photo = normalizeLiveFrameAnswer({ ...pass, alsoCheckedIds: ['heating#2'] }, targets, {
    mode: 'photo-verify',
    focusItemId: 'heating#0',
  });
  assert.equal(photo.alsoCheckedIds, undefined, 'the photo check judges one point only');
});

test('live scan asks only fast models, a stale answer is never waited for', async () => {
  const { getServerConfig } = await import('../../server/env.ts');
  const cfg = getServerConfig();
  assert.ok(cfg.geminiLiveModels.length >= 1);
  for (const model of cfg.geminiLiveModels) assert.match(model, /flash-lite/);
  assert.ok(!cfg.geminiLiveModels.some((m) => /2\.5/.test(m)));
});

test('photo decision does not repeat the reason of the title in the hint (F-99 runde 5)', () => {
  const decision = evaluateCapturedPhotoDecision({
    slotLabel: 'Typenschild',
    localReport: {
      status: 'good',
      issues: [],
      summary: '',
      guidance: '',
      metrics: { width: 1280, height: 960, brightness: 130, sharpness: 240, glareRatio: 0 },
    },
    liveResult: {
      mode: 'live-gemini',
      verdict: 'retry',
      matchedItemId: 'nameplate',
      component: 'Typenschild',
      hint: 'Schief: Handy gerade halten, Bauteil aufrecht',
      rejectReasons: ['tilted'],
      latencyMs: 900,
    },
    isOffline: false,
  });
  assert.equal(decision.headline, 'Passt nicht · Schief');
  assert.equal(decision.detail, 'Handy gerade halten, Bauteil aufrecht');
});

test('rotation from the upright choice: original upright only when its own turn is picked', () => {
  const order = [90, 270, 0, 180] as const;
  assert.equal(rotationFromUprightChoice([...order], 'C'), '0');
  assert.equal(rotationFromUprightChoice([...order], 'A'), '90');
  assert.equal(rotationFromUprightChoice([...order], 'B'), '90');
  assert.equal(rotationFromUprightChoice([...order], 'D'), '180');
  assert.equal(rotationFromUprightChoice([...order], 'X'), null);
});

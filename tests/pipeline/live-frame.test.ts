import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiServer } from '../../server/index.ts';
import {
  normalizeLiveFrameAnswer,
  validateLiveFrameBody,
  type LiveFrameTarget,
} from '../../server/live-frame-check.ts';
import { InputError } from '../../server/security.ts';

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
    const res = await fetch(`http://127.0.0.1:${port}/api/live-frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: IMAGE, targets: [] }),
    });
    assert.equal(bad.status, 400);
  } finally {
    if (prevMock === undefined) delete process.env.DEMO_FORCE_MOCK;
    else process.env.DEMO_FORCE_MOCK = prevMock;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

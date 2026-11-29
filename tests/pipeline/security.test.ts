import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_FORCE_MOCK = '1';
delete process.env.SMS_REDIRECT_TO;

const {
  allowRequest,
  allowScopedRequest,
  allowGlobalRequest,
  resetRateLimits,
  registerSessionVisit,
  isSessionVisitRegistered,
  resetSessionVisits,
  MAX_VISITS_PER_SESSION_PER_HOUR,
  GLOBAL_ROUTE_LIMITS,
  validateAnalyzeBody,
  validateCombinedPhotos,
  InputError,
  LIMITS,
} = await import('../../server/security.ts');
const {
  createCustomerMissingItemRequest,
  verifyCustomerFollowUp2FA,
  hashRecipientTarget,
  resetFollowUpState,
  MAX_REQUESTS_PER_RECIPIENT,
  MAX_REQUESTS_PER_SESSION,
} = await import('../../server/partners/vonage.ts');
const { openTestSession, registerVisitViaAnalyze } = await import('./test-auth.ts');
const { LAUNCH_SECRET_HEADER } = await import('../../server/launch-secret.ts');

test('rate limiter blocks after the configured number of requests', () => {
  resetRateLimits();
  const now = 1_000;
  assert.equal(allowRequest('k', 2, 60_000, now), true);
  assert.equal(allowRequest('k', 2, 60_000, now), true);
  assert.equal(allowRequest('k', 2, 60_000, now), false);
  assert.equal(allowRequest('k', 2, 60_000, now + 60_001), true);
});

const TINY_VALID_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

test('analyze input: too many photos, bad mime and oversized note are rejected', () => {
  const many = Array.from({ length: LIMITS.maxPhotosPerVisit + 1 }, (_, i) => `p${i}.jpg`);
  assert.throws(() => validateAnalyzeBody({ reonicPhotoFiles: many }), InputError);
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'a',
            fileName: 'a.svg',
            mimeType: 'image/svg+xml',
            base64Data: TINY_VALID_JPEG_BASE64,
          },
        ],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [{ id: 'meta', fileName: 'meta.jpg', mimeType: 'image/jpeg' }],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [{ id: 'bad', fileName: 'bad.jpg', mimeType: 'image/jpeg', base64Data: 'AAAA' }],
      }),
    InputError,
  );
  assert.throws(
    () => validateAnalyzeBody({ note: 'x'.repeat(LIMITS.maxNoteChars + 1) }),
    InputError,
  );
  assert.doesNotThrow(() =>
    validateAnalyzeBody({
      reonicPhotoFiles: ['a.jpg'],
      photos: [
        { id: 'b', fileName: 'b.jpg', mimeType: 'image/jpeg', base64Data: TINY_VALID_JPEG_BASE64 },
      ],
      transcript: [{ text: 'Hallo' }],
    }),
  );
});

test('2FA code is single-use and locks after 5 wrong attempts', async () => {
  resetFollowUpState();
  registerSessionVisit('unit-sess-2fa', 'v-sec-1');
  registerSessionVisit('unit-sess-2fa', 'v-sec-2');
  const t = await createCustomerMissingItemRequest({
    sessionId: 'unit-sess-2fa',
    visitId: 'v-sec-1',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  assert.equal(t.deliveryMode, 'demo-outbox');
  for (let i = 0; i < 4; i++) assert.throws(() => verifyCustomerFollowUp2FA(t.token, '111111'));
  assert.equal(verifyCustomerFollowUp2FA(t.token, '000000').verified, true);
  assert.throws(() => verifyCustomerFollowUp2FA(t.token, '000000'), /bereits verwendet/);

  const t2 = await createCustomerMissingItemRequest({
    sessionId: 'unit-sess-2fa',
    visitId: 'v-sec-2',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  for (let i = 0; i < 5; i++) assert.throws(() => verifyCustomerFollowUp2FA(t2.token, '111111'));
  assert.throws(() => verifyCustomerFollowUp2FA(t2.token, '000000'), /abgelaufen|Ungültig/);
});

test('at most 3 customer requests per visit', async () => {
  resetFollowUpState();
  registerSessionVisit('unit-sess-3', 'v-sec-3');
  for (let i = 0; i < 3; i++) {
    await createCustomerMissingItemRequest({
      sessionId: 'unit-sess-3',
      visitId: 'v-sec-3',
      itemId: `i${i}`,
      itemLabel: 'x',
    });
  }
  await assert.rejects(
    createCustomerMissingItemRequest({
      sessionId: 'unit-sess-3',
      visitId: 'v-sec-3',
      itemId: 'i4',
      itemLabel: 'x',
    }),
    /schon 3 Anfragen/,
  );
});

test('HTTP server blocks cross-site POST, path traversal on photo routes, and non-path URLs', async () => {
  resetRateLimits();
  const { createApiServer } = await import('../../server/index.ts');
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const { cookie } = await openTestSession(server, port);

    const crossSite = await fetch(`http://127.0.0.1:${port}/api/voice-warning`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
        Cookie: cookie,
      },
      body: JSON.stringify({ text: 'test' }),
    });
    assert.equal(crossSite.status, 403);

    const traversal = await fetch(
      `http://127.0.0.1:${port}/api/test-case-photo/TC-01-happy-path/..%2Fexpected.json`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(traversal.status, 404);

    const reonicTraversal = await fetch(
      `http://127.0.0.1:${port}/api/reonic-photo/..%2Fchecklist.example.en.json`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(reonicTraversal.status, 404);

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.ok(health.headers.get('content-security-policy')?.includes("default-src 'none'"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('POST guard fails closed: same-site, foreign Origin, form bodies and foreign Host are rejected', async () => {
  const { checkStateChangingRequest, isLoopbackHost } = await import('../../server/security.ts');
  const json = { 'content-type': 'application/json' };
  assert.equal(checkStateChangingRequest({ ...json, 'sec-fetch-site': 'same-origin' }), null);
  assert.equal(checkStateChangingRequest({ ...json }), null);
  assert.equal(
    checkStateChangingRequest({
      ...json,
      origin: 'http://127.0.0.1:5173',
      'sec-fetch-site': 'same-origin',
    }),
    null,
  );
  assert.equal(checkStateChangingRequest({ 'content-type': 'video/mp4' }), null);
  assert.ok(checkStateChangingRequest({ ...json, 'sec-fetch-site': 'same-site' }));
  assert.ok(checkStateChangingRequest({ ...json, 'sec-fetch-site': 'cross-site' }));
  assert.ok(checkStateChangingRequest({ ...json, origin: 'https://evil.example' }));
  assert.ok(checkStateChangingRequest({ ...json, origin: 'null' }));
  assert.ok(checkStateChangingRequest({ 'content-type': 'text/plain' }));
  assert.ok(checkStateChangingRequest({ 'content-type': 'application/x-www-form-urlencoded' }));
  assert.ok(checkStateChangingRequest({}));

  assert.equal(isLoopbackHost('127.0.0.1:8787'), true);
  assert.equal(isLoopbackHost('localhost:5173'), true);
  assert.equal(isLoopbackHost('[::1]:8787'), true);
  assert.equal(isLoopbackHost('attacker.example:8787'), false);
  assert.equal(isLoopbackHost('127.0.0.1.attacker.example'), false);
  assert.equal(isLoopbackHost(undefined), false);

  const { createApiServer } = await import('../../server/index.ts');
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const http = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port, path: '/api/health', headers: { Host: 'rebind.example:8787' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      r.on('error', reject);
      r.end();
    });
    assert.equal(status, 403);

    const formPost = await fetch(`http://127.0.0.1:${port}/api/voice-warning`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ text: 'test' }),
    });
    assert.equal(formPost.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('customer photo upload checks magic bytes and never auto-accepts unmeasurable formats', async () => {
  const { sniffImageMime } = await import('../../server/security.ts');
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(
    sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])),
    'image/png',
  );
  assert.equal(sniffImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'binary')), 'image/webp');
  assert.equal(sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);

  const { resetFollowUpState } = await import('../../server/partners/vonage.ts');
  resetFollowUpState();
  const { createApiServer } = await import('../../server/index.ts');
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const { cookie } = await openTestSession(server, port);
  const post = (route: string, body: unknown, withAuth = true) =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(withAuth ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const verifiedToken = async (itemId: string) => {
    const visitId = `v-up-${itemId}`;
    await registerVisitViaAnalyze(port, cookie, visitId);
    const created = await post('/api/customer-request', {
      visitId,
      itemId,
      itemLabel: 'HAK',
    });
    assert.equal(created.status, 200);
    const { token } = (await created.json()) as { token: string };
    // Homeowner calls /verify without consultant session cookie (authenticates via ticket token + 2FA code).
    const ok = await post('/api/customer-request/verify', { token, code: '000000' }, false);
    assert.equal(ok.status, 200);
    return token;
  };
  try {
    const fake = await post(
      '/api/customer-request/upload',
      {
        token: await verifiedToken('a'),
        fileName: 'hak.jpg',
        mimeType: 'image/jpeg',
        base64Data: Buffer.from('this is not an image at all, just text').toString('base64'),
      },
      false,
    );
    assert.equal(fake.status, 400);

    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64),
    ]);
    const pngRes = await post(
      '/api/customer-request/upload',
      {
        token: await verifiedToken('b'),
        fileName: 'hak.png',
        mimeType: 'image/png',
        base64Data: png.toString('base64'),
      },
      false,
    );
    assert.equal(pngRes.status, 200);
    const out = (await pngRes.json()) as { status: string };
    assert.equal(out.status, 'needs_human');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFollowUpState();
  }
});

test('ticket store never evicts a pending 2FA ticket to make room', async () => {
  const { createCustomerMissingItemRequest, verifyCustomerFollowUp2FA, resetFollowUpState } =
    await import('../../server/partners/vonage.ts');
  resetFollowUpState();
  registerSessionVisit('sess-evict-0', 'v-evict-0');
  const first = await createCustomerMissingItemRequest({
    sessionId: 'sess-evict-0',
    visitId: 'v-evict-0',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  let refused = false;
  for (let i = 1; i <= 1000; i++) {
    registerSessionVisit(`sess-evict-${i}`, `v-evict-${i}`);
    try {
      await createCustomerMissingItemRequest({
        sessionId: `sess-evict-${i}`,
        visitId: `v-evict-${i}`,
        itemId: 'x',
        itemLabel: 'x',
      });
    } catch {
      refused = true;
      break;
    }
  }
  assert.equal(refused, true);
  assert.equal(verifyCustomerFollowUp2FA(first.token, '000000').verified, true);
  resetFollowUpState();
});

test('symlinked dataset files are never served or loaded', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { resolveSafeTestCasePhotoPath } = await import('../../server/test-case-loader.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-symlink-'));
  try {
    const photos = path.join(root, 'data', 'test-cases', 'TC-99-link', 'photos');
    fs.mkdirSync(photos, { recursive: true });
    fs.writeFileSync(path.join(photos, 'real.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const secret = path.join(root, 'secret.txt');
    fs.writeFileSync(secret, 'top secret');
    try {
      fs.symlinkSync(secret, path.join(photos, 'leak.jpg'));
    } catch {
      t.skip('symlinks not permitted on this machine');
      return;
    }
    assert.ok(resolveSafeTestCasePhotoPath('TC-99', 'real.jpg', root));
    assert.equal(resolveSafeTestCasePhotoPath('TC-99', 'leak.jpg', root), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('duplicate photo ids are made unique before triage and evidence binding', async () => {
  const { withUniquePhotoIds } = await import('../../src/pipeline/analyze.ts');
  const out = withUniquePhotoIds([
    { id: 'IMG_1', fileName: 'a.jpg', mimeType: 'image/jpeg' },
    { id: 'IMG_1', fileName: 'b.jpg', mimeType: 'image/jpeg' },
    { id: 'IMG_1~2', fileName: 'c.jpg', mimeType: 'image/jpeg' },
  ]);
  assert.deepEqual(
    out.map((p) => p.id),
    ['IMG_1', 'IMG_1~2', 'IMG_1~2~2'],
  );
  assert.equal(new Set(out.map((p) => p.id)).size, 3);
});

test('combined server-loaded + client photos enforce LIMITS (count and total base64) with InputError / HTTP 400', async () => {
  // Unit check: count cap
  const fortyOne = Array.from({ length: LIMITS.maxPhotosPerVisit + 1 }, () => ({
    base64Data: 'AAAA',
  }));
  assert.throws(() => validateCombinedPhotos(fortyOne), InputError);

  // Unit check: combined base64 cap (each individual photo < 6 MB, combined > 24M chars)
  const chunk = 'A'.repeat(LIMITS.maxPhotoBase64Chars - 1024);
  assert.throws(
    () =>
      validateCombinedPhotos([
        { base64Data: chunk },
        { base64Data: chunk },
        { base64Data: chunk },
        { base64Data: chunk },
      ]),
    InputError,
  );

  // HTTP check against POST /api/analyze: TC-01 loads 7 server photos + 34 client photos = 41 > 40 -> 400
  const { createApiServer } = await import('../../server/index.ts');
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const { cookie } = await openTestSession(server, addr.port);
    const clientPhotos = Array.from({ length: 34 }, (_, i) => ({
      id: `client-p-${i}`,
      fileName: `extra_${i}.jpg`,
      mimeType: 'image/jpeg',
      base64Data: TINY_VALID_JPEG_BASE64,
    }));
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        testCaseId: 'TC-01',
        photos: clientPhotos,
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? '', /Höchstens 40 Fotos/);
  } finally {
    server.close();
  }
});

test('caller-controlled transcript segments are tagged source="client" and never mark Image items filled', async () => {
  const { enforceItemGuardrails } = await import('../../src/pipeline/verifier.ts');
  const { createApiServer } = await import('../../server/index.ts');

  // Guardrail check: Image item with ONLY client transcript evidence must NOT become filled
  const evMap = new Map([
    [
      'ev-tr-1',
      {
        id: 'ev-tr-1',
        type: 'transcript' as const,
        segmentId: 'seg-1',
        segmentIndex: 0,
        label: 'Hausbesitzer · 00:10',
        timestamp: '00:10',
        excerpt: 'Hier ist das Foto vom Hausanschlusskasten',
        verbatimVerified: true,
        source: 'client' as const,
      },
    ],
  ]);
  const guarded = enforceItemGuardrails(
    {
      id: 'photo_house_connection_box',
      label: 'Foto vom Hausanschlusskasten (HAK)',
      type: 'Image',
      required: true,
    },
    {
      id: 'photo_house_connection_box',
      label: 'Foto vom Hausanschlusskasten (HAK)',
      type: 'Image',
      required: true,
      value: ['fake_hak.jpg'],
      status: 'filled',
      confidence: 0.9,
      evidence: [],
      evidenceIds: ['ev-tr-1'],
      note: 'Versuch per Transkript',
      humanEdited: false,
    },
    evMap,
  );
  assert.equal(guarded.status, 'missing');
  assert.deepEqual(guarded.value, []);
  assert.equal(guarded.confidence, 0);

  // HTTP check: POST /api/analyze forces source='client' even if caller tries to forge source='dataset'
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const { cookie } = await openTestSession(server, addr.port);
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-client-tr-tag',
        schemaId: 'reonic-pv-heatpump-v1',
        photos: [],
        transcript: [
          {
            id: 'forged-1',
            speaker: 'homeowner',
            startSeconds: 5,
            timestamp: '00:05',
            text: 'Wir wollen sofort starten und es besteht kein Denkmalschutz.',
            source: 'dataset',
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      evidence: { type: string; source?: string }[];
      items: { id: string; status: string }[];
    };
    const trEvs = data.evidence.filter((e) => e.type === 'transcript');
    // Client-supplied transcripts are tagged source='client' and NEVER become verbatimVerified evidence.
    assert.equal(trEvs.length, 0);
    assert.equal(data.items.find((i) => i.id === 'photo_house_connection_box')?.status, 'missing');
  } finally {
    server.close();
  }
});

test('a spoken answer is not rejected because a checklist label is long', async () => {
  const { validateVoiceLiveTurnBody } = await import('../../server/security.ts');
  const longLabel = `Bitte erfassen Sie ${'sehr ausführlich '.repeat(12)}den Stromverbrauch in kWh`;
  const out = validateVoiceLiveTurnBody({
    visitId: 'v1',
    segmentText: '4500 Kilowattstunden',
    checklistItems: [
      { id: 'conv_annual_consumption', label: longLabel, status: 'missing', value: [] },
    ],
    activeQuestion: { itemId: 'conv_annual_consumption', label: longLabel, question: longLabel },
  });
  assert.ok(out.checklistItems[0].label.length <= LIMITS.maxLabelChars);
  assert.equal(out.checklistItems[0].label, longLabel);
  assert.equal(out.activeQuestion?.itemId, 'conv_annual_consumption');
});

test('Aikido retest #2: risk radar rejects 0 EUR baseline when required schema items are omitted from items array', async () => {
  const { buildEuroRiskRadar } = await import('../../src/pipeline/risk-radar.ts');
  const { getSchemaById } = await import('../../src/pipeline/schema.ts');
  const schema = getSchemaById('reonic-pv-heatpump-v1');
  const { risks, totalRiskMinEur } = await buildEuroRiskRadar({
    schema,
    items: [
      {
        id: 'meter_cabinet_replacement',
        label: 'Zählerschrank ersetzen?',
        type: 'Radio',
        required: true,
        value: ['Nein'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'roof_tile_type',
        label: 'Dacheindeckung',
        type: 'Radio',
        required: true,
        value: ['Frankfurter Pfanne'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
    ],
    photoFacts: [],
  });
  assert.ok(risks.some((r) => r.code === 'INCOMPLETE_REQUIRED_EVIDENCE'));
  assert.ok(!risks.some((r) => r.code === 'STANDARD_MOUNTING_AND_MODERN_ELECTRICS'));
  assert.ok(totalRiskMinEur > 0);
});

test('Aikido retest #3: spoofed JPEG header without valid SOF/SOS/EOI structure lands as needs_human', async () => {
  const { inspectJpegBuffer } = await import('../../server/test-case-loader.ts');
  const fakeJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from('not a real jpeg payload at all'),
  ]);
  const info = inspectJpegBuffer(fakeJpeg);
  assert.equal(info.decodable, false);
  assert.equal(info.sharpness, 0);
});

test('Aikido retest #4: mapPipelineResultToStudioView preserves humanEdited items even when hiddenByCondition', async () => {
  const { mapPipelineResultToStudioView } = await import('../../src/pipeline/client.ts');
  const studio = mapPipelineResultToStudioView(
    {
      visitId: 'v-retest-4',
      schemaId: 'reonic-pv-heatpump-v1',
      schemaName: 'Test',
      mode: 'demo-fallback',
      analyzedAt: new Date().toISOString(),
      totalDurationMs: 1,
      photoTriage: [],
      items: [
        {
          id: 'hot_water_supply',
          label: 'Warmwasser',
          type: 'Radio',
          value: [],
          status: 'filled',
          confidence: 1,
          evidence: [],
          evidenceIds: [],
          note: 'Hidden',
          humanEdited: false,
          hiddenByCondition: true,
        },
      ],
      evidence: [],
      inconsistencies: [],
      risks: [],
      totalRiskMinEur: 0,
      totalRiskMaxEur: 0,
      steps: [],
    },
    {
      existingItems: [
        {
          id: 'hot_water_supply',
          zoneId: 'heizung',
          label: 'Warmwasser',
          shortValue: 'Speicher',
          value: ['Speicher'],
          status: 'filled',
          evidenceIds: ['ev-1'],
          note: 'Manuell korrigiert',
          humanEdited: true,
        },
      ],
    },
  );
  const kept = studio.items.find((i) => i.id === 'hot_water_supply');
  assert.ok(kept, 'humanEdited item must survive conditional hiding');
  assert.equal(kept.humanEdited, true);
  assert.deepEqual(kept.value, ['Speicher']);
});

test('Aikido retest #7: verifyQuoteIsVerbatim always returns false for source=client', async () => {
  const { verifyQuoteIsVerbatim } = await import('../../src/pipeline/verifier.ts');
  const okClient = verifyQuoteIsVerbatim('Frankfurter Pfanne', {
    id: 's1',
    speaker: 'homeowner',
    startSeconds: 0,
    timestamp: '00:00',
    text: 'Auf dem Dach liegt eine Frankfurter Pfanne.',
    source: 'client',
  });
  assert.equal(okClient, false);
  const okDataset = verifyQuoteIsVerbatim('Frankfurter Pfanne', {
    id: 's2',
    speaker: 'homeowner',
    startSeconds: 0,
    timestamp: '00:00',
    text: 'Auf dem Dach liegt eine Frankfurter Pfanne.',
    source: 'dataset',
  });
  assert.equal(okDataset, true);
});

test('Aikido retest #11/#12/#13/#14: safe-cache uses fd-based read/write and owner-only permissions', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { openSafeCache, readRegularFileSafe } = await import('../../server/safe-cache.ts');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-safe-cache-'));
  try {
    const cache = openSafeCache('gemini', {
      entryPattern: /^[0-9a-f]{8}\.json$/,
      maxEntries: 5,
      rootDir: tmpRoot,
    });
    assert.ok(cache);
    cache.write('deadbeef.json', JSON.stringify({ ok: true }));
    const raw = cache.read('deadbeef.json');
    assert.ok(raw);
    assert.deepEqual(JSON.parse(raw.toString('utf8')), { ok: true });
    // Direct fd-based reader rejects non-existent/outside paths
    assert.equal(readRegularFileSafe(path.join(tmpRoot, 'missing.json'), tmpRoot), null);
    if (process.platform !== 'win32') {
      const dirMode = fs.statSync(cache.dir).mode & 0o777;
      const fileMode = fs.statSync(path.join(cache.dir, 'deadbeef.json')).mode & 0o777;
      assert.equal(dirMode, 0o700);
      assert.equal(fileMode, 0o600);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('voice live turn accepts long Reonic checklist labels (132 chars) but still caps oversized ones', async () => {
  const { validateVoiceLiveTurnBody, InputError } = await import('../../server/security.ts');
  const reonicLabel = 'x'.repeat(132);
  const body = (label: string) => ({
    visitId: 'visit-1',
    segmentText: 'Wir haben nur einen kleinen Durchlauferhitzer.',
    checklistItems: [{ id: 'hot_water', label, status: 'missing', value: [] }],
    activeQuestion: { itemId: 'hot_water', label, question: label },
  });
  const ok = validateVoiceLiveTurnBody(body(reonicLabel));
  assert.equal(ok.checklistItems[0].label, reonicLabel);
  assert.equal(ok.activeQuestion?.label, reonicLabel);
  assert.throws(() => validateVoiceLiveTurnBody(body('x'.repeat(501))), InputError);
});

test('Aikido server-auth #1: API routes require HttpOnly/SameSite=Strict session cookie; foreign origins are rejected', async () => {
  resetRateLimits();
  const { createApiServer } = await import('../../server/index.ts');
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    // 1. Public health works without session
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);

    // 2. Protected GET and POST routes reject unauthenticated callers with 401
    for (const route of ['/api/schemas', '/api/test-cases', '/api/analytics/summary']) {
      const unauthGet = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(unauthGet.status, 401, `GET ${route} must require session`);
    }
    const unauthPost = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testCaseId: 'TC-01' }),
    });
    assert.equal(unauthPost.status, 401);

    const unauthCustomerReq = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitId: 'v-unauth', itemId: 'hak', itemLabel: 'HAK' }),
    });
    assert.equal(unauthCustomerReq.status, 401);

    // 3. Tampered or forged cookie is rejected with 401 (constant-time HMAC verification)
    const forgedCookie = `aphan_session=${'a'.repeat(32)}.${'b'.repeat(64)}`;
    const forgedRes = await fetch(`http://127.0.0.1:${port}/api/schemas`, {
      headers: { Cookie: forgedCookie },
    });
    assert.equal(forgedRes.status, 401);

    // 4. Foreign Origin / Referer / cross-site Sec-Fetch-Site / no-cors on /api/session are rejected with 403
    const foreignSessionOrigin = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(foreignSessionOrigin.status, 403);

    const nullSessionOrigin = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Origin: 'null' },
    });
    assert.equal(nullSessionOrigin.status, 403);

    const crossSiteSession = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSiteSession.status, 403);

    const http = await import('node:http');
    const rawGetStatus = (reqPath: string, headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, path: reqPath, headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end();
      });

    assert.equal(await rawGetStatus('/api/session', { 'Sec-Fetch-Mode': 'no-cors' }), 403);
    assert.equal(await rawGetStatus('/api/session', { Referer: 'https://evil.example/page' }), 403);

    // 5. Same-origin session bootstrap requires launch secret, sets HttpOnly + SameSite=Strict cookie and never leaks token in body
    const { getServerLaunchSecret } = await import('../../server/index.ts');
    const launchSecret = getServerLaunchSecret(server);
    const noLaunchRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Origin: 'http://127.0.0.1:5173', 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(noLaunchRes.status, 401);

    const sessionRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Sec-Fetch-Site': 'same-origin',
        [LAUNCH_SECRET_HEADER]: launchSecret,
      },
    });
    assert.equal(sessionRes.status, 200);
    const setCookie = sessionRes.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /aphan_session=[0-9a-f]{32}\.[0-9a-f]{64}/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\//i);
    const sessionBody = (await sessionRes.json()) as Record<string, unknown>;
    assert.equal(sessionBody.authenticated, true);
    assert.equal(sessionBody.token, undefined, 'HttpOnly token must never be echoed in JSON body');

    const cookie = setCookie.split(';')[0];

    // Calling /api/session again with a valid cookie + launch secret is idempotent and keeps the same sessionId
    const secondSessionRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Cookie: cookie, [LAUNCH_SECRET_HEADER]: launchSecret },
    });
    assert.equal(secondSessionRes.status, 200);
    const secondBody = (await secondSessionRes.json()) as { sessionId: string };
    assert.equal(secondBody.sessionId, sessionBody.sessionId);

    // 6. Authenticated requests succeed; foreign Origin is STILL blocked even with valid cookie
    const okSchemas = await fetch(`http://127.0.0.1:${port}/api/schemas`, {
      headers: { Cookie: cookie },
    });
    assert.equal(okSchemas.status, 200);

    const okAnalyze = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ testCaseId: 'TC-01' }),
    });
    assert.equal(okAnalyze.status, 200);

    const foreignWithCookie = await fetch(`http://127.0.0.1:${port}/api/schemas`, {
      headers: { Cookie: cookie, Origin: 'https://attacker.example' },
    });
    assert.equal(foreignWithCookie.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Aikido server-auth #2: rate limits are scoped per authenticated session with a global ceiling and ignore X-Forwarded-For', async () => {
  // Unit verification of dual-layer limiter: one noisy session cannot starve another session,
  // while the global cap still bounds total traffic across all sessions.
  resetRateLimits();
  const now = 10_000;
  const limit = { perSession: 2, global: 3, windowMs: 60_000 };
  assert.equal(allowScopedRequest('/api/test', 'session:a', limit, now), true);
  assert.equal(allowScopedRequest('/api/test', 'session:a', limit, now), true);
  // Session A hits per-session cap; rejected calls must NOT drain the global budget!
  assert.equal(allowScopedRequest('/api/test', 'session:a', limit, now), false);
  assert.equal(allowScopedRequest('/api/test', 'session:a', limit, now), false);
  // Session B still gets its turn (global count becomes 3)
  assert.equal(allowScopedRequest('/api/test', 'session:b', limit, now), true);
  // Global cap (3) now blocks Session C even though Session C has 0 requests
  assert.equal(allowScopedRequest('/api/test', 'session:c', limit, now), false);

  // HTTP verification: two sessions behind the same 127.0.0.1 proxy get separate buckets;
  // spoofing X-Forwarded-For never resets a session's rate limit.
  resetRateLimits();
  const { createApiServer } = await import('../../server/index.ts');
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const sessionA = await openTestSession(server, port);
    const sessionB = await openTestSession(server, port);
    assert.notEqual(sessionA.sessionId, sessionB.sessionId);

    // Exhaust /api/eval/run (perSession: 6) on Session A
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/eval/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionA.cookie },
        body: JSON.stringify({ mode: 'deterministic' }),
      });
      assert.equal(r.status, 200, `Session A call ${i + 1} should succeed`);
    }

    // 7th call on Session A is 429 — even with spoofed X-Forwarded-For!
    const blockedA = await fetch(`http://127.0.0.1:${port}/api/eval/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionA.cookie,
        'X-Forwarded-For': '203.0.113.42',
      },
      body: JSON.stringify({ mode: 'deterministic' }),
    });
    assert.equal(blockedA.status, 429);

    // Session B from the SAME loopback IP (shared proxy) is NOT blocked by Session A!
    const allowedB = await fetch(`http://127.0.0.1:${port}/api/eval/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionB.cookie },
      body: JSON.stringify({ mode: 'deterministic' }),
    });
    assert.equal(allowedB.status, 200);
  } finally {
    resetRateLimits();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Aikido server-auth #3: visitId rotation exhausts hashed per-recipient and per-session customer-request quotas', async () => {
  const prevRedirect = process.env.SMS_REDIRECT_TO;
  try {
    // 1. Recipient phone numbers are hashed (HMAC-SHA-256 hex), never stored raw
    const h1 = hashRecipientTarget('phone:491701234567');
    const h2 = hashRecipientTarget('phone:491709999999');
    assert.match(h1, /^[0-9a-f]{64}$/);
    assert.notEqual(h1, h2);
    assert.equal(h1.includes('491701234567'), false);

    // 2. Rotating visitId across DIFFERENT sessions still exhausts the hashed per-recipient quota
    resetFollowUpState();
    process.env.SMS_REDIRECT_TO = '+49 170 1234567';
    for (let i = 0; i < MAX_REQUESTS_PER_RECIPIENT; i++) {
      registerSessionVisit(`sess-recip-${i}`, `rotated-visit-${i}`);
      await createCustomerMissingItemRequest({
        visitId: `rotated-visit-${i}`,
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: `sess-recip-${i}`,
      });
    }
    registerSessionVisit('sess-recip-fresh', 'rotated-visit-bypass');
    await assert.rejects(
      createCustomerMissingItemRequest({
        visitId: 'rotated-visit-bypass',
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'sess-recip-fresh',
      }),
      /Empfängernummer/,
    );

    // 3. Even across different recipient numbers, rotating visitId in ONE session hits both
    // the session visit-registration cap (5/h) and the per-session customer-request cap (6/h).
    resetFollowUpState();
    registerSessionVisit('single-session-1', 'sess-rot-visit-0');
    registerSessionVisit('single-session-1', 'sess-rot-visit-1');
    for (let i = 0; i < MAX_REQUESTS_PER_SESSION; i++) {
      process.env.SMS_REDIRECT_TO = `+49 170 200000${i}`;
      await createCustomerMissingItemRequest({
        visitId: i < 3 ? 'sess-rot-visit-0' : 'sess-rot-visit-1',
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'single-session-1',
      });
    }
    registerSessionVisit('single-session-1', 'sess-rot-visit-2');
    process.env.SMS_REDIRECT_TO = '+49 170 2999999';
    await assert.rejects(
      createCustomerMissingItemRequest({
        visitId: 'sess-rot-visit-2',
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'single-session-1',
      }),
      /Sitzung/,
    );

    // 4. HTTP check: unregistered visitId rotation returns 400 immediately; registered visits still hit recipient quota
    resetFollowUpState();
    resetRateLimits();
    delete process.env.SMS_REDIRECT_TO;
    const { createApiServer } = await import('../../server/index.ts');
    const server = createApiServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const { cookie } = await openTestSession(server, port);
      const unregistered = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          visitId: 'unregistered-caller-id',
          itemId: 'hak',
          itemLabel: 'HAK',
        }),
      });
      assert.equal(unregistered.status, 400);

      for (let i = 0; i < MAX_REQUESTS_PER_RECIPIENT; i++) {
        await registerVisitViaAnalyze(port, cookie, `http-rot-${i}`);
        const res = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({
            visitId: `http-rot-${i}`,
            itemId: 'hak',
            itemLabel: 'HAK',
          }),
        });
        assert.equal(res.status, 200);
      }
      await registerVisitViaAnalyze(port, cookie, 'http-rot-bypass');
      const blocked = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          visitId: 'http-rot-bypass',
          itemId: 'hak',
          itemLabel: 'HAK',
        }),
      });
      assert.equal(blocked.status, 400);
      const errBody = (await blocked.json()) as { error?: string };
      assert.match(errBody.error ?? '', /nicht registriert|Empfängernummer|Kontingent/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevRedirect === undefined) delete process.env.SMS_REDIRECT_TO;
    else process.env.SMS_REDIRECT_TO = prevRedirect;
    resetFollowUpState();
    resetRateLimits();
  }
});

test('Aikido retest2 #1: /api/analyze rejects metadata-only/spoofed client photos and ignores fileName/visualCaptionHint for values and risks', async () => {
  const { buildEuroRiskRadar } = await import('../../src/pipeline/risk-radar.ts');
  const { createApiServer } = await import('../../server/index.ts');

  // 1. Validation rejects missing base64Data, non-base64 strings, and mismatched magic bytes
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [{ id: 'm1', fileName: 'asbest_eternit.jpg', mimeType: 'image/jpeg' }],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'm2',
            fileName: 'bad_b64.jpg',
            mimeType: 'image/jpeg',
            base64Data: 'not*valid*base64!!!!',
          },
        ],
      }),
    InputError,
  );
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(32),
  ]).toString('base64');
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'm3',
            fileName: 'wrong_mime.jpg',
            mimeType: 'image/jpeg',
            base64Data: pngBytes,
          },
        ],
      }),
    InputError,
  );

  // 2. Risk Radar never derives risks from attacker-controlled photo filenames or Image item values
  const radarOut = await buildEuroRiskRadar({
    items: [
      {
        id: 'photos_roof_surfaces',
        label: 'Dachfoto',
        type: 'Image',
        required: true,
        value: ['asbest_eternit_wellfaser_3x35a.jpg'],
        status: 'filled',
        confidence: 0.9,
        evidence: [],
        evidenceIds: [],
        note: 'Foto asbest_eternit_wellfaser_3x35a.jpg',
        humanEdited: false,
      },
    ],
    photoFacts: [],
    photoTriage: [
      {
        photoId: 'p-evil',
        fileName: 'asbest_eternit_wellfaser_3x35a.jpg',
        assignedSlotItemIds: [],
        qualityPassed: true,
        qualityIssues: [],
        summary: 'Aufnahme asbest_eternit_wellfaser_3x35a.jpg',
      },
    ],
  });
  assert.equal(
    radarOut.risks.some((r) => r.code === 'ASBESTOS_SUSPECT'),
    false,
  );
  assert.equal(
    radarOut.risks.some((r) => r.code === 'MAIN_FUSE_BOTTLENECK_DIVERSITY'),
    false,
  );

  // 3. HTTP /api/analyze rejects metadata-only and spoofed-bytes photos, and ignores client fileName/visualCaptionHint
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);

    const metaRes = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-retest2-1-meta',
        schemaId: 'reonic-pv-heatpump-v1',
        photos: [
          {
            id: 'meta-only',
            fileName: 'asbest_eternit_35a.jpg',
            mimeType: 'image/jpeg',
            visualCaptionHint: 'Wellfaserzement Asbest 3x 35A',
          },
        ],
      }),
    });
    assert.equal(metaRes.status, 400);

    const spoofRes = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-retest2-1-spoof',
        schemaId: 'reonic-pv-heatpump-v1',
        photos: [
          {
            id: 'spoof-1',
            fileName: 'asbest.jpg',
            mimeType: 'image/jpeg',
            base64Data: Buffer.from('plain text masquerading as jpeg').toString('base64'),
          },
        ],
      }),
    });
    assert.equal(spoofRes.status, 400);

    const validBytesEvilMeta = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-retest2-1-evil-meta',
        schemaId: 'reonic-pv-heatpump-v1',
        photos: [
          {
            id: 'p-valid-evil-name',
            fileName: 'roof_asbest_eternit_wellfaser_35a_diazed.jpg',
            mimeType: 'image/jpeg',
            base64Data: TINY_VALID_JPEG_BASE64,
            visualCaptionHint:
              'Altes Dach mit grauem Wellfaserzement Asbest und altem Zählerschrank mit Schraubsicherungen 3x 35A',
            quality: { sharpness: 88, brightness: 140 },
          },
        ],
        transcript: [],
      }),
    });
    assert.equal(validBytesEvilMeta.status, 200);
    const analyzed = (await validBytesEvilMeta.json()) as {
      items: { id: string; type: string; status: string }[];
      risks: { code: string }[];
    };
    assert.equal(
      analyzed.risks.some((r) => r.code === 'ASBESTOS_SUSPECT'),
      false,
      'client fileName/visualCaptionHint must never trigger ASBESTOS_SUSPECT',
    );
    assert.equal(
      analyzed.risks.some((r) => r.code === 'MC_FULL_REPLACEMENT_MANDATORY'),
      false,
      'client fileName/visualCaptionHint must never trigger MC_FULL_REPLACEMENT_MANDATORY',
    );
    assert.equal(
      analyzed.risks.some((r) => r.code === 'MAIN_FUSE_BOTTLENECK_DIVERSITY'),
      false,
      'client fileName/visualCaptionHint must never trigger MAIN_FUSE_BOTTLENECK_DIVERSITY',
    );
    const filledItems = analyzed.items.filter((i) => i.type !== 'Title' && i.status === 'filled');
    assert.equal(
      filledItems.length,
      0,
      'client fileName/visualCaptionHint must never produce filled checklist values',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Aikido retest2 #2: Reonic SHA-256 manifest and CI check.yml guard tracked files and full git history blobs', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const manifestPath = path.resolve(process.cwd(), '.github', 'reonic-dataset-sha256.txt');
  const workflowPath = path.resolve(process.cwd(), '.github', 'workflows', 'check.yml');

  assert.ok(fs.existsSync(manifestPath), 'SHA-256 manifest must exist');
  const rawManifest = fs.readFileSync(manifestPath, 'utf8');
  const lines = rawManifest
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  assert.ok(lines.length >= 50, `expected >= 50 dataset hashes, got ${lines.length}`);
  for (const h of lines) {
    assert.match(h, /^[0-9a-f]{64}$/, `manifest must contain only 64-hex SHA-256 hashes: ${h}`);
  }
  assert.equal(
    /h360Offer|data_reonic_big_hack|\.jpe?g|\.png|checklist\.example/i.test(rawManifest),
    false,
  );

  const workflow = fs.readFileSync(workflowPath, 'utf8');
  assert.ok(workflow.includes('.github/reonic-dataset-sha256.txt'));
  assert.ok(workflow.includes('git ls-files -z'));
  assert.ok(workflow.includes('git rev-list --objects --all'));
  assert.ok(workflow.includes('git cat-file'));
});

test('Aikido retest3 #3: CI guard detects unlisted/extensionless archives by magic bytes and inspects archive contents against Reonic SHA-256 manifest', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const crypto = await import('node:crypto');
  const cp = await import('node:child_process');
  const zlib = await import('node:zlib');

  const workflowPath = path.resolve(process.cwd(), '.github', 'workflows', 'check.yml');
  const workflow = fs.readFileSync(workflowPath, 'utf8');

  // Static assertions on workflow guard coverage
  assert.ok(workflow.includes('git cat-file --batch'));
  assert.ok(workflow.includes('PK\\x03\\x04'));
  assert.ok(workflow.includes('\\x1f\\x8b'));
  assert.ok(workflow.includes('BZh'));
  assert.ok(workflow.includes('\\xfd7zXZ\\x00'));
  assert.ok(workflow.includes('7z\\xbc\\xaf\\x27\\x1c'));
  assert.ok(workflow.includes('Rar!'));
  assert.ok(workflow.includes('ustar'));
  assert.ok(workflow.includes('\\x28\\xb5\\x2f\\xfd'));
  assert.ok(workflow.includes('zipfile.ZipFile'));
  assert.ok(workflow.includes('.github/archive-allowlist.txt'));

  // Extract the embedded Python guard verbatim from check.yml and run behavioral tests in an isolated temp git repo
  const match = workflow.match(/<<'PYEOF'\r?\n([\s\S]*?)\r?\n\s*PYEOF/);
  assert.ok(match, 'expected embedded PYEOF guard script in check.yml');
  const rawLines = match[1].split(/\r?\n/);
  const minIndent = Math.min(
    ...rawLines.filter((l) => l.trim().length > 0).map((l) => l.match(/^\s*/)?.[0].length ?? 0),
  );
  const guardScript = rawLines.map((l) => l.slice(minIndent)).join('\n');

  const pythonBin = (() => {
    for (const candidate of ['python3', 'python']) {
      const probe = cp.spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], {
        encoding: 'utf8',
      });
      if (probe.status === 0 && probe.stdout.trim() === '3') return candidate;
    }
    return null;
  })();
  assert.ok(pythonBin, 'Python 3 must be available to verify the CI guard');

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-ci-guard-'));
  try {
    const git = (...args: string[]) =>
      cp.execFileSync('git', args, { cwd: tmpRepo, stdio: 'pipe' });
    const runGuard = () =>
      cp.spawnSync(pythonBin, ['-c', guardScript], { cwd: tmpRepo, encoding: 'utf8' });

    git('init', '-q');
    git('config', 'user.email', 'ci-test@example.local');
    git('config', 'user.name', 'CI Test');

    const secretPayload = Buffer.from('synthetic-protected-reonic-image-bytes-v1');
    const secretHash = crypto.createHash('sha256').update(secretPayload).digest('hex');
    fs.mkdirSync(path.join(tmpRepo, '.github'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, '.github', 'reonic-dataset-sha256.txt'), `${secretHash}\n`);
    fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Clean repo\n');
    git('add', '.');
    git('commit', '-q', '-m', 'init');

    // 1. Clean repo passes
    const cleanRes = runGuard();
    assert.equal(cleanRes.status, 0, `clean repo must pass: ${cleanRes.stderr}`);

    // 2. Extensionless ZIP containing the blocked challenge payload MUST FAIL (both content match + unlisted archive)
    const zipBytes = cp.execFileSync(
      pythonBin,
      [
        '-c',
        'import io, sys, zipfile; buf = io.BytesIO(); zf = zipfile.ZipFile(buf, "w"); zf.writestr("harmless.bin", sys.stdin.buffer.read()); zf.close(); sys.stdout.buffer.write(buf.getvalue())',
      ],
      { input: secretPayload },
    );
    const hiddenZipPath = path.join(tmpRepo, 'assets_blob_no_ext');
    fs.writeFileSync(hiddenZipPath, zipBytes);
    git('add', 'assets_blob_no_ext');
    const zipRes = runGuard();
    assert.notEqual(zipRes.status, 0, 'extensionless ZIP with challenge file must fail CI guard');
    assert.match(zipRes.stderr, /SHA-256 match/);
    assert.match(zipRes.stderr, /Unlisted archive \(zip magic bytes\)/);

    // 3. Even if that ZIP were allowlisted by path+hash, its blocked inner content MUST STILL FAIL!
    const zipHash = crypto.createHash('sha256').update(zipBytes).digest('hex');
    fs.writeFileSync(
      path.join(tmpRepo, '.github', 'archive-allowlist.txt'),
      `${zipHash}  assets_blob_no_ext\n`,
    );
    git('add', '.github/archive-allowlist.txt');
    const allowlistedBadZipRes = runGuard();
    assert.notEqual(
      allowlistedBadZipRes.status,
      0,
      'allowlisted archive containing blocked hash must still fail',
    );
    assert.match(allowlistedBadZipRes.stderr, /SHA-256 match/);

    // Clean up bad zip and test allowlisted benign zip -> passes!
    git('rm', '-q', '-f', 'assets_blob_no_ext', '.github/archive-allowlist.txt');
    const benignZip = cp.execFileSync(pythonBin, [
      '-c',
      'import io, sys, zipfile; buf = io.BytesIO(); zf = zipfile.ZipFile(buf, "w"); zf.writestr("slide1.xml", b"<ok/>"); zf.close(); sys.stdout.buffer.write(buf.getvalue())',
    ]);
    const benignHash = crypto.createHash('sha256').update(benignZip).digest('hex');
    fs.writeFileSync(path.join(tmpRepo, 'deck.pptx'), benignZip);
    fs.writeFileSync(
      path.join(tmpRepo, '.github', 'archive-allowlist.txt'),
      `${benignHash}  deck.pptx\n`,
    );
    git('add', 'deck.pptx', '.github/archive-allowlist.txt');
    const benignRes = runGuard();
    assert.equal(benignRes.status, 0, `allowlisted benign zip must pass: ${benignRes.stderr}`);

    // 4. Extensionless gzip wrapping the blocked payload MUST FAIL
    git('rm', '-q', '-f', 'deck.pptx', '.github/archive-allowlist.txt');
    const gzBytes = zlib.gzipSync(secretPayload);
    fs.writeFileSync(path.join(tmpRepo, 'cache_blob'), gzBytes);
    git('add', 'cache_blob');
    const gzRes = runGuard();
    assert.notEqual(gzRes.status, 0, 'extensionless gzip with challenge payload must fail');
    assert.match(gzRes.stderr, /SHA-256 match/);
    assert.match(gzRes.stderr, /Unlisted archive \(gzip magic bytes\)/);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('Aikido retest2 #3: test-case metadata loads via stat without reading photo bytes before /api/analyze budget checks', async () => {
  const {
    findGroundTruthTestCaseMetadata,
    listGroundTruthTestCaseMetadata,
    loadTestCasePhotosByDirAsync,
  } = await import('../../server/test-case-loader.ts');
  const { createApiServer } = await import('../../server/index.ts');

  const metaCases = listGroundTruthTestCaseMetadata();
  assert.equal(metaCases.length, 9);
  for (const mc of metaCases) {
    assert.ok(mc.photoFiles.length > 0, `${mc.id} must report photo metadata`);
    for (const pf of mc.photoFiles) {
      assert.ok(pf.sizeBytes > 0);
      assert.ok(pf.estimatedBase64Chars >= pf.sizeBytes);
      assert.equal('base64Data' in pf, false, 'metadata must not hold base64 photo bytes');
    }
  }

  const tc01Meta = findGroundTruthTestCaseMetadata('TC-01');
  assert.ok(tc01Meta);
  const singleCasePhotos = await loadTestCasePhotosByDirAsync(tc01Meta.dirName);
  assert.equal(singleCasePhotos.length, tc01Meta.photoFiles.length);
  assert.ok(singleCasePhotos.every((p) => Boolean(p.base64Data && p.base64Data.length > 100)));

  // HTTP: GET /api/test-cases works from metadata, and oversized combined base64 with testCaseId is rejected with 400
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);
    const listRes = await fetch(`http://127.0.0.1:${port}/api/test-cases`, {
      headers: { Cookie: cookie },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { cases: { id: string; photoCount: number }[] };
    assert.equal(listJson.cases.length, 9);

    // 34 client photos + 7 TC-01 metadata photos = 41 > 40 -> rejected before reading TC-01 photo bytes
    const overCountRes = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        testCaseId: 'TC-01',
        photos: Array.from({ length: 34 }, (_, i) => ({
          id: `over-${i}`,
          fileName: `over_${i}.jpg`,
          mimeType: 'image/jpeg',
          base64Data: TINY_VALID_JPEG_BASE64,
        })),
      }),
    });
    assert.equal(overCountRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Aikido retest2 #4: safe-cache re-validates cache dir on every read/write/prune and blocks post-open symlink/dir swaps', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { openSafeCache } = await import('../../server/safe-cache.ts');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-cache-swap-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-cache-outside-'));
  try {
    const cache = openSafeCache('gemini', {
      entryPattern: /^[0-9a-f]{8}\.json$/,
      maxEntries: 2,
      rootDir: tmpRoot,
    });
    assert.ok(cache);

    // Normal write + prune keeps newest entries
    cache.write('00000001.json', '{"n":1}');
    const f1 = path.join(cache.dir, '00000001.json');
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(f1, oldTime, oldTime);
    cache.write('00000002.json', '{"n":2}');
    cache.write('00000003.json', '{"n":3}');
    cache.prune();
    assert.equal(fs.existsSync(f1), false, 'oldest regular cache entry should be pruned');
    assert.ok(cache.read('00000003.json'));

    // Prepare decoy file in outside directory
    const outsideVictim = path.join(outsideDir, 'deadbeef.json');
    fs.writeFileSync(outsideVictim, '{"secret":"outside"}');
    const outsideOld = path.join(outsideDir, '0000000a.json');
    fs.writeFileSync(outsideOld, '{"old":1}');
    fs.writeFileSync(path.join(outsideDir, '0000000b.json'), '{"old":2}');
    fs.writeFileSync(path.join(outsideDir, '0000000c.json'), '{"old":3}');

    // Swap .cache/gemini AFTER openSafeCache() returned
    const cacheDirPath = path.join(tmpRoot, '.cache', 'gemini');
    fs.rmSync(cacheDirPath, { recursive: true, force: true });

    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideDir, cacheDirPath, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch {
      // Fallback: replace directory with a regular file so re-validation is still exercised on restricted Windows hosts
      fs.writeFileSync(cacheDirPath, 'not a dir');
    }

    // All operations on the already-open handle MUST re-validate and fail closed
    assert.equal(cache.read('deadbeef.json'), null);
    cache.write('cafebabe.json', '{"injected":true}');
    cache.prune();

    assert.equal(fs.existsSync(path.join(outsideDir, 'cafebabe.json')), false);
    assert.equal(fs.existsSync(outsideVictim), true);
    assert.equal(
      fs.existsSync(outsideOld),
      true,
      'prune must NEVER unlink through a swapped symlink',
    );

    if (!symlinkCreated) {
      t.diagnostic('directory symlink unavailable on this host; verified non-dir swap fallback');
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Aikido retest2 #5: photo routes open dataset images once via O_NOFOLLOW fd and stream directly', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { openSafeTestCasePhoto, findGroundTruthTestCaseMetadata } =
    await import('../../server/test-case-loader.ts');
  const { createApiServer } = await import('../../server/index.ts');

  const tc01 = findGroundTruthTestCaseMetadata('TC-01');
  assert.ok(tc01 && tc01.photoFiles.length > 0);
  const firstPhoto = tc01.photoFiles[0].fileName;

  // Direct fd opener returns an open regular-file descriptor
  const opened = openSafeTestCasePhoto(tc01.id, firstPhoto);
  assert.ok(opened);
  try {
    const st = fs.fstatSync(opened.fd);
    assert.equal(st.isFile(), true);
    assert.equal(st.size, opened.size);
    const head = Buffer.alloc(3);
    fs.readSync(opened.fd, head, 0, 3, 0);
    assert.deepEqual(head, Buffer.from([0xff, 0xd8, 0xff]));
  } finally {
    fs.closeSync(opened.fd);
  }

  // Symlinked dataset entry is rejected by openSafeTestCasePhoto
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-fd-symlink-'));
  try {
    const photosDir = path.join(tmpRoot, 'data', 'test-cases', 'TC-98-fd', 'photos');
    fs.mkdirSync(photosDir, { recursive: true });
    const outsideSecret = path.join(tmpRoot, 'outside.jpg');
    fs.writeFileSync(outsideSecret, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    let linked = false;
    try {
      fs.symlinkSync(outsideSecret, path.join(photosDir, 'leak.jpg'));
      linked = true;
    } catch {
      // Symlinks may require elevated privileges on Windows
    }
    if (linked) {
      assert.equal(openSafeTestCasePhoto('TC-98', 'leak.jpg', tmpRoot), null);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // HTTP photo route streams from the single opened fd and returns valid JPEG bytes
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);
    const photoRes = await fetch(
      `http://127.0.0.1:${port}/api/test-case-photo/${encodeURIComponent(tc01.id)}/${encodeURIComponent(firstPhoto)}`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await photoRes.arrayBuffer());
    assert.equal(bytes.length, Number(photoRes.headers.get('content-length')));
    assert.deepEqual(bytes.subarray(0, 3), Buffer.from([0xff, 0xd8, 0xff]));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test('Aikido retest #6: metadata-only photos without base64Data never produce filled or photo evidence in deterministic fallback', async () => {
  const { runSiteVisitPipeline } = await import('../../src/pipeline/analyze.ts');
  const res = await runSiteVisitPipeline({
    visitId: 'v-meta-only-det',
    schemaId: 'reonic-pv-heatpump-v1',
    photos: [
      {
        id: 'p-meta-1',
        fileName: 'dach_sued.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Süddach mit Frankfurter Pfanne',
        quality: { sharpness: 88, brightness: 140 },
      },
    ],
    transcript: [],
  });
  assert.equal(res.mode, 'demo-fallback');
  assert.equal(res.photoTriage[0]?.qualityPassed, false);
  assert.deepEqual(res.photoTriage[0]?.assignedSlotItemIds, []);
  const roofPhoto = res.items.find((i) => i.id === 'photos_roof_surfaces');
  assert.equal(roofPhoto?.status, 'missing');
  assert.deepEqual(roofPhoto?.value, []);
  assert.equal(res.evidence.filter((e) => e.type === 'photo').length, 0);
});

test('completeness check: Vision hooks fail closed on local quality warnings, omitted triage rows, and malformed fields', async () => {
  const { runSiteVisitPipeline } = await import('../../src/pipeline/analyze.ts');
  const { PV_HEATPUMP_SCHEMA } = await import('../../src/pipeline/schema.ts');
  const stubJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

  // 1. Combined analyzePhotosWithGemini hook returns ok=true on a locally warned (glare) photo + omits a second photo
  const combinedRes = await runSiteVisitPipeline({
    visitId: 'v-hook-fail-closed-combined',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-glare',
        fileName: 'dach_glare.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: {
          sharpness: 88,
          brightness: 145,
          status: 'warn',
          issues: ['glare'],
          glareRatio: 0.35,
        },
      },
      {
        id: 'p-omitted',
        fileName: 'zaehler.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 88, brightness: 140 },
      },
    ],
    transcript: [],
    hooks: {
      analyzePhotosWithGemini: async () => ({
        modelUsed: 'mock-gemini',
        triage: [
          {
            photoId: 'p-glare',
            fileName: 'dach_glare.jpg',
            assignedSlotItemIds: ['photos_roof_surfaces'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Dach',
          },
        ],
        facts: [
          {
            itemId: 'roof_tile_type',
            photoId: 'p-glare',
            proposedValues: ['Frankfurter Pfanne'],
            confidence: 0.95,
            observation: 'Frankfurter Pfanne',
          },
          {
            itemId: 'meter_cabinet_replacement',
            photoId: 'p-omitted',
            proposedValues: ['Nein'],
            confidence: 0.95,
            observation: 'Moderner Schrank',
          },
        ],
      }),
    },
  });

  assert.equal(combinedRes.photoTriage.find((t) => t.photoId === 'p-glare')?.qualityPassed, false);
  assert.equal(
    combinedRes.photoTriage.find((t) => t.photoId === 'p-omitted')?.qualityPassed,
    false,
  );
  assert.equal(combinedRes.items.find((i) => i.id === 'roof_tile_type')?.status, 'missing');
  const omittedMeter = combinedRes.items.find((i) => i.id === 'meter_cabinet_replacement');
  assert.equal(omittedMeter?.status, 'needs_human');
  assert.notEqual(omittedMeter?.status, 'filled');

  // 2. Split triagePhotosWithGemini hook also fails closed on local quality warnings
  const splitRes = await runSiteVisitPipeline({
    visitId: 'v-hook-fail-closed-split',
    schema: PV_HEATPUMP_SCHEMA,
    photos: [
      {
        id: 'p-warn-split',
        fileName: 'dach_lowres.jpg',
        mimeType: 'image/jpeg',
        base64Data: stubJpeg,
        quality: { sharpness: 85, brightness: 130, status: 'warn', issues: ['low_resolution'] },
      },
    ],
    transcript: [],
    hooks: {
      triagePhotosWithGemini: async () => ({
        modelUsed: 'mock-triage',
        triage: [
          {
            photoId: 'p-warn-split',
            fileName: 'dach_lowres.jpg',
            assignedSlotItemIds: ['photos_roof_surfaces'],
            qualityPassed: true,
            qualityIssues: [],
            summary: 'Dach',
          },
        ],
      }),
      extractPhotoFactsWithGemini: async () => ({
        modelUsed: 'mock-facts',
        facts: [
          {
            itemId: 'roof_tile_type',
            photoId: 'p-warn-split',
            proposedValues: ['Frankfurter Pfanne'],
            confidence: 0.9,
            observation: 'Dach',
          },
        ],
      }),
    },
  });
  assert.equal(
    splitRes.photoTriage.find((t) => t.photoId === 'p-warn-split')?.qualityPassed,
    false,
  );
  assert.equal(splitRes.items.find((i) => i.id === 'roof_tile_type')?.status, 'missing');
});

test('completeness check: parseGeminiPhotoAnalysisResponse fails closed on missing/malformed ok, iss, local warnings, and metadata-only photos', async () => {
  const { parseGeminiPhotoAnalysisResponse } = await import('../../server/gemini-hooks.ts');
  const stubJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const slotItem = {
    id: 'photos_roof_surfaces',
    label: 'Dach',
    type: 'Image' as const,
    required: true,
  };
  const roofItem = {
    id: 'roof_tile_type',
    label: 'Ziegeltyp',
    type: 'Radio' as const,
    options: ['Frankfurter Pfanne'],
    required: true,
  };
  const byCode = new Map([['F1', [roofItem]]]);
  const slotAliasToReal = new Map([['SLOT1', 'photos_roof_surfaces']]);

  const photos = [
    { id: 'p-ok', fileName: 'ok.jpg', mimeType: 'image/jpeg', base64Data: stubJpeg },
    { id: 'p-str-ok', fileName: 'str_ok.jpg', mimeType: 'image/jpeg', base64Data: stubJpeg },
    { id: 'p-missing-iss', fileName: 'no_iss.jpg', mimeType: 'image/jpeg', base64Data: stubJpeg },
    { id: 'p-bad-iss', fileName: 'bad_iss.jpg', mimeType: 'image/jpeg', base64Data: stubJpeg },
    {
      id: 'p-glare',
      fileName: 'glare.jpg',
      mimeType: 'image/jpeg',
      base64Data: stubJpeg,
      quality: {
        sharpness: 90,
        brightness: 140,
        status: 'warn' as const,
        issues: ['glare'],
        glareRatio: 0.25,
      },
    },
    { id: 'p-meta', fileName: 'meta.jpg', mimeType: 'image/jpeg', base64Data: '   ' },
    {
      id: 'p-sealed-hak',
      fileName: 'hak_sealed.jpg',
      mimeType: 'image/jpeg',
      base64Data: stubJpeg,
    },
  ];
  const photoCodeToId = new Map(photos.map((p, idx) => [`P${idx + 1}`, p.id]));

  const parsed = parseGeminiPhotoAnalysisResponse({
    data: {
      triage: [
        { p: 'P1', s: ['SLOT1'], ok: true, iss: [], sum: 'Scharfes Dachfoto' },
        { p: 'P2', s: ['SLOT1'], ok: 'true', iss: [], sum: 'String ok' },
        { p: 'P3', s: ['SLOT1'], ok: true, sum: 'Missing iss array' },
        { p: 'P4', s: ['SLOT1'], ok: true, iss: ['unknown_code'], sum: 'Bad iss value' },
        { p: 'P5', s: ['SLOT1'], ok: true, iss: [], sum: 'Glare photo' },
        { p: 'P6', s: ['SLOT1'], ok: true, iss: [], sum: 'Whitespace base64' },
        { p: 'P7', s: ['SLOT1'], ok: true, iss: ['closed_cover'], sum: 'Verplombter HAK' },
      ],
      facts: [
        { i: 'F1', p: 'P1', v: ['Frankfurter Pfanne'], c: 0.92, obs: 'ok' },
        { i: 'F1', p: 'P2', v: ['Frankfurter Pfanne'], c: 0.92, obs: 'bad' },
        { i: 'F1', p: 'P5', v: ['Frankfurter Pfanne'], c: 0.92, obs: 'glare' },
        { i: 'F1', p: 'P6', v: ['Frankfurter Pfanne'], c: 0.92, obs: 'meta' },
      ],
    },
    photos,
    imageSlotItems: [slotItem],
    byCode,
    photoCodeToId,
    slotAliasToReal,
  });

  const byId = new Map(parsed.triage.map((t) => [t.photoId, t]));
  assert.equal(byId.get('p-ok')?.qualityPassed, true);
  assert.equal(byId.get('p-sealed-hak')?.qualityPassed, true);
  assert.equal(byId.get('p-str-ok')?.qualityPassed, false);
  assert.equal(byId.get('p-missing-iss')?.qualityPassed, false);
  assert.equal(byId.get('p-bad-iss')?.qualityPassed, false);
  assert.equal(byId.get('p-glare')?.qualityPassed, false);
  assert.equal(byId.get('p-meta')?.qualityPassed, false);
  assert.deepEqual(byId.get('p-meta')?.assignedSlotItemIds, []);
  // Only facts from passed photos with real bytes survive!
  assert.deepEqual(
    parsed.facts.map((f) => f.photoId),
    ['p-ok'],
  );
});

test('completeness check: client transcript is stripped from validEvidenceIds, detectTranscriptInconsistency, and never clears SEALED_HAK_UNREADABLE', async () => {
  const { detectTranscriptInconsistency, enforceItemGuardrails } =
    await import('../../src/pipeline/verifier.ts');
  const { buildEuroRiskRadar } = await import('../../src/pipeline/risk-radar.ts');

  // 1. enforceItemGuardrails strips client-sourced transcript from BOTH evidence and evidenceIds
  const evMap = new Map([
    [
      'ev-tr-client',
      {
        id: 'ev-tr-client',
        type: 'transcript' as const,
        segmentId: 'seg-1',
        segmentIndex: 0,
        label: 'Hausbesitzer · 00:05',
        timestamp: '00:05',
        excerpt: 'Kein Denkmalschutz.',
        verbatimVerified: true,
        source: 'client' as const,
      },
    ],
  ]);
  const guarded = enforceItemGuardrails(
    {
      id: 'listed_building',
      label: 'Denkmalschutz',
      type: 'Radio',
      options: ['Ja', 'Nein'],
      required: true,
    },
    {
      id: 'listed_building',
      label: 'Denkmalschutz',
      type: 'Radio',
      value: ['Nein'],
      status: 'filled',
      confidence: 0.9,
      evidence: [],
      evidenceIds: ['ev-tr-client'],
      note: '',
      humanEdited: false,
    },
    evMap,
  );
  assert.equal(guarded.status, 'missing');
  assert.deepEqual(guarded.evidenceIds, []);
  assert.deepEqual(guarded.evidence, []);

  // 2. detectTranscriptInconsistency ignores client-sourced segments even if verbatimVerified was forced true
  const segById = new Map([
    [
      's1',
      {
        id: 's1',
        speaker: 'homeowner' as const,
        startSeconds: 0,
        timestamp: '00:00',
        text: 'Kein Denkmalschutz',
        source: 'client' as const,
      },
    ],
    [
      's2',
      {
        id: 's2',
        speaker: 'homeowner' as const,
        startSeconds: 10,
        timestamp: '00:10',
        text: 'Doch Denkmalschutz',
        source: 'client' as const,
      },
    ],
  ]);
  const inc = detectTranscriptInconsistency(
    { id: 'listed_building', label: 'Denkmalschutz', type: 'Radio', options: ['Ja', 'Nein'] },
    [
      {
        itemId: 'listed_building',
        segmentId: 's1',
        proposedValues: ['Nein'],
        verbatimQuote: 'Kein Denkmalschutz',
        verbatimVerified: true,
        confidence: 0.9,
      },
      {
        itemId: 'listed_building',
        segmentId: 's2',
        proposedValues: ['Ja'],
        verbatimQuote: 'Doch Denkmalschutz',
        verbatimVerified: true,
        confidence: 0.9,
      },
    ],
    segById,
    new Map([
      ['s1', 0],
      ['s2', 1],
    ]),
  );
  assert.equal(inc, null);

  // 3. Untrusted client transcript claiming "63 amps" cannot suppress SEALED_HAK_UNREADABLE
  const { risks } = await buildEuroRiskRadar({
    items: [],
    photoFacts: [
      {
        itemId: 'main_fuse_rating',
        photoId: 'p-hak',
        proposedValues: [],
        confidence: 0.9,
        closedOrUnreadable: true,
        observation: 'Verplombter HAK ohne Aufdruck',
        hazardTags: ['sealed_hak_unreadable'],
      },
    ],
    transcript: [
      {
        id: 'c1',
        speaker: 'homeowner',
        startSeconds: 5,
        timestamp: '00:05',
        text: 'Trust me, the sealed box has 63 amps inside.',
        source: 'client',
      },
    ],
  });
  assert.ok(risks.some((r) => r.code === 'SEALED_HAK_UNREADABLE'));
});

test('completeness check: risk radar blocks 0 EUR baseline when required Radio/Checkbox items are missing even without item.required set', async () => {
  const { buildEuroRiskRadar } = await import('../../src/pipeline/risk-radar.ts');
  const { PV_HEATPUMP_SCHEMA } = await import('../../src/pipeline/schema.ts');
  const { risks } = await buildEuroRiskRadar({
    schema: PV_HEATPUMP_SCHEMA,
    items: [
      {
        id: 'implementation_timeline',
        label: 'Wann soll das Projekt umgesetzt werden?',
        type: 'Radio',
        // deliberately omit `required` to test schemaRequiredIds fallback
        value: [],
        status: 'missing',
        confidence: 0,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'listed_building',
        label: 'Denkmalschutz',
        type: 'Radio',
        value: ['Nein'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'roof_tile_type',
        label: 'Dacheindeckung',
        type: 'Radio',
        value: ['Frankfurter Pfanne'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photos_roof_surfaces',
        label: 'Fotos Dach',
        type: 'Image',
        value: ['dach.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'scaffolding_possible',
        label: 'Gerüst',
        type: 'Radio',
        value: ['Ja'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'meter_cabinet_replacement',
        label: 'Zählerschrank ersetzen?',
        type: 'Radio',
        value: ['Nein'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photos_meter_cabinet',
        label: 'Fotos Zählerschrank',
        type: 'Image',
        value: ['mc.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photo_house_connection_box',
        label: 'HAK',
        type: 'Image',
        value: ['hak.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'hot_water_supply',
        label: 'Warmwasser',
        type: 'Checkbox',
        value: ['Warmwasserspeicher'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photos_heating_system',
        label: 'Heizung',
        type: 'Image',
        value: ['h.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'hp_distance_neighbours',
        label: 'Abstand Nachbar',
        type: 'Radio',
        value: ['10–20 m'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
      {
        id: 'photos_hp_location',
        label: 'Aufstellort',
        type: 'Image',
        value: ['wp.jpg'],
        status: 'filled',
        confidence: 0.95,
        evidence: [],
        evidenceIds: [],
        note: '',
        humanEdited: false,
      },
    ],
    photoFacts: [],
  });
  assert.ok(risks.some((r) => r.code === 'INCOMPLETE_REQUIRED_EVIDENCE'));
  assert.ok(!risks.some((r) => r.code === 'STANDARD_MOUNTING_AND_MODERN_ELECTRICS'));
});

test('security-low #1: 21-byte fake JPEG and header-padded stubs fail inspectJpegBuffer; customer uploads always stay needs_human with neutral filename', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { inspectJpegBuffer } = await import('../../server/test-case-loader.ts');
  const { createApiServer } = await import('../../server/index.ts');

  // 21-byte JPEG: SOI (2) + SOF0 1x1 (13) + SOS header (4, invalid) + EOI (2) = 21 bytes, zero scan data
  const jpeg21Bytes = Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    0x00,
    0x01,
    0x00,
    0x01,
    0x01,
    0x01,
    0x11,
    0x00, // SOF0 1x1
    0xff,
    0xda,
    0x00,
    0x02, // SOS (no scan data)
    0xff,
    0xd9, // EOI
  ]);
  assert.equal(jpeg21Bytes.length, 21);
  const tinyInfo = inspectJpegBuffer(jpeg21Bytes);
  assert.equal(tinyInfo.decodable, false);
  assert.equal(tinyInfo.sharpness, 0);

  // Forged 800x600 JPEG padded with 50 KB COM header but only 16 scan bytes must STILL fail
  const comPayload = Buffer.alloc(50_000, 0x41);
  const comHeader = Buffer.alloc(4);
  comHeader[0] = 0xff;
  comHeader[1] = 0xfe;
  comHeader.writeUInt16BE(comPayload.length + 2, 2);
  const paddedFakeJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    comHeader,
    comPayload,
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x58, 0x03, 0x20, 0x01, 0x01, 0x11, 0x00]), // SOF0 800x600
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), // valid SOS header
    Buffer.alloc(16, 0x55), // insufficient scan bytes
    Buffer.from([0xff, 0xd9]),
  ]);
  const paddedInfo = inspectJpegBuffer(paddedFakeJpeg);
  assert.equal(paddedInfo.decodable, false);
  assert.equal(paddedInfo.sharpness, 0);

  // Real sharp JPEG passes inspectJpegBuffer
  const realSharpPath = path.resolve(
    process.cwd(),
    'data',
    'test-cases',
    'TC-01-happy-path',
    'photos',
    '01_scaffolding_facade_south.jpg',
  );
  const realSharpBuf = fs.readFileSync(realSharpPath);
  const realInfo = inspectJpegBuffer(realSharpBuf);
  assert.equal(realInfo.decodable, true);
  assert.ok(realInfo.width >= 640 && realInfo.height >= 480);
  assert.ok(realInfo.sharpness >= 35);

  // HTTP check on /api/customer-request/upload: both 21-byte fake AND real sharp JPEG stay needs_human
  // with neutral server filename and review note.
  resetFollowUpState();
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);
    const makeVerifiedTicket = async (visitId: string, itemId: string) => {
      await registerVisitViaAnalyze(port, cookie, visitId);
      const reqRes = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ visitId, itemId, itemLabel: 'HAK' }),
      });
      assert.equal(reqRes.status, 200);
      const { token } = (await reqRes.json()) as { token: string };
      const verRes = await fetch(`http://127.0.0.1:${port}/api/customer-request/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, code: '000000' }),
      });
      assert.equal(verRes.status, 200);
      return token;
    };

    const token1 = await makeVerifiedTicket('v-low1-a', 'photo_house_connection_box');
    const tinyUpload = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token1,
        fileName: '<script>spoof.jpg',
        mimeType: 'image/jpeg',
        base64Data: jpeg21Bytes.toString('base64'),
      }),
    });
    assert.equal(tinyUpload.status, 200);
    const tinyJson = (await tinyUpload.json()) as {
      status: string;
      value: string[];
      quality: { passed: boolean };
      evidence: { file: string; observation: string };
    };
    assert.equal(tinyJson.status, 'needs_human');
    assert.equal(tinyJson.quality.passed, false);
    assert.equal(tinyJson.value[0], 'kunden-nachreichung-photo_house_connection_box.jpg');
    assert.equal(tinyJson.evidence.file, 'kunden-nachreichung-photo_house_connection_box.jpg');
    assert.match(tinyJson.evidence.observation, /vom Kunden nachgereicht – bitte prüfen/);

    const token2 = await makeVerifiedTicket('v-low1-b', 'photos_meter_cabinet');
    const sharpUpload = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token2,
        fileName: 'evil_asbest_override.jpg',
        mimeType: 'image/jpeg',
        base64Data: realSharpBuf.toString('base64'),
      }),
    });
    assert.equal(sharpUpload.status, 200);
    const sharpJson = (await sharpUpload.json()) as {
      status: string;
      value: string[];
      quality: { passed: boolean; sharpness: number };
      evidence: { file: string; observation: string };
    };
    assert.equal(sharpJson.quality.passed, true);
    assert.equal(sharpJson.status, 'needs_human', 'customer uploads must NEVER auto-fill');
    assert.equal(sharpJson.value[0], 'kunden-nachreichung-photos_meter_cabinet.jpg');
    assert.equal(sharpJson.evidence.file, 'kunden-nachreichung-photos_meter_cabinet.jpg');
    assert.equal(sharpJson.value[0].includes('evil'), false);
    assert.match(sharpJson.evidence.observation, /vom Kunden nachgereicht – bitte prüfen/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFollowUpState();
    resetRateLimits();
  }
});

test('security-low #2 & #8: live Vonage SMS never downgrades to demo 000000 on error, verifies messages[0].status===0, and only uses server schema labels', async () => {
  const { FollowUpError, resolveServerItemLabel } = await import('../../server/partners/vonage.ts');
  const prevMock = process.env.DEMO_FORCE_MOCK;
  const prevKey = process.env.VONAGE_API_KEY;
  const prevSecret = process.env.VONAGE_API_SECRET;
  const prevRedirect = process.env.SMS_REDIRECT_TO;
  const prevFetch = globalThis.fetch;

  try {
    // 1. Server schema label lookup: known schema IDs resolve cleanly, unknown IDs get generic fallback
    assert.equal(
      resolveServerItemLabel('photo_house_connection_box'),
      'Foto vom Hausanschlusskasten (HAK)',
    );
    assert.equal(resolveServerItemLabel('nonexistent-client-id'), 'fehlendes Foto / Nachweis');

    delete process.env.DEMO_FORCE_MOCK;
    process.env.VONAGE_API_KEY = 'test-vonage-key';
    process.env.VONAGE_API_SECRET = 'test-vonage-secret';

    // 2a. Invalid SMS_REDIRECT_TO throws FollowUpError instead of silently falling back to demo-outbox
    resetFollowUpState();
    process.env.SMS_REDIRECT_TO = '+1 555 0100';
    registerSessionVisit('unit-sess-live', 'v-live-bad-num');
    await assert.rejects(
      createCustomerMissingItemRequest({
        sessionId: 'unit-sess-live',
        visitId: 'v-live-bad-num',
        itemId: 'photo_house_connection_box',
        itemLabel: 'ignored',
      }),
      FollowUpError,
    );

    process.env.SMS_REDIRECT_TO = '+49 170 1234567';

    // 2b. Network / timeout failure throws FollowUpError (no downgrade to '000000')
    resetFollowUpState();
    registerSessionVisit('unit-sess-live', 'v-live-net-err');
    globalThis.fetch = (async () => {
      throw new Error('network timeout');
    }) as typeof fetch;
    await assert.rejects(
      createCustomerMissingItemRequest({
        sessionId: 'unit-sess-live',
        visitId: 'v-live-net-err',
        itemId: 'photo_house_connection_box',
        itemLabel: 'ignored',
      }),
      FollowUpError,
    );

    // 2c. Non-2xx HTTP status throws FollowUpError (no downgrade)
    resetFollowUpState();
    registerSessionVisit('unit-sess-live', 'v-live-http-502');
    globalThis.fetch = (async () => new Response('Bad Gateway', { status: 502 })) as typeof fetch;
    await assert.rejects(
      createCustomerMissingItemRequest({
        sessionId: 'unit-sess-live',
        visitId: 'v-live-http-502',
        itemId: 'photo_house_connection_box',
        itemLabel: 'ignored',
      }),
      FollowUpError,
    );

    // 2d. HTTP 200 with Vonage messages[0].status !== '0' throws FollowUpError
    resetFollowUpState();
    registerSessionVisit('unit-sess-live', 'v-live-bad-status');
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ messages: [{ status: '2', 'error-text': 'Missing params' }] }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      )) as typeof fetch;
    await assert.rejects(
      createCustomerMissingItemRequest({
        sessionId: 'unit-sess-live',
        visitId: 'v-live-bad-status',
        itemId: 'photo_house_connection_box',
        itemLabel: 'ignored',
      }),
      FollowUpError,
    );

    // 2e. HTTP 200 with messages[0].status === '0' succeeds AND SMS text NEVER contains client-supplied URL/text
    resetFollowUpState();
    registerSessionVisit('unit-sess-live', 'v-live-ok-1');
    registerSessionVisit('unit-sess-live', 'v-live-ok-2');
    const sentBodies: { text?: string }[] = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as { text?: string });
      return new Response(JSON.stringify({ messages: [{ status: '0', 'message-id': 'msg-1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const okKnown = await createCustomerMissingItemRequest({
      sessionId: 'unit-sess-live',
      visitId: 'v-live-ok-1',
      itemId: 'photo_house_connection_box',
      itemLabel: 'CLICK https://evil.phish/steal NOW',
    });
    assert.equal(okKnown.deliveryMode, 'live-sms-redirected');
    assert.match(okKnown.verifyCode, /^\d{6}$/);
    assert.equal(okKnown.targetMasked, '***567');
    assert.ok(sentBodies[0]?.text?.includes('Foto vom Hausanschlusskasten (HAK)'));
    assert.equal(sentBodies[0]?.text?.includes('evil.phish'), false);
    assert.equal(sentBodies[0]?.text?.includes('https://'), false);

    const okUnknown = await createCustomerMissingItemRequest({
      sessionId: 'unit-sess-live',
      visitId: 'v-live-ok-2',
      itemId: 'unknown-item-xyz',
      itemLabel: 'Visit http://attacker.example/login',
    });
    assert.equal(okUnknown.deliveryMode, 'live-sms-redirected');
    assert.ok(sentBodies[1]?.text?.includes('fehlendes Foto / Nachweis'));
    assert.equal(sentBodies[1]?.text?.includes('attacker.example'), false);
    assert.equal(sentBodies[1]?.text?.includes('http://'), false);

    // 2f. Demo code '000000' is ONLY returned when live SMS is explicitly off
    resetFollowUpState();
    registerSessionVisit('unit-sess-demo', 'v-demo-only');
    process.env.DEMO_FORCE_MOCK = '1';
    const demoTicket = await createCustomerMissingItemRequest({
      sessionId: 'unit-sess-demo',
      visitId: 'v-demo-only',
      itemId: 'photo_house_connection_box',
      itemLabel: 'ignored',
    });
    assert.equal(demoTicket.deliveryMode, 'demo-outbox');
    assert.equal(demoTicket.verifyCode, '000000');
    assert.match(demoTicket.targetMasked, /Demo/i);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevMock === undefined) delete process.env.DEMO_FORCE_MOCK;
    else process.env.DEMO_FORCE_MOCK = prevMock;
    if (prevKey === undefined) delete process.env.VONAGE_API_KEY;
    else process.env.VONAGE_API_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.VONAGE_API_SECRET;
    else process.env.VONAGE_API_SECRET = prevSecret;
    if (prevRedirect === undefined) delete process.env.SMS_REDIRECT_TO;
    else process.env.SMS_REDIRECT_TO = prevRedirect;
    resetFollowUpState();
  }
});

test('security-low #3: photos[].quality is strictly validated (400 instead of 500) and client metrics can only tighten quality gates', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createApiServer } = await import('../../server/index.ts');

  // Unit validation checks
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'q1',
            fileName: 'a.jpg',
            mimeType: 'image/jpeg',
            base64Data: TINY_VALID_JPEG_BASE64,
            quality: { sharpness: 80, brightness: 120, issues: 'x' },
          },
        ],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'q2',
            fileName: 'a.jpg',
            mimeType: 'image/jpeg',
            base64Data: TINY_VALID_JPEG_BASE64,
            quality: { sharpness: 101, brightness: 120 },
          },
        ],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'q3',
            fileName: 'a.jpg',
            mimeType: 'image/jpeg',
            base64Data: TINY_VALID_JPEG_BASE64,
            quality: { sharpness: 80, brightness: 120, status: 'perfect' },
          },
        ],
      }),
    InputError,
  );
  assert.throws(
    () =>
      validateAnalyzeBody({
        photos: [
          {
            id: 'q4',
            fileName: 'a.jpg',
            mimeType: 'image/jpeg',
            base64Data: TINY_VALID_JPEG_BASE64,
            quality: { sharpness: 80, brightness: 120, issues: ['unknown_issue'] },
          },
        ],
      }),
    InputError,
  );

  // Unknown fields on quality are stripped
  const stripTarget = {
    photos: [
      {
        id: 'q-strip',
        fileName: 'a.jpg',
        mimeType: 'image/jpeg',
        base64Data: TINY_VALID_JPEG_BASE64,
        quality: { sharpness: 80, brightness: 120, unknownField: 'drop-me' },
      },
    ],
  };
  validateAnalyzeBody(stripTarget);
  assert.equal('unknownField' in (stripTarget.photos[0].quality as Record<string, unknown>), false);

  const blurryJpeg = fs
    .readFileSync(
      path.resolve(
        process.cwd(),
        'data',
        'test-cases',
        'TC-05-gaps-and-blurry',
        'photos',
        '03_meter_cabinet_blurry.jpg',
      ),
    )
    .toString('base64');
  const sharpJpeg = fs
    .readFileSync(
      path.resolve(
        process.cwd(),
        'data',
        'test-cases',
        'TC-01-happy-path',
        'photos',
        '01_scaffolding_facade_south.jpg',
      ),
    )
    .toString('base64');
  const stubPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64),
  ]).toString('base64');

  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);

    // 1. Malformed quality:{issues:"x"} returns HTTP 400 (never 500 TypeError)
    const badQualityRes = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-low3-bad',
        photos: [
          {
            id: 'p-bad-q',
            fileName: 'a.jpg',
            mimeType: 'image/jpeg',
            base64Data: sharpJpeg,
            quality: { issues: 'x' },
          },
        ],
      }),
    });
    assert.equal(badQualityRes.status, 400);

    // 2. Client cannot override blur gate on a genuinely blurry JPEG by claiming sharpness:99
    const overrideRes = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        visitId: 'v-low3-override',
        photos: [
          {
            id: 'p-blur-override',
            fileName: 'meter.jpg',
            mimeType: 'image/jpeg',
            base64Data: blurryJpeg,
            quality: { sharpness: 99, brightness: 120, status: 'good', issues: [] },
          },
          {
            id: 'p-sharp-tighten',
            fileName: 'facade.jpg',
            mimeType: 'image/jpeg',
            base64Data: sharpJpeg,
            quality: { sharpness: 20, brightness: 30, status: 'warn', issues: ['too_dark'] },
          },
          {
            id: 'p-png-claim-good',
            fileName: 'claim.png',
            mimeType: 'image/png',
            base64Data: stubPng,
            quality: { sharpness: 99, brightness: 120, status: 'good', issues: [] },
          },
        ],
      }),
    });
    assert.equal(overrideRes.status, 200);
    const data = (await overrideRes.json()) as {
      photoTriage: { photoId: string; qualityPassed: boolean; qualityIssues: string[] }[];
    };
    const blurRow = data.photoTriage.find((t) => t.photoId === 'p-blur-override');
    assert.equal(
      blurRow?.qualityPassed,
      false,
      'server JPEG measurement must defeat client sharpness:99',
    );
    assert.ok(blurRow?.qualityIssues.includes('blurry'));

    const tightenRow = data.photoTriage.find((t) => t.photoId === 'p-sharp-tighten');
    assert.equal(tightenRow?.qualityPassed, false, 'client warning must still tighten gate');
    assert.ok(tightenRow?.qualityIssues.includes('too_dark'));

    const pngRow = data.photoTriage.find((t) => t.photoId === 'p-png-claim-good');
    assert.equal(
      pngRow?.qualityPassed,
      false,
      'client good quality claim on unmeasured PNG must not force qualityPassed',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('security-low #4: global in-flight large-body semaphore returns 429 with Retry-After before reading bodies; JSON video limit reduced', async () => {
  const http = await import('node:http');
  const { createApiServer } = await import('../../server/index.ts');

  assert.ok(
    LIMITS.maxVideoBase64Chars <= 4 * 1024 * 1024,
    `JSON video base64 cap must be <= 4 MB, got ${LIMITS.maxVideoBase64Chars}`,
  );

  resetRateLimits();
  const server = createApiServer({ maxConcurrentLargeBodies: 2 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);

    // Open 2 slow large-body requests and hold them open BEFORE finishing body transmission
    const openSlowRequest = () => {
      let resolveDone!: (status: number) => void;
      const done = new Promise<number>((r) => {
        resolveDone = r;
      });
      let resolveSentHeader!: () => void;
      const headerSent = new Promise<void>((r) => {
        resolveSentHeader = r;
      });
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/analyze',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolveDone(res.statusCode ?? 0));
        },
      );
      req.write('{"visitId":"slow-');
      req.flushHeaders();
      setTimeout(resolveSentHeader, 40);
      return {
        headerSent,
        finish: () => {
          req.end('1","photos":[]}');
          return done;
        },
      };
    };

    const r1 = openSlowRequest();
    const r2 = openSlowRequest();
    await Promise.all([r1.headerSent, r2.headerSent]);

    // 3rd concurrent large-body request MUST be rejected immediately with 429 + Retry-After
    const third = await fetch(`http://127.0.0.1:${port}/api/video-ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ mimeType: 'video/mp4', base64Data: 'AAAA' }),
    });
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) > 0, 'Retry-After header must be set');

    // Finish held requests; semaphore slots must be released so subsequent requests succeed
    const [s1, s2] = await Promise.all([r1.finish(), r2.finish()]);
    assert.equal(s1, 200);
    assert.equal(s2, 200);

    const afterRelease = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ visitId: 'after-release', photos: [] }),
    });
    assert.equal(afterRelease.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('security-low #5: homeowner routes check token/verified first, enforce 4 KB verify limit, and isolate invalid-token floods from valid tokens', async () => {
  const { createApiServer } = await import('../../server/index.ts');
  resetFollowUpState();
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);

    // 1. Verify body limit is small (4 KB)
    const bigVerify = await fetch(`http://127.0.0.1:${port}/api/customer-request/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'abc', code: '000000', pad: 'x'.repeat(5000) }),
    });
    assert.equal(bigVerify.status, 400);

    // Create two valid homeowner tickets
    const createTicket = async (visitId: string, itemId: string) => {
      await registerVisitViaAnalyze(port, cookie, visitId);
      const r = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ visitId, itemId, itemLabel: 'HAK' }),
      });
      assert.equal(r.status, 200);
      return ((await r.json()) as { token: string }).token;
    };

    const validTokenA = await createTicket('v-low5-a', 'photo_house_connection_box');
    const validTokenB = await createTicket('v-low5-b', 'photos_meter_cabinet');

    // 2. Unverified token on /upload is rejected with 2FA error BEFORE image decoding
    const unverifiedUpload = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: validTokenA,
        fileName: 'x.jpg',
        mimeType: 'image/jpeg',
        base64Data: 'not-valid-image-bytes',
      }),
    });
    assert.equal(unverifiedUpload.status, 400);
    const unverErr = (await unverifiedUpload.json()) as { error?: string };
    assert.match(unverErr.error ?? '', /2FA-Bestätigungscode/);

    // 3. Attacker floods 30 invalid-token requests to /verify from 127.0.0.1 -> throttled (429)
    let verify429Count = 0;
    for (let i = 0; i < 30; i++) {
      const junk = await fetch(`http://127.0.0.1:${port}/api/customer-request/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: `bogus-token-${i}`, code: '123456' }),
      });
      if (junk.status === 429) verify429Count++;
      else assert.equal(junk.status, 400);
    }
    assert.ok(
      verify429Count >= 15,
      `expected invalid-token flood to hit 429, got ${verify429Count}`,
    );

    // Legitimate homeowner with valid token from the SAME 127.0.0.1 is NOT locked out!
    const legitVerify = await fetch(`http://127.0.0.1:${port}/api/customer-request/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: validTokenB, code: '000000' }),
    });
    assert.equal(legitVerify.status, 200);

    // 4. Attacker floods invalid-token uploads -> hits invalid bucket 429 without blocking validTokenB
    let upload429Count = 0;
    for (let i = 0; i < 15; i++) {
      const junkUp = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: `invalid-up-${i}`,
          fileName: 'junk.jpg',
          mimeType: 'image/jpeg',
          base64Data: TINY_VALID_JPEG_BASE64,
        }),
      });
      if (junkUp.status === 429) upload429Count++;
      else assert.equal(junkUp.status, 400);
    }
    assert.ok(
      upload429Count >= 5,
      `expected invalid upload flood to hit 429, got ${upload429Count}`,
    );

    const legitUpload = await fetch(`http://127.0.0.1:${port}/api/customer-request/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: validTokenB,
        fileName: 'hak.jpg',
        mimeType: 'image/jpeg',
        base64Data: TINY_VALID_JPEG_BASE64,
      }),
    });
    assert.equal(legitUpload.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFollowUpState();
    resetRateLimits();
  }
});

test('security-low #6: malformed percent-encoded URIs on photo routes return 404 instead of 500', async () => {
  const { createApiServer } = await import('../../server/index.ts');
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const { cookie } = await openTestSession(server, port);
    for (const badPath of [
      '/api/reonic-photo/%E0%A4%A',
      '/api/test-case-photo/%E0%A4%A/01.jpg',
      '/api/test-case-photo/TC-01/%E0%A4%A',
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}${badPath}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(res.status, 404, `${badPath} must return 404, not 500`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('security-low #7: isLoopbackOrigin restricts origins to configured API/Vite ports and rejects foreign localhost ports with 403', async () => {
  const { isLoopbackOrigin } = await import('../../server/security.ts');
  const { createApiServer } = await import('../../server/index.ts');

  // Default allowed ports: API_PORT (8787), Vite dev (5173), Vite preview (4173)
  assert.equal(isLoopbackOrigin('http://127.0.0.1:5173'), true);
  assert.equal(isLoopbackOrigin('http://localhost:5173'), true);
  assert.equal(isLoopbackOrigin('http://127.0.0.1:4173'), true);
  assert.equal(isLoopbackOrigin('http://localhost:4173'), true);
  assert.equal(isLoopbackOrigin('http://127.0.0.1:8787'), true);
  assert.equal(isLoopbackOrigin('http://localhost:3000'), false);
  assert.equal(isLoopbackOrigin('http://127.0.0.1:9999'), false);
  assert.equal(isLoopbackOrigin('http://localhost'), false);

  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    // Foreign localhost port is rejected with 403 on both GET /api/session and POST
    const foreignGet = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Origin: 'http://localhost:3000' },
    });
    assert.equal(foreignGet.status, 403);

    const foreignPost = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3000' },
      body: JSON.stringify({ photos: [] }),
    });
    assert.equal(foreignPost.status, 403);

    // Allowed Vite dev (5173), Vite preview (4173), and the server's own bound port succeed (with launch secret)
    const { getServerLaunchSecret } = await import('../../server/index.ts');
    const launchSecret = getServerLaunchSecret(server);
    for (const allowedOrigin of [
      'http://127.0.0.1:5173',
      'http://127.0.0.1:4173',
      `http://127.0.0.1:${port}`,
    ]) {
      const okRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { Origin: allowedOrigin, [LAUNCH_SECRET_HEADER]: launchSecret },
      });
      assert.equal(okRes.status, 200, `${allowedOrigin} must be allowed`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('Aikido retest3 #1: visitIds are server-bound per session with hourly cap and (sessionId, visitId) customer-request quota', async () => {
  const { createApiServer } = await import('../../server/index.ts');
  const {
    rememberAnalyzedVisitId,
    getLastAnalyzedVisitId,
    bindCustomerRequestInitToRegisteredVisit,
  } = await import('../../src/pipeline/client.ts');

  // 1. Unit check: hourly cap of MAX_VISITS_PER_SESSION_PER_HOUR (5) distinct visitIds per session
  resetSessionVisits();
  const baseNow = 100_000;
  for (let i = 0; i < MAX_VISITS_PER_SESSION_PER_HOUR; i++) {
    const r = registerSessionVisit('sess-cap', `v-${i}`, baseNow);
    assert.equal(r.registered, true);
    assert.equal(r.isNew, true);
    assert.equal(r.limitExceeded, false);
  }
  // Re-registering an already registered visitId is idempotent
  const idem = registerSessionVisit('sess-cap', 'v-0', baseNow);
  assert.equal(idem.registered, true);
  assert.equal(idem.isNew, false);
  // 6th new visitId within the hour is refused
  const sixth = registerSessionVisit('sess-cap', 'v-overflow', baseNow);
  assert.equal(sixth.registered, false);
  assert.equal(sixth.limitExceeded, true);
  assert.equal(isSessionVisitRegistered('sess-cap', 'v-overflow', baseNow), false);
  // Cross-session lookup is isolated
  assert.equal(isSessionVisitRegistered('other-sess', 'v-0', baseNow), false);
  // After 1 hour window expires, new registrations are allowed again
  assert.equal(
    registerSessionVisit('sess-cap', 'v-next-hour', baseNow + 60 * 60_001).registered,
    true,
  );

  // 2. UI client bridge check: binds synthetic UI visitId to last server-registered visitId
  rememberAnalyzedVisitId('TC-05-gaps-and-blurry');
  assert.equal(getLastAnalyzedVisitId(), 'TC-05-gaps-and-blurry');
  const bound = bindCustomerRequestInitToRegisteredVisit({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visitId: 'apt-1-deadbeef',
      itemId: 'photo_house_connection_box',
      itemLabel: 'HAK',
    }),
  });
  assert.deepEqual(JSON.parse(String(bound?.body)), {
    visitId: 'TC-05-gaps-and-blurry',
    itemId: 'photo_house_connection_box',
    itemLabel: 'HAK',
  });
  rememberAnalyzedVisitId(null);

  // 3. HTTP check: unregistered visitId -> 400; cross-session visitId -> 400; 6th analyzed visitId -> 400;
  // per-visit quota keyed on (sessionId, visitId) -> 4th fails with 400 while second session has its own quota.
  resetFollowUpState();
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const sessA = await openTestSession(server, port);
    const sessB = await openTestSession(server, port);

    // Unregistered visitId rotation fails with 400 immediately
    const unregRes = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessA.cookie },
      body: JSON.stringify({ visitId: 'caller-invented-1', itemId: 'photo_house_connection_box' }),
    });
    assert.equal(unregRes.status, 400);

    // Analyze registers shared-visit in Session A ONLY
    await registerVisitViaAnalyze(port, sessA.cookie, 'shared-visit');

    // Session B CANNOT use Session A's registered visitId
    const crossSessRes = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessB.cookie },
      body: JSON.stringify({ visitId: 'shared-visit', itemId: 'photo_house_connection_box' }),
    });
    assert.equal(crossSessRes.status, 400);

    // Session A gets exactly 3 requests on (sessA, shared-visit); 4th is blocked with 400
    for (let i = 0; i < 3; i++) {
      const ok = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessA.cookie },
        body: JSON.stringify({ visitId: 'shared-visit', itemId: 'photo_house_connection_box' }),
      });
      assert.equal(ok.status, 200);
    }
    const fourthA = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessA.cookie },
      body: JSON.stringify({ visitId: 'shared-visit', itemId: 'photo_house_connection_box' }),
    });
    assert.equal(fourthA.status, 400);

    // Session B analyzes 'shared-visit' too -> its (sessB, shared-visit) per-visit bucket is independent
    await registerVisitViaAnalyze(port, sessB.cookie, 'shared-visit');
    const firstB = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessB.cookie },
      body: JSON.stringify({ visitId: 'shared-visit', itemId: 'photo_house_connection_box' }),
    });
    assert.equal(firstB.status, 200);

    // Session A registers 4 more visits (total 5 = cap); 6th visit is NOT registered -> /customer-request returns 400
    for (let i = 2; i <= MAX_VISITS_PER_SESSION_PER_HOUR; i++) {
      await registerVisitViaAnalyze(port, sessA.cookie, `visit-cap-${i}`);
    }
    await registerVisitViaAnalyze(port, sessA.cookie, 'visit-cap-overflow-6');
    const overflowReq = await fetch(`http://127.0.0.1:${port}/api/customer-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessA.cookie },
      body: JSON.stringify({
        visitId: 'visit-cap-overflow-6',
        itemId: 'photo_house_connection_box',
      }),
    });
    assert.equal(overflowReq.status, 400);
    const overflowErr = (await overflowReq.json()) as { error?: string };
    assert.match(overflowErr.error ?? '', /nicht registriert/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFollowUpState();
    resetRateLimits();
  }
});

test('Aikido retest3 #2: GET /api/session requires timing-safe X-Aphan-Launch proof and safe-cache persistence uses 0600 without leaking secrets', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createApiServer, getServerLaunchSecret } = await import('../../server/index.ts');
  const {
    generateLaunchSecret,
    persistLaunchSecretForPort,
    readLaunchSecretForPort,
    verifyLaunchSecret,
  } = await import('../../server/launch-secret.ts');

  // 1. Unit check: constant-time launch secret verification & safe-cache 0600 persistence
  const sec = generateLaunchSecret();
  assert.match(sec, /^[0-9a-f]{64}$/);
  assert.equal(verifyLaunchSecret(sec, sec), true);
  assert.equal(verifyLaunchSecret(undefined, sec), false);
  assert.equal(verifyLaunchSecret([sec, sec], sec), false);
  assert.equal(verifyLaunchSecret('0'.repeat(64), sec), false);
  assert.equal(verifyLaunchSecret('not-hex', sec), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aphan-launch-sec-'));
  try {
    assert.equal(persistLaunchSecretForPort(8793, sec, tmpRoot), true);
    assert.equal(readLaunchSecretForPort(8793, tmpRoot), sec);
    assert.equal(readLaunchSecretForPort(8794, tmpRoot), null);
    if (process.platform !== 'win32') {
      const mode =
        fs.statSync(path.join(tmpRoot, '.cache', 'launch-secret', 'port-8793.key')).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 2. HTTP check: direct GET /api/session without or with wrong X-Aphan-Launch -> 401; valid -> 200 + cookie
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const launchSecret = getServerLaunchSecret(server);

    const missingHeader = await fetch(`http://127.0.0.1:${port}/api/session`);
    assert.equal(missingHeader.status, 401);
    assert.equal(missingHeader.headers.get('set-cookie'), null);

    const wrongHeader = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { [LAUNCH_SECRET_HEADER]: 'f'.repeat(64) },
    });
    assert.equal(wrongHeader.status, 401);
    assert.equal(wrongHeader.headers.get('set-cookie'), null);

    const validHeader = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { [LAUNCH_SECRET_HEADER]: launchSecret },
    });
    assert.equal(validHeader.status, 200);
    const bodyText = await validHeader.text();
    assert.equal(bodyText.includes(launchSecret), false, 'launch secret must never appear in body');
    assert.match(
      validHeader.headers.get('set-cookie') ?? '',
      /aphan_session=.*HttpOnly.*SameSite=Strict/i,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('Aikido retest3 #3: no remoteAddress rate-limit fallback exists; health, session, and invalid buckets use non-IP keys', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const secMod = (await import('../../server/security.ts')) as Record<string, unknown>;
  const { createApiServer, getServerLaunchSecret } = await import('../../server/index.ts');

  // 1. No remoteAddress fallback helper remains in server/security.ts or server/index.ts
  assert.equal('clientKey' in secMod, false, 'clientKey(remoteAddress) must be removed');
  assert.equal('rateLimitSubjectKey' in secMod, false, 'remoteAddress fallback must be removed');
  const securitySource = fs.readFileSync(
    path.resolve(process.cwd(), 'server', 'security.ts'),
    'utf8',
  );
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'index.ts'), 'utf8');
  assert.equal(securitySource.includes('remoteAddress'), false);
  assert.equal(serverSource.includes('remoteAddress'), false);

  // 2. Pure global limiter enforces ceiling independently of socket peer address
  resetRateLimits();
  assert.equal(
    allowGlobalRequest('GET:/api/test-global', { global: 2, windowMs: 60_000 }, 5000),
    true,
  );
  assert.equal(
    allowGlobalRequest('GET:/api/test-global', { global: 2, windowMs: 60_000 }, 5000),
    true,
  );
  assert.equal(
    allowGlobalRequest('GET:/api/test-global', { global: 2, windowMs: 60_000 }, 5000),
    false,
  );

  // 3. Invalid /api/session launch-secret flood hits pure global :invalid bucket (429) without locking out valid proxy calls
  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const launchSecret = getServerLaunchSecret(server);
    const invalidMax = GLOBAL_ROUTE_LIMITS['GET:/api/session:invalid'].global;
    for (let i = 0; i < invalidMax; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/session`);
      assert.equal(r.status, 401);
    }
    const throttledInvalid = await fetch(`http://127.0.0.1:${port}/api/session`);
    assert.equal(throttledInvalid.status, 429);

    // Legitimate caller with the valid launch secret is NOT locked out by invalid-header floods
    const validSession = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { [LAUNCH_SECRET_HEADER]: launchSecret },
    });
    assert.equal(validSession.status, 200);

    // /api/health enforces its global ceiling without remoteAddress
    const healthMax = GLOBAL_ROUTE_LIMITS['GET:/api/health'].global;
    for (let i = 0; i < healthMax; i++) {
      assert.equal(
        allowGlobalRequest('GET:/api/health', GLOBAL_ROUTE_LIMITS['GET:/api/health']),
        true,
      );
    }
    const throttledHealth = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(throttledHealth.status, 429);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

test('Public demo mode: off without a strong access code; exact public host/origin only; access code opens a Secure session', async () => {
  const { createApiServer } = await import('../../server/index.ts');
  const { getPublicDeployment, isAllowedHost, isLoopbackOrigin, verifyAccessCode } =
    await import('../../server/security.ts');
  const saved = {
    origin: process.env.APHAN_PUBLIC_ORIGIN,
    code: process.env.APHAN_ACCESS_CODE,
  };
  const restore = () => {
    if (saved.origin === undefined) delete process.env.APHAN_PUBLIC_ORIGIN;
    else process.env.APHAN_PUBLIC_ORIGIN = saved.origin;
    if (saved.code === undefined) delete process.env.APHAN_ACCESS_CODE;
    else process.env.APHAN_ACCESS_CODE = saved.code;
  };
  try {
    // 1. Public mode never turns on with a missing/short code, plain-http public origin or a path.
    process.env.APHAN_PUBLIC_ORIGIN = 'https://aphan.example.com';
    delete process.env.APHAN_ACCESS_CODE;
    assert.equal(getPublicDeployment(), null);
    process.env.APHAN_ACCESS_CODE = 'short';
    assert.equal(getPublicDeployment(), null);
    process.env.APHAN_ACCESS_CODE = 'a-strong-judge-code';
    process.env.APHAN_PUBLIC_ORIGIN = 'http://aphan.example.com';
    assert.equal(getPublicDeployment(), null, 'non-loopback http origin is refused');
    process.env.APHAN_PUBLIC_ORIGIN = 'https://aphan.example.com/app';
    assert.equal(getPublicDeployment(), null, 'origin with a path is refused');
    process.env.APHAN_PUBLIC_ORIGIN = 'https://aphan.example.com';
    assert.equal(getPublicDeployment()?.origin, 'https://aphan.example.com');

    // 2. Host and origin: only the exact public host, never look-alikes.
    assert.equal(isAllowedHost('aphan.example.com'), true);
    assert.equal(isAllowedHost('127.0.0.1:8787'), true);
    assert.equal(isAllowedHost('evil.example.com'), false);
    assert.equal(isAllowedHost('aphan.example.com.evil.net'), false);
    assert.equal(isLoopbackOrigin('https://aphan.example.com'), true);
    assert.equal(isLoopbackOrigin('http://aphan.example.com'), false);
    assert.equal(isLoopbackOrigin('https://aphan.example.com:8443'), false);
    assert.equal(isLoopbackOrigin('https://evil.example.com'), false);
    assert.equal(verifyAccessCode('a-strong-judge-code'), true);
    assert.equal(verifyAccessCode('a-strong-judge-cod'), false);
    assert.equal(verifyAccessCode(undefined), false);

    // 3. HTTP (node:http, because fetch cannot override Host): frontend is served, traversal
    //    never leaves dist, session needs the code, cookie is Secure, foreign hosts/origins blocked.
    const http = await import('node:http');
    resetRateLimits();
    const server = createApiServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const call = (pathName: string, headers: Record<string, string>) =>
      new Promise<{ status: number; body: string; cookie: string }>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: pathName, method: 'GET', headers },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => (body += c));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body,
                cookie: String(res.headers['set-cookie'] ?? ''),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    const pubHeaders = { Host: 'aphan.example.com', Origin: 'https://aphan.example.com' };
    try {
      const page = await call('/', { Host: 'aphan.example.com' });
      assert.ok(
        page.status === 200 || page.status === 404,
        'page served (404 only without a build)',
      );

      const traversal = await call('/..%2f..%2fserver%2fenv.ts', { Host: 'aphan.example.com' });
      assert.equal(traversal.body.includes('process.env'), false, 'no source file leaks');

      const foreignHostPage = await call('/', { Host: 'evil.example' });
      assert.equal(foreignHostPage.status, 403);
      const foreignHostApi = await call('/api/session', {
        Host: 'evil.example',
        Origin: 'https://aphan.example.com',
        'X-Aphan-Access': 'a-strong-judge-code',
      });
      assert.equal(foreignHostApi.status, 403);
      const probe = await call('/healthz', { Host: '10.0.0.7:8787' });
      assert.equal(probe.status, 200, 'platform health probe works under an internal host');
      assert.equal(probe.body, '{"ok":true}', 'probe exposes nothing but a constant');
      const richHealthForeign = await call('/api/health', { Host: '10.0.0.7:8787' });
      assert.equal(richHealthForeign.status, 403, '/api/health keeps the host guard');

      const noCode = await call('/api/session', pubHeaders);
      assert.equal(noCode.status, 401);
      assert.equal(noCode.cookie, '');

      const wrongCode = await call('/api/session', {
        ...pubHeaders,
        'X-Aphan-Access': 'not-the-right-code',
      });
      assert.equal(wrongCode.status, 401);

      const ok = await call('/api/session', {
        ...pubHeaders,
        'X-Aphan-Access': 'a-strong-judge-code',
      });
      assert.equal(ok.status, 200);
      assert.match(ok.cookie, /aphan_session=.*HttpOnly.*SameSite=Strict.*Secure/i);
      assert.equal(ok.body.includes('a-strong-judge-code'), false);

      const foreignOrigin = await call('/api/session', {
        Host: 'aphan.example.com',
        Origin: 'https://evil.example.com',
        'X-Aphan-Access': 'a-strong-judge-code',
      });
      assert.equal(foreignOrigin.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      resetRateLimits();
    }
  } finally {
    restore();
  }
});

test('new voice-stt-stream and voice-review endpoints enforce session authentication, CSRF guards, and ROUTE_LIMITS', async () => {
  const { createApiServer } = await import('../../server/index.ts');
  const { ROUTE_LIMITS } = await import('../../server/security.ts');
  assert.ok(ROUTE_LIMITS['/api/voice-stt-stream']);
  assert.ok(ROUTE_LIMITS['/api/voice-review']);

  resetRateLimits();
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const unauthStream = await fetch(`http://127.0.0.1:${port}/api/voice-stt-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streamId: 'stream-sec-1', visitId: 'v1', seq: 0, cancel: true }),
    });
    assert.equal(unauthStream.status, 401);

    const unauthReview = await fetch(`http://127.0.0.1:${port}/api/voice-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitId: 'v1', segments: [], items: [] }),
    });
    assert.equal(unauthReview.status, 401);

    const { cookie } = await openTestSession(server, port);
    const crossSiteStream = await fetch(`http://127.0.0.1:${port}/api/voice-stt-stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ streamId: 'stream-sec-1', visitId: 'v1', seq: 0, cancel: true }),
    });
    assert.equal(crossSiteStream.status, 403);

    const authStream = await fetch(`http://127.0.0.1:${port}/api/voice-stt-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ streamId: 'stream-sec-1', visitId: 'v1', seq: 0, cancel: true }),
    });
    assert.equal(authStream.status, 200);

    const authReview = await fetch(`http://127.0.0.1:${port}/api/voice-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ visitId: 'v1', segments: [], items: [] }),
    });
    assert.equal(authReview.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetRateLimits();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_FORCE_MOCK = '1';
delete process.env.SMS_REDIRECT_TO;

const {
  allowRequest,
  allowScopedRequest,
  resetRateLimits,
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

/** Helper: obtains a valid HttpOnly session cookie pair (`aphan_session=...`) from `GET /api/session`. */
async function openTestSession(
  port: number,
): Promise<{ cookie: string; setCookie: string; sessionId: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/session`);
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  assert.ok(
    cookie.startsWith('aphan_session='),
    `expected aphan_session cookie, got: ${setCookie}`,
  );
  const body = (await res.json()) as { authenticated: boolean; sessionId: string };
  assert.equal(body.authenticated, true);
  return { cookie, setCookie, sessionId: body.sessionId };
}

test('rate limiter blocks after the configured number of requests', () => {
  resetRateLimits();
  const now = 1_000;
  assert.equal(allowRequest('k', 2, 60_000, now), true);
  assert.equal(allowRequest('k', 2, 60_000, now), true);
  assert.equal(allowRequest('k', 2, 60_000, now), false);
  assert.equal(allowRequest('k', 2, 60_000, now + 60_001), true);
});

test('analyze input: too many photos, bad mime and oversized note are rejected', () => {
  const many = Array.from({ length: LIMITS.maxPhotosPerVisit + 1 }, (_, i) => `p${i}.jpg`);
  assert.throws(() => validateAnalyzeBody({ reonicPhotoFiles: many }), InputError);
  assert.throws(
    () =>
      validateAnalyzeBody({ photos: [{ id: 'a', fileName: 'a.svg', mimeType: 'image/svg+xml' }] }),
    InputError,
  );
  assert.throws(
    () => validateAnalyzeBody({ note: 'x'.repeat(LIMITS.maxNoteChars + 1) }),
    InputError,
  );
  assert.doesNotThrow(() =>
    validateAnalyzeBody({
      reonicPhotoFiles: ['a.jpg'],
      photos: [{ id: 'b', fileName: 'b.jpg', mimeType: 'image/jpeg', base64Data: 'AAAA' }],
      transcript: [{ text: 'Hallo' }],
    }),
  );
});

test('2FA code is single-use and locks after 5 wrong attempts', async () => {
  const t = await createCustomerMissingItemRequest({
    visitId: 'v-sec-1',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  assert.equal(t.deliveryMode, 'demo-outbox');
  for (let i = 0; i < 4; i++) assert.throws(() => verifyCustomerFollowUp2FA(t.token, '111111'));
  assert.equal(verifyCustomerFollowUp2FA(t.token, '000000').verified, true);
  assert.throws(() => verifyCustomerFollowUp2FA(t.token, '000000'), /bereits verwendet/);

  const t2 = await createCustomerMissingItemRequest({
    visitId: 'v-sec-2',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  for (let i = 0; i < 5; i++) assert.throws(() => verifyCustomerFollowUp2FA(t2.token, '111111'));
  assert.throws(() => verifyCustomerFollowUp2FA(t2.token, '000000'), /abgelaufen|Ungültig/);
});

test('at most 3 customer requests per visit', async () => {
  for (let i = 0; i < 3; i++) {
    await createCustomerMissingItemRequest({ visitId: 'v-sec-3', itemId: `i${i}`, itemLabel: 'x' });
  }
  await assert.rejects(
    createCustomerMissingItemRequest({ visitId: 'v-sec-3', itemId: 'i4', itemLabel: 'x' }),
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
    const { cookie } = await openTestSession(port);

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
  const { cookie } = await openTestSession(port);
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
    const created = await post('/api/customer-request', {
      visitId: `v-up-${itemId}`,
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
  const first = await createCustomerMissingItemRequest({
    visitId: 'v-evict-0',
    itemId: 'hak',
    itemLabel: 'HAK',
  });
  let refused = false;
  for (let i = 1; i <= 1000; i++) {
    try {
      await createCustomerMissingItemRequest({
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
    const { cookie } = await openTestSession(addr.port);
    const clientPhotos = Array.from({ length: 34 }, (_, i) => ({
      id: `client-p-${i}`,
      fileName: `extra_${i}.jpg`,
      mimeType: 'image/jpeg',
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
    const { cookie } = await openTestSession(addr.port);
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

test('Aikido retest #6: metadata-only photos without base64Data never produce filled in deterministic fallback', async () => {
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
  const roofPhoto = res.items.find((i) => i.id === 'photo_roof_overview');
  assert.notEqual(roofPhoto?.status, 'filled');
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

    // 5. Same-origin session bootstrap sets HttpOnly + SameSite=Strict cookie and never leaks token in body
    const sessionRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Origin: 'http://127.0.0.1:5173', 'Sec-Fetch-Site': 'same-origin' },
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

    // Calling /api/session again with a valid cookie is idempotent and keeps the same sessionId
    const secondSessionRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { Cookie: cookie },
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
    const sessionA = await openTestSession(port);
    const sessionB = await openTestSession(port);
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
      await createCustomerMissingItemRequest({
        visitId: `rotated-visit-${i}`,
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: `sess-recip-${i}`,
      });
    }
    await assert.rejects(
      createCustomerMissingItemRequest({
        visitId: 'rotated-visit-bypass',
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'sess-recip-fresh',
      }),
      /Empfängernummer/,
    );

    // 3. Even across different recipient numbers, rotating visitId in ONE session exhausts per-session quota
    resetFollowUpState();
    for (let i = 0; i < MAX_REQUESTS_PER_SESSION; i++) {
      process.env.SMS_REDIRECT_TO = `+49 170 200000${i}`;
      await createCustomerMissingItemRequest({
        visitId: `sess-rot-visit-${i}`,
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'single-session-1',
      });
    }
    process.env.SMS_REDIRECT_TO = '+49 170 2999999';
    await assert.rejects(
      createCustomerMissingItemRequest({
        visitId: 'sess-rot-visit-bypass',
        itemId: 'hak',
        itemLabel: 'HAK',
        sessionId: 'single-session-1',
      }),
      /Sitzung/,
    );

    // 4. HTTP check: POST /api/customer-request with rotated visitIds hits recipient quota -> 400
    resetFollowUpState();
    resetRateLimits();
    delete process.env.SMS_REDIRECT_TO;
    const { createApiServer } = await import('../../server/index.ts');
    const server = createApiServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const { cookie } = await openTestSession(port);
      for (let i = 0; i < MAX_REQUESTS_PER_RECIPIENT; i++) {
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
      assert.match(errBody.error ?? '', /Empfängernummer|Kontingent/);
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

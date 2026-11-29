import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_FORCE_MOCK = '1';
delete process.env.SMS_REDIRECT_TO;

const {
  allowRequest,
  resetRateLimits,
  validateAnalyzeBody,
  validateCombinedPhotos,
  InputError,
  LIMITS,
} = await import('../../server/security.ts');
const { createCustomerMissingItemRequest, verifyCustomerFollowUp2FA } =
  await import('../../server/partners/vonage.ts');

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
  const { createApiServer } = await import('../../server/index.ts');
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const crossSite = await fetch(`http://127.0.0.1:${port}/api/voice-warning`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ text: 'test' }),
    });
    assert.equal(crossSite.status, 403);

    const traversal = await fetch(
      `http://127.0.0.1:${port}/api/test-case-photo/TC-01-happy-path/..%2Fexpected.json`,
    );
    assert.equal(traversal.status, 404);

    const reonicTraversal = await fetch(
      `http://127.0.0.1:${port}/api/reonic-photo/..%2Fchecklist.example.en.json`,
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
  const server = createApiServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const post = (route: string, body: unknown) =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const verifiedToken = async (itemId: string) => {
    const created = await post('/api/customer-request', {
      visitId: `v-up-${itemId}`,
      itemId,
      itemLabel: 'HAK',
    });
    const { token } = (await created.json()) as { token: string };
    const ok = await post('/api/customer-request/verify', { token, code: '000000' });
    assert.equal(ok.status, 200);
    return token;
  };
  try {
    const fake = await post('/api/customer-request/upload', {
      token: await verifiedToken('a'),
      fileName: 'hak.jpg',
      mimeType: 'image/jpeg',
      base64Data: Buffer.from('this is not an image at all, just text').toString('base64'),
    });
    assert.equal(fake.status, 400);

    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64),
    ]);
    const pngRes = await post('/api/customer-request/upload', {
      token: await verifiedToken('b'),
      fileName: 'hak.png',
      mimeType: 'image/png',
      base64Data: png.toString('base64'),
    });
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
    const clientPhotos = Array.from({ length: 34 }, (_, i) => ({
      id: `client-p-${i}`,
      fileName: `extra_${i}.jpg`,
      mimeType: 'image/jpeg',
    }));
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('not a real jpeg payload at all')]);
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

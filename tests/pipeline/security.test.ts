import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_FORCE_MOCK = '1';
delete process.env.SMS_REDIRECT_TO;

const { allowRequest, resetRateLimits, validateAnalyzeBody, InputError, LIMITS } =
  await import('../../server/security.ts');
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

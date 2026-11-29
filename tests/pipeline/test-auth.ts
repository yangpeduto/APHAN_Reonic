import assert from 'node:assert/strict';
import type http from 'node:http';
import { getServerLaunchSecret } from '../../server/index.ts';
import { LAUNCH_SECRET_HEADER } from '../../server/launch-secret.ts';

/**
 * Shared test helper: obtains a valid HttpOnly session cookie pair (`aphan_session=...`) from
 * `GET /api/session` by supplying the server's per-instance launch proof header.
 */
export async function openTestSession(
  server: http.Server,
  port: number,
  extraHeaders?: Record<string, string>,
): Promise<{ cookie: string; setCookie: string; sessionId: string; launchSecret: string }> {
  const launchSecret = getServerLaunchSecret(server);
  const res = await fetch(`http://127.0.0.1:${port}/api/session`, {
    headers: {
      [LAUNCH_SECRET_HEADER]: launchSecret,
      ...extraHeaders,
    },
  });
  assert.equal(res.status, 200, `expected GET /api/session to return 200, got ${res.status}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  assert.ok(
    cookie.startsWith('aphan_session='),
    `expected aphan_session cookie, got: ${setCookie}`,
  );
  const body = (await res.json()) as { authenticated: boolean; sessionId: string };
  assert.equal(body.authenticated, true);
  return { cookie, setCookie, sessionId: body.sessionId, launchSecret };
}

/** Registers a `visitId` in the authenticated session by executing `POST /api/analyze`. */
export async function registerVisitViaAnalyze(
  port: number,
  cookie: string,
  visitId: string,
): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ visitId, photos: [] }),
  });
  assert.equal(res.status, 200, `expected POST /api/analyze to return 200, got ${res.status}`);
  const body = (await res.json()) as { visitId: string };
  return body.visitId;
}

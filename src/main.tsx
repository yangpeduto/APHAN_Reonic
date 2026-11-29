import { createRoot } from 'react-dom/client';
import App from './App';
import { setAccessCodeRequired } from './apiAccess.ts';
import {
  bindCustomerRequestInitToRegisteredVisit,
  rememberAnalyzedVisitId,
} from './pipeline/client.ts';
import './styles.css';

const nativeFetch = window.fetch.bind(window);
let sessionReady = false;

// Public demo deployment: the judges' link carries the access code in the URL fragment
// (`#access=...`, never sent to any server or Referer). It is kept for this tab only and the
// fragment is removed from the address bar right away. Locally the Vite proxy handles sessions.
const ACCESS_CODE_STORAGE_KEY = 'aphan-access-code';
function readAccessCode(): string | null {
  try {
    const match = window.location.hash.match(/(?:^#|&)access=([^&]{12,128})/);
    if (match) {
      const code = decodeURIComponent(match[1]);
      window.sessionStorage.setItem(ACCESS_CODE_STORAGE_KEY, code);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return code;
    }
    return window.sessionStorage.getItem(ACCESS_CODE_STORAGE_KEY);
  } catch {
    return null;
  }
}
const accessCode = readAccessCode();
let sessionInFlight: Promise<boolean> | null = null;

function inspectSameOriginApi(input: RequestInfo | URL): { isApi: boolean; pathname: string } {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const resolved = new URL(raw, window.location.origin);
    return {
      isApi: resolved.origin === window.location.origin && resolved.pathname.startsWith('/api/'),
      pathname: resolved.pathname,
    };
  } catch {
    return { isApi: false, pathname: '' };
  }
}

function ensureApiSession(force = false, timeoutMs = 4000): Promise<boolean> {
  if (sessionReady && !force) return Promise.resolve(true);
  if (sessionInFlight) return sessionInFlight;

  sessionInFlight = (async () => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await nativeFetch('/api/session', {
        method: 'GET',
        credentials: 'same-origin',
        headers: accessCode ? { 'X-Aphan-Access': accessCode } : undefined,
        cache: 'no-store',
        signal: controller.signal,
      });
      sessionReady = res.ok;
      if (res.ok) {
        setAccessCodeRequired(false);
      } else if (res.status === 401) {
        const body = (await res.json().catch(() => null)) as {
          accessCodeRequired?: unknown;
        } | null;
        setAccessCodeRequired(body?.accessCodeRequired === true);
      }
      return res.ok;
    } catch {
      sessionReady = false;
      return false;
    } finally {
      window.clearTimeout(timer);
      sessionInFlight = null;
    }
  })();

  return sessionInFlight;
}

// Centralized same-origin fetch wrapper: transparently bootstraps and refreshes the HttpOnly
// API session cookie for all `/api/*` calls without modifying UI component files.
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const { isApi, pathname } = inspectSameOriginApi(input);
  if (!isApi || pathname === '/api/session' || pathname === '/api/health') {
    return nativeFetch(input, init);
  }

  if (!sessionReady) {
    await ensureApiSession(false);
  }

  const retryRequest = input instanceof Request ? input.clone() : null;
  const baseInit: RequestInit = init
    ? { ...init, credentials: init.credentials ?? 'same-origin' }
    : { credentials: 'same-origin' };
  const method = (
    baseInit.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase();
  const mergedInit =
    pathname === '/api/customer-request' && method === 'POST'
      ? (bindCustomerRequestInitToRegisteredVisit(baseInit) ?? baseInit)
      : baseInit;

  let res = await nativeFetch(input, mergedInit);
  if (
    res.status === 401 &&
    pathname !== '/api/customer-request/verify' &&
    pathname !== '/api/customer-request/upload'
  ) {
    const refreshed = await ensureApiSession(true);
    if (refreshed) {
      res = await nativeFetch(retryRequest ?? input, mergedInit);
    }
  }
  if (res.ok && pathname === '/api/analyze' && method === 'POST') {
    void res
      .clone()
      .json()
      .then((data: unknown) => {
        if (
          data &&
          typeof data === 'object' &&
          typeof (data as { visitId?: unknown }).visitId === 'string'
        ) {
          rememberAnalyzedVisitId((data as { visitId: string }).visitId);
        }
      })
      .catch(() => {});
  }
  return res;
};

// Bootstrap the HttpOnly session cookie before initial render (falls back cleanly when offline).
void ensureApiSession(false, 1500).finally(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});

// Only the built app installs an offline shell, never the development server.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    console.warn(
      'Offline-App-Hülle nicht verfügbar. Lokale Datenspeicherung bleibt getrennt davon.',
    );
  });
}

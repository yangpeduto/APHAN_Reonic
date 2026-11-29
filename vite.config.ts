import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { defineConfig, type Plugin } from 'vite';
import {
  LAUNCH_SECRET_ENV,
  LAUNCH_SECRET_HEADER,
  generateLaunchSecret,
  isValidLaunchSecretFormat,
  readLaunchSecretForPort,
} from './server/launch-secret.ts';

const FRONTEND_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:* ws://localhost:* http://localhost:*; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

function isPortListening(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.setTimeout(600);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    const onFail = () => {
      socket.destroy();
      resolve(false);
    };
    socket.once('error', onFail);
    socket.once('timeout', onFail);
  });
}

/** API port, same variable the server reads (`server/index.ts`). Lets a second checkout run its own pair. */
const API_PORT = Number(process.env.API_PORT || 8787);
let spawnedApiLaunchSecret: string | null = null;

function resolveProxyLaunchSecret(): string | null {
  const envSecret = process.env[LAUNCH_SECRET_ENV];
  if (isValidLaunchSecretFormat(envSecret)) return envSecret.trim();
  if (spawnedApiLaunchSecret) return spawnedApiLaunchSecret;
  return readLaunchSecretForPort(API_PORT);
}

const API_PROXY = {
  '/api': {
    target: `http://127.0.0.1:${API_PORT}`,
    changeOrigin: true,
    configure(proxy: {
      on: (
        event: string,
        listener: (
          proxyReq: {
            setHeader: (name: string, value: string) => void;
            removeHeader: (name: string) => void;
          },
          req: { url?: string; headers: Record<string, string | string[] | undefined> },
        ) => void,
      ) => void;
    }) {
      proxy.on('proxyReq', (proxyReq, req) => {
        // Strip any client-supplied launch header on every route, then attach the server-side
        // secret ONLY on same-origin `/api/session` bootstrap requests (browser never sees it).
        proxyReq.removeHeader(LAUNCH_SECRET_HEADER);
        const pathname = (req.url || '').split('?')[0];
        if (pathname !== '/api/session') return;
        const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
        if (site && site !== 'same-origin' && site !== 'none') return;
        const mode = String(req.headers['sec-fetch-mode'] ?? '').toLowerCase();
        if (mode === 'no-cors') return;
        const secret = resolveProxyLaunchSecret();
        if (secret) {
          proxyReq.setHeader(LAUNCH_SECRET_HEADER, secret);
        }
      });
    },
  },
};

function autoStartLocalApiPlugin(): Plugin {
  let apiProc: ChildProcess | null = null;

  function ensureLocalApi(httpServer?: { once: (event: string, cb: () => void) => void } | null) {
    if (process.env.APHAN_MANAGED_API === '1') return;
    void isPortListening(API_PORT).then((alreadyUp) => {
      if (alreadyUp || apiProc) return;
      const envSecret = process.env[LAUNCH_SECRET_ENV];
      const launchSecret = isValidLaunchSecretFormat(envSecret)
        ? envSecret.trim()
        : generateLaunchSecret();
      spawnedApiLaunchSecret = launchSecret;
      apiProc = spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
        cwd: process.cwd(),
        stdio: 'inherit',
        env: {
          ...process.env,
          [LAUNCH_SECRET_ENV]: launchSecret,
        },
      });
      apiProc.once('exit', () => {
        apiProc = null;
        spawnedApiLaunchSecret = null;
      });
    });

    httpServer?.once('close', () => {
      if (apiProc && !apiProc.killed) {
        apiProc.kill('SIGTERM');
        apiProc = null;
        spawnedApiLaunchSecret = null;
      }
    });
  }

  return {
    name: 'aphan-auto-api-server',
    configureServer(viteServer) {
      ensureLocalApi(viteServer.httpServer);
    },
    configurePreviewServer(previewServer) {
      ensureLocalApi(previewServer.httpServer);
    },
  };
}

// The API server only accepts browser Origins on these exact ports (server/security.ts
// getAllowedOriginPorts). strictPort makes Vite fail loudly instead of silently moving to
// 5174+ when the port is busy, which would otherwise turn every API call into a 403.
const VITE_PORT = Number(process.env.VITE_PORT || 5173);
const VITE_PREVIEW_PORT = Number(process.env.VITE_PREVIEW_PORT || 4173);

export default defineConfig({
  plugins: [autoStartLocalApiPlugin()],
  server: {
    port: VITE_PORT,
    strictPort: true,
    headers: FRONTEND_HEADERS,
    proxy: API_PROXY,
  },
  preview: {
    port: VITE_PREVIEW_PORT,
    strictPort: true,
    headers: FRONTEND_HEADERS,
    proxy: API_PROXY,
  },
});

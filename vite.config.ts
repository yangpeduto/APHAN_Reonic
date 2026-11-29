import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { defineConfig, type Plugin } from 'vite';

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

const API_PORT = Number(process.env.API_PORT || 8787);
const API_PROXY = {
  '/api': {
    target: `http://127.0.0.1:${API_PORT}`,
    changeOrigin: true,
  },
};

function autoStartLocalApiPlugin(): Plugin {
  let apiProc: ChildProcess | null = null;
  return {
    name: 'aphan-auto-api-server',
    configureServer(viteServer) {
      void isPortListening(API_PORT).then((alreadyUp) => {
        if (alreadyUp || apiProc) return;
        apiProc = spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
          cwd: process.cwd(),
          stdio: 'inherit',
          env: process.env,
        });
        apiProc.once('exit', () => {
          apiProc = null;
        });
      });

      viteServer.httpServer?.once('close', () => {
        if (apiProc && !apiProc.killed) {
          apiProc.kill('SIGTERM');
          apiProc = null;
        }
      });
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

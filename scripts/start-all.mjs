#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.resolve(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');

const launchSecret =
  typeof process.env.APHAN_LAUNCH_SECRET === 'string' &&
  /^[0-9a-f]{64}$/.test(process.env.APHAN_LAUNCH_SECRET.trim())
    ? process.env.APHAN_LAUNCH_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const sharedEnv = {
  ...process.env,
  APHAN_LAUNCH_SECRET: launchSecret,
};

const children = [
  spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: sharedEnv,
  }),
  spawn(process.execPath, [viteBin, '--host', '127.0.0.1'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...sharedEnv,
      APHAN_MANAGED_API: '1',
    },
  }),
];

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

for (const child of children) {
  child.on('exit', (code) => {
    if (!shuttingDown) shutdown(code ?? 0);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAutoMerge } from '../scripts/auto-merge.mjs';

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function setupFixtureRepo() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aphan-reonic-automerge-'));
  const remoteDir = path.join(root, 'origin.git');
  const authorDir = path.join(root, 'author');
  const runnerDir = path.join(root, 'runner');

  git(['init', '--bare', '--initial-branch=team', remoteDir], root);
  git(['clone', remoteDir, authorDir], root);
  git(['config', 'user.name', 'Test Author'], authorDir);
  git(['config', 'user.email', 'author@example.com'], authorDir);

  mkdirSync(path.join(authorDir, 'src'), { recursive: true });
  writeFileSync(path.join(authorDir, 'src', 'shared.txt'), 'base\n', 'utf8');
  writeFileSync(path.join(authorDir, 'check-flag.txt'), 'pass\n', 'utf8');
  git(['add', '.'], authorDir);
  git(['commit', '-m', 'init team'], authorDir);
  git(['push', '-u', 'origin', 'team'], authorDir);

  // Clone runner with --single-branch to verify full remote refspec fetching
  git(['clone', '--branch', 'team', '--single-branch', remoteDir, runnerDir], root);

  const checkCommand = `node -e "const fs = require('node:fs'); if (fs.readFileSync('check-flag.txt', 'utf8').trim() !== 'pass') process.exit(1);"`;

  return {
    root,
    remoteDir,
    authorDir,
    runnerDir,
    checkCommand,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('merges non-conflicting pipeline/* and ui/* branches into team and pushes', async (t) => {
  const fx = setupFixtureRepo();
  t.after(fx.cleanup);

  // Yang pushes pipeline/gemini-step
  git(['checkout', '-b', 'pipeline/gemini-step', 'team'], fx.authorDir);
  mkdirSync(path.join(fx.authorDir, 'src', 'pipeline'), { recursive: true });
  writeFileSync(
    path.join(fx.authorDir, 'src', 'pipeline', 'index.ts'),
    'export const step = 1;\n',
    'utf8',
  );
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'feat(pipeline): add step'], fx.authorDir);
  git(['push', '-u', 'origin', 'pipeline/gemini-step'], fx.authorDir);

  // Sascha pushes ui/review-card
  git(['checkout', '-b', 'ui/review-card', 'team'], fx.authorDir);
  mkdirSync(path.join(fx.authorDir, 'src', 'components'), { recursive: true });
  writeFileSync(
    path.join(fx.authorDir, 'src', 'components', 'Card.tsx'),
    'export const Card = () => null;\n',
    'utf8',
  );
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'feat(ui): add card'], fx.authorDir);
  git(['push', '-u', 'origin', 'ui/review-card'], fx.authorDir);

  const summaryPath = path.join(fx.root, 'summary.md');
  const outcome = await runAutoMerge({
    cwd: fx.runnerDir,
    checkCommand: fx.checkCommand,
    installCommand: '',
    stepSummaryPath: summaryPath,
  });

  assert.equal(outcome.pushOutcome.status, 'pushed');
  assert.equal(outcome.results.length, 2);
  assert.deepEqual(
    outcome.results.map((r: { branch: string; status: string }) => [r.branch, r.status]),
    [
      ['pipeline/gemini-step', 'merged'],
      ['ui/review-card', 'merged'],
    ],
  );

  // Verify remote team contains both files
  git(['checkout', 'team'], fx.authorDir);
  git(['pull', '--ff-only', 'origin', 'team'], fx.authorDir);
  assert.match(
    readFileSync(path.join(fx.authorDir, 'src', 'pipeline', 'index.ts'), 'utf8'),
    /step = 1/,
  );
  assert.match(
    readFileSync(path.join(fx.authorDir, 'src', 'components', 'Card.tsx'), 'utf8'),
    /Card/,
  );
  assert.match(readFileSync(summaryPath, 'utf8'), /Direkt nach `team` gepusht/);
});

test('rolls back conflicting or failing branches while keeping healthy branches merged', async (t) => {
  const fx = setupFixtureRepo();
  t.after(fx.cleanup);

  // 1. Healthy pipeline branch modifies shared.txt cleanly
  git(['checkout', '-b', 'pipeline/clean-update', 'team'], fx.authorDir);
  writeFileSync(path.join(fx.authorDir, 'src', 'shared.txt'), 'yang-change\n', 'utf8');
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'feat(pipeline): update shared'], fx.authorDir);
  git(['push', '-u', 'origin', 'pipeline/clean-update'], fx.authorDir);

  // 2. Conflicting UI branch modifies same line of shared.txt
  git(['checkout', '-b', 'ui/conflict-branch', 'team'], fx.authorDir);
  writeFileSync(
    path.join(fx.authorDir, 'src', 'shared.txt'),
    'sascha-conflicting-change\n',
    'utf8',
  );
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'feat(ui): conflicting update'], fx.authorDir);
  git(['push', '-u', 'origin', 'ui/conflict-branch'], fx.authorDir);

  // 3. Failing check branch breaks check-flag.txt
  git(['checkout', '-b', 'pitch/broken-build', 'team'], fx.authorDir);
  writeFileSync(path.join(fx.authorDir, 'check-flag.txt'), 'fail\n', 'utf8');
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'chore(pitch): break build'], fx.authorDir);
  git(['push', '-u', 'origin', 'pitch/broken-build'], fx.authorDir);

  // 4. Branch exposing VITE_API_KEY is blocked by security guard
  git(['checkout', '-b', 'ui/leaked-secret', 'team'], fx.authorDir);
  writeFileSync(
    path.join(fx.authorDir, 'src', 'leak.ts'),
    'const x = "VITE_GEMINI_API_KEY=secret";\n',
    'utf8',
  );
  git(['add', '.'], fx.authorDir);
  git(['commit', '-m', 'oops secret'], fx.authorDir);
  git(['push', '-u', 'origin', 'ui/leaked-secret'], fx.authorDir);

  const outcome = await runAutoMerge({
    cwd: fx.runnerDir,
    checkCommand: fx.checkCommand,
    installCommand: '',
  });

  assert.equal(outcome.pushOutcome.status, 'pushed');
  const byBranch = Object.fromEntries(
    outcome.results.map((r: { branch: string; status: string }) => [r.branch, r.status]),
  );
  assert.equal(byBranch['pipeline/clean-update'], 'merged');
  assert.equal(byBranch['ui/conflict-branch'], 'conflict');
  assert.equal(byBranch['pitch/broken-build'], 'check_failed');
  assert.equal(byBranch['ui/leaked-secret'], 'security_blocked');

  // Verify remote team ONLY has pipeline/clean-update and remains green
  git(['checkout', 'team'], fx.authorDir);
  git(['pull', '--ff-only', 'origin', 'team'], fx.authorDir);
  assert.equal(readFileSync(path.join(fx.authorDir, 'src', 'shared.txt'), 'utf8'), 'yang-change\n');
  assert.equal(readFileSync(path.join(fx.authorDir, 'check-flag.txt'), 'utf8'), 'pass\n');
});

test('refuses to run when local working tree has uncommitted changes', async (t) => {
  const fx = setupFixtureRepo();
  t.after(fx.cleanup);

  writeFileSync(path.join(fx.runnerDir, 'src', 'shared.txt'), 'uncommitted local work\n', 'utf8');

  await assert.rejects(
    () =>
      runAutoMerge({
        cwd: fx.runnerDir,
        checkCommand: fx.checkCommand,
        installCommand: '',
      }),
    /ungespeicherte Änderungen/,
  );
});

import { execFileSync, execSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PREFIXES = ['pipeline/', 'ui/', 'pitch/'];
const STATUS_ISSUE_MARKER = '[Auto-Merge Status]';
const FALLBACK_SYNC_BRANCH = 'orga/auto-merge-sync';

function git(args, cwd, options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

function tryGit(args, cwd) {
  try {
    return { ok: true, stdout: git(args, cwd), stderr: '' };
  } catch (error) {
    return {
      ok: false,
      stdout: String(error.stdout ?? '').trim(),
      stderr: String(error.stderr ?? error.message ?? '').trim(),
    };
  }
}

function runShell(command, cwd) {
  try {
    const stdout = execSync(command, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: stdout.trim() };
  } catch (error) {
    const combined =
      `${String(error.stdout ?? '')}\n${String(error.stderr ?? error.message ?? '')}`.trim();
    return { ok: false, output: combined };
  }
}

function tailLines(text, maxLines = 20) {
  if (!text) return '';
  const lines = text.split(/\r?\n/).filter(Boolean);
  return lines.slice(-maxLines).join('\n');
}

export function runSecurityGuard(cwd) {
  const trackedFiles = git(['ls-files'], cwd).split(/\r?\n/).filter(Boolean);

  const forbiddenPattern =
    /(^\.env($|\.(?!example))|\.key$|\.pem$|^data\/reonic-challenge\/|^data\/private\/)/;
  const forbiddenFiles = trackedFiles.filter((file) => forbiddenPattern.test(file));
  if (forbiddenFiles.length > 0) {
    return {
      ok: false,
      reason: `Geschützte Datei oder Secret im Git-Index gefunden: ${forbiddenFiles.join(', ')}`,
    };
  }

  const clientSecretPattern = /VITE_[A-Z0-9_]*(KEY|SECRET|PASSWORD|TOKEN)\s*=/;
  const candidateFiles = trackedFiles.filter(
    (file) => file === '.env.example' || file.startsWith('src/'),
  );
  for (const relPath of candidateFiles) {
    const fullPath = path.join(cwd, relPath);
    if (!existsSync(fullPath)) continue;
    const content = readFileSync(fullPath, 'utf8');
    if (clientSecretPattern.test(content)) {
      return {
        ok: false,
        reason: `Clientseitiges VITE_*-Secret in ${relPath} erkannt`,
      };
    }
  }

  return { ok: true, reason: '' };
}

function ensureGitIdentity(cwd) {
  const name = tryGit(['config', '--get', 'user.name'], cwd);
  const email = tryGit(['config', '--get', 'user.email'], cwd);
  if (!name.ok || !name.stdout) {
    git(['config', 'user.name', 'github-actions[bot]'], cwd);
  }
  if (!email.ok || !email.stdout) {
    git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], cwd);
  }
}

export function discoverCandidateBranches({
  cwd,
  remote = 'origin',
  baseBranch = 'team',
  prefixes = DEFAULT_PREFIXES,
}) {
  const rawRefs = git(
    [
      'for-each-ref',
      '--format=%(refname:short)\t%(committerdate:unix)\t%(authorname)',
      `refs/remotes/${remote}`,
    ],
    cwd,
  );

  if (!rawRefs) return [];

  const candidates = [];
  for (const line of rawRefs.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [fullRef, unixTsRaw, authorName] = line.split('\t');
    const prefixWithRemote = `${remote}/`;
    if (!fullRef.startsWith(prefixWithRemote)) continue;
    const branch = fullRef.slice(prefixWithRemote.length);

    if (branch === 'HEAD' || branch === baseBranch || branch === FALLBACK_SYNC_BRANCH) {
      continue;
    }
    if (!prefixes.some((prefix) => branch.startsWith(prefix))) {
      continue;
    }

    const aheadCountRaw = tryGit(
      ['rev-list', '--count', `${remote}/${baseBranch}..${fullRef}`],
      cwd,
    );
    const aheadCount = aheadCountRaw.ok ? Number.parseInt(aheadCountRaw.stdout, 10) : 0;
    if (!Number.isFinite(aheadCount) || aheadCount <= 0) {
      continue;
    }

    candidates.push({
      branch,
      remoteRef: fullRef,
      aheadCount,
      timestamp: Number.parseInt(unixTsRaw ?? '0', 10) || 0,
      author: authorName || 'Unbekannt',
    });
  }

  candidates.sort((a, b) => a.timestamp - b.timestamp || a.branch.localeCompare(b.branch));
  return candidates;
}

function formatMarkdownSummary({
  baseBranch,
  startSha,
  finalSha,
  dryRun,
  prefixes,
  results,
  pushOutcome,
}) {
  const shortStart = startSha.slice(0, 7);
  const shortFinal = finalSha.slice(0, 7);
  const statusLabels = {
    merged: '🟢 Gemerged',
    conflict: '⚠️ Merge-Konflikt',
    check_failed: '🔴 Check fehlgeschlagen',
    security_blocked: '🛑 Sicherheits-Guard',
  };

  const pushHeadline =
    pushOutcome.status === 'pushed'
      ? `🟢 Direkt nach \`${baseBranch}\` gepusht (\`${shortStart}\` → \`${shortFinal}\`)`
      : pushOutcome.status === 'fallback_pr'
        ? `🟡 Branch-Schutz auf \`${baseBranch}\`: Stand auf \`${FALLBACK_SYNC_BRANCH}\` gepusht${pushOutcome.prUrl ? ` ([PR öffnen](${pushOutcome.prUrl}))` : ''}`
        : pushOutcome.status === 'dry_run'
          ? `🧪 Testlauf (Dry-Run) ohne Push (\`${shortStart}\` → \`${shortFinal}\`)`
          : pushOutcome.status === 'up_to_date'
            ? `⏭️ Keine neuen, grünen Änderungen für \`${baseBranch}\` (\`${shortStart}\`)`
            : `🔴 Push fehlgeschlagen: ${pushOutcome.detail || 'Unbekannter Fehler'}`;

  const lines = [
    `## 🔄 30-Minuten Auto-Merge (\`${baseBranch}\`)`,
    '',
    `- **Ergebnis:** ${pushHeadline}`,
    `- **Geprüfte Präfixe:** ${prefixes.map((p) => `\`${p}*\``).join(', ')}`,
    `- **Modus:** ${dryRun ? 'Dry-Run (kein Push)' : 'Live-Sync'}`,
    '',
  ];

  if (results.length === 0) {
    lines.push(
      '_Aktuell sind alle passenden Remote-Branches bereits in `' + baseBranch + '` enthalten._',
      '',
    );
    return lines.join('\n');
  }

  lines.push(
    '| Branch | Autor | Commits voraus | Status | Details |',
    '| :--- | :--- | :---: | :--- | :--- |',
  );

  for (const item of results) {
    const label = statusLabels[item.status] ?? item.status;
    const cleanDetail = (item.detail || 'OK').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(
      `| \`${item.branch}\` | ${item.author} | ${item.aheadCount} | ${label} | ${cleanDetail} |`,
    );
  }
  lines.push('');

  const failedWithLogs = results.filter((r) => r.logTail);
  for (const item of failedWithLogs) {
    lines.push(
      `<details><summary>Log-Auszug für <code>${item.branch}</code></summary>`,
      '',
      '```text',
      item.logTail,
      '```',
      '</details>',
      '',
    );
  }

  return lines.join('\n');
}

async function githubRequest(endpoint, { method = 'GET', token, body } = {}) {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: response.ok, status: response.status, data };
}

async function ensureFallbackPullRequest({ repo, token, baseBranch, mergedBranches }) {
  if (!repo || !token) return null;

  const existing = await githubRequest(
    `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${FALLBACK_SYNC_BRANCH}`)}&base=${encodeURIComponent(baseBranch)}`,
    { token },
  );

  const body = [
    'Automatischer 30-Minuten-Sync der grünen Team-Branches.',
    '',
    'Enthaltene Branches:',
    ...mergedBranches.map((b) => `- \`${b}\``),
  ].join('\n');

  if (existing.ok && Array.isArray(existing.data) && existing.data.length > 0) {
    const pr = existing.data[0];
    await githubRequest(`/repos/${repo}/pulls/${pr.number}`, {
      method: 'PATCH',
      token,
      body: { body },
    });
    return pr.html_url;
  }

  const created = await githubRequest(`/repos/${repo}/pulls`, {
    method: 'POST',
    token,
    body: {
      title: `chore(auto-merge): Sync ${mergedBranches.join(', ')} nach ${baseBranch}`,
      head: FALLBACK_SYNC_BRANCH,
      base: baseBranch,
      body,
    },
  });

  if (created.ok && created.data?.html_url) {
    return created.data.html_url;
  }

  return `https://github.com/${repo}/compare/${baseBranch}...${FALLBACK_SYNC_BRANCH}?expand=1`;
}

async function syncStatusIssue({ repo, token, results, summaryMarkdown }) {
  if (!repo || !token) return;

  const problems = results.filter((r) => r.status !== 'merged');
  const openIssues = await githubRequest(`/repos/${repo}/issues?state=open&per_page=50`, { token });
  if (!openIssues.ok || !Array.isArray(openIssues.data)) return;

  const existingIssue = openIssues.data.find(
    (issue) =>
      !issue.pull_request &&
      typeof issue.title === 'string' &&
      issue.title.startsWith(STATUS_ISSUE_MARKER),
  );

  if (problems.length === 0) {
    if (existingIssue) {
      await githubRequest(`/repos/${repo}/issues/${existingIssue.number}/comments`, {
        method: 'POST',
        token,
        body: {
          body: '✅ Alle aktiven Branches wurden beim letzten 30-Minuten-Lauf konfliktfrei zusammengeführt. Dieses Status-Issue wird automatisch geschlossen.',
        },
      });
      await githubRequest(`/repos/${repo}/issues/${existingIssue.number}`, {
        method: 'PATCH',
        token,
        body: { state: 'closed' },
      });
    }
    return;
  }

  const title = `${STATUS_ISSUE_MARKER} ${problems.length} Branch(es) benötigen Aufmerksamkeit`;
  const body = [
    'Beim automatischen 30-Minuten-Merge konnte mindestens ein Branch nicht automatisch nach `team` übernommen werden (`team` selbst bleibt grün und unbeschädigt).',
    '',
    summaryMarkdown,
    '',
    '> Dieses Issue wird vom Workflow automatisch aktualisiert und geschlossen, sobald der Konflikt oder Testfehler behoben ist.',
  ].join('\n');

  if (existingIssue) {
    await githubRequest(`/repos/${repo}/issues/${existingIssue.number}`, {
      method: 'PATCH',
      token,
      body: { title, body },
    });
  } else {
    await githubRequest(`/repos/${repo}/issues`, {
      method: 'POST',
      token,
      body: { title, body },
    });
  }
}

export async function runAutoMerge({
  cwd = process.cwd(),
  remote = 'origin',
  baseBranch = 'team',
  prefixes = DEFAULT_PREFIXES,
  dryRun = false,
  checkCommand = 'npm run check',
  installCommand = 'npm ci',
  lockfileFixCommand = 'npm install --package-lock-only --ignore-scripts',
  githubRepo = process.env.GITHUB_REPOSITORY || '',
  githubToken = process.env.GITHUB_TOKEN || '',
  stepSummaryPath = process.env.GITHUB_STEP_SUMMARY || '',
} = {}) {
  const dirty = git(['status', '--porcelain'], cwd);
  if (dirty) {
    throw new Error(
      'Arbeitsverzeichnis enthält ungespeicherte Änderungen. Bitte zuerst committen/stashen oder in einem sauberen Worktree ausführen.',
    );
  }

  ensureGitIdentity(cwd);
  git(['fetch', '--prune', remote, `+refs/heads/*:refs/remotes/${remote}/*`], cwd);

  const baseRef = `${remote}/${baseBranch}`;
  const startSha = git(['rev-parse', baseRef], cwd);
  git(['checkout', '-B', baseBranch, startSha], cwd);

  const candidates = discoverCandidateBranches({ cwd, remote, baseBranch, prefixes });
  const results = [];
  let goodSha = startSha;

  for (const candidate of candidates) {
    const alreadyAncestor = tryGit(
      ['merge-base', '--is-ancestor', candidate.remoteRef, goodSha],
      cwd,
    );
    if (alreadyAncestor.ok) {
      continue;
    }

    const mergeAttempt = tryGit(
      [
        'merge',
        '--no-ff',
        '-m',
        `chore(auto-merge): merge ${candidate.branch} into ${baseBranch}`,
        candidate.remoteRef,
      ],
      cwd,
    );

    if (!mergeAttempt.ok) {
      const conflictedFiles = git(['diff', '--name-only', '--diff-filter=U'], cwd)
        .split(/\r?\n/)
        .filter(Boolean);

      let lockfileRecovered = false;
      if (
        conflictedFiles.length === 1 &&
        conflictedFiles[0] === 'package-lock.json' &&
        lockfileFixCommand
      ) {
        const checkoutTheirs = tryGit(['checkout', '--theirs', 'package-lock.json'], cwd);
        const regen = checkoutTheirs.ok
          ? runShell(lockfileFixCommand, cwd)
          : { ok: false, output: '' };
        if (regen.ok) {
          git(['add', 'package-lock.json'], cwd);
          const finishCommit = tryGit(['commit', '--no-edit'], cwd);
          lockfileRecovered = finishCommit.ok;
        }
      }

      if (!lockfileRecovered) {
        tryGit(['merge', '--abort'], cwd);
        git(['reset', '--hard', goodSha], cwd);
        git(['clean', '-fd'], cwd);
        results.push({
          ...candidate,
          status: 'conflict',
          detail:
            conflictedFiles.length > 0
              ? `Konflikt in: ${conflictedFiles.join(', ')}`
              : 'Git-Merge nicht konfliktfrei möglich',
        });
        continue;
      }
    }

    const security = runSecurityGuard(cwd);
    if (!security.ok) {
      git(['reset', '--hard', goodSha], cwd);
      git(['clean', '-fd'], cwd);
      results.push({
        ...candidate,
        status: 'security_blocked',
        detail: security.reason,
      });
      continue;
    }

    const changedFiles = git(['diff', '--name-only', goodSha, 'HEAD'], cwd)
      .split(/\r?\n/)
      .filter(Boolean);
    const depsChanged =
      changedFiles.includes('package.json') || changedFiles.includes('package-lock.json');

    if (depsChanged && installCommand) {
      const installRes = runShell(installCommand, cwd);
      if (!installRes.ok) {
        git(['reset', '--hard', goodSha], cwd);
        git(['clean', '-fd'], cwd);
        runShell(installCommand, cwd);
        results.push({
          ...candidate,
          status: 'check_failed',
          detail: 'Abhängigkeiten konnten nicht installiert werden (`npm ci`)',
          logTail: tailLines(installRes.output),
        });
        continue;
      }
    }

    const checkRes = runShell(checkCommand, cwd);
    if (!checkRes.ok) {
      git(['reset', '--hard', goodSha], cwd);
      git(['clean', '-fd'], cwd);
      if (depsChanged && installCommand) {
        runShell(installCommand, cwd);
      }
      results.push({
        ...candidate,
        status: 'check_failed',
        detail: `Qualitätsprüfung fehlgeschlagen (\`${checkCommand}\`)`,
        logTail: tailLines(checkRes.output),
      });
      continue;
    }

    goodSha = git(['rev-parse', 'HEAD'], cwd);
    results.push({
      ...candidate,
      status: 'merged',
      sha: goodSha,
      detail: `Commit \`${goodSha.slice(0, 7)}\` geprüft & übernommen`,
    });
  }

  const mergedBranches = results.filter((r) => r.status === 'merged').map((r) => r.branch);
  let pushOutcome = { status: 'up_to_date', detail: '' };

  if (goodSha !== startSha) {
    if (dryRun) {
      pushOutcome = { status: 'dry_run', detail: '' };
    } else {
      const directPush = tryGit(['push', remote, `${goodSha}:refs/heads/${baseBranch}`], cwd);
      if (directPush.ok) {
        pushOutcome = { status: 'pushed', detail: '' };
      } else {
        const fallbackPush = tryGit(
          ['push', '--force', remote, `${goodSha}:refs/heads/${FALLBACK_SYNC_BRANCH}`],
          cwd,
        );
        if (fallbackPush.ok) {
          const prUrl = await ensureFallbackPullRequest({
            repo: githubRepo,
            token: githubToken,
            baseBranch,
            mergedBranches,
          });
          pushOutcome = {
            status: 'fallback_pr',
            prUrl,
            detail: directPush.stderr,
          };
        } else {
          pushOutcome = {
            status: 'push_failed',
            detail: `${directPush.stderr} | Fallback: ${fallbackPush.stderr}`,
          };
        }
      }
    }
  }

  const summaryMarkdown = formatMarkdownSummary({
    baseBranch,
    startSha,
    finalSha: goodSha,
    dryRun,
    prefixes,
    results,
    pushOutcome,
  });

  if (stepSummaryPath) {
    appendFileSync(stepSummaryPath, `${summaryMarkdown}\n`, 'utf8');
  }

  if (!dryRun && githubRepo && githubToken) {
    await syncStatusIssue({
      repo: githubRepo,
      token: githubToken,
      results,
      summaryMarkdown,
    });
  }

  return {
    startSha,
    finalSha: goodSha,
    results,
    pushOutcome,
    summaryMarkdown,
  };
}

function parseCliArgs(argv) {
  const dryRunFlag = argv.includes('--dry-run') || process.env.AUTO_MERGE_DRY_RUN === 'true';
  const prefixArg = argv.find((arg) => arg.startsWith('--prefixes='));
  const rawPrefixes = prefixArg
    ? prefixArg.slice('--prefixes='.length)
    : process.env.AUTO_MERGE_PREFIXES || DEFAULT_PREFIXES.join(',');
  const prefixes = rawPrefixes
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.endsWith('/') ? item : `${item}/`));

  const baseArg = argv.find((arg) => arg.startsWith('--base='));
  const baseBranch = baseArg
    ? baseArg.slice('--base='.length)
    : process.env.AUTO_MERGE_BASE || 'team';

  return { dryRun: dryRunFlag, prefixes, baseBranch };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const { dryRun, prefixes, baseBranch } = parseCliArgs(process.argv.slice(2));
  try {
    const outcome = await runAutoMerge({ dryRun, prefixes, baseBranch });
    console.log(outcome.summaryMarkdown);
    if (outcome.pushOutcome.status === 'push_failed') {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('Auto-Merge abgebrochen:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

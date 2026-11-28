import type { EvalBenchmarkReport } from '../../src/pipeline/types.ts';
import { getServerConfig } from '../env.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '::1' ||
    h === '[::1]' ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

function buildSafeClickHouseUrl(rawBaseUrl: string, params: URLSearchParams): string {
  const u = new URL(rawBaseUrl);
  if (u.protocol !== 'https:' || isBlockedPrivateHost(u.hostname)) {
    throw new Error('Unsafe ClickHouse URL');
  }
  u.pathname = '/';
  u.search = params.toString();
  return u.toString();
}

async function execClickHouse(
  sql: string,
  body?: string,
  extraParams?: Record<string, string>,
): Promise<Response> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) {
    throw new Error('CLICKHOUSE_NOT_CONFIGURED');
  }
  const params = new URLSearchParams({
    database: cfg.clickhouseDatabase,
    query: sql.replace(/\s+/g, ' ').trim(),
    ...(extraParams ?? {}),
  });
  const url = buildSafeClickHouseUrl(cfg.clickhouseUrl, params);
  const auth = Buffer.from(`${cfg.clickhouseUser}:${cfg.clickhousePassword}`).toString('base64');

  const timeouts = [10000, 22000];
  let lastErr: unknown;
  for (let i = 0; i < timeouts.length; i++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'text/plain',
        },
        redirect: 'error',
        body,
        signal: AbortSignal.timeout(timeouts[i]),
      });
      if (res.ok) return res;
      if ((res.status === 502 || res.status === 503 || res.status === 504) && i === 0) {
        await sleep(1200);
        continue;
      }
      throw new Error(`ClickHouse HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
      if (i === 0) {
        await sleep(800);
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('ClickHouse request failed');
}

let tablesEnsured = false;

async function ensureTables(): Promise<void> {
  if (tablesEnsured) return;
  await execClickHouse(`
    CREATE TABLE IF NOT EXISTS reonic_eval_runs (
      ts DateTime64(3) DEFAULT now64(3),
      run_id String,
      mode LowCardinality(String),
      overall_accuracy Float64,
      conflict_recall Float64,
      hallucination_rate Float64,
      case_count UInt16,
      report_json String
    ) ENGINE = MergeTree ORDER BY ts
  `);
  await execClickHouse(`
    CREATE TABLE IF NOT EXISTS reonic_visit_runs (
      ts DateTime64(3) DEFAULT now64(3),
      visit_id String,
      schema_id String,
      mode LowCardinality(String),
      filled_count UInt16,
      conflict_count UInt16,
      missing_count UInt16,
      needs_human_count UInt16,
      risk_min_eur UInt32,
      risk_max_eur UInt32
    ) ENGINE = MergeTree ORDER BY ts
  `);
  tablesEnsured = true;
}

export async function logEvalReportToClickHouse(report: EvalBenchmarkReport): Promise<boolean> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) return false;
  try {
    await ensureTables();
    const row = JSON.stringify({
      run_id: report.runId,
      mode: report.mode,
      overall_accuracy: report.overallAccuracy,
      conflict_recall: report.conflictRecall,
      hallucination_rate: report.hallucinationRateOnMissing,
      case_count: report.cases.length,
      report_json: JSON.stringify(report),
    });
    await execClickHouse('INSERT INTO reonic_eval_runs FORMAT JSONEachRow', row);
    return true;
  } catch {
    return false;
  }
}

export async function logVisitSummaryToClickHouse(summary: {
  visitId: string;
  schemaId: string;
  mode: string;
  filledCount: number;
  conflictCount: number;
  missingCount: number;
  needsHumanCount: number;
  riskMinEur: number;
  riskMaxEur: number;
}): Promise<boolean> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) return false;
  try {
    await ensureTables();
    const row = JSON.stringify({
      visit_id: summary.visitId,
      schema_id: summary.schemaId,
      mode: summary.mode,
      filled_count: summary.filledCount,
      conflict_count: summary.conflictCount,
      missing_count: summary.missingCount,
      needs_human_count: summary.needsHumanCount,
      risk_min_eur: summary.riskMinEur,
      risk_max_eur: summary.riskMaxEur,
    });
    await execClickHouse('INSERT INTO reonic_visit_runs FORMAT JSONEachRow', row);
    return true;
  } catch {
    return false;
  }
}

export async function fetchRecentEvalRunsFromClickHouse(limit = 5): Promise<
  {
    ts: string;
    run_id: string;
    mode: string;
    overall_accuracy: number;
    conflict_recall: number;
    hallucination_rate: number;
    case_count: number;
  }[]
> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) return [];
  try {
    await ensureTables();
    const n = Number(limit);
    const safeLimit = Number.isFinite(n) ? Math.min(20, Math.max(1, Math.floor(n))) : 5;
    const res = await execClickHouse(
      'SELECT toString(ts) AS ts, run_id, mode, overall_accuracy, conflict_recall, hallucination_rate, case_count FROM reonic_eval_runs ORDER BY ts DESC LIMIT {lim:UInt8} FORMAT JSON',
      undefined,
      { param_lim: String(safeLimit) },
    );
    const parsed = (await res.json()) as { data?: unknown[] };
    return (parsed.data ?? []) as {
      ts: string;
      run_id: string;
      mode: string;
      overall_accuracy: number;
      conflict_recall: number;
      hallucination_rate: number;
      case_count: number;
    }[];
  } catch {
    return [];
  }
}

export type ClickHouseAnalyticsSummary = {
  configured: boolean;
  visits: {
    totalRuns: number;
    totalFilled: number;
    totalConflicts: number;
    totalMissing: number;
    totalNeedsHuman: number;
    avgRiskMinEur: number;
    avgRiskMaxEur: number;
    totalRiskMinEur: number;
    totalRiskMaxEur: number;
  };
  bySchemaMode: {
    schemaId: string;
    mode: string;
    runs: number;
    avgFilled: number;
    avgConflicts: number;
    avgRiskMaxEur: number;
  }[];
  evals: {
    totalRuns: number;
    avgAccuracy: number;
    avgConflictRecall: number;
    avgHallucinationRate: number;
    latestAccuracy: number | null;
  };
};

const EMPTY_ANALYTICS: ClickHouseAnalyticsSummary = {
  configured: false,
  visits: {
    totalRuns: 0,
    totalFilled: 0,
    totalConflicts: 0,
    totalMissing: 0,
    totalNeedsHuman: 0,
    avgRiskMinEur: 0,
    avgRiskMaxEur: 0,
    totalRiskMinEur: 0,
    totalRiskMaxEur: 0,
  },
  bySchemaMode: [],
  evals: {
    totalRuns: 0,
    avgAccuracy: 0,
    avgConflictRecall: 0,
    avgHallucinationRate: 0,
    latestAccuracy: null,
  },
};

export async function fetchAnalyticsSummaryFromClickHouse(): Promise<ClickHouseAnalyticsSummary> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) return EMPTY_ANALYTICS;
  try {
    await ensureTables();
    const [visitAggRes, schemaRes, evalAggRes] = await Promise.all([
      execClickHouse(`
        SELECT
          count() AS total_runs,
          sum(filled_count) AS total_filled,
          sum(conflict_count) AS total_conflicts,
          sum(missing_count) AS total_missing,
          sum(needs_human_count) AS total_needs_human,
          round(avg(risk_min_eur), 0) AS avg_risk_min_eur,
          round(avg(risk_max_eur), 0) AS avg_risk_max_eur,
          sum(risk_min_eur) AS total_risk_min_eur,
          sum(risk_max_eur) AS total_risk_max_eur
        FROM reonic_visit_runs
        FORMAT JSON
      `),
      execClickHouse(`
        SELECT
          schema_id,
          mode,
          count() AS runs,
          round(avg(filled_count), 1) AS avg_filled,
          round(avg(conflict_count), 2) AS avg_conflicts,
          round(avg(risk_max_eur), 0) AS avg_risk_max_eur
        FROM reonic_visit_runs
        GROUP BY schema_id, mode
        ORDER BY runs DESC
        LIMIT 12
        FORMAT JSON
      `),
      execClickHouse(`
        SELECT
          count() AS total_runs,
          round(avg(overall_accuracy), 4) AS avg_accuracy,
          round(avg(conflict_recall), 4) AS avg_conflict_recall,
          round(avg(hallucination_rate), 4) AS avg_hallucination_rate,
          argMax(overall_accuracy, ts) AS latest_accuracy
        FROM reonic_eval_runs
        FORMAT JSON
      `),
    ]);

    const visitJson = (await visitAggRes.json()) as { data?: Record<string, unknown>[] };
    const schemaJson = (await schemaRes.json()) as { data?: Record<string, unknown>[] };
    const evalJson = (await evalAggRes.json()) as { data?: Record<string, unknown>[] };

    const v = visitJson.data?.[0] ?? {};
    const e = evalJson.data?.[0] ?? {};
    const evalRuns = Number(e.total_runs ?? 0);

    return {
      configured: true,
      visits: {
        totalRuns: Number(v.total_runs ?? 0),
        totalFilled: Number(v.total_filled ?? 0),
        totalConflicts: Number(v.total_conflicts ?? 0),
        totalMissing: Number(v.total_missing ?? 0),
        totalNeedsHuman: Number(v.total_needs_human ?? 0),
        avgRiskMinEur: Number(v.avg_risk_min_eur ?? 0),
        avgRiskMaxEur: Number(v.avg_risk_max_eur ?? 0),
        totalRiskMinEur: Number(v.total_risk_min_eur ?? 0),
        totalRiskMaxEur: Number(v.total_risk_max_eur ?? 0),
      },
      bySchemaMode: (schemaJson.data ?? []).map((row) => ({
        schemaId: String(row.schema_id ?? ''),
        mode: String(row.mode ?? ''),
        runs: Number(row.runs ?? 0),
        avgFilled: Number(row.avg_filled ?? 0),
        avgConflicts: Number(row.avg_conflicts ?? 0),
        avgRiskMaxEur: Number(row.avg_risk_max_eur ?? 0),
      })),
      evals: {
        totalRuns: evalRuns,
        avgAccuracy: evalRuns > 0 ? Number(e.avg_accuracy ?? 0) : 0,
        avgConflictRecall: evalRuns > 0 ? Number(e.avg_conflict_recall ?? 0) : 0,
        avgHallucinationRate: evalRuns > 0 ? Number(e.avg_hallucination_rate ?? 0) : 0,
        latestAccuracy: evalRuns > 0 ? Number(e.latest_accuracy ?? 0) : null,
      },
    };
  } catch {
    return { ...EMPTY_ANALYTICS, configured: true };
  }
}

export async function probeClickHouseLive(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getServerConfig();
  if (!cfg.clickhouseUrl || !cfg.clickhousePassword) {
    return { ok: false, detail: 'No ClickHouse credentials configured' };
  }
  try {
    const res = await execClickHouse('SELECT version() FORMAT TabSeparated');
    const ver = (await res.text()).trim();
    return { ok: true, detail: `Live (ClickHouse ${ver})` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}

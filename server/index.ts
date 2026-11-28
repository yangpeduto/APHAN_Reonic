import http from 'node:http';
import { runSiteVisitPipeline } from '../src/pipeline/analyze.ts';
import { runBenchmarkSuite } from '../src/pipeline/eval.ts';
import type { InputPhoto, InputTranscriptSegment } from '../src/pipeline/types.ts';
import { getServerConfig } from './env.ts';
import { createLiveServerHooks } from './gemini-hooks.ts';
import {
  listOfficialReonicPhotos,
  loadAllServerSchemas,
  loadOfficialReonicPhotoSubset,
  loadOfficialReonicTranscript,
  resolveServerSchema,
} from './reonic-loader.ts';
import {
  fetchRecentEvalRunsFromClickHouse,
  logEvalReportToClickHouse,
  logVisitSummaryToClickHouse,
} from './partners/clickhouse.ts';
import { synthesizeBasementWarning, transcribeSoloVoiceNote } from './partners/gradium.ts';
import { createCustomerMissingItemRequest, verifyCustomerFollowUp2FA } from './partners/vonage.ts';
import {
  InputError,
  ROUTE_LIMITS,
  SECURITY_HEADERS,
  allowRequest,
  clientKey,
  validateAnalyzeBody,
} from './security.ts';

const PORT = Number(process.env.API_PORT || 8787);

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new InputError('Anfrage zu groß (max. 25 MB).');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {} as T;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InputError('JSON-Objekt erwartet.');
    }
    return parsed as T;
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError('Ungültiges JSON.');
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

export function createApiServer(): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    try {
      const limit = req.method === 'POST' ? ROUTE_LIMITS[url.pathname] : undefined;
      if (limit && !allowRequest(`${url.pathname}|${clientKey(req)}`, limit[0], limit[1])) {
        sendJson(res, 429, { error: 'Zu viele Anfragen. Bitte kurz warten.' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        const cfg = getServerConfig();
        sendJson(res, 200, {
          ok: true,
          service: 'aphan-reonic-pipeline',
          forceMock: cfg.forceMock,
          partners: {
            gemini: Boolean(cfg.geminiKey),
            gradium: Boolean(cfg.gradiumKey),
            tavily: Boolean(cfg.tavilyKey),
            vonage: Boolean(cfg.vonageKey && cfg.vonageSecret),
            clickhouse: Boolean(cfg.clickhouseUrl && cfg.clickhousePassword),
          },
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/schemas') {
        sendJson(res, 200, {
          schemas: loadAllServerSchemas(),
          officialPhotosAvailable: listOfficialReonicPhotos().length,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/reonic-dataset') {
        sendJson(res, 200, {
          photos: listOfficialReonicPhotos(),
          transcripts: ['transcript-1.json', 'transcript-2.json', 'transcript-3.json'].filter((t) =>
            Boolean(loadOfficialReonicTranscript(t)),
          ),
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        const body = await readJsonBody<{
          visitId?: string;
          schemaId?: string;
          photos?: InputPhoto[];
          reonicPhotoFiles?: string[];
          reonicTranscriptFile?: string;
          transcript?: InputTranscriptSegment[];
          note?: string;
        }>(req);
        validateAnalyzeBody(body as Record<string, unknown>);

        const loadedTranscript = body.reonicTranscriptFile
          ? (loadOfficialReonicTranscript(body.reonicTranscriptFile)?.segments ?? [])
          : [];
        const transcript: InputTranscriptSegment[] = [
          ...loadedTranscript,
          ...(body.transcript ?? []),
        ];
        if (body.note?.trim()) {
          transcript.push({
            id: 'visit-note-1',
            speaker: 'voice_note',
            startSeconds: 0,
            timestamp: 'Notiz',
            text: body.note.trim(),
          });
        }

        const loadedPhotos = body.reonicPhotoFiles?.length
          ? loadOfficialReonicPhotoSubset(body.reonicPhotoFiles)
          : [];
        const schema = resolveServerSchema(body.schemaId);
        const result = await runSiteVisitPipeline({
          visitId: body.visitId || `visit-${Date.now()}`,
          schema,
          photos: [...loadedPhotos, ...(body.photos ?? [])],
          transcript,
          hooks: createLiveServerHooks(),
        });

        await logVisitSummaryToClickHouse({
          visitId: result.visitId,
          schemaId: result.schemaId,
          mode: result.mode,
          filledCount: result.items.filter((i) => i.status === 'filled' && i.type !== 'Title')
            .length,
          conflictCount: result.items.filter((i) => i.status === 'conflict').length,
          missingCount: result.items.filter((i) => i.status === 'missing').length,
          needsHumanCount: result.items.filter((i) => i.status === 'needs_human').length,
          riskMinEur: result.totalRiskMinEur,
          riskMaxEur: result.totalRiskMaxEur,
        });

        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-note') {
        const body = await readJsonBody<{
          audioBase64?: string;
          mimeType?: string;
          fallbackText?: string;
        }>(req);
        const out = await transcribeSoloVoiceNote(body);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-warning') {
        const body = await readJsonBody<{ text?: string }>(req);
        const out = await synthesizeBasementWarning(
          body.text || 'Achtung vor Abfahrt: Foto vom Hausanschlusskasten fehlt noch.',
        );
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request') {
        const body = await readJsonBody<{
          visitId?: string;
          itemId?: string;
          itemLabel?: string;
        }>(req);
        if (!body.itemId || !body.itemLabel) {
          sendJson(res, 400, { error: 'itemId und itemLabel erforderlich.' });
          return;
        }
        const ticket = await createCustomerMissingItemRequest({
          visitId: body.visitId || 'visit-demo',
          itemId: body.itemId,
          itemLabel: body.itemLabel,
        });
        sendJson(res, 200, {
          token: ticket.token,
          visitId: ticket.visitId,
          itemId: ticket.itemId,
          deliveryMode: ticket.deliveryMode,
          targetMasked: ticket.targetMasked,
          demoCodeHint: ticket.deliveryMode === 'demo-outbox' ? '000000' : undefined,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/customer-request/verify') {
        const body = await readJsonBody<{ token?: string; code?: string }>(req);
        if (!body.token || !body.code) {
          sendJson(res, 400, { error: 'token und code erforderlich.' });
          return;
        }
        const verified = verifyCustomerFollowUp2FA(body.token, body.code);
        sendJson(res, 200, { ok: true, itemId: verified.itemId, verified: verified.verified });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/eval/run') {
        const report = await runBenchmarkSuite({
          hooks: { lookupNorm: createLiveServerHooks().lookupNorm },
          logToClickHouse: logEvalReportToClickHouse,
        });
        sendJson(res, 200, report);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/eval/history') {
        const history = await fetchRecentEvalRunsFromClickHouse(10);
        sendJson(res, 200, { history });
        return;
      }

      sendJson(res, 404, { error: `Route nicht gefunden: ${req.method} ${url.pathname}` });
    } catch (e) {
      if (e instanceof InputError) {
        sendJson(res, 400, { error: e.message });
        return;
      }
      if ((e as Error).name === 'FollowUpError') {
        sendJson(res, 400, { error: (e as Error).message });
        return;
      }
      console.error(`[api] ${req.method} ${url.pathname} failed:`, e);
      sendJson(res, 500, { error: 'Interner Fehler. Details im Server-Log.' });
    }
  });
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const server = createApiServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`APHAN Reonic API server listening on http://127.0.0.1:${PORT}`);
  });
}

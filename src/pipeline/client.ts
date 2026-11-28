import { mergeProposals, type Answer, type Media, type Visit } from '../domain.ts';
import type {
  ChecklistSchema,
  EvalBenchmarkReport,
  InputPhoto,
  InputTranscriptSegment,
  SiteVisitPipelineResult,
} from './types.ts';
import { toDomainAnswers } from './types.ts';

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function mediaToInputPhotos(mediaList: Media[]): Promise<InputPhoto[]> {
  const images = mediaList.filter((m) => m.type.startsWith('image/'));
  return Promise.all(
    images.map(async (m) => ({
      id: m.id,
      fileName: m.name,
      mimeType: m.type,
      base64Data: await blobToBase64(m.blob),
    })),
  );
}

/**
 * Frontend integration SDK for Zone 2 (`src/App.tsx`):
 * Calls `/api/analyze` and safely merges proposals without overwriting `humanEdited: true` answers!
 */
export async function analyzeVisitViaServer(params: {
  visit: Visit;
  schemaId?: string;
  transcript?: InputTranscriptSegment[];
}): Promise<{ result: SiteVisitPipelineResult; mergedAnswers: Answer[] }> {
  const photos = await mediaToInputPhotos(params.visit.media);
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visitId: params.visit.id,
      schemaId: params.schemaId,
      photos,
      transcript: params.transcript ?? [],
      note: params.visit.note,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Analyse fehlgeschlagen (HTTP ${res.status})`);
  }
  const result = (await res.json()) as SiteVisitPipelineResult;
  const proposed = toDomainAnswers(result.items);
  const existingById = new Map(params.visit.answers.map((a) => [a.id, a]));
  const alignedCurrent = proposed.map((p) => existingById.get(p.id) ?? p);
  const mergedAnswers = mergeProposals(alignedCurrent, proposed);

  return { result, mergedAnswers };
}

export async function fetchSchemasViaServer(): Promise<ChecklistSchema[]> {
  const res = await fetch('/api/schemas');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { schemas: ChecklistSchema[] };
  return data.schemas;
}

export async function speakBasementWarningViaServer(text: string): Promise<string> {
  const res = await fetch('/api/voice-warning', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { audioBase64: string; mimeType: string };
  return `data:${data.mimeType};base64,${data.audioBase64}`;
}

export async function runEvalViaServer(): Promise<EvalBenchmarkReport> {
  const res = await fetch('/api/eval/run', { method: 'POST' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as EvalBenchmarkReport;
}

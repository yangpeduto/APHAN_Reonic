import tc03Snapshot from '../../../data/test-cases/TC-03-old-meter-cabinet/live-result.json' with { type: 'json' };
import tc04Snapshot from '../../../data/test-cases/TC-04-hot-water-conflict/live-result.json' with { type: 'json' };
import {
  analyzeTestCaseViaServer,
  fetchTestCasesViaServer,
  filesToInputPhotos,
  mapPipelineResultToStudioView,
  type ServerTestCaseSummary,
  type StudioZoneId,
} from '../../pipeline/client.ts';
import type {
  InputPhoto,
  InputTranscriptSegment,
  SiteVisitPipelineResult,
} from '../../pipeline/types.ts';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
  BrainstormRisk,
  VisitScopeTag,
  ZoneId,
} from './brainstormingData.ts';

export type ConnectedCasePreset = {
  id: string;
  shortLabel: string;
  title: string;
  hasOfflineSnapshot: boolean;
};

export const CONNECTED_CASE_PRESETS: ConnectedCasePreset[] = [
  {
    id: 'demo',
    shortLabel: 'Beispiel',
    title: 'Lokaler Beispielfall (UI-Demo)',
    hasOfflineSnapshot: true,
  },
  {
    id: 'TC-04-hot-water-conflict',
    shortLabel: 'TC-04 Konflikt',
    title: 'TC-04 · Warmwasser-Widerspruch (Foto vs. Gespräch)',
    hasOfflineSnapshot: true,
  },
  {
    id: 'TC-03-old-meter-cabinet',
    shortLabel: 'TC-03 Zähler',
    title: 'TC-03 · Alter Zählerschrank & Risiko-Radar',
    hasOfflineSnapshot: true,
  },
  {
    id: 'TC-02-asbestos-roof',
    shortLabel: 'TC-02 Asbest',
    title: 'TC-02 · Asbestverdacht Faserzement-Wellplatten',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-05-gaps-and-blurry',
    shortLabel: 'TC-05 Lücken',
    title: 'TC-05 · Fehlende Pflichtfotos & Unschärfe',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-01-happy-path',
    shortLabel: 'TC-01 Komplett',
    title: 'TC-01 · Vollständige Begehung',
    hasOfflineSnapshot: false,
  },
];

const SNAPSHOT_BY_CASE_ID: Record<string, SiteVisitPipelineResult> = {
  'TC-03-old-meter-cabinet': tc03Snapshot as unknown as SiteVisitPipelineResult,
  'TC-04-hot-water-conflict': tc04Snapshot as unknown as SiteVisitPipelineResult,
};

function mapStudioZoneToUiZone(zone: StudioZoneId, idAndLabel: string): ZoneId {
  if (zone === 'dach') return 'dach';
  if (zone === 'aufstellort') return 'aussen';
  const s = idAndLabel.toLowerCase();
  if (
    s.includes('radiator') ||
    s.includes('heizkörper') ||
    s.includes('underfloor') ||
    s.includes('fußboden') ||
    s.includes('heat distribution') ||
    s.includes('wärmeverteilung') ||
    s.includes('living') ||
    s.includes('wohnraum')
  ) {
    return 'wohnraum';
  }
  return 'keller';
}

function inferItemScopes(zoneId: ZoneId, idAndLabel: string): VisitScopeTag[] {
  if (zoneId === 'dach') return ['solar'];
  if (zoneId === 'aussen' || zoneId === 'wohnraum') return ['heatpump'];
  const s = idAndLabel.toLowerCase();
  if (
    s.includes('boiler') ||
    s.includes('hot water') ||
    s.includes('warmwasser') ||
    s.includes('heating') ||
    s.includes('heizung') ||
    s.includes('speicher') ||
    s.includes('nameplate') ||
    s.includes('typenschild')
  ) {
    return ['heatpump'];
  }
  if (s.includes('pv') || s.includes('inverter') || s.includes('wechselrichter')) {
    return ['solar'];
  }
  return ['solar', 'heatpump'];
}

export type MappedUiPipelineState = {
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  sourceLabel: string;
  mode: string;
};

const UI_TO_SCHEMA_ID_ALIASES: Record<string, string[]> = {
  'hot-water': ['hot-water', 'hot_water_supply'],
  'hak-photo': ['hak-photo', 'photo_house_connection_box'],
  'meter-cabinet': ['meter-cabinet', 'meter_cabinet_replacement', 'photo_meter_cabinet'],
  'outdoor-location': ['outdoor-location', 'photos_hp_location', 'hp_outdoor_location'],
  'heat-distribution': ['heat-distribution', 'heating_distribution'],
  nameplate: ['nameplate', 'photos_heating_system', 'current_heating_system'],
  'roof-main': ['roof-main', 'roof_tile_type', 'photo_roof_overview'],
  'roof-garage': ['roof-garage', 'roof_asbestos_check'],
};

function findPreservedHumanEdit(
  pipelineId: string,
  currentItems: BrainstormChecklistItem[],
): BrainstormChecklistItem | undefined {
  for (const existing of currentItems) {
    if (!existing.humanEdited) continue;
    if (existing.id === pipelineId) return existing;
    const aliases = UI_TO_SCHEMA_ID_ALIASES[existing.id];
    if (aliases?.includes(pipelineId)) return existing;
  }
  return undefined;
}

export function adaptPipelineResultForUi(
  result: SiteVisitPipelineResult,
  options?: {
    testCaseId?: string;
    localPhotoUrlsByFileName?: Record<string, string>;
    currentItems?: BrainstormChecklistItem[];
    sourceLabel?: string;
  },
): MappedUiPipelineState {
  const studio = mapPipelineResultToStudioView(result, {
    testCaseId: options?.testCaseId,
    localPhotoUrlsByFileName: options?.localPhotoUrlsByFileName,
  });

  const currentList = options?.currentItems ?? [];

  const items: BrainstormChecklistItem[] = studio.items.map((it) => {
    const idAndLabel = `${it.id} ${it.label}`;
    const zoneId = mapStudioZoneToUiZone(it.zoneId, idAndLabel);
    const scopes = inferItemScopes(zoneId, idAndLabel);
    const preserved = findPreservedHumanEdit(it.id, currentList);

    if (preserved) {
      return {
        ...preserved,
        evidenceIds: Array.from(new Set([...preserved.evidenceIds, ...it.evidenceIds])),
        note:
          it.status === 'conflict'
            ? `${preserved.note} (Hinweis aus Neu-Analyse: ${it.note})`
            : preserved.note,
      };
    }

    return {
      id: it.id,
      zoneId,
      scopes,
      label: it.label,
      shortValue: it.shortValue,
      value: it.value,
      status: it.status,
      evidenceIds: it.evidenceIds,
      photoProposal: it.photoProposal,
      transcriptProposal: it.transcriptProposal,
      note: it.note,
      humanEdited: it.humanEdited,
      required: it.required,
    };
  });

  const evidenceMap: Record<string, BrainstormEvidence> = {};
  for (const [key, ev] of Object.entries(studio.evidenceMap)) {
    evidenceMap[key] = {
      id: ev.id,
      type: ev.type,
      title: ev.title,
      slotLabel: ev.slotLabel,
      customImageUrl: ev.customImageUrl,
      illustrationKind: ev.illustrationKind,
      box_2d: ev.box_2d,
      boxLabel: ev.boxLabel,
      boxTone: ev.boxTone,
      timestamp: ev.timestamp,
      speaker: ev.speaker,
      excerpt: ev.excerpt,
      highlightPhrase: ev.highlightPhrase,
    };
  }

  const risks: BrainstormRisk[] = studio.risks.map((r) => ({
    id: r.id,
    relatedItemId: r.relatedItemId,
    severity: r.severity,
    title: r.title,
    explanation: r.explanation,
    costMinEur: r.costMinEur,
    costMaxEur: r.costMaxEur,
    normCode: r.normCode,
    normSnippet: r.normSnippet,
    normUrl: r.normUrl,
    normSource: r.normSource,
  }));

  return {
    items,
    evidenceMap,
    risks,
    sourceLabel:
      options?.sourceLabel ??
      (result.mode === 'live-gemini' ? 'Gemini-Pipeline' : 'Deterministische Pipeline'),
    mode: result.mode,
  };
}

export async function checkBackendHealth(): Promise<{
  connected: boolean;
  partners?: Record<string, boolean>;
  cases?: ServerTestCaseSummary[];
}> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return { connected: false };
    const health = (await res.json()) as { ok?: boolean; partners?: Record<string, boolean> };
    const cases = await fetchTestCasesViaServer().catch(() => []);
    return { connected: Boolean(health.ok), partners: health.partners, cases };
  } catch {
    return { connected: false };
  }
}

export async function loadPipelineCaseForUi(params: {
  testCaseId: string;
  note?: string;
  currentItems?: BrainstormChecklistItem[];
}): Promise<MappedUiPipelineState> {
  try {
    const { result } = await analyzeTestCaseViaServer({
      testCaseId: params.testCaseId,
      note: params.note,
      useCache: true,
    });
    return adaptPipelineResultForUi(result, {
      testCaseId: result.visitId,
      currentItems: params.currentItems,
      sourceLabel: `Pipeline live · ${result.visitId}`,
    });
  } catch (err) {
    const snapshot = SNAPSHOT_BY_CASE_ID[params.testCaseId];
    if (snapshot) {
      return adaptPipelineResultForUi(snapshot, {
        testCaseId: snapshot.visitId,
        currentItems: params.currentItems,
        sourceLabel: `Snapshot · ${snapshot.visitId} (Server offline)`,
      });
    }
    throw err;
  }
}

export async function analyzeUploadedPayloadsForUi(params: {
  photos: InputPhoto[];
  localUrlsByFileName: Record<string, string>;
  transcriptNotes: InputTranscriptSegment[];
  visitId?: string;
  testCaseId?: string;
  sourceLabel?: string;
  currentItems?: BrainstormChecklistItem[];
}): Promise<MappedUiPipelineState> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visitId:
        params.visitId ||
        (params.testCaseId && params.testCaseId !== 'demo' ? params.testCaseId : undefined),
      testCaseId: params.testCaseId && params.testCaseId !== 'demo' ? params.testCaseId : undefined,
      photos: params.photos,
      transcript: params.transcriptNotes,
      useCache: false,
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  const result = (await res.json()) as SiteVisitPipelineResult;
  return adaptPipelineResultForUi(result, {
    testCaseId: params.testCaseId && params.testCaseId !== 'demo' ? params.testCaseId : undefined,
    localPhotoUrlsByFileName: params.localUrlsByFileName,
    currentItems: params.currentItems,
    sourceLabel: params.sourceLabel ?? `Live-Analyse (${result.mode})`,
  });
}

export async function analyzeLocalCapturesForUi(params: {
  files: File[];
  localUrlsByFileName: Record<string, string>;
  transcriptNotes: InputTranscriptSegment[];
  visitId?: string;
  testCaseId?: string;
  currentItems?: BrainstormChecklistItem[];
}): Promise<MappedUiPipelineState> {
  const photos = await filesToInputPhotos(params.files);
  return analyzeUploadedPayloadsForUi({
    photos,
    localUrlsByFileName: params.localUrlsByFileName,
    transcriptNotes: params.transcriptNotes,
    visitId: params.visitId,
    testCaseId: params.testCaseId,
    currentItems: params.currentItems,
  });
}

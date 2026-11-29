import { withConversationQuestions } from './conversationQuestions.ts';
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
  ReonicItemType,
  SiteVisitPipelineResult,
} from '../../pipeline/types.ts';
import {
  INITIAL_ITEMS,
  type BrainstormChecklistItem,
  type BrainstormEvidence,
  type BrainstormRisk,
  type VisitScopeTag,
  type ZoneId,
} from './brainstormingData.ts';
import { UI_TO_SCHEMA_ID_ALIASES } from './checklistSyncMerge.ts';
import {
  derivePhotoItemValueFromEvaluation,
  formatVideoClock,
  formatVideoTimestampLabel,
} from './photoVideoHelpers.ts';
import {
  isRawImageFilename,
  sanitizeUiPipelineNote,
  sanitizeUiRiskExplanation,
  sanitizeUiRiskTitle,
} from './visitCaseHelpers.ts';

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
    id: 'TC-01-happy-path',
    shortLabel: 'TC-01 Komplett',
    title: 'TC-01 · Vollständige Begehung',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-02-asbestos-roof',
    shortLabel: 'TC-02 Asbest',
    title: 'TC-02 · Asbestverdacht Faserzement-Wellplatten',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-03-old-meter-cabinet',
    shortLabel: 'TC-03 Zähler',
    title: 'TC-03 · Alter Zählerschrank & Risiko-Radar',
    hasOfflineSnapshot: true,
  },
  {
    id: 'TC-04-hot-water-conflict',
    shortLabel: 'TC-04 Konflikt',
    title: 'TC-04 · Warmwasser-Widerspruch (Foto vs. Gespräch)',
    hasOfflineSnapshot: true,
  },
  {
    id: 'TC-05-gaps-and-blurry',
    shortLabel: 'TC-05 Lücken',
    title: 'TC-05 · Fehlende Pflichtfotos & Unschärfe',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-06-transcript-contradictions',
    shortLabel: 'TC-06 Gespräch',
    title: 'TC-06 · Widersprüche im Gespräch',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-07-photo-contradictions',
    shortLabel: 'TC-07 Fotos',
    title: 'TC-07 · Widersprüche zwischen Fotos',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-08-cross-field-and-narrow-access',
    shortLabel: 'TC-08 Durchgang',
    title: 'TC-08 · Solarthermie & enger Kellerzugang',
    hasOfflineSnapshot: false,
  },
  {
    id: 'TC-09-sealed-hak-dark-cellar-uncertain',
    shortLabel: 'TC-09 Dunkel/HAK',
    title: 'TC-09 · Dunkler Keller & verplombter HAK',
    hasOfflineSnapshot: false,
  },
];

const SNAPSHOT_BY_CASE_ID: Record<string, SiteVisitPipelineResult> = {
  'TC-03-old-meter-cabinet': tc03Snapshot as unknown as SiteVisitPipelineResult,
  'TC-04-hot-water-conflict': tc04Snapshot as unknown as SiteVisitPipelineResult,
};

export function buildInitialDemoItems(): BrainstormChecklistItem[] {
  return withConversationQuestions([
    INITIAL_ITEMS.find((i) => i.id === 'heat-distribution')!,
    INITIAL_ITEMS.find((i) => i.id === 'nameplate')!,
    INITIAL_ITEMS.find((i) => i.id === 'hot-water')!,
    INITIAL_ITEMS.find((i) => i.id === 'outdoor-location')!,
    INITIAL_ITEMS.find((i) => i.id === 'meter-cabinet')!,
    INITIAL_ITEMS.find((i) => i.id === 'hak-photo')!,
    INITIAL_ITEMS.find((i) => i.id === 'roof-main')!,
    INITIAL_ITEMS.find((i) => i.id === 'roof-garage')!,
  ]);
}

function shortCaseCode(caseId: string): string {
  const match = caseId.match(/^(TC-\d+)/i);
  return match ? match[1].toUpperCase() : caseId;
}

export function mapStudioZoneToUiZone(
  zone: StudioZoneId,
  idAndLabel: string,
  itemType?: ReonicItemType,
): ZoneId {
  const s = idAndLabel.toLowerCase();

  // Signatures and general customer/building/paperwork questions belong to Wohnraum (Gespräch & Gebäude)
  if (
    itemType === 'Signature' ||
    s.includes('signature') ||
    s.includes('unterschrift') ||
    s.includes('date of birth') ||
    s.includes('geburtsdatum') ||
    s.includes('power of attorney') ||
    s.includes('vollmacht') ||
    s.includes('radiator') ||
    s.includes('heizkörper') ||
    s.includes('underfloor') ||
    s.includes('fußboden') ||
    s.includes('heat distribution') ||
    s.includes('wärmeverteilung') ||
    s.includes('living') ||
    s.includes('wohnraum') ||
    s.includes('implementation_timeline') ||
    s.includes('project be carried out') ||
    s.includes('projekt umgesetzt') ||
    s.includes('competing offer') ||
    s.includes('wettbewerbsangebot') ||
    s.includes('smart energy') ||
    s.includes('customer wishes') ||
    s.includes('listed_building') ||
    s.includes('heritage protection') ||
    s.includes('denkmalschutz') ||
    s.includes('ownership') ||
    s.includes('property type') ||
    s.includes('about the building') ||
    s.includes('anything else noticeable')
  ) {
    return 'wohnraum';
  }

  // Outdoor unit, neighbour setback, outside wall penetration, outdoor area -> Außen
  if (
    zone === 'aufstellort' ||
    s.includes('outdoor') ||
    s.includes('outside') ||
    s.includes('außen') ||
    s.includes('aussen') ||
    s.includes('aufstellort') ||
    s.includes('neighbour') ||
    s.includes('neighbor') ||
    s.includes('nachbar')
  ) {
    return 'aussen';
  }

  // Inside wall penetration, cellar/heating/meter/HAK/electrics/hot-water -> Keller
  if (
    s.includes('wall penetration, inside') ||
    s.includes('wanddurchbruch innen') ||
    s.includes('indoor unit') ||
    s.includes('inneneinheit') ||
    s.includes('passage') ||
    s.includes('durchgang') ||
    s.includes('meter') ||
    s.includes('zähler') ||
    s.includes('cabinet') ||
    s.includes('schrank') ||
    s.includes('service connection') ||
    s.includes('house_connection') ||
    s.includes('hausanschluss') ||
    s.includes('hak') ||
    s.includes('fuse') ||
    s.includes('sicherung') ||
    s.includes('14a enwg') ||
    s.includes('control box') ||
    s.includes('steuerbox') ||
    s.includes('wallbox') ||
    s.includes('charging') ||
    s.includes('cable_route') ||
    s.includes('leitungsweg') ||
    s.includes('hot water') ||
    s.includes('warmwasser') ||
    s.includes('heating') ||
    s.includes('heizung') ||
    s.includes('boiler') ||
    s.includes('kessel') ||
    s.includes('speicher') ||
    s.includes('quality check') ||
    s.includes('qualitätscheck')
  ) {
    return 'keller';
  }

  // Roof, tiles, pitch, scaffolding, PV sizing, existing PV, solar thermal -> Dach
  if (
    s.includes('roof') ||
    s.includes('dach') ||
    s.includes('tile') ||
    s.includes('ziegel') ||
    s.includes('pitch') ||
    s.includes('neigung') ||
    s.includes('scaffolding') ||
    s.includes('gerüst') ||
    s.includes('kwp') ||
    s.includes('pv') ||
    s.includes('solar') ||
    s.includes('balcony') ||
    s.includes('inverter') ||
    s.includes('wechselrichter') ||
    s.includes('existing system') ||
    s.includes('asbest') ||
    s.includes('wellplatten')
  ) {
    return 'dach';
  }

  if (zone === 'dach') return 'dach';
  return 'keller';
}

export function inferItemScopes(
  zoneId: ZoneId,
  idAndLabel: string,
  itemType?: ReonicItemType,
): VisitScopeTag[] {
  const s = idAndLabel.toLowerCase();

  // Signatures and general project/building/customer questions apply to both scopes
  if (
    itemType === 'Signature' ||
    s.includes('signature') ||
    s.includes('unterschrift') ||
    s.includes('date of birth') ||
    s.includes('power of attorney') ||
    s.includes('ownership') ||
    s.includes('property type') ||
    s.includes('heritage') ||
    s.includes('denkmalschutz') ||
    s.includes('listed_building') ||
    s.includes('about the building') ||
    s.includes('carried out') ||
    s.includes('projekt umgesetzt') ||
    s.includes('implementation_timeline') ||
    s.includes('competing offer') ||
    s.includes('smart energy') ||
    s.includes('customer wishes') ||
    s.includes('anything else noticeable')
  ) {
    return ['solar', 'heatpump'];
  }

  if (zoneId === 'aussen') return ['heatpump'];

  if (
    s.includes('radiator') ||
    s.includes('heizkörper') ||
    s.includes('underfloor') ||
    s.includes('fußboden') ||
    s.includes('heat distribution') ||
    s.includes('wärmeverteilung') ||
    s.includes('boiler') ||
    s.includes('hot water') ||
    s.includes('warmwasser') ||
    s.includes('heating') ||
    s.includes('heizung') ||
    s.includes('heat pump') ||
    s.includes('wärmepumpe') ||
    s.includes('indoor unit') ||
    s.includes('passage') ||
    s.includes('wall penetration') ||
    s.includes('speicher') ||
    s.includes('nameplate') ||
    s.includes('typenschild')
  ) {
    return ['heatpump'];
  }

  if (zoneId === 'dach') {
    if (s.includes('solar thermal')) return ['solar', 'heatpump'];
    return ['solar'];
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
  isSnapshot: boolean;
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
    localPhotoUrlsByPhotoId?: Record<string, string>;
    localPhotoUrlsByFileName?: Record<string, string>;
    videoFrameSeconds?: Record<string, number>;
    currentItems?: BrainstormChecklistItem[];
    sourceLabel?: string;
    isSnapshot?: boolean;
  },
): MappedUiPipelineState {
  const studio = mapPipelineResultToStudioView(result, {
    testCaseId: options?.testCaseId,
    localPhotoUrlsByPhotoId: options?.localPhotoUrlsByPhotoId,
    localPhotoUrlsByFileName: options?.localPhotoUrlsByFileName,
  });

  const rawById = new Map(result.items.map((raw) => [raw.id, raw]));
  const rawEvById = new Map(result.evidence.map((ev) => [ev.id, ev]));
  const currentList = options?.currentItems ?? [];

  const items: BrainstormChecklistItem[] = studio.items.map((it) => {
    const rawItem = rawById.get(it.id);
    const rawType = rawItem?.type;
    const itemType = rawType && rawType !== 'Title' ? rawType : undefined;
    const idAndLabel = `${it.id} ${it.label}`;
    const zoneId = mapStudioZoneToUiZone(it.zoneId, idAndLabel, rawType);
    const scopes = inferItemScopes(zoneId, idAndLabel, rawType);
    const preserved = findPreservedHumanEdit(it.id, currentList);

    if (preserved) {
      return {
        ...preserved,
        itemType: preserved.itemType ?? itemType,
        evidenceIds: Array.from(new Set([...preserved.evidenceIds, ...it.evidenceIds])),
        note:
          it.status === 'conflict'
            ? `${preserved.note} (Hinweis aus Neu-Analyse: ${sanitizeUiPipelineNote(it.note)})`
            : preserved.note,
      };
    }

    const shouldResolvePhotoValue =
      (itemType === 'Image' || (it.value.length > 0 && it.value.every(isRawImageFilename))) &&
      (it.status === 'filled' || it.status === 'needs_human');
    const resolvedPhotoValue = shouldResolvePhotoValue
      ? derivePhotoItemValueFromEvaluation(rawItem, it.value, result)
      : null;

    const shortValue =
      itemType === 'Signature' && it.status !== 'filled'
        ? 'Unterschrift manuell erforderlich'
        : resolvedPhotoValue
          ? resolvedPhotoValue.shortValue
          : it.shortValue;

    return {
      id: it.id,
      zoneId,
      scopes,
      itemType,
      label: it.label,
      shortValue,
      value: resolvedPhotoValue ? resolvedPhotoValue.value : it.value,
      status: it.status,
      evidenceIds: it.evidenceIds,
      photoProposal: it.photoProposal,
      transcriptProposal: it.transcriptProposal,
      note: sanitizeUiPipelineNote(it.note),
      humanEdited: it.humanEdited,
      required: it.required,
    };
  });

  const evidenceMap: Record<string, BrainstormEvidence> = {};
  for (const [key, ev] of Object.entries(studio.evidenceMap)) {
    const rawEv = rawEvById.get(ev.id);
    const videoSeconds =
      ev.type === 'photo'
        ? ((ev.photoId ? options?.videoFrameSeconds?.[ev.photoId] : undefined) ??
          (rawEv?.file ? options?.videoFrameSeconds?.[rawEv.file] : undefined))
        : undefined;
    const hasVideoTimestamp = typeof videoSeconds === 'number' && Number.isFinite(videoSeconds);

    evidenceMap[key] = {
      id: ev.id,
      type: ev.type,
      title: ev.title,
      slotLabel: hasVideoTimestamp ? formatVideoTimestampLabel(videoSeconds) : ev.slotLabel,
      customImageUrl: ev.customImageUrl,
      illustrationKind: ev.illustrationKind,
      box_2d: ev.box_2d,
      boxLabel: ev.boxLabel,
      boxTone: ev.boxTone,
      timestamp: hasVideoTimestamp ? formatVideoClock(videoSeconds) : ev.timestamp,
      speaker: ev.speaker,
      excerpt: ev.excerpt,
      highlightPhrase: ev.highlightPhrase,
    };
  }

  const infoRiskIds = new Set(
    (result.risks ?? [])
      .filter((f) => f.category === 'baseline_ok' || f.costBasis === 'baseline')
      .map((f) => f.id),
  );
  const risks: BrainstormRisk[] = studio.risks
    .filter((r) => !infoRiskIds.has(r.id))
    .map((r) => ({
      id: r.id,
      relatedItemId: r.relatedItemId,
      severity: r.severity,
      title: sanitizeUiRiskTitle(r.title),
      explanation: sanitizeUiRiskExplanation(r.explanation),
      costMinEur: r.costMinEur,
      costMaxEur: r.costMaxEur,
      normCode: r.normCode,
      normSnippet: r.normSnippet,
      normUrl: r.normUrl,
      normSource: r.normSource,
    }));

  return {
    items: withConversationQuestions(items),
    evidenceMap,
    risks,
    sourceLabel:
      options?.sourceLabel ?? (result.mode === 'live-gemini' ? 'Live-Analyse' : 'Lokale Analyse'),
    mode: result.mode,
    isSnapshot: Boolean(options?.isSnapshot),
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
  const code = shortCaseCode(params.testCaseId);
  try {
    const { result } = await analyzeTestCaseViaServer({
      testCaseId: params.testCaseId,
      note: params.note,
      useCache: true,
    });
    const modeTag = result.mode === 'live-gemini' ? 'Live' : 'Live (Fallback)';
    return adaptPipelineResultForUi(result, {
      testCaseId: params.testCaseId,
      currentItems: params.currentItems,
      sourceLabel: `${modeTag} · ${code}`,
      isSnapshot: false,
    });
  } catch (err) {
    const snapshot = SNAPSHOT_BY_CASE_ID[params.testCaseId];
    if (snapshot) {
      return adaptPipelineResultForUi(snapshot, {
        testCaseId: params.testCaseId,
        currentItems: params.currentItems,
        sourceLabel: `Snapshot · ${code} (Offline)`,
        isSnapshot: true,
      });
    }
    const reason = err instanceof Error ? err.message : 'Server nicht erreichbar';
    throw new Error(
      `Fall ${code} konnte nicht geladen werden (${reason}). Kein Offline-Snapshot hinterlegt.`,
    );
  }
}

export async function analyzeUploadedPayloadsForUi(params: {
  photos: InputPhoto[];
  localUrlsByPhotoId?: Record<string, string>;
  localUrlsByFileName: Record<string, string>;
  videoFrameSeconds?: Record<string, number>;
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
    localPhotoUrlsByPhotoId: params.localUrlsByPhotoId,
    localPhotoUrlsByFileName: params.localUrlsByFileName,
    videoFrameSeconds: params.videoFrameSeconds,
    currentItems: params.currentItems,
    sourceLabel:
      params.sourceLabel ?? (result.mode === 'live-gemini' ? 'Live-Analyse' : 'Lokale Analyse'),
    isSnapshot: false,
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

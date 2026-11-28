import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  FlaskConical,
  Mic,
  Monitor,
  Moon,
  Send,
  Smartphone,
  Sun,
  Tablet,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import {
  analyzeImageBlob,
  createSampleTestPhoto,
  type PhotoQualityReport,
  type SamplePhotoPreset,
} from '../photoQuality';
import {
  BRAINSTORM_ZONES,
  INITIAL_EVIDENCE,
  INITIAL_ITEMS,
  INITIAL_RISKS,
  SYNTHETIC_EVAL_PREVIEW,
  formatEurRange,
  type BrainstormChecklistItem,
  type BrainstormEvidence,
  type BrainstormRisk,
  type VisitScopeTag,
  type ZoneId,
} from './brainstormingData';
import { SceneThumbnail, ZoomablePhotoStage } from './PhotoSceneSvg';
import {
  CameraViewfinderModal,
  inferCameraGuideForItem,
  type CameraTargetSlot,
} from './CameraViewfinderModal';
import {
  useContinuousVoiceCopilot,
  type LiveTurnServerResponse,
} from './useContinuousVoiceCopilot';
import {
  AppointmentsHome,
  DEFAULT_APPOINTMENT,
  DEFAULT_DAY_ID,
  WEEK_DAYS,
  splitVisitReason,
  type FieldAppointment,
} from './AppointmentsHome';
import {
  filesToInputPhotos,
  ingestVideoViaServer,
  runEvalViaServer,
  speakBasementWarningViaServer,
  verifyCustomer2FAViaServer,
} from '../../pipeline/client';
import type { EvalBenchmarkReport, InputPhoto, InputTranscriptSegment } from '../../pipeline/types';
import {
  CONNECTED_CASE_PRESETS,
  analyzeLocalCapturesForUi,
  analyzeUploadedPayloadsForUi,
  checkBackendHealth,
  loadPipelineCaseForUi,
} from './studioPipelineBridge';
import './aphanFieldStudio.css';

export type StudioThemeVariant = 'mono-dark' | 'mono-light' | 'warm-field' | 'werkstatt-studio';
type DeviceView = 'handy' | 'tablet' | 'pc';

type LocalCaptureItem = {
  id: string;
  name: string;
  file: File;
  url: string;
  targetItemId?: string;
  report: PhotoQualityReport;
};

type PendingSmsTicket = {
  token: string;
  itemId: string;
  targetMasked: string;
  demoCodeHint?: string;
};

function buildInitialDemoItems(): BrainstormChecklistItem[] {
  return [
    INITIAL_ITEMS.find((i) => i.id === 'heat-distribution')!,
    INITIAL_ITEMS.find((i) => i.id === 'nameplate')!,
    INITIAL_ITEMS.find((i) => i.id === 'hot-water')!,
    INITIAL_ITEMS.find((i) => i.id === 'outdoor-location')!,
    INITIAL_ITEMS.find((i) => i.id === 'meter-cabinet')!,
    INITIAL_ITEMS.find((i) => i.id === 'hak-photo')!,
    INITIAL_ITEMS.find((i) => i.id === 'roof-main')!,
    INITIAL_ITEMS.find((i) => i.id === 'roof-garage')!,
  ];
}

export function AphanFieldStudio({
  variant,
  onSwitchVariant,
}: {
  variant: StudioThemeVariant;
  onSwitchVariant: (next: StudioThemeVariant | 'classic') => void;
}) {
  const [deviceView, setDeviceView] = useState<DeviceView>(() =>
    window.innerWidth < 768 ? 'handy' : 'pc',
  );
  const [screenView, setScreenView] = useState<'appointments' | 'visit'>('appointments');
  const [selectedDayId, setSelectedDayId] = useState<string>(DEFAULT_DAY_ID);
  const [activeAppointment, setActiveAppointment] = useState<FieldAppointment>(DEFAULT_APPOINTMENT);

  const [items, setItems] = useState<BrainstormChecklistItem[]>(buildInitialDemoItems);
  const [evidenceMap, setEvidenceMap] =
    useState<Record<string, BrainstormEvidence>>(INITIAL_EVIDENCE);
  const [risks, setRisks] = useState<BrainstormRisk[]>(INITIAL_RISKS);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('Beispielfall');
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  const [pipelineBusy, setPipelineBusy] = useState<boolean>(false);

  const [activeZone, setActiveZone] = useState<ZoneId | 'all'>('all');
  const [listFilter, setListFilter] = useState<'all' | 'open'>('all');
  const [evalOpen, setEvalOpen] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string>('nameplate');
  const [activeEvidenceId, setActiveEvidenceId] = useState<string>('ev-photo-plate');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [online, setOnline] = useState(navigator.onLine);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [voiceNotes, setVoiceNotes] = useState<InputTranscriptSegment[]>([]);
  const [showTranscriptLog, setShowTranscriptLog] = useState(false);
  const [simulatingVoice, setSimulatingVoice] = useState(false);
  const [autoDetectedScopes, setAutoDetectedScopes] = useState<VisitScopeTag[]>([]);

  const itemsRef = useRef<BrainstormChecklistItem[]>(items);
  itemsRef.current = items;
  const evidenceMapRef = useRef<Record<string, BrainstormEvidence>>(evidenceMap);
  evidenceMapRef.current = evidenceMap;

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraSlotId, setCameraSlotId] = useState<string | undefined>(undefined);
  const [liveEval, setLiveEval] = useState<EvalBenchmarkReport | null>(null);
  const [evalRunning, setEvalRunning] = useState(false);
  const [localCaptures, setLocalCaptures] = useState<LocalCaptureItem[]>([]);
  const [ingestedVideoPhotos, setIngestedVideoPhotos] = useState<InputPhoto[]>([]);
  const [ingestedVideoUrls, setIngestedVideoUrls] = useState<Record<string, string>>({});
  const [speakingTts, setSpeakingTts] = useState(false);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const [activeCaptureId, setActiveCaptureId] = useState<string | null>(null);
  const [pendingSmsTicket, setPendingSmsTicket] = useState<PendingSmsTicket | null>(null);
  // Suffix for customer-request visit ids (see `requestCustomerViaServer`).
  const visitSessionRef = useRef<string>(crypto.randomUUID().slice(0, 8));
  const [toast, setToast] = useState('');

  const [listRef] = useAutoAnimate<HTMLDivElement>({ duration: 180 });

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    void checkBackendHealth().then((info) => {
      setBackendConnected(info.connected);
    });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  function notify(msg: string) {
    setToast(msg);
  }

  const isOffline = !online || simulatedOffline;

  function applyEvaluatedVoiceTurn(turn: LiveTurnServerResponse): string[] {
    if (!turn.segment) return [];
    const seg = turn.segment;
    const evId = `ev-${seg.id}`;
    const firstQuote = turn.patches[0]?.verbatimQuote ?? seg.text.slice(0, 56);

    if (turn.detectedChecklist?.detectedScopes?.length) {
      setAutoDetectedScopes((prev) =>
        Array.from(new Set([...prev, ...turn.detectedChecklist!.detectedScopes])),
      );
    }

    setVoiceNotes((prev) => [
      ...prev,
      {
        id: seg.id,
        speaker: seg.speaker,
        startSeconds: seg.startSeconds,
        timestamp: seg.timestamp,
        text: seg.text,
      },
    ]);

    setEvidenceMap((prev) => ({
      ...prev,
      [evId]: {
        id: evId,
        type: 'transcript',
        title: `${seg.speakerLabel} · Live-Gespräch (${turn.transcriptionMode})`,
        slotLabel: `Ton ${seg.timestamp}`,
        timestamp: seg.timestamp,
        speaker: seg.speakerLabel,
        excerpt: `„${seg.text}“`,
        highlightPhrase: firstQuote,
      },
    }));

    if (turn.risks.length > 0) {
      setRisks((prev) => {
        const next = [...prev];
        for (const r of turn.risks) {
          const idx = next.findIndex(
            (existing) => existing.id === r.id || existing.relatedItemId === r.relatedItemId,
          );
          if (idx >= 0) next[idx] = r;
          else next.unshift(r);
        }
        return next;
      });
    }

    const appliedBadges: string[] = [];
    if (turn.patches.length > 0) {
      const currentById = new Map(itemsRef.current.map((i) => [i.id, i]));
      for (const p of turn.patches) {
        const matched = currentById.get(p.itemId);
        if (!matched) continue;
        if (p.protectedHumanEdit) {
          appliedBadges.push(`${matched.label} (geschützt)`);
        } else if (p.nextStatus === 'conflict') {
          appliedBadges.push(`! Widerspruch ${matched.label}`);
        } else if (p.photoStillRequired) {
          appliedBadges.push(`${matched.label} notiert`);
        } else {
          appliedBadges.push(`✓ ${matched.label}`);
        }
      }

      setItems((prev) =>
        prev.map((it) => {
          const patch = turn.patches.find((p) => p.itemId === it.id);
          if (!patch) return it;

          const hasPhoto = it.evidenceIds.some(
            (id) => evidenceMapRef.current[id]?.type === 'photo',
          );
          const nextEvidenceIds =
            patch.nextStatus === 'conflict' && hasPhoto
              ? [...it.evidenceIds.filter((id) => id !== evId), evId]
              : [evId, ...it.evidenceIds.filter((id) => id !== evId)];

          if (patch.protectedHumanEdit || it.humanEdited) {
            return {
              ...it,
              evidenceIds: nextEvidenceIds,
              note: patch.note,
            };
          }

          if (patch.photoStillRequired) {
            return {
              ...it,
              status: patch.nextStatus,
              shortValue: patch.shortValue,
              evidenceIds: nextEvidenceIds,
              note: patch.note,
            };
          }

          const preservedPhotoProposal =
            it.photoProposal || (hasPhoto ? it.value.join(', ') : undefined);

          return {
            ...it,
            status: patch.nextStatus,
            shortValue: patch.shortValue,
            value:
              patch.nextStatus === 'conflict' && preservedPhotoProposal
                ? [preservedPhotoProposal, patch.proposedValue]
                : [patch.proposedValue],
            evidenceIds: nextEvidenceIds,
            photoProposal: preservedPhotoProposal,
            transcriptProposal: patch.transcriptProposal ?? patch.proposedValue,
            note: patch.note,
          };
        }),
      );

      const firstPatchedId = turn.patches[0]?.itemId;
      if (firstPatchedId) {
        setSelectedItemId(firstPatchedId);
        setActiveEvidenceId(evId);
      }
      setDataSourceLabel(
        turn.detectedChecklist?.label
          ? `Live · ${turn.detectedChecklist.label}`
          : turn.extractionMode === 'live-gemini'
            ? 'Live-Sprachanalyse (Gemini)'
            : 'Live-Sprachanalyse',
      );
    } else if (turn.detectedChecklist?.label) {
      setDataSourceLabel(`Live · ${turn.detectedChecklist.label}`);
    }

    setBackendConnected(true);
    return appliedBadges;
  }

  const voiceCopilot = useContinuousVoiceCopilot({
    visitId: activeAppointment.id,
    isOffline,
    getChecklistSnapshot: () =>
      itemsRef.current.map((it) => {
        const photoEv = it.evidenceIds
          .map((id) => evidenceMapRef.current[id])
          .find((e) => e?.type === 'photo');
        return {
          id: it.id,
          label: it.label,
          zoneId: it.zoneId,
          status: it.status,
          value: it.value,
          hasPhotoEvidence: Boolean(photoEv),
          photoProposal: it.photoProposal || (photoEv ? it.value.join(', ') : undefined),
          humanEdited: it.humanEdited,
        };
      }),
    onTurnEvaluated: applyEvaluatedVoiceTurn,
    onNotify: notify,
  });

  const activeScopes = useMemo<VisitScopeTag[]>(() => {
    const base: VisitScopeTag[] =
      activeAppointment.scopes.length > 0 ? activeAppointment.scopes : ['solar', 'heatpump'];
    return Array.from(new Set([...base, ...autoDetectedScopes]));
  }, [activeAppointment.scopes, autoDetectedScopes]);

  const scopedZones = useMemo(
    () => BRAINSTORM_ZONES.filter((zone) => zone.scopes.some((s) => activeScopes.includes(s))),
    [activeScopes],
  );

  const scopedItems = useMemo(() => {
    const filtered = items.filter((item) => item.scopes.some((s) => activeScopes.includes(s)));
    return filtered.length > 0 ? filtered : items;
  }, [items, activeScopes]);

  // A field a cost risk points to needs attention even when its value is filled
  // (e.g. "Meter cabinet replacement: Yes" → 2.500 – 4.500 €), until a human has decided it.
  const riskItemIds = useMemo(() => new Set(risks.map((r) => r.relatedItemId)), [risks]);
  const hasOpenRisk = (item: BrainstormChecklistItem) =>
    riskItemIds.has(item.id) && !item.humanEdited;
  const needsAttention = (item: BrainstormChecklistItem) =>
    item.status !== 'filled' || hasOpenRisk(item);

  const visibleItems = useMemo(() => {
    const openRisk = (item: BrainstormChecklistItem) =>
      riskItemIds.has(item.id) && !item.humanEdited;
    const filtered = scopedItems.filter((item) => {
      if (activeZone !== 'all' && item.zoneId !== activeZone) return false;
      if (listFilter === 'open') return item.status !== 'filled' || openRisk(item);
      return true;
    });
    // Conflicts first, then fields with a Euro risk, then the rest of the open ones.
    const rank = (item: BrainstormChecklistItem) =>
      item.status === 'conflict'
        ? 0
        : openRisk(item)
          ? 1
          : item.status === 'needs_human'
            ? 2
            : item.status === 'missing'
              ? 3
              : 4;
    return [...filtered].sort((a, b) => rank(a) - rank(b));
  }, [scopedItems, activeZone, listFilter, riskItemIds]);

  const selectedItem =
    scopedItems.find((i) => i.id === selectedItemId) ??
    visibleItems[0] ??
    scopedItems[0] ??
    items[0];
  const relatedRisk = risks.find((r) => r.relatedItemId === selectedItem?.id);
  const activeEvidence: BrainstormEvidence | undefined = selectedItem?.evidenceIds.includes(
    activeEvidenceId,
  )
    ? evidenceMap[activeEvidenceId]
    : selectedItem?.evidenceIds[0]
      ? evidenceMap[selectedItem.evidenceIds[0]]
      : undefined;

  const activeCapture = localCaptures.find((c) => c.id === activeCaptureId);

  const nextOpenQuestion =
    scopedItems.find((i) => i.status === 'conflict') ??
    scopedItems.find((i) => i.status === 'missing') ??
    scopedItems.find((i) => i.status === 'needs_human');

  const openCount = scopedItems.filter(needsAttention).length;

  // Live open count per appointment, so list chips and preview match the checklist.
  const openCountByAppointmentId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const day of WEEK_DAYS) {
      for (const appt of day.appointments) {
        const scopes: VisitScopeTag[] =
          appt.scopes.length > 0 ? appt.scopes : ['solar', 'heatpump'];
        counts[appt.id] = items.filter(
          (item) => item.status !== 'filled' && item.scopes.some((s) => scopes.includes(s)),
        ).length;
      }
    }
    return counts;
  }, [items]);
  const activeDay = WEEK_DAYS.find((day) => day.id === selectedDayId) ?? WEEK_DAYS[5];

  // Camera slots built directly from the active checklist so the user sees what to photograph inside the viewfinder!
  const cameraTargetSlots = useMemo<CameraTargetSlot[]>(() => {
    const zoneTitleById = Object.fromEntries(BRAINSTORM_ZONES.map((z) => [z.id, z.title]));
    const candidates = scopedItems.filter((it) => {
      if (it.id === 'heat-distribution') return false;
      const hasOnlyAudio =
        it.evidenceIds.length > 0 &&
        it.evidenceIds.every((evId) => evidenceMap[evId]?.type === 'transcript');
      return !hasOnlyAudio;
    });

    // Sort missing/open items first so the guided camera starts right where work is open
    const sorted = [...candidates].sort((a, b) => {
      const rank = (s: BrainstormChecklistItem['status']) =>
        s === 'missing' ? 0 : s === 'needs_human' ? 1 : s === 'conflict' ? 2 : 3;
      return rank(a.status) - rank(b.status);
    });

    return sorted.map((it) => {
      const guide = inferCameraGuideForItem(it);
      return {
        id: it.id,
        label: it.label,
        zoneLabel: zoneTitleById[it.zoneId] ?? 'Hausbesuch',
        status: it.status,
        hint: guide.hint,
        frameShape: guide.frameShape,
      };
    });
  }, [scopedItems, evidenceMap]);

  function openGuidedCamera(preferredItemId?: string) {
    const target =
      (preferredItemId && cameraTargetSlots.find((s) => s.id === preferredItemId)?.id) ||
      cameraTargetSlots.find((s) => s.status === 'missing')?.id ||
      cameraTargetSlots.find((s) => s.id === selectedItem?.id)?.id ||
      cameraTargetSlots[0]?.id;
    setCameraSlotId(target);
    setCameraOpen(true);
  }

  async function runAutoPipelineSync(
    nextCaptures: LocalCaptureItem[],
    nextNotes: InputTranscriptSegment[],
    currentChecklist: BrainstormChecklistItem[],
  ) {
    if (isOffline || pipelineBusy) return;
    const goodCaptures = nextCaptures.filter((c) => c.report.status === 'good');
    const files = goodCaptures.map((c) => c.file);
    if (!files.length) return;

    setPipelineBusy(true);
    try {
      const localUrlsByFileName = Object.fromEntries(nextCaptures.map((c) => [c.name, c.url]));

      const mapped = await analyzeLocalCapturesForUi({
        files,
        localUrlsByFileName,
        transcriptNotes: nextNotes,
        visitId: activeAppointment.id,
        currentItems: currentChecklist,
      });

      setItems(mapped.items);
      setEvidenceMap((prev) => ({ ...prev, ...mapped.evidenceMap }));
      setRisks(mapped.risks);
      setDataSourceLabel(mapped.sourceLabel);
      setBackendConnected(true);
    } catch {
      // Quietly keep local checklist state if backend is unreachable
    } finally {
      setPipelineBusy(false);
    }
  }

  /**
   * Loads one of the prepared test visits (TC-01 … TC-05: photos + conversation) through the
   * live pipeline, with the stored snapshot as fallback when the server is offline. This is the
   * repeatable path for the jury demo: conflict (TC-04), old meter cabinet (TC-03), asbestos
   * (TC-02), gaps (TC-05). It is a different visit, so nothing of the previous one is kept.
   */
  async function loadTestVisit(caseId: string) {
    if (pipelineBusy) return;
    setPipelineBusy(true);
    notify(`Testbesuch ${caseId} wird ausgewertet …`);
    try {
      const mapped = await loadPipelineCaseForUi({ testCaseId: caseId });

      setLocalCaptures([]);
      setIngestedVideoPhotos([]);
      setIngestedVideoUrls({});
      setVoiceNotes([]);
      setPendingSmsTicket(null);
      visitSessionRef.current = crypto.randomUUID().slice(0, 8);

      setItems(mapped.items);
      setEvidenceMap(mapped.evidenceMap);
      setRisks(mapped.risks);
      setDataSourceLabel(mapped.sourceLabel);
      setActiveZone('all');
      setListFilter('all');
      setActiveCaptureId(null);
      if (!mapped.sourceLabel.startsWith('Snapshot')) setBackendConnected(true);

      // Open on what costs money first: a conflict, then the field of the most expensive risk.
      const topRisk = [...mapped.risks].sort((a, b) => b.costMaxEur - a.costMaxEur)[0];
      const focus =
        mapped.items.find((i) => i.status === 'conflict' && i.evidenceIds.length > 0) ??
        mapped.items.find((i) => i.id === topRisk?.relatedItemId) ??
        mapped.items.find((i) =>
          i.evidenceIds.some((id) => mapped.evidenceMap[id]?.type === 'photo'),
        ) ??
        mapped.items[0];
      if (focus) {
        setSelectedItemId(focus.id);
        if (focus.evidenceIds[0]) setActiveEvidenceId(focus.evidenceIds[0]);
      }

      const count = (s: BrainstormChecklistItem['status']) =>
        mapped.items.filter((i) => i.status === s).length;
      notify(
        `${caseId}: ${count('filled')} belegt, ${count('conflict')} Widerspruch, ${mapped.risks.length} Risiken (${mapped.sourceLabel})`,
      );
    } catch (e) {
      notify(`Testbesuch nicht geladen: ${(e as Error).message}`);
    } finally {
      setPipelineBusy(false);
    }
  }

  async function runSimulatedLiveDialogue() {
    if (simulatingVoice) return;
    setSimulatingVoice(true);
    const sampleTurns: { sec: number; text: string }[] = [
      {
        sec: 12,
        text: 'Im ganzen Erdgeschoss haben wir Fußbodenheizung verlegt, oben im Bad hängt ein Handtuchheizkörper.',
      },
      {
        sec: 28,
        text: 'Die Außeneinheit stellen wir rechts neben die Einfahrt mit 4 Meter Abstand zur Nachbargrenze.',
      },
      {
        sec: 46,
        text: 'Auf dem Hauptdach liegen rote Biberschwanzziegel und der Hausanschlusskasten sitzt links im Heizungskeller.',
      },
    ];

    try {
      for (let i = 0; i < sampleTurns.length; i++) {
        const step = sampleTurns[i];
        try {
          await voiceCopilot.injectSimulatedUtterance(step.text, step.sec);
        } catch {
          notify('API-Server nicht erreichbar (`npm run server` starten für Live-Auswertung)');
          break;
        }
        if (i < sampleTurns.length - 1) {
          await new Promise((r) => window.setTimeout(r, 1500));
        }
      }
    } finally {
      setSimulatingVoice(false);
    }
  }

  function openAppointment(appointment: FieldAppointment) {
    const nextScopes: VisitScopeTag[] =
      appointment.scopes.length > 0 ? appointment.scopes : ['solar', 'heatpump'];
    const nextScopedItems = items.filter((item) =>
      item.scopes.some((scopeTag) => nextScopes.includes(scopeTag)),
    );
    const preferredItem =
      nextScopedItems.find((item) => item.id === 'nameplate') ??
      nextScopedItems.find((item) => item.evidenceIds.length > 0) ??
      nextScopedItems[0];

    setActiveAppointment(appointment);
    setAutoDetectedScopes([]);
    setActiveZone('all');
    setListFilter('all');
    setActiveCaptureId(null);
    if (preferredItem) {
      setSelectedItemId(preferredItem.id);
      if (preferredItem.evidenceIds[0]) {
        setActiveEvidenceId(preferredItem.evidenceIds[0]);
      }
    }
    setMobileDrawerOpen(false);
    setScreenView('visit');
  }

  function openItem(item: BrainstormChecklistItem, showMobileSheet = false) {
    setSelectedItemId(item.id);
    setActiveCaptureId(null);
    if (item.evidenceIds[0]) {
      setActiveEvidenceId(item.evidenceIds[0]);
    }
    if (showMobileSheet) {
      setMobileDrawerOpen(true);
    }
  }

  async function playBasementWarning() {
    if (speakingTts) return;
    setSpeakingTts(true);
    try {
      // Spoken by a German voice. With a live result the field labels are the English ones of
      // the official checklist and every signature is "needs_human", so the old text read out
      // English labels and always nagged about signatures. Speak the German risk titles and
      // counts instead; keep the German labels of the local example visit.
      const germanLabel = (label: string) => /[äöüß]|aufnahme|schrank|dach|kasten/i.test(label);
      const spokenRisks = [...risks]
        .filter((r) => scopedItems.some((i) => i.id === r.relatedItemId && !i.humanEdited))
        .sort((a, b) => b.costMaxEur - a.costMaxEur)
        .slice(0, 2)
        .map((r) =>
          r.title
            .replace(/\s*\([^)]*\)/g, '')
            .replace(/\s+[—–]\s+/g, ', ')
            .trim(),
        );
      const missing = scopedItems.filter((i) => i.status === 'missing');
      const conflicts = scopedItems.filter((i) => i.status === 'conflict');

      const parts: string[] = [...spokenRisks];
      if (conflicts.length > 0) {
        parts.push(
          conflicts.length === 1
            ? 'Ein Widerspruch zwischen Foto und Aussage ist noch offen'
            : `${conflicts.length} Widersprüche zwischen Foto und Aussage sind noch offen`,
        );
      }
      if (missing.length > 0) {
        const named = missing
          .slice(0, 2)
          .map((i) => i.label)
          .filter(germanLabel);
        parts.push(
          named.length === missing.length
            ? `Es fehlt noch: ${named.join(' und ')}`
            : missing.length === 1
              ? 'Eine Pflichtangabe fehlt noch'
              : `${missing.length} Pflichtangaben oder Fotos fehlen noch`,
        );
      }
      const warningText = (
        parts.length > 0
          ? `Achtung vor der Abfahrt. ${parts.join('. ')}.`
          : 'Alle Pflichtaufnahmen am Zählerschrank, Hausanschlusskasten und an der Wärmepumpe sind vollständig belegt.'
      ).slice(0, 400);

      const dataUrl = await speakBasementWarningViaServer(warningText);
      ttsAudioRef.current?.pause();
      const audio = new Audio(dataUrl);
      ttsAudioRef.current = audio;
      await audio.play();
      setBackendConnected(true);
      notify('Warnansage (Stimme Anton) wird abgespielt');
    } catch {
      notify('Warnansage benötigt laufenden Backend-Server (`npm run server`)');
    } finally {
      setSpeakingTts(false);
    }
  }

  async function handleFiles(files: FileList | File[] | null, targetSlotId?: string) {
    if (!files || !files.length) return;
    const all = Array.from(files);
    const videos = all.filter((f) => f.type.startsWith('video/'));
    const images = all.filter((f) => f.type.startsWith('image/'));

    if (videos.length > 0) {
      if (isOffline) {
        notify('Offline: Video-Zerlegung wartet auf Verbindung (`POST /api/video-ingest`)');
        return;
      }
      setPipelineBusy(true);
      notify(`Video „${videos[0].name}“ wird zerlegt (scharfe Frames + Gradium STT) …`);
      try {
        const ingested = await ingestVideoViaServer(videos[0], { language: 'de' });
        const frameUrls: Record<string, string> = { ...ingestedVideoUrls };
        for (const p of ingested.photos) {
          if (p.base64Data) {
            frameUrls[p.fileName] = `data:${p.mimeType};base64,${p.base64Data}`;
          }
        }
        const mergedVideoPhotos = [...ingestedVideoPhotos, ...ingested.photos].slice(-16);
        const mergedNotes = [...voiceNotes, ...ingested.transcript];
        setIngestedVideoPhotos(mergedVideoPhotos);
        setIngestedVideoUrls(frameUrls);
        setVoiceNotes(mergedNotes);

        const goodCaptures = localCaptures.filter((c) => c.report.status === 'good');
        const localUrlsByFileName: Record<string, string> = {
          ...frameUrls,
          ...Object.fromEntries(localCaptures.map((c) => [c.name, c.url])),
        };
        const extraLocalPhotos =
          goodCaptures.length > 0 ? await filesToInputPhotos(goodCaptures.map((c) => c.file)) : [];

        const mapped = await analyzeUploadedPayloadsForUi({
          photos: [...extraLocalPhotos, ...mergedVideoPhotos].slice(-18),
          localUrlsByFileName,
          transcriptNotes: mergedNotes,
          visitId: activeAppointment.id,
          currentItems: items,
          sourceLabel: `Video (${ingested.frames.length} scharfe Frames${ingested.transcript.length ? ' + Ton' : ', ohne Sprache'})`,
        });

        setItems(mapped.items);
        setEvidenceMap((prev) => ({ ...prev, ...mapped.evidenceMap }));
        setRisks(mapped.risks);
        setDataSourceLabel(mapped.sourceLabel);
        setBackendConnected(true);
        notify(
          `Video ausgewertet: ${ingested.frames.length} scharfe Frames${ingested.transcript.length ? ` + ${ingested.transcript.length} Sprachsegmente` : ''}`,
        );
      } catch (e) {
        notify(`Video-Import fehlgeschlagen: ${(e as Error).message}`);
      } finally {
        setPipelineBusy(false);
      }
      return;
    }

    const next: LocalCaptureItem[] = [];
    for (const f of images) {
      const report = await analyzeImageBlob(f);
      next.push({
        id: crypto.randomUUID(),
        name: f.name,
        file: f,
        url: URL.createObjectURL(f),
        targetItemId: targetSlotId,
        report,
      });
    }
    if (!next.length) return;
    const mergedCaptures = [...next, ...localCaptures];
    setLocalCaptures(mergedCaptures);

    const first = next[0];
    if (first.report.status === 'warn') {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      notify(`Qualitätscheck (offline): ${first.report.summary} — bitte neu aufnehmen`);
      return;
    }

    // Link sharp & well-lit capture directly to the targeted checklist item!
    const linkedItemId = first.targetItemId || selectedItem?.id;
    if (linkedItemId) {
      const evId = `ev-local-${first.id}`;
      const targetItem = items.find((it) => it.id === linkedItemId);
      setEvidenceMap((prev) => ({
        ...prev,
        [evId]: {
          id: evId,
          type: 'photo',
          title: `Vor-Ort-Foto · ${targetItem?.label ?? first.name}`,
          slotLabel: 'Kamera · Lokal',
          customImageUrl: first.url,
          boxLabel: `${targetItem?.label ?? 'Aufnahme'} · Lokal geprüft (scharf)`,
          boxTone: 'ok',
        },
      }));

      const nextChecklist = items.map((it) => {
        if (it.id !== linkedItemId) return it;
        const updatedEvidenceIds = [evId, ...it.evidenceIds];
        if (it.status === 'missing') {
          return {
            ...it,
            status: 'filled' as const,
            shortValue: 'Foto aufgenommen (lokal geprüft)',
            value: [`${it.label} fotografiert`],
            evidenceIds: updatedEvidenceIds,
            note: 'Vor-Ort-Aufnahme hat lokalen Helligkeits- & Schärfecheck bestanden.',
          };
        }
        return {
          ...it,
          evidenceIds: updatedEvidenceIds,
        };
      });
      setItems(nextChecklist);
      setSelectedItemId(linkedItemId);
      setActiveEvidenceId(evId);
      setActiveCaptureId(null);
      notify(
        `Foto für „${targetItem?.label ?? 'Punkt'}“ gespeichert (scharf & hell · 0 KB offline geprüft)`,
      );
      void runAutoPipelineSync(mergedCaptures, voiceNotes, nextChecklist);
    } else {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      notify('Aufnahme lokal geprüft: scharf & gut ausgeleuchtet');
      void runAutoPipelineSync(mergedCaptures, voiceNotes, items);
    }
  }

  async function testOfflinePreset(preset: SamplePhotoPreset) {
    const file = await createSampleTestPhoto(preset);
    await handleFiles([file]);
  }

  function resolveConflict(choiceLabel: string) {
    setItems((prev) =>
      prev.map((item) =>
        item.id === selectedItem.id
          ? {
              ...item,
              status: 'filled',
              shortValue: choiceLabel,
              value: [choiceLabel],
              humanEdited: true,
              note: `Vom Planer geklärt (${choiceLabel}). Beide Originalbelege bleiben erhalten.`,
            }
          : item,
      ),
    );
    notify(`Geklärt & geschützt: ${choiceLabel}`);
  }

  async function requestCustomerViaServer(item: BrainstormChecklistItem) {
    try {
      const res = await fetch('/api/customer-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // The server allows 3 requests per visit. With the bare appointment id the 4th request
          // of a whole server run failed (also across rehearsals), so add the page session.
          visitId: `${activeAppointment.id}-${visitSessionRef.current}`.slice(0, 100),
          itemId: item.id,
          itemLabel: item.label.slice(0, 120),
        }),
      });
      if (!res.ok) {
        // Show the real reason (limit reached, too many requests) instead of "not connected".
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        notify(`SMS-Anfrage nicht gesendet: ${err.error ?? `HTTP ${res.status}`}`);
        return;
      }
      const data = (await res.json()) as {
        token: string;
        targetMasked?: string;
        deliveryMode?: string;
        demoCodeHint?: string;
      };
      setPendingSmsTicket({
        token: data.token,
        itemId: item.id,
        targetMasked: data.targetMasked ?? 'Kunde',
        demoCodeHint: data.demoCodeHint,
      });
      setBackendConnected(true);
      notify(
        data.deliveryMode === 'demo-outbox'
          ? // No SMS leaves the server in this mode: do not claim one was sent.
            `Anfrage für „${item.label}“ angelegt (Demo ohne echte SMS, SMS_REDIRECT_TO nicht gesetzt)`
          : `Vonage-SMS für „${item.label}“ ausgelöst (${data.targetMasked ?? 'Kunde'} · ${data.deliveryMode ?? 'bereit'})`,
      );
    } catch {
      notify(`SMS-Anfrage für „${item.label}“ nicht gesendet: Server nicht erreichbar`);
    }
  }

  async function confirmCustomer2FAAndFill(item: BrainstormChecklistItem) {
    if (pendingSmsTicket && pendingSmsTicket.itemId === item.id) {
      try {
        await verifyCustomer2FAViaServer({
          token: pendingSmsTicket.token,
          code: pendingSmsTicket.demoCodeHint || '000000',
        });
        setPendingSmsTicket(null);
      } catch (e) {
        // A code that was not confirmed must never fill the field.
        notify(`Code nicht bestätigt: ${(e as Error).message}`);
        return;
      }
    }
    simulateSmsFill(item);
  }

  async function triggerLiveEval() {
    setEvalRunning(true);
    try {
      const report = await runEvalViaServer();
      setLiveEval(report);
      setBackendConnected(true);
      notify(`Eval-Lauf abgeschlossen (${report.cases.length} Testfälle · ${report.mode})`);
    } catch {
      notify('Backend-Server nicht aktiv (`npm run server`) · zeige lokale Vorschau');
    } finally {
      setEvalRunning(false);
    }
  }

  function simulateSmsFill(item: BrainstormChecklistItem) {
    // There is no customer upload page yet, so no real photo arrives here. In the local example
    // visit the drawn sample scene stands in. On a real / test visit the step is shown as what
    // it is, a simulation: no sample picture as "customer photo", no invented value.
    const isExampleVisit = dataSourceLabel === 'Beispielfall';
    if (!isExampleVisit) {
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                status: 'needs_human',
                shortValue: 'Demo: Kundenfoto simuliert',
                value: [],
                note: 'Demo-Simulation: Der Code wurde bestätigt, aber es wurde kein echtes Kundenfoto übertragen. Im echten Ablauf lädt der Hausbesitzer hier sein Foto hoch.',
              }
            : x,
        ),
      );
      notify(`Demo: Rückweg für „${item.label}“ simuliert (kein echtes Kundenfoto)`);
      return;
    }

    const fallbackEvId = item.id.includes('hak') ? 'ev-photo-hak' : 'ev-photo-plate';
    setEvidenceMap((prev) => ({
      ...INITIAL_EVIDENCE,
      ...prev,
    }));
    setItems((prev) =>
      prev.map((x) =>
        x.id === item.id
          ? {
              ...x,
              status: 'filled',
              shortValue: item.id.includes('hak') ? 'HAK 63 A · Foto öffnen' : 'Kundenfoto geprüft',
              value: [
                item.id.includes('hak')
                  ? 'HAK 63 A dokumentiert'
                  : `${item.label} per Kunden-Upload dokumentiert`,
              ],
              evidenceIds: [fallbackEvId],
              note: 'Durch Hausbesitzer nach 2FA-Freigabe nachgereicht (Beispielfall).',
            }
          : x,
      ),
    );
    setActiveEvidenceId(fallbackEvId);
    notify(`Nachgereichtes Kundenfoto für „${item.label}“ übernommen (Beispielfall)`);
  }

  const conflictPhotoChoice = selectedItem?.photoProposal || 'Warmwasserspeicher (300 l)';
  const conflictTranscriptChoice = selectedItem?.transcriptProposal || 'Durchlauferhitzer';

  return (
    <div className={`ap-app ap-${variant}`} data-device={deviceView}>
      {/* Top Monochrome Design & Device Switcher */}
      <div className="ap-design-toolbar" role="region" aria-label="Ansicht und Farbmodus">
        <div className="ap-toolbar-brand">
          <span>APHAN</span>
          <span className="ap-toolbar-badge">
            {dataSourceLabel === 'Beispielfall'
              ? backendConnected
                ? 'Beispielfall · Pipeline bereit'
                : 'Beispielfall · Demo'
              : dataSourceLabel}
          </span>
        </div>

        <div className="ap-toolbar-center">
          <div className="ap-segmented" role="group" aria-label="Geräte-Ansicht">
            <button
              type="button"
              aria-pressed={deviceView === 'handy'}
              onClick={() => {
                setDeviceView('handy');
                setMobileDrawerOpen(false);
              }}
            >
              <Smartphone size={14} />
              <span>Handy</span>
            </button>
            <button
              type="button"
              aria-pressed={deviceView === 'tablet'}
              onClick={() => {
                setDeviceView('tablet');
                setMobileDrawerOpen(false);
              }}
            >
              <Tablet size={14} />
              <span>Tablet</span>
            </button>
            <button
              type="button"
              aria-pressed={deviceView === 'pc'}
              onClick={() => {
                setDeviceView('pc');
                setMobileDrawerOpen(false);
              }}
            >
              <Monitor size={14} />
              <span>PC</span>
            </button>
          </div>

          <button
            type="button"
            className={`ap-toolbar-eval-btn ${evalOpen ? 'active' : ''}`}
            aria-pressed={evalOpen}
            onClick={() => setEvalOpen((v) => !v)}
            title="KI-Evaluation & Benchmark für die Jury öffnen"
          >
            <BarChart3 size={14} />
            <span>Eval</span>
          </button>
        </div>

        <div className="ap-toolbar-right">
          {screenView === 'visit' && (
            <details className="ap-demo-menu">
              <summary>
                <FlaskConical size={14} />
                <span>Demo-Tests</span>
              </summary>
              <div
                className="ap-demo-menu-pop"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button')) {
                    e.currentTarget.closest('details')?.removeAttribute('open');
                  }
                }}
              >
                <span className="ap-demo-menu-label">Lokaler Qualitätscheck</span>
                <button type="button" onClick={() => void testOfflinePreset('dark_cellar')}>
                  Foto zu dunkel
                </button>
                <button type="button" onClick={() => void testOfflinePreset('blurry_plate')}>
                  Foto unscharf
                </button>
                <button type="button" onClick={() => setSimulatedOffline((v) => !v)}>
                  {isOffline ? 'Wieder online' : 'Offline im Keller'}
                </button>
                <button
                  type="button"
                  disabled={simulatingVoice}
                  onClick={() => void runSimulatedLiveDialogue()}
                >
                  {simulatingVoice ? 'Gespräch läuft …' : 'Live-Gespräch testen (Demo)'}
                </button>
                <span className="ap-demo-menu-label">Testbesuch laden (Pipeline)</span>
                {CONNECTED_CASE_PRESETS.filter((preset) => preset.id !== 'demo').map((preset) => (
                  <button
                    type="button"
                    key={preset.id}
                    disabled={pipelineBusy}
                    title={preset.title}
                    onClick={() => void loadTestVisit(preset.id)}
                  >
                    {preset.shortLabel}
                  </button>
                ))}
              </div>
            </details>
          )}
          <div className="ap-segmented" role="group" aria-label="Schwarz oder Weiß">
            <button
              type="button"
              aria-pressed={variant === 'mono-dark'}
              onClick={() => onSwitchVariant('mono-dark')}
            >
              <Moon size={14} />
              <span>Schwarz</span>
            </button>
            <button
              type="button"
              aria-pressed={variant === 'mono-light'}
              onClick={() => onSwitchVariant('mono-light')}
            >
              <Sun size={14} />
              <span>Weiß</span>
            </button>
          </div>
        </div>
      </div>

      <div className="ap-container">
        {/* ================= LEFT COLUMN: Appointments Home OR Field Capture & Checklist ================= */}
        <section
          className="ap-left-pane"
          aria-label={screenView === 'appointments' ? 'Heutige Termine' : 'Hausbesuch'}
        >
          {screenView === 'appointments' ? (
            <AppointmentsHome
              openCountByAppointmentId={openCountByAppointmentId}
              selectedDayId={selectedDayId}
              onSelectDay={setSelectedDayId}
              onOpenAppointment={openAppointment}
              onOpenExampleVisit={() => openAppointment(DEFAULT_APPOINTMENT)}
            />
          ) : (
            <>
              <div className="ap-dark-header ap-visit-header">
                {/* iOS-style navigation bar: ‹ Termine + calm status pills */}
                <header className="ap-topbar">
                  <button
                    type="button"
                    className="ap-nav-back"
                    onClick={() => {
                      setMobileDrawerOpen(false);
                      setScreenView('appointments');
                    }}
                    aria-label="Zurück zu Heutige Termine"
                  >
                    <ChevronLeft size={22} strokeWidth={2.2} />
                    <span>Termine</span>
                  </button>

                  <div className="ap-topbar-right">
                    {isOffline && (
                      <button
                        type="button"
                        className="ap-status-pill is-offline"
                        onClick={() => setSimulatedOffline(false)}
                      >
                        <WifiOff size={13} />
                        <span>
                          {voiceCopilot.queuedOfflineCount > 0
                            ? `Offline (${voiceCopilot.queuedOfflineCount})`
                            : 'Offline'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="ap-status-pill is-icon-only"
                      disabled={speakingTts}
                      onClick={() => void playBasementWarning()}
                      title="Offene Pflichtbelege vor Abfahrt ansagen (Gradium TTS · Stimme Anton)"
                      aria-label="Warnansage mit Stimme Anton abspielen"
                    >
                      <Volume2 size={14} />
                    </button>
                    {voiceCopilot.isListening && (
                      <button
                        type="button"
                        className="ap-status-pill is-recording"
                        onClick={() => voiceCopilot.stopListening()}
                        title="Dauerhafte Sprachaufnahme beenden"
                      >
                        <span className="ap-rec-dot" aria-hidden="true" />
                        <span>Live {voiceCopilot.formattedTimer}</span>
                      </button>
                    )}
                  </div>
                </header>

                {/* Large title: customer, then address · visit type (open count lives in the list) */}
                <div className="ap-visit-title">
                  <h1>{activeAppointment.customerName}</h1>
                  <p>
                    {activeAppointment.address} ·{' '}
                    {splitVisitReason(activeAppointment.visitReason).kind}
                  </p>
                </div>

                {/* Hero Card: Tap directly to start/stop continuous live conversation & waveform */}
                <div
                  className={`ap-question-card ${voiceCopilot.isListening ? 'is-recording' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={voiceCopilot.isListening}
                  aria-label={
                    voiceCopilot.isListening
                      ? 'Dauerhafte Sprachaufnahme beenden'
                      : 'Tippen, um dauerhafte Live-Sprachaufnahme und automatische Auswertung zu starten'
                  }
                  onClick={() => {
                    if (voiceCopilot.isListening) {
                      voiceCopilot.stopListening();
                    } else {
                      void voiceCopilot.startListening();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (voiceCopilot.isListening) {
                        voiceCopilot.stopListening();
                      } else {
                        void voiceCopilot.startListening();
                      }
                    }
                  }}
                >
                  <div className="ap-question-top">
                    <span className="ap-eyebrow">
                      {voiceCopilot.isListening ? (
                        <span className="ap-rec-indicator">
                          <span className="ap-rec-dot" aria-hidden="true" />
                          <span>
                            Live-Aufnahme · {voiceCopilot.formattedTimer}
                            {voiceCopilot.isProcessingChunk ? ' · wertet aus …' : ''}
                          </span>
                        </span>
                      ) : nextOpenQuestion ? (
                        'Nächste Frage'
                      ) : (
                        'Begehung vollständig'
                      )}
                    </span>
                    <span className="ap-question-action-hint">
                      {voiceCopilot.isListening
                        ? 'Tippen zum Stoppen'
                        : voiceCopilot.transcriptHistory.length > 0
                          ? `${voiceCopilot.transcriptHistory.length} Segment${voiceCopilot.transcriptHistory.length > 1 ? 'e' : ''} ausgewertet`
                          : 'Daueraufnahme starten'}
                    </span>
                  </div>
                  <h2 className="ap-question-headline">
                    {nextOpenQuestion
                      ? nextOpenQuestion.id === 'hot-water'
                        ? 'Wie wird das Warmwasser erzeugt?'
                        : nextOpenQuestion.id === 'outdoor-location'
                          ? 'Wo steht die Außeneinheit?'
                          : nextOpenQuestion.id === 'hak-photo'
                            ? 'Wo sitzt der Hausanschlusskasten?'
                            : `${nextOpenQuestion.label} prüfen`
                      : 'Alle Punkte mit Originalbeleg verknüpft'}
                  </h2>

                  <div
                    className={`ap-waveform ${voiceCopilot.isListening ? 'live' : ''}`}
                    aria-hidden="true"
                  >
                    {voiceCopilot.waveBars.map((h, i) => (
                      <span key={i} style={{ height: `${h}px` }} />
                    ))}
                  </div>

                  {(voiceCopilot.isListening ||
                    voiceCopilot.isProcessingChunk ||
                    voiceCopilot.queuedOfflineCount > 0 ||
                    voiceCopilot.transcriptHistory.length > 0) && (
                    <div
                      className="ap-live-transcript-strip"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button')) {
                          e.stopPropagation();
                        }
                      }}
                    >
                      <div className="ap-live-transcript-row">
                        {isOffline && voiceCopilot.queuedOfflineCount > 0 ? (
                          <span className="ap-offline-hint">
                            <WifiOff size={12} />
                            <span>
                              {voiceCopilot.queuedOfflineCount}{' '}
                              {voiceCopilot.queuedOfflineCount === 1 ? 'Segment' : 'Segmente'}{' '}
                              offline gesichert · wertet bei Netz sofort aus
                            </span>
                          </span>
                        ) : voiceCopilot.lastStatusBadge ? (
                          <span className="ap-live-status-chip">
                            <span>{voiceCopilot.lastStatusBadge}</span>
                          </span>
                        ) : null}

                        {voiceCopilot.transcriptHistory.length > 1 && (
                          <button
                            type="button"
                            className="ap-live-log-toggle"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowTranscriptLog((v) => !v);
                            }}
                          >
                            {showTranscriptLog
                              ? 'Verlauf ausblenden'
                              : `Verlauf (${voiceCopilot.transcriptHistory.length})`}
                          </button>
                        )}
                      </div>

                      {voiceCopilot.interimPreview ? (
                        <p className="ap-live-utterance is-interim">
                          Live: „{voiceCopilot.interimPreview} …“
                        </p>
                      ) : voiceCopilot.transcriptHistory.length > 0 ? (
                        <p className="ap-live-utterance">
                          <strong>
                            {
                              voiceCopilot.transcriptHistory[
                                voiceCopilot.transcriptHistory.length - 1
                              ].timestamp
                            }{' '}
                            ·{' '}
                            {
                              voiceCopilot.transcriptHistory[
                                voiceCopilot.transcriptHistory.length - 1
                              ].speakerLabel
                            }
                            :
                          </strong>{' '}
                          „
                          {
                            voiceCopilot.transcriptHistory[
                              voiceCopilot.transcriptHistory.length - 1
                            ].text
                          }
                          “
                        </p>
                      ) : null}

                      {showTranscriptLog && voiceCopilot.transcriptHistory.length > 1 && (
                        <div className="ap-live-log-list">
                          {voiceCopilot.transcriptHistory.map((entry) => (
                            <div key={entry.id} className="ap-live-log-item">
                              <strong>
                                {entry.timestamp} · {entry.speakerLabel}:
                              </strong>{' '}
                              „{entry.text}“
                              {entry.appliedLabels.length > 0
                                ? ` (${entry.appliedLabels.join(', ')})`
                                : ''}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Zone Cards (Dach, Keller, Wohnraum, Außen — gefiltert nach Termin-Umfang) */}
                <div className="ap-zones" role="tablist" aria-label="Bereiche im Haus">
                  {scopedZones.map((zone) => {
                    const zItems = scopedItems.filter((i) => i.zoneId === zone.id);
                    const zDone = zItems.filter((i) => i.status === 'filled').length;
                    const selected = activeZone === zone.id;
                    const progress = zItems.length > 0 ? (zDone / zItems.length) * 100 : 0;
                    return (
                      <button
                        type="button"
                        role="tab"
                        key={zone.id}
                        aria-selected={selected}
                        aria-label={`${zone.title}: ${zDone} von ${zItems.length} erledigt`}
                        className={`ap-zone-card ${selected ? 'selected' : ''}`}
                        onClick={() => setActiveZone(selected ? 'all' : zone.id)}
                      >
                        <span className="ap-zone-name">{zone.title}</span>
                        <span className="ap-zone-count">
                          {zDone}
                          <span>/{zItems.length}</span>
                        </span>
                        <span className="ap-zone-bar" aria-hidden="true">
                          <span style={{ width: `${progress}%` }} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Checklist Sheet */}
              <div className="ap-sheet">
                <div className="ap-sheet-grabber" aria-hidden="true" />

                <div className="ap-sheet-head">
                  <h2>Checkliste</h2>
                  <div className="ap-quiet-tabs" role="tablist" aria-label="Ansicht filtern">
                    <button
                      type="button"
                      aria-pressed={listFilter === 'all'}
                      onClick={() => setListFilter('all')}
                    >
                      Alle
                    </button>
                    <button
                      type="button"
                      aria-pressed={listFilter === 'open'}
                      onClick={() => setListFilter('open')}
                    >
                      Offen <span className="ap-tab-count">{openCount}</span>
                    </button>
                  </div>
                </div>

                {/* Sticky Top Kamera + Video Action Bar */}
                <div className="ap-sticky-camera-bar">
                  <button
                    type="button"
                    className="ap-camera-cta"
                    onClick={() => openGuidedCamera()}
                  >
                    <Camera size={20} strokeWidth={1.9} />
                    <span>Kamera</span>
                  </button>
                  <button
                    type="button"
                    className="ap-video-upload-cta"
                    disabled={pipelineBusy}
                    onClick={() => videoInputRef.current?.click()}
                    title="Rundgang-Video (.mp4 / .mov / .webm) hochladen — scharfe Frames + Gradium STT"
                    aria-label="Rundgang-Video importieren"
                  >
                    <Film size={18} strokeWidth={1.9} />
                    <span>Video</span>
                  </button>
                  <input
                    ref={videoInputRef}
                    type="file"
                    accept="video/mp4,video/quicktime,video/webm,video/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleFiles(e.target.files);
                      }
                      e.target.value = '';
                    }}
                  />
                </div>

                <div className="ap-list" ref={listRef}>
                  {visibleItems.map((item) => {
                    const ev = item.evidenceIds[0] ? evidenceMap[item.evidenceIds[0]] : undefined;
                    const risk = risks.find((r) => r.relatedItemId === item.id);
                    const riskOpen = Boolean(risk) && !item.humanEdited;
                    const isCurrent = selectedItem?.id === item.id && !activeCaptureId;
                    const eur = risk ? formatEurRange(risk.costMinEur, risk.costMaxEur) : '';

                    // The Euro range is always shown next to the field it belongs to, also when
                    // the field is filled or its photo is missing. "Foto fehlt" only for photo
                    // fields: text fields say "Angabe fehlt" (comes from the pipeline adapter).
                    const subtitle =
                      item.status === 'missing'
                        ? `${/fehlt/.test(item.shortValue) ? item.shortValue : 'Foto fehlt'}${risk ? ` · ${eur}` : ''}`
                        : item.id === 'nameplate' && item.status === 'filled'
                          ? 'Foto öffnen'
                          : risk
                            ? item.status === 'filled'
                              ? `${item.shortValue} · ${eur}`
                              : `${eur} · prüfen`
                            : item.shortValue;

                    return (
                      <button
                        type="button"
                        key={item.id}
                        className={`ap-row ${isCurrent ? 'active' : ''}`}
                        onClick={() => openItem(item, true)}
                      >
                        <span
                          className={`ap-check ${riskOpen && item.status === 'filled' ? 'needs_human' : item.status}`}
                          aria-hidden="true"
                        >
                          {item.status === 'filled' && !riskOpen ? (
                            <Check size={15} strokeWidth={2.5} />
                          ) : riskOpen ||
                            item.status === 'conflict' ||
                            item.status === 'needs_human' ? (
                            <span className="ap-bang">!</span>
                          ) : null}
                        </span>

                        <span className="ap-row-copy">
                          <span className="ap-row-title">{item.label}</span>
                          <span className={`ap-row-sub ${item.status}`}>{subtitle}</span>
                        </span>

                        <span className="ap-row-right">
                          {ev?.type === 'transcript' && (
                            <span className="ap-row-audio" title={ev.slotLabel}>
                              <MiniWaveIcon />
                              <span>{ev.slotLabel.replace(/^Ton\s*·?\s*/, '')}</span>
                            </span>
                          )}
                          {ev?.type === 'photo' && (ev.customImageUrl || ev.illustrationKind) && (
                            <span className="ap-thumb-wrap">
                              <SceneThumbnail
                                kind={ev.illustrationKind}
                                customImageUrl={ev.customImageUrl}
                              />
                            </span>
                          )}
                          <ChevronRight size={16} strokeWidth={2.2} className="ap-chevron" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </section>

        {/* ================= RIGHT COLUMN (iPad & PC Master-Detail / Mobile Slide-Up Sheet) ================= */}
        <aside
          className={`ap-right-pane ${mobileDrawerOpen ? 'open' : ''}`}
          aria-label={screenView === 'appointments' ? 'Terminvorschau' : 'Beleg-Ansicht'}
        >
          <div
            className="ap-backdrop"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />

          <div className="ap-detail-panel">
            <div className="ap-mobile-close-row">
              <div className="ap-sheet-grabber" />
              <button
                type="button"
                className="ap-icon-close"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Schließen"
              >
                <X size={18} />
              </button>
            </div>

            {screenView === 'appointments' ? (
              <div className="ap-appt-preview-pane">
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {activeDay.appointments.length > 0 ? 'Nächster Termin' : 'Tagesübersicht'}
                    </span>
                    <span className="ap-demo-tag">{dataSourceLabel}</span>
                  </div>

                  {activeDay.appointments.length > 0 ? (
                    <>
                      <h3>{activeDay.appointments[0].customerName}</h3>
                      <p className="ap-detail-desc">
                        {activeDay.appointments[0].address} ·{' '}
                        {splitVisitReason(activeDay.appointments[0].visitReason).kind}
                      </p>

                      <div className="ap-stat-strip">
                        <div>
                          <span>Uhrzeit</span>
                          <strong>{activeDay.appointments[0].time} Uhr</strong>
                        </div>
                        <div>
                          <span>Termine heute</span>
                          <strong>{activeDay.appointments.length}</strong>
                        </div>
                        <div>
                          <span>Offene Punkte</span>
                          <strong>
                            {openCountByAppointmentId[activeDay.appointments[0].id] ?? openCount}
                          </strong>
                        </div>
                      </div>

                      <div className="ap-action-row" style={{ marginTop: 18 }}>
                        <button
                          type="button"
                          className="ap-dark-action"
                          onClick={() => openAppointment(activeDay.appointments[0])}
                        >
                          <span>Hausbesuch öffnen</span>
                          <ChevronRight size={16} />
                        </button>
                        {activeDay.appointments[1] && (
                          <button
                            type="button"
                            className="ap-light-action"
                            onClick={() => openAppointment(activeDay.appointments[1])}
                          >
                            {activeDay.appointments[1].time} ·{' '}
                            {activeDay.appointments[1].customerName}
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <h3>{activeDay.fullDateLabel}</h3>
                      <p className="ap-detail-desc">Keine Hausbesuche geplant.</p>
                      <div className="ap-action-row" style={{ marginTop: 18 }}>
                        <button
                          type="button"
                          className="ap-dark-action"
                          onClick={() => openAppointment(DEFAULT_APPOINTMENT)}
                        >
                          <span>Beispielbesuch öffnen</span>
                          <ChevronRight size={16} />
                        </button>
                        <button
                          type="button"
                          className="ap-light-action"
                          onClick={() => setSelectedDayId(DEFAULT_DAY_ID)}
                        >
                          Zu Sa 28 wechseln
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : activeCapture ? (
              /* Local Photo Quality Check Result */
              <>
                <ZoomablePhotoStage
                  customImageUrl={activeCapture.url}
                  evidenceKey={activeCapture.id}
                />
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {activeCapture.report.status === 'warn'
                        ? 'Lokale Bildprüfung · Warnung'
                        : 'Lokale Bildprüfung · In Ordnung'}
                    </span>
                    <button
                      type="button"
                      className="ap-text-btn"
                      onClick={() => setActiveCaptureId(null)}
                    >
                      Zurück zum Feld
                    </button>
                  </div>
                  <h3>{activeCapture.report.summary}</h3>
                  <p className="ap-detail-desc">{activeCapture.report.guidance}</p>
                  <div className="ap-stat-strip">
                    <div>
                      <span>Helligkeit</span>
                      <strong>{activeCapture.report.metrics.brightness} / 255</strong>
                    </div>
                    <div>
                      <span>Schärfe</span>
                      <strong>{activeCapture.report.metrics.sharpness}</strong>
                    </div>
                    <div>
                      <span>Netzwerk</span>
                      <strong>0 KB (lokal)</strong>
                    </div>
                  </div>
                  {activeCapture.report.status === 'warn' && (
                    <div className="ap-action-row" style={{ marginTop: 16 }}>
                      <button
                        type="button"
                        className="ap-dark-action"
                        onClick={() => openGuidedCamera(activeCapture.targetItemId)}
                      >
                        <Camera size={15} />
                        <span>Im Sucher neu aufnehmen</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : selectedItem ? (
              /* Single Clean Stage + Focused Decision Card */
              <>
                {/* Top Stage: Either Photo Viewer OR Calm Audio Quote Stage */}
                {activeEvidence?.type === 'photo' ? (
                  <ZoomablePhotoStage
                    kind={activeEvidence.illustrationKind}
                    customImageUrl={activeEvidence.customImageUrl}
                    box2d={activeEvidence.box_2d}
                    boxLabel={activeEvidence.boxLabel}
                    evidenceKey={activeEvidence.id}
                  />
                ) : activeEvidence?.type === 'transcript' ? (
                  <div className="ap-quote-stage">
                    <div className="ap-quote-top">
                      <span className="ap-ton-pill dark">
                        <MiniWaveIcon />
                        <span>{activeEvidence.slotLabel}</span>
                      </span>
                      <span>Wörtliches Zitat · {activeEvidence.speaker}</span>
                    </div>
                    <blockquote>{activeEvidence.excerpt}</blockquote>
                  </div>
                ) : (
                  <div className="ap-empty-stage">
                    <span className="ap-empty-stage-icon" aria-hidden="true">
                      <Camera size={24} strokeWidth={1.7} />
                    </span>
                    <strong>Noch kein Foto</strong>
                    <span>Ohne Beleg wird nichts geschätzt.</span>
                  </div>
                )}

                {/* Source Switcher Pills (only when field has multiple sources, e.g. Photo + Audio!) */}
                {selectedItem.evidenceIds.length > 1 && (
                  <div className="ap-source-pills">
                    {selectedItem.evidenceIds.map((id) => {
                      const ev = evidenceMap[id];
                      if (!ev) return null;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={activeEvidence?.id === id}
                          onClick={() => setActiveEvidenceId(id)}
                        >
                          {ev.slotLabel}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Detail & Decision Card */}
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {selectedItem.status === 'conflict'
                        ? 'Widerspruch'
                        : selectedItem.status === 'needs_human'
                          ? 'Fachprüfung vor Angebot'
                          : selectedItem.status === 'missing'
                            ? 'Pflichtbeleg fehlt'
                            : selectedItem.humanEdited
                              ? 'Vom Planer bestätigt'
                              : 'Mit Originalquelle belegt'}
                    </span>
                    <span className="ap-demo-tag">{dataSourceLabel}</span>
                  </div>

                  <h3>{selectedItem.label}</h3>
                  <p className="ap-detail-desc">{selectedItem.note}</p>

                  {/* Filled Value Pill */}
                  {selectedItem.status === 'filled' && (
                    <div className="ap-confirmed-box">
                      <span className="ap-check filled">
                        <Check size={14} strokeWidth={2.5} />
                      </span>
                      <div>
                        <strong>{selectedItem.value.join(' · ')}</strong>
                        <span>
                          {selectedItem.humanEdited
                            ? 'Menschliche Klärung gespeichert (geschützt bei Neu-Analyse)'
                            : 'Direkt aus Beleg übernommen'}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Dynamic Side-by-Side Conflict Resolution */}
                  {selectedItem.status === 'conflict' && (
                    <div className="ap-conflict-grid">
                      <button
                        type="button"
                        className="ap-choice-card primary"
                        onClick={() => resolveConflict(conflictPhotoChoice)}
                      >
                        <span className="ap-choice-kicker">
                          <Camera size={13} strokeWidth={2} />
                          Foto-Beleg
                        </span>
                        <strong>{conflictPhotoChoice}</strong>
                        <span className="ap-choice-cta">Foto bestätigen</span>
                      </button>

                      <button
                        type="button"
                        className="ap-choice-card"
                        onClick={() => resolveConflict(conflictTranscriptChoice)}
                      >
                        <span className="ap-choice-kicker">
                          <Mic size={13} strokeWidth={2} />
                          Gesprächs-Zitat
                        </span>
                        <strong>{conflictTranscriptChoice}</strong>
                        <span className="ap-choice-cta">Aussage bestätigen</span>
                      </button>
                    </div>
                  )}

                  {/* Missing Item Follow-Up: Direct Guided Camera OR Vonage SMS */}
                  {selectedItem.status === 'missing' && (
                    <div className="ap-action-stack">
                      <button
                        type="button"
                        className="ap-dark-action"
                        onClick={() => openGuidedCamera(selectedItem.id)}
                      >
                        <Camera size={16} />
                        <span>Foto aufnehmen</span>
                      </button>
                      {pendingSmsTicket?.itemId === selectedItem.id ? (
                        <button
                          type="button"
                          className="ap-light-action"
                          onClick={() => void confirmCustomer2FAAndFill(selectedItem)}
                        >
                          <Check size={16} />
                          <span>Code bestätigen & Foto übernehmen</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ap-light-action"
                          onClick={() => void requestCustomerViaServer(selectedItem)}
                        >
                          <Send size={15} />
                          <span>Kunde per SMS fragen</span>
                        </button>
                      )}
                      {pendingSmsTicket?.itemId !== selectedItem.id && (
                        <button
                          type="button"
                          className="ap-text-btn ap-demo-link"
                          onClick={() => void confirmCustomer2FAAndFill(selectedItem)}
                        >
                          Demo: nachgereichtes Foto testen
                        </button>
                      )}
                    </div>
                  )}

                  {/* Euro Risk Radar (Connected with Yang's Tavily / Curated Norm Citations) */}
                  {relatedRisk && (
                    <div className="ap-risk-box">
                      <div className="ap-risk-top">
                        <div>
                          <span className="ap-eyebrow">Kalkulationsrisiko</span>
                          <strong>{relatedRisk.title}</strong>
                        </div>
                        <span className="ap-eur-pill">
                          {formatEurRange(relatedRisk.costMinEur, relatedRisk.costMaxEur)}
                        </span>
                      </div>
                      <p>{relatedRisk.explanation}</p>
                      <small>
                        {relatedRisk.normCode}
                        {relatedRisk.normUrl ? (
                          <>
                            {' · '}
                            <a
                              href={relatedRisk.normUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="ap-norm-link"
                            >
                              Quelle öffnen
                            </a>
                          </>
                        ) : null}
                      </small>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </aside>
      </div>

      {evalOpen && (
        <div
          className="ap-eval-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="KI-Evaluation und Benchmark"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEvalOpen(false);
          }}
        >
          <div className="ap-eval-modal">
            <div className="ap-eval-modal-head">
              <div>
                <span className="ap-eyebrow">Jury-Prüfstand · Nicht im Endkunden-Produkt</span>
                <h3>KI-Evaluation (Ground Truth)</h3>
              </div>
              <button
                type="button"
                className="ap-eval-close-btn"
                onClick={() => setEvalOpen(false)}
                aria-label="Evaluation schließen"
              >
                <X size={18} />
              </button>
            </div>

            <div className="ap-eval-sheet">
              <div className="ap-eval-summary">
                <div>
                  <span>Felder</span>
                  <strong>
                    {liveEval
                      ? `${liveEval.cases.reduce((s, c) => s + c.correctFields, 0)} / ${liveEval.cases.reduce((s, c) => s + c.totalFields, 0)}`
                      : '21 / 23'}
                  </strong>
                </div>
                <div>
                  <span>Konflikte</span>
                  <strong>
                    {liveEval
                      ? `${liveEval.cases.reduce((s, c) => s + c.conflictsDetected, 0)} / ${liveEval.cases.reduce((s, c) => s + c.conflictsExpected, 0)}`
                      : '1 / 1'}
                  </strong>
                </div>
                <div>
                  <span>Geraten</span>
                  <strong>
                    {liveEval
                      ? liveEval.cases.reduce((s, c) => s + c.hallucinatedOnMissing, 0)
                      : '0'}
                  </strong>
                </div>
              </div>
              {liveEval
                ? liveEval.cases.map((c) => (
                    <div key={c.caseId} className="ap-eval-row">
                      <div>
                        <strong>{c.title}</strong>
                        <span>
                          Konflikte {c.conflictsDetected}/{c.conflictsExpected} · Fehlend geraten:{' '}
                          {c.hallucinatedOnMissing}
                        </span>
                      </div>
                      <em>
                        {c.correctFields}/{c.totalFields}
                      </em>
                    </div>
                  ))
                : SYNTHETIC_EVAL_PREVIEW.map((c) => (
                    <div key={c.caseId} className="ap-eval-row">
                      <div>
                        <strong>{c.title}</strong>
                        <span>
                          {c.knownLimit === '—' ? 'Alle Quellen verifiziert' : c.knownLimit}
                        </span>
                      </div>
                      <em>{c.fieldsMatched}</em>
                    </div>
                  ))}
              <div className="ap-eval-footer">
                <p className="ap-footnote">
                  {liveEval
                    ? `Echter Lauf (${liveEval.mode}) · ${new Date(liveEval.runAt).toLocaleTimeString('de-DE')}`
                    : 'Vorschau mit Beispielwerten'}
                </p>
                <button
                  type="button"
                  className="ap-light-action ap-eval-run"
                  disabled={evalRunning}
                  onClick={() => void triggerLiveEval()}
                >
                  {evalRunning ? 'Läuft …' : 'Eval starten'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <CameraViewfinderModal
        open={cameraOpen}
        targetLabel={selectedItem?.label}
        targetSlots={cameraTargetSlots}
        activeSlotId={cameraSlotId}
        onSelectSlot={setCameraSlotId}
        onClose={() => setCameraOpen(false)}
        onCaptureFiles={(files, slotId) => void handleFiles(files, slotId)}
      />

      {toast && (
        <div className="ap-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

function MiniWaveIcon() {
  return (
    <svg width="15" height="14" viewBox="0 0 15 14" fill="none" aria-hidden="true">
      <path
        d="M1.5 6V8M4.5 3.5V10.5M7.5 1.5V12.5M10.5 4V10M13.5 5.5V8.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

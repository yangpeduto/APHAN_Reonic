import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Film,
  FlaskConical,
  Monitor,
  Moon,
  PenLine,
  Send,
  Smartphone,
  Sparkles,
  Sun,
  Tablet,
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
  type ActiveQuestionContext,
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
  validatePhotoBatchLimits,
  verifyCustomer2FAViaServer,
} from '../../pipeline/client';
import type { EvalBenchmarkReport, InputPhoto, InputTranscriptSegment } from '../../pipeline/types';
import {
  formatConciseQuestion,
  getOrderedOpenQuestions,
  getQuestionCardState,
} from './NextQuestionCard';
import {
  AnswerProposalPanel,
  expandTradeAbbreviations,
  type PendingAnswer,
} from './AnswerProposal';
import { shouldHoldSpokenPatchForConfirmation } from './spokenAnswerPolicy';
import { DetailItemManualAndExample } from './DetailItemManualAndExample';
import { removePendingAnswersForItem } from './detailManualAndExampleLogic';
import { ConflictCard } from './ConflictCard';
import {
  RecordingConsentSheet,
  formatActiveConsentMode,
  type RecordingConsent,
  type RecordingConsentMode,
} from './RecordingConsentSheet';
import {
  CONNECTED_CASE_PRESETS,
  analyzeUploadedPayloadsForUi,
  checkBackendHealth,
  loadPipelineCaseForUi,
  mergeStudioItemsPreservingHumanEdits,
} from './studioPipelineBridge';
import {
  canStartExplicitMediaAnalysis,
  collectCapturesReadyForUpload,
  partitionSelectedMediaFiles,
  removePendingItemById,
  type PendingVideoItem,
} from './mediaUploadGuard';
import { useVisitPersistence } from './useVisitPersistence';
import { isUntouchedOfflineSnapshot } from './visitStateStore';
import { ACCESS_CODE_REQUIRED_MESSAGE, isAccessCodeRequired } from '../../apiAccess';
import { deleteVisitRecording } from './visitRecordingStore';
import {
  formatEvidencePillLabel,
  getAppointmentOpenCount,
  getChecklistRowSubtitle,
  getEmptyStageCopy,
  isPhotoChecklistItem,
  isSignatureItem,
  pickInitialSelectedItem,
  resolveConflictSources,
} from './visitCaseHelpers';
import { SignatureNoticeBox, VisitErrorState, VisitLoadingState } from './VisitCaseStates';
import { QuoteAudioControl, VisitRecordingRow, useVisitRecordingPlayer } from './RecordingPlayback';
import { VisitSummarySheet } from './VisitSummarySheet';
import { TranscriptHistory } from './TranscriptHistory';
import { PendingAnswerNotice } from './PendingAnswerNotice';
import './aphanFieldStudio.css';

export type StudioThemeVariant = 'mono-dark' | 'mono-light' | 'warm-field' | 'werkstatt-studio';
type DeviceView = 'handy' | 'tablet' | 'pc';

/** Narrow screen, or a touch device held sideways (landscape phone). Mirrors the CSS. */
const REAL_PHONE_QUERY = '(max-width: 600px), (pointer: coarse) and (max-height: 500px)';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mql = window.matchMedia?.(query);
    if (!mql) return;
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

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

type PerAppointmentVisitState = {
  items: BrainstormChecklistItem[];
  evidenceMap: Record<string, BrainstormEvidence>;
  risks: BrainstormRisk[];
  voiceNotes: InputTranscriptSegment[];
  localCaptures: LocalCaptureItem[];
  pendingVideos?: PendingVideoItem[];
  pendingUploadCaptureIds?: string[];
  autoDetectedScopes: VisitScopeTag[];
  dataSourceLabel: string;
  selectedItemId?: string;
  activeEvidenceId?: string;
};

function isCameraCapturableItem(item: BrainstormChecklistItem): boolean {
  if (isSignatureItem(item)) return false;
  return isPhotoChecklistItem(item);
}

function isStrictPhotoOnlySlot(item: BrainstormChecklistItem): boolean {
  if (isSignatureItem(item)) return false;
  if (item.itemType === 'Image') return true;
  const s = `${item.id} ${item.label}`.toLowerCase();
  return (
    item.id === 'hak-photo' ||
    item.id === 'outdoor-location' ||
    s.startsWith('photo_') ||
    s.startsWith('photos_')
  );
}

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
  const [chosenDeviceView, setDeviceView] = useState<DeviceView>(() =>
    window.innerWidth < 768 ? 'handy' : 'pc',
  );
  // On a real phone the Handy/Tablet/PC simulation makes no sense: always the phone layout.
  const isRealPhone = useMediaQuery(REAL_PHONE_QUERY);
  const deviceView: DeviceView = isRealPhone ? 'handy' : chosenDeviceView;
  const [screenView, setScreenView] = useState<'appointments' | 'visit'>('appointments');
  const [selectedDayId, setSelectedDayId] = useState<string>(DEFAULT_DAY_ID);
  const [activeAppointment, setActiveAppointment] = useState<FieldAppointment>(DEFAULT_APPOINTMENT);

  const [items, setItems] = useState<BrainstormChecklistItem[]>([]);
  const [evidenceMap, setEvidenceMap] = useState<Record<string, BrainstormEvidence>>({});
  const [risks, setRisks] = useState<BrainstormRisk[]>([]);
  // Answers heard in the conversation wait here until the consultant confirms them.
  const [pendingAnswers, setPendingAnswers] = useState<PendingAnswer[]>([]);
  const [askAgainItemId, setAskAgainItemId] = useState<string | null>(null);
  const [recordingConsents, setRecordingConsents] = useState<Record<string, RecordingConsent>>({});
  const [consentSheetOpen, setConsentSheetOpen] = useState(false);
  // The recording choice is asked once per opening of a visit; to change it, go back to the
  // appointments and open the visit again (no extra control in the card).
  const [consentAskedForVisitId, setConsentAskedForVisitId] = useState<string | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('');
  const [caseLoading, setCaseLoading] = useState<boolean>(false);
  const [caseLoadError, setCaseLoadError] = useState<string | null>(null);
  const [visitStateVersion, setVisitStateVersion] = useState<number>(0);
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  // Honest home badge: "Pipeline bereit" only when the server has a Gemini key.
  const [backendReadiness, setBackendReadiness] = useState<'ready' | 'no-ai'>('ready');
  const [pipelineBusy, setPipelineBusy] = useState<boolean>(false);

  const [activeZone, setActiveZone] = useState<ZoneId | 'all'>('all');
  const [listFilter, setListFilter] = useState<'all' | 'open'>('all');
  const [evalOpen, setEvalOpen] = useState(false);
  const [finishWarningOpen, setFinishWarningOpen] = useState(false);
  const [completedAppointmentIds, setCompletedAppointmentIds] = useState<string[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [activeEvidenceId, setActiveEvidenceId] = useState<string>('');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [online, setOnline] = useState(navigator.onLine);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [voiceNotes, setVoiceNotes] = useState<InputTranscriptSegment[]>([]);
  const [simulatingVoice, setSimulatingVoice] = useState(false);
  const [autoDetectedScopes, setAutoDetectedScopes] = useState<VisitScopeTag[]>([]);

  const itemsRef = useRef<BrainstormChecklistItem[]>(items);
  itemsRef.current = items;
  const evidenceMapRef = useRef<Record<string, BrainstormEvidence>>(evidenceMap);
  evidenceMapRef.current = evidenceMap;
  const activeAppointmentIdRef = useRef<string>(activeAppointment.id);
  activeAppointmentIdRef.current = activeAppointment.id;
  const activeZoneRef = useRef<ZoneId | 'all'>(activeZone);
  activeZoneRef.current = activeZone;
  const askAgainItemIdRef = useRef<string | null>(askAgainItemId);
  askAgainItemIdRef.current = askAgainItemId;
  const activeAppointmentScopesRef = useRef<VisitScopeTag[]>(activeAppointment.scopes);
  activeAppointmentScopesRef.current = activeAppointment.scopes;
  const autoDetectedScopesRef = useRef<VisitScopeTag[]>(autoDetectedScopes);
  autoDetectedScopesRef.current = autoDetectedScopes;
  const mobileDrawerOpenRef = useRef<boolean>(mobileDrawerOpen);
  mobileDrawerOpenRef.current = mobileDrawerOpen;
  const visitStatesRef = useRef<Record<string, PerAppointmentVisitState>>({});
  const visitLoadedRef = useRef<boolean>(false);
  const loadRequestSeqRef = useRef<number>(0);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraSlotId, setCameraSlotId] = useState<string | undefined>(undefined);
  const [cameraTour, setCameraTour] = useState(false);
  const [liveEval, setLiveEval] = useState<EvalBenchmarkReport | null>(null);
  const [evalRunning, setEvalRunning] = useState(false);
  const [localCaptures, setLocalCaptures] = useState<LocalCaptureItem[]>([]);
  const [pendingUploadCaptureIds, setPendingUploadCaptureIds] = useState<string[]>([]);
  const [pendingVideos, setPendingVideos] = useState<PendingVideoItem[]>([]);
  const [ingestedVideoPhotos, setIngestedVideoPhotos] = useState<InputPhoto[]>([]);
  const [ingestedVideoUrls, setIngestedVideoUrls] = useState<Record<string, string>>({});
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
      // /api/health answers without a session; a missing access code still means no live API.
      setBackendConnected(info.connected && !isAccessCodeRequired());
      setBackendReadiness(info.aiConfigured === false ? 'no-ai' : 'ready');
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

  function computeLiveActiveQuestion(): ActiveQuestionContext | null {
    const baseScopes: VisitScopeTag[] =
      activeAppointmentScopesRef.current.length > 0
        ? activeAppointmentScopesRef.current
        : ['solar', 'heatpump'];
    const scopes = Array.from(new Set([...baseScopes, ...autoDetectedScopesRef.current]));
    const currentItems = itemsRef.current;
    const filtered = currentItems.filter((item) => item.scopes.some((s) => scopes.includes(s)));
    const scoped = filtered.length > 0 ? filtered : currentItems;
    const cardState = getQuestionCardState(
      scoped,
      activeZoneRef.current,
      askAgainItemIdRef.current,
    );
    if (
      cardState.kind !== 'question' ||
      !cardState.item ||
      isSignatureItem(cardState.item) ||
      isStrictPhotoOnlySlot(cardState.item)
    ) {
      return null;
    }
    return {
      itemId: cardState.item.id,
      label: cardState.item.label,
      question: cardState.headline,
    };
  }

  function applyEvaluatedVoiceTurn(targetVisitId: string, turn: LiveTurnServerResponse): string[] {
    if (!turn.segment || targetVisitId !== activeAppointmentIdRef.current) return [];
    const seg = turn.segment;

    // Open points (`missing`) and explicitly re-asked questions (`askAgainItemId`) tick off
    // immediately when a verified answer arrives so the conversation flows briskly.
    // Replacing an ALREADY recorded/flagged value (`status !== 'missing'` with an existing value)
    // still presents a confirmation proposal (`vorher …` + OK) so prior answers are never lost silently.
    const itemsBeforeTurn = new Map(itemsRef.current.map((i) => [i.id, i]));
    const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const proposalPatches = turn.patches.filter((p) => {
      const target = itemsBeforeTurn.get(p.itemId);
      if (!target || target.humanEdited) return false;
      if (p.nextStatus !== 'filled' || p.protectedHumanEdit || p.photoStillRequired) return false;
      const repeatsCurrentAnswer =
        target.status === 'filled' &&
        (target.value.some((v) => sameText(v, p.proposedValue)) ||
          sameText(target.shortValue, p.shortValue));
      if (repeatsCurrentAnswer) return false;

      const isReAskedQuestion = askAgainItemIdRef.current === p.itemId;
      const hasExistingRecordedValue = target.status !== 'missing' && target.value.length > 0;
      return hasExistingRecordedValue && !isReAskedQuestion;
    });
    const proposalItemIds = new Set(proposalPatches.map((p) => p.itemId));
    const autoTickedItemIds = new Set(
      turn.patches
        .filter(
          (p) =>
            p.nextStatus === 'filled' &&
            !p.protectedHumanEdit &&
            !p.photoStillRequired &&
            !proposalItemIds.has(p.itemId),
        )
        .map((p) => p.itemId),
    );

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

    setEvidenceMap((prev) => {
      const next = { ...prev };
      if (turn.patches.length === 0) {
        const fallbackEvId = `ev-${seg.id}`;
        next[fallbackEvId] = {
          id: fallbackEvId,
          type: 'transcript',
          title: `${seg.speakerLabel} · Live-Gespräch (${turn.transcriptionMode})`,
          slotLabel: `Ton ${seg.timestamp}`,
          timestamp: seg.timestamp,
          speaker: seg.speakerLabel,
          excerpt: `„${seg.text}“`,
          highlightPhrase: seg.text.slice(0, 56),
        };
      } else {
        for (const p of turn.patches) {
          const itemEvId = `ev-${seg.id}-${p.itemId}`;
          next[itemEvId] = {
            id: itemEvId,
            type: 'transcript',
            title: `${seg.speakerLabel} · Live-Gespräch (${turn.transcriptionMode})`,
            slotLabel: `Ton ${seg.timestamp}`,
            timestamp: seg.timestamp,
            speaker: seg.speakerLabel,
            excerpt: `„${seg.text}“`,
            highlightPhrase: p.verbatimQuote,
          };
        }
      }
      evidenceMapRef.current = next;
      return next;
    });

    if (turn.risks.length > 0 || turn.patches.length > 0) {
      const resolvedCleanItemIds = new Set(
        turn.patches
          .filter(
            (p) =>
              p.nextStatus === 'filled' && !p.protectedHumanEdit && !proposalItemIds.has(p.itemId),
          )
          .map((p) => p.itemId),
      );
      setRisks((prev) => {
        let next = prev.filter((r) => !resolvedCleanItemIds.has(r.relatedItemId));
        for (const r of turn.risks) {
          const idx = next.findIndex(
            (existing) => existing.id === r.id || existing.relatedItemId === r.relatedItemId,
          );
          if (idx >= 0) next[idx] = r;
          else next = [r, ...next];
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
        if (proposalItemIds.has(p.itemId)) {
          appliedBadges.push(`${matched.label} · Antwort prüfen`);
        } else if (p.protectedHumanEdit) {
          appliedBadges.push(`${matched.label} (geschützt)`);
        } else if (p.nextStatus === 'conflict') {
          appliedBadges.push(`! Widerspruch ${matched.label}`);
        } else if (p.photoStillRequired) {
          appliedBadges.push(`${matched.label} notiert`);
        } else {
          appliedBadges.push(`✓ ${matched.label}`);
        }
      }

      const nextItems = itemsRef.current.map((it) => {
        const patch = turn.patches.find((p) => p.itemId === it.id);
        if (!patch || proposalItemIds.has(it.id)) return it;
        const itemEvId = `ev-${seg.id}-${it.id}`;

        const hasPhoto = it.evidenceIds.some((id) => evidenceMapRef.current[id]?.type === 'photo');
        const nextEvidenceIds =
          patch.nextStatus === 'conflict' && hasPhoto
            ? [...it.evidenceIds.filter((id) => id !== itemEvId), itemEvId]
            : [itemEvId, ...it.evidenceIds.filter((id) => id !== itemEvId)];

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
        const expandedProposed = expandTradeAbbreviations(patch.proposedValue);
        const expandedShort = expandTradeAbbreviations(patch.shortValue || patch.proposedValue);

        return {
          ...it,
          status: patch.nextStatus,
          shortValue: expandedShort,
          value:
            patch.nextStatus === 'conflict' && preservedPhotoProposal
              ? [preservedPhotoProposal, expandedProposed]
              : [expandedProposed],
          evidenceIds: nextEvidenceIds,
          photoProposal: preservedPhotoProposal,
          transcriptProposal: patch.transcriptProposal
            ? expandTradeAbbreviations(patch.transcriptProposal)
            : expandedProposed,
          note: patch.note,
        };
      });

      itemsRef.current = nextItems;
      setItems(nextItems);

      if (autoTickedItemIds.size > 0) {
        setPendingAnswers((prev) =>
          prev.filter((x) => !(x.visitId === targetVisitId && autoTickedItemIds.has(x.itemId))),
        );
        if (askAgainItemIdRef.current && autoTickedItemIds.has(askAgainItemIdRef.current)) {
          askAgainItemIdRef.current = null;
          setAskAgainItemId(null);
        }
      }

      if (proposalPatches.length > 0) {
        setPendingAnswers((prev) => [
          // A newer statement about the same point replaces the older proposal.
          ...prev.filter((x) => !(x.visitId === targetVisitId && proposalItemIds.has(x.itemId))),
          ...proposalPatches.map((p) => ({
            visitId: targetVisitId,
            itemId: p.itemId,
            question: formatConciseQuestion(itemsBeforeTurn.get(p.itemId)!),
            answer: expandTradeAbbreviations(p.shortValue || p.proposedValue),
            previousAnswer: (() => {
              const before = itemsBeforeTurn.get(p.itemId)!;
              if (before.status === 'filled') return before.shortValue;
              // e.g. "200 A" flagged for review, then corrected to "60 A" in the same visit
              if (before.status !== 'missing' && before.value.length > 0) {
                return before.value.join(', ');
              }
              return undefined;
            })(),
            proposedValue: expandTradeAbbreviations(p.proposedValue),
            transcriptProposal: p.transcriptProposal,
            quote: p.verbatimQuote,
            speakerLabel: seg.speakerLabel,
            timestamp: seg.timestamp,
            evidenceId: `ev-${seg.id}-${p.itemId}`,
          })),
        ]);
        setAskAgainItemId((id) => (id && proposalItemIds.has(id) ? null : id));
      }

      const firstPatchedId = turn.patches[0]?.itemId;
      if (firstPatchedId && !mobileDrawerOpenRef.current) {
        setSelectedItemId(firstPatchedId);
        setActiveEvidenceId(`ev-${seg.id}-${firstPatchedId}`);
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
          requiresPhoto: isStrictPhotoOnlySlot(it),
          photoProposal: it.photoProposal || (photoEv ? it.value.join(', ') : undefined),
          humanEdited: it.humanEdited,
        };
      }),
    getActiveQuestion: computeLiveActiveQuestion,
    onTurnEvaluated: applyEvaluatedVoiceTurn,
    onNotify: notify,
  });

  const recordingPlayer = useVisitRecordingPlayer(activeAppointment.id, voiceCopilot.recording);

  // Add newly merged persisted fields to StudioVisitSnapshot (visitStateStore.ts), here, and in apply().
  const visitPersistence = useVisitPersistence({
    snapshot: {
      screenView,
      selectedDayId,
      activeAppointment,
      items,
      evidenceMap,
      risks,
      voiceNotes,
      localCaptures,
      pendingAnswers,
      askAgainItemId,
      autoDetectedScopes,
      dataSourceLabel,
      completedAppointmentIds,
      selectedItemId,
      activeEvidenceId,
      visitStates: visitStatesRef.current,
      recordingConsents,
    },
    apply: (restored) => {
      visitStatesRef.current = restored.visitStates;
      itemsRef.current = restored.items;
      evidenceMapRef.current = restored.evidenceMap;
      activeAppointmentIdRef.current = restored.activeAppointment.id;
      // A restored checklist counts as loaded, so it is not fetched again and keeps being saved.
      visitLoadedRef.current = restored.items.length > 0;
      setScreenView(restored.screenView);
      setSelectedDayId(restored.selectedDayId);
      setActiveAppointment(restored.activeAppointment);
      setItems(restored.items);
      setEvidenceMap(restored.evidenceMap);
      setRisks(restored.risks);
      setVoiceNotes(restored.voiceNotes);
      setLocalCaptures(restored.localCaptures);
      setPendingAnswers(restored.pendingAnswers);
      setAskAgainItemId(restored.askAgainItemId);
      setAutoDetectedScopes(restored.autoDetectedScopes);
      setDataSourceLabel(restored.dataSourceLabel);
      setCompletedAppointmentIds(restored.completedAppointmentIds);
      setSelectedItemId(restored.selectedItemId);
      setActiveEvidenceId(restored.activeEvidenceId);
      setRecordingConsents(restored.recordingConsents ?? {});
      // An open visit that only shows the offline snapshot (e.g. first opened without access
      // code) is analysed live again; a visit with human work is never replaced.
      if (
        restored.screenView === 'visit' &&
        restored.activeAppointment.caseId &&
        isUntouchedOfflineSnapshot(restored)
      ) {
        void loadCaseForAppointment(restored.activeAppointment);
      }
    },
    onStorageError: notify,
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
  // The passage behind an answer that still waits for OK is not linked to the point yet,
  // but must open when the consultant taps its source line.
  const isPendingAnswerEvidence = pendingAnswers.some(
    (p) =>
      p.visitId === activeAppointment.id &&
      p.itemId === selectedItem?.id &&
      p.evidenceId === activeEvidenceId,
  );
  const activeEvidence: BrainstormEvidence | undefined =
    selectedItem?.evidenceIds.includes(activeEvidenceId) || isPendingAnswerEvidence
      ? evidenceMap[activeEvidenceId]
      : selectedItem?.evidenceIds[0]
        ? evidenceMap[selectedItem.evidenceIds[0]]
        : undefined;

  const activeCapture = localCaptures.find((c) => c.id === activeCaptureId);

  const orderedOpenQuestions = useMemo(
    () => getOrderedOpenQuestions(scopedItems, activeZone),
    [scopedItems, activeZone],
  );
  // "Nochmal fragen" keeps that question in front until it is answered.
  const askAgainQuestion = askAgainItemId
    ? scopedItems.find((item) => item.id === askAgainItemId)
    : undefined;
  const nextOpenQuestion = askAgainQuestion ?? orderedOpenQuestions[0];

  const visitPendingAnswers = pendingAnswers.filter(
    (p) => p.visitId === activeAppointment.id && scopedItems.some((item) => item.id === p.itemId),
  );
  const currentProposal = visitPendingAnswers[0];

  // The card looks "live" while the microphone runs and during the demo conversation.
  const cardIsLive = voiceCopilot.isListening || simulatingVoice;

  const selectedPendingAnswer = selectedItem
    ? visitPendingAnswers.find((p) => p.itemId === selectedItem.id)
    : undefined;

  function confirmPendingAnswer(proposal: PendingAnswer) {
    const nextItems = itemsRef.current.map((it) =>
      it.id !== proposal.itemId
        ? it
        : {
            ...it,
            status: 'filled' as const,
            shortValue: proposal.answer,
            value: [proposal.proposedValue],
            evidenceIds: [
              proposal.evidenceId,
              ...it.evidenceIds.filter((id) => id !== proposal.evidenceId),
            ],
            transcriptProposal: proposal.transcriptProposal ?? proposal.proposedValue,
            humanEdited: true,
            note: `Vom Berater bestätigt. ${proposal.speakerLabel} bei ${proposal.timestamp}: „${proposal.quote}“`,
          },
    );
    itemsRef.current = nextItems;
    setItems(nextItems);
    setRisks((prev) => prev.filter((r) => r.relatedItemId !== proposal.itemId));
    setPendingAnswers((prev) =>
      prev.filter((x) => !(x.visitId === proposal.visitId && x.itemId === proposal.itemId)),
    );
    setAskAgainItemId((id) => (id === proposal.itemId ? null : id));
  }

  function askAgainForPendingAnswer(proposal: PendingAnswer) {
    setPendingAnswers((prev) =>
      prev.filter((x) => !(x.visitId === proposal.visitId && x.itemId === proposal.itemId)),
    );
    setAskAgainItemId(proposal.itemId);
  }

  function openPendingAnswerSource(proposal: PendingAnswer) {
    setSelectedItemId(proposal.itemId);
    setActiveCaptureId(null);
    setActiveEvidenceId(proposal.evidenceId);
    setMobileDrawerOpen(true);
  }
  const questionCard = getQuestionCardState(scopedItems, activeZone, askAgainItemId);
  const nextQuestionHeadline = nextOpenQuestion ? questionCard.headline : questionCard.headline;
  const activeConsent = recordingConsents[activeAppointment.id];

  function handleQuestionCardRecordingToggle() {
    if (voiceCopilot.isListening) {
      voiceCopilot.stopListening();
      return;
    }
    if (!activeConsent || consentAskedForVisitId !== activeAppointment.id) {
      setConsentSheetOpen(true);
      return;
    }
    void voiceCopilot.startListening();
  }

  function handleSelectRecordingConsent(mode: RecordingConsentMode) {
    setRecordingConsents((prev) => ({
      ...prev,
      [activeAppointment.id]: {
        mode,
        decidedAt: new Date().toISOString(),
      },
    }));
    setConsentSheetOpen(false);
    setConsentAskedForVisitId(activeAppointment.id);
    if (!voiceCopilot.isListening) {
      void voiceCopilot.startListening();
    }
  }

  const openCount = scopedItems.filter(needsAttention).length;

  // Live open count per appointment (only for visits already loaded into visitStatesRef or active).
  const openCountByAppointmentId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const day of WEEK_DAYS) {
      for (const appt of day.appointments) {
        if (appt.id === activeAppointment.id && visitLoadedRef.current) {
          counts[appt.id] = getAppointmentOpenCount(items, activeScopes);
          continue;
        }
        const saved = visitStatesRef.current[appt.id];
        if (saved) {
          const scopes = Array.from(new Set([...appt.scopes, ...saved.autoDetectedScopes]));
          counts[appt.id] = getAppointmentOpenCount(saved.items, scopes);
        }
      }
    }
    return counts;
  }, [items, activeAppointment.id, activeScopes, visitStateVersion]);
  const activeDay = WEEK_DAYS.find((day) => day.id === selectedDayId) ?? WEEK_DAYS[5];

  // Camera slots built directly from photo-capable checklist items (never hiding hak-photo after spoken notes!)
  const cameraTargetSlots = useMemo<CameraTargetSlot[]>(() => {
    const zoneTitleById = Object.fromEntries(BRAINSTORM_ZONES.map((z) => [z.id, z.title]));
    const candidates = scopedItems.filter(isCameraCapturableItem);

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
    setCameraTour(false);
    setCameraOpen(true);
  }

  // Office test: test-case photos run through the viewfinder, each frame is checked live.
  function openLiveCheckTour() {
    if (isOffline) {
      notify('Test-Rundgang braucht Verbindung — „Wieder online“ wählen');
      return;
    }
    if (!cameraTargetSlots.length) return;
    setCameraSlotId(
      cameraTargetSlots.find((s) => s.status !== 'filled')?.id ?? cameraTargetSlots[0].id,
    );
    setCameraTour(true);
    setCameraOpen(true);
  }

  const pendingUploadIdSet = useMemo(
    () => new Set(pendingUploadCaptureIds),
    [pendingUploadCaptureIds],
  );
  const pendingGoodCaptures = useMemo(
    () => collectCapturesReadyForUpload(localCaptures, pendingUploadIdSet),
    [localCaptures, pendingUploadIdSet],
  );
  const pendingMediaCount = pendingGoodCaptures.length + pendingVideos.length;
  const canAnalyzePending = canStartExplicitMediaAnalysis({
    isOffline,
    pipelineBusy,
    pendingGoodPhotoCount: pendingGoodCaptures.length,
    pendingVideoCount: pendingVideos.length,
  });

  function removePendingVideo(videoId: string) {
    const target = pendingVideos.find((v) => v.id === videoId);
    setPendingVideos((prev) => removePendingItemById(prev, videoId));
    if (target) {
      notify(`Video „${target.name}“ vor dem Upload entfernt`);
    }
  }

  function removePendingCapture(captureId: string) {
    const target = localCaptures.find((c) => c.id === captureId);
    setPendingUploadCaptureIds((prev) => prev.filter((id) => id !== captureId));
    setLocalCaptures((prev) => removePendingItemById(prev, captureId));
    if (activeCaptureId === captureId) {
      setActiveCaptureId(null);
    }
    if (target?.url.startsWith('blob:')) {
      URL.revokeObjectURL(target.url);
    }
    const evId = `ev-local-${captureId}`;
    setEvidenceMap((prev) => {
      if (!(evId in prev)) return prev;
      const next = { ...prev };
      delete next[evId];
      evidenceMapRef.current = next;
      return next;
    });
    const nextItems = itemsRef.current.map((it) => {
      if (!it.evidenceIds.includes(evId)) return it;
      const remainingEvidenceIds = it.evidenceIds.filter((id) => id !== evId);
      if (
        !it.humanEdited &&
        remainingEvidenceIds.length === 0 &&
        it.note.includes('Helligkeits- & Schärfecheck bestanden')
      ) {
        return {
          ...it,
          status: 'missing' as const,
          shortValue: 'Foto fehlt',
          value: [],
          evidenceIds: [],
          note: 'Aufnahme vor dem Upload entfernt — Pflichtfoto noch offen.',
        };
      }
      return {
        ...it,
        evidenceIds: remainingEvidenceIds,
      };
    });
    itemsRef.current = nextItems;
    setItems(nextItems);
    if (target) {
      notify(`Foto „${target.name}“ vor dem Upload entfernt`);
    }
  }

  /**
   * Explicit user action ("Analysieren"): uploads staged videos to `/api/video-ingest`
   * and staged sharp photos + transcript notes to `/api/analyze`. Nothing is uploaded
   * before the user clicks this button.
   */
  async function handleAnalyzePendingMedia() {
    if (pipelineBusy) return;
    if (isOffline) {
      notify('Offline — Upload & Auswertung starten erst wieder mit Verbindung');
      return;
    }
    const stagedGoodCaptures = collectCapturesReadyForUpload(localCaptures, pendingUploadIdSet);
    const stagedVideos = [...pendingVideos];
    if (stagedGoodCaptures.length === 0 && stagedVideos.length === 0) return;

    const reqAppointmentId = activeAppointmentIdRef.current;
    setPipelineBusy(true);

    const ingestedVideoIds = new Set<string>();
    const newVideoPhotos: InputPhoto[] = [];
    const newVideoTranscript: InputTranscriptSegment[] = [];
    const nextFrameUrls: Record<string, string> = { ...ingestedVideoUrls };
    const localUrlsByPhotoId: Record<string, string> = {};
    let totalVideoFrames = 0;
    let videoError: string | null = null;

    try {
      if (stagedVideos.length > 0) {
        notify(
          stagedVideos.length === 1
            ? `Video „${stagedVideos[0].name}“ wird ausgewertet (scharfe Frames + Gradium STT) …`
            : `${stagedVideos.length} Videos werden ausgewertet (scharfe Frames + Gradium STT) …`,
        );
        for (const video of stagedVideos) {
          try {
            const ingested = await ingestVideoViaServer(video.file, { language: 'de' });
            ingestedVideoIds.add(video.id);
            totalVideoFrames += ingested.frames.length;
            for (const p of ingested.photos) {
              if (p.base64Data) {
                const dataUrl = `data:${p.mimeType};base64,${p.base64Data}`;
                nextFrameUrls[p.fileName] = dataUrl;
                localUrlsByPhotoId[p.id] = dataUrl;
              }
            }
            newVideoPhotos.push(...ingested.photos);
            newVideoTranscript.push(...ingested.transcript);
          } catch (err) {
            videoError = err instanceof Error ? err.message : 'Video-Verarbeitung fehlgeschlagen';
            break;
          }
        }
      }

      if (activeAppointmentIdRef.current !== reqAppointmentId) return;

      const mergedVideoPhotos = [...ingestedVideoPhotos, ...newVideoPhotos];
      const mergedNotes = [...voiceNotes, ...newVideoTranscript];
      if (ingestedVideoIds.size > 0) {
        setIngestedVideoPhotos(mergedVideoPhotos);
        setIngestedVideoUrls(nextFrameUrls);
        setVoiceNotes(mergedNotes);
        setPendingVideos((prev) => prev.filter((v) => !ingestedVideoIds.has(v.id)));
      }

      const existingVideoBase64Chars = mergedVideoPhotos.reduce(
        (sum, p) => sum + (p.base64Data?.length ?? 0),
        0,
      );
      const allGoodCaptures = localCaptures.filter((c) => c.report.status === 'good');
      const batchCheck = validatePhotoBatchLimits(
        allGoodCaptures.map((c) => ({ name: c.name, size: c.file.size })),
        {
          photoCount: mergedVideoPhotos.length,
          base64Chars: existingVideoBase64Chars,
        },
      );
      if (!batchCheck.ok) {
        notify(batchCheck.error);
        return;
      }

      const localInputPhotos =
        allGoodCaptures.length > 0
          ? await filesToInputPhotos(
              allGoodCaptures.map((c) => c.file),
              {
                photoCount: mergedVideoPhotos.length,
                base64Chars: existingVideoBase64Chars,
              },
            )
          : [];
      localInputPhotos.forEach((photo, idx) => {
        const cap = allGoodCaptures[idx];
        if (cap?.url) localUrlsByPhotoId[photo.id] = cap.url;
      });
      for (const p of mergedVideoPhotos) {
        if (!localUrlsByPhotoId[p.id] && nextFrameUrls[p.fileName]) {
          localUrlsByPhotoId[p.id] = nextFrameUrls[p.fileName];
        }
      }

      const localUrlsByFileName: Record<string, string> = {
        ...nextFrameUrls,
        ...Object.fromEntries(localCaptures.map((c) => [c.name, c.url])),
      };
      const photosToAnalyze = [...localInputPhotos, ...mergedVideoPhotos];

      if (photosToAnalyze.length === 0 && mergedNotes.length === 0) {
        if (videoError) notify(`Video-Auswertung fehlgeschlagen: ${videoError}`);
        return;
      }

      const sourceLabel =
        ingestedVideoIds.size > 0
          ? `Video (${totalVideoFrames} scharfe Frames${newVideoTranscript.length ? ' + Ton' : ', ohne Sprache'})`
          : undefined;

      const mapped = await analyzeUploadedPayloadsForUi({
        photos: photosToAnalyze,
        localUrlsByPhotoId,
        localUrlsByFileName,
        transcriptNotes: mergedNotes,
        visitId: reqAppointmentId,
        currentItems: itemsRef.current,
        sourceLabel,
      });

      if (activeAppointmentIdRef.current !== reqAppointmentId) return;

      setItems((prev) => {
        const merged = mergeStudioItemsPreservingHumanEdits(prev, mapped.items);
        itemsRef.current = merged;
        return merged;
      });
      setEvidenceMap((prev) => {
        const next = { ...prev, ...mapped.evidenceMap };
        evidenceMapRef.current = next;
        return next;
      });
      setRisks((prev) => {
        const merged = [...mapped.risks];
        for (const r of prev) {
          if (!merged.some((m) => m.id === r.id || m.relatedItemId === r.relatedItemId)) {
            merged.push(r);
          }
        }
        return merged;
      });
      setDataSourceLabel(mapped.sourceLabel);
      setBackendConnected(true);

      const analyzedCaptureIds = new Set(stagedGoodCaptures.map((c) => c.id));
      setPendingUploadCaptureIds((prev) => prev.filter((id) => !analyzedCaptureIds.has(id)));
      if (activeCaptureId && analyzedCaptureIds.has(activeCaptureId)) {
        setActiveCaptureId(null);
      }

      if (videoError) {
        notify(`Teilweise ausgewertet · Video-Fehler: ${videoError}`);
      } else if (ingestedVideoIds.size > 0 && stagedGoodCaptures.length > 0) {
        notify(
          `Auswertung fertig: ${stagedGoodCaptures.length} Fotos + ${totalVideoFrames} Video-Frames ausgewertet`,
        );
      } else if (ingestedVideoIds.size > 0) {
        notify(
          `Video ausgewertet: ${totalVideoFrames} scharfe Frames${newVideoTranscript.length ? ` + ${newVideoTranscript.length} Sprachsegmente` : ''}`,
        );
      } else {
        notify(
          `${stagedGoodCaptures.length === 1 ? 'Foto' : `${stagedGoodCaptures.length} Fotos`} ausgewertet (${mapped.sourceLabel})`,
        );
      }
    } catch (e) {
      notify(`Auswertung fehlgeschlagen: ${(e as Error).message}`);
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
      setPendingUploadCaptureIds([]);
      setPendingVideos([]);
      setIngestedVideoPhotos([]);
      setIngestedVideoUrls({});
      setVoiceNotes([]);
      setPendingSmsTicket(null);
      visitSessionRef.current = crypto.randomUUID().slice(0, 8);

      // A test visit replaces the checklist of the open appointment: it counts as loaded
      // (saved, not re-fetched) and spoken answers of the previous checklist are dropped.
      loadRequestSeqRef.current += 1;
      visitLoadedRef.current = true;
      setCaseLoading(false);
      setCaseLoadError(null);
      setPendingAnswers((prev) => prev.filter((p) => p.visitId !== activeAppointment.id));
      setAskAgainItemId(null);

      itemsRef.current = mapped.items;
      evidenceMapRef.current = mapped.evidenceMap;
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

  function saveCurrentAppointmentSnapshot() {
    if (!visitLoadedRef.current || itemsRef.current.length === 0) return;
    visitStatesRef.current[activeAppointment.id] = {
      items: itemsRef.current,
      evidenceMap: evidenceMapRef.current,
      risks,
      voiceNotes,
      localCaptures,
      pendingVideos,
      pendingUploadCaptureIds,
      autoDetectedScopes,
      dataSourceLabel,
      selectedItemId,
      activeEvidenceId,
    };
    setVisitStateVersion((v) => v + 1);
  }

  function applyLoadedVisitState(
    appointment: FieldAppointment,
    next: {
      items: BrainstormChecklistItem[];
      evidenceMap: Record<string, BrainstormEvidence>;
      risks: BrainstormRisk[];
      sourceLabel: string;
    },
  ) {
    itemsRef.current = next.items;
    evidenceMapRef.current = next.evidenceMap;
    setItems(next.items);
    setEvidenceMap(next.evidenceMap);
    setRisks(next.risks);
    setDataSourceLabel(next.sourceLabel);
    setCaseLoading(false);
    setCaseLoadError(null);
    visitLoadedRef.current = true;

    const preferredItem = pickInitialSelectedItem(next.items, next.risks, appointment.scopes);
    const nextSelectedId = preferredItem?.id ?? '';
    const nextEvId = preferredItem?.evidenceIds[0] ?? '';
    setSelectedItemId(nextSelectedId);
    setActiveEvidenceId(nextEvId);

    visitStatesRef.current[appointment.id] = {
      items: next.items,
      evidenceMap: next.evidenceMap,
      risks: next.risks,
      voiceNotes: [],
      localCaptures: [],
      autoDetectedScopes: [],
      dataSourceLabel: next.sourceLabel,
      selectedItemId: nextSelectedId,
      activeEvidenceId: nextEvId,
    };
    setVisitStateVersion((v) => v + 1);
  }

  async function loadCaseForAppointment(appointment: FieldAppointment) {
    if (!appointment.caseId) {
      loadExplicitDemoFallback(appointment);
      return;
    }
    const reqSeq = ++loadRequestSeqRef.current;
    visitLoadedRef.current = false;
    itemsRef.current = [];
    evidenceMapRef.current = {};
    setItems([]);
    setEvidenceMap({});
    setRisks([]);
    setVoiceNotes([]);
    setLocalCaptures([]);
    setPendingUploadCaptureIds([]);
    setPendingVideos([]);
    setAutoDetectedScopes([]);
    setSelectedItemId('');
    setActiveEvidenceId('');
    setCaseLoading(true);
    setCaseLoadError(null);
    setDataSourceLabel('Checkliste wird geladen …');

    try {
      const mapped = await loadPipelineCaseForUi({ testCaseId: appointment.caseId });
      if (
        loadRequestSeqRef.current !== reqSeq ||
        activeAppointmentIdRef.current !== appointment.id
      ) {
        return;
      }
      setBackendConnected(!mapped.isSnapshot);
      applyLoadedVisitState(appointment, mapped);
      if (mapped.isSnapshot) {
        notify(
          isAccessCodeRequired()
            ? ACCESS_CODE_REQUIRED_MESSAGE
            : `Offline-Snapshot geladen (${mapped.sourceLabel})`,
        );
      }
    } catch (err) {
      if (
        loadRequestSeqRef.current !== reqSeq ||
        activeAppointmentIdRef.current !== appointment.id
      ) {
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Checkliste konnte nicht geladen werden.';
      setCaseLoading(false);
      setCaseLoadError(message);
      setDataSourceLabel('Laden fehlgeschlagen');
      notify(message);
    }
  }

  function loadExplicitDemoFallback(targetAppointment: FieldAppointment = activeAppointment) {
    loadRequestSeqRef.current += 1;
    applyLoadedVisitState(targetAppointment, {
      items: buildInitialDemoItems(),
      evidenceMap: INITIAL_EVIDENCE,
      risks: INITIAL_RISKS,
      sourceLabel: 'Beispielfall · Demo (Fallback)',
    });
    notify('Lokaler Demo-Beispielfall geladen (keine echte Analyse)');
  }

  function openAppointment(appointment: FieldAppointment) {
    voiceCopilot.stopListening();
    setConsentAskedForVisitId(null);
    if (screenView === 'visit') {
      saveCurrentAppointmentSnapshot();
    }

    setActiveAppointment(appointment);
    activeAppointmentIdRef.current = appointment.id;
    setActiveZone('all');
    setListFilter('all');
    setActiveCaptureId(null);
    setPendingSmsTicket(null);
    setMobileDrawerOpen(false);
    setScreenView('visit');

    const restored = visitStatesRef.current[appointment.id];
    // A stored offline snapshot without human work is re-analysed live instead of restored.
    if (restored && !(appointment.caseId && isUntouchedOfflineSnapshot(restored))) {
      loadRequestSeqRef.current += 1;
      visitLoadedRef.current = true;
      itemsRef.current = restored.items;
      evidenceMapRef.current = restored.evidenceMap;
      setItems(restored.items);
      setEvidenceMap(restored.evidenceMap);
      setRisks(restored.risks);
      setVoiceNotes(restored.voiceNotes);
      setLocalCaptures(restored.localCaptures);
      setPendingVideos(restored.pendingVideos ?? []);
      setPendingUploadCaptureIds(restored.pendingUploadCaptureIds ?? []);
      setAutoDetectedScopes(restored.autoDetectedScopes);
      setDataSourceLabel(restored.dataSourceLabel);
      setCaseLoading(false);
      setCaseLoadError(null);

      const fallbackItem = pickInitialSelectedItem(
        restored.items,
        restored.risks,
        appointment.scopes,
      );
      const nextSelected =
        (restored.selectedItemId && restored.items.find((i) => i.id === restored.selectedItemId)) ||
        fallbackItem;
      setSelectedItemId(nextSelected?.id ?? '');
      setActiveEvidenceId(restored.activeEvidenceId || nextSelected?.evidenceIds[0] || '');
      return;
    }

    void loadCaseForAppointment(appointment);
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

  async function handleFiles(files: FileList | File[] | null, targetSlotId?: string) {
    if (!files || !files.length) return;
    const all = Array.from(files);
    const { images, videos } = partitionSelectedMediaFiles(all);

    if (videos.length > 0) {
      const stagedVideos: PendingVideoItem[] = videos.map((file) => ({
        id: crypto.randomUUID(),
        file,
        name: file.name,
        sizeBytes: file.size,
        targetItemId: targetSlotId,
      }));
      setPendingVideos((prev) => [...prev, ...stagedVideos]);
      if (images.length === 0) {
        notify(
          videos.length === 1
            ? `Video „${videos[0].name}“ lokal vorgemerkt (0 KB Upload) — Upload & Auswertung starten erst beim Klick auf „Analysieren“.`
            : `${videos.length} Videos lokal vorgemerkt (0 KB Upload) — Upload & Auswertung starten erst beim Klick auf „Analysieren“.`,
        );
        return;
      }
    }

    if (images.length > 0) {
      const existingGoodCaptures = localCaptures.filter((c) => c.report.status === 'good');
      const existingVideoBase64Chars = ingestedVideoPhotos.reduce(
        (sum, p) => sum + (p.base64Data?.length ?? 0),
        0,
      );
      const batchCheck = validatePhotoBatchLimits(
        [
          ...existingGoodCaptures.map((c) => ({ name: c.name, size: c.file.size })),
          ...images.map((f) => ({ name: f.name, size: f.size })),
        ],
        {
          photoCount: ingestedVideoPhotos.length,
          base64Chars: existingVideoBase64Chars,
        },
      );
      if (!batchCheck.ok) {
        notify(batchCheck.error);
        return;
      }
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

    const goodNext = next.filter((c) => c.report.status === 'good');
    if (goodNext.length > 0) {
      setPendingUploadCaptureIds((prev) => [...goodNext.map((c) => c.id), ...prev]);
    }

    const first = next[0];
    if (first.report.status === 'warn') {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      notify(`Qualitätscheck (offline): ${first.report.summary} — bitte neu aufnehmen`);
      return;
    }

    // Link sharp & well-lit capture locally to the targeted checklist item (0 KB upload until „Analysieren“).
    const linkedItemId = first.targetItemId || selectedItem?.id;
    if (linkedItemId) {
      const evId = `ev-local-${first.id}`;
      const targetItem = itemsRef.current.find((it) => it.id === linkedItemId);
      // Frames from the test tour or the no-camera demo image are never shown as site photos.
      const isDemoImage = first.name.startsWith('demo-');
      setEvidenceMap((prev) => {
        const nextMap: Record<string, BrainstormEvidence> = {
          ...prev,
          [evId]: {
            id: evId,
            type: 'photo',
            title: `${isDemoImage ? 'Demo-Testbild' : 'Vor-Ort-Foto'} · ${targetItem?.label ?? first.name}`,
            slotLabel: isDemoImage ? 'Demo · Testbild' : 'Kamera · Lokal',
            customImageUrl: first.url,
            boxLabel: `${targetItem?.label ?? 'Aufnahme'} · Lokal geprüft (scharf)`,
            boxTone: 'ok',
          },
        };
        evidenceMapRef.current = nextMap;
        return nextMap;
      });

      const nextChecklist = itemsRef.current.map((it) => {
        if (it.id !== linkedItemId) return it;
        const updatedEvidenceIds = [evId, ...it.evidenceIds];
        if (it.status === 'missing') {
          return {
            ...it,
            status: 'filled' as const,
            shortValue: isDemoImage
              ? 'Demo-Testbild (lokal vorgemerkt)'
              : 'Foto lokal vorgemerkt (0 KB Upload)',
            value: [`${it.label} fotografiert`],
            evidenceIds: updatedEvidenceIds,
            note: isDemoImage
              ? 'Demo: Testbild statt Kamera. Lokaler Helligkeits- & Schärfecheck bestanden.'
              : 'Vor-Ort-Aufnahme hat lokalen Helligkeits- & Schärfecheck bestanden.',
          };
        }
        return {
          ...it,
          evidenceIds: updatedEvidenceIds,
        };
      });
      itemsRef.current = nextChecklist;
      setItems(nextChecklist);
      setSelectedItemId(linkedItemId);
      setActiveEvidenceId(evId);
      setActiveCaptureId(null);
      notify(
        videos.length > 0
          ? `${goodNext.length} Foto(s) & ${videos.length} Video(s) lokal vorgemerkt (0 KB Upload) — auf „Analysieren“ tippen zum Auswerten.`
          : `${isDemoImage ? 'Demo-Testbild' : goodNext.length > 1 ? `${goodNext.length} Fotos` : 'Foto'} für „${targetItem?.label ?? 'Punkt'}“ lokal vorgemerkt (0 KB Upload) — auf „Analysieren“ tippen zum Auswerten.`,
      );
    } else {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      notify(
        `${goodNext.length > 1 ? `${goodNext.length} Aufnahmen` : 'Aufnahme'} lokal geprüft (0 KB Upload) — auf „Analysieren“ tippen zum Auswerten.`,
      );
    }
  }

  async function testOfflinePreset(preset: SamplePhotoPreset) {
    const file = await createSampleTestPhoto(preset);
    await handleFiles([file]);
  }

  function resolveConflict(choiceLabel: string) {
    if (!selectedItem) return;
    const nextItems = itemsRef.current.map((item) =>
      item.id === selectedItem.id
        ? {
            ...item,
            status: 'filled' as const,
            shortValue: choiceLabel,
            value: [choiceLabel],
            humanEdited: true,
            conflictingProposal: undefined,
            note: `Vom Planer geklärt (${choiceLabel}). Beide Originalbelege bleiben erhalten.`,
          }
        : item,
    );
    itemsRef.current = nextItems;
    setItems(nextItems);
    notify(`Geklärt & geschützt: ${choiceLabel}`);
  }

  function applyManualItemUpdate(updated: BrainstormChecklistItem) {
    const nextItems = itemsRef.current.map((item) => (item.id === updated.id ? updated : item));
    itemsRef.current = nextItems;
    setItems(nextItems);
    setPendingAnswers((prev) =>
      removePendingAnswersForItem(prev, activeAppointment.id, updated.id),
    );
    setAskAgainItemId((id) => (id === updated.id ? null : id));
    notify(
      updated.status === 'needs_human'
        ? `Vermerk gespeichert: ${updated.label}`
        : `Antwort gespeichert: ${updated.shortValue}`,
    );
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

  const conflictSources = selectedItem
    ? resolveConflictSources(selectedItem, evidenceMap)
    : undefined;
  const homeBadgeLabel = backendConnected
    ? backendReadiness === 'no-ai'
      ? 'Demo-Modus · ohne KI'
      : 'Pipeline bereit'
    : isAccessCodeRequired()
      ? 'Zugangscode fehlt'
      : 'Offline-Snapshots';
  const scopedRisks = useMemo(
    () =>
      risks.filter((r) => !r.relatedItemId || scopedItems.some((i) => i.id === r.relatedItemId)),
    [risks, scopedItems],
  );
  const localFileNamesByUrl = useMemo(
    () => Object.fromEntries(localCaptures.map((c) => [c.url, c.name])),
    [localCaptures],
  );

  function completeCurrentVisit() {
    voiceCopilot.stopListening();
    saveCurrentAppointmentSnapshot();
    setCompletedAppointmentIds((prev) =>
      prev.includes(activeAppointment.id) ? prev : [...prev, activeAppointment.id],
    );
    setMobileDrawerOpen(false);
    setScreenView('appointments');
    notify(`Hausbesuch „${activeAppointment.customerName}“ abgeschlossen`);
  }

  function handleFinishVisitClick() {
    setFinishWarningOpen(true);
  }

  if (!visitPersistence.ready) {
    return <div className={`ap-app ap-${variant}`} data-device={deviceView} aria-busy="true" />;
  }

  return (
    <div className={`ap-app ap-${variant}`} data-device={deviceView}>
      {/* Top Monochrome Design & Device Switcher */}
      <div className="ap-design-toolbar" role="region" aria-label="Ansicht und Farbmodus">
        <div className="ap-toolbar-brand">
          <span>APHAN</span>
          <span className="ap-toolbar-badge">
            {screenView === 'visit' && dataSourceLabel ? dataSourceLabel : homeBadgeLabel}
          </span>
        </div>

        <div className="ap-toolbar-center">
          <div className="ap-segmented ap-device-switch" role="group" aria-label="Geräte-Ansicht">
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
                <button type="button" onClick={openLiveCheckTour}>
                  Live-Check Test-Rundgang (Demo)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    voiceCopilot.stopListening();
                    // The reset also removes the stored conversation recordings of every visit.
                    const visitIds = new Set([
                      activeAppointment.id,
                      ...Object.keys(visitStatesRef.current),
                    ]);
                    void Promise.allSettled(
                      [...visitIds].map((id) => deleteVisitRecording(id)),
                    ).then(() => visitPersistence.clearAndReset());
                  }}
                >
                  Lokale Daten löschen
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
              sourceBadgeLabel={homeBadgeLabel}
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
                      voiceCopilot.stopListening();
                      saveCurrentAppointmentSnapshot();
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
                    <button
                      type="button"
                      className={`ap-status-pill is-icon-only ap-finish-btn ${
                        openCount === 0 || completedAppointmentIds.includes(activeAppointment.id)
                          ? 'is-ready'
                          : ''
                      }`}
                      onClick={handleFinishVisitClick}
                      title={
                        openCount > 0
                          ? `Hausbesuch abschließen (${openCount} offen)`
                          : 'Hausbesuch abschließen'
                      }
                      aria-label={
                        openCount > 0
                          ? `Hausbesuch abschließen (${openCount} Punkte noch offen)`
                          : 'Hausbesuch abschließen'
                      }
                    >
                      <Check size={16} strokeWidth={2.4} />
                    </button>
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
                  className={`ap-question-card ${cardIsLive ? 'is-recording' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={voiceCopilot.isListening}
                  aria-label={
                    voiceCopilot.isListening
                      ? `Sprachaufnahme beenden (${formatActiveConsentMode(activeConsent?.mode)})`
                      : 'Tippen, um Sprachaufnahme zu starten'
                  }
                  onClick={handleQuestionCardRecordingToggle}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleQuestionCardRecordingToggle();
                    }
                  }}
                >
                  {/* While an answer waits for OK the card shows only that answer, plus the
                      recording indicator so it is clear the conversation keeps being recorded. */}
                  <div className="ap-question-top" hidden={Boolean(currentProposal) && !cardIsLive}>
                    <span className="ap-eyebrow">
                      {voiceCopilot.isListening ? (
                        <span className="ap-rec-indicator">
                          <span className="ap-rec-dot" aria-hidden="true" />
                          <span>
                            {formatActiveConsentMode(activeConsent?.mode)} ·{' '}
                            {voiceCopilot.formattedTimer}
                          </span>
                        </span>
                      ) : simulatingVoice ? (
                        <span className="ap-rec-indicator">
                          <span className="ap-rec-dot" aria-hidden="true" />
                          <span>Demo-Gespräch läuft</span>
                        </span>
                      ) : caseLoading ? (
                        'Checkliste wird geladen'
                      ) : caseLoadError ? (
                        'Laden fehlgeschlagen'
                      ) : currentProposal ? (
                        'Antwort erkannt'
                      ) : (
                        questionCard.eyebrow
                      )}
                    </span>
                    {currentProposal ? null : askAgainQuestion ? (
                      <button
                        type="button"
                        className="ap-answer-skip"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAskAgainItemId(null);
                        }}
                      >
                        Weiter
                      </button>
                    ) : (
                      <span className="ap-question-action-hint">
                        {voiceCopilot.isListening
                          ? 'Tippen zum Stoppen'
                          : isOffline && voiceCopilot.queuedOfflineCount > 0
                            ? `${voiceCopilot.queuedOfflineCount} lokal gespeichert`
                            : 'Aufnahme starten'}
                      </span>
                    )}
                  </div>
                  {currentProposal ? (
                    <AnswerProposalPanel
                      proposal={currentProposal}
                      onConfirm={() => confirmPendingAnswer(currentProposal)}
                      onAskAgain={() => askAgainForPendingAnswer(currentProposal)}
                      onOpenSource={() => openPendingAnswerSource(currentProposal)}
                    />
                  ) : (
                    <>
                      <h2
                        className="ap-question-headline"
                        style={{
                          fontSize:
                            (caseLoading || caseLoadError
                              ? 'Checkliste wird geladen …'
                              : nextQuestionHeadline
                            ).length <= 34
                              ? '21px'
                              : nextQuestionHeadline.length <= 54
                                ? '18.5px'
                                : '16.5px',
                        }}
                      >
                        {caseLoading
                          ? 'Checkliste wird geladen …'
                          : caseLoadError
                            ? 'Checkliste konnte nicht geladen werden'
                            : nextQuestionHeadline}
                      </h2>

                      {askAgainQuestion ? (
                        <p className="ap-ask-again-hint">
                          {cardIsLive
                            ? 'Hört weiter mit · neue Antwort erscheint hier'
                            : 'Karte antippen, damit die Antwort mitgehört wird'}
                        </p>
                      ) : questionCard.subline ? (
                        <p className="ap-ask-again-hint">{questionCard.subline}</p>
                      ) : null}

                      <div
                        className={`ap-waveform ${voiceCopilot.isListening ? 'live' : ''}`}
                        aria-hidden="true"
                      >
                        {voiceCopilot.waveBars.map((h, i) => (
                          <span key={i} style={{ height: `${h}px` }} />
                        ))}
                      </div>
                    </>
                  )}

                  <TranscriptHistory
                    key={activeAppointment.id}
                    entries={voiceCopilot.transcriptHistory}
                    offlineQueued={isOffline ? voiceCopilot.queuedOfflineCount : 0}
                  />
                </div>
                <RecordingConsentSheet
                  open={consentSheetOpen}
                  currentMode={activeConsent?.mode}
                  onSelect={handleSelectRecordingConsent}
                  onCancel={() => setConsentSheetOpen(false)}
                />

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

                {/* Sticky Top Kamera Action Bar (Foto & Video inside viewfinder) */}
                <div className="ap-sticky-camera-bar">
                  <button
                    type="button"
                    className="ap-camera-cta"
                    onClick={() => openGuidedCamera()}
                  >
                    <Camera size={20} strokeWidth={1.9} />
                    <span>Kamera</span>
                  </button>

                  {pendingMediaCount > 0 && (
                    <div
                      className="ap-pending-upload-card"
                      role="region"
                      aria-label="Vorgemerkte Aufnahmen vor dem Upload"
                    >
                      <div className="ap-pending-upload-head">
                        <div>
                          <strong>
                            {pendingMediaCount === 1
                              ? '1 Aufnahme lokal vorgemerkt'
                              : `${pendingMediaCount} Aufnahmen lokal vorgemerkt`}
                          </strong>
                          <span>
                            {isOffline
                              ? 'Offline gespeichert · Upload startet erst nach Klick auf „Analysieren“'
                              : '0 KB Upload · Prüfen, ggf. entfernen und erst dann analysieren'}
                          </span>
                        </div>
                      </div>

                      <div className="ap-pending-upload-chips">
                        {pendingGoodCaptures.map((cap) => (
                          <div key={cap.id} className="ap-pending-chip">
                            <button
                              type="button"
                              className="ap-pending-chip-preview"
                              onClick={() => {
                                setActiveCaptureId(cap.id);
                                setMobileDrawerOpen(true);
                              }}
                              title={`${cap.name} ansehen`}
                            >
                              <img src={cap.url} alt="" />
                              <span>{cap.name}</span>
                            </button>
                            <button
                              type="button"
                              className="ap-pending-chip-remove"
                              onClick={() => removePendingCapture(cap.id)}
                              aria-label={`Foto ${cap.name} vor Upload entfernen`}
                              title="Vor Upload entfernen"
                            >
                              <X size={13} strokeWidth={2.4} />
                            </button>
                          </div>
                        ))}

                        {pendingVideos.map((vid) => (
                          <div key={vid.id} className="ap-pending-chip is-video">
                            <span className="ap-pending-chip-video-label" title={vid.name}>
                              <Film size={13} strokeWidth={2} />
                              <span>
                                {vid.name} ·{' '}
                                {Math.max(0.1, vid.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                              </span>
                            </span>
                            <button
                              type="button"
                              className="ap-pending-chip-remove"
                              onClick={() => removePendingVideo(vid.id)}
                              aria-label={`Video ${vid.name} vor Upload entfernen`}
                              title="Vor Upload entfernen"
                            >
                              <X size={13} strokeWidth={2.4} />
                            </button>
                          </div>
                        ))}
                      </div>

                      <button
                        type="button"
                        className="ap-analyze-cta"
                        disabled={!canAnalyzePending}
                        onClick={() => void handleAnalyzePendingMedia()}
                      >
                        <Sparkles size={16} strokeWidth={2.1} />
                        <span>
                          {pipelineBusy
                            ? 'Wird ausgewertet …'
                            : isOffline
                              ? 'Analysieren (wieder online)'
                              : `Analysieren (${pendingMediaCount})`}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                <VisitRecordingRow
                  recording={voiceCopilot.recording}
                  player={recordingPlayer}
                  visitLabel={activeAppointment.customerName}
                />

                <div className="ap-list" ref={listRef}>
                  {caseLoading ? (
                    <VisitLoadingState caseLabel={activeAppointment.customerName} />
                  ) : caseLoadError ? (
                    <VisitErrorState
                      message={caseLoadError}
                      onRetry={() => void loadCaseForAppointment(activeAppointment)}
                      onLoadDemoFallback={() => loadExplicitDemoFallback(activeAppointment)}
                    />
                  ) : (
                    visibleItems.map((item) => {
                      const ev = item.evidenceIds[0] ? evidenceMap[item.evidenceIds[0]] : undefined;
                      const risk = risks.find((r) => r.relatedItemId === item.id);
                      const isCurrent = selectedItem?.id === item.id && !activeCaptureId;

                      const pendingAnswer = visitPendingAnswers.find((x) => x.itemId === item.id);
                      const subtitle = getChecklistRowSubtitle(item, risk, pendingAnswer);
                      const riskOpen = hasOpenRisk(item);

                      return (
                        <button
                          type="button"
                          key={item.id}
                          className={`ap-row ${isCurrent ? 'active' : ''}`}
                          onClick={() => openItem(item, true)}
                        >
                          {/* A filled point with an undecided cost risk still needs attention. */}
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
                            <span
                              className={`ap-row-sub ${item.status} ${pendingAnswer ? 'is-pending-answer' : ''}`}
                            >
                              {subtitle}
                            </span>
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
                    })
                  )}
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
                    <span className="ap-demo-tag">{homeBadgeLabel}</span>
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
                            {openCountByAppointmentId[activeDay.appointments[0].id] !== undefined
                              ? openCountByAppointmentId[activeDay.appointments[0].id]
                              : 'Beim Öffnen'}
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
                  <div className="ap-action-row" style={{ marginTop: 16 }}>
                    {activeCapture.report.status === 'warn' ? (
                      <button
                        type="button"
                        className="ap-dark-action"
                        onClick={() => openGuidedCamera(activeCapture.targetItemId)}
                      >
                        <Camera size={15} />
                        <span>Im Sucher neu aufnehmen</span>
                      </button>
                    ) : (
                      pendingUploadIdSet.has(activeCapture.id) && (
                        <button
                          type="button"
                          className="ap-dark-action"
                          disabled={!canAnalyzePending}
                          onClick={() => void handleAnalyzePendingMedia()}
                        >
                          <Sparkles size={15} />
                          <span>{pipelineBusy ? 'Wird ausgewertet …' : 'Jetzt analysieren'}</span>
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      className="ap-light-action"
                      onClick={() => removePendingCapture(activeCapture.id)}
                    >
                      <X size={15} />
                      <span>Aufnahme entfernen</span>
                    </button>
                  </div>
                </div>
              </>
            ) : caseLoading ? (
              <VisitLoadingState caseLabel={activeAppointment.customerName} compact />
            ) : caseLoadError ? (
              <VisitErrorState
                message={caseLoadError}
                onRetry={() => void loadCaseForAppointment(activeAppointment)}
                onLoadDemoFallback={() => loadExplicitDemoFallback(activeAppointment)}
              />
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
                    <QuoteAudioControl
                      evidence={activeEvidence}
                      recording={voiceCopilot.recording}
                      player={recordingPlayer}
                    />
                  </div>
                ) : (
                  (() => {
                    const emptyCopy = getEmptyStageCopy(selectedItem);
                    return (
                      <div className="ap-empty-stage">
                        <span className="ap-empty-stage-icon" aria-hidden="true">
                          {emptyCopy.kind === 'signature' ? (
                            <PenLine size={24} strokeWidth={1.7} />
                          ) : emptyCopy.kind === 'photo' ? (
                            <Camera size={24} strokeWidth={1.7} />
                          ) : (
                            <FileText size={24} strokeWidth={1.7} />
                          )}
                        </span>
                        <strong>{emptyCopy.title}</strong>
                        <span>{emptyCopy.description}</span>
                      </div>
                    );
                  })()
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
                          title={ev.title}
                          onClick={() => setActiveEvidenceId(id)}
                        >
                          {formatEvidencePillLabel(ev)}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Detail & Decision Card */}
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {selectedPendingAnswer
                        ? 'Neue Antwort wartet auf OK'
                        : selectedItem.status === 'conflict'
                          ? 'Widerspruch'
                          : isSignatureItem(selectedItem) && selectedItem.status !== 'filled'
                            ? 'Unterschrift (manuell)'
                            : selectedItem.status === 'needs_human'
                              ? 'Fachprüfung vor Angebot'
                              : selectedItem.status === 'missing'
                                ? isPhotoChecklistItem(selectedItem)
                                  ? 'Pflichtbeleg fehlt'
                                  : 'Angabe fehlt'
                                : selectedItem.humanEdited
                                  ? 'Vom Planer bestätigt'
                                  : 'Mit Originalquelle belegt'}
                    </span>
                    <span className="ap-demo-tag">{dataSourceLabel}</span>
                  </div>

                  <h3>{selectedItem.label}</h3>
                  {selectedPendingAnswer && (
                    <PendingAnswerNotice
                      proposal={selectedPendingAnswer}
                      onConfirm={() => confirmPendingAnswer(selectedPendingAnswer)}
                      onAskAgain={() => askAgainForPendingAnswer(selectedPendingAnswer)}
                    />
                  )}
                  <p className={`ap-detail-desc ${selectedPendingAnswer ? 'is-superseded' : ''}`}>
                    {selectedPendingAnswer && selectedItem.note ? 'Vorher: ' : ''}
                    {selectedItem.note}
                  </p>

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

                  {/* Dynamic Side-by-Side Conflict Resolution (ConflictCard with both sources) */}
                  {selectedItem.status === 'conflict' && conflictSources && (
                    <ConflictCard
                      embedded
                      title={selectedItem.label}
                      photoSourceLabel={conflictSources.photoSourceLabel}
                      photoValue={conflictSources.photoValue}
                      photoDetail={conflictSources.photoDetail}
                      transcriptSourceLabel={conflictSources.transcriptSourceLabel}
                      transcriptValue={conflictSources.transcriptValue}
                      transcriptDetail={conflictSources.transcriptDetail}
                      sourceTag={dataSourceLabel}
                      onResolve={resolveConflict}
                    />
                  )}

                  {/* Signature Guardrail: Never auto-signed */}
                  {isSignatureItem(selectedItem) && selectedItem.status !== 'filled' && (
                    <SignatureNoticeBox />
                  )}

                  {/* Missing Item Follow-Up: Photo slot -> Camera/SMS; Text/Radio slot -> Manual entry/SMS */}
                  {selectedItem.status === 'missing' && !isSignatureItem(selectedItem) && (
                    <div className="ap-action-stack">
                      {/* Points without a photo slot are filled by hand further down
                          (DetailItemManualAndExample). */}
                      {isPhotoChecklistItem(selectedItem) && (
                        <button
                          type="button"
                          className="ap-dark-action"
                          onClick={() => openGuidedCamera(selectedItem.id)}
                        >
                          <Camera size={16} />
                          <span>Foto aufnehmen</span>
                        </button>
                      )}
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
                      {isPhotoChecklistItem(selectedItem) &&
                        pendingSmsTicket?.itemId !== selectedItem.id && (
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

                  <DetailItemManualAndExample
                    item={selectedItem}
                    evidenceMap={evidenceMap}
                    strictPhotoOnlyHint={isStrictPhotoOnlySlot(selectedItem)}
                    onSaveItem={applyManualItemUpdate}
                    onOpenCamera={openGuidedCamera}
                  />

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

      <VisitSummarySheet
        open={finishWarningOpen}
        visit={{
          id: activeAppointment.id,
          customerName: activeAppointment.customerName,
          address: activeAppointment.address,
          visitReason: activeAppointment.visitReason,
          scopes: activeScopes,
          recordingConsent: recordingConsents[activeAppointment.id] ?? null,
        }}
        sourceLabel={dataSourceLabel}
        items={scopedItems}
        evidenceMap={evidenceMap}
        risks={scopedRisks}
        localFileNamesByUrl={localFileNamesByUrl}
        onClose={() => setFinishWarningOpen(false)}
        onSelectOpenItem={(item) => {
          setFinishWarningOpen(false);
          setActiveZone('all');
          setListFilter('open');
          openItem(item, true);
        }}
        onCompleteVisit={() => completeCurrentVisit()}
      />

      <CameraViewfinderModal
        open={cameraOpen}
        targetLabel={selectedItem?.label}
        isOffline={isOffline}
        tour={cameraTour}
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

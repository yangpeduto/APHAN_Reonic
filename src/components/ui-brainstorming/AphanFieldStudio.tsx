import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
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
  RectangleHorizontal,
  RectangleVertical,
  Smartphone,
  Sparkles,
  Sun,
  Tablet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  analyzeImageBlob,
  createSampleTestPhoto,
  type PhotoQualityReport,
  type SamplePhotoPreset,
} from '../photoQuality';
import {
  BRAINSTORM_ZONES,
  INITIAL_EVIDENCE,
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
import { addCenterSharpnessCheck } from './centerSharpness';
import {
  CameraViewfinderModal,
  inferCameraGuideForItem,
  type CameraTargetSlot,
} from './CameraViewfinderModal';
import { hotWaterTankFromAnswer, inferCameraPartKind } from './cameraGuide';
import {
  useContinuousVoiceCopilot,
  type ActiveQuestionContext,
  type LiveTurnPhaseMeta,
  type LiveTurnServerResponse,
  type LiveVoiceChecklistSnapshot,
} from './useContinuousVoiceCopilot';
import { useVoiceReview } from './useVoiceReview';
import {
  applyVoiceReviewChanges,
  buildVoiceReviewRequest,
  voiceAnswerFingerprint,
  type VoiceReviewRequest,
  type VoiceReviewResponse,
} from './voiceReview.ts';
import {
  tryInstantMatchActiveQuestion,
  type ActiveQuestionTarget,
  type InstantQuestionMatchResult,
} from './liveRollingTranscript';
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
  canPreCheckQuestion,
  finalizeUnresolvedPendingAudioEvidence,
  formatConciseQuestion,
  getOrderedOpenQuestions,
  getQuestionCardState,
  markQuestionAnsweredPendingEvidence,
  NextQuestionCheckButton,
  settlePendingAudioEvidence,
} from './NextQuestionCard';
import { decideQuestionCardTap, isNoteQuestionStillOpen } from './soloNotesTap.ts';
import {
  AnswerProposalPanel,
  expandTradeAbbreviations,
  type PendingAnswer,
} from './AnswerProposal';
import {
  buildSpokenTickUndoEntry,
  confirmSpokenAnswer,
  formatSpokenFeedbackText,
  getSpokenAnswerHoldDecision,
  isBlockingHoldReason,
  undoSpokenTicks,
  type SpokenAnswerHoldDecision,
  type SpokenTickUndoEntry,
} from './spokenAnswerHold';
import { shapeSpokenAnswerPatch } from './spokenAnswerShape.ts';
import { isSpokenRetractionOnly } from './spokenCorrection.ts';
import { markVoiceTiming } from './voiceTiming.ts';
import { DetailItemManualAndExample, ExamplePhotoStage } from './DetailItemManualAndExample';
import { removePendingAnswersForItem, shouldShowExamplePhoto } from './detailManualAndExampleLogic';
import { ConflictCard } from './ConflictCard';
import {
  ConsentRecordSheet,
  RecordingConsentSheet,
  formatActiveConsentMode,
  type RecordingConsent,
} from './RecordingConsentSheet';
import {
  applySignedConsent,
  canStartRecording,
  chooseSoloNotes,
  clearVisitVoiceData,
  decideRecordingStart,
  formatConsentEntryLabel,
  markVoiceDataDeleted,
  sanitizeRecordingConsents,
  withdrawRecordingConsent,
  type SignedConsentRecord,
} from './recordingConsent';
import {
  CONNECTED_CASE_PRESETS,
  analyzeUploadedPayloadsForUi,
  buildInitialDemoItems,
  checkBackendHealth,
  loadPipelineCaseForUi,
  mergeStudioItemsPreservingHumanEdits,
} from './studioPipelineBridge';
import {
  DEMO_SOURCE_LABEL,
  createLatestRequestGate,
  isDemoSourceLabel,
  mergeSyncedChecklist,
  sourceLabelAfterSync,
} from './checklistSyncMerge';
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
  MANUAL_KEPT_PHOTO_SUBTITLE,
  VIDEO_ANALYZING_SUBTITLE,
  formatEvidencePillLabel,
  getAppointmentOpenCount,
  getChecklistRowSubtitle,
  getDetailStatusEyebrow,
  getEmptyStageCopy,
  isPhotoChecklistItem,
  isSignatureItem,
  pickInitialSelectedItem,
  resolveConflictSources,
  sanitizeUiPipelineNote,
  sanitizeUiRiskExplanation,
  sanitizeUiRiskTitle,
  shouldShowDetailNote,
  buildItemDisplayLabels,
  getItemDisplayLabel,
  getSignatureCopy,
} from './visitCaseHelpers';
import { DemoPhotoPicker, type DemoTargetPhotoSlot } from './demoPhotoPicker';
import { DemoCameraPicker } from './demoCameraPicker';
import { setDemoCameraFeed, type DemoCameraFeed } from './demoCameraSource';
import {
  applyLocalPhotoCaptureToState,
  buildVideoFrameSecondsMap,
  deduplicateVisibleEvidenceIds,
  formatChecklistConfirmedValue,
  formatVideoClock,
  formatVideoTimestampLabel,
  isDemoPhotoFileName,
  isKeptAnywayCapture,
  markFileAsKeptAnyway,
  mergeServerEvidenceIntoLocalMap,
  pickTargetPhotoItemForDemo,
} from './photoVideoHelpers';
import { VisitErrorState, VisitLoadingState } from './VisitCaseStates';
import { SignatureImage, SignaturePad, type SignaturePadResult } from './SignaturePad';
import { applyHandSignature, formatSignedAtLabel, isHandSignedItem } from './signaturePadLogic';
import { QuoteAudioControl, useVisitRecordingPlayer } from './RecordingPlayback';
import { VisitSummarySheet } from './VisitSummarySheet';
import { TranscriptHistory } from './TranscriptHistory';
import { PendingAnswerNotice } from './PendingAnswerNotice';
import {
  detectStudioDevtoolsMode,
  useActiveRowInView,
  useDeviceLayout,
  type DeviceView,
} from './useDeviceLayout';
import { withConversationQuestions } from './conversationQuestions';
import './aphanFieldStudio.css';
import './tabletLayout.css';
import './designDirections.css';
import './designA.sheets.css';
import './designA.camera.css';
import './designA.misc.css';
import './nativeViewport.css';

export type StudioThemeVariant = 'mono-dark' | 'mono-light' | 'warm-field' | 'werkstatt-studio';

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
  keptAnyway?: boolean;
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

/** A self-correction this soon after a spoken tick turns that tick back into a proposal. */
const SPOKEN_RETRACTION_WINDOW_MS = 15_000;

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

/** Restored from browser storage, so only plain `appointmentId -> caseId` strings are kept. */
function sanitizeTestCaseOverrides(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
    ),
  );
}

export function AphanFieldStudio({
  variant,
  onSwitchVariant,
}: {
  variant: StudioThemeVariant;
  onSwitchVariant: (next: StudioThemeVariant | 'classic') => void;
}) {
  const [studioMode] = useState<boolean>(detectStudioDevtoolsMode);
  const [manualDeviceView, setManualDeviceView] = useState<DeviceView | null>(null);
  // On a real phone the Handy/Tablet/PC simulation makes no sense: always the phone layout.
  const isRealPhone = useMediaQuery(REAL_PHONE_QUERY);
  const deviceLayout = useDeviceLayout({
    studioMode,
    manualDeviceView: isRealPhone ? 'handy' : manualDeviceView,
  });
  const deviceView: DeviceView = deviceLayout.deviceView;
  const [screenView, setScreenView] = useState<'appointments' | 'visit'>('appointments');
  const [selectedDayId, setSelectedDayId] = useState<string>(DEFAULT_DAY_ID);
  const [activeAppointment, setActiveAppointment] = useState<FieldAppointment>(DEFAULT_APPOINTMENT);

  const [items, setItems] = useState<BrainstormChecklistItem[]>([]);
  const [evidenceMap, setEvidenceMap] = useState<Record<string, BrainstormEvidence>>({});
  const [risks, setRisks] = useState<BrainstormRisk[]>([]);
  // Answers heard in the conversation wait here until the consultant confirms them.
  const [pendingAnswers, setPendingAnswers] = useState<PendingAnswer[]>([]);
  // Short confirmation in the question card when a spoken answer was ticked off instantly
  // (with "Rückgängig"), or when it was only kept as a proposal that waits for OK.
  const [instantTickFeedback, setInstantTickFeedback] = useState<{
    visitId: string;
    itemId: string;
    evidenceId: string;
    text: string;
    timestamp: string;
    kind?: 'ticked' | 'proposal' | 'implausible';
    reason?: string;
    /** Number of points ticked by the same statement ("✓ 2 Antworten erkannt"). */
    count?: number;
    undo?: SpokenTickUndoEntry[];
  } | null>(null);
  // Undone spoken ticks: the verification of the same statement must not tick them again.
  const undoneVoiceTicksRef = useRef<Map<string, { atMs: number; value: string }>>(new Map());
  // Answers ticked before the LLM looked at them (in-speech instant match or the server's
  // deterministic early phase). Until verified, the verifying turn may silently correct them;
  // a newer statement owns the item and an older verification never overwrites it.
  const provisionalVoiceTicksRef = useRef<
    Map<string, { segmentId: string; source: 'instant' | 'early'; atMs: number }>
  >(new Map());
  // Last spoken tick, so a self-correction right after it ("Ja, nee, doch nicht") turns it back
  // into a proposal without waiting for the LLM.
  const lastSpokenTickRef = useRef<{
    visitId: string;
    atMs: number;
    undo: SpokenTickUndoEntry[];
    proposals: PendingAnswer[];
  } | null>(null);
  // Statements recognised as such a correction (segment id → points turned back into proposals).
  const retractionSegmentsRef = useRef<Map<string, Set<string>>>(new Map());
  const [askAgainItemId, setAskAgainItemId] = useState<string | null>(null);
  const [resigningItemId, setResigningItemId] = useState<string | null>(null);
  const [recordingConsents, setRecordingConsents] = useState<Record<string, RecordingConsent>>({});
  const [consentSheetOpen, setConsentSheetOpen] = useState(false);
  const [consentRecordOpen, setConsentRecordOpen] = useState(false);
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
  const [isReconcilingFinish, setIsReconcilingFinish] = useState(false);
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
  const risksRef = useRef<BrainstormRisk[]>(risks);
  risksRef.current = risks;
  const voiceNotesRef = useRef<InputTranscriptSegment[]>(voiceNotes);
  voiceNotesRef.current = voiceNotes;
  const recordingConsentsRef = useRef<Record<string, RecordingConsent>>(recordingConsents);
  recordingConsentsRef.current = recordingConsents;
  const activeReconcileRef = useRef<Promise<{
    items: BrainstormChecklistItem[];
    evidenceMap: Record<string, BrainstormEvidence>;
    risks: BrainstormRisk[];
  }> | null>(null);
  const activeAppointmentIdRef = useRef<string>(activeAppointment.id);
  activeAppointmentIdRef.current = activeAppointment.id;
  const activeZoneRef = useRef<ZoneId | 'all'>(activeZone);
  activeZoneRef.current = activeZone;
  const askAgainItemIdRef = useRef<string | null>(askAgainItemId);
  askAgainItemIdRef.current = askAgainItemId;
  const pendingAnswersRef = useRef<PendingAnswer[]>(pendingAnswers);
  pendingAnswersRef.current = pendingAnswers;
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
  const [ingestedVideoFrameSeconds, setIngestedVideoFrameSeconds] = useState<
    Record<string, number>
  >({});
  const [videoAnalyzing, setVideoAnalyzing] = useState(false);
  const [demoPhotoPickerOpen, setDemoPhotoPickerOpen] = useState(false);
  const [testCameraPickerOpen, setTestCameraPickerOpen] = useState(false);
  const [demoPhotoSlotId, setDemoPhotoSlotId] = useState<string | undefined>(undefined);
  const localCapturesRef = useRef<LocalCaptureItem[]>(localCaptures);
  localCapturesRef.current = localCaptures;
  const ingestedVideoPhotosRef = useRef<InputPhoto[]>(ingestedVideoPhotos);
  ingestedVideoPhotosRef.current = ingestedVideoPhotos;
  const ingestedVideoUrlsRef = useRef<Record<string, string>>(ingestedVideoUrls);
  ingestedVideoUrlsRef.current = ingestedVideoUrls;
  const ingestedVideoFrameSecondsRef = useRef<Record<string, number>>(ingestedVideoFrameSeconds);
  ingestedVideoFrameSecondsRef.current = ingestedVideoFrameSeconds;
  const analyzeGateRef = useRef(createLatestRequestGate());
  // Test case loaded into an appointment from the demo tests (replaces the appointment's own case).
  const [testCaseOverrides, setTestCaseOverrides] = useState<Record<string, string>>({});
  const activeCaseIdRef = useRef<string | undefined>(undefined);
  activeCaseIdRef.current = testCaseOverrides[activeAppointment.id] ?? activeAppointment.caseId;
  const dataSourceLabelRef = useRef<string>(dataSourceLabel);
  dataSourceLabelRef.current = dataSourceLabel;
  const [activeCaptureId, setActiveCaptureId] = useState<string | null>(null);
  const [pendingSmsTicket, setPendingSmsTicket] = useState<PendingSmsTicket | null>(null);
  // Suffix for customer-request visit ids (see `requestCustomerViaServer`).
  const visitSessionRef = useRef<string>(crypto.randomUUID().slice(0, 8));
  const [toast, setToast] = useState('');

  const prevLayoutKeyRef = useRef(`${deviceView}:${deviceLayout.layout ?? 'phone'}`);
  useEffect(() => {
    const nextKey = `${deviceView}:${deviceLayout.layout ?? 'phone'}`;
    if (prevLayoutKeyRef.current !== nextKey) {
      prevLayoutKeyRef.current = nextKey;
      setMobileDrawerOpen(false);
    }
  }, [deviceView, deviceLayout.layout]);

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

  // Provisional ticks belong to one visit (item ids repeat across visits).
  useEffect(() => {
    provisionalVoiceTicksRef.current.clear();
    undoneVoiceTicksRef.current.clear();
    lastSpokenTickRef.current = null;
    retractionSegmentsRef.current.clear();
    setInstantTickFeedback(null);
  }, [activeAppointment.id]);

  useEffect(() => {
    if (!instantTickFeedback) return;
    const delayMs = instantTickFeedback.kind === 'implausible' ? 12_000 : 3500;
    const t = window.setTimeout(() => setInstantTickFeedback(null), delayMs);
    return () => window.clearTimeout(t);
  }, [instantTickFeedback]);

  function notify(msg: string) {
    setToast(msg);
  }

  const isOffline = !online || simulatedOffline;
  const isOfflineRef = useRef(isOffline);
  isOfflineRef.current = isOffline;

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
      new Set(
        pendingAnswersRef.current
          .filter((p) => p.visitId === activeAppointmentIdRef.current)
          .map((p) => p.itemId),
      ),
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

  /** The displayed question for the in-speech instant matcher (same rules as above). */
  function computeInstantQuestionTarget(): ActiveQuestionTarget | null {
    const active = computeLiveActiveQuestion();
    if (!active) return null;
    const item = itemsRef.current.find((it) => it.id === active.itemId);
    if (!item || item.humanEdited) return null;
    const photoEv = item.evidenceIds
      .map((id) => evidenceMapRef.current[id])
      .find((e) => e?.type === 'photo');
    return {
      id: item.id,
      label: item.label,
      questionText: active.question,
      zoneId: item.zoneId,
      itemType: item.itemType,
      status: item.status,
      value: item.value,
      hasPhotoEvidence: Boolean(photoEv),
      requiresPhoto: isStrictPhotoOnlySlot(item),
      photoProposal: item.photoProposal || (photoEv ? item.value.join(', ') : undefined),
      transcriptProposal: item.transcriptProposal,
      humanEdited: item.humanEdited,
    };
  }

  /**
   * In-speech instant tick of the displayed question (browser recognition, before the server
   * roundtrip). Only open questions: replacing an existing answer still goes through the
   * confirmation proposal of the server turn. Never photo slots, signatures or human edits.
   */
  function applyInstantQuestionMatch(
    targetVisitId: string,
    match: InstantQuestionMatchResult,
    segmentId: string,
  ): boolean {
    if (targetVisitId !== activeAppointmentIdRef.current) return false;
    const target = itemsRef.current.find((i) => i.id === match.itemId);
    if (!target || target.humanEdited) return false;
    if (isSignatureItem(target) || isStrictPhotoOnlySlot(target)) return false;
    const isReAsked = askAgainItemIdRef.current === target.id;
    // Open points only: an existing answer is replaced through the confirmation proposal.
    if (target.status !== 'missing' && !isReAsked && target.value.length > 0) return false;
    const recentlyUndone = undoneVoiceTicksRef.current.get(target.id);
    if (recentlyUndone && Date.now() - recentlyUndone.atMs < 20_000) return false;
    const holdDecision = getSpokenAnswerHoldDecision(target, match, {
      askAgainItemId: askAgainItemIdRef.current,
      segmentText: match.answerText ?? match.verbatimQuote,
    });

    const evId = `ev-${segmentId}-${target.id}`;
    const evidence: BrainstormEvidence = {
      id: evId,
      type: 'transcript',
      title: `${match.speakerRole} · Live-Gespräch (sofort erkannt)`,
      slotLabel: `Ton ${match.timestamp}`,
      timestamp: match.timestamp,
      speaker: match.speakerRole,
      excerpt: `„${match.verbatimQuote}“`,
      highlightPhrase: match.verbatimQuote,
    };
    evidenceMapRef.current = { ...evidenceMapRef.current, [evId]: evidence };
    setEvidenceMap((prev) => {
      const next = { ...prev, [evId]: evidence };
      evidenceMapRef.current = next;
      return next;
    });

    const proposed = expandTradeAbbreviations(match.proposedValue);
    const short = expandTradeAbbreviations(match.shortValue || match.proposedValue);

    if (holdDecision) {
      // A guess, risky point or implausible answer: only a proposal. Card moves on, waits for OK.
      queueSpokenProposals(targetVisitId, [
        {
          visitId: targetVisitId,
          itemId: target.id,
          question: formatConciseQuestion(target),
          answer: short,
          proposedValue: proposed,
          transcriptProposal: proposed,
          quote: match.verbatimQuote,
          speakerLabel: match.speakerRole,
          timestamp: match.timestamp,
          evidenceId: evId,
          holdReason: holdDecision.reason,
          plausibilityReason: holdDecision.plausibilityReason,
        },
      ]);
      if (isReAsked) {
        askAgainItemIdRef.current = null;
        setAskAgainItemId(null);
      }
      setInstantTickFeedback({
        visitId: targetVisitId,
        itemId: target.id,
        evidenceId: evId,
        text: formatSpokenFeedbackText(target.label, short),
        timestamp: match.timestamp,
        kind: holdDecision.reason === 'implausible' ? 'implausible' : 'proposal',
        reason: holdDecision.plausibilityReason,
      });
      return false;
    }

    const nextItems = itemsRef.current.map((it) => {
      if (it.id !== target.id) return it;
      const hasPhoto = it.evidenceIds.some((id) => evidenceMapRef.current[id]?.type === 'photo');
      const preservedPhotoProposal =
        it.photoProposal || (hasPhoto ? it.value.join(', ') : undefined);
      return {
        ...it,
        status: match.nextStatus,
        shortValue: short,
        value:
          match.nextStatus === 'conflict' && preservedPhotoProposal
            ? [preservedPhotoProposal, proposed]
            : [proposed],
        evidenceIds: [evId, ...it.evidenceIds.filter((id) => id !== evId)],
        photoProposal: preservedPhotoProposal,
        transcriptProposal: proposed,
        note: match.note,
      };
    });
    const settled = settlePendingAudioEvidence(nextItems, new Set([target.id]));
    itemsRef.current = settled;
    setItems(settled);
    provisionalVoiceTicksRef.current.set(target.id, {
      segmentId,
      source: 'instant',
      atMs: Date.now(),
    });
    if (match.nextStatus === 'filled') {
      setRisks((prev) => prev.filter((r) => r.relatedItemId !== target.id));
    }
    setPendingAnswers((prev) =>
      prev.filter((x) => !(x.visitId === targetVisitId && x.itemId === target.id)),
    );
    if (isReAsked) {
      askAgainItemIdRef.current = null;
      setAskAgainItemId(null);
    }
    if (!mobileDrawerOpenRef.current) {
      setSelectedItemId(target.id);
      setActiveEvidenceId(evId);
    }
    const undoEntry = buildSpokenTickUndoEntry(target, evId, match.proposedValue, risksRef.current);
    setInstantTickFeedback({
      visitId: targetVisitId,
      itemId: target.id,
      evidenceId: evId,
      text: formatSpokenFeedbackText(target.label, short),
      timestamp: match.timestamp,
      kind: 'ticked',
      count: 1,
      undo: [undoEntry],
    });
    lastSpokenTickRef.current = {
      visitId: targetVisitId,
      atMs: Date.now(),
      undo: [undoEntry],
      proposals: [
        {
          visitId: targetVisitId,
          itemId: target.id,
          question: formatConciseQuestion(target),
          answer: short,
          proposedValue: proposed,
          transcriptProposal: proposed,
          quote: match.verbatimQuote,
          speakerLabel: match.speakerRole,
          timestamp: match.timestamp,
          evidenceId: evId,
          holdReason: 'hedged',
        },
      ],
    };
    return true;
  }

  /**
   * A self-correction right after a spoken tick ("Ja, nee, doch nicht", "Moment, falsch"):
   * the tick goes back to a dashed proposal at once, deterministic, before any LLM.
   * Returns the points that were turned back.
   */
  function retractRecentSpokenTick(targetVisitId: string): Set<string> {
    const last = lastSpokenTickRef.current;
    lastSpokenTickRef.current = null;
    if (
      !last ||
      last.visitId !== targetVisitId ||
      targetVisitId !== activeAppointmentIdRef.current ||
      Date.now() - last.atMs > SPOKEN_RETRACTION_WINDOW_MS
    ) {
      return new Set();
    }
    const result = undoSpokenTicks(itemsRef.current, risksRef.current, last.undo);
    const undoneIds = new Set(result.undoneItemIds);
    if (undoneIds.size === 0) return undoneIds;
    itemsRef.current = result.items;
    setItems(result.items);
    setRisks(result.risks);
    const atMs = Date.now();
    for (const entry of last.undo) {
      if (!undoneIds.has(entry.itemId)) continue;
      provisionalVoiceTicksRef.current.delete(entry.itemId);
      // The verification of the corrected statement must not tick the point again.
      undoneVoiceTicksRef.current.set(entry.itemId, { atMs, value: entry.tickedValue });
    }
    const proposals = last.proposals
      .filter((p) => undoneIds.has(p.itemId))
      .map((p) => ({ ...p, holdReason: 'hedged' as const }));
    queueSpokenProposals(targetVisitId, proposals);
    const first = proposals[0];
    const firstItem = first ? result.items.find((i) => i.id === first.itemId) : undefined;
    if (first && firstItem) {
      setInstantTickFeedback({
        visitId: targetVisitId,
        itemId: first.itemId,
        evidenceId: first.evidenceId,
        text: formatSpokenFeedbackText(firstItem.label, first.answer),
        timestamp: first.timestamp,
        kind: 'proposal',
      });
    }
    markVoiceTiming('retracted', { itemIds: [...undoneIds] });
    return undoneIds;
  }

  /**
   * Adds spoken answers that wait for OK. A newer statement about the same point replaces the
   * older proposal. The ref is updated at once so the live matcher skips these points right away.
   */
  function queueSpokenProposals(targetVisitId: string, fresh: PendingAnswer[]) {
    if (fresh.length === 0) return;
    const ids = new Set(fresh.map((f) => f.itemId));
    const keep = (x: PendingAnswer) => !(x.visitId === targetVisitId && ids.has(x.itemId));
    pendingAnswersRef.current = [...pendingAnswersRef.current.filter(keep), ...fresh];
    setPendingAnswers((prev) => [...prev.filter(keep), ...fresh]);
  }

  function applyEvaluatedVoiceTurn(
    targetVisitId: string,
    incomingTurn: LiveTurnServerResponse,
    options?: { replay?: boolean } & LiveTurnPhaseMeta,
  ): string[] {
    if (!incomingTurn.segment || targetVisitId !== activeAppointmentIdRef.current) return [];
    const seg = incomingTurn.segment;
    const phase = options?.phase ?? incomingTurn.phase;
    // `final`: the LLM verification of a segment whose early (deterministic) result is applied
    // already. Like a replay it adds no transcript line and does not move the selection.
    const isVerification = phase === 'final';
    // `replay`: an already transcribed segment is re-checked against `✓` pre-checked questions.
    // It is not a new statement, so it adds no transcript line and does not move the selection.
    const isReplay = Boolean(options?.replay) || isVerification;

    // Provisional ticks (instant match / early phase) may be corrected silently by the turn
    // that verifies them; an older verification never overwrites a newer statement.
    const provisional = provisionalVoiceTicksRef.current;
    const nowMs = Date.now();
    for (const [itemId, tick] of provisional) {
      if (tick.source === 'instant' && nowMs - tick.atMs > 30_000) provisional.delete(itemId);
    }
    const silentCorrectionIds = new Set<string>();
    const undone = undoneVoiceTicksRef.current;

    // A pure self-correction ("Ja, nee, doch nicht") turns the last tick back into a proposal
    // and answers nothing itself: it must never tick the next question with its "Ja".
    const isRetraction = isSpokenRetractionOnly(seg.text);
    if (isRetraction && !retractionSegmentsRef.current.has(seg.id) && !options?.replay) {
      retractionSegmentsRef.current.set(seg.id, retractRecentSpokenTick(targetVisitId));
    }
    // Date fields get one value ("16.06.2006"); a bare "Ja" to a W-question is no answer.
    const itemsForShape = new Map(itemsRef.current.map((i) => [i.id, i]));
    const shapedPatches = isRetraction
      ? []
      : incomingTurn.patches.flatMap((p) => {
          const item = itemsForShape.get(p.itemId);
          if (!item) return [p];
          const shaped = shapeSpokenAnswerPatch(item, formatConciseQuestion(item), p);
          return shaped ? [shaped] : [];
        });

    const turn: LiveTurnServerResponse = {
      ...incomingTurn,
      patches: shapedPatches.filter((p) => {
        // "Rückgängig" on a spoken tick: the verification or a quick repeat of the same statement
        // must not tick the point again. A new, different answer is handled normally.
        const undoneTick = undone.get(p.itemId);
        if (undoneTick && nowMs - undoneTick.atMs < 20_000) {
          if (isVerification || p.proposedValue.trim().toLowerCase() === undoneTick.value) {
            return false;
          }
        }
        const tick = provisional.get(p.itemId);
        if (!tick) return true;
        if (isVerification) {
          // A newer early tick from another segment wins; an in-speech instant tick is the
          // least certain source, so any server verification may correct it.
          if (tick.source === 'early' && tick.segmentId !== seg.id) return false;
          silentCorrectionIds.add(p.itemId);
          return true;
        }
        if (tick.source === 'instant') silentCorrectionIds.add(p.itemId);
        return true;
      }),
    };
    if (isVerification) {
      for (const [itemId, tick] of provisional) {
        if (tick.segmentId === seg.id || silentCorrectionIds.has(itemId))
          provisional.delete(itemId);
      }
    }

    // Answer rule (`spokenAnswerHold.ts`): a clear answer to an open point ticks off at once.
    // A vague answer, a risky point, an implausible value or the replacement of an existing answer
    // waits for the consultant's OK instead.
    const itemsBeforeTurn = new Map(itemsRef.current.map((i) => [i.id, i]));
    const holdDecisions = new Map<string, SpokenAnswerHoldDecision>();
    for (const p of turn.patches) {
      const target = itemsBeforeTurn.get(p.itemId);
      if (!target) continue;
      let decision = getSpokenAnswerHoldDecision(target, p, {
        askAgainItemId: askAgainItemIdRef.current,
        segmentText: seg.text,
      });
      // A provisional plausible tick verified by this turn keeps its earlier decision, unless the
      // LLM verification corrected the value into something implausible.
      if (silentCorrectionIds.has(p.itemId) && decision?.reason !== 'implausible') {
        decision = null;
      }
      if (!decision && isVerification && p.nextStatus === 'filled' && !target.humanEdited) {
        // The verification of a statement already kept as a proposal never ticks it silently.
        const waiting = pendingAnswersRef.current.find(
          (x) =>
            x.visitId === targetVisitId &&
            x.itemId === p.itemId &&
            x.evidenceId === `ev-${seg.id}-${p.itemId}`,
        );
        if (waiting) {
          decision = {
            reason: waiting.holdReason ?? 'replace',
            plausibilityReason: waiting.plausibilityReason,
          };
        }
      }
      if (decision) holdDecisions.set(p.itemId, decision);
    }
    const proposalPatches = turn.patches.filter((p) => holdDecisions.has(p.itemId));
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

    if (!isReplay) {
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
    }

    // Built eagerly so a following replay turn or the final handover sees the new evidence at once.
    const newEvidence: Record<string, BrainstormEvidence> = {};
    {
      const next = newEvidence;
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
    }
    evidenceMapRef.current = { ...evidenceMapRef.current, ...newEvidence };
    setEvidenceMap((prev) => {
      const next = { ...prev, ...newEvidence };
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
          if (holdDecisions.get(r.relatedItemId)?.reason === 'implausible') continue;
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

      // A verified quote arrived for a `✓` pre-checked question: it is now judged by real evidence.
      const answeredItemIds = new Set(
        turn.patches
          .filter((p) => !p.protectedHumanEdit && !proposalItemIds.has(p.itemId))
          .map((p) => p.itemId),
      );
      const settledItems = settlePendingAudioEvidence(nextItems, answeredItemIds);

      itemsRef.current = settledItems;
      setItems(settledItems);

      if (phase === 'early') {
        for (const itemId of autoTickedItemIds) {
          provisional.set(itemId, { segmentId: seg.id, source: 'early', atMs: nowMs });
        }
      }
      if (!isVerification && autoTickedItemIds.size > 0) {
        const tickedPatches = turn.patches.filter((p) => autoTickedItemIds.has(p.itemId));
        const firstTicked = tickedPatches[0];
        const tickedItem = firstTicked ? currentById.get(firstTicked.itemId) : undefined;
        if (firstTicked && tickedItem) {
          const undoEntries = tickedPatches.flatMap((p) => {
            const before = itemsBeforeTurn.get(p.itemId);
            return before
              ? [
                  buildSpokenTickUndoEntry(
                    before,
                    `ev-${seg.id}-${p.itemId}`,
                    p.proposedValue,
                    risksRef.current,
                  ),
                ]
              : [];
          });
          setInstantTickFeedback({
            visitId: targetVisitId,
            itemId: firstTicked.itemId,
            evidenceId: `ev-${seg.id}-${firstTicked.itemId}`,
            text: formatSpokenFeedbackText(
              tickedItem.label,
              expandTradeAbbreviations(firstTicked.shortValue || firstTicked.proposedValue),
            ),
            timestamp: seg.timestamp,
            kind: 'ticked',
            count: tickedPatches.length,
            undo: undoEntries,
          });
          lastSpokenTickRef.current = {
            visitId: targetVisitId,
            atMs: nowMs,
            undo: undoEntries,
            proposals: tickedPatches.flatMap((p) => {
              const before = itemsBeforeTurn.get(p.itemId);
              if (!before) return [];
              return [
                {
                  visitId: targetVisitId,
                  itemId: p.itemId,
                  question: formatConciseQuestion(before),
                  answer: expandTradeAbbreviations(p.shortValue || p.proposedValue),
                  proposedValue: expandTradeAbbreviations(p.proposedValue),
                  transcriptProposal: p.transcriptProposal,
                  quote: p.verbatimQuote,
                  speakerLabel: seg.speakerLabel,
                  timestamp: seg.timestamp,
                  evidenceId: `ev-${seg.id}-${p.itemId}`,
                  holdReason: 'hedged' as const,
                },
              ];
            }),
          };
        }
      } else if (!isVerification && proposalPatches.length > 0) {
        const firstHeld = proposalPatches.find(
          (p) => holdDecisions.get(p.itemId)?.reason !== 'replace',
        );
        const heldItem = firstHeld ? currentById.get(firstHeld.itemId) : undefined;
        if (firstHeld && heldItem) {
          const heldDecision = holdDecisions.get(firstHeld.itemId);
          setInstantTickFeedback({
            visitId: targetVisitId,
            itemId: firstHeld.itemId,
            evidenceId: `ev-${seg.id}-${firstHeld.itemId}`,
            text: formatSpokenFeedbackText(
              heldItem.label,
              expandTradeAbbreviations(firstHeld.shortValue || firstHeld.proposedValue),
            ),
            timestamp: seg.timestamp,
            kind: heldDecision?.reason === 'implausible' ? 'implausible' : 'proposal',
            reason: heldDecision?.plausibilityReason,
          });
        }
      }

      if (autoTickedItemIds.size > 0) {
        setPendingAnswers((prev) =>
          prev.filter((x) => !(x.visitId === targetVisitId && autoTickedItemIds.has(x.itemId))),
        );
        if (askAgainItemIdRef.current && autoTickedItemIds.has(askAgainItemIdRef.current)) {
          askAgainItemIdRef.current = null;
          setAskAgainItemId(null);
        }
      }

      if (isVerification) {
        // The LLM verdict on a point supersedes the early proposal of the same segment
        // (e.g. it found a photo conflict instead of a plain new answer).
        const supersededEvidenceIds = new Set(
          turn.patches
            .filter((p) => !proposalItemIds.has(p.itemId))
            .map((p) => `ev-${seg.id}-${p.itemId}`),
        );
        if (supersededEvidenceIds.size > 0) {
          setPendingAnswers((prev) =>
            prev.filter(
              (x) => !(x.visitId === targetVisitId && supersededEvidenceIds.has(x.evidenceId)),
            ),
          );
        }
      }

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
        setPendingAnswers((prev) => {
          const fresh: PendingAnswer[] = proposalPatches.map((p) => ({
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
            holdReason: holdDecisions.get(p.itemId)?.reason,
            plausibilityReason: holdDecisions.get(p.itemId)?.plausibilityReason,
          }));
          if (isVerification) {
            // Verification of the same statement: refine the waiting proposal in place, so the
            // card does not jump to another question.
            const freshById = new Map(fresh.map((f) => [f.itemId, f]));
            const kept = prev.map((x) =>
              x.visitId === targetVisitId && freshById.has(x.itemId) ? freshById.get(x.itemId)! : x,
            );
            const keptIds = new Set(
              kept.filter((x) => x.visitId === targetVisitId).map((x) => x.itemId),
            );
            return [...kept, ...fresh.filter((f) => !keptIds.has(f.itemId))];
          }
          // A newer statement about the same point replaces the older proposal.
          return [
            ...prev.filter((x) => !(x.visitId === targetVisitId && proposalItemIds.has(x.itemId))),
            ...fresh,
          ];
        });
        setAskAgainItemId((id) => (id && proposalItemIds.has(id) ? null : id));
        // The live matcher must skip these points at once, before React renders again.
        const heldIds = new Set(proposalPatches.map((p) => p.itemId));
        pendingAnswersRef.current = [
          ...pendingAnswersRef.current.filter(
            (x) => !(x.visitId === targetVisitId && heldIds.has(x.itemId)),
          ),
          ...proposalPatches.map(
            (p) =>
              ({
                visitId: targetVisitId,
                itemId: p.itemId,
                question: '',
                answer: p.shortValue || p.proposedValue,
                proposedValue: p.proposedValue,
                quote: p.verbatimQuote,
                speakerLabel: seg.speakerLabel,
                timestamp: seg.timestamp,
                evidenceId: `ev-${seg.id}-${p.itemId}`,
                holdReason: holdDecisions.get(p.itemId)?.reason,
                plausibilityReason: holdDecisions.get(p.itemId)?.plausibilityReason,
              }) satisfies PendingAnswer,
          ),
        ];
      }

      const firstPatchedId = turn.patches[0]?.itemId;
      if (firstPatchedId && !isReplay && !mobileDrawerOpenRef.current) {
        setSelectedItemId(firstPatchedId);
        setActiveEvidenceId(`ev-${seg.id}-${firstPatchedId}`);
      }
      setDataSourceLabel(
        turn.detectedChecklist?.label
          ? `Live · ${turn.detectedChecklist.label}`
          : 'Live-Sprachanalyse',
      );
    } else if (turn.detectedChecklist?.label) {
      setDataSourceLabel(`Live · ${turn.detectedChecklist.label}`);
    }

    // Once the next question is asked, a later "doch nicht" belongs to that question.
    if (!isReplay && autoTickedItemIds.size === 0 && seg.text.includes('?')) {
      lastSpokenTickRef.current = null;
    }

    setBackendConnected(true);
    return appliedBadges;
  }

  /**
   * When the server's early phase found no patch for the currently displayed question (e.g. the
   * card's question was read silently or added on the client), run the strict domain matcher on
   * the verbatim transcript so clear answers tick at once and implausible ones hold immediately.
   */
  function tickDisplayedQuestionFromTranscript(
    targetVisitId: string,
    turn: LiveTurnServerResponse,
    phase: LiveTurnServerResponse['phase'],
  ) {
    if (phase === 'final' || !turn.segment || turn.skipped) return;
    if (targetVisitId !== activeAppointmentIdRef.current) return;
    const seg = turn.segment;
    if (isSpokenRetractionOnly(seg.text)) return;
    const target = computeInstantQuestionTarget();
    if (!target) return;
    if (turn.patches.some((p) => p.itemId === target.id)) return;
    const match = tryInstantMatchActiveQuestion({
      rollingWindowText: seg.text,
      latestSliceText: seg.text,
      questionScopedText: seg.text,
      startSeconds: seg.startSeconds,
      activeQuestion: target,
      speakerHint: seg.speakerLabel === 'Kunde' ? 'Kunde' : undefined,
      soloNotes: recordingConsentsRef.current[targetVisitId]?.mode === 'solo_notes',
    });
    if (!match || match.itemId !== target.id) return;
    markVoiceTiming('transcript_date_match', { itemId: target.id, value: match.proposedValue });
    applyInstantQuestionMatch(targetVisitId, match, seg.id);
  }

  function buildVoiceChecklistSnapshot(): LiveVoiceChecklistSnapshot[] {
    return itemsRef.current.map((it) => {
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
        ...(it.pendingAudioEvidenceState === 'pending' &&
        typeof it.pendingAudioEvidenceAtSeconds === 'number'
          ? { pendingAudioEvidenceAtSeconds: it.pendingAudioEvidenceAtSeconds }
          : {}),
      };
    });
  }

  const voiceCopilot = useContinuousVoiceCopilot({
    visitId: activeAppointment.id,
    isOffline,
    getChecklistSnapshot: buildVoiceChecklistSnapshot,
    getActiveQuestion: computeLiveActiveQuestion,
    isQuestionStillOpen: (itemId) =>
      isNoteQuestionStillOpen(
        itemsRef.current.find((it) => it.id === itemId),
        pendingAnswersRef.current.some(
          (p) => p.visitId === activeAppointmentIdRef.current && p.itemId === itemId,
        ),
      ),
    getInstantQuestionTarget: computeInstantQuestionTarget,
    onInstantQuestionMatched: applyInstantQuestionMatch,
    getRecordingMode: (targetVisitId) => recordingConsentsRef.current[targetVisitId]?.mode,
    // No silent recording: the microphone opens only with a signed consent or for own notes.
    canStartListening: (targetVisitId) =>
      canStartRecording(recordingConsentsRef.current[targetVisitId]),
    onTurnEvaluated: (targetVisitId, turn, meta) => {
      const labels = applyEvaluatedVoiceTurn(targetVisitId, turn, meta);
      tickDisplayedQuestionFromTranscript(targetVisitId, turn, meta?.phase ?? turn.phase);
      return labels;
    },
    onSpokenRetraction: (targetVisitId) => {
      retractRecentSpokenTick(targetVisitId);
    },
    onNotify: notify,
  });

  // Background re-check of the whole conversation ("Gegenprüfung", `voiceReview.ts`): every 45 s
  // while recording if a new answer arrived, and once after the recording stops. Calm: no toast,
  // no hint line; senseless ticks go back to open, corrections and missed answers become proposals.
  const reviewConfirmedRef = useRef<Set<string>>(new Set());
  function applyVoiceReviewResult(
    targetVisitId: string,
    result: VoiceReviewResponse,
    request: VoiceReviewRequest,
  ) {
    if (targetVisitId !== activeAppointmentIdRef.current || result.changes.length === 0) return;
    const applied = applyVoiceReviewChanges({
      visitId: targetVisitId,
      reviewId: Date.now().toString(36),
      items: itemsRef.current,
      evidenceMap: evidenceMapRef.current,
      pendingAnswers: pendingAnswersRef.current,
      changes: result.changes,
      snapshot: request.snapshot,
      questionFor: formatConciseQuestion,
    });
    // Confirmed answers are only marked internally; nothing changes on screen.
    for (const id of applied.confirmedItemIds) {
      reviewConfirmedRef.current.add(`${targetVisitId}::${id}`);
    }
    if (Object.keys(applied.evidence).length > 0) {
      evidenceMapRef.current = { ...evidenceMapRef.current, ...applied.evidence };
      setEvidenceMap((prev) => ({ ...prev, ...applied.evidence }));
    }
    if (applied.items !== itemsRef.current) {
      itemsRef.current = applied.items;
      setItems(applied.items);
    }
    if (applied.reopened.length > 0) {
      const atMs = Date.now();
      const reopenedIds = new Set(applied.reopened.map((r) => r.itemId));
      for (const r of applied.reopened) {
        provisionalVoiceTicksRef.current.delete(r.itemId);
        // A late verification of the same statement must not tick the point again.
        undoneVoiceTicksRef.current.set(r.itemId, { atMs, value: r.value.trim().toLowerCase() });
      }
      if (lastSpokenTickRef.current?.undo.some((u) => reopenedIds.has(u.itemId))) {
        lastSpokenTickRef.current = null;
      }
      // The "✓ … · Rückgängig" line of a tick that is gone would be stale.
      setInstantTickFeedback((f) =>
        f && f.visitId === targetVisitId && reopenedIds.has(f.itemId) ? null : f,
      );
    }
    if (applied.dropProposalItemIds.length > 0) {
      const drop = new Set(applied.dropProposalItemIds);
      const keep = (x: PendingAnswer) => !(x.visitId === targetVisitId && drop.has(x.itemId));
      pendingAnswersRef.current = pendingAnswersRef.current.filter(keep);
      setPendingAnswers((prev) => prev.filter(keep));
    }
    queueSpokenProposals(targetVisitId, applied.proposals);
  }

  useVoiceReview({
    visitId: activeAppointment.id,
    isListening: voiceCopilot.isListening,
    isBusy: voiceCopilot.isProcessingChunk || voiceCopilot.queuedOfflineCount > 0,
    isOffline,
    buildRequest: () => {
      const visitId = activeAppointmentIdRef.current;
      // Own notes only: there is no conversation to re-check.
      if (recordingConsentsRef.current[visitId]?.mode === 'solo_notes') return null;
      return buildVoiceReviewRequest({
        visitId,
        items: itemsRef.current,
        evidenceMap: evidenceMapRef.current,
        pendingAnswers: pendingAnswersRef.current,
        transcript: voiceNotesRef.current,
      });
    },
    currentAnswerFingerprint: () =>
      voiceAnswerFingerprint(
        itemsRef.current,
        evidenceMapRef.current,
        pendingAnswersRef.current,
        activeAppointmentIdRef.current,
      ),
    onResult: applyVoiceReviewResult,
  });

  const recordingPlayer = useVisitRecordingPlayer(activeAppointment.id, voiceCopilot.recording);

  // Latency harness (dev server only, never in the build): puts one open question on the card.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as Record<string, unknown>;
    w.__aphanDev = {
      askQuestion: (
        label: string,
        status: 'missing' | 'needs_human' = 'missing',
        natural = false,
      ): string | null => {
        const needle = label.toLowerCase();
        const existing = itemsRef.current.find((i) => i.label.toLowerCase().includes(needle));
        const template = existing ?? itemsRef.current.find((i) => i.itemType === 'Freetext');
        if (!template) return null;
        const fresh: BrainstormChecklistItem = {
          ...template,
          id: existing?.id ?? `dev-${Date.now()}`,
          label: existing?.label ?? label,
          itemType: 'Freetext',
          status,
          value: [],
          shortValue: '',
          evidenceIds: [],
          note: '',
          humanEdited: false,
          photoProposal: undefined,
          transcriptProposal: undefined,
          pendingAudioEvidenceAtSeconds: undefined,
          pendingAudioEvidenceState: undefined,
        };
        const next = existing
          ? itemsRef.current.map((i) => (i.id === existing.id ? fresh : i))
          : [fresh, ...itemsRef.current];
        if (natural) {
          for (let k = 0; k < next.length; k++) {
            const o = next[k]!;
            if (
              o.id !== fresh.id &&
              o.status !== 'filled' &&
              o.itemType !== 'Image' &&
              o.itemType !== 'Signature'
            )
              next[k] = {
                ...o,
                status: 'filled',
                value: o.value.length ? o.value : ['Test'],
                shortValue: o.shortValue || 'Test',
              };
          }
        }
        itemsRef.current = next;
        setItems(next);
        if (!natural) {
          askAgainItemIdRef.current = fresh.id;
          setAskAgainItemId(fresh.id);
        }
        return fresh.id;
      },
      items: () =>
        itemsRef.current.map((i) => ({
          id: i.id,
          label: i.label,
          status: i.status,
          value: i.value,
        })),
      pending: () => pendingAnswersRef.current,
      say: (text: string, sec?: number) => voiceCopilot.injectSimulatedUtterance(text, sec),
    };
  }, []);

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
      testCaseOverrides,
    },
    apply: (restored) => {
      const upgradedVisitStates: Record<string, PerAppointmentVisitState> = {};
      for (const [visitId, state] of Object.entries(restored.visitStates)) {
        upgradedVisitStates[visitId] = {
          ...state,
          items: withConversationQuestions(state.items),
        };
      }
      visitStatesRef.current = upgradedVisitStates;
      restored.items = withConversationQuestions(restored.items);
      itemsRef.current = restored.items;
      evidenceMapRef.current = restored.evidenceMap;
      activeAppointmentIdRef.current = restored.activeAppointment.id;
      // A restored checklist counts as loaded, so it is not fetched again and keeps being saved.
      visitLoadedRef.current = restored.items.length > 0;
      setScreenView(restored.screenView);
      setSelectedDayId(restored.selectedDayId);
      setActiveAppointment(restored.activeAppointment);
      voiceNotesRef.current = restored.voiceNotes;
      localCapturesRef.current = restored.localCaptures;
      setItems(restored.items);
      setEvidenceMap(restored.evidenceMap);
      setRisks(restored.risks);
      setVoiceNotes(restored.voiceNotes);
      setLocalCaptures(restored.localCaptures);
      setPendingAnswers(restored.pendingAnswers);
      pendingAnswersRef.current = restored.pendingAnswers;
      setAskAgainItemId(restored.askAgainItemId);
      setAutoDetectedScopes(restored.autoDetectedScopes);
      setDataSourceLabel(restored.dataSourceLabel);
      dataSourceLabelRef.current = restored.dataSourceLabel;
      setCompletedAppointmentIds(restored.completedAppointmentIds);
      setSelectedItemId(restored.selectedItemId);
      setActiveEvidenceId(restored.activeEvidenceId);
      const restoredConsents = sanitizeRecordingConsents(restored.recordingConsents);
      recordingConsentsRef.current = restoredConsents;
      setRecordingConsents(restoredConsents);
      const restoredOverrides = sanitizeTestCaseOverrides(restored.testCaseOverrides);
      setTestCaseOverrides(restoredOverrides);
      // An open visit that only shows the offline snapshot (e.g. first opened without access
      // code) is analysed live again; a visit with human work is never replaced.
      const effectiveCaseId =
        restoredOverrides[restored.activeAppointment.id] ?? restored.activeAppointment.caseId;
      if (
        restored.screenView === 'visit' &&
        effectiveCaseId &&
        isUntouchedOfflineSnapshot(restored)
      ) {
        void loadCaseForAppointment({ ...restored.activeAppointment, caseId: effectiveCaseId });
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
  const riskItemIds = useMemo(
    () => new Set(risks.filter((r) => r.costMaxEur > 0).map((r) => r.relatedItemId)),
    [risks],
  );
  const hasOpenRisk = (item: BrainstormChecklistItem) =>
    riskItemIds.has(item.id) && !item.humanEdited;
  const needsAttention = (item: BrainstormChecklistItem) =>
    item.status !== 'filled' || hasOpenRisk(item);

  const displayLabels = useMemo(() => buildItemDisplayLabels(scopedItems), [scopedItems]);
  const labelFor = (item: BrainstormChecklistItem) =>
    displayLabels.get(item.id) ?? getItemDisplayLabel(item);

  const visibleItems = useMemo(() => {
    const openRisk = (item: BrainstormChecklistItem) =>
      riskItemIds.has(item.id) && !item.humanEdited;
    const filtered = scopedItems.filter((item) => {
      if (activeZone !== 'all' && item.zoneId !== activeZone) return false;
      if (listFilter === 'open') return item.status !== 'filled' || openRisk(item);
      return true;
    });
    const implausiblePendingIds = new Set(
      pendingAnswers
        .filter((p) => p.visitId === activeAppointment.id && p.holdReason === 'implausible')
        .map((p) => p.itemId),
    );
    // Conflicts first, then fields with a Euro risk, then implausible/human-review items, then missing.
    const rank = (item: BrainstormChecklistItem) =>
      item.status === 'conflict'
        ? 0
        : openRisk(item)
          ? 1
          : item.status === 'needs_human' || implausiblePendingIds.has(item.id)
            ? 2
            : item.status === 'missing'
              ? 3
              : 4;
    return [...filtered].sort((a, b) => rank(a) - rank(b));
  }, [scopedItems, activeZone, listFilter, riskItemIds, pendingAnswers, activeAppointment.id]);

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

  // Points whose spoken answer waits for OK leave the question card (they stay in the checklist).
  const awaitingConfirmationIds = useMemo(
    () => pendingAnswers.filter((p) => p.visitId === activeAppointment.id).map((p) => p.itemId),
    [pendingAnswers, activeAppointment.id],
  );
  const awaitingConfirmationIdSet = useMemo(
    () => new Set(awaitingConfirmationIds),
    [awaitingConfirmationIds],
  );
  const orderedOpenQuestions = useMemo(
    () => getOrderedOpenQuestions(scopedItems, activeZone, awaitingConfirmationIdSet),
    [scopedItems, activeZone, awaitingConfirmationIdSet],
  );
  // "Nochmal fragen" keeps that question in front until it is answered.
  const askAgainQuestion = askAgainItemId
    ? scopedItems.find((item) => item.id === askAgainItemId)
    : undefined;
  const nextOpenQuestion = askAgainQuestion ?? orderedOpenQuestions[0];

  const visitPendingAnswers = pendingAnswers.filter(
    (p) => p.visitId === activeAppointment.id && scopedItems.some((item) => item.id === p.itemId),
  );
  // Only replacing an existing answer takes over the card; guesses and risky points wait in the
  // checklist ("Vorschlag · OK offen") while the card moves on to the next question.
  const currentProposal = visitPendingAnswers.find((p) => isBlockingHoldReason(p.holdReason));

  /**
   * Re-checks already transcribed segments against `✓` pre-checked questions (only those): a
   * matching verbatim answer near the tap time is attached as transcript evidence. With
   * `finalizeMissing`, pre-checked points still without a quote become "Beleg im Ton fehlt".
   */
  async function reconcilePendingAudioEvidence(
    segmentsToCheck: InputTranscriptSegment[],
    options?: { finalizeMissing?: boolean },
  ): Promise<{
    items: BrainstormChecklistItem[];
    evidenceMap: Record<string, BrainstormEvidence>;
    risks: BrainstormRisk[];
  }> {
    const targetVisitId = activeAppointmentIdRef.current;
    const ordered = [...segmentsToCheck].sort((a, b) => a.startSeconds - b.startSeconds);

    for (let i = 0; i < ordered.length && !isOffline; i++) {
      const seg = ordered[i]!;
      const pendingNearby = itemsRef.current.filter(
        (it) =>
          it.pendingAudioEvidenceState === 'pending' &&
          typeof it.pendingAudioEvidenceAtSeconds === 'number' &&
          Math.abs(seg.startSeconds - it.pendingAudioEvidenceAtSeconds) <= 45,
      );
      if (pendingNearby.length === 0) continue;
      const pendingIds = new Set(pendingNearby.map((it) => it.id));
      const recentSegments = ordered.slice(Math.max(0, i - 4), i).map((prev) => ({
        timestamp: prev.timestamp ?? '00:00',
        speaker:
          prev.speaker === 'homeowner'
            ? 'Kunde'
            : prev.speaker === 'consultant'
              ? 'Berater (Solo-Notiz)'
              : 'Gespräch',
        text: prev.text,
      }));

      try {
        const res = await fetch('/api/voice-live-turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            visitId: targetVisitId,
            segmentText: seg.text,
            startSeconds: seg.startSeconds,
            recordingMode: recordingConsentsRef.current[targetVisitId]?.mode,
            checklistItems: buildVoiceChecklistSnapshot(),
            recentSegments,
          }),
        });
        if (!res.ok) continue;
        const turnData = (await res.json()) as LiveTurnServerResponse;
        if (targetVisitId !== activeAppointmentIdRef.current) break;
        const pendingPatches = turnData.patches.filter((p) => pendingIds.has(p.itemId));
        if (turnData.skipped || !turnData.segment || pendingPatches.length === 0) continue;
        // Keep the original segment id and time so quote playback stays linked to the recording.
        applyEvaluatedVoiceTurn(
          targetVisitId,
          {
            ...turnData,
            patches: pendingPatches,
            risks: turnData.risks.filter((r) => pendingIds.has(r.relatedItemId)),
            segment: {
              ...turnData.segment,
              id: seg.id || turnData.segment.id,
              startSeconds: seg.startSeconds,
              timestamp: seg.timestamp || turnData.segment.timestamp,
            },
          },
          { replay: true },
        );
      } catch {
        // Backend not reachable: the point stays "Beleg folgt" and is checked again later.
      }
    }

    if (
      options?.finalizeMissing &&
      targetVisitId === activeAppointmentIdRef.current &&
      !isOffline &&
      voiceCopilot.queuedOfflineCount === 0
    ) {
      const finalized = finalizeUnresolvedPendingAudioEvidence(itemsRef.current);
      if (finalized.items !== itemsRef.current) {
        itemsRef.current = finalized.items;
        setItems(finalized.items);
      }
    }

    return {
      items: itemsRef.current,
      evidenceMap: evidenceMapRef.current,
      risks: risksRef.current,
    };
  }

  function handleMarkQuestionPendingEvidence(itemId: string) {
    // Own notes: the answer just spoken goes out first, bound to this question.
    if (
      voiceCopilot.isListening &&
      recordingConsentsRef.current[activeAppointmentIdRef.current]?.mode === 'solo_notes'
    ) {
      voiceCopilot.flushAnswerNow();
    }
    const atSeconds = voiceCopilot.getCurrentTimelineSeconds();
    const nextItems = markQuestionAnsweredPendingEvidence(itemsRef.current, itemId, atSeconds);
    if (nextItems === itemsRef.current) return;
    itemsRef.current = nextItems;
    setItems(nextItems);
    if (askAgainItemIdRef.current === itemId) {
      askAgainItemIdRef.current = null;
      setAskAgainItemId(null);
    }
    // The answer may already be transcribed from just before the tap: attach its quote right away.
    if (!isOffline) {
      const nearby = voiceNotesRef.current.filter(
        (seg) => Math.abs(seg.startSeconds - atSeconds) <= 45,
      );
      if (nearby.length > 0) void reconcilePendingAudioEvidence(nearby);
    }
  }

  /** Final end check when the summary opens or is sent: sync buffered audio, match, then be honest. */
  function reconcileVoiceEvidenceBeforeFinish(): Promise<{
    items: BrainstormChecklistItem[];
    evidenceMap: Record<string, BrainstormEvidence>;
    risks: BrainstormRisk[];
  }> {
    if (activeReconcileRef.current) return activeReconcileRef.current;
    const run = (async () => {
      setIsReconcilingFinish(true);
      try {
        await voiceCopilot.flushAndSyncPendingAudio();
        return await reconcilePendingAudioEvidence(voiceNotesRef.current.slice(-24), {
          finalizeMissing: true,
        });
      } finally {
        setIsReconcilingFinish(false);
        activeReconcileRef.current = null;
      }
    })();
    activeReconcileRef.current = run;
    return run;
  }

  // The card looks "live" while the microphone runs and during the demo conversation.
  const cardIsLive = voiceCopilot.isListening || simulatingVoice;

  const selectedPendingAnswer = selectedItem
    ? visitPendingAnswers.find((p) => p.itemId === selectedItem.id)
    : undefined;

  /** The answer is proven; the consultant confirms that the cost risk is planned into the offer. */
  function acknowledgeRisk(item: BrainstormChecklistItem) {
    const nextItems = itemsRef.current.map((it) =>
      it.id === item.id ? { ...it, humanEdited: true } : it,
    );
    itemsRef.current = nextItems;
    setItems(nextItems);
    // No toast: the card itself switches to "Kalkulationsrisiko · eingeplant".
  }

  function confirmPendingAnswer(proposal: PendingAnswer) {
    const nextItems = confirmSpokenAnswer(itemsRef.current, proposal);
    itemsRef.current = nextItems;
    setItems(nextItems);
    setRisks((prev) => prev.filter((r) => r.relatedItemId !== proposal.itemId));
    setPendingAnswers((prev) =>
      prev.filter((x) => !(x.visitId === proposal.visitId && x.itemId === proposal.itemId)),
    );
    setAskAgainItemId((id) => (id === proposal.itemId ? null : id));
    setInstantTickFeedback((prev) => (prev?.itemId === proposal.itemId ? null : prev));
  }

  function askAgainForPendingAnswer(proposal: PendingAnswer) {
    setPendingAnswers((prev) =>
      prev.filter((x) => !(x.visitId === proposal.visitId && x.itemId === proposal.itemId)),
    );
    setAskAgainItemId(proposal.itemId);
    setInstantTickFeedback((prev) => (prev?.itemId === proposal.itemId ? null : prev));
  }

  function openPendingAnswerSource(proposal: PendingAnswer) {
    setSelectedItemId(proposal.itemId);
    setActiveCaptureId(null);
    setActiveEvidenceId(proposal.evidenceId);
    setMobileDrawerOpen(true);
  }
  const questionCard = getQuestionCardState(
    scopedItems,
    activeZone,
    askAgainItemId,
    awaitingConfirmationIdSet,
  );

  /** "Rückgängig" on the short confirmation line: the point goes back to its previous state. */
  function undoInstantTick() {
    const feedback = instantTickFeedback;
    setInstantTickFeedback(null);
    if (!feedback?.undo?.length || feedback.visitId !== activeAppointmentIdRef.current) return;
    const result = undoSpokenTicks(itemsRef.current, risksRef.current, feedback.undo);
    if (result.undoneItemIds.length === 0) return;
    itemsRef.current = result.items;
    setItems(result.items);
    setRisks(result.risks);
    const atMs = Date.now();
    for (const entry of feedback.undo) {
      if (!result.undoneItemIds.includes(entry.itemId)) continue;
      provisionalVoiceTicksRef.current.delete(entry.itemId);
      undoneVoiceTicksRef.current.set(entry.itemId, { atMs, value: entry.tickedValue });
    }
  }
  const nextQuestionHeadline = nextOpenQuestion ? questionCard.headline : questionCard.headline;
  const activeConsent = recordingConsents[activeAppointment.id];

  const activeSignedConsent = activeConsent?.signed ?? null;

  function handleQuestionCardRecordingToggle() {
    const tap = decideQuestionCardTap({
      isListening: voiceCopilot.isListening,
      recordingMode: activeConsent?.mode,
    });
    if (tap === 'flush_answer') {
      // Own notes: evaluate the answer now, the recording keeps running (`soloNotesTap.ts`).
      voiceCopilot.flushAnswerNow();
      return;
    }
    if (tap === 'stop') {
      voiceCopilot.stopListening();
      return;
    }
    const decision = decideRecordingStart(activeConsent, {
      soloChosenThisOpening: consentAskedForVisitId === activeAppointment.id,
    });
    if (decision === 'ask_consent') {
      setConsentSheetOpen(true);
      return;
    }
    void voiceCopilot.startListening();
  }

  /** Writes the consent of the active visit to state and to the ref the recording gate reads. */
  function storeActiveConsent(next: RecordingConsent) {
    const visitId = activeAppointment.id;
    const nextAll = { ...recordingConsentsRef.current, [visitId]: next };
    recordingConsentsRef.current = nextAll;
    setRecordingConsents(nextAll);
  }

  function handleConsentSigned(record: SignedConsentRecord) {
    storeActiveConsent(applySignedConsent(record));
    setConsentSheetOpen(false);
    setConsentAskedForVisitId(activeAppointment.id);
    if (!voiceCopilot.isListening) void voiceCopilot.startListening();
  }

  /**
   * Own notes only: no customer signature. Only the consultant's own voice is meant to be
   * recorded here; everything said counts as a consultant note, never as a customer statement
   * (`soloNotes` in the matcher, `recordingMode: 'solo_notes'` on the server).
   */
  function handleChooseSoloNotes() {
    storeActiveConsent(chooseSoloNotes(activeConsent));
    setConsentSheetOpen(false);
    setConsentAskedForVisitId(activeAppointment.id);
    if (!voiceCopilot.isListening) void voiceCopilot.startListening();
  }

  /** Stops at once, marks the consent withdrawn, deletes audio that was not processed yet. */
  function handleWithdrawConsent() {
    if (!activeConsent?.signed) return;
    storeActiveConsent(withdrawRecordingConsent(activeConsent));
    void voiceCopilot.stopAndDiscardPendingAudio();
  }

  /** Clears audio, transcript and voice evidence of this visit; manual values stay. */
  async function handleDeleteVoiceData() {
    const visitId = activeAppointment.id;
    const consent = recordingConsentsRef.current[visitId];
    await voiceCopilot.stopAndDiscardPendingAudio();
    await voiceCopilot.recording.deleteRecording({ silent: true });
    voiceCopilot.clearVisitTranscript(visitId);
    const cleared = clearVisitVoiceData(visitId, {
      items: itemsRef.current,
      evidenceMap: evidenceMapRef.current,
      voiceNotes: voiceNotesRef.current,
      pendingAnswers: pendingAnswersRef.current,
    });
    itemsRef.current = cleared.items;
    evidenceMapRef.current = cleared.evidenceMap;
    voiceNotesRef.current = cleared.voiceNotes;
    pendingAnswersRef.current = cleared.pendingAnswers;
    setItems(cleared.items);
    setEvidenceMap(cleared.evidenceMap);
    setVoiceNotes(cleared.voiceNotes);
    setPendingAnswers(cleared.pendingAnswers);
    if (consent && activeAppointmentIdRef.current === visitId) {
      storeActiveConsent(markVoiceDataDeleted(consent));
    }
  }

  const openCount = scopedItems.filter(needsAttention).length;
  const zoneScopedItems = useMemo(
    () =>
      activeZone === 'all' ? scopedItems : scopedItems.filter((item) => item.zoneId === activeZone),
    [scopedItems, activeZone],
  );
  const visibleOpenCount = useMemo(
    () => zoneScopedItems.filter((item) => item.status !== 'filled' || hasOpenRisk(item)).length,
    [zoneScopedItems, riskItemIds],
  );

  // Live open count per appointment (only for visits already loaded into visitStatesRef or active).
  const openCountByAppointmentId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const day of WEEK_DAYS) {
      for (const appt of day.appointments) {
        if (appt.id === activeAppointment.id && visitLoadedRef.current) {
          counts[appt.id] = getAppointmentOpenCount(items, activeScopes, risks);
          continue;
        }
        const saved = visitStatesRef.current[appt.id];
        if (saved) {
          const scopes = Array.from(new Set([...appt.scopes, ...saved.autoDetectedScopes]));
          counts[appt.id] = getAppointmentOpenCount(saved.items, scopes, saved.risks);
        }
      }
    }
    return counts;
  }, [items, risks, activeAppointment.id, activeScopes, visitStateVersion]);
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
        label: displayLabels.get(it.id) ?? getItemDisplayLabel(it),
        zoneLabel: zoneTitleById[it.zoneId] ?? 'Hausbesuch',
        status: it.status,
        hint: guide.hint,
        frameShape: guide.frameShape,
      };
    });
  }, [scopedItems, evidenceMap, displayLabels]);

  // Hot-water answer decides whether the camera asks for the tank ("Speicher") step.
  const hotWaterTank = useMemo(() => {
    const answer = items.find(
      (it) => /^hot[-_]water/.test(it.id) || /warmwasser.*erzeugt/i.test(it.label),
    );
    return answer && answer.status !== 'missing' ? hotWaterTankFromAnswer(answer.value) : null;
  }, [items]);

  const demoPhotoSlots = useMemo<DemoTargetPhotoSlot[]>(
    () =>
      cameraTargetSlots.map((slot) => ({
        id: slot.id,
        displayLabel: slot.label,
        requirement: inferCameraGuideForItem(slot).requirement,
        isOpen: slot.status !== 'filled',
      })),
    [cameraTargetSlots],
  );

  function openDemoPhotoPicker() {
    const target = pickTargetPhotoItemForDemo(scopedItems, selectedItem);
    if (!target) return;
    setSelectedItemId(target.id);
    setActiveCaptureId(null);
    setDemoPhotoSlotId(target.id);
    setDemoPhotoPickerOpen(true);
  }

  // The camera walks one area of the house at a time (Dach, Keller …): the area chosen in the
  // tabs, or the area of the point it was opened from. Test camera and tour use every point.
  const [cameraZone, setCameraZone] = useState<ZoneId | 'all'>('all');
  const cameraZoneByItemId = useMemo(
    () => new Map(scopedItems.map((it) => [it.id, it.zoneId] as const)),
    [scopedItems],
  );
  const slotsOfZone = (zone: ZoneId | 'all') =>
    zone === 'all'
      ? cameraTargetSlots
      : cameraTargetSlots.filter((s) => cameraZoneByItemId.get(s.id) === zone);
  const cameraSlotsInView = slotsOfZone(cameraZone);
  const activeZoneHasPhotoPoints = activeZone !== 'all' && slotsOfZone(activeZone).length > 0;

  function openGuidedCamera(preferredItemId?: string, zoneOverride?: ZoneId | 'all') {
    const zone: ZoneId | 'all' =
      zoneOverride ??
      (preferredItemId ? (cameraZoneByItemId.get(preferredItemId) ?? 'all') : activeZone);
    const slots = slotsOfZone(zone).length > 0 ? slotsOfZone(zone) : cameraTargetSlots;
    setCameraZone(slots === cameraTargetSlots ? 'all' : zone);
    const target =
      (preferredItemId && slots.find((s) => s.id === preferredItemId)?.id) ||
      slots.find((s) => s.status === 'missing')?.id ||
      slots.find((s) => s.id === selectedItem?.id)?.id ||
      slots[0]?.id;
    setCameraSlotId(target);
    setCameraTour(false);
    setCameraOpen(true);
  }

  // Testkamera: a test video or photo becomes the camera feed, the rest is the real camera path.
  function openTestCamera(feed: DemoCameraFeed) {
    const partOf = (slot: CameraTargetSlot) => inferCameraPartKind(slot);
    const target =
      cameraTargetSlots.find((s) => partOf(s) === feed.part) ??
      (feed.part === 'roof_tile' ? cameraTargetSlots.find((s) => partOf(s) === 'roof') : undefined);
    setTestCameraPickerOpen(false);
    setDemoCameraFeed(feed);
    openGuidedCamera(target?.id, 'all');
  }

  // Office test: test-case photos run through the viewfinder, each frame is checked live.
  function openLiveCheckTour() {
    if (isOffline) {
      notify('Testrundgang braucht Verbindung: bitte „Wieder online“ wählen');
      return;
    }
    if (!cameraTargetSlots.length) return;
    setCameraSlotId(
      cameraTargetSlots.find((s) => s.status !== 'filled')?.id ?? cameraTargetSlots[0].id,
    );
    setCameraZone('all');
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
  const pendingKeptCaptures = useMemo(
    () =>
      localCaptures.filter(
        (c) =>
          pendingUploadIdSet.has(c.id) &&
          c.report.status !== 'good' &&
          (c.keptAnyway || isKeptAnywayCapture(c)),
      ),
    [localCaptures, pendingUploadIdSet],
  );
  const pendingStagedCaptures = useMemo(
    () => [...pendingGoodCaptures, ...pendingKeptCaptures],
    [pendingGoodCaptures, pendingKeptCaptures],
  );
  const pendingMediaCount = pendingStagedCaptures.length + pendingVideos.length;
  const canAnalyzePending = canStartExplicitMediaAnalysis({
    isOffline,
    pipelineBusy,
    pendingGoodPhotoCount: pendingStagedCaptures.length,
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
    const nextCaptures = removePendingItemById(localCapturesRef.current, captureId);
    localCapturesRef.current = nextCaptures;
    setLocalCaptures(nextCaptures);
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
        remainingEvidenceIds.length === 0 &&
        (!it.humanEdited || it.shortValue === MANUAL_KEPT_PHOTO_SUBTITLE)
      ) {
        return {
          ...it,
          status: 'missing' as const,
          shortValue: 'Foto fehlt',
          value: [],
          evidenceIds: [],
          humanEdited: false,
          note: 'Aufnahme vor dem Upload entfernt · Pflichtfoto noch offen.',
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
   * and staged photos + transcript notes to `/api/analyze`. Nothing is uploaded
   * before the user clicks this button.
   */
  async function handleAnalyzePendingMedia() {
    if (pipelineBusy) return;
    if (isOffline) {
      notify('Offline · Upload und Auswertung starten erst wieder mit Verbindung');
      return;
    }
    const stagedCaptures = [...pendingStagedCaptures];
    const stagedVideos = [...pendingVideos];
    if (stagedCaptures.length === 0 && stagedVideos.length === 0) return;

    const reqAppointmentId = activeAppointmentIdRef.current;
    const reqLoadSeq = loadRequestSeqRef.current;
    const testCaseId = isDemoSourceLabel(dataSourceLabelRef.current)
      ? undefined
      : activeCaseIdRef.current;
    const fallbackTargetSlotId =
      stagedVideos[0]?.targetItemId || pickTargetPhotoItemForDemo(scopedItems, selectedItem)?.id;
    const request = analyzeGateRef.current.begin();

    setPipelineBusy(true);
    if (stagedVideos.length > 0) setVideoAnalyzing(true);

    const ingestedVideoIds = new Set<string>();
    const newVideoPhotos: InputPhoto[] = [];
    const newVideoTranscript: InputTranscriptSegment[] = [];
    const nextFrameUrls: Record<string, string> = { ...ingestedVideoUrlsRef.current };
    let nextFrameSeconds: Record<string, number> = { ...ingestedVideoFrameSecondsRef.current };
    const localUrlsByPhotoId: Record<string, string> = {};
    let totalVideoFrames = 0;
    let videoError: string | null = null;

    try {
      if (stagedVideos.length > 0) {
        notify(
          stagedVideos.length === 1
            ? `Video „${stagedVideos[0].name}“ wird ausgewertet (scharfe Standbilder + Spracherkennung) …`
            : `${stagedVideos.length} Videos werden ausgewertet (scharfe Standbilder + Spracherkennung) …`,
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
                nextFrameUrls[p.id] = dataUrl;
                localUrlsByPhotoId[p.id] = dataUrl;
              }
            }
            nextFrameSeconds = buildVideoFrameSecondsMap(ingested, nextFrameSeconds);
            newVideoPhotos.push(...ingested.photos);
            newVideoTranscript.push(...ingested.transcript);
          } catch (err) {
            videoError = err instanceof Error ? err.message : 'Video-Verarbeitung fehlgeschlagen';
            break;
          }
        }
      }

      if (activeAppointmentIdRef.current !== reqAppointmentId) return;

      const mergedVideoPhotos = [...ingestedVideoPhotosRef.current, ...newVideoPhotos];
      const mergedNotes = [...voiceNotesRef.current, ...newVideoTranscript];
      if (ingestedVideoIds.size > 0) {
        ingestedVideoPhotosRef.current = mergedVideoPhotos;
        ingestedVideoUrlsRef.current = nextFrameUrls;
        ingestedVideoFrameSecondsRef.current = nextFrameSeconds;
        voiceNotesRef.current = mergedNotes;
        setIngestedVideoPhotos(mergedVideoPhotos);
        setIngestedVideoUrls(nextFrameUrls);
        setIngestedVideoFrameSeconds(nextFrameSeconds);
        setVoiceNotes(mergedNotes);
        setPendingVideos((prev) => prev.filter((v) => !ingestedVideoIds.has(v.id)));
      }

      const existingVideoBase64Chars = mergedVideoPhotos.reduce(
        (sum, p) => sum + (p.base64Data?.length ?? 0),
        0,
      );
      const allSyncableCaptures = localCapturesRef.current.filter(
        (c) => c.report.status === 'good' || c.keptAnyway || isKeptAnywayCapture(c),
      );
      const batchCheck = validatePhotoBatchLimits(
        allSyncableCaptures.map((c) => ({ name: c.name, size: c.file.size })),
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
        allSyncableCaptures.length > 0
          ? await filesToInputPhotos(
              allSyncableCaptures.map((c) => c.file),
              {
                photoCount: mergedVideoPhotos.length,
                base64Chars: existingVideoBase64Chars,
              },
            )
          : [];
      localInputPhotos.forEach((photo, idx) => {
        const cap = allSyncableCaptures[idx];
        if (cap?.url) localUrlsByPhotoId[photo.id] = cap.url;
      });
      for (const p of mergedVideoPhotos) {
        const frameUrl = nextFrameUrls[p.id] ?? nextFrameUrls[p.fileName];
        if (!localUrlsByPhotoId[p.id] && frameUrl) {
          localUrlsByPhotoId[p.id] = frameUrl;
        }
      }

      const localUrlsByFileName: Record<string, string> = {
        ...nextFrameUrls,
        ...Object.fromEntries(localCapturesRef.current.map((c) => [c.name, c.url])),
      };
      const photosToAnalyze = [...localInputPhotos, ...mergedVideoPhotos];

      if (photosToAnalyze.length === 0 && mergedNotes.length === 0) {
        if (videoError) notify(`Video-Auswertung fehlgeschlagen: ${videoError}`);
        return;
      }

      const sourceLabel =
        ingestedVideoIds.size > 0
          ? `Video (${totalVideoFrames} Standbilder${newVideoTranscript.length ? ' + Ton' : ', ohne Sprache'})`
          : undefined;

      const mapped = await analyzeUploadedPayloadsForUi({
        photos: photosToAnalyze,
        localUrlsByPhotoId,
        localUrlsByFileName,
        videoFrameSeconds: nextFrameSeconds,
        transcriptNotes: mergedNotes,
        visitId: reqAppointmentId,
        testCaseId,
        currentItems: itemsRef.current,
        sourceLabel,
      });

      if (
        !request.isLatest() ||
        activeAppointmentIdRef.current !== reqAppointmentId ||
        loadRequestSeqRef.current !== reqLoadSeq
      ) {
        return;
      }

      const nextEvidenceMap = mergeServerEvidenceIntoLocalMap(
        evidenceMapRef.current,
        mapped.evidenceMap,
      );
      const aikidoProtected = mergeStudioItemsPreservingHumanEdits(itemsRef.current, mapped.items);
      const aikidoEditedById = new Map(
        aikidoProtected.filter((i) => i.humanEdited).map((i) => [i.id, i]),
      );

      let mergedItems = mergeSyncedChecklist(itemsRef.current, mapped.items).map((it) => {
        if (it.humanEdited) {
          const protectedItem = aikidoEditedById.get(it.id);
          if (!protectedItem) return it;
          return {
            ...protectedItem,
            itemType: protectedItem.itemType ?? it.itemType,
            evidenceIds: Array.from(new Set([...it.evidenceIds, ...protectedItem.evidenceIds])),
          };
        }
        const hasDemoLocalEv = it.evidenceIds.some((id) =>
          /^Demo\b/i.test(nextEvidenceMap[id]?.slotLabel ?? ''),
        );
        if (!hasDemoLocalEv) return it;
        const nextShort = it.shortValue.startsWith('Demo')
          ? it.shortValue
          : `Demo · ${it.shortValue}`;
        const nextNote =
          it.note && !it.note.startsWith('Demo')
            ? `Demo: ${it.note}`
            : it.note || 'Demo: Testfoto ausgewertet.';
        return { ...it, shortValue: nextShort, note: nextNote };
      });

      let firstMatchedVideoItem: { itemId: string; evidenceId: string } | null = null;
      for (const it of mergedItems) {
        const videoEvId = it.evidenceIds.find((id) =>
          /^Video\s+\d{2}:\d{2}/i.test(nextEvidenceMap[id]?.slotLabel ?? ''),
        );
        if (videoEvId) {
          firstMatchedVideoItem = { itemId: it.id, evidenceId: videoEvId };
          break;
        }
      }

      if (ingestedVideoIds.size > 0 && !firstMatchedVideoItem && mergedVideoPhotos.length > 0) {
        const fallbackPhoto = mergedVideoPhotos[mergedVideoPhotos.length - 1]!;
        const fallbackSec =
          nextFrameSeconds[fallbackPhoto.id] ?? nextFrameSeconds[fallbackPhoto.fileName] ?? 0;
        const fallbackUrl =
          nextFrameUrls[fallbackPhoto.id] ?? nextFrameUrls[fallbackPhoto.fileName];
        if (fallbackTargetSlotId && fallbackUrl) {
          const evId = `ev-video-${fallbackPhoto.id}`;
          nextEvidenceMap[evId] = {
            id: evId,
            type: 'photo',
            title: `${formatVideoTimestampLabel(fallbackSec)} · Standbild`,
            slotLabel: formatVideoTimestampLabel(fallbackSec),
            timestamp: formatVideoClock(fallbackSec),
            customImageUrl: fallbackUrl,
            boxLabel: 'Standbild aus Video · prüfen',
            boxTone: 'warn',
          };
          mergedItems = mergedItems.map((it) => {
            if (it.id !== fallbackTargetSlotId || it.humanEdited) return it;
            return {
              ...it,
              status: it.status === 'missing' ? ('needs_human' as const) : it.status,
              shortValue: it.status === 'missing' ? 'Video-Standbild prüfen' : it.shortValue,
              value: it.value.length > 0 ? it.value : ['Video-Standbild prüfen'],
              evidenceIds: [evId, ...it.evidenceIds.filter((id) => id !== evId)],
            };
          });
          firstMatchedVideoItem = { itemId: fallbackTargetSlotId, evidenceId: evId };
        }
      }

      itemsRef.current = mergedItems;
      evidenceMapRef.current = nextEvidenceMap;
      setItems(mergedItems);
      setEvidenceMap(nextEvidenceMap);
      if (ingestedVideoIds.size > 0 && firstMatchedVideoItem) {
        setSelectedItemId(firstMatchedVideoItem.itemId);
        setActiveEvidenceId(firstMatchedVideoItem.evidenceId);
        setActiveCaptureId(null);
      }

      setRisks((prev) => {
        const merged = [...mapped.risks];
        for (const r of prev) {
          if (!merged.some((m) => m.id === r.id || m.relatedItemId === r.relatedItemId)) {
            merged.push(r);
          }
        }
        return merged;
      });
      setDataSourceLabel((prev) => sourceLabelAfterSync(prev, mapped.sourceLabel));
      setBackendConnected(true);

      const analyzedCaptureIds = new Set(stagedCaptures.map((c) => c.id));
      setPendingUploadCaptureIds((prev) => prev.filter((id) => !analyzedCaptureIds.has(id)));
      if (activeCaptureId && analyzedCaptureIds.has(activeCaptureId)) {
        setActiveCaptureId(null);
      }

      if (videoError) {
        notify(`Teilweise ausgewertet · Video-Fehler: ${videoError}`);
      } else if (ingestedVideoIds.size > 0 && stagedCaptures.length > 0) {
        notify(
          `Auswertung fertig: ${stagedCaptures.length} Fotos + ${totalVideoFrames} Video-Standbilder ausgewertet`,
        );
      } else if (ingestedVideoIds.size > 0) {
        notify(
          `Video ausgewertet: ${totalVideoFrames} Standbilder${newVideoTranscript.length ? ` + ${newVideoTranscript.length} Sprachsegmente` : ''}`,
        );
      } else {
        notify(
          `${stagedCaptures.length === 1 ? 'Foto' : `${stagedCaptures.length} Fotos`} ausgewertet (${mapped.sourceLabel})`,
        );
      }
    } catch (e) {
      notify(`Auswertung fehlgeschlagen: ${(e as Error).message}`);
    } finally {
      setVideoAnalyzing(false);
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
    const presetLabel =
      CONNECTED_CASE_PRESETS.find((p) => p.id === caseId)?.shortLabel ??
      caseId.match(/^(TC-\d+)/i)?.[1]?.toUpperCase() ??
      'Testbesuch';
    setPipelineBusy(true);
    notify(`${presetLabel} wird ausgewertet …`);
    try {
      const mapped = await loadPipelineCaseForUi({ testCaseId: caseId });

      localCapturesRef.current = [];
      setLocalCaptures([]);
      setPendingUploadCaptureIds([]);
      setPendingVideos([]);
      ingestedVideoPhotosRef.current = [];
      ingestedVideoUrlsRef.current = {};
      ingestedVideoFrameSecondsRef.current = {};
      setIngestedVideoPhotos([]);
      setIngestedVideoUrls({});
      setIngestedVideoFrameSeconds({});
      voiceNotesRef.current = [];
      setVoiceNotes([]);
      setPendingSmsTicket(null);
      visitSessionRef.current = crypto.randomUUID().slice(0, 8);

      // A test visit replaces the checklist of the open appointment: it counts as loaded
      // (saved, not re-fetched) and spoken answers of the previous checklist are dropped.
      loadRequestSeqRef.current += 1;
      visitLoadedRef.current = true;
      setCaseLoading(false);
      setCaseLoadError(null);
      provisionalVoiceTicksRef.current.clear();
      undoneVoiceTicksRef.current.clear();
      lastSpokenTickRef.current = null;
      retractionSegmentsRef.current.clear();
      setInstantTickFeedback(null);
      setPendingAnswers((prev) => prev.filter((p) => p.visitId !== activeAppointment.id));
      setAskAgainItemId(null);

      itemsRef.current = mapped.items;
      evidenceMapRef.current = mapped.evidenceMap;
      setItems(mapped.items);
      setEvidenceMap(mapped.evidenceMap);
      setRisks(mapped.risks);
      setDataSourceLabel(mapped.sourceLabel);
      setTestCaseOverrides((prev) => ({ ...prev, [activeAppointment.id]: caseId }));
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

      visitStatesRef.current[activeAppointment.id] = {
        items: mapped.items,
        evidenceMap: mapped.evidenceMap,
        risks: mapped.risks,
        voiceNotes: [],
        localCaptures: [],
        autoDetectedScopes: [],
        dataSourceLabel: mapped.sourceLabel,
        selectedItemId: focus?.id ?? '',
        activeEvidenceId: focus?.evidenceIds[0] ?? '',
      };
      setVisitStateVersion((v) => v + 1);

      const count = (s: BrainstormChecklistItem['status']) =>
        mapped.items.filter((i) => i.status === s).length;
      notify(
        mapped.isSnapshot && isAccessCodeRequired()
          ? ACCESS_CODE_REQUIRED_MESSAGE
          : `${presetLabel}: ${count('filled')} belegt, ${count('conflict')} Widerspruch, ${mapped.risks.length} Risiken`,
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
      {
        // Clear answer (ticks off at once) next to a guess (only a proposal, waits for OK).
        sec: 64,
        text: 'Nein, das Haus steht nicht unter Denkmalschutz. Warmwasser macht ich glaube ein Durchlauferhitzer.',
      },
    ];

    try {
      for (let i = 0; i < sampleTurns.length; i++) {
        const step = sampleTurns[i];
        try {
          await voiceCopilot.injectSimulatedUtterance(step.text, step.sec);
        } catch {
          notify('Server nicht erreichbar · Live-Auswertung nicht möglich');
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
    setTestCaseOverrides((prev) => {
      if (!(appointment.id in prev)) return prev;
      const { [appointment.id]: _dropped, ...rest } = prev;
      return rest;
    });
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
    voiceNotesRef.current = [];
    localCapturesRef.current = [];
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
      sourceLabel: DEMO_SOURCE_LABEL,
    });
    notify('Lokaler Beispielfall geladen (Demo, keine echte Analyse)');
  }

  function openAppointment(appointment: FieldAppointment) {
    voiceCopilot.stopListening();
    setConsentAskedForVisitId(null);
    if (screenView === 'visit') {
      saveCurrentAppointmentSnapshot();
    }

    if (appointment.id !== activeAppointmentIdRef.current) {
      // Video frames belong to the visit they were recorded in.
      ingestedVideoPhotosRef.current = [];
      ingestedVideoUrlsRef.current = {};
      ingestedVideoFrameSecondsRef.current = {};
      setIngestedVideoPhotos([]);
      setIngestedVideoUrls({});
      setIngestedVideoFrameSeconds({});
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
      restored.items = withConversationQuestions(restored.items);
      itemsRef.current = restored.items;
      evidenceMapRef.current = restored.evidenceMap;
      voiceNotesRef.current = restored.voiceNotes;
      localCapturesRef.current = restored.localCaptures;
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

  async function handleFiles(
    files: FileList | File[] | null,
    targetSlotId?: string,
    options?: { keepAnyway?: boolean; recognizedComponent?: string },
  ) {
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
            ? `Video „${videos[0].name}“ lokal vorgemerkt (0 KB Upload) · Auswertung startet erst über „Analysieren“`
            : `${videos.length} Videos lokal vorgemerkt (0 KB Upload) · Auswertung startet erst über „Analysieren“`,
        );
        return;
      }
    }

    if (images.length > 0) {
      const existingSyncableCaptures = localCapturesRef.current.filter(
        (c) => c.report.status === 'good' || c.keptAnyway || isKeptAnywayCapture(c),
      );
      const existingVideoBase64Chars = ingestedVideoPhotosRef.current.reduce(
        (sum, p) => sum + (p.base64Data?.length ?? 0),
        0,
      );
      const batchCheck = validatePhotoBatchLimits(
        [
          ...existingSyncableCaptures.map((c) => ({ name: c.name, size: c.file.size })),
          ...images.map((f) => ({ name: f.name, size: f.size })),
        ],
        {
          photoCount: ingestedVideoPhotosRef.current.length,
          base64Chars: existingVideoBase64Chars,
        },
      );
      if (!batchCheck.ok) {
        notify(batchCheck.error);
        return;
      }
    }

    const next: LocalCaptureItem[] = [];
    for (const rawFile of images) {
      const keptAnyway = isKeptAnywayCapture(rawFile, options);
      const f = keptAnyway ? markFileAsKeptAnyway(rawFile) : rawFile;
      // The general check measures the whole picture; the second one catches a smeared middle
      // in front of a sharp background (photo taken while moving).
      const report = await addCenterSharpnessCheck(f, await analyzeImageBlob(f));
      next.push({
        id: crypto.randomUUID(),
        name: f.name,
        file: f,
        url: URL.createObjectURL(f),
        targetItemId: targetSlotId,
        keptAnyway,
        report,
      });
    }
    if (!next.length) return;
    const mergedCaptures = [...next, ...localCapturesRef.current];
    localCapturesRef.current = mergedCaptures;
    setLocalCaptures(mergedCaptures);

    const uploadableNext = next.filter((c) => c.report.status === 'good' || c.keptAnyway);
    if (uploadableNext.length > 0) {
      setPendingUploadCaptureIds((prev) => [...uploadableNext.map((c) => c.id), ...prev]);
    }

    const first = next[0];
    const keepAnyway = Boolean(first.keptAnyway);
    if (!keepAnyway && first.report.status === 'warn') {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      return;
    }

    // Link accepted or consciously kept capture locally to the targeted checklist item (0 KB upload until „Analysieren“).
    const linkedItemId =
      first.targetItemId ||
      pickTargetPhotoItemForDemo(scopedItems, selectedItem)?.id ||
      selectedItem?.id;
    if (linkedItemId) {
      const targetItem = itemsRef.current.find((it) => it.id === linkedItemId);
      const isDemoImage = isDemoPhotoFileName(first.name);
      const assigned = applyLocalPhotoCaptureToState({
        items: itemsRef.current,
        captureId: first.id,
        fileName: first.name,
        url: first.url,
        report: first.report,
        linkedItemId,
        isStrictPhotoSlot: isStrictPhotoOnlySlot,
        keepAnyway,
        recognizedComponent: options?.recognizedComponent,
      });
      const nextEvidenceMap = {
        ...evidenceMapRef.current,
        [assigned.evidenceId]: assigned.evidence,
      };
      evidenceMapRef.current = nextEvidenceMap;
      itemsRef.current = assigned.items;
      setEvidenceMap(nextEvidenceMap);
      setItems(assigned.items);
      if (!keepAnyway) {
        setRisks((prev) =>
          prev.filter((r) => !(r.id === 'risk-blurry-photo' && r.relatedItemId === linkedItemId)),
        );
      }
      setSelectedItemId(linkedItemId);
      setActiveEvidenceId(assigned.evidenceId);
      setActiveCaptureId(null);
      notify(
        videos.length > 0
          ? `${uploadableNext.length} Foto(s) und ${videos.length} Video(s) lokal vorgemerkt (0 KB Upload) · auf „Analysieren“ tippen zum Auswerten`
          : `${isDemoImage ? 'Demo-Testbild' : uploadableNext.length > 1 ? `${uploadableNext.length} Fotos` : 'Foto'} für „${targetItem ? getItemDisplayLabel(targetItem) : 'Punkt'}“ lokal vorgemerkt (0 KB Upload) · auf „Analysieren“ tippen zum Auswerten`,
      );
    } else {
      setActiveCaptureId(first.id);
      setMobileDrawerOpen(true);
      notify(
        `${uploadableNext.length > 1 ? `${uploadableNext.length} Aufnahmen` : 'Aufnahme'} lokal geprüft (0 KB Upload) · auf „Analysieren“ tippen zum Auswerten`,
      );
    }
  }

  async function testOfflinePreset(preset: SamplePhotoPreset) {
    const file = await createSampleTestPhoto(preset);
    await handleFiles([file], selectedItem?.id);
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
  }

  /** The only way a signature gets filled: real human strokes from the SignaturePad. */
  function saveHandSignature(item: BrainstormChecklistItem, result: SignaturePadResult) {
    const updated = applyHandSignature(item, result);
    if (!updated) return;
    const nextItems = itemsRef.current.map((x) => (x.id === updated.id ? updated : x));
    itemsRef.current = nextItems;
    setItems(nextItems);
    setPendingAnswers((prev) =>
      removePendingAnswersForItem(prev, activeAppointment.id, updated.id),
    );
    setResigningItemId(null);
    // Signed means done: close the sheet on the phone and move on to the next open point.
    setMobileDrawerOpen(false);
    const nextOpen = nextItems.find(
      (it) =>
        it.id !== updated.id &&
        it.scopes.some((sc) => activeScopes.includes(sc)) &&
        needsAttention(it),
    );
    if (nextOpen) openItem(nextOpen, false);
  }
  function applyManualItemUpdate(updated: BrainstormChecklistItem) {
    const nextItems = itemsRef.current.map((item) => (item.id === updated.id ? updated : item));
    itemsRef.current = nextItems;
    setItems(nextItems);
    setPendingAnswers((prev) =>
      removePendingAnswersForItem(prev, activeAppointment.id, updated.id),
    );
    setAskAgainItemId((id) => (id === updated.id ? null : id));
    setInstantTickFeedback((prev) => (prev?.itemId === updated.id ? null : prev));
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
            `Anfrage für „${getItemDisplayLabel(item)}“ vorgemerkt (Demo ohne echte SMS)`
          : `SMS-Anfrage für „${getItemDisplayLabel(item)}“ gesendet (${data.targetMasked ?? 'Kunde'})`,
      );
    } catch {
      notify(
        `SMS-Anfrage für „${getItemDisplayLabel(item)}“ nicht gesendet: Server nicht erreichbar`,
      );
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
      notify(`Prüflauf abgeschlossen (${report.cases.length} Testfälle)`);
    } catch {
      notify('Server nicht erreichbar · zeige Beispielvorschau (Demo)');
    } finally {
      setEvalRunning(false);
    }
  }

  function simulateSmsFill(item: BrainstormChecklistItem) {
    // There is no customer upload page yet, so no real photo arrives here. In the local example
    // visit the drawn sample scene stands in. On a real / test visit the step is shown as what
    // it is, a simulation: no sample picture as "customer photo", no invented value.
    const isExampleVisit = isDemoSourceLabel(dataSourceLabel);
    if (!isExampleVisit) {
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                status: 'needs_human',
                shortValue: 'Demo: Kundenfoto simuliert',
                value: [],
                note: 'Demo: Code bestätigt, kein echtes Kundenfoto.',
              }
            : x,
        ),
      );
      notify(`Demo: Rückweg für „${getItemDisplayLabel(item)}“ simuliert (kein echtes Kundenfoto)`);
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
    notify(
      `Demo: nachgereichtes Kundenfoto für „${getItemDisplayLabel(item)}“ übernommen (Beispielfall)`,
    );
  }

  const conflictSources = selectedItem
    ? resolveConflictSources(selectedItem, evidenceMap)
    : undefined;
  // Any open point without a photo shows its example in the top stage, in place of the
  // empty camera placeholder. The example never sits inside the card below.
  const selectedExamplePhotoKey =
    selectedItem && !isSignatureItem(selectedItem)
      ? shouldShowExamplePhoto(selectedItem, evidenceMap)
      : null;
  const hasSelectedPhotoEvidence = Boolean(
    selectedItem?.evidenceIds.some((id) => evidenceMap[id]?.type === 'photo'),
  );
  const canShootSelectedPhoto = Boolean(
    selectedItem &&
    !isSignatureItem(selectedItem) &&
    isPhotoChecklistItem(selectedItem) &&
    (selectedItem.status === 'missing' ||
      selectedItem.shortValue === MANUAL_KEPT_PHOTO_SUBTITLE ||
      (selectedItem.status === 'needs_human' &&
        !selectedItem.humanEdited &&
        (selectedExamplePhotoKey !== null || isStrictPhotoOnlySlot(selectedItem)))),
  );
  // Camera on the photo stage: the selected photo slot itself, or (for a value read from a
  // photo, e.g. tile type) the photo slot that holds the same picture.
  const retakeSlotId = (() => {
    if (!selectedItem || isSignatureItem(selectedItem)) return null;
    if (cameraTargetSlots.some((slot) => slot.id === selectedItem.id)) return selectedItem.id;
    const photoUrl = activeEvidence?.type === 'photo' ? activeEvidence.customImageUrl : undefined;
    if (!photoUrl) return null;
    const holder = cameraTargetSlots.find((slot) =>
      scopedItems
        .find((it) => it.id === slot.id)
        ?.evidenceIds.some((id) => evidenceMap[id]?.customImageUrl === photoUrl),
    );
    return holder?.id ?? null;
  })();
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

  useActiveRowInView(
    deviceLayout.layout !== null && screenView === 'visit',
    `${selectedItem?.id}:${mobileDrawerOpen}:${deviceLayout.layout}`,
  );

  const justCompletedVisitRef = useRef(false);

  function completeCurrentVisit() {
    voiceCopilot.stopListening();
    saveCurrentAppointmentSnapshot();
    setCompletedAppointmentIds((prev) =>
      prev.includes(activeAppointment.id) ? prev : [...prev, activeAppointment.id],
    );
    setMobileDrawerOpen(false);
    justCompletedVisitRef.current = true;
    notify(`Hausbesuch „${activeAppointment.customerName}“ abgeschlossen`);
  }

  function handleFinishVisitClick() {
    justCompletedVisitRef.current = false;
    setFinishWarningOpen(true);
    const hasPendingAudio = itemsRef.current.some((i) => i.pendingAudioEvidenceState === 'pending');
    if (hasPendingAudio || voiceCopilot.queuedOfflineCount > 0) {
      void reconcileVoiceEvidenceBeforeFinish();
    }
  }

  if (!visitPersistence.ready) {
    return (
      <div
        className={`ap-app ap-${variant}`}
        data-device={deviceView}
        data-design="a"
        data-native={studioMode ? undefined : ''}
        data-studio={studioMode ? '' : undefined}
        aria-busy="true"
      />
    );
  }

  return (
    <div
      className={`ap-app ap-${variant}`}
      data-device={deviceView}
      data-design="a"
      data-native={studioMode ? undefined : ''}
      data-studio={studioMode ? '' : undefined}
      data-layout={deviceLayout.layout ?? undefined}
      data-framed={deviceLayout.framed ? '' : undefined}
      data-orientation={deviceLayout.orientation ?? undefined}
      data-screen={screenView}
    >
      {/* Studio / Devtools Switcher Bar (hidden in default product mode; enabled via ?studio=1 or ?devtools=1) */}
      {studioMode && (
        <div className="ap-design-toolbar" role="region" aria-label="Ansicht und Farbmodus">
          <div className="ap-toolbar-brand">
            <span>APHAN</span>
            <span className="ap-toolbar-badge">
              {screenView === 'visit' && dataSourceLabel ? dataSourceLabel : homeBadgeLabel}
            </span>
          </div>

          <div className="ap-toolbar-center">
            {!isRealPhone && (
              <div
                className="ap-segmented ap-device-switch"
                role="group"
                aria-label="Geräteansicht"
              >
                <button
                  type="button"
                  aria-pressed={deviceView === 'handy'}
                  onClick={() => {
                    setManualDeviceView('handy');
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
                    setManualDeviceView('tablet');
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
                    setManualDeviceView('pc');
                    setMobileDrawerOpen(false);
                  }}
                >
                  <Monitor size={14} />
                  <span>PC</span>
                </button>
              </div>
            )}
            {deviceLayout.canSwitchOrientation && (
              <div className="ap-segmented ap-orient-switch" role="group" aria-label="Ausrichtung">
                <button
                  type="button"
                  data-orient-btn="landscape"
                  aria-pressed={deviceLayout.orientation === 'landscape'}
                  onClick={() => deviceLayout.setOrientation('landscape')}
                >
                  <RectangleHorizontal size={14} />
                  <span>Quer</span>
                </button>
                <button
                  type="button"
                  data-orient-btn="portrait"
                  aria-pressed={deviceLayout.orientation === 'portrait'}
                  onClick={() => deviceLayout.setOrientation('portrait')}
                >
                  <RectangleVertical size={14} />
                  <span>Hoch</span>
                </button>
              </div>
            )}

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
                  <span className="ap-demo-menu-label">Foto &amp; lokaler Qualitätscheck</span>
                  <button type="button" onClick={openDemoPhotoPicker}>
                    Demo-Foto für diesen Punkt
                  </button>
                  <button type="button" onClick={() => setTestCameraPickerOpen(true)}>
                    Testkamera
                  </button>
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
                    Live-Check Testrundgang (Demo)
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
          </div>

          <div className="ap-toolbar-right">
            {screenView === 'visit' && (
              <div
                className="ap-segmented"
                role="group"
                aria-label="Verbindung simulieren (Demo)"
                title="Simuliert nur die Verbindung, das echte Netz bleibt unverändert"
              >
                <button
                  type="button"
                  aria-pressed={!isOffline}
                  disabled={!online}
                  onClick={() => setSimulatedOffline(false)}
                >
                  <Wifi size={14} />
                  <span>Online</span>
                </button>
                <button
                  type="button"
                  aria-pressed={isOffline}
                  onClick={() => setSimulatedOffline(true)}
                >
                  <WifiOff size={14} />
                  <span>Offline</span>
                </button>
              </div>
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
      )}

      <div className="ap-container">
        {/* ================= LEFT COLUMN: Appointments Home OR Field Capture & Checklist ================= */}
        <section
          className="ap-left-pane"
          aria-label={screenView === 'appointments' ? 'Heutige Termine' : 'Hausbesuch'}
        >
          {screenView === 'appointments' ? (
            <AppointmentsHome
              openCountByAppointmentId={openCountByAppointmentId}
              completedAppointmentIds={completedAppointmentIds}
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

                {/* Large title: customer name only — address & visit type live in the Termine list */}
                <div className="ap-visit-title">
                  <h1>{activeAppointment.customerName}</h1>
                  {(() => {
                    // Design hook: one element for the progress of the whole visit (hidden in the
                    // current design, styled per direction in designDirections.css).
                    if (caseLoading || scopedItems.length === 0) return null;
                    const done = scopedItems.filter(
                      (i) =>
                        !needsAttention(i) && !visitPendingAnswers.some((p) => p.itemId === i.id),
                    ).length;
                    return (
                      <button
                        type="button"
                        className={`dd-visit-progress ${done === scopedItems.length ? 'is-complete' : ''}`}
                        aria-label={`Hausbesuch abschließen (${done} von ${scopedItems.length} erledigt)`}
                        onClick={handleFinishVisitClick}
                        style={{ '--dd-progress': done / scopedItems.length } as CSSProperties}
                      >
                        <span className="dd-visit-progress-count" aria-hidden="true">
                          {done}
                          <span>/{scopedItems.length}</span>
                        </span>
                        <Check
                          className="dd-visit-progress-done"
                          size={18}
                          strokeWidth={2.6}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })()}
                </div>

                {/* Hero Card: Tap directly to start/stop continuous live conversation & waveform */}
                <div
                  className={`ap-question-card ${cardIsLive ? 'is-recording' : ''} ${isOffline ? 'is-offline' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={voiceCopilot.isListening}
                  aria-label={
                    voiceCopilot.isListening
                      ? activeConsent?.mode === 'solo_notes'
                        ? 'Antwort jetzt auswerten (Nur eigene Notizen)'
                        : `Sprachaufnahme beenden (${formatActiveConsentMode(activeConsent?.mode)})`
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
                          {/* Minimal: dot, what the card asks, running time. No consent or how-to text. */}
                          <span>
                            {currentProposal ? 'Antwort erkannt' : questionCard.eyebrow} ·{' '}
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
                      <div className="ap-question-top-actions">
                        {canPreCheckQuestion(askAgainQuestion) && (
                          <NextQuestionCheckButton
                            onCheck={() => handleMarkQuestionPendingEvidence(askAgainQuestion.id)}
                          />
                        )}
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
                      </div>
                    ) : (
                      <div className="ap-question-top-actions">
                        {/* No how-to text on the card: the red dot shows recording, a tap stops it. */}
                        {questionCard.kind === 'question' &&
                          questionCard.item &&
                          !caseLoading &&
                          canPreCheckQuestion(questionCard.item) && (
                            <NextQuestionCheckButton
                              onCheck={() =>
                                handleMarkQuestionPendingEvidence(questionCard.item!.id)
                              }
                            />
                          )}
                      </div>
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

                      {voiceCopilot.isListening && voiceCopilot.interimPreview ? (
                        <p className="ap-live-rolling-preview" aria-live="polite">
                          „{voiceCopilot.interimPreview}“
                        </p>
                      ) : null}

                      {instantTickFeedback &&
                      instantTickFeedback.visitId === activeAppointment.id ? (
                        <div
                          className={`ap-instant-match-row ${instantTickFeedback.kind === 'proposal' || instantTickFeedback.kind === 'implausible' ? 'is-proposal' : ''} ${instantTickFeedback.kind === 'implausible' ? 'is-implausible' : ''}`}
                          role="status"
                        >
                          <button
                            type="button"
                            className="ap-instant-match-pill"
                            aria-label={
                              instantTickFeedback.kind === 'implausible'
                                ? `Unplausibel, noch mal nachfragen: ${instantTickFeedback.reason ?? instantTickFeedback.text}. Details öffnen`
                                : instantTickFeedback.kind === 'proposal'
                                  ? `Vorschlag, wartet auf OK: ${instantTickFeedback.text}. Details öffnen`
                                  : (instantTickFeedback.count ?? 1) > 1
                                    ? `${instantTickFeedback.count} Antworten erkannt. Details öffnen`
                                    : `Beantwortet: ${instantTickFeedback.text}. Beleg bei ${instantTickFeedback.timestamp} öffnen`
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedItemId(instantTickFeedback.itemId);
                              setActiveCaptureId(null);
                              setActiveEvidenceId(instantTickFeedback.evidenceId);
                              if (deviceView === 'handy') setMobileDrawerOpen(true);
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            {instantTickFeedback.kind === 'implausible' ? (
                              <span className="ap-bang" aria-hidden="true">
                                !
                              </span>
                            ) : instantTickFeedback.kind === 'proposal' ? null : (
                              <Check size={13} strokeWidth={2.6} aria-hidden="true" />
                            )}
                            <span>
                              {instantTickFeedback.kind === 'implausible'
                                ? (instantTickFeedback.reason ??
                                  `${instantTickFeedback.text} · nachfragen`)
                                : instantTickFeedback.kind === 'proposal'
                                  ? `Vorschlag · ${instantTickFeedback.text}`
                                  : (instantTickFeedback.count ?? 1) > 1
                                    ? `${instantTickFeedback.count} Antworten erkannt`
                                    : instantTickFeedback.text}
                            </span>
                          </button>
                          {instantTickFeedback.kind === 'ticked' &&
                          instantTickFeedback.undo?.length ? (
                            <button
                              type="button"
                              className="ap-instant-match-undo"
                              onClick={(e) => {
                                e.stopPropagation();
                                undoInstantTick();
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              Rückgängig
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  )}

                  <TranscriptHistory
                    key={activeAppointment.id}
                    entries={voiceCopilot.transcriptHistory}
                    offlineQueued={isOffline ? voiceCopilot.queuedOfflineCount : 0}
                    consentLabel={
                      activeSignedConsent ? formatConsentEntryLabel(activeSignedConsent) : null
                    }
                    consentWithdrawn={Boolean(activeSignedConsent?.withdrawnAt)}
                    onOpenConsent={() => setConsentRecordOpen(true)}
                  />
                </div>
                <RecordingConsentSheet
                  open={consentSheetOpen}
                  customerName={activeAppointment.customerName}
                  onConsent={handleConsentSigned}
                  onDecline={() => setConsentSheetOpen(false)}
                  onSoloNotes={handleChooseSoloNotes}
                />
                <ConsentRecordSheet
                  open={consentRecordOpen}
                  record={activeSignedConsent}
                  onClose={() => setConsentRecordOpen(false)}
                  onWithdraw={handleWithdrawConsent}
                  onDeleteVoiceData={() => void handleDeleteVoiceData()}
                />

                {/* Zone Cards (Dach, Keller, Wohnraum, Außen — gefiltert nach Termin-Umfang) */}
                <div className="ap-zones" role="tablist" aria-label="Bereiche im Haus">
                  {scopedZones.map((zone) => {
                    const zItems = scopedItems.filter((i) => i.zoneId === zone.id);
                    const zDone = zItems.filter(
                      (i) =>
                        !needsAttention(i) && !visitPendingAnswers.some((p) => p.itemId === i.id),
                    ).length;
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
                        style={{ '--dd-zone-weight': Math.max(1, zItems.length) } as CSSProperties}
                        onClick={() =>
                          setActiveZone((prev) => (prev === zone.id ? 'all' : zone.id))
                        }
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
                      aria-pressed={listFilter === 'all' && activeZone === 'all'}
                      onClick={() => {
                        setActiveZone('all');
                        setListFilter('all');
                      }}
                    >
                      Alle
                    </button>
                    <button
                      type="button"
                      aria-pressed={listFilter === 'open'}
                      onClick={() => setListFilter('open')}
                    >
                      Offen <span className="ap-tab-count">{visibleOpenCount}</span>
                    </button>
                  </div>
                </div>

                {/* Kamera only inside one area (Dach, Keller …); staged media stays visible
                    until explicitly analysed or removed. */}
                {(activeZoneHasPhotoPoints || pendingMediaCount > 0) && (
                  <div className="ap-sticky-camera-bar">
                    {activeZoneHasPhotoPoints && (
                      <button
                        type="button"
                        className="ap-camera-cta"
                        onClick={() => openGuidedCamera(undefined, activeZone)}
                      >
                        <Camera size={20} strokeWidth={1.9} />
                        <span>Kamera</span>
                      </button>
                    )}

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
                          {pendingStagedCaptures.map((cap) => (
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
                )}

                <div className="ap-list">
                  {videoAnalyzing && !caseLoading && !caseLoadError && (
                    <div className="ap-video-eval-row" role="status" aria-live="polite">
                      <span className="ap-video-eval-dot" aria-hidden="true" />
                      <span>{VIDEO_ANALYZING_SUBTITLE}</span>
                    </div>
                  )}
                  {caseLoading ? (
                    <VisitLoadingState caseLabel={activeAppointment.customerName} />
                  ) : caseLoadError ? (
                    <VisitErrorState
                      message={caseLoadError}
                      onRetry={() => void loadCaseForAppointment(activeAppointment)}
                      onLoadDemoFallback={() => loadExplicitDemoFallback(activeAppointment)}
                    />
                  ) : visibleItems.length === 0 ? (
                    <div className="ap-list-empty">
                      <strong>Keine offenen Punkte in diesem Bereich</strong>
                      <span>Alle Prüfpunkte dieser Auswahl sind bereits geklärt.</span>
                      <button
                        type="button"
                        className="ap-light-action"
                        onClick={() => {
                          setActiveZone('all');
                          setListFilter('all');
                        }}
                      >
                        Alle Punkte zeigen
                      </button>
                    </div>
                  ) : (
                    visibleItems.map((item) => {
                      const ev = item.evidenceIds[0] ? evidenceMap[item.evidenceIds[0]] : undefined;
                      const risk = risks.find((r) => r.relatedItemId === item.id);
                      const isCurrent = selectedItem?.id === item.id && !activeCaptureId;

                      const pendingAnswer = visitPendingAnswers.find((x) => x.itemId === item.id);
                      const implausiblePending =
                        pendingAnswer?.holdReason === 'implausible' && item.status !== 'filled';
                      const subtitle = getChecklistRowSubtitle(item, risk, pendingAnswer, {
                        videoAnalyzing,
                      });
                      const riskOpen = hasOpenRisk(item);

                      return (
                        <button
                          type="button"
                          key={item.id}
                          className={`ap-row ${isCurrent ? 'active' : ''}`}
                          onClick={() => openItem(item, true)}
                        >
                          {/* "!" only for real problems (including implausible spoken answers).
                              A proven answer with an open cost risk keeps its check and euro mark. */}
                          <span
                            className={`ap-check ${
                              riskOpen && item.status === 'filled'
                                ? 'filled has-cost'
                                : implausiblePending
                                  ? 'needs_human'
                                  : item.status !== 'filled' &&
                                      item.pendingAudioEvidenceState === 'pending'
                                    ? 'pending_evidence'
                                    : item.status !== 'filled' &&
                                        item.pendingAudioEvidenceState === 'missing_in_audio'
                                      ? 'needs_human'
                                      : item.status
                            }`}
                            aria-hidden="true"
                          >
                            {item.status === 'filled' ? (
                              <>
                                <Check size={15} strokeWidth={2.5} />
                                {riskOpen && (
                                  <span className="ap-check-cost" aria-hidden="true">
                                    €
                                  </span>
                                )}
                              </>
                            ) : implausiblePending ? (
                              <span className="ap-bang">!</span>
                            ) : item.pendingAudioEvidenceState === 'pending' ? (
                              <Check size={13} strokeWidth={2.3} />
                            ) : item.status === 'conflict' ||
                              item.status === 'needs_human' ||
                              item.pendingAudioEvidenceState === 'missing_in_audio' ? (
                              <span className="ap-bang">!</span>
                            ) : null}
                          </span>

                          <span className="ap-row-copy">
                            <span className="ap-row-title">{labelFor(item)}</span>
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
          aria-label={screenView === 'appointments' ? 'Terminvorschau' : 'Belegansicht'}
          inert={
            (deviceView === 'handy' || deviceLayout.layout === 'portrait') && !mobileDrawerOpen
              ? true
              : undefined
          }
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
                  boxLabel={
                    isDemoPhotoFileName(activeCapture.name)
                      ? 'Demo-Testbild · Lokale Prüfung'
                      : 'Aufnahme · Lokale Prüfung'
                  }
                  slotLabel={isDemoPhotoFileName(activeCapture.name) ? 'Demo · Prüfung' : undefined}
                  evidenceKey={activeCapture.id}
                />
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {activeCapture.report.status === 'warn'
                        ? 'Lokale Bildprüfung · Warnung'
                        : 'Lokale Bildprüfung · In Ordnung'}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {isDemoPhotoFileName(activeCapture.name) && (
                        <span className="ap-demo-tag">Demo</span>
                      )}
                      <button
                        type="button"
                        className="ap-text-btn"
                        onClick={() => setActiveCaptureId(null)}
                      >
                        Zurück
                      </button>
                    </div>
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
                    {activeCapture.report.status === 'warn' && !activeCapture.keptAnyway ? (
                      <button
                        type="button"
                        className="ap-dark-action"
                        onClick={() => openGuidedCamera(activeCapture.targetItemId)}
                      >
                        <Camera size={16} />
                        <span>Foto neu aufnehmen</span>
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
                {/* Signatures need no stage: the signing field lives in the card below. */}
                {isSignatureItem(selectedItem) ? null : activeEvidence?.type === 'photo' ? (
                  <ZoomablePhotoStage
                    kind={activeEvidence.illustrationKind}
                    customImageUrl={activeEvidence.customImageUrl}
                    box2d={activeEvidence.box_2d}
                    boxLabel={activeEvidence.boxLabel}
                    slotLabel={activeEvidence.slotLabel}
                    evidenceKey={activeEvidence.id}
                    onRetake={retakeSlotId ? () => openGuidedCamera(retakeSlotId) : undefined}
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
                ) : selectedExamplePhotoKey ? (
                  <ExamplePhotoStage item={selectedItem} exampleKey={selectedExamplePhotoKey} />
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

                {/* Source Switcher Pills (multiple sources, or video still timestamp pill) */}
                {(() => {
                  if (isSignatureItem(selectedItem)) return null;
                  const visibleEvIds = deduplicateVisibleEvidenceIds(
                    selectedItem.evidenceIds,
                    evidenceMap,
                  );
                  const hasVideoPill = visibleEvIds.some((id) =>
                    /^Video\s+\d{2}:\d{2}/i.test(evidenceMap[id]?.slotLabel ?? ''),
                  );
                  if (visibleEvIds.length <= 1 && !hasVideoPill) return null;
                  return (
                    <div className="ap-source-pills">
                      {visibleEvIds.map((id) => {
                        const ev = evidenceMap[id];
                        if (!ev) return null;
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={activeEvidence?.id === id}
                            title={formatEvidencePillLabel(ev)}
                            onClick={() => setActiveEvidenceId(id)}
                          >
                            {(() => {
                              const label = formatEvidencePillLabel(ev);
                              const cut = label.indexOf(' · ');
                              return cut > 0 ? (
                                <>
                                  <span className="dd-pill-head">{label.slice(0, cut)}</span>
                                  <span className="dd-pill-tail">{label.slice(cut)}</span>
                                </>
                              ) : (
                                label
                              );
                            })()}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}

                {/* Detail & Decision Card */}
                <div className="ap-detail-card">
                  <div className="ap-detail-meta">
                    <span className="ap-eyebrow">
                      {selectedItem.status === 'filled' &&
                      hasOpenRisk(selectedItem) &&
                      !selectedPendingAnswer
                        ? 'Belegt · Kostenrisiko offen'
                        : getDetailStatusEyebrow(
                            selectedItem,
                            Boolean(selectedPendingAnswer),
                            selectedPendingAnswer?.holdReason,
                          )}
                    </span>
                    {/* Only the short demo marker: technical source labels stay out of the card. */}
                    {!isSignatureItem(selectedItem) &&
                      (isDemoSourceLabel(dataSourceLabel) ||
                        dataSourceLabel.startsWith('Demo') ||
                        /^Demo\b/i.test(activeEvidence?.slotLabel ?? '') ||
                        selectedItem.note.startsWith('Demo:')) && (
                        <span className="ap-demo-tag">Demo</span>
                      )}
                  </div>

                  <h3>{labelFor(selectedItem)}</h3>
                  {selectedPendingAnswer && (
                    <PendingAnswerNotice
                      proposal={selectedPendingAnswer}
                      onConfirm={() => confirmPendingAnswer(selectedPendingAnswer)}
                      onAskAgain={() => askAgainForPendingAnswer(selectedPendingAnswer)}
                    />
                  )}
                  {isSignatureItem(selectedItem) && (
                    <p className="ap-detail-desc">
                      {isHandSignedItem(selectedItem)
                        ? ['Unterschrieben', formatSignedAtLabel(selectedItem.signedAt)]
                            .filter(Boolean)
                            .join(' · ')
                        : getSignatureCopy(selectedItem).purpose}
                    </p>
                  )}
                  {/* Generic filler on agreeing fields, conflicts and empty open points stays hidden. */}
                  {!isSignatureItem(selectedItem) &&
                    selectedItem.status !== 'conflict' &&
                    shouldShowDetailNote(selectedItem) && (
                      <p
                        className={`ap-detail-desc ${selectedPendingAnswer ? 'is-superseded' : ''}`}
                      >
                        {selectedPendingAnswer ? 'Vorher: ' : ''}
                        {sanitizeUiPipelineNote(selectedItem.note)}
                      </p>
                    )}

                  {/* Filled value: one clean line, never raw filenames */}
                  {selectedItem.status === 'filled' && !isSignatureItem(selectedItem) && (
                    <div className="ap-confirmed-box">
                      <span className="ap-check filled">
                        <Check size={14} strokeWidth={2.5} />
                      </span>
                      <strong>{formatChecklistConfirmedValue(selectedItem, evidenceMap)}</strong>
                    </div>
                  )}

                  {/* Dynamic Side-by-Side Conflict Resolution (ConflictCard with both sources) */}
                  {selectedItem.status === 'conflict' && conflictSources && (
                    <ConflictCard
                      embedded
                      title={selectedItem.label}
                      photoSourceLabel={conflictSources.photoSourceLabel}
                      photoFileName={conflictSources.photoFileName}
                      photoValue={conflictSources.photoValue}
                      photoDetail={conflictSources.photoDetail}
                      transcriptSourceLabel={conflictSources.transcriptSourceLabel}
                      transcriptValue={conflictSources.transcriptValue}
                      transcriptDetail={conflictSources.transcriptDetail}
                      onResolve={resolveConflict}
                    />
                  )}

                  {/* Signature guardrail: only real human strokes can sign, never the AI. */}
                  {isSignatureItem(selectedItem) &&
                    (isHandSignedItem(selectedItem) && resigningItemId !== selectedItem.id ? (
                      <div className="ap-signature-saved">
                        <SignatureImage
                          dataUrl={selectedItem.signatureDataUrl!}
                          alt={`Gespeicherte Unterschrift: ${selectedItem.label}`}
                        />
                        <button
                          type="button"
                          className="ap-light-action ap-signature-resign"
                          onClick={() => setResigningItemId(selectedItem.id)}
                        >
                          Neu unterschreiben
                        </button>
                      </div>
                    ) : (
                      <SignaturePad
                        key={selectedItem.id}
                        label={`Unterschriftsfeld: ${selectedItem.label}`}
                        onSave={(result) => saveHandSignature(selectedItem, result)}
                        onCancel={
                          isHandSignedItem(selectedItem)
                            ? () => setResigningItemId(null)
                            : undefined
                        }
                      />
                    ))}

                  {/* Missing or rejected photo slot -> Camera CTA; SMS continuation if active */}
                  {(canShootSelectedPhoto ||
                    (selectedItem.status === 'missing' &&
                      !isSignatureItem(selectedItem) &&
                      pendingSmsTicket?.itemId === selectedItem.id)) && (
                    <div className="ap-action-stack">
                      {canShootSelectedPhoto && (
                        <button
                          type="button"
                          className="ap-dark-action"
                          onClick={() => openGuidedCamera(selectedItem.id)}
                        >
                          <Camera size={16} />
                          <span>
                            {hasSelectedPhotoEvidence ? 'Foto neu aufnehmen' : 'Foto aufnehmen'}
                          </span>
                        </button>
                      )}
                      {/* The SMS request is only offered in the finish sheet. Here the card
                          just completes a request that is already running. */}
                      {pendingSmsTicket?.itemId === selectedItem.id && (
                        <button
                          type="button"
                          className="ap-light-action"
                          onClick={() => void confirmCustomer2FAAndFill(selectedItem)}
                        >
                          <Check size={16} />
                          <span>Code bestätigen &amp; Foto übernehmen</span>
                        </button>
                      )}
                    </div>
                  )}

                  {selectedItem.shortValue !== MANUAL_KEPT_PHOTO_SUBTITLE && (
                    <DetailItemManualAndExample
                      item={selectedItem}
                      evidenceMap={evidenceMap}
                      strictPhotoOnlyHint={isStrictPhotoOnlySlot(selectedItem)}
                      hideExamplePhoto
                      onSaveItem={applyManualItemUpdate}
                      onOpenCamera={openGuidedCamera}
                    />
                  )}

                  {/* Euro Risk Radar (Connected with Yang's Tavily / Curated Norm Citations) */}
                  {relatedRisk && (
                    <div className="ap-risk-box">
                      <div className="ap-risk-top">
                        <div>
                          <span className="ap-eyebrow">
                            {relatedRisk.costMaxEur <= 0
                              ? 'Prüfhinweis'
                              : selectedItem.status === 'filled' && selectedItem.humanEdited
                                ? 'Kalkulationsrisiko · eingeplant'
                                : 'Kalkulationsrisiko'}
                          </span>
                          <strong>{sanitizeUiRiskTitle(relatedRisk.title)}</strong>
                        </div>
                        {relatedRisk.costMaxEur > 0 && (
                          <span className="ap-eur-pill">
                            {formatEurRange(relatedRisk.costMinEur, relatedRisk.costMaxEur)}
                          </span>
                        )}
                      </div>
                      <details className="ap-risk-details">
                        <summary>Details &amp; Quelle</summary>
                        <p>{sanitizeUiRiskExplanation(relatedRisk.explanation)}</p>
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
                      </details>
                      {/* The answer is proven, only the cost decision is open: one tap settles it. */}
                      {selectedItem.status === 'filled' && hasOpenRisk(selectedItem) && (
                        <button
                          type="button"
                          className="ap-dark-action ap-risk-ack"
                          onClick={() => acknowledgeRisk(selectedItem)}
                        >
                          <Check size={16} />
                          <span>Im Angebot eingeplant</span>
                        </button>
                      )}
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
                <span className="ap-eyebrow">
                  {liveEval ? 'Interner Prüfstand' : 'Interner Prüfstand · Demo-Vorschau'}
                </span>
                <h3>KI-Prüfstand</h3>
              </div>
              <button
                type="button"
                className="ap-eval-close-btn"
                onClick={() => setEvalOpen(false)}
                aria-label="Prüfstand schließen"
              >
                <X size={18} />
              </button>
            </div>

            <div className="ap-eval-sheet">
              {liveEval ? (
                <div className="ap-eval-summary">
                  <div>
                    <span>Felder</span>
                    <strong>
                      {`${liveEval.cases.reduce((s, c) => s + c.correctFields, 0)} / ${liveEval.cases.reduce((s, c) => s + c.totalFields, 0)}`}
                    </strong>
                  </div>
                  <div>
                    <span>Konflikte</span>
                    <strong>
                      {`${liveEval.cases.reduce((s, c) => s + c.conflictsDetected, 0)} / ${liveEval.cases.reduce((s, c) => s + c.conflictsExpected, 0)}`}
                    </strong>
                  </div>
                  <div>
                    <span>Geraten</span>
                    <strong>
                      {liveEval.cases.reduce((s, c) => s + c.hallucinatedOnMissing, 0)}
                    </strong>
                  </div>
                </div>
              ) : (
                <p className="ap-footnote" style={{ margin: '0 0 2px' }}>
                  Demo-Beispielszenarien. Für echte Messwerte unten „Prüflauf starten“ wählen.
                </p>
              )}
              {liveEval
                ? liveEval.cases.map((c) => (
                    <div key={c.caseId} className="ap-eval-row">
                      <div>
                        <strong>
                          {c.title
                            .replace(/\bneeds_human\b/gi, 'Fachprüfung')
                            .replace(/\s*->\s*/g, ': ')}
                        </strong>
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
                        <span>{c.knownLimit}</span>
                      </div>
                      <em>Beispiel</em>
                    </div>
                  ))}
            </div>
            <div className="ap-eval-footer">
              <p className="ap-footnote">
                {liveEval
                  ? `Prüflauf · ${new Date(liveEval.runAt).toLocaleTimeString('de-DE')}`
                  : 'Demo-Vorschau ohne echten Lauf'}
              </p>
              <button
                type="button"
                className="ap-light-action ap-eval-run"
                disabled={evalRunning}
                onClick={() => void triggerLiveEval()}
              >
                {evalRunning ? 'Läuft …' : 'Prüflauf starten'}
              </button>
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
        awaitingConfirmationItemIds={awaitingConfirmationIds}
        pendingAnswers={visitPendingAnswers}
        isReconciling={isReconcilingFinish}
        consentRecord={activeSignedConsent}
        onOpenConsent={() => setConsentRecordOpen(true)}
        canRequestFromCustomer={(item) =>
          isPhotoChecklistItem(item) && pendingSmsTicket?.itemId !== item.id
        }
        requestedCustomerItemId={pendingSmsTicket?.itemId ?? null}
        onRequestFromCustomer={(item) => void requestCustomerViaServer(item)}
        onBeforeCompleteVisit={async () => {
          const reconciled = await reconcileVoiceEvidenceBeforeFinish();
          const relevant = reconciled.items.filter((it) =>
            it.scopes.some((s) => activeScopes.includes(s)),
          );
          const nextScopedItems = relevant.length > 0 ? relevant : reconciled.items;
          return {
            items: nextScopedItems,
            evidenceMap: reconciled.evidenceMap,
            risks: reconciled.risks.filter(
              (r) => !r.relatedItemId || nextScopedItems.some((i) => i.id === r.relatedItemId),
            ),
          };
        }}
        onClose={() => {
          setFinishWarningOpen(false);
          if (justCompletedVisitRef.current) {
            justCompletedVisitRef.current = false;
            setScreenView('appointments');
          }
        }}
        onSelectOpenItem={(item) => {
          setFinishWarningOpen(false);
          setActiveZone('all');
          setListFilter('open');
          openItem(item, true);
        }}
        onCompleteVisit={() => completeCurrentVisit()}
      />

      <DemoPhotoPicker
        open={demoPhotoPickerOpen}
        isOffline={isOffline}
        photoSlots={demoPhotoSlots}
        activeSlotId={demoPhotoSlotId}
        onSelectSlot={(slotId) => {
          setDemoPhotoSlotId(slotId);
          setSelectedItemId(slotId);
          setActiveCaptureId(null);
        }}
        onAcceptPhoto={(file, slotId, acceptOptions) => {
          void handleFiles([file], slotId, acceptOptions);
        }}
        onClose={() => {
          setDemoPhotoPickerOpen(false);
          if (deviceView === 'handy') setMobileDrawerOpen(true);
        }}
      />

      <DemoCameraPicker
        open={testCameraPickerOpen}
        onPick={openTestCamera}
        onClose={() => setTestCameraPickerOpen(false)}
      />

      <CameraViewfinderModal
        open={cameraOpen}
        targetLabel={selectedItem?.label}
        isOffline={isOffline}
        tour={cameraTour}
        targetSlots={cameraSlotsInView}
        activeSlotId={cameraSlotId}
        visitId={activeAppointment.id}
        hotWaterTank={hotWaterTank}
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

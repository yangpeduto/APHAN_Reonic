import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Monitor,
  Moon,
  Send,
  Smartphone,
  Sparkles,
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
  type ZoneId,
} from './brainstormingData';
import { SceneThumbnail, ZoomablePhotoStage } from './PhotoSceneSvg';
import { CameraViewfinderModal } from './CameraViewfinderModal';
import {
  analyzeTestCaseViaServer,
  fetchTestCasesViaServer,
  filesToInputPhotos,
  ingestVideoViaServer,
  mapPipelineResultToStudioView,
  runEvalViaServer,
  speakBasementWarningViaServer,
  transcribeVoiceNoteViaServer,
  voiceNoteToTranscriptSegments,
  type ServerTestCaseSummary,
} from '../../pipeline/client';
import type {
  EvalBenchmarkReport,
  InputPhoto,
  InputTranscriptSegment,
  SiteVisitPipelineResult,
} from '../../pipeline/types';
import './aphanFieldStudio.css';

export type StudioThemeVariant = 'mono-dark' | 'mono-light' | 'warm-field' | 'werkstatt-studio';
type DeviceView = 'handy' | 'tablet' | 'pc';

type LocalCaptureItem = {
  id: string;
  name: string;
  file: File;
  url: string;
  report: PhotoQualityReport;
};

const WAVE_HEIGHTS = [4, 4, 8, 5, 11, 6, 16, 26, 14, 22, 9, 18, 12, 6, 10, 5, 4, 4];

const DEFAULT_DEMO_ITEMS = (): BrainstormChecklistItem[] => [
  INITIAL_ITEMS.find((i) => i.id === 'heat-distribution')!,
  INITIAL_ITEMS.find((i) => i.id === 'nameplate')!,
  INITIAL_ITEMS.find((i) => i.id === 'hot-water')!,
  INITIAL_ITEMS.find((i) => i.id === 'outdoor-location')!,
  INITIAL_ITEMS.find((i) => i.id === 'meter-cabinet')!,
  INITIAL_ITEMS.find((i) => i.id === 'hak-photo')!,
  INITIAL_ITEMS.find((i) => i.id === 'roof-main')!,
  INITIAL_ITEMS.find((i) => i.id === 'roof-garage')!,
];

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
  const [items, setItems] = useState<BrainstormChecklistItem[]>(DEFAULT_DEMO_ITEMS);
  const [evidenceMap, setEvidenceMap] =
    useState<Record<string, BrainstormEvidence>>(INITIAL_EVIDENCE);
  const [risks, setRisks] = useState<BrainstormRisk[]>(INITIAL_RISKS);
  const [activeSourceTag, setActiveSourceTag] = useState<string>('Beispielfall');
  const [serverCases, setServerCases] = useState<ServerTestCaseSummary[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string>('demo');
  const [analyzing, setAnalyzing] = useState(false);
  const [speakingTts, setSpeakingTts] = useState(false);
  const [voiceSegments, setVoiceSegments] = useState<InputTranscriptSegment[]>([]);
  const [uploadedPhotos, setUploadedPhotos] = useState<InputPhoto[]>([]);
  const [localPhotoUrls, setLocalPhotoUrls] = useState<Record<string, string>>({});

  const [activeZone, setActiveZone] = useState<ZoneId | 'all'>('all');
  const [listFilter, setListFilter] = useState<'all' | 'open' | 'eval'>('all');
  const [selectedItemId, setSelectedItemId] = useState<string>('nameplate');
  const [activeEvidenceId, setActiveEvidenceId] = useState<string>('ev-photo-plate');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [online, setOnline] = useState(navigator.onLine);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [recordingMemo, setRecordingMemo] = useState(false);
  const [memoSeconds, setMemoSeconds] = useState(0);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [liveEval, setLiveEval] = useState<EvalBenchmarkReport | null>(null);
  const [evalRunning, setEvalRunning] = useState(false);
  const [localCaptures, setLocalCaptures] = useState<LocalCaptureItem[]>([]);
  const [activeCaptureId, setActiveCaptureId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const memoRecorderRef = useRef<MediaRecorder | null>(null);
  const memoStreamRef = useRef<MediaStream | null>(null);
  const memoChunksRef = useRef<Blob[]>([]);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);

  const [listRef] = useAutoAnimate<HTMLDivElement>({ duration: 180 });

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    void fetchTestCasesViaServer()
      .then((cases) => setServerCases(cases))
      .catch(() => {
        // Offline / static preview without backend server
      });
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      memoStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (!recordingMemo) return;
    const t = window.setInterval(() => {
      setMemoSeconds((s) => {
        if (s >= 29) {
          void toggleVoiceMemo();
          return 0;
        }
        return s + 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [recordingMemo]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 4600);
    return () => window.clearTimeout(t);
  }, [toast]);

  function notify(msg: string) {
    setToast(msg);
  }

  const isOffline = !online || simulatedOffline;

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      if (activeZone !== 'all' && item.zoneId !== activeZone) return false;
      if (listFilter === 'open') return item.status !== 'filled';
      return true;
    });
  }, [items, activeZone, listFilter]);

  const selectedItem = items.find((i) => i.id === selectedItemId) ?? visibleItems[0] ?? items[0];
  const relatedRisk =
    risks.find((r) => r.relatedItemId === selectedItem?.id) ??
    (selectedItem?.status === 'conflict' || selectedItem?.status === 'needs_human'
      ? risks.find((r) => r.severity === 'high')
      : undefined);
  const activeEvidence: BrainstormEvidence | undefined = selectedItem?.evidenceIds.includes(
    activeEvidenceId,
  )
    ? evidenceMap[activeEvidenceId]
    : selectedItem?.evidenceIds[0]
      ? evidenceMap[selectedItem.evidenceIds[0]]
      : undefined;

  const activeCapture = localCaptures.find((c) => c.id === activeCaptureId);

  const nextOpenQuestion =
    items.find((i) => i.status === 'conflict') ??
    items.find((i) => i.status === 'missing') ??
    items.find((i) => i.status === 'needs_human');

  const openCount = items.filter((i) => i.status !== 'filled').length;

  function applyStudioPayload(
    studio: ReturnType<typeof mapPipelineResultToStudioView>,
    sourceLabel: string,
  ) {
    setItems((prev) => {
      const humanById = new Map(prev.filter((p) => p.humanEdited).map((p) => [p.id, p]));
      return studio.items.map((nextItem) => humanById.get(nextItem.id) ?? nextItem);
    });
    setEvidenceMap(studio.evidenceMap);
    setRisks(studio.risks);
    setActiveSourceTag(sourceLabel);
    setActiveCaptureId(null);
    setActiveZone('all');
    setListFilter('all');

    const focusTarget =
      studio.items.find((i) => i.status === 'conflict' && i.evidenceIds.length > 0) ??
      studio.items.find(
        (i) =>
          i.status !== 'filled' &&
          i.evidenceIds.some((eid) => studio.evidenceMap[eid]?.type === 'photo'),
      ) ??
      studio.items.find((i) =>
        i.evidenceIds.some((eid) => studio.evidenceMap[eid]?.type === 'photo'),
      ) ??
      studio.items[0];

    if (focusTarget) {
      setSelectedItemId(focusTarget.id);
      if (focusTarget.evidenceIds[0]) {
        setActiveEvidenceId(focusTarget.evidenceIds[0]);
      }
    }
  }

  async function selectCaseAndAnalyze(caseId: string, forceFresh = false) {
    setSelectedCaseId(caseId);
    if (caseId === 'demo') {
      setItems(DEFAULT_DEMO_ITEMS());
      setEvidenceMap(INITIAL_EVIDENCE);
      setRisks(INITIAL_RISKS);
      setActiveSourceTag('Beispielfall');
      setSelectedItemId('nameplate');
      setActiveEvidenceId('ev-photo-plate');
      setActiveCaptureId(null);
      return;
    }
    setAnalyzing(true);
    try {
      const { result, studio } = await analyzeTestCaseViaServer({
        testCaseId: caseId,
        useCache: !forceFresh,
      });
      const sec = result.totalDurationMs
        ? `${(result.totalDurationMs / 1000).toFixed(1)} s`
        : 'bereit';
      applyStudioPayload(studio, `${caseId} · ${result.mode} (${sec})`);
      notify(
        `${caseId} ausgewertet (${studio.items.filter((i) => i.status === 'filled').length} belegt, ${studio.items.filter((i) => i.status === 'conflict').length} Konflikt, ${studio.risks.length} Risiko-Flags)`,
      );
    } catch (e) {
      notify(`Analyse fehlgeschlagen: ${(e as Error).message}`);
    } finally {
      setAnalyzing(false);
    }
  }

  async function analyzeCustomUploads(
    nextPhotos: InputPhoto[],
    nextTranscript: InputTranscriptSegment[],
    nextUrls: Record<string, string>,
    sourceLabel: string,
  ) {
    setAnalyzing(true);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitId: `studio-upload-${Date.now()}`,
          schemaId: 'reonic-official-h360-offer',
          photos: nextPhotos,
          transcript: nextTranscript,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const result = (await res.json()) as SiteVisitPipelineResult;
      const studio = mapPipelineResultToStudioView(result, {
        localPhotoUrlsByFileName: nextUrls,
      });
      setSelectedCaseId('custom');
      applyStudioPayload(studio, sourceLabel);
      notify(
        `${sourceLabel}: ${studio.items.filter((i) => i.status === 'filled').length} Felder mit Originalbeleg gefüllt`,
      );
    } catch (e) {
      notify(`KI-Analyse nicht erreichbar: ${(e as Error).message}`);
    } finally {
      setAnalyzing(false);
    }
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

  async function handleFiles(files: FileList | File[] | null, isPresetTest = false) {
    if (!files || !files.length) return;
    const all = Array.from(files);
    const videos = all.filter((f) => f.type.startsWith('video/'));
    const images = all.filter((f) => f.type.startsWith('image/'));

    if (videos.length > 0 && !isOffline) {
      setAnalyzing(true);
      notify(`Video „${videos[0].name}“ wird zerlegt (scharfe Frames + Gradium STT) …`);
      try {
        const ingested = await ingestVideoViaServer(videos[0], { language: 'de' });
        const frameUrls: Record<string, string> = { ...localPhotoUrls };
        for (const p of ingested.photos) {
          if (p.base64Data) {
            frameUrls[p.fileName] = `data:${p.mimeType};base64,${p.base64Data}`;
          }
        }
        const mergedPhotos = [...uploadedPhotos, ...ingested.photos].slice(-16);
        const mergedTranscript = [...voiceSegments, ...ingested.transcript];
        setUploadedPhotos(mergedPhotos);
        setVoiceSegments(mergedTranscript);
        setLocalPhotoUrls(frameUrls);
        await analyzeCustomUploads(
          mergedPhotos,
          mergedTranscript,
          frameUrls,
          `Video (${ingested.frames.length} scharfe Frames${ingested.transcript.length ? ' + Ton' : ', ohne Sprache'})`,
        );
      } catch (e) {
        setAnalyzing(false);
        notify(`Video-Import fehlgeschlagen: ${(e as Error).message}`);
      }
      return;
    }

    if (!images.length) return;
    const next: LocalCaptureItem[] = [];
    const nextUrls: Record<string, string> = { ...localPhotoUrls };
    for (const f of images) {
      const report = await analyzeImageBlob(f);
      const url = URL.createObjectURL(f);
      nextUrls[f.name] = url;
      next.push({
        id: crypto.randomUUID(),
        name: f.name,
        file: f,
        url,
        report,
      });
    }
    setLocalPhotoUrls(nextUrls);
    setLocalCaptures((prev) => [...next, ...prev]);
    setActiveCaptureId(next[0].id);
    setMobileDrawerOpen(true);

    const encoded = await filesToInputPhotos(images);
    const mergedPhotos = [...uploadedPhotos, ...encoded].slice(-16);
    setUploadedPhotos(mergedPhotos);

    if (next[0].report.status === 'warn') {
      notify(`Qualitätscheck (offline): ${next[0].report.summary} — bitte neu aufnehmen`);
    } else if (!isPresetTest && !isOffline && images.length >= 2) {
      await analyzeCustomUploads(
        mergedPhotos,
        voiceSegments,
        nextUrls,
        `Eigene Fotos (${mergedPhotos.length})`,
      );
    } else {
      notify('Aufnahme lokal geprüft: scharf & gut ausgeleuchtet');
    }
  }

  async function testOfflinePreset(preset: SamplePhotoPreset) {
    const file = await createSampleTestPhoto(preset);
    await handleFiles([file], true);
  }

  async function toggleVoiceMemo() {
    if (recordingMemo) {
      setRecordingMemo(false);
      setMemoSeconds(0);
      const rec = memoRecorderRef.current;
      if (rec && rec.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          rec.addEventListener('stop', () => resolve(), { once: true });
          rec.stop();
        });
        memoStreamRef.current?.getTracks().forEach((t) => t.stop());
        memoStreamRef.current = null;
        const blob = new Blob(memoChunksRef.current, { type: rec.mimeType || 'audio/webm' });
        notify('Sprachnotiz wird über Gradium STT transkribiert …');
        try {
          const noteRes = await transcribeVoiceNoteViaServer({ audioBlob: blob, language: 'de' });
          if (!noteRes.text.trim()) {
            notify(
              `Keine Sprache erkannt (${noteRes.reason === 'silent' ? 'Stille' : (noteRes.reason ?? 'leer')}) — kein Transkript erzeugt`,
            );
            return;
          }
          const segs = voiceNoteToTranscriptSegments(noteRes, `memo-${Date.now()}`);
          const nextSegs = [...voiceSegments, ...segs];
          setVoiceSegments(nextSegs);
          const evId = `ev-live-memo-${Date.now()}`;
          setEvidenceMap((prev) => ({
            ...prev,
            [evId]: {
              id: evId,
              type: 'transcript',
              title: `Sprachnotiz (${noteRes.mode})`,
              slotLabel: `Notiz ${segs[0]?.timestamp ?? '00:00'}`,
              timestamp: segs[0]?.timestamp ?? '00:00',
              speaker: 'Berater (Solo-Notiz)',
              excerpt: `„${noteRes.text.trim()}“`,
            },
          }));
          notify(`Transkribiert: „${noteRes.text.trim().slice(0, 72)}“`);
          if (uploadedPhotos.length > 0 && !isOffline) {
            await analyzeCustomUploads(
              uploadedPhotos,
              nextSegs,
              localPhotoUrls,
              `Fotos + Sprachnotiz`,
            );
          }
        } catch {
          notify('Sprachnotiz lokal erfasst (Backend für STT nicht verbunden)');
        }
      } else {
        notify('Kurznotiz beendet');
      }
      return;
    }

    if (navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        memoStreamRef.current = stream;
        memoChunksRef.current = [];
        const rec = new MediaRecorder(stream);
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) memoChunksRef.current.push(e.data);
        };
        memoRecorderRef.current = rec;
        rec.start();
        setMemoSeconds(0);
        setRecordingMemo(true);
        return;
      } catch {
        // Fallback when microphone permission is unavailable
      }
    }
    setMemoSeconds(0);
    setRecordingMemo(true);
  }

  async function playBasementWarning() {
    if (speakingTts) return;
    setSpeakingTts(true);
    try {
      const missingLabels = items
        .filter((i) => i.status === 'missing')
        .slice(0, 2)
        .map((i) => i.label);
      const conflictOrWarn = items
        .filter((i) => i.status === 'conflict' || i.status === 'needs_human')
        .slice(0, 2)
        .map((i) => i.label);

      const parts: string[] = [];
      if (missingLabels.length > 0) {
        parts.push(`Pflichtaufnahme fehlt für ${missingLabels.join(' und ')}`);
      }
      if (conflictOrWarn.length > 0) {
        parts.push(`bitte ${conflictOrWarn.join(' sowie ')} vor Abfahrt prüfen`);
      }
      const warningText =
        parts.length > 0
          ? `Achtung im Keller: ${parts.join(', ')}.`
          : 'Alle Pflichtaufnahmen am Zählerschrank, Hausanschlusskasten und an der Wärmepumpe sind vollständig belegt.';

      const dataUrl = await speakBasementWarningViaServer(warningText);
      ttsAudioRef.current?.pause();
      const audio = new Audio(dataUrl);
      ttsAudioRef.current = audio;
      await audio.play();
      notify('Warnansage (Stimme Anton) wird abgespielt');
    } catch {
      notify('Warnansage benötigt laufenden Backend-Server (`npm run server`)');
    } finally {
      setSpeakingTts(false);
    }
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
    notify(`Geklärt: ${choiceLabel}`);
  }

  async function requestCustomerViaServer(item: BrainstormChecklistItem) {
    try {
      const res = await fetch('/api/customer-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitId: 'visit-demo',
          itemId: item.id,
          itemLabel: item.label,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { targetMasked?: string; deliveryMode?: string };
      notify(
        `SMS für „${item.label}“ ausgelöst (${data.targetMasked ?? 'Kunde'} · ${data.deliveryMode ?? 'bereit'})`,
      );
    } catch {
      notify(`SMS-Anfrage für „${item.label}“ vorbereitet (Server nicht verbunden · Demo)`);
    }
  }

  async function triggerLiveEval() {
    setEvalRunning(true);
    try {
      const report = await runEvalViaServer();
      setLiveEval(report);
      notify(`Eval-Lauf abgeschlossen (${report.cases.length} Testfälle · ${report.mode})`);
    } catch {
      notify('Backend-Server nicht aktiv (`npm run server`) · zeige lokale Vorschau');
    } finally {
      setEvalRunning(false);
    }
  }

  function simulateSmsFill(item: BrainstormChecklistItem) {
    setItems((prev) =>
      prev.map((x) =>
        x.id === item.id
          ? {
              ...x,
              status: 'filled',
              shortValue: item.id === 'hak-photo' ? 'HAK 63 A · Foto öffnen' : 'Foto öffnen',
              value: [
                item.id === 'hak-photo' ? 'HAK 63 A dokumentiert' : 'Aufstellort dokumentiert',
              ],
              evidenceIds: [item.id === 'hak-photo' ? 'ev-photo-hak' : 'ev-photo-plate'],
            }
          : x,
      ),
    );
    setActiveEvidenceId(item.id === 'hak-photo' ? 'ev-photo-hak' : 'ev-photo-plate');
    notify(`Nachgereichtes Kundenfoto für „${item.label}“ übernommen`);
  }

  return (
    <div className={`ap-app ap-${variant}`} data-device={deviceView}>
      {/* Top Monochrome Design & Device Switcher */}
      <div className="ap-design-toolbar" role="region" aria-label="Ansicht und Farbmodus">
        <div className="ap-toolbar-brand">
          <span>APHAN</span>
          <select
            className="ap-case-select"
            aria-label="Besuchsdaten auswählen"
            value={selectedCaseId}
            disabled={analyzing}
            onChange={(e) => void selectCaseAndAnalyze(e.target.value)}
          >
            <option value="demo">Beispielfall · Offline-Vorschau</option>
            {serverCases.map((tc) => (
              <option key={tc.id} value={tc.id}>
                {tc.id} · {tc.title}
              </option>
            ))}
            {selectedCaseId === 'custom' && (
              <option value="custom">Eigene Aufnahme · Live ausgewertet</option>
            )}
          </select>
          {selectedCaseId !== 'demo' && selectedCaseId !== 'custom' && (
            <button
              type="button"
              className="ap-toolbar-btn"
              disabled={analyzing}
              onClick={() => void selectCaseAndAnalyze(selectedCaseId, true)}
              title="Frisch über Gemini Vision + Verifier auswerten"
            >
              <Sparkles size={13} />
              <span>{analyzing ? 'Analysiert …' : 'Live prüfen'}</span>
            </button>
          )}
        </div>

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

        <div className="ap-toolbar-right">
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
            <button type="button" onClick={() => onSwitchVariant('classic')}>
              <span>Basis</span>
            </button>
          </div>
        </div>
      </div>

      <div className="ap-container">
        {/* ================= LEFT COLUMN: Field Capture & Checklist ================= */}
        <section className="ap-left-pane" aria-label="Hausbesuch">
          <div className="ap-dark-header">
            {/* Top Row: A P H A N + Calm Status Pill */}
            <header className="ap-topbar">
              <span className="ap-logo">APHAN</span>

              <div className="ap-topbar-right">
                {isOffline && (
                  <button
                    type="button"
                    className="ap-status-pill is-offline"
                    onClick={() => setSimulatedOffline(false)}
                  >
                    <WifiOff size={13} />
                    <span>Offline</span>
                  </button>
                )}
                <button
                  type="button"
                  className="ap-status-pill ap-top-cam-pill"
                  onClick={() => setCameraOpen(true)}
                >
                  <Camera size={14} strokeWidth={2} />
                  <span>Kamera</span>
                </button>
                <button
                  type="button"
                  className={`ap-status-pill ${recordingMemo ? 'is-recording' : ''}`}
                  onClick={() => void toggleVoiceMemo()}
                  title="Kurze Berater-Sprachnotiz aufnehmen (Gradium STT)"
                >
                  <MiniWaveIcon />
                  <span>
                    {recordingMemo
                      ? `Notiz 00:${String(memoSeconds).padStart(2, '0')}`
                      : 'Sprachnotiz'}
                  </span>
                </button>
                <button
                  type="button"
                  className="ap-status-pill"
                  disabled={speakingTts}
                  onClick={() => void playBasementWarning()}
                  title="Freihändige Keller-Warnansage vorlesen (Gradium TTS · Anton)"
                >
                  <Volume2 size={14} />
                  <span>{speakingTts ? 'Spricht …' : 'Warnansage'}</span>
                </button>
              </div>
            </header>

            {/* Title Row: < | Hausbesuch / Solar + Wärmepumpe */}
            <div className="ap-title-row">
              <button
                type="button"
                className="ap-back"
                onClick={() => setActiveZone('all')}
                aria-label="Alle Bereiche zeigen"
              >
                <ChevronLeft size={22} strokeWidth={1.8} />
              </button>
              <span className="ap-title-divider" aria-hidden="true" />
              <div className="ap-title-text">
                <h1>Hausbesuch</h1>
                <p>Solar + Wärmepumpe</p>
              </div>
            </div>

            {/* Warm Stone Hero Card: "Nächste Frage" + Centered Symmetrical Waveform */}
            <div
              className="ap-question-card"
              role="button"
              tabIndex={0}
              onClick={() => {
                if (nextOpenQuestion) openItem(nextOpenQuestion, true);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && nextOpenQuestion) {
                  e.preventDefault();
                  openItem(nextOpenQuestion, true);
                }
              }}
            >
              <span className="ap-eyebrow">
                {nextOpenQuestion ? 'Nächste Frage' : 'Begehung vollständig'}
              </span>
              <h2 className="ap-question-headline">
                {nextOpenQuestion
                  ? nextOpenQuestion.id === 'hot-water'
                    ? 'Wie wird das Warmwasser erzeugt?'
                    : nextOpenQuestion.id === 'outdoor-location'
                      ? 'Wo steht die Außeneinheit?'
                      : `${nextOpenQuestion.label} prüfen`
                  : 'Alle Punkte mit Originalbeleg verknüpft'}
              </h2>

              <div className={`ap-waveform ${recordingMemo ? 'active' : ''}`} aria-hidden="true">
                {WAVE_HEIGHTS.map((h, i) => (
                  <span key={i} style={{ height: `${h}px` }} />
                ))}
              </div>
            </div>

            {/* Zone Cards (Dach 2/2, Heizung 2/3, Elektro 0/2, Aufstellort 0/1) */}
            <div className="ap-zones" role="tablist" aria-label="Bereiche im Haus">
              {BRAINSTORM_ZONES.map((zone) => {
                const zItems = items.filter((i) => i.zoneId === zone.id);
                const zDone = zItems.filter((i) => i.status === 'filled').length;
                const selected = activeZone === zone.id;
                return (
                  <button
                    type="button"
                    role="tab"
                    key={zone.id}
                    aria-selected={selected}
                    className={`ap-zone-card ${selected ? 'selected' : ''}`}
                    onClick={() => setActiveZone(selected ? 'all' : zone.id)}
                  >
                    <span className="ap-zone-name">{zone.title}</span>
                    <div className="ap-zone-meta">
                      <span className="ap-zone-count">
                        {zDone}/{zItems.length}
                      </span>
                      <span className="ap-zone-marks" aria-hidden="true">
                        {zItems.slice(0, 3).map((zi) => (
                          <span key={zi.id}>{zi.status === 'filled' ? '✓' : '—'}</span>
                        ))}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Warm Stone Checklist Sheet */}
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
                  Offen ({openCount})
                </button>
                <button
                  type="button"
                  aria-pressed={listFilter === 'eval'}
                  onClick={() => setListFilter('eval')}
                >
                  Eval
                </button>
              </div>
            </div>

            {/* Sticky Top Kamera Action Bar (Always on top, never buried below list!) */}
            <div className="ap-sticky-camera-bar">
              <button type="button" className="ap-camera-cta" onClick={() => setCameraOpen(true)}>
                <Camera size={20} strokeWidth={1.9} />
                <span>Kamera</span>
              </button>
            </div>

            {listFilter === 'eval' ? (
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
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginTop: 4,
                  }}
                >
                  <p className="ap-footnote" style={{ margin: 0 }}>
                    {liveEval
                      ? `Echter Lauf (${liveEval.mode}) · ${new Date(liveEval.runAt).toLocaleTimeString('de-DE')}`
                      : 'Vorschau · Verbunden mit Yangs `/api/eval/run`'}
                  </p>
                  <button
                    type="button"
                    className="ap-text-btn"
                    disabled={evalRunning}
                    onClick={() => void triggerLiveEval()}
                  >
                    {evalRunning ? 'Läuft …' : 'Eval starten →'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="ap-list" ref={listRef}>
                {visibleItems.map((item) => {
                  const ev = item.evidenceIds[0] ? evidenceMap[item.evidenceIds[0]] : undefined;
                  const risk = risks.find((r) => r.relatedItemId === item.id);
                  const isCurrent = selectedItem?.id === item.id && !activeCaptureId;

                  const subtitle =
                    item.status === 'missing'
                      ? item.shortValue || 'Foto fehlt'
                      : item.id === 'nameplate' && item.status === 'filled'
                        ? 'Foto öffnen'
                        : risk && item.status !== 'filled'
                          ? `${formatEurRange(risk.costMinEur, risk.costMaxEur)} · prüfen`
                          : item.shortValue;

                  return (
                    <button
                      type="button"
                      key={item.id}
                      className={`ap-row ${isCurrent ? 'active' : ''}`}
                      onClick={() => openItem(item, true)}
                    >
                      <span className={`ap-check ${item.status}`} aria-hidden="true">
                        {item.status === 'filled' ? (
                          <Check size={15} strokeWidth={2.5} />
                        ) : item.status === 'conflict' || item.status === 'needs_human' ? (
                          <span className="ap-bang">!</span>
                        ) : null}
                      </span>

                      <span className="ap-row-copy">
                        <span className="ap-row-title">{item.label}</span>
                        <span className={`ap-row-sub ${item.status}`}>{subtitle}</span>
                      </span>

                      <span className="ap-row-right">
                        {ev?.type === 'transcript' && (
                          <span className="ap-ton-pill">
                            <MiniWaveIcon />
                            <span>{ev.slotLabel}</span>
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
                        <ChevronRight size={18} strokeWidth={1.8} className="ap-chevron" />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Quiet Offline Quality Simulator Strip */}
            <div className="ap-cta-area">
              <div className="ap-subtle-sim">
                <span>Qualitätscheck testen:</span>
                <button type="button" onClick={() => void testOfflinePreset('dark_cellar')}>
                  Zu dunkel
                </button>
                <button type="button" onClick={() => void testOfflinePreset('blurry_plate')}>
                  Unscharf
                </button>
                <button type="button" onClick={() => setSimulatedOffline((v) => !v)}>
                  {isOffline ? 'Online zeigen' : 'Keller-Offline'}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* ================= RIGHT COLUMN (iPad & PC Master-Detail / Mobile Slide-Up Sheet) ================= */}
        <aside
          className={`ap-right-pane ${mobileDrawerOpen ? 'open' : ''}`}
          aria-label="Beleg-Ansicht"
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

            {activeCapture ? (
              /* Local Photo Quality Check Result */
              <>
                <ZoomablePhotoStage
                  customImageUrl={activeCapture.url}
                  boxLabel={activeCapture.name}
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
                  {!isOffline && uploadedPhotos.length > 0 && (
                    <div className="ap-action-row" style={{ marginTop: 14 }}>
                      <button
                        type="button"
                        className="ap-dark-action"
                        disabled={analyzing}
                        onClick={() =>
                          void analyzeCustomUploads(
                            uploadedPhotos,
                            voiceSegments,
                            localPhotoUrls,
                            `Eigene Aufnahme (${uploadedPhotos.length})`,
                          )
                        }
                      >
                        <Sparkles size={15} />
                        <span>
                          {analyzing ? 'Wird ausgewertet …' : 'In Checkliste auswerten →'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              /* Single Clean Stage + Focused Decision Card (No Duplicate Images!) */
              <>
                {/* Top Stage: Either Photo Viewer OR Calm Audio Quote Stage */}
                {activeEvidence?.type === 'photo' ? (
                  <ZoomablePhotoStage
                    kind={activeEvidence.illustrationKind}
                    customImageUrl={activeEvidence.customImageUrl}
                    box2d={activeEvidence.box_2d}
                    boxLabel={activeEvidence.boxLabel}
                    boxTone={activeEvidence.boxTone}
                    wholeImage={activeEvidence.wholeImage}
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
                    <Camera size={28} strokeWidth={1.6} />
                    <strong>Noch keine Aufnahme vorhanden</strong>
                    <span>Kein Wert wird ohne Beleg geschätzt oder geraten.</span>
                  </div>
                )}

                {/* Source Switcher Pills (only when field has multiple sources, e.g. Photo + Audio!) */}
                {selectedItem && selectedItem.evidenceIds.length > 1 && (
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

                {/* Warm Stone Detail & Decision Card */}
                {selectedItem && (
                  <div className="ap-detail-card">
                    <div className="ap-detail-meta">
                      <span className="ap-eyebrow">
                        {selectedItem.status === 'conflict'
                          ? 'Widerspruch zwischen Foto & Aussage'
                          : selectedItem.status === 'needs_human'
                            ? 'Fachprüfung vor Angebot'
                            : selectedItem.status === 'missing'
                              ? 'Pflichtbeleg fehlt'
                              : selectedItem.humanEdited
                                ? 'Vom Planer bestätigt'
                                : 'Mit Originalquelle belegt'}
                      </span>
                      <span className="ap-demo-tag">{activeSourceTag}</span>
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
                          <strong>{selectedItem.value.join(' · ') || 'Bestätigt'}</strong>
                          <span>
                            {selectedItem.humanEdited
                              ? 'Menschliche Klärung gespeichert (geschützt)'
                              : 'Direkt aus Beleg übernommen'}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Calm Side-by-Side Conflict Resolution (Dynamic + Demo Compatible!) */}
                    {selectedItem.status === 'conflict' && (
                      <div className="ap-conflict-grid">
                        <button
                          type="button"
                          className="ap-choice-card primary"
                          onClick={() =>
                            resolveConflict(
                              selectedItem.photoProposal || 'Warmwasserspeicher (300 l)',
                            )
                          }
                        >
                          <span className="ap-choice-kicker">
                            {selectedItem.evidenceIds
                              .map((eid) => evidenceMap[eid])
                              .find((e) => e?.type === 'photo')?.slotLabel ?? 'Foto-Beleg'}
                          </span>
                          <strong>{selectedItem.photoProposal || 'Standspeicher 300 l'}</strong>
                          <span className="ap-choice-cta">Foto bestätigen →</span>
                        </button>

                        <button
                          type="button"
                          className="ap-choice-card"
                          onClick={() =>
                            resolveConflict(selectedItem.transcriptProposal || 'Durchlauferhitzer')
                          }
                        >
                          <span className="ap-choice-kicker">
                            {selectedItem.evidenceIds
                              .map((eid) => evidenceMap[eid])
                              .find((e) => e?.type === 'transcript')?.slotLabel ?? 'Gespräch'}
                          </span>
                          <strong>{selectedItem.transcriptProposal || 'Durchlauferhitzer'}</strong>
                          <span className="ap-choice-cta">Aussage bestätigen →</span>
                        </button>
                      </div>
                    )}

                    {/* Missing Item Follow-Up */}
                    {selectedItem.status === 'missing' && (
                      <div className="ap-action-row">
                        <button
                          type="button"
                          className="ap-dark-action"
                          onClick={() => void requestCustomerViaServer(selectedItem)}
                        >
                          <Send size={15} />
                          <span>Beim Kunden per SMS anfragen</span>
                        </button>
                        {selectedCaseId === 'demo' && (
                          <button
                            type="button"
                            className="ap-light-action"
                            onClick={() => simulateSmsFill(selectedItem)}
                          >
                            Nachgereichtes Foto testen
                          </button>
                        )}
                      </div>
                    )}

                    {/* Calm Euro Risk Radar */}
                    {relatedRisk && (
                      <div className="ap-risk-box">
                        <div className="ap-risk-top">
                          <div>
                            <span className="ap-eyebrow">Kalkulations-Risiko</span>
                            <strong>{relatedRisk.title}</strong>
                          </div>
                          <span className="ap-eur-pill">
                            {formatEurRange(relatedRisk.costMinEur, relatedRisk.costMaxEur)}
                          </span>
                        </div>
                        <p>{relatedRisk.explanation}</p>
                        <small>{relatedRisk.normCode}</small>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      </div>

      <CameraViewfinderModal
        open={cameraOpen}
        targetLabel={selectedItem?.label}
        onClose={() => setCameraOpen(false)}
        onCaptureFiles={(files) => void handleFiles(files)}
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

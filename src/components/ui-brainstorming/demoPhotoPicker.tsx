import { useEffect, useRef, useState } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { analyzeImageBlob } from '../photoQuality.ts';
import {
  blobToBase64,
  evaluateCapturedPhotoDecision,
  requestLiveFrameCheck,
  type LiveFrameResponse,
  type PhotoCheckDecision,
} from './liveFrameCheck.ts';
import { markFileAsKeptAnyway } from './photoVideoHelpers.ts';
import scaffoldingUrl from '../../../data/test-cases/TC-01-happy-path/photos/01_scaffolding_facade_south.jpg';
import roofOverviewUrl from '../../../data/test-cases/TC-01-happy-path/photos/02_roof_south_frankfurt_pan.jpg';
import roofTileUrl from '../../../data/test-cases/TC-01-happy-path/photos/03_roof_tile_closeup_frankfurt_pan.jpg';
import meterModernUrl from '../../../data/test-cases/TC-01-happy-path/photos/04_meter_cabinet_modern_hager.jpg';
import hak63aUrl from '../../../data/test-cases/TC-01-happy-path/photos/05_service_connection_box_hak_63a.jpg';
import heatingTankUrl from '../../../data/test-cases/TC-01-happy-path/photos/06_gas_boiler_with_storage_tank.jpg';
import outdoorGardenUrl from '../../../data/test-cases/TC-01-happy-path/photos/07_heat_pump_outdoor_location_garden.jpg';
import meterOldUrl from '../../../data/test-cases/TC-03-old-meter-cabinet/photos/03_meter_cabinet_old_diazed_wood.jpg';
import nameplateUrl from '../../../data/test-cases/TC-04-hot-water-conflict/photos/05_boiler_nameplate_closeup.jpg';
import meterBlurryUrl from '../../../data/test-cases/TC-05-gaps-and-blurry/photos/03_meter_cabinet_blurry.jpg';
import meterDarkUrl from '../../../data/test-cases/TC-09-sealed-hak-dark-cellar-uncertain/photos/03_meter_cabinet_too_dark.jpg';
import './demoPhotoPicker.css';

export type DemoTargetPhotoSlot = {
  id: string;
  displayLabel: string;
  requirement: string;
  isOpen: boolean;
};

type DemoPhotoOption = {
  id: string;
  title: string;
  subtitle: string;
  category: 'component' | 'fault';
  chip?: string;
  fileName: string;
  assetUrl: string;
};

const DEMO_PHOTO_OPTIONS: DemoPhotoOption[] = [
  {
    id: 'hak-63a',
    title: 'Hausanschlusskasten',
    subtitle: 'Verplombt · 63 A lesbar',
    category: 'component',
    chip: 'Demo',
    fileName: '05_service_connection_box_hak_63a.jpg',
    assetUrl: hak63aUrl,
  },
  {
    id: 'roof-overview',
    title: 'Dachfläche Süd',
    subtitle: 'Frankfurter Pfanne',
    category: 'component',
    chip: 'Demo',
    fileName: '02_roof_south_frankfurt_pan.jpg',
    assetUrl: roofOverviewUrl,
  },
  {
    id: 'meter-modern',
    title: 'Zählerschrank neu',
    subtitle: 'SLS & Überspannungsschutz',
    category: 'component',
    chip: 'Demo',
    fileName: '04_meter_cabinet_modern_hager.jpg',
    assetUrl: meterModernUrl,
  },
  {
    id: 'meter-old',
    title: 'Zählerschrank alt',
    subtitle: 'Diazed-Schraubsicherungen',
    category: 'component',
    chip: 'Demo',
    fileName: '03_meter_cabinet_old_diazed_wood.jpg',
    assetUrl: meterOldUrl,
  },
  {
    id: 'heating-tank',
    title: 'Heizung & Speicher',
    subtitle: 'Gastherme mit Standspeicher',
    category: 'component',
    chip: 'Demo',
    fileName: '06_gas_boiler_with_storage_tank.jpg',
    assetUrl: heatingTankUrl,
  },
  {
    id: 'nameplate',
    title: 'Typenschild',
    subtitle: 'Viessmann Vitodens 200',
    category: 'component',
    chip: 'Demo',
    fileName: '05_boiler_nameplate_closeup.jpg',
    assetUrl: nameplateUrl,
  },
  {
    id: 'outdoor-spot',
    title: 'Aufstellort Außen',
    subtitle: 'Garten & Grenzabstand',
    category: 'component',
    chip: 'Demo',
    fileName: '07_heat_pump_outdoor_location_garden.jpg',
    assetUrl: outdoorGardenUrl,
  },
  {
    id: 'roof-tile',
    title: 'Dachziegel Nahaufnahme',
    subtitle: 'Ziegelprofil im Detail',
    category: 'component',
    chip: 'Demo',
    fileName: '03_roof_tile_closeup_frankfurt_pan.jpg',
    assetUrl: roofTileUrl,
  },
  {
    id: 'scaffolding',
    title: 'Gerüststellfläche',
    subtitle: 'Südfassade frei zugänglich',
    category: 'component',
    chip: 'Demo',
    fileName: '01_scaffolding_facade_south.jpg',
    assetUrl: scaffoldingUrl,
  },
  {
    id: 'fault-blurry',
    title: 'Unscharf / verwackelt',
    subtitle: 'Fällt im lokalen Check durch',
    category: 'fault',
    chip: 'Fehler-Test',
    fileName: '03_meter_cabinet_blurry.jpg',
    assetUrl: meterBlurryUrl,
  },
  {
    id: 'fault-dark',
    title: 'Zu dunkel im Keller',
    subtitle: 'Fällt im lokalen Check durch',
    category: 'fault',
    chip: 'Fehler-Test',
    fileName: '03_meter_cabinet_too_dark.jpg',
    assetUrl: meterDarkUrl,
  },
];

type DemoCheckState =
  | {
      phase: 'checking';
      option: DemoPhotoOption;
      slotLabel: string;
    }
  | {
      phase: 'pass';
      option: DemoPhotoOption;
      decision: PhotoCheckDecision;
    }
  | {
      phase: 'reject';
      option: DemoPhotoOption;
      file: File;
      slotId: string;
      decision: PhotoCheckDecision;
    };

export function DemoPhotoPicker({
  open,
  isOffline,
  photoSlots,
  activeSlotId,
  onSelectSlot,
  onAcceptPhoto,
  onClose,
}: {
  open: boolean;
  isOffline: boolean;
  photoSlots: DemoTargetPhotoSlot[];
  activeSlotId?: string;
  onSelectSlot: (slotId: string) => void;
  onAcceptPhoto: (
    file: File,
    slotId: string,
    options?: { keepAnyway?: boolean; recognizedComponent?: string },
  ) => void;
  onClose: () => void;
}) {
  const [checkState, setCheckState] = useState<DemoCheckState | null>(null);
  const runSeqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      runSeqRef.current += 1;
      setCheckState(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || photoSlots.length === 0) return null;

  const currentSlot = photoSlots.find((s) => s.id === activeSlotId) ?? photoSlots[0]!;
  const componentOptions = DEMO_PHOTO_OPTIONS.filter((o) => o.category === 'component');
  const faultOptions = DEMO_PHOTO_OPTIONS.filter((o) => o.category === 'fault');

  async function runRealCheckForDemoOption(option: DemoPhotoOption) {
    const seq = ++runSeqRef.current;
    const slot = currentSlot;
    setCheckState({ phase: 'checking', option, slotLabel: slot.displayLabel });

    try {
      const response = await fetch(option.assetUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      if (seq !== runSeqRef.current) return;

      const file = new File([blob], `demo-${option.fileName}`, {
        type: blob.type || 'image/jpeg',
      });

      const localReport = await analyzeImageBlob(file);
      if (seq !== runSeqRef.current) return;

      let liveResult: LiveFrameResponse | null = null;
      let liveError: string | null = null;

      if (localReport.status === 'good' && !isOffline) {
        try {
          liveResult = await requestLiveFrameCheck(
            {
              imageBase64: await blobToBase64(file),
              mimeType: file.type || 'image/jpeg',
              targets: photoSlots.map((s) => ({
                id: s.id,
                label: s.displayLabel,
                requirement: s.requirement,
              })),
              mode: 'photo-verify',
              focusItemId: slot.id,
            },
            15_000,
          );
        } catch (err) {
          liveResult = null;
          liveError = err instanceof Error ? err.message : 'Verbindungsfehler';
        }
      }

      if (seq !== runSeqRef.current) return;

      const decision = evaluateCapturedPhotoDecision({
        slotLabel: slot.displayLabel,
        localReport,
        liveResult,
        isOffline,
        liveError,
      });

      if (decision.status === 'pass') {
        setCheckState({ phase: 'pass', option, decision });
        onAcceptPhoto(file, slot.id, {
          recognizedComponent: liveResult?.component,
        });
      } else {
        setCheckState({
          phase: 'reject',
          option,
          file,
          slotId: slot.id,
          decision,
        });
      }
    } catch (err) {
      if (seq !== runSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Testbild nicht ladbar';
      setCheckState({
        phase: 'reject',
        option,
        file: new File([], `demo-${option.fileName}`, { type: 'image/jpeg' }),
        slotId: slot.id,
        decision: {
          status: 'reject',
          headline: 'Demo-Foto nicht ladbar',
          detail: msg,
          source: 'offline-local',
          reasons: ['load_error'],
        },
      });
    }
  }

  return (
    <div
      className="ap-demo-photo-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Demo-Foto für diesen Punkt auswählen"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ap-demo-photo-sheet">
        <div className="ap-demo-photo-head">
          <div className="ap-demo-photo-head-copy">
            <div className="ap-demo-photo-kicker">
              <span className="ap-eyebrow" style={{ margin: 0 }}>
                Demo · Echter Foto-Prüfweg
              </span>
              <span className="ap-demo-tag">Demo</span>
            </div>
            <h3>{currentSlot.displayLabel}</h3>
          </div>
          <button
            type="button"
            className="ap-eval-close-btn"
            onClick={onClose}
            aria-label="Demo-Foto-Auswahl schließen"
          >
            <X size={18} />
          </button>
        </div>

        {!checkState ? (
          <>
            <div className="ap-demo-photo-slot-bar">
              <label htmlFor="ap-demo-slot-select">Zielpunkt der Prüfung</label>
              <select
                id="ap-demo-slot-select"
                className="ap-demo-photo-select"
                value={currentSlot.id}
                onChange={(e) => onSelectSlot(e.target.value)}
              >
                {photoSlots.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slot.displayLabel}
                    {slot.isOpen ? ' (offen)' : ' (belegt)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="ap-demo-photo-section">
              <p className="ap-demo-photo-section-title">
                Testfotos aus Testfällen (passend oder falsches Bauteil)
              </p>
              <div className="ap-demo-photo-grid">
                {componentOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="ap-demo-photo-card"
                    onClick={() => void runRealCheckForDemoOption(opt)}
                  >
                    <div className="ap-demo-photo-thumb">
                      <img src={opt.assetUrl} alt="" loading="lazy" />
                      {opt.chip && <span className="ap-demo-photo-chip">{opt.chip}</span>}
                    </div>
                    <div className="ap-demo-photo-copy">
                      <strong>{opt.title}</strong>
                      <span>{opt.subtitle}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="ap-demo-photo-section">
              <p className="ap-demo-photo-section-title">Bewusst schlechte Aufnahmen</p>
              <div className="ap-demo-photo-grid">
                {faultOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="ap-demo-photo-card"
                    onClick={() => void runRealCheckForDemoOption(opt)}
                  >
                    <div className="ap-demo-photo-thumb">
                      <img src={opt.assetUrl} alt="" loading="lazy" />
                      {opt.chip && <span className="ap-demo-photo-chip">{opt.chip}</span>}
                    </div>
                    <div className="ap-demo-photo-copy">
                      <strong>{opt.title}</strong>
                      <span>{opt.subtitle}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : (
          <div className="ap-demo-check-view" role="status" aria-live="polite">
            <div className="ap-demo-check-preview">
              <img src={checkState.option.assetUrl} alt={checkState.option.title} />
              <span className="ap-demo-photo-chip">Demo · {checkState.option.title}</span>
            </div>

            {checkState.phase === 'checking' && (
              <div className="ap-demo-check-card">
                <div className="ap-demo-check-status-row">
                  <span className="ap-demo-check-badge is-checking" aria-hidden="true" />
                  <strong>Prüfe Schärfe &amp; Inhalt …</strong>
                </div>
                <p className="ap-demo-check-detail">
                  Lokale Bildprüfung und KI-Abgleich für „{checkState.slotLabel}“ laufen.
                </p>
              </div>
            )}

            {checkState.phase === 'pass' && (
              <div className="ap-demo-check-card">
                <div className="ap-demo-check-status-row">
                  <span className="ap-demo-check-badge is-pass" aria-hidden="true">
                    <Check size={18} strokeWidth={2.8} />
                  </span>
                  <strong>{checkState.decision.headline}</strong>
                </div>
                <p className="ap-demo-check-detail">{checkState.decision.detail}</p>
                <div className="ap-demo-check-actions">
                  <button type="button" className="ap-dark-action" onClick={onClose}>
                    <Check size={16} />
                    <span>Beleg &amp; Auswertung öffnen</span>
                  </button>
                  <button
                    type="button"
                    className="ap-light-action"
                    onClick={() => setCheckState(null)}
                  >
                    <span>Weiteres Demo-Foto testen</span>
                  </button>
                </div>
              </div>
            )}

            {checkState.phase === 'reject' && (
              <div className="ap-demo-check-card">
                <div className="ap-demo-check-status-row">
                  <span className="ap-demo-check-badge is-reject" aria-hidden="true">
                    <X size={18} strokeWidth={2.8} />
                  </span>
                  <strong>{checkState.decision.headline}</strong>
                </div>
                <p className="ap-demo-check-detail">{checkState.decision.detail}</p>
                <div className="ap-demo-check-actions">
                  <button
                    type="button"
                    className="ap-dark-action"
                    onClick={() => setCheckState(null)}
                  >
                    <RotateCcw size={15} />
                    <span>Foto neu aufnehmen</span>
                  </button>
                  {checkState.file.size > 0 && (
                    <button
                      type="button"
                      className="ap-light-action"
                      onClick={() => {
                        const keptFile = markFileAsKeptAnyway(checkState.file);
                        onAcceptPhoto(keptFile, checkState.slotId, { keepAnyway: true });
                        onClose();
                      }}
                    >
                      <span>Trotzdem behalten</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

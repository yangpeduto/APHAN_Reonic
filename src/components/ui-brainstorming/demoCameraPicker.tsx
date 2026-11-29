import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { DemoCameraFeed } from './demoCameraSource';
import roofWalkUrl from '../../../data/demo-camera/dach-rundgang.mp4';
import cellarWalkUrl from '../../../data/demo-camera/keller-rundgang.mp4';
import hakSealedUrl from '../../../data/demo-camera/hak-verplombt.mp4';
import asbestosRoofUrl from '../../../data/demo-camera/asbestdach.mp4';
import shakyUrl from '../../../data/demo-camera/verwackelt.mp4';
import darkUrl from '../../../data/demo-camera/zu-dunkel.mp4';
import wrongPartUrl from '../../../data/demo-camera/falsches-bauteil.mp4';
import roofFromBelowUrl from '../../../data/demo-camera/foto-dach-von-unten.jpg';
import roofTileUrl from '../../../data/demo-camera/foto-ziegel-nah.jpg';
import hakClosedUrl from '../../../data/demo-camera/foto-hak-geschlossen.jpg';
import hakOpenUrl from '../../../data/demo-camera/foto-hak-offen.jpg';
import meterOpenUrl from '../../../data/demo-camera/foto-zaehlerschrank-offen.jpg';
import shakyPhotoUrl from '../../../data/demo-camera/foto-verwackelt.jpg';
import darkPhotoUrl from '../../../data/demo-camera/foto-zu-dunkel.jpg';
import wrongPartPhotoUrl from '../../../data/demo-camera/foto-falsches-bauteil.jpg';
import tileShakyUrl from '../../../data/demo-camera/foto-ziegel-verwackelt.jpg';
import heatingRoomUrl from '../../../data/demo-camera/foto-heizung-uebersicht.jpg';
import nameplateUrl from '../../../data/demo-camera/foto-typenschild-nah.jpg';
import './demoPhotoPicker.css';

type TestCameraOption = DemoCameraFeed & { subtitle: string; fault?: boolean };

/** Test files for the Testkamera (data/demo-camera, from the media lab test data). */
export const TEST_CAMERA_OPTIONS: TestCameraOption[] = [
  {
    id: 'v-dach',
    kind: 'video',
    url: roofWalkUrl,
    part: 'roof',
    title: 'Dach Rundgang',
    subtitle: 'Dach, Fassade, Garten',
  },
  {
    id: 'v-keller',
    kind: 'video',
    url: cellarWalkUrl,
    part: 'meter',
    title: 'Keller Rundgang',
    subtitle: 'Zähler, Hausanschluss, Heizung',
  },
  {
    id: 'v-hak',
    kind: 'video',
    url: hakSealedUrl,
    part: 'hak',
    title: 'Hausanschluss zu',
    subtitle: 'Verplombt, ohne Ampere-Schild',
  },
  {
    id: 'v-asbest',
    kind: 'video',
    url: asbestosRoofUrl,
    part: 'roof',
    title: 'Asbestdach',
    subtitle: 'Wellplatten von unten',
  },
  {
    id: 'v-wackel',
    kind: 'video',
    url: shakyUrl,
    part: 'meter',
    title: 'Verwackelt',
    subtitle: 'Zählerschrank im Gehen',
    fault: true,
  },
  {
    id: 'v-dunkel',
    kind: 'video',
    url: darkUrl,
    part: 'meter',
    title: 'Zu dunkel',
    subtitle: 'Keller ohne Licht',
    fault: true,
  },
  {
    id: 'v-falsch',
    kind: 'video',
    url: wrongPartUrl,
    part: 'heating',
    title: 'Falsches Bauteil',
    subtitle: 'Waschmaschine statt Heizung',
    fault: true,
  },
  {
    id: 'f-dach',
    kind: 'photo',
    url: roofFromBelowUrl,
    part: 'roof',
    title: 'Dach von unten',
    subtitle: 'Übersicht vom Boden',
  },
  {
    id: 'f-ziegel',
    kind: 'photo',
    url: roofTileUrl,
    part: 'roof_tile',
    title: 'Ziegel nah',
    subtitle: 'Profil erkennbar',
  },
  {
    id: 'f-heizung',
    kind: 'photo',
    url: heatingRoomUrl,
    part: 'heating',
    title: 'Heizraum',
    subtitle: 'Therme mit Speicher',
  },
  {
    id: 'f-typenschild',
    kind: 'photo',
    url: nameplateUrl,
    part: 'heating',
    step: 1,
    title: 'Typenschild nah',
    subtitle: 'Modell, kW, Baujahr',
  },
  {
    id: 'f-hak',
    kind: 'photo',
    url: hakClosedUrl,
    part: 'hak',
    title: 'Hausanschluss zu',
    subtitle: 'Verplombt, Wert lesbar',
  },
  {
    id: 'f-zaehler',
    kind: 'photo',
    url: meterOpenUrl,
    part: 'meter',
    title: 'Zählerschrank offen',
    subtitle: 'Tür offen, von vorn',
  },
  {
    id: 'f-hak-offen',
    kind: 'photo',
    url: hakOpenUrl,
    part: 'hak',
    title: 'Hausanschluss offen',
    subtitle: 'Sicherheitsfall',
    fault: true,
  },
  {
    id: 'f-wackel',
    kind: 'photo',
    url: shakyPhotoUrl,
    part: 'meter',
    title: 'Verwackelt',
    subtitle: 'Zählerschrank unscharf',
    fault: true,
  },
  {
    id: 'f-ziegel-wackel',
    kind: 'photo',
    url: tileShakyUrl,
    part: 'roof_tile',
    title: 'Ziegel verwackelt',
    subtitle: 'Zoom vom Boden',
    fault: true,
  },
  {
    id: 'f-dunkel',
    kind: 'photo',
    url: darkPhotoUrl,
    part: 'meter',
    title: 'Zu dunkel',
    subtitle: 'Keller ohne Licht',
    fault: true,
  },
  {
    id: 'f-falsch',
    kind: 'photo',
    url: wrongPartPhotoUrl,
    part: 'roof',
    title: 'Falsches Bauteil',
    subtitle: 'Heizung statt Dach',
    fault: true,
  },
];

/** Picks a test video or photo; the guided camera then uses it as its live feed. */
export function DemoCameraPicker({
  open,
  onPick,
  onClose,
}: {
  open: boolean;
  onPick: (feed: DemoCameraFeed) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const sections: { title: string; options: TestCameraOption[] }[] = [
    {
      title: 'Testvideos',
      options: TEST_CAMERA_OPTIONS.filter((o) => o.kind === 'video' && !o.fault),
    },
    {
      title: 'Testfotos',
      options: TEST_CAMERA_OPTIONS.filter((o) => o.kind === 'photo' && !o.fault),
    },
    { title: 'Bewusst schlechte Aufnahmen', options: TEST_CAMERA_OPTIONS.filter((o) => o.fault) },
  ];

  return (
    <div
      className="ap-demo-photo-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Testkamera: Testdatei auswählen"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ap-demo-photo-sheet">
        <div className="ap-demo-photo-head">
          <div className="ap-demo-photo-head-copy">
            <div className="ap-demo-photo-kicker">
              <span className="ap-eyebrow" style={{ margin: 0 }}>
                Demo · Echter Kamera-Prüfweg
              </span>
              <span className="ap-demo-tag">Demo</span>
            </div>
            <h3>Testkamera</h3>
          </div>
          <button
            type="button"
            className="ap-eval-close-btn"
            onClick={onClose}
            aria-label="Testkamera schließen"
          >
            <X size={18} />
          </button>
        </div>

        {sections.map((section) => (
          <div key={section.title} className="ap-demo-photo-section">
            <p className="ap-demo-photo-section-title">{section.title}</p>
            <div className="ap-demo-photo-grid">
              {section.options.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="ap-demo-photo-card"
                  onClick={() => onPick(opt)}
                >
                  <div className="ap-demo-photo-thumb">
                    {opt.kind === 'video' ? (
                      <video src={`${opt.url}#t=1`} muted playsInline preload="metadata" />
                    ) : (
                      <img src={opt.url} alt="" loading="lazy" />
                    )}
                    <span className="ap-demo-photo-chip">
                      {opt.kind === 'video' ? 'Video' : 'Foto'}
                    </span>
                  </div>
                  <div className="ap-demo-photo-copy">
                    <strong>{opt.title}</strong>
                    <span>{opt.subtitle}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

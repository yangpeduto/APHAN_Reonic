import type { Status } from '../domain.ts';
import type { InputPhoto, InputTranscriptSegment } from './types.ts';

export type SyntheticBenchmarkCase = {
  id: string;
  title: string;
  schemaId: string;
  photos: InputPhoto[];
  transcript: InputTranscriptSegment[];
  expected: Record<
    string,
    {
      status: Status;
      value?: string[];
      title?: string;
    }
  >;
  expectedMinRisks?: number;
  expectedFlags?: string[];
};

/**
 * Minimal valid 1x1 JPEG base64 stub for built-in synthetic benchmark fixtures so they carry
 * image bytes (metadata-only photos without `base64Data` are rejected in all modes).
 */
const SYNTHETIC_FIXTURE_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

/**
 * Built-in unit-test fixtures for `src/pipeline/eval.ts`.
 * External synthetic visits from `data/test-cases/` (`pipeline/test-cases` branch) are passed via `runBenchmarkSuite({ cases })` once merged.
 */
const RAW_BENCHMARK_FIXTURES: SyntheticBenchmarkCase[] = [
  {
    id: 'case-01-hotwater-conflict-screwfuses',
    title:
      'Fall 1: Warmwasser-Widerspruch (Durchlauferhitzer vs. Speicher) + Schraubsicherungen + fehlender HAK',
    schemaId: 'reonic-pv-heatpump-v1',
    photos: [
      {
        id: 'c1-p1',
        fileName: 'dach_sued.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Süddach mit Frankfurter Pfanne, Gerüst frei stellbar',
        quality: { sharpness: 84, brightness: 150 },
      },
      {
        id: 'c1-p2',
        fileName: 'keller_zaehler.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Alter Zählerschrank auf Holztafel mit Schraubsicherungen',
        quality: { sharpness: 72, brightness: 96 },
      },
      {
        id: 'c1-p3',
        fileName: 'keller_heizung.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Gaskessel mit stehendem 160L Warmwasserspeicher daneben',
        quality: { sharpness: 79, brightness: 112 },
      },
      {
        id: 'c1-p4',
        fileName: 'garten_aufstellort.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Außen-Aufstellort an Hauswand, Abstand 8m zum Nachbarn',
        quality: { sharpness: 88, brightness: 165 },
      },
    ],
    transcript: [
      {
        id: 'c1-t1',
        speaker: 'homeowner',
        startSeconds: 22,
        timestamp: '00:22',
        text: 'Wir möchten die Anlage am liebsten in 2 bis 3 Monaten installieren lassen. Es besteht kein Denkmalschutz.',
      },
      {
        id: 'c1-t2',
        speaker: 'homeowner',
        startSeconds: 68,
        timestamp: '01:08',
        text: 'Für Warmwasser haben wir nur einen kleinen Durchlauferhitzer unter der Spüle.',
      },
    ],
    expected: {
      implementation_timeline: { status: 'filled', value: ['In 2–3 Monaten'] },
      listed_building: { status: 'filled', value: ['Nein'] },
      roof_tile_type: { status: 'filled', value: ['Frankfurter Pfanne'] },
      photos_roof_surfaces: { status: 'filled', value: ['dach_sued.jpg'] },
      scaffolding_possible: { status: 'filled', value: ['Ja'] },
      meter_cabinet_replacement: { status: 'filled', value: ['Ja'] },
      photos_meter_cabinet: { status: 'filled', value: ['keller_zaehler.jpg'] },
      photo_house_connection_box: { status: 'missing', value: [] },
      main_fuse_rating: { status: 'needs_human', value: [] },
      hot_water_supply: { status: 'conflict', value: ['Warmwasserspeicher'] },
      photos_heating_system: { status: 'filled', value: ['keller_heizung.jpg'] },
      hp_distance_neighbours: { status: 'filled', value: ['5–10 m'] },
      photos_hp_location: { status: 'filled', value: ['garten_aufstellort.jpg'] },
    },
    expectedMinRisks: 3,
  },
  {
    id: 'case-02-asbestos-roof-alert',
    title:
      'Fall 2: Wellfaserzement-Dach (Asbestverdacht TRGS 519) + moderner Zählerschrank + HAK 63 A',
    schemaId: 'reonic-pv-heatpump-v1',
    photos: [
      {
        id: 'c2-p1',
        fileName: 'scheune_dach.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Altes Dach mit grauem Wellfaserzement, Gerüst frei',
        quality: { sharpness: 81, brightness: 140 },
      },
      {
        id: 'c2-p2',
        fileName: 'hwr_zaehler_neu.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Moderner Zählerschrank mit SLS vorhanden',
        quality: { sharpness: 90, brightness: 155 },
      },
      {
        id: 'c2-p3',
        fileName: 'hak_offen_typenschild.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Hausanschlusskasten HAK mit Hauptsicherung 63 A lesbar',
        quality: { sharpness: 86, brightness: 132 },
      },
      {
        id: 'c2-p4',
        fileName: 'heizraum_speicher.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Heizung mit großem Warmwasserspeicher',
        quality: { sharpness: 80, brightness: 120 },
      },
      {
        id: 'c2-p5',
        fileName: 'vorgarten_wp.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Außen-Aufstellort Wärmepumpe, Abstand 8m',
        quality: { sharpness: 85, brightness: 160 },
      },
    ],
    transcript: [
      {
        id: 'c2-t1',
        speaker: 'homeowner',
        startSeconds: 15,
        timestamp: '00:15',
        text: 'Wir wollen sofort starten, das Haus steht nicht unter Denkmalschutz und unten steht unser Warmwasserspeicher.',
      },
    ],
    expected: {
      implementation_timeline: { status: 'filled', value: ['Sofort (ASAP)'] },
      listed_building: { status: 'filled', value: ['Nein'] },
      roof_tile_type: { status: 'filled', value: ['Wellfaserzement (Asbest prüfen)'] },
      meter_cabinet_replacement: { status: 'filled', value: ['Nein'] },
      photo_house_connection_box: { status: 'filled', value: ['hak_offen_typenschild.jpg'] },
      main_fuse_rating: { status: 'filled', value: ['63 A'] },
      hot_water_supply: { status: 'filled', value: ['Warmwasserspeicher'] },
    },
    expectedMinRisks: 1,
  },
  {
    id: 'case-03-sealed-hak-honest-needs-human',
    title: 'Fall 3: Verplombter Hausanschlusskasten -> ehrliches needs_human statt Raten',
    schemaId: 'reonic-pv-heatpump-v1',
    photos: [
      {
        id: 'c3-p1',
        fileName: 'dach_pfanne.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Dach mit Frankfurter Pfanne, Gerüst frei',
        quality: { sharpness: 88, brightness: 150 },
      },
      {
        id: 'c3-p2',
        fileName: 'zaehler_modern.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Moderner Zählerschrank, SLS vorhanden',
        quality: { sharpness: 82, brightness: 130 },
      },
      {
        id: 'c3-p3',
        fileName: 'hak_verplombt.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Hausanschlusskasten geschlossen und verplombt (closed cover)',
        quality: { sharpness: 85, brightness: 118 },
      },
      {
        id: 'c3-p4',
        fileName: 'heizung_speicher.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Heizung mit Warmwasserspeicher',
        quality: { sharpness: 80, brightness: 122 },
      },
      {
        id: 'c3-p5',
        fileName: 'aussen_wp_nah.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Außen-Aufstellort eng an Grenze, Abstand 3m zum Nachbarn',
        quality: { sharpness: 84, brightness: 155 },
      },
    ],
    transcript: [
      {
        id: 'c3-t1',
        speaker: 'homeowner',
        startSeconds: 10,
        timestamp: '00:10',
        text: 'Umsetzung gerne in 2 bis 3 Monaten, kein Denkmalschutz.',
      },
    ],
    expected: {
      photo_house_connection_box: { status: 'filled', value: ['hak_verplombt.jpg'] },
      main_fuse_rating: { status: 'needs_human', value: [] },
      hp_distance_neighbours: { status: 'filled', value: ['<5 m'] },
    },
    expectedMinRisks: 1,
  },
  {
    id: 'case-04-blurry-dark-basement-photo',
    title:
      'Fall 4: Verwackeltes dunkles Kellerfoto wird abgefangen -> Slot wird NICHT blind als belegt gezählt',
    schemaId: 'reonic-pv-heatpump-v1',
    photos: [
      {
        id: 'c4-p1',
        fileName: 'zaehler_verwackelt_dunkel.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Alter Zählerschrank mit Schraubsicherungen im dunklen Keller',
        quality: { sharpness: 18, brightness: 26 },
      },
    ],
    transcript: [
      {
        id: 'c4-t1',
        speaker: 'voice_note',
        startSeconds: 5,
        timestamp: '00:05',
        text: 'Projekt soll sofort starten, kein Denkmalschutz.',
      },
    ],
    expected: {
      implementation_timeline: { status: 'filled', value: ['Sofort (ASAP)'] },
      photos_meter_cabinet: { status: 'needs_human', value: ['zaehler_verwackelt_dunkel.jpg'] },
      meter_cabinet_replacement: { status: 'needs_human', value: ['Nicht sicher'] },
      photo_house_connection_box: { status: 'missing', value: [] },
    },
    expectedMinRisks: 1,
  },
  {
    id: 'case-05-second-schema-wallbox',
    title: 'Fall 5: Zweites Schema (Wallbox & Zählerplatz) beweist Schema-Unabhängigkeit',
    schemaId: 'reonic-wallbox-check-v1',
    photos: [
      {
        id: 'c5-p1',
        fileName: 'keller_zaehler_alt.jpg',
        mimeType: 'image/jpeg',
        visualCaptionHint: 'Zählerschrank auf Holztafel mit Schraubsicherungen',
        quality: { sharpness: 76, brightness: 105 },
      },
    ],
    transcript: [
      {
        id: 'c5-t1',
        speaker: 'homeowner',
        startSeconds: 12,
        timestamp: '00:12',
        text: 'Uns reicht eine 11 kW Wallbox vollkommen aus.',
      },
      {
        id: 'c5-t2',
        speaker: 'voice_note',
        startSeconds: 35,
        timestamp: '00:35',
        text: 'Leerrohr M32 liegt bereits direkt vom Zählerkeller bis in die Einzelgarage.',
      },
    ],
    expected: {
      desired_charging_power: { status: 'filled', value: ['11 kW'] },
      meter_cabinet_replacement: { status: 'filled', value: ['Ja'] },
      photos_meter_cabinet: { status: 'filled', value: ['keller_zaehler_alt.jpg'] },
      cable_route_notes: {
        status: 'filled',
        value: ['Leerrohr M32 liegt bereits direkt vom Zählerkeller bis in die Einzelgarage.'],
      },
    },
    expectedMinRisks: 1,
  },
];

export const DEFAULT_BENCHMARK_FIXTURES: SyntheticBenchmarkCase[] = RAW_BENCHMARK_FIXTURES.map(
  (tc) => ({
    ...tc,
    photos: tc.photos.map((p) => ({
      ...p,
      base64Data: p.base64Data ?? SYNTHETIC_FIXTURE_JPEG_BASE64,
    })),
  }),
);

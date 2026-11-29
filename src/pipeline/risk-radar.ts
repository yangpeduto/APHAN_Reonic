import { flattenChecklistItems } from './schema.ts';
import type {
  ChecklistSchema,
  InconsistencyFinding,
  InputTranscriptSegment,
  NormCitation,
  PhotoFactObservation,
  PhotoTriageItem,
  PipelineItemResult,
  RiskCategory,
  RiskLevel,
  RiskRadarItem,
} from './types.ts';
import { parsePassageMinDimensionsCm } from './verifier.ts';

export type NormTopic =
  | 'asbestos'
  | 'meter_cabinet'
  | 'hak_tab'
  | 'main_fuse_diversity'
  | 'scaffolding'
  | 'beaver_tail'
  | 'heat_pump_noise'
  | 'hot_water_tank'
  | 'inconsistency'
  | 'heritage_protection'
  | 'narrow_access'
  | 'solar_thermal'
  | 'existing_pv';

export type NormLookupFn = (topic: NormTopic) => Promise<NormCitation>;

const CURATED_CITATIONS: Record<NormTopic, NormCitation> = {
  asbestos: {
    normCode: 'TRGS 519 / GefStoffV',
    title: 'TRGS 519: Asbest bei Abbruch-, Sanierungs- oder Instandhaltungsarbeiten',
    url: 'https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519',
    snippet:
      'Auf asbesthaltigen Wellfaserzementdächern (Eternit vor 1993) sind PV-Montage und Überdeckung ohne vorherige TRGS-519-Dachsanierung verboten.',
    source: 'curated-fallback',
  },
  meter_cabinet: {
    normCode: 'VDE-AR-N 4100',
    title: 'VDE-AR-N 4100: Technische Anschlussregeln Niederspannung (Zählerplätze)',
    url: 'https://www.vde.com/de/fnn/themen/tar/tar-niederspannung-vde-ar-n-4100',
    snippet:
      'Alte Zählertafeln auf Holzuntergrund oder mit Diazed-Schraubsicherungen ohne SLS, Überspannungsschutz Typ 1+2 und APZ müssen bei PV/WP/Wallbox ersetzt werden.',
    source: 'curated-fallback',
  },
  hak_tab: {
    normCode: 'TAB Niederspannung / BDEW',
    title: 'Technische Anschlussbedingungen (TAB): Hausanschlusskasten & Hauptstromversorgung',
    url: 'https://www.bdew.de/energie/technische-anschlussbedingungen-tab/',
    snippet:
      'Für die Leistungsbilanz von PV, Wärmepumpe und Wallbox muss der Hausanschlusskasten (HAK) vor Angebotsfreigabe dokumentiert sein (Plombe nicht öffnen).',
    source: 'curated-fallback',
  },
  main_fuse_diversity: {
    normCode: 'VDE-AR-N 4100 / § 14a EnWG',
    title: 'VDE-AR-N 4100 & § 14a EnWG: Dauerstrombetrieb > 32 A (Wärmepumpe + Wallbox + PV)',
    url: 'https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/Aktuelles_enwg/SteuerbareVerbrauchseinrichtungen/start.html',
    snippet:
      'Ein 3x-35A-Alt-HAK reicht für gleichzeitigen Dauerbetrieb von Wärmepumpe und 11-kW-Wallbox (> 32 A Dauerlast) nicht ohne dynamisches §-14a-Lastmanagement (EMS) bzw. 63-A-Leistungserhöhung.',
    source: 'curated-fallback',
  },
  scaffolding: {
    normCode: 'TRBS 2121 / DGUV Vorschrift 38',
    title: 'TRBS 2121 & DIN 4420: Absturzsicherung und Überbauung von Glas-Wintergärten',
    url: 'https://www.baua.de/DE/Angebote/Regelwerk/TRBS/TRBS-2121',
    snippet:
      'Blockiert ein Wintergarten die Fassadenstellfläche unter der Traufe (> 3 m Absturzhöhe), ist ein Sonder-/Überbrückungsgerüst mit Gitterträgern erforderlich.',
    source: 'curated-fallback',
  },
  beaver_tail: {
    normCode: 'ZVDH Fachregeln Dachdeckungen',
    title: 'ZVDH-Merkblatt Solartechnik für Dach und Wand: Biberschwanz-Doppeldeckung',
    url: 'https://www.zvdh.de/',
    snippet:
      'Bei Biberschwanzziegeln in Doppeldeckung sind Blechformziegel unter den Dachhaken einzuplanen, um Ziegelbruch und Regeneintritt dauerhaft zu verhindern.',
    source: 'curated-fallback',
  },
  heat_pump_noise: {
    normCode: 'TA Lärm / R290 Schutzbereich',
    title: 'TA Lärm & Leitfaden Schallschutz bei Luft-Wärmepumpen',
    url: 'https://www.umweltbundesamt.de/themen/verkehr-laerm/laermwirkung/waermepumpen',
    snippet:
      'Bei weniger als 5 m Abstand zum Nachbargebäude sind Nacht-Immissionsrichtwerte (35 bis 40 dB(A)) sowie R290-Schutzabstände zu Öffnungen/Lichtschächten vorab zu prüfen.',
    source: 'curated-fallback',
  },
  hot_water_tank: {
    normCode: 'VDI 4645',
    title: 'VDI 4645: Heizungsanlagen mit Wärmepumpen in Ein- und Mehrfamilienhäusern',
    url: 'https://www.vdi.de/richtlinien/details/vdi-4645',
    snippet:
      'Für effizienten Wärmepumpenbetrieb muss geklärt sein, ob ein wärmepumpentauglicher Trinkwarmwasserspeicher aktiv eingebunden ist oder neu eingeplant werden muss.',
    source: 'curated-fallback',
  },
  inconsistency: {
    normCode: 'VOB/B & BGB § 631',
    title: 'VOB/B: Klärung widersprüchlicher Bestandsangaben vor verbindlicher Angebotsfreigabe',
    url: 'https://www.gesetze-im-internet.de/bgb/__631.html',
    snippet:
      'Widersprüche zwischen Kundenaussagen, Begehungsfotos oder technischen Checklistenfeldern sind vor Angebotslegung aufzulösen, um Nachträge und Baustellenstillstand zu vermeiden.',
    source: 'curated-fallback',
  },
  heritage_protection: {
    normCode: '§ 2 EEG / LandesdenkmalschutzG',
    title: '§ 2 EEG & Denkmalschutz: Genehmigungspflicht bei PV auf geschützten Fassaden/Dächern',
    url: 'https://www.gesetze-im-internet.de/eeg_2014/__2.html',
    snippet:
      'Bei Einzel- oder Ensembleschutz ist eine denkmalrechtliche Erlaubnis erforderlich; Auflagen (z. B. matte Vollblack- oder Indachmodule) verlängern die Vorlaufzeit und beeinflussen die Kalkulation.',
    source: 'curated-fallback',
  },
  narrow_access: {
    normCode: 'VDI 4645 / Einbringung',
    title: 'VDI 4645: Einbringmaße und Aufstellraum für Wärmepumpen-Innengeräte & Speicher',
    url: 'https://www.vdi.de/richtlinien/details/vdi-4645',
    snippet:
      'Durchgangsbreiten unter 70 cm oder lichte Höhen unter 185 cm verhindern den Standardtransport von Innengerät/Speicher und erfordern Split-Geräte, Demontage oder Sondertransport.',
    source: 'curated-fallback',
  },
  solar_thermal: {
    normCode: 'VDI 4645 / GEG',
    title: 'VDI 4645 & GEG: Bestandskollektoren (Solarthermie) bei PV- & Wärmepumpenplanung',
    url: 'https://www.vdi.de/richtlinien/details/vdi-4645',
    snippet:
      'Vorhandene Solarthermie-Kollektoren reduzieren die nutzbare PV-Dachfläche und erfordern vor Angebotsfreigabe die Entscheidung zwischen Rückbau oder hydraulischer Einbindung (bivalenter Speicher).',
    source: 'curated-fallback',
  },
  existing_pv: {
    normCode: 'VDE-AR-N 4105 / MaStR',
    title:
      'VDE-AR-N 4105 & Marktstammdatenregister: Bestands-PV inkl. Steckersolargeräte (Balkonkraftwerk)',
    url: 'https://www.marktstammdatenregister.de/',
    snippet:
      'Bestehende PV-Anlagen inkl. 800-W-Steckersolargeräten und 2.8.0-Zweirichtungszähler müssen bei Netzanschlussbegehren, Messkonzept und Leistungsbilanz berücksichtigt werden.',
    source: 'curated-fallback',
  },
};

export function getDefaultCitation(topic: NormTopic): NormCitation {
  return CURATED_CITATIONS[topic] ?? CURATED_CITATIONS.meter_cabinet;
}

type PendingRisk = {
  id: string;
  code: string;
  level: RiskLevel;
  category: RiskCategory;
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  costBasis: 'vz-rlp-2026-median' | 'dach-guideline' | 'baseline';
  relatedItemId?: string;
  normTopic: NormTopic;
};

function resolveWithCap(
  resolveNorm: NormLookupFn,
  topic: NormTopic,
  timeoutMs = 3500,
): Promise<NormCitation> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(getDefaultCitation(topic)), timeoutMs);
    resolveNorm(topic)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(getDefaultCitation(topic));
      });
  });
}

/**
 * F3: Schema-agnostic Euro Risk Radar (works on both Reonic's English UUID schema and German schemas)
 * Uses linear O(n) substring predicates (zero polynomial regexes!) for Aikido SAST cleanliness.
 * Guarantees `risks[].level` is ALWAYS `'high' | 'medium' | 'low'` and `risks[].code` matches standardized flags.
 */
export async function buildEuroRiskRadar(params: {
  items: PipelineItemResult[];
  schema?: ChecklistSchema;
  photoFacts: PhotoFactObservation[];
  photoTriage?: PhotoTriageItem[];
  transcript?: InputTranscriptSegment[];
  inconsistencies?: InconsistencyFinding[];
  lookupNorm?: NormLookupFn;
}): Promise<{ risks: RiskRadarItem[]; totalRiskMinEur: number; totalRiskMaxEur: number }> {
  const {
    items,
    schema,
    photoFacts,
    photoTriage = [],
    transcript = [],
    inconsistencies = [],
    lookupNorm,
  } = params;
  const resolveNorm: NormLookupFn = lookupNorm ?? (async (t) => getDefaultCitation(t));
  const pending: PendingRisk[] = [];

  const hazardSet = new Set(photoFacts.flatMap((f) => f.hazardTags ?? []));
  // Derive risk text ONLY from verified photo facts and non-Image checklist items —
  // never from caller-controlled photo filenames or unverified triage captions.
  const allObsText = [
    ...photoFacts.map((f) => f.observation),
    ...items.filter((i) => i.type !== 'Image').map((i) => `${i.value.join(' ')} ${i.note}`),
  ]
    .join(' \n ')
    .toLowerCase();
  const transcriptText = transcript
    .map((s) => s.text)
    .join(' \n ')
    .toLowerCase();

  const findItem = (pred: (id: string, label: string, item: PipelineItemResult) => boolean) =>
    items.find((i) => pred(i.id.toLowerCase(), i.label.toLowerCase(), i));

  const isYes = (vals: string[]) =>
    vals.some((v) => {
      const t = v.trim().toLowerCase();
      return t === 'yes' || t === 'ja';
    });
  const isNo = (vals: string[]) =>
    vals.some((v) => {
      const t = v.trim().toLowerCase();
      return t === 'no' || t === 'nein';
    });

  // 1. Outdated meter cabinet -> MC_FULL_REPLACEMENT_MANDATORY
  // Anchor: Verbraucherzentrale Rheinland-Pfalz (2026, n=160 heat-pump offers): median 2,966 EUR.
  const meterItem = findItem(
    (id, label, it) =>
      it.type === 'Radio' &&
      (id === 'meter_cabinet_replacement' ||
        (label.includes('meter cabinet') && label.includes('replace')) ||
        (label.includes('zählerschrank') && label.includes('ersetz'))),
  );
  const meterReplacementYes =
    hazardSet.has('old_meter_cabinet_screw_fuses') ||
    (meterItem?.status === 'filled' && isYes(meterItem.value));

  if (meterReplacementYes) {
    pending.push({
      id: 'risk-meter-cabinet',
      code: 'MC_FULL_REPLACEMENT_MANDATORY',
      level: 'high',
      category: 'meter_cabinet',
      title: 'Kompletttausch des Zählerschranks einplanen (Schraubsicherungen / Holztafel)',
      explanation:
        'Veraltete Zählertafel mit Diazed-Schraubsicherungen/Ferraris-Zähler ohne SLS, Typ-1+2-ÜSS und APZ erkannt. Kompletttausch nach VDE-AR-N 4100 zwingend vor Montage einplanen (Orientierungsspanne auf Basis VZ RLP 2026: Median 2.966 € aus 34 ausgewiesenen von 160 WP-Angeboten; pro Betrieb konfigurierbar).',
      costMinEur: 2500,
      costMaxEur: 4500,
      costBasis: 'vz-rlp-2026-median',
      relatedItemId: meterItem?.id ?? 'meter_cabinet_replacement',
      normTopic: 'meter_cabinet',
    });
  }

  // 2. Main fuse / HAK bottleneck for Heat Pump + Wallbox + PV -> MAIN_FUSE_BOTTLENECK_DIVERSITY
  const mainFuseItem = findItem(
    (id, label) =>
      id === 'main_fuse_rating' || label.includes('hauptsicherung') || label.includes('main fuse'),
  );
  const enwgItem = findItem((_id, label) => label.includes('14a enwg'));
  const wishesItem = findItem(
    (id, label) =>
      id === 'desired_charging_power' ||
      label.includes('customer wishes') ||
      label.includes('ladeleistung'),
  );
  const hakPhotoItemForLink = findItem(
    (id, label, it) =>
      it.type === 'Image' &&
      (id === 'photo_house_connection_box' ||
        label.includes('service connection box') ||
        label.includes('house connection box') ||
        label.includes('hausanschlusskasten')),
  );

  const hasSmallHakFuse =
    hazardSet.has('main_fuse_35a_bottleneck') ||
    Boolean(mainFuseItem?.value.some((v) => /\b(?:25|35|40)\s*a\b/i.test(v))) ||
    allObsText.includes('3x 35a') ||
    allObsText.includes('3x35a') ||
    allObsText.includes('35a') ||
    allObsText.includes('35 a') ||
    allObsText.includes('35 amps') ||
    transcriptText.includes('3x 35a') ||
    transcriptText.includes('35 amps') ||
    transcriptText.includes('63a hak upgrade');

  const hasHighContinuousLoad =
    enwgItem?.status === 'filled' ||
    Boolean(
      wishesItem?.value.some((v) => {
        const lv = v.toLowerCase();
        return lv.includes('wallbox') || lv.includes('11 kw') || lv.includes('22 kw');
      }),
    ) ||
    transcriptText.includes('wallbox') ||
    transcriptText.includes('11 kilowatt') ||
    transcriptText.includes('11 kw') ||
    transcriptText.includes('22 kw') ||
    transcriptText.includes('14a enwg');

  if (
    hazardSet.has('main_fuse_35a_bottleneck') ||
    (hasSmallHakFuse && (hasHighContinuousLoad || meterReplacementYes))
  ) {
    pending.push({
      id: 'risk-main-fuse-bottleneck',
      code: 'MAIN_FUSE_BOTTLENECK_DIVERSITY',
      level: 'high',
      category: 'main_fuse_bottleneck',
      title: 'Hausanschluss / Hauptsicherung (3x 35A) zu knapp für Wärmepumpe + Wallbox',
      explanation:
        'Alter HAK mit 3x 35A ist für gleichzeitigen Dauerstrombetrieb (> 32 A) von Wärmepumpe + 11-kW-Wallbox + PV ein Engpass. Dynamisches §-14a-EnWG-Lastmanagement (EMS/EEBUS) und VNB-Leistungserhöhung auf 63 A einplanen (DACH-Richtwert, betriebsabhängig konfigurierbar).',
      costMinEur: 1000,
      costMaxEur: 3000,
      costBasis: 'dach-guideline',
      relatedItemId: enwgItem?.id ?? mainFuseItem?.id ?? hakPhotoItemForLink?.id,
      normTopic: 'main_fuse_diversity',
    });
  }

  // 3. Corrugated fibre cement / Asbestos roof -> ASBESTOS_SUSPECT
  const roofItem = findItem(
    (id, label, it) =>
      it.type === 'Radio' &&
      (id === 'roof_tile_type' ||
        label === 'tile type' ||
        label.includes('roof tile') ||
        label.includes('roof covering') ||
        label.includes('dacheindeckung')),
  );
  const buildingInfoItem = findItem((_id, label) =>
    label.includes('more information about the building'),
  );
  const hasAsbestosKeyword = (s: string) =>
    s.includes('wellfaser') ||
    s.includes('fibre-cement') ||
    s.includes('fibre cement') ||
    s.includes('fibre_cement') ||
    s.includes('asbest') ||
    s.includes('eternit');

  const hasAsbestos =
    hazardSet.has('corrugated_fibre_cement_asbestos') ||
    Boolean(roofItem?.value.some((v) => hasAsbestosKeyword(v.toLowerCase()))) ||
    Boolean(buildingInfoItem?.value.some((v) => hasAsbestosKeyword(v.toLowerCase()))) ||
    hasAsbestosKeyword(allObsText) ||
    hasAsbestosKeyword(transcriptText) ||
    transcriptText.includes('corrugated sheets from 1978');

  if (hasAsbestos) {
    pending.push({
      id: 'risk-asbestos-roof',
      code: 'ASBESTOS_SUSPECT',
      level: 'high',
      category: 'asbestos_roof',
      title: 'Asbestverdacht Wellfaserzementdach: Montageverbot vor Freigabe',
      explanation:
        'Verwitterte Wellfaserzementplatten (Eternit-Verdacht vor 1993) erkannt. Nach GefStoffV / TRGS 519 gilt Überdeckungs- und Bohrverbot: Laborprobe und zertifizierte Dachsanierung vor PV-Montage zwingend (DACH-Richtwert, stark dachflächenabhängig).',
      costMinEur: 2400,
      costMaxEur: 6500,
      costBasis: 'dach-guideline',
      relatedItemId: roofItem?.id ?? 'roof_tile_type',
      normTopic: 'asbestos',
    });
  }

  // 4. Blocked / complex scaffolding -> SCAFFOLDING_COMPLEX
  const scaffoldingItem = findItem(
    (id, label, it) =>
      it.type === 'Radio' &&
      (id === 'scaffolding_possible' ||
        label.includes('can scaffolding be put up') ||
        (label.includes('gerüst') && (label.includes('stellbar') || label.includes('gestellt')))),
  );
  if (
    hazardSet.has('scaffolding_blocked_conservatory') ||
    (scaffoldingItem?.status === 'filled' && isNo(scaffoldingItem.value))
  ) {
    pending.push({
      id: 'risk-scaffolding-complex',
      code: 'SCAFFOLDING_COMPLEX',
      level: 'high',
      category: 'scaffolding',
      title: 'Standardgerüst blockiert (Wintergarten / Hindernis): Sondergerüst nötig',
      explanation:
        'Kein regulärer Gerüstaufbau an der Traufseite möglich (z. B. Glas-Wintergarten direkt unter der Traufe). Überbrückungs-/Sondergerüst vorab einkalkulieren (DACH-Richtwert, betriebsabhängig konfigurierbar).',
      costMinEur: 1200,
      costMaxEur: 2500,
      costBasis: 'dach-guideline',
      relatedItemId: scaffoldingItem?.id ?? 'scaffolding_possible',
      normTopic: 'scaffolding',
    });
  }

  // 5. Missing HAK electrical evidence -> MISSING_ELECTRICAL_EVIDENCE
  const hakItem = hakPhotoItemForLink;
  const meterPhotoItem = findItem(
    (id, label, it) =>
      it.type === 'Image' &&
      (id === 'photo_meter_cabinet' ||
        id === 'photos_meter_cabinet' ||
        label.includes('photos of the meter cabinet') ||
        label.includes('fotos vom zählerschrank')),
  );
  const hakExplicitlyBlockedOrRequired =
    Boolean(hakItem?.required) ||
    (meterPhotoItem !== undefined && meterPhotoItem.status !== 'filled') ||
    transcriptText.includes('moving boxes') ||
    (transcriptText.includes('service connection box') && transcriptText.includes('blocked')) ||
    (transcriptText.includes('hausanschlusskasten') && transcriptText.includes('fehlt'));

  if (
    hakItem &&
    !hakItem.hiddenByCondition &&
    hakItem.status === 'missing' &&
    hakExplicitlyBlockedOrRequired
  ) {
    pending.push({
      id: 'risk-missing-hak',
      code: 'MISSING_ELECTRICAL_EVIDENCE',
      level: 'high',
      category: 'missing_hak',
      title: 'Pflichtbeleg Hausanschlusskasten (HAK) fehlt: Zweitanfahrt vermeiden',
      explanation:
        'Kein Foto vom Hausanschlusskasten vorhanden. Ohne HAK-Absicherung droht Rückfrage im Innendienst oder Zweitanfahrt. Direkt per SMS beim Kunden anfordern (Plombe nicht öffnen; Anfahrtskosten als DACH-Richtwert).',
      costMinEur: 220,
      costMaxEur: 350,
      costBasis: 'dach-guideline',
      relatedItemId: hakItem.id,
      normTopic: 'hak_tab',
    });
  }

  // 6. Blurry / unreadable photo quality -> POOR_PHOTO_QUALITY_BLURRY
  const blurryPhotos = photoTriage.filter(
    (t) =>
      !t.qualityPassed ||
      t.qualityIssues.includes('blurry') ||
      t.qualityIssues.includes('too_dark'),
  );
  const qualityCheckItem = findItem(
    (_id, label) => label === 'photo quality check' || label.includes('fotoqualität'),
  );
  if (
    blurryPhotos.length > 0 ||
    (qualityCheckItem?.status === 'needs_human' && qualityCheckItem.evidence.length > 0)
  ) {
    const allDark =
      blurryPhotos.length > 0 &&
      blurryPhotos.every(
        (b) => b.qualityIssues.includes('too_dark') && !b.qualityIssues.includes('blurry'),
      );
    const allBlur =
      blurryPhotos.length > 0 &&
      blurryPhotos.every(
        (b) => b.qualityIssues.includes('blurry') && !b.qualityIssues.includes('too_dark'),
      );
    const qualityTitle = allDark
      ? 'Foto zu dunkel: Neuaufnahme nötig'
      : allBlur
        ? 'Foto unscharf: Neuaufnahme nötig'
        : 'Foto nicht lesbar: Neuaufnahme nötig';
    pending.push({
      id: 'risk-blurry-photo',
      code: 'POOR_PHOTO_QUALITY_BLURRY',
      level: 'high',
      category: 'photo_quality',
      title: qualityTitle,
      explanation:
        'Verwackelte oder zu dunkle Aufnahme verhindert sicheres Ablesen von Zählernummer, SLS und Sicherungen. Es wurden keine Werte geraten; bitte Foto neu aufnehmen (DACH-Richtwert für Nacharbeit oder Zweitanfahrt).',
      costMinEur: 180,
      costMaxEur: 320,
      costBasis: 'dach-guideline',
      relatedItemId: qualityCheckItem?.id ?? meterPhotoItem?.id,
      normTopic: 'meter_cabinet',
    });
  }

  // 7. Hot water conflict -> CONFLICT_HOT_WATER_SUPPLY
  const hwItem = findItem(
    (id, label) =>
      id === 'hot_water_supply' ||
      label.includes('how is hot water supplied') ||
      label.includes('warmwasser'),
  );
  if (hwItem && hwItem.status === 'conflict') {
    pending.push({
      id: 'risk-hotwater-conflict',
      code: 'CONFLICT_HOT_WATER_SUPPLY',
      level: 'high',
      category: 'hot_water_conflict',
      title: 'Widerspruch Warmwasserbereitung (Kundenaussage ↔ Kellerfoto)',
      explanation:
        'Kundenaussage und Kellerfoto widersprechen sich bei der Warmwasserbereitung. Ungeklärte Speicheranbindung führt zu falschem Hydraulikschema im Angebot (DACH-Richtwert für Nachrüstung/Umplanung).',
      costMinEur: 1200,
      costMaxEur: 2200,
      costBasis: 'dach-guideline',
      relatedItemId: hwItem.id,
      normTopic: 'hot_water_tank',
    });
  }

  // 8. Heat pump neighbour distance < 5 m -> WP_NOISE_NEIGHBOR_CLOSE
  const hpDistItem = findItem(
    (id, label, it) =>
      it.type === 'Radio' &&
      (id === 'hp_distance_neighbours' || label.includes('neighbour') || label.includes('nachbar')),
  );
  if (
    hazardSet.has('hp_distance_under_5m') ||
    (hpDistItem && hpDistItem.value.some((v) => v.includes('<5') || v.includes('< 5')))
  ) {
    pending.push({
      id: 'risk-hp-distance',
      code: 'WP_NOISE_NEIGHBOR_CLOSE',
      level: 'high',
      category: 'heat_pump',
      title: 'Wärmepumpe < 5 m zum Nachbarn: TA-Lärm-Nachtwert & Schutzbereich prüfen',
      explanation:
        'Geringer Grenzabstand (< 5 m) zum Nachbargebäude erfordert Schallleistungsnachweis nach TA Lärm (35 bis 40 dB(A) nachts) und Prüfung der R290-Schutzabstände (DACH-Richtwert für Schallschutzhaube/Standortanpassung).',
      costMinEur: 600,
      costMaxEur: 1600,
      costBasis: 'dach-guideline',
      relatedItemId: hpDistItem?.id ?? 'hp_distance_neighbours',
      normTopic: 'heat_pump_noise',
    });
  }

  // 9. Beaver tail clay roof tiles -> HIGH_MOUNTING_EFFORT_BEAVER_TAIL
  if (
    hazardSet.has('beaver_tail_tiles') ||
    Boolean(
      roofItem?.value.some((v) => {
        const lv = v.toLowerCase();
        return lv.includes('beaver tail') || lv.includes('biberschwanz');
      }),
    )
  ) {
    pending.push({
      id: 'risk-beaver-tail',
      code: 'HIGH_MOUNTING_EFFORT_BEAVER_TAIL',
      level: 'medium',
      category: 'roof_mounting',
      title: 'Biberschwanzeindeckung: erhöhter Montageaufwand & Blechformziegel',
      explanation:
        'Biberschwanz-Doppeldeckung erkannt: höherer Montageaufwand und Bruchrisiko; Blechformziegel unter den Dachhaken einplanen (DACH-Richtwert, betriebsabhängig konfigurierbar).',
      costMinEur: 900,
      costMaxEur: 1800,
      costBasis: 'dach-guideline',
      relatedItemId: roofItem?.id ?? 'roof_tile_type',
      normTopic: 'beaver_tail',
    });
  }

  // 10. Transcript ↔ Transcript contradiction -> INCONSISTENCY_TRANSCRIPT_CONTRADICTION (high, 800–2,400 €)
  const transcriptConflicts = items.filter(
    (i) =>
      !i.hiddenByCondition &&
      i.status === 'conflict' &&
      i.conflictKind === 'transcript-vs-transcript',
  );
  if (transcriptConflicts.length > 0) {
    const labels = transcriptConflicts.map((c) => c.label).join(', ');
    pending.push({
      id: 'risk-transcript-contradiction',
      code: 'INCONSISTENCY_TRANSCRIPT_CONTRADICTION',
      level: 'high',
      category: 'inconsistency',
      title:
        transcriptConflicts.length === 1
          ? `Widersprüchliche Aussage im Gespräch (${transcriptConflicts[0].label})`
          : `${transcriptConflicts.length} widersprüchliche Aussagen im Gespräch klären`,
      explanation: `Im Gespräch widersprechen sich Angaben bei: ${labels}. Beide Originalzitate sind hinterlegt. Vor verbindlichem Angebot schriftlich mit dem Kunden abstimmen.`,
      costMinEur: 800,
      costMaxEur: 2400,
      costBasis: 'dach-guideline',
      relatedItemId: transcriptConflicts[0].id,
      normTopic: 'inconsistency',
    });
  }

  // 11. Photo ↔ Photo contradiction -> INCONSISTENCY_PHOTO_CONTRADICTION (high, 1,200–3,800 €)
  const photoConflicts = items.filter(
    (i) => !i.hiddenByCondition && i.status === 'conflict' && i.conflictKind === 'photo-vs-photo',
  );
  if (photoConflicts.length > 0) {
    const labels = photoConflicts.map((c) => c.label).join(', ');
    pending.push({
      id: 'risk-photo-contradiction',
      code: 'INCONSISTENCY_PHOTO_CONTRADICTION',
      level: 'high',
      category: 'inconsistency',
      title:
        photoConflicts.length === 1
          ? `Widerspruch zwischen Begehungsfotos (${photoConflicts[0].label})`
          : `${photoConflicts.length} Widersprüche zwischen Begehungsfotos klären`,
      explanation: `Mehrere scharfe Fotos desselben Besuchs zeigen unterschiedliche Befunde bei: ${labels}. Beide Aufnahmen nebeneinander prüfen (z. B. Hauptdach vs. Anbau, Ost- vs. Südtraufe, Unterverteilung vs. Hauptzähler).`,
      costMinEur: 1200,
      costMaxEur: 3800,
      costBasis: 'dach-guideline',
      relatedItemId: photoConflicts[0].id,
      normTopic: 'inconsistency',
    });
  }

  // 12. Solar thermal conflict -> CONFLICT_SOLAR_THERMAL_EVIDENCE (high, 1,500–3,500 €)
  const solarThermalItem = findItem(
    (_id, label, it) =>
      it.type === 'Radio' && (label.includes('solar thermal') || label.includes('solarthermie')),
  );
  const hasCrossSolarThermal = inconsistencies.some((i) => i.id === 'inc-cross-solar-thermal');
  if (solarThermalItem?.status === 'conflict' || hasCrossSolarThermal) {
    pending.push({
      id: 'risk-solar-thermal-conflict',
      code: 'CONFLICT_SOLAR_THERMAL_EVIDENCE',
      level: 'high',
      category: 'solar_thermal',
      title: 'Widerspruch Solarthermie: Kollektoren auf Dachfoto trotz Verneinung',
      explanation:
        'Auf dem Dachfoto sind Solarthermie-Kollektoren sichtbar, obwohl im Gespräch keine Solarthermie angegeben wurde. Rückbau oder hydraulische Einbindung sowie reduzierte PV-Dachfläche vor Angebot klären.',
      costMinEur: 1500,
      costMaxEur: 3500,
      costBasis: 'dach-guideline',
      relatedItemId: solarThermalItem?.id,
      normTopic: 'solar_thermal',
    });
  }

  // 13. Other Photo ↔ Transcript conflicts (generic catch-all beyond hot water & solar thermal)
  const otherPhotoTranscriptConflicts = items.filter(
    (i) =>
      !i.hiddenByCondition &&
      i.status === 'conflict' &&
      i.conflictKind === 'photo-vs-transcript' &&
      i.id !== hwItem?.id &&
      i.id !== solarThermalItem?.id,
  );
  if (otherPhotoTranscriptConflicts.length > 0) {
    const labels = otherPhotoTranscriptConflicts.map((c) => c.label).join(', ');
    pending.push({
      id: 'risk-photo-transcript-conflict',
      code: 'INCONSISTENCY_PHOTO_VS_TRANSCRIPT',
      level: 'high',
      category: 'inconsistency',
      title: `Widerspruch Foto ↔ Gespräch (${labels})`,
      explanation: `Fotobefund und Gesprächsangabe widersprechen sich bei: ${labels}. Beide Originalquellen prüfen und verbindlichen Wert festlegen.`,
      costMinEur: 800,
      costMaxEur: 2200,
      costBasis: 'dach-guideline',
      relatedItemId: otherPhotoTranscriptConflicts[0].id,
      normTopic: 'inconsistency',
    });
  }

  // 14. Cross-field semantic/technical inconsistencies -> INCONSISTENCY_CROSS_FIELD (high, 600–2,200 €)
  const crossFieldFindings = inconsistencies.filter(
    (i) => i.kind === 'cross-field' && i.id !== 'inc-cross-solar-thermal',
  );
  if (crossFieldFindings.length > 0) {
    const first = crossFieldFindings[0];
    pending.push({
      id: 'risk-cross-field-inconsistency',
      code: 'INCONSISTENCY_CROSS_FIELD',
      level: 'high',
      category: first.id === 'inc-cross-existing-pv' ? 'existing_pv' : 'inconsistency',
      title: first.title,
      explanation: crossFieldFindings.map((f) => f.explanation).join(' '),
      costMinEur: 600,
      costMaxEur: 2200,
      costBasis: 'dach-guideline',
      relatedItemId: first.itemIds[0],
      normTopic: first.id === 'inc-cross-existing-pv' ? 'existing_pv' : 'inconsistency',
    });
  }

  // 15. Heritage protection / Listed building -> HERITAGE_PROTECTION_PERMIT (high, 800–2,500 €)
  const listedItem = findItem(
    (id, label, it) =>
      it.type === 'Radio' &&
      (id === 'e38f2040-5ad2-462f-8bc6-6a44b1dc9762' ||
        id === 'listed_building' ||
        label.includes('heritage') ||
        label.includes('listed') ||
        label.includes('denkmalschutz')),
  );
  const heritageYesOrConflicted =
    hazardSet.has('heritage_listed_building') ||
    (listedItem?.status === 'filled' && isYes(listedItem.value)) ||
    (listedItem?.status === 'conflict' &&
      (isYes(listedItem.value) || Boolean(listedItem.conflictingValues?.some(isYes))));
  if (heritageYesOrConflicted) {
    pending.push({
      id: 'risk-heritage-protection',
      code: 'HERITAGE_PROTECTION_PERMIT',
      level: 'high',
      category: 'heritage_protection',
      title: 'Denkmalschutz / Ensembleschutz: Genehmigung & Modulauflagen prüfen',
      explanation:
        'Hinweis auf Einzel- oder Ensembleschutz (Denkmalschutz). Vor Montage ist eine denkmalrechtliche Genehmigung einzuholen; Auflagen zu Optik/Vollblack-Modulen und längere Lieferfristen einkalkulieren.',
      costMinEur: 800,
      costMaxEur: 2500,
      costBasis: 'dach-guideline',
      relatedItemId: listedItem?.id ?? 'listed_building',
      normTopic: 'heritage_protection',
    });
  }

  // 16. Narrow passage / stairs for heat pump indoor unit -> NARROW_PASSAGE_INDOOR_UNIT (high, 600–1,800 €)
  const passageItem = findItem(
    (id, label) =>
      id === '4de79312-09c1-4786-af04-56ff91d32a12' ||
      label.includes('narrowest and lowest passage') ||
      label.includes('durchgang') ||
      label.includes('einbring'),
  );
  const passageDims = passageItem?.value.length
    ? parsePassageMinDimensionsCm(passageItem.value.join(' '))
    : {};
  const isNarrowPassage =
    hazardSet.has('narrow_access_stairs') ||
    (passageDims.minWidthCm !== undefined && passageDims.minWidthCm < 70) ||
    (passageDims.minHeightCm !== undefined && passageDims.minHeightCm < 185);
  if (isNarrowPassage) {
    const dimHint = [
      passageDims.minWidthCm ? `Breite ${passageDims.minWidthCm} cm` : '',
      passageDims.minHeightCm ? `Höhe ${passageDims.minHeightCm} cm` : '',
    ]
      .filter(Boolean)
      .join(', ');
    pending.push({
      id: 'risk-narrow-passage',
      code: 'NARROW_PASSAGE_INDOOR_UNIT',
      level: 'high',
      category: 'narrow_access',
      title: `Enger Einbringweg für Wärmepumpen-Innengerät (${dimHint || '< 70 cm'})`,
      explanation:
        'Durchgangsbreite unter 70 cm oder lichte Höhe unter 185 cm auf dem Weg zum Aufstellraum. Standard-Innengerät oder Speicher passt nicht unzerlegt: schmaleres Modell, Demontage oder Sondertransport einplanen.',
      costMinEur: 600,
      costMaxEur: 1800,
      costBasis: 'dach-guideline',
      relatedItemId: passageItem?.id,
      normTopic: 'narrow_access',
    });
  }

  const verifiedObsText = [
    ...photoFacts.map((f) => f.observation),
    ...photoTriage.filter((t) => t.qualityPassed).map((t) => `${t.fileName} ${t.summary}`),
    ...items.filter((i) => i.status === 'filled').map((i) => `${i.value.join(' ')} ${i.note}`),
  ]
    .join(' \n ')
    .toLowerCase();
  const trustedTranscriptText = transcript
    .filter((s) => s.source !== 'client')
    .map((s) => s.text)
    .join(' \n ')
    .toLowerCase();

  // 17. Sealed / unreadable HAK with no visible amperage label -> SEALED_HAK_UNREADABLE (medium, 0–450 €)
  // Untrusted client transcripts or failed/blurry photos must NEVER clear a sealed-HAK warning.
  const hasKnownHakAmperage =
    Boolean(mainFuseItem?.status === 'filled' && mainFuseItem.value.length > 0) ||
    /\b(?:25|35|40|50|63|80|100)\s*a\b/i.test(verifiedObsText) ||
    /\b(?:25|35|40|50|63|80|100)\s*(?:a|amps|ampere)\b/i.test(trustedTranscriptText);
  const hasSealedUnreadableHak =
    hazardSet.has('sealed_hak_unreadable') ||
    photoFacts.some((f) => f.closedOrUnreadable) ||
    photoTriage.some((t) => t.qualityPassed && t.qualityIssues.includes('closed_cover'));
  if (hasSealedUnreadableHak && !hasKnownHakAmperage) {
    pending.push({
      id: 'risk-sealed-hak',
      code: 'SEALED_HAK_UNREADABLE',
      level: 'medium',
      category: 'sealed_hak',
      title: 'Verplombter Hausanschlusskasten ohne Leistungsangabe: beim Netzbetreiber klären',
      explanation:
        'Der Hausanschlusskasten (HAK) ist ordnungsgemäß verplombt und trägt kein äußeres Typenschild (Plombe darf nicht geöffnet werden). Absicherung (35 A vs. 63 A) beim Netzbetreiber oder aus Netzanschlussunterlagen prüfen.',
      costMinEur: 0,
      costMaxEur: 450,
      costBasis: 'dach-guideline',
      relatedItemId: mainFuseItem?.id ?? hakItem?.id,
      normTopic: 'hak_tab',
    });
  }

  // 17b. Incomplete required evidence (missing, needs_human, empty filled, or omitted from answers)
  // -> never treat as safe 0 EUR baseline
  const schemaRequiredItems = schema
    ? flattenChecklistItems(schema).filter(
        (si) => si.type !== 'Title' && si.type !== 'Signature' && Boolean(si.required),
      )
    : [];
  const schemaRequiredIds = new Set(schemaRequiredItems.map((si) => si.id));
  const incompleteRequiredItems = items.filter(
    (i) =>
      !i.hiddenByCondition &&
      i.type !== 'Title' &&
      i.type !== 'Signature' &&
      (Boolean(i.required) || schemaRequiredIds.has(i.id)) &&
      (i.status === 'missing' ||
        i.status === 'needs_human' ||
        (i.status === 'filled' && i.value.length === 0)),
  );
  const presentItemIds = new Set(items.map((i) => i.id));
  const absentSchemaRequired = schemaRequiredItems.filter((si) => !presentItemIds.has(si.id));
  const allIncompleteRequired: { id: string; label: string }[] = [
    ...incompleteRequiredItems.map((i) => ({ id: i.id, label: i.label })),
    ...absentSchemaRequired.map((si) => ({ id: si.id, label: si.label })),
  ];
  const coveredRiskItemIds = new Set(
    pending.map((p) => p.relatedItemId).filter((id): id is string => Boolean(id)),
  );
  const uncoveredIncompleteRequired = allIncompleteRequired.filter(
    (i) => !coveredRiskItemIds.has(i.id),
  );
  if (uncoveredIncompleteRequired.length > 0) {
    const previewLabels = uncoveredIncompleteRequired
      .slice(0, 3)
      .map((i) => i.label)
      .join(', ');
    const more =
      uncoveredIncompleteRequired.length > 3
        ? ` (+${uncoveredIncompleteRequired.length - 3} weitere)`
        : '';
    pending.push({
      id: 'risk-incomplete-required-evidence',
      code: 'INCOMPLETE_REQUIRED_EVIDENCE',
      level: 'medium',
      category: 'incomplete_evidence',
      title: `Unvollständige Pflichtbelege (${uncoveredIncompleteRequired.length}) — Kostenrisiko offen`,
      explanation: `Pflichtfelder ohne geprüften Beleg (${previewLabels}${more}) dürfen nicht als 0-€-Standardfall gewertet werden. Vor verbindlicher Angebotsfreigabe fehlende Nachweise ergänzen oder fachlich prüfen (DACH-Richtwert für Nachbearbeitung/Rückfrage).`,
      costMinEur: 180,
      costMaxEur: 350,
      costBasis: 'dach-guideline',
      relatedItemId: uncoveredIncompleteRequired[0].id,
      normTopic: 'inconsistency',
    });
  }

  // 18. Clean baseline confirmation ONLY when zero high/medium risks, zero conflicts, AND all required evidence is verified
  const hasVisibleConflict = items.some((i) => !i.hiddenByCondition && i.status === 'conflict');
  if (
    pending.length === 0 &&
    allIncompleteRequired.length === 0 &&
    !hasVisibleConflict &&
    meterItem?.status === 'filled' &&
    isNo(meterItem.value) &&
    roofItem?.status === 'filled'
  ) {
    pending.push({
      id: 'info-standard-baseline',
      code: 'STANDARD_MOUNTING_AND_MODERN_ELECTRICS',
      level: 'low',
      category: 'baseline_ok',
      title: 'Standardmontage & VDE-konformer Zählerschrank bestätigt (keine Zusatzkostenrisiken)',
      explanation:
        'Standard-Dacheindeckung, moderner Zählerschrank mit SLS/ÜSS ohne Tauschbedarf, dokumentierter HAK und ausreichender Wärmepumpen-Grenzabstand.',
      costMinEur: 0,
      costMaxEur: 0,
      costBasis: 'baseline',
      relatedItemId: meterItem.id,
      normTopic: 'meter_cabinet',
    });
  }

  // Resolve all required norm citations concurrently with a hard 3.5s cap
  const uniqueTopics = Array.from(new Set(pending.map((p) => p.normTopic)));
  const resolvedPairs = await Promise.all(
    uniqueTopics.map(async (topic) => {
      const cit = lookupNorm
        ? await resolveWithCap(resolveNorm, topic, 3500)
        : getDefaultCitation(topic);
      return [topic, cit] as const;
    }),
  );
  const citationMap = new Map<NormTopic, NormCitation>(resolvedPairs);

  const risks: RiskRadarItem[] = pending.map(({ normTopic, ...rest }) => ({
    ...rest,
    severity: rest.level,
    citation: citationMap.get(normTopic) ?? getDefaultCitation(normTopic),
  }));

  const totalRiskMinEur = risks.reduce((sum, r) => sum + r.costMinEur, 0);
  const totalRiskMaxEur = risks.reduce((sum, r) => sum + r.costMaxEur, 0);

  return { risks, totalRiskMinEur, totalRiskMaxEur };
}

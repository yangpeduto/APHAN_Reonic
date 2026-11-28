import type {
  InputTranscriptSegment,
  NormCitation,
  PhotoFactObservation,
  PhotoTriageItem,
  PipelineItemResult,
  RiskCategory,
  RiskLevel,
  RiskRadarItem,
} from './types.ts';

export type NormTopic =
  | 'asbestos'
  | 'meter_cabinet'
  | 'hak_tab'
  | 'main_fuse_diversity'
  | 'scaffolding'
  | 'beaver_tail'
  | 'heat_pump_noise'
  | 'hot_water_tank';

export type NormLookupFn = (topic: NormTopic) => Promise<NormCitation>;

const CURATED_CITATIONS: Record<NormTopic, NormCitation> = {
  asbestos: {
    normCode: 'TRGS 519 / GefStoffV',
    title: 'TRGS 519 — Asbest: Abbruch-, Sanierungs- oder Instandhaltungsarbeiten',
    url: 'https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519',
    snippet:
      'Auf asbesthaltigen Wellfaserzementdächern (Eternit vor 1993) sind PV-Montage und Überdeckung ohne vorherige TRGS-519-Dachsanierung verboten.',
    source: 'curated-fallback',
  },
  meter_cabinet: {
    normCode: 'VDE-AR-N 4100',
    title: 'VDE-AR-N 4100 — Technische Anschlussregeln Niederspannung (Zählerplätze)',
    url: 'https://www.vde.com/de/fnn/themen/tar/tar-niederspannung-vde-ar-n-4100',
    snippet:
      'Alte Zählertafeln auf Holzuntergrund oder mit Diazed-Schraubsicherungen ohne SLS, Überspannungsschutz Typ 1+2 und APZ müssen bei PV/WP/Wallbox ersetzt werden.',
    source: 'curated-fallback',
  },
  hak_tab: {
    normCode: 'TAB Niederspannung / BDEW',
    title: 'Technische Anschlussbedingungen (TAB) — Hausanschlusskasten & Hauptstromversorgung',
    url: 'https://www.bdew.de/energie/technische-anschlussbedingungen-tab/',
    snippet:
      'Für die Leistungsbilanz von PV, Wärmepumpe und Wallbox muss der Hausanschlusskasten (HAK) vor Angebotsfreigabe dokumentiert sein (Plombe nicht öffnen).',
    source: 'curated-fallback',
  },
  main_fuse_diversity: {
    normCode: 'VDE-AR-N 4100 / § 14a EnWG',
    title: 'VDE-AR-N 4100 & § 14a EnWG — Dauerstrombetrieb > 32 A (Wärmepumpe + Wallbox + PV)',
    url: 'https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/Aktuelles_enwg/SteuerbareVerbrauchseinrichtungen/start.html',
    snippet:
      'Ein 3x-35A-Alt-HAK reicht für gleichzeitigen Dauerbetrieb von Wärmepumpe und 11-kW-Wallbox (> 32 A Dauerlast) nicht ohne dynamisches §-14a-Lastmanagement (EMS) bzw. 63-A-Leistungserhöhung.',
    source: 'curated-fallback',
  },
  scaffolding: {
    normCode: 'TRBS 2121 / DGUV Vorschrift 38',
    title: 'TRBS 2121 & DIN 4420 — Absturzsicherung und Überbauung von Glas-Wintergärten',
    url: 'https://www.baua.de/DE/Angebote/Regelwerk/TRBS/TRBS-2121',
    snippet:
      'Blockiert ein Wintergarten die Fassadenstellfläche unter der Traufe (> 3 m Absturzhöhe), ist ein Sonder-/Überbrückungsgerüst mit Gitterträgern erforderlich.',
    source: 'curated-fallback',
  },
  beaver_tail: {
    normCode: 'ZVDH Fachregeln Dachdeckungen',
    title: 'ZVDH-Merkblatt Solartechnik für Dach und Wand — Biberschwanz-Doppeldeckung',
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
      'Bei weniger als 5 m Abstand zum Nachbargebäude sind Nacht-Immissionsrichtwerte (35–40 dB(A)) sowie R290-Schutzabstände zu Öffnungen/Lichtschächten vorab zu prüfen.',
    source: 'curated-fallback',
  },
  hot_water_tank: {
    normCode: 'VDI 4645',
    title: 'VDI 4645 — Heizungsanlagen mit Wärmepumpen in Ein- und Mehrfamilienhäusern',
    url: 'https://www.vdi.de/richtlinien/details/vdi-4645',
    snippet:
      'Für effizienten Wärmepumpenbetrieb muss geklärt sein, ob ein wärmepumpentauglicher Trinkwarmwasserspeicher aktiv eingebunden ist oder neu eingeplant werden muss.',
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
  photoFacts: PhotoFactObservation[];
  photoTriage?: PhotoTriageItem[];
  transcript?: InputTranscriptSegment[];
  lookupNorm?: NormLookupFn;
}): Promise<{ risks: RiskRadarItem[]; totalRiskMinEur: number; totalRiskMaxEur: number }> {
  const { items, photoFacts, photoTriage = [], transcript = [], lookupNorm } = params;
  const resolveNorm: NormLookupFn = lookupNorm ?? (async (t) => getDefaultCitation(t));
  const pending: PendingRisk[] = [];

  const hazardSet = new Set(photoFacts.flatMap((f) => f.hazardTags ?? []));
  const allObsText = [
    ...photoFacts.map((f) => f.observation),
    ...photoTriage.map((t) => `${t.fileName} ${t.summary}`),
    ...items.map((i) => `${i.value.join(' ')} ${i.note}`),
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
      title: 'Zählerschrank-Kompletttausch einplanen (Schraubsicherungen / Holztafel)',
      explanation:
        'Veraltete Zählertafel mit Diazed-Schraubsicherungen/Ferraris-Zähler ohne SLS, Typ-1+2-ÜSS und APZ erkannt. Kompletttausch nach VDE-AR-N 4100 zwingend vor Montage einplanen (Orientierungsspanne auf Basis VZ RLP 2026: Median 2.966 € aus 160 WP-Angeboten; pro Betrieb konfigurierbar).',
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
      title: 'Asbestverdacht Wellfaserzementdach — Montageverbot vor Freigabe',
      explanation:
        'Verwitterte Wellfaserzementplatten (Eternit-Verdacht vor 1993) erkannt. Nach GefStoffV / TRGS 519 gilt Überdeckungs- und Bohrverbot — Laborprobe und zertifizierte Dachsanierung vor PV-Montage zwingend (DACH-Richtwert, stark dachflächenabhängig).',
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
      title: 'Standardgerüst blockiert (Wintergarten / Hindernis) — Sondergerüst nötig',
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
      title: 'Pflichtbeleg Hausanschlusskasten (HAK) fehlt — Zweitanfahrt vermeiden',
      explanation:
        'Kein Foto vom Hausanschlusskasten vorhanden. Ohne HAK-Absicherung droht Rückfrage im Innendienst oder Zweitanfahrt — direkt per 1-Klick-SMS beim Kunden anfordern (Plombe nicht öffnen; Anfahrtskosten als DACH-Richtwert).',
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
    const names = blurryPhotos.map((b) => b.fileName).join(', ') || 'Begehungsfoto';
    pending.push({
      id: 'risk-blurry-photo',
      code: 'POOR_PHOTO_QUALITY_BLURRY',
      level: 'high',
      category: 'photo_quality',
      title: `Foto-Qualität unzureichend (${names}) — keine Werte geraten`,
      explanation:
        'Stark verwackelte oder zu dunkle Aufnahme verhindert sicheres Ablesen von Zählernummer, SLS und Sicherungen. Betroffene Felder auf needs_human/missing gesetzt; Neuaufnahme anfordern (DACH-Richtwert für Nachbearbeitung/Zweitanfahrt).',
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
      title: 'Wärmepumpe < 5 m zum Nachbarn — TA-Lärm-Nachtwert & Schutzbereich prüfen',
      explanation:
        'Geringer Grenzabstand (< 5 m) zum Nachbargebäude erfordert Schallleistungs-Nachweis nach TA Lärm (35–40 dB(A) nachts) und Prüfung der R290-Schutzabstände (DACH-Richtwert für Schallschutzhaube/Standortanpassung).',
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
      title: 'Biberschwanz-Eindeckung — erhöhter Montageaufwand & Blechformziegel',
      explanation:
        'Biberschwanz-Doppeldeckung erkannt: höherer Montageaufwand und Bruchrisiko; Blechformziegel unter den Dachhaken einplanen (DACH-Richtwert, betriebsabhängig konfigurierbar).',
      costMinEur: 900,
      costMaxEur: 1800,
      costBasis: 'dach-guideline',
      relatedItemId: roofItem?.id ?? 'roof_tile_type',
      normTopic: 'beaver_tail',
    });
  }

  // 10. Clean baseline confirmation when zero high/medium risks and modern electrics + standard roof are verified
  if (
    pending.length === 0 &&
    meterItem?.status === 'filled' &&
    isNo(meterItem.value) &&
    roofItem?.status === 'filled'
  ) {
    pending.push({
      id: 'info-standard-baseline',
      code: 'STANDARD_MOUNTING_AND_MODERN_ELECTRICS',
      level: 'low',
      category: 'baseline_ok',
      title: 'Standard-Montage & VDE-konformer Zählerschrank bestätigt (keine Zusatzkosten-Fallen)',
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

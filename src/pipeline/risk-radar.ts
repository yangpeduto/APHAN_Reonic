import type {
  NormCitation,
  PhotoFactObservation,
  PipelineItemResult,
  RiskRadarItem,
} from './types.ts';

export type NormLookupFn = (
  topic: 'asbestos' | 'meter_cabinet' | 'hak_tab' | 'heat_pump_noise' | 'hot_water_tank',
) => Promise<NormCitation>;

const CURATED_CITATIONS: Record<
  'asbestos' | 'meter_cabinet' | 'hak_tab' | 'heat_pump_noise' | 'hot_water_tank',
  NormCitation
> = {
  asbestos: {
    normCode: 'TRGS 519 / GefStoffV',
    title: 'TRGS 519 — Asbest: Abbruch-, Sanierungs- oder Instandhaltungsarbeiten',
    url: 'https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519',
    snippet:
      'Auf asbesthaltigen Wellfaserzementdächern dürfen keine PV-Unterkonstruktionen ohne vorherige Dachsanierung montiert werden (Überdeckungsverbot).',
    source: 'curated-fallback',
  },
  meter_cabinet: {
    normCode: 'VDE-AR-N 4100',
    title: 'VDE-AR-N 4100 — Technische Anschlussregeln Niederspannung (Zählerplätze)',
    url: 'https://www.vde.com/de/fnn/themen/tar/tar-niederspannung-vde-ar-n-4100',
    snippet:
      'Alte Zählertafeln auf Holzuntergrund oder mit Schraubsicherungen ohne SLS und Überspannungsschutz müssen bei wesentlichen Änderungen (PV/WP/Wallbox) ersetzt werden.',
    source: 'curated-fallback',
  },
  hak_tab: {
    normCode: 'TAB Niederspannung / BDEW',
    title: 'Technische Anschlussbedingungen (TAB) — Hausanschlusskasten & Hauptstromversorgung',
    url: 'https://www.bdew.de/energie/technische-anschlussbedingungen-tab/',
    snippet:
      'Für die Leistungsbilanz von Wärmepumpe und PV muss die Absicherung am Hausanschlusskasten vor Angebotsfreigabe dokumentiert sein.',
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
      'Für effizienten Wärmepumpenbetrieb muss geklärt sein, ob ein wärmepumpentauglicher Trinkwarmwasserspeicher vorhanden ist oder neu eingeplant werden muss.',
    source: 'curated-fallback',
  },
};

export function getDefaultCitation(
  topic: 'asbestos' | 'meter_cabinet' | 'hak_tab' | 'heat_pump_noise' | 'hot_water_tank',
): NormCitation {
  return CURATED_CITATIONS[topic];
}

/**
 * F3: Schema-agnostic Euro Risk Radar (works on both Reonic's English UUID schema and German schemas)
 * with conservative EUR cost ranges from docs/RECHERCHE-USP.md + live Tavily citations.
 */
export async function buildEuroRiskRadar(params: {
  items: PipelineItemResult[];
  photoFacts: PhotoFactObservation[];
  lookupNorm?: NormLookupFn;
}): Promise<{ risks: RiskRadarItem[]; totalRiskMinEur: number; totalRiskMaxEur: number }> {
  const { items, photoFacts, lookupNorm } = params;
  const resolveNorm: NormLookupFn = lookupNorm ?? (async (t) => CURATED_CITATIONS[t]);
  const risks: RiskRadarItem[] = [];

  const hazardSet = new Set(photoFacts.flatMap((f) => f.hazardTags ?? []));
  const findItem = (regex: RegExp) => items.find((i) => regex.test(i.id) || regex.test(i.label));

  // 1. Outdated meter cabinet (1.500–3.500 € conservative range)
  const meterItem = findItem(
    /meter_cabinet_replacement|meter cabinet.*replace|zählerschrank.*ersetz/i,
  );
  if (
    hazardSet.has('old_meter_cabinet_screw_fuses') ||
    (meterItem && meterItem.value.some((v) => /^(ja|yes)$/i.test(v.trim())))
  ) {
    risks.push({
      id: 'risk-meter-cabinet',
      category: 'meter_cabinet',
      severity: 'high',
      title: 'Zählerschrank-Kompletttausch einplanen (Schraubsicherungen / Altbestand)',
      explanation:
        'Alte Zählertafel ohne SLS-Schalter und Überspannungsschutz erkannt. Ohne Einplanung droht Baustopp am Montagetag.',
      costMinEur: 1500,
      costMaxEur: 3500,
      relatedItemId: meterItem?.id ?? 'meter_cabinet_replacement',
      citation: await resolveNorm('meter_cabinet'),
    });
  }

  // 2. Corrugated fibre cement / Asbestos roof (roof stop + crew standstill 1.200–2.400 €/day)
  const roofItem = findItem(/roof_tile_type|roof tile|roof covering|dacheindeckung/i);
  if (
    hazardSet.has('corrugated_fibre_cement_asbestos') ||
    (roofItem && roofItem.value.some((v) => /wellfaser|fibre cement|asbest/i.test(v)))
  ) {
    risks.push({
      id: 'risk-asbestos-roof',
      category: 'asbestos_roof',
      severity: 'high',
      title: 'Asbestverdacht Wellfaserzementdach — Montageverbot vor Freigabe',
      explanation:
        'Wellfaserzementplatten erkannt. Vor PV-Montage zwingend Baujahr/Asbestfreiheit prüfen (verhindert 1.200–2.400 € Montagetrupp-Stillstand + Dachsanierungs-Nachtrag).',
      costMinEur: 2400,
      costMaxEur: 6500,
      relatedItemId: roofItem?.id ?? 'roof_tile_type',
      citation: await resolveNorm('asbestos'),
    });
  }

  // 3. Missing HAK photo -> avoids ~220 € second site visit
  const hakItem = findItem(/photo_house_connection_box|house connection box|hausanschlusskasten/i);
  if (hakItem && hakItem.status === 'missing') {
    risks.push({
      id: 'risk-missing-hak',
      category: 'missing_hak',
      severity: 'medium',
      title: 'Foto Hausanschlusskasten (HAK) fehlt — Zweitanfahrt vermeiden',
      explanation:
        'Ohne HAK-Aufnahme fehlt die Hauptabsicherung für PV + Wärmepumpe. Direkt vor Abfahrt aufnehmen oder per SMS beim Kunden anfordern (~220 € Zweitanfahrt gespart).',
      costMinEur: 220,
      costMaxEur: 350,
      relatedItemId: hakItem.id,
      citation: await resolveNorm('hak_tab'),
    });
  }

  // 4. Hot water conflict -> 1.200–2.200 € domestic hot water cylinder sizing risk
  const hwItem = findItem(/hot_water_supply|hot water|warmwasser/i);
  if (hwItem && hwItem.status === 'conflict') {
    risks.push({
      id: 'risk-hotwater-conflict',
      category: 'hot_water_conflict',
      severity: 'high',
      title: 'Widerspruch Warmwasserbereitung (Aussage ↔ Kellerfoto)',
      explanation:
        'Kundenaussage und Foto widersprechen sich. Ungeklärte Speicheranbindung führt zu falschem Hydraulikschema oder fehlendem Warmwasserspeicher im Angebot.',
      costMinEur: 1200,
      costMaxEur: 2200,
      relatedItemId: hwItem.id,
      citation: await resolveNorm('hot_water_tank'),
    });
  }

  // 5. Heat pump neighbour distance < 5 m
  const hpDistItem = findItem(/hp_distance_neighbours|distance.*neighbour|abstand.*nachbar/i);
  if (
    hazardSet.has('hp_distance_under_5m') ||
    (hpDistItem && hpDistItem.value.some((v) => v.includes('<5') || v.includes('< 5')))
  ) {
    risks.push({
      id: 'risk-hp-distance',
      category: 'heat_pump',
      severity: 'medium',
      title: 'Wärmepumpe < 5 m zum Nachbarn — Schallschutz & R290-Schutzbereich prüfen',
      explanation:
        'Geringer Grenzabstand erfordert Schallleistungs-Nachweis (TA Lärm Nachtwert) und ggf. Schallschutzhaube oder alternativen Aufstellort.',
      costMinEur: 600,
      costMaxEur: 1600,
      relatedItemId: hpDistItem?.id ?? 'hp_distance_neighbours',
      citation: await resolveNorm('heat_pump_noise'),
    });
  }

  const totalRiskMinEur = risks.reduce((sum, r) => sum + r.costMinEur, 0);
  const totalRiskMaxEur = risks.reduce((sum, r) => sum + r.costMaxEur, 0);

  return { risks, totalRiskMinEur, totalRiskMaxEur };
}

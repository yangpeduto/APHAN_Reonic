import { buildEuroRiskRadar, type NormLookupFn } from './risk-radar.ts';
import type { ConditionalAction } from './reonic-checklist.types.ts';
import { flattenChecklistItems, getSchemaById } from './schema.ts';
import type {
  ChecklistItemSchema,
  ChecklistSchema,
  GroundedEvidence,
  InconsistencyFinding,
  InputPhoto,
  InputTranscriptSegment,
  PhotoFactObservation,
  PhotoTriageItem,
  PipelineItemResult,
  PipelineStepTrace,
  SiteVisitPipelineResult,
  TranscriptFactObservation,
} from './types.ts';
import {
  detectCrossFieldInconsistencies,
  detectPhotoInconsistency,
  detectTranscriptInconsistency,
  enforceItemGuardrails,
  extractSerialNumbers,
  normalizeComponentBox2d,
  valuesConflict,
  verifyQuoteIsVerbatim,
} from './verifier.ts';

function formatQualityIssueNote(issues: readonly string[]): string {
  const hasDark = issues.includes('too_dark');
  const hasBlur = issues.includes('blurry');
  if (hasDark && !hasBlur) return 'Foto zu dunkel. Bitte neu aufnehmen.';
  if (hasBlur && !hasDark) return 'Foto unscharf. Bitte neu aufnehmen.';
  return 'Foto unscharf oder zu dunkel. Bitte neu aufnehmen.';
}

function formatQualityIssueObservation(issues: readonly string[]): string {
  const labels = issues.map((issue) =>
    issue === 'too_dark'
      ? 'zu dunkel'
      : issue === 'blurry'
        ? 'unscharf'
        : issue === 'closed_cover'
          ? 'Abdeckung geschlossen'
          : 'verdeckt',
  );
  const detail = labels.length > 0 ? labels.join(' & ') : 'unscharf';
  return `Foto ${detail} · bitte neu aufnehmen`;
}

export type LlmProviderHooks = {
  /**
   * Combined single-pass multimodal Vision hook (triage + visual facts + box_2d in one upload).
   * Cuts image upload payload in half and eliminates sequential Step 1 -> Step 2 waiting!
   */
  analyzePhotosWithGemini?: (
    photos: InputPhoto[],
    imageSlotItems: ChecklistItemSchema[],
    items: ChecklistItemSchema[],
  ) => Promise<{
    triage: PhotoTriageItem[];
    facts: PhotoFactObservation[];
    modelUsed: string;
  }>;
  triagePhotosWithGemini?: (
    photos: InputPhoto[],
    imageSlotItems: ChecklistItemSchema[],
  ) => Promise<{ triage: PhotoTriageItem[]; modelUsed: string }>;
  extractPhotoFactsWithGemini?: (
    photos: InputPhoto[],
    items: ChecklistItemSchema[],
  ) => Promise<{ facts: PhotoFactObservation[]; modelUsed: string }>;
  extractTranscriptFactsWithGemini?: (
    transcript: InputTranscriptSegment[],
    items: ChecklistItemSchema[],
  ) => Promise<{ facts: TranscriptFactObservation[]; modelUsed: string }>;
  lookupNorm?: NormLookupFn;
};

/**
 * Deterministic fallback analyzer when DEMO_FORCE_MOCK=1 or offline without API keys.
 * Works on both English (`checklist.example.en.json`) and German (`reonic-pv-heatpump-v1`) schemas!
 * NEVER pretends to be live AI (`mode: 'demo-fallback'`).
 */
function deterministicTriage(
  photos: InputPhoto[],
  imageSlotItems: ChecklistItemSchema[],
): PhotoTriageItem[] {
  return photos.map((p) => {
    const issues: PhotoTriageItem['qualityIssues'] = [];
    const text = `${p.visualCaptionHint ?? ''} ${p.fileName}`.toLowerCase();
    const reportedIssues = (p.quality?.issues ?? []).map((x) => x.toLowerCase());
    if (
      (p.quality && p.quality.sharpness < 35) ||
      reportedIssues.includes('blurry') ||
      text.includes('blurry') ||
      text.includes('unscharf')
    ) {
      issues.push('blurry');
    }
    if (
      (p.quality && p.quality.brightness < 45) ||
      reportedIssues.includes('too_dark') ||
      text.includes('too_dark') ||
      text.includes('zu dunkel')
    ) {
      issues.push('too_dark');
    }
    if (
      (p.quality?.glareRatio !== undefined && p.quality.glareRatio > 0.18) ||
      reportedIssues.some((i) => i === 'glare' || i === 'low_resolution' || i === 'obstructed') ||
      text.includes('obstructed') ||
      text.includes('verdeckt') ||
      text.includes('glare') ||
      text.includes('spiegelung') ||
      text.includes('low_resolution')
    ) {
      issues.push('obstructed');
    }
    if (
      text.includes('closed') ||
      text.includes('verplombt') ||
      text.includes('geschlossen') ||
      (text.includes('sealed') && !text.includes('63a') && !text.includes('35a'))
    ) {
      issues.push('closed_cover');
    }
    const explicitQualityWarn = p.quality?.status === 'warn' || reportedIssues.length > 0;
    if (
      explicitQualityWarn &&
      !issues.includes('blurry') &&
      !issues.includes('too_dark') &&
      !issues.includes('obstructed')
    ) {
      issues.push('obstructed');
    }

    const assignedSlotItemIds: string[] = [];
    const pickSlot = (pred: (slotKey: string) => boolean) => {
      const found = imageSlotItems.find((s) => pred(`${s.id} ${s.label}`.toLowerCase()));
      if (found && !assignedSlotItemIds.includes(found.id)) {
        assignedSlotItemIds.push(found.id);
      }
    };

    const fileLower = p.fileName.toLowerCase();
    if (
      fileLower.includes('scaffolding') ||
      (!fileLower.includes('dach') &&
        !fileLower.includes('roof') &&
        (text.includes('scaffolding') || text.includes('gerüst')))
    ) {
      pickSlot((k) => k.includes('scaffolding area') || k.includes('gerüst'));
    } else if (
      text.includes('tile_closeup') ||
      text.includes('roof tile') ||
      text.includes('ziegel-nahaufnahme')
    ) {
      pickSlot(
        (k) =>
          k.includes('photo of a roof tile') || k.includes('roof_overview') || k.includes('dach'),
      );
    } else if (
      text.includes('roof') ||
      text.includes('dach') ||
      text.includes('pfanne') ||
      text.includes('wellfaser')
    ) {
      pickSlot((k) => k.includes('roof surfaces') || k.includes('roof') || k.includes('dach'));
    } else if (
      text.includes('hak') ||
      text.includes('service_connection') ||
      text.includes('hausanschluss') ||
      text.includes('connection_box')
    ) {
      pickSlot(
        (k) =>
          k.includes('service connection box') ||
          k.includes('house_connection') ||
          k.includes('hausanschluss') ||
          k.includes('hak'),
      );
    } else if (
      text.includes('meter') ||
      text.includes('zähler') ||
      text.includes('zaehler') ||
      text.includes('schraubsicherung')
    ) {
      pickSlot(
        (k) =>
          k.includes('photos of the meter cabinet') ||
          k.includes('photo_meter_cabinet') ||
          k.includes('zählerschrank'),
      );
    } else if (
      text.includes('boiler') ||
      text.includes('nameplate') ||
      text.includes('tank') ||
      text.includes('speicher') ||
      text.includes('gaskessel') ||
      text.includes('heizung')
    ) {
      pickSlot(
        (k) =>
          k.includes('current heating system') ||
          k.includes('heating_room') ||
          k.includes('heizung'),
      );
    } else if (
      text.includes('outdoor') ||
      text.includes('garten') ||
      text.includes('außen') ||
      text.includes('aufstellort')
    ) {
      pickSlot(
        (k) =>
          k.includes('heat pump location outdoors') ||
          k.includes('hp_location') ||
          k.includes('aufstellort'),
      );
    }

    const hasImageBytes = Boolean(p.base64Data && p.base64Data.trim().length > 0);
    if (!hasImageBytes && !issues.includes('obstructed')) {
      issues.push('obstructed');
    }

    const hasBlockingQualityIssue =
      !hasImageBytes ||
      issues.includes('blurry') ||
      issues.includes('too_dark') ||
      issues.includes('obstructed') ||
      explicitQualityWarn;

    return {
      photoId: p.id,
      fileName: p.fileName,
      assignedSlotItemIds: hasImageBytes ? assignedSlotItemIds : [],
      qualityPassed: !hasBlockingQualityIssue,
      qualityIssues: issues,
      summary: !hasImageBytes
        ? `Metadaten-Foto ohne Bilddaten (${p.fileName}) — kein geprüfter Bildbeleg.`
        : (p.visualCaptionHint ?? `Aufnahme ${p.fileName}`),
    };
  });
}

function deterministicPhotoFacts(
  photos: InputPhoto[],
  triage: PhotoTriageItem[],
  items: ChecklistItemSchema[],
): PhotoFactObservation[] {
  const facts: PhotoFactObservation[] = [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  const findItem = (regex: RegExp) => items.find((i) => regex.test(i.id) || regex.test(i.label));

  const roofItem = findItem(/d9a11fbf-48f0-41ce-a06a-4ff3ad12a64b|roof_tile_type|^tile type$/i);
  const scaffItem = findItem(
    /bd6aa2b7-d067-4bd8-8f8b-f002d9411e13|scaffolding_possible|can scaffolding be put up/i,
  );
  const meterReplaceItem = findItem(
    /9e18fc3f-02f8-4064-bc94-9179ee9393de|meter_cabinet_replacement|meter cabinet replacement/i,
  );
  const mainFuseItem = findItem(/main_fuse_rating/i);
  const hwItem = findItem(
    /b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a|hot_water_supply|how is hot water supplied/i,
  );
  const hpDistItem = findItem(
    /a2aa5384-bca5-49f5-8528-3055955fa440|hp_distance_neighbours|distance.*neighbour/i,
  );
  const meterChangeItem = findItem(/c72e7218-9c14-4299-84a9-f85a80aee8dc|meter change needed/i);
  const solarThermalItem = findItem(
    /1de0a7b5-efbc-484b-8b99-b7894753754a|solar thermal|solarthermie/i,
  );
  const hakImageItem = findItem(
    /2dd18f63-5bfd-474b-81d0-f7a8f4ebc287|photo_house_connection_box|service connection box/i,
  );

  const pickOption = (item: ChecklistItemSchema | undefined, patterns: RegExp[]): string | null => {
    if (!item?.options) return null;
    for (const pat of patterns) {
      const hit = item.options.find((o) => pat.test(o));
      if (hit) return hit;
    }
    return null;
  };

  for (const t of triage) {
    const photo = photos.find((p) => p.id === t.photoId)!;
    const hint = `${photo.visualCaptionHint ?? ''} ${photo.fileName}`.toLowerCase();

    for (const slotId of t.assignedSlotItemIds) {
      if (t.qualityPassed && itemById.has(slotId)) {
        facts.push({
          itemId: slotId,
          photoId: photo.id,
          proposedValues: [photo.fileName],
          confidence: 0.95,
          observation: `Foto im Slot zugeordnet (${photo.fileName}).`,
        });
      }
    }

    if (!t.qualityPassed) continue;

    if (
      hint.includes('frankfurter pfanne') ||
      hint.includes('frankfurt_pan') ||
      hint.includes('frankfurt pan')
    ) {
      const opt = pickOption(roofItem, [/frankfurt/i]);
      if (roofItem && opt) {
        facts.push({
          itemId: roofItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.92,
          box_2d: [280, 260, 680, 740],
          observation: 'Betondachstein Frankfurter Pfanne im Dachfoto erkennbar.',
        });
      }
    } else if (
      hint.includes('wellfaser') ||
      hint.includes('fibre_cement') ||
      hint.includes('fibre cement') ||
      hint.includes('asbest')
    ) {
      const opt = pickOption(roofItem, [/wellfaser|asbest/i, /^other$/i]);
      if (roofItem && opt) {
        facts.push({
          itemId: roofItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.91,
          box_2d: [240, 220, 700, 780],
          observation: 'Graue gewellte Faserzementplatten: Asbestverdacht vor Montage klären.',
          hazardTags: ['corrugated_fibre_cement_asbestos'],
        });
      }
    } else if (hint.includes('pantile') || hint.includes('hohlpfanne')) {
      const opt = pickOption(roofItem, [/pantile|hohlpfanne/i]);
      if (roofItem && opt) {
        facts.push({
          itemId: roofItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.92,
          box_2d: [280, 250, 690, 750],
          observation: 'Rote Ton-Hohlpfannen (Pantile) klar erkennbar.',
        });
      }
    } else if (
      hint.includes('flat_tile') ||
      hint.includes('flat tile') ||
      hint.includes('flachziegel')
    ) {
      const opt = pickOption(roofItem, [/flat tile|flachziegel/i]);
      if (roofItem && opt) {
        facts.push({
          itemId: roofItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.92,
          box_2d: [280, 250, 690, 750],
          observation: 'Anthrazitfarbene Flachziegel erkennbar.',
        });
      }
    } else if (
      hint.includes('beaver_tail') ||
      hint.includes('beaver tail') ||
      hint.includes('biberschwanz')
    ) {
      const opt = pickOption(roofItem, [/beaver tail|biberschwanz/i]);
      if (roofItem && opt) {
        facts.push({
          itemId: roofItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.92,
          box_2d: [280, 250, 690, 750],
          observation: 'Rote Biberschwanzziegel in Doppeldeckung erkennbar.',
          hazardTags: ['beaver_tail_tiles'],
        });
      }
    }

    if (
      hint.includes('blocked_conservatory') ||
      hint.includes('conservatory_blocked') ||
      hint.includes('wintergarten')
    ) {
      const opt = pickOption(scaffItem, [/^(no|nein)$/i]);
      if (scaffItem && opt) {
        facts.push({
          itemId: scaffItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.92,
          box_2d: [420, 180, 880, 820],
          observation: 'Glas-Wintergarten direkt unter der Südtraufe blockiert Standardgerüst.',
          hazardTags: ['scaffolding_blocked_conservatory'],
        });
      }
    } else if (
      hint.includes('gerüst frei') ||
      hint.includes('scaffolding clear') ||
      hint.includes('scaffolding_facade_south') ||
      hint.includes('open_lawn')
    ) {
      const opt = pickOption(scaffItem, [/^(yes|ja)$/i]);
      if (scaffItem && opt) {
        facts.push({
          itemId: scaffItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.88,
          box_2d: [560, 180, 910, 820],
          observation: 'Freie Stellfläche an der Traufseite für Fassadengerüst sichtbar.',
        });
      }
    }

    if (
      hint.includes('solar_thermal') ||
      hint.includes('solar thermal collector') ||
      hint.includes('solarthermie')
    ) {
      const opt = pickOption(solarThermalItem, [/^(yes|ja)$/i]);
      if (solarThermalItem && opt) {
        facts.push({
          itemId: solarThermalItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.93,
          box_2d: [180, 200, 620, 760],
          observation: 'Vorhandene Solarthermie-Flachkollektoren auf der Dachfläche sichtbar.',
          hazardTags: ['solar_thermal_present'],
        });
      }
    }

    if (
      hint.includes('schraubsicherung') ||
      hint.includes('screw fuse') ||
      hint.includes('holztafel') ||
      hint.includes('old_diazed')
    ) {
      const opt = pickOption(meterReplaceItem, [/^(yes|ja)$/i]);
      if (meterReplaceItem && opt) {
        facts.push({
          itemId: meterReplaceItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.94,
          box_2d: [150, 220, 780, 790],
          observation:
            'Alte Zählertafel auf Holzplatte mit Diazed-Schraubsicherungen ohne SLS/ÜSS erkannt.',
          hazardTags: ['old_meter_cabinet_screw_fuses'],
        });
      }
      const changeOpt = pickOption(meterChangeItem, [/^(yes|ja)$/i]);
      if (meterChangeItem && changeOpt) {
        facts.push({
          itemId: meterChangeItem.id,
          photoId: photo.id,
          proposedValues: [changeOpt],
          confidence: 0.92,
          box_2d: [300, 260, 720, 700],
          observation: 'Mechanischer Ferraris-Drehscheibenzähler: Zählerwechsel erforderlich.',
        });
      }
    } else if (
      hint.includes('moderner zählerschrank') ||
      hint.includes('sls vorhanden') ||
      hint.includes('meter_cabinet_modern') ||
      hint.includes('meter_subpanel_modern')
    ) {
      const opt = pickOption(meterReplaceItem, [/^(no|nein)$/i]);
      if (meterReplaceItem && opt) {
        facts.push({
          itemId: meterReplaceItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.91,
          box_2d: [120, 200, 850, 800],
          observation: 'Moderner Zählerschrank nach VDE-AR-N 4100 mit SLS und Überspannungsschutz.',
        });
      }
    }

    if (hint.includes('35a') || hint.includes('cast_iron_35a')) {
      facts.push({
        itemId: mainFuseItem?.id ?? hakImageItem?.id ?? '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
        photoId: photo.id,
        proposedValues: mainFuseItem ? ['35 A'] : [photo.fileName],
        confidence: 0.91,
        box_2d: [300, 260, 700, 740],
        observation: 'Alter Guss-Hausanschlusskasten mit Aufschrift 3x 35A erkannt.',
        hazardTags: ['main_fuse_35a_bottleneck'],
      });
    } else if (
      hint.includes('verplombt') ||
      hint.includes('closed cover') ||
      hint.includes('sealed_no_label')
    ) {
      if (mainFuseItem) {
        facts.push({
          itemId: mainFuseItem.id,
          photoId: photo.id,
          proposedValues: [],
          confidence: 0.9,
          box_2d: [300, 280, 720, 720],
          closedOrUnreadable: true,
          observation: 'Hausanschlusskasten geschlossen/verplombt: Nennstrom nicht ablesbar.',
          hazardTags: ['sealed_hak_unreadable'],
        });
      } else if (hakImageItem) {
        facts.push({
          itemId: hakImageItem.id,
          photoId: photo.id,
          proposedValues: [photo.fileName],
          confidence: 0.9,
          box_2d: [280, 280, 720, 720],
          observation: 'Verplombter Hausanschlusskasten ohne äußere Ampere-Angabe.',
          hazardTags: ['sealed_hak_unreadable'],
        });
      }
    } else if (hint.includes('nh00 63a') || hint.includes('hauptsicherung 63 a')) {
      if (mainFuseItem) {
        facts.push({
          itemId: mainFuseItem.id,
          photoId: photo.id,
          proposedValues: ['63 A'],
          confidence: 0.91,
          box_2d: [340, 320, 640, 680],
          observation: 'Typenschild/Sicherungseinsatz 63 A lesbar.',
        });
      }
    }

    if (
      hint.includes('warmwasserspeicher') ||
      hint.includes('hot water tank') ||
      hint.includes('hot_water_tank') ||
      hint.includes('storage_tank') ||
      hint.includes('oil_boiler_basement') ||
      hint.includes('heating_system_gas_boiler')
    ) {
      const opt = pickOption(hwItem, [/hot water storage tank|warmwasserspeicher/i]);
      if (hwItem && opt) {
        facts.push({
          itemId: hwItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.93,
          box_2d: [200, 420, 890, 860],
          observation: 'Stehender Warmwasserspeicher neben Heizkessel im Keller sichtbar.',
        });
      }
    }

    if (
      hint.includes('abstand 3m') ||
      hint.includes('distance 3m') ||
      hint.includes('semi_detached')
    ) {
      const opt = pickOption(hpDistItem, [/< ?5\s*m/i]);
      if (hpDistItem && opt) {
        facts.push({
          itemId: hpDistItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.86,
          box_2d: [250, 120, 850, 900],
          observation: 'Aufstellfläche nahe Nachbargrenze (< 5 m).',
          hazardTags: ['hp_distance_under_5m'],
        });
      }
    } else if (
      hint.includes('abstand 8m') ||
      hint.includes('distance 8m') ||
      hint.includes('spot_driveway')
    ) {
      const opt = pickOption(hpDistItem, [/^5[-–]10\s*m$/i]);
      if (hpDistItem && opt) {
        facts.push({
          itemId: hpDistItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.87,
          box_2d: [240, 150, 840, 860],
          observation: 'Aufstellfläche mit ca. 8 m Abstand zum Nachbargebäude (5 bis 10 m).',
        });
      }
    } else if (hint.includes('location_garden')) {
      const opt = pickOption(hpDistItem, [/^10[-–]20\s*m$/i]);
      if (hpDistItem && opt) {
        facts.push({
          itemId: hpDistItem.id,
          photoId: photo.id,
          proposedValues: [opt],
          confidence: 0.88,
          box_2d: [220, 140, 840, 860],
          observation:
            'Freier Gartenstreifen mit ca. 14 m Abstand zum Nachbargebäude (10 bis 20 m).',
        });
      }
    }
  }
  return facts;
}

function deterministicTranscriptFacts(
  transcript: InputTranscriptSegment[],
  items: ChecklistItemSchema[],
): TranscriptFactObservation[] {
  const facts: TranscriptFactObservation[] = [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  const findItem = (idOrRegex: string | RegExp) =>
    typeof idOrRegex === 'string'
      ? itemById.get(idOrRegex)
      : items.find((i) => idOrRegex.test(i.id) || idOrRegex.test(i.label));

  const pickOption = (item: ChecklistItemSchema | undefined, patterns: RegExp[]): string | null => {
    if (!item?.options) return null;
    for (const pat of patterns) {
      const hit = item.options.find((o) => pat.test(o));
      if (hit) return hit;
    }
    return null;
  };

  for (const seg of transcript) {
    const lower = seg.text.toLowerCase();

    // Desired system size in kWp
    const kwpItem = findItem('6c27d96c-a094-4a04-a792-66b929c22029');
    if (kwpItem && seg.speaker !== 'consultant') {
      if (/ten to fifteen|10[-–]15|twelve kilowatt/.test(lower)) {
        facts.push({
          itemId: kwpItem.id,
          segmentId: seg.id,
          proposedValues: ['10-15 kWp'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (
        /put as much as possible|cover(?:ed)? as much as possible|whole south roof covered/.test(
          lower,
        )
      ) {
        facts.push({
          itemId: kwpItem.id,
          segmentId: seg.id,
          proposedValues: ['As much as possible'],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
      } else if (/seven to ten|7[-–]10|eight kilowatt/.test(lower)) {
        facts.push({
          itemId: kwpItem.id,
          segmentId: seg.id,
          proposedValues: ['7-10 kWp'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (/five to seven|5[-–]7/.test(lower)) {
        facts.push({
          itemId: kwpItem.id,
          segmentId: seg.id,
          proposedValues: ['5-7 kWp'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (/under five kilowatt|less than five kilowatt|<\s*5\s*kwp/.test(lower)) {
        facts.push({
          itemId: kwpItem.id,
          segmentId: seg.id,
          proposedValues: ['< 5 kWp'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      }
    }

    // Smart energy management
    const emsItem = findItem('b5e75f13-f2fc-4213-8877-e749616d3f8e');
    if (emsItem && seg.speaker !== 'consultant') {
      if (/don't want smart energy management/.test(lower)) {
        facts.push({
          itemId: emsItem.id,
          segmentId: seg.id,
          proposedValues: ['No'],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
      } else if (/smart energy management|heat pump and battery to run automatically/.test(lower)) {
        facts.push({
          itemId: emsItem.id,
          segmentId: seg.id,
          proposedValues: ['Yes'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      }
    }

    // Timeline (DE + EN)
    const timelineItem = findItem(/9e6950c6-70b7-4121-acb7-f4a348826585|implementation_timeline/);
    if (timelineItem) {
      if (/2 bis 3 monaten|2–3 monaten|two to three months|2-3 months/.test(lower)) {
        const opt = pickOption(timelineItem, [/2[-–]3/i]);
        if (opt)
          facts.push({
            itemId: timelineItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      } else if (/four to six months|4-6 months/.test(lower)) {
        const opt = pickOption(timelineItem, [/4[-–]6/i]);
        if (opt)
          facts.push({
            itemId: timelineItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      } else if (/sofort|as soon as possible/.test(lower)) {
        const opt = pickOption(timelineItem, [/sofort|as soon as possible/i]);
        if (opt)
          facts.push({
            itemId: timelineItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      } else if (/six to twelve months|6-12 months/.test(lower)) {
        const opt = pickOption(timelineItem, [/6[-–]12/i]);
        if (opt)
          facts.push({
            itemId: timelineItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      }
    }

    // Competing offer
    const compItem = findItem('b9ff8b42-c19f-4c29-977e-0a5eaaf41984');
    if (compItem && seg.speaker !== 'consultant') {
      if (/gave us a rough quote/.test(lower)) {
        facts.push({
          itemId: compItem.id,
          segmentId: seg.id,
          proposedValues: ['Yes'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (
        /first company we invited|haven't asked anyone else|no competing offer|do not have any competing offer/.test(
          lower,
        )
      ) {
        facts.push({
          itemId: compItem.id,
          segmentId: seg.id,
          proposedValues: ['No'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      }
    }

    // Other customer wishes
    const wishesItem = findItem('3a610b58-00e9-4a9f-8250-dfde30075803');
    if (wishesItem && seg.speaker !== 'consultant') {
      if (/all-black modules|11 kilowatt wallbox/.test(lower)) {
        facts.push({
          itemId: wishesItem.id,
          segmentId: seg.id,
          proposedValues: [seg.text.trim()],
          verbatimQuote: seg.text,
          confidence: 0.91,
        });
      }
    }

    // Listed building (DE + EN)
    const listedItem = findItem(/e38f2040-5ad2-462f-8bc6-6a44b1dc9762|listed_building/);
    if (listedItem) {
      if (
        /kein denkmalschutz|nicht unter denkmalschutz|not listed|no heritage protection|not under heritage protection|not a listed building/.test(
          lower,
        )
      ) {
        const opt = pickOption(listedItem, [/^(no|nein)$/i]);
        if (opt)
          facts.push({
            itemId: listedItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.95,
          });
      } else if (
        seg.speaker !== 'consultant' &&
        /is a listed building|yes, it is listed|ensemble protection|steht unter denkmalschutz|listed under heritage protection/.test(
          lower,
        )
      ) {
        const opt = pickOption(listedItem, [/^(yes|ja)$/i]);
        if (opt)
          facts.push({
            itemId: listedItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.94,
          });
      }
    }

    // Property type
    const propItem = findItem('95a7efc3-2acd-4307-a42a-d973f618f6bc');
    if (propItem) {
      if (/semi-detached house/.test(lower)) {
        facts.push({
          itemId: propItem.id,
          segmentId: seg.id,
          proposedValues: ['Semi-detached house'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (/single-family house/.test(lower)) {
        facts.push({
          itemId: propItem.id,
          segmentId: seg.id,
          proposedValues: ['Single-family house'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (/multi-family house/.test(lower)) {
        facts.push({
          itemId: propItem.id,
          segmentId: seg.id,
          proposedValues: ['Multi-family house'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      }
    }

    // Ownership
    const ownItem = findItem('f2e029d6-2700-460b-b79b-1c1789c52e39');
    if (ownItem && seg.speaker !== 'consultant') {
      if (/not the owner|still in my father's name|we are renting|we rent/.test(lower)) {
        facts.push({
          itemId: ownItem.id,
          segmentId: seg.id,
          proposedValues: ['Not the owner'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (/owner only|rented out to tenants/.test(lower)) {
        facts.push({
          itemId: ownItem.id,
          segmentId: seg.id,
          proposedValues: ['Owner only'],
          verbatimQuote: seg.text,
          confidence: 0.94,
        });
      } else if (/primary residence/.test(lower)) {
        facts.push({
          itemId: ownItem.id,
          segmentId: seg.id,
          proposedValues: ['Owner and primary residence'],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
      }
    }

    // Scaffolding
    const scaffItem = findItem(/bd6aa2b7-d067-4bd8-8f8b-f002d9411e13|scaffolding_possible/);
    if (scaffItem && seg.speaker !== 'consultant') {
      if (/scaffolding cannot be put up/.test(lower)) {
        const opt = pickOption(scaffItem, [/^(no|nein)$/i]);
        if (opt)
          facts.push({
            itemId: scaffItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.94,
          });
      } else if (
        /scaffolding is no problem|scaffolding can easily stand|scaffolding can be set up|scaffolding can go right/.test(
          lower,
        )
      ) {
        const opt = pickOption(scaffItem, [/^(yes|ja)$/i]);
        if (opt)
          facts.push({
            itemId: scaffItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      }
    }

    // More info about building (TC-02)
    const bldgInfoItem = findItem('c492d8da-7a50-4054-b0ee-6a3420847abf');
    if (bldgInfoItem && /corrugated sheets from 1978/.test(lower)) {
      facts.push({
        itemId: bldgInfoItem.id,
        segmentId: seg.id,
        proposedValues: [seg.text.trim()],
        verbatimQuote: seg.text,
        confidence: 0.9,
      });
    }

    // Roof pitch
    const pitchItem = findItem('faf31360-166e-49e0-b2e1-0448c2138fc5');
    if (pitchItem && /pitch|degrees|grad|roof/.test(lower)) {
      if (/thirty-five degrees/.test(lower)) {
        facts.push({
          itemId: pitchItem.id,
          segmentId: seg.id,
          proposedValues: ['35 degrees'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (/twenty-two degrees/.test(lower)) {
        facts.push({
          itemId: pitchItem.id,
          segmentId: seg.id,
          proposedValues: ['22 degrees'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (/thirty-eight degrees/.test(lower)) {
        facts.push({
          itemId: pitchItem.id,
          segmentId: seg.id,
          proposedValues: ['38 degrees'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (/thirty degrees/.test(lower)) {
        facts.push({
          itemId: pitchItem.id,
          segmentId: seg.id,
          proposedValues: ['30 degrees'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else if (/forty-five degrees/.test(lower)) {
        facts.push({
          itemId: pitchItem.id,
          segmentId: seg.id,
          proposedValues: ['45 degrees'],
          verbatimQuote: seg.text,
          confidence: 0.93,
        });
      } else {
        const degMatch = seg.text.match(/\b(\d{2})\s*(?:degrees|°|grad)\b/i);
        if (degMatch && /pitch|roof|dachneigung/.test(lower)) {
          facts.push({
            itemId: pitchItem.id,
            segmentId: seg.id,
            proposedValues: [`${degMatch[1]} degrees`],
            verbatimQuote: seg.text,
            confidence: 0.92,
          });
        }
      }
    }

    // Meter cabinet replacement & meter number
    const meterRepItem = findItem(/9e18fc3f-02f8-4064-bc94-9179ee9393de|meter_cabinet_replacement/);
    if (meterRepItem) {
      if (
        /needs a complete replacement|needs replacing/.test(lower) &&
        !/doesn't need replacing|not sure/.test(lower)
      ) {
        const opt = pickOption(meterRepItem, [/^(yes|ja)$/i]);
        if (opt)
          facts.push({
            itemId: meterRepItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.95,
          });
      } else if (
        /no replacement needed|meter cabinet replaced in 2022|cabinet surely doesn't need replacing/.test(
          lower,
        )
      ) {
        const opt = pickOption(meterRepItem, [/^(no|nein)$/i]);
        if (opt)
          facts.push({
            itemId: meterRepItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.94,
          });
      } else if (/honestly not sure|not sure whether it needs replacing|nicht sicher/.test(lower)) {
        const opt = pickOption(meterRepItem, [/^(not sure|nicht sicher)$/i]);
        if (opt)
          facts.push({
            itemId: meterRepItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.85,
          });
      }
    }

    const meterNumItem = findItem('adf45a2f-3f33-4c4f-a737-c1ea25e40034');
    if (meterNumItem && /meter|zähler|serial|bill|invoice/.test(lower)) {
      const serials = extractSerialNumbers(seg.text);
      if (serials.length > 0) {
        facts.push({
          itemId: meterNumItem.id,
          segmentId: seg.id,
          proposedValues: [serials[0]],
          verbatimQuote: seg.text,
          confidence: 0.96,
        });
      }
    }

    // Existing PV system (incl. balcony solar) & details
    const existingPvItem = findItem(
      /0c08e347-ba0f-481b-875a-622e45450818|existing pv|bestehende pv/i,
    );
    if (existingPvItem && seg.speaker !== 'consultant') {
      if (
        /no existing pv|don't have an existing pv|do not have an existing pv|no solar system installed|keine bestehende pv/.test(
          lower,
        )
      ) {
        const opt = pickOption(existingPvItem, [/^(no|nein)$/i]);
        if (opt)
          facts.push({
            itemId: existingPvItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.94,
          });
      } else if (
        /800-watt balcony solar|balcony solar|balkonkraftwerk|plug-in solar/.test(lower) &&
        !/no balcony solar|kein balkonkraftwerk/.test(lower)
      ) {
        const opt = pickOption(existingPvItem, [/^(yes|ja)$/i]);
        if (opt)
          facts.push({
            itemId: existingPvItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      }
    }
    const existingPvDetailsItem = findItem(
      /f730f804-c238-4e42-aa2e-a58745297225|details of the existing system/i,
    );
    if (
      existingPvDetailsItem &&
      seg.speaker !== 'consultant' &&
      /800-watt balcony solar|balcony solar|balkonkraftwerk/.test(lower) &&
      !/no balcony solar|kein balkonkraftwerk/.test(lower)
    ) {
      facts.push({
        itemId: existingPvDetailsItem.id,
        segmentId: seg.id,
        proposedValues: [seg.text.trim()],
        verbatimQuote: seg.text,
        confidence: 0.91,
      });
    }

    const meterChangeItem = findItem('c72e7218-9c14-4299-84a9-f85a80aee8dc');
    if (meterChangeItem && /swap that for a digital two-way meter/.test(lower)) {
      facts.push({
        itemId: meterChangeItem.id,
        segmentId: seg.id,
        proposedValues: ['Yes'],
        verbatimQuote: seg.text,
        confidence: 0.94,
      });
    }

    // § 14a EnWG + Control box
    const enwgItem = findItem('5b22bc4f-0c46-4db2-acca-80a4c1ad48a5');
    if (enwgItem && /module 1/i.test(seg.text)) {
      facts.push({
        itemId: enwgItem.id,
        segmentId: seg.id,
        proposedValues: ['Module 1'],
        verbatimQuote: seg.text,
        confidence: 0.95,
      });
    }
    const ctrlItem = findItem('f44ea8c2-194d-4f0a-acb8-e9c93513b6d4');
    if (ctrlItem && /eebus/i.test(seg.text)) {
      facts.push({
        itemId: ctrlItem.id,
        segmentId: seg.id,
        proposedValues: ['EEBUS (digital)'],
        verbatimQuote: seg.text,
        confidence: 0.95,
      });
    }

    // Hot water supply (DE + EN)
    const hwItem = findItem(/b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a|hot_water_supply/);
    if (hwItem && seg.speaker !== 'consultant') {
      if (/durchlauferhitzer|instantaneous water heater/.test(lower)) {
        const opt = pickOption(hwItem, [/durchlauferhitzer|instantaneous water heater/i]);
        if (opt)
          facts.push({
            itemId: hwItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.88,
          });
      } else if (/warmwasserspeicher|hot water storage tank/.test(lower)) {
        const opt = pickOption(hwItem, [/warmwasserspeicher|hot water storage tank/i]);
        if (opt)
          facts.push({
            itemId: hwItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.9,
          });
      }
    }

    // Solar thermal
    const stItem = findItem(
      /1de0a7b5-efbc-484b-8b99-b7894753754a|solar_thermal|solar thermal|solarthermie/i,
    );
    if (stItem && /no solar thermal|no, there is no solar thermal|keine solarthermie/.test(lower)) {
      const opt = pickOption(stItem, [/^(no|nein)$/i]);
      if (opt)
        facts.push({
          itemId: stItem.id,
          segmentId: seg.id,
          proposedValues: [opt],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
    }

    // Passage dimensions
    const dimItem = findItem(
      /4de79312-09c1-4786-af04-56ff91d32a12|narrowest and lowest passage|passage_dimensions/i,
    );
    if (
      dimItem &&
      (/ninety centimetres wide|eighty-two centimetres wide|eighty centimetres wide|sixty-two centimetres wide/.test(
        lower,
      ) ||
        (/(door|doorway|stairs|passage|kellertür|kellertreppe)/.test(lower) &&
          /(wide|high|width|height|breit|hoch)/.test(lower) &&
          /\b\d{2,3}\s*(?:cm|centimetres?)\b/.test(lower)))
    ) {
      facts.push({
        itemId: dimItem.id,
        segmentId: seg.id,
        proposedValues: [seg.text.trim()],
        verbatimQuote: seg.text,
        confidence: 0.92,
      });
    }

    // HP neighbour distance
    const hpDistItem = findItem(/a2aa5384-bca5-49f5-8528-3055955fa440|hp_distance_neighbours/);
    if (hpDistItem) {
      if (/under five metres|three point five metres/.test(lower)) {
        const opt = pickOption(hpDistItem, [/< ?5\s*m/i]);
        if (opt)
          facts.push({
            itemId: hpDistItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      } else if (/five to ten metres|eight metres/.test(lower)) {
        const opt = pickOption(hpDistItem, [/^5[-–]10\s*m$/i]);
        if (opt)
          facts.push({
            itemId: hpDistItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      } else if (/ten to twenty metre|fourteen metres/.test(lower)) {
        const opt = pickOption(hpDistItem, [/^10[-–]20\s*m$/i]);
        if (opt)
          facts.push({
            itemId: hpDistItem.id,
            segmentId: seg.id,
            proposedValues: [opt],
            verbatimQuote: seg.text,
            confidence: 0.93,
          });
      }
    }

    // German wallbox schema fields
    if (itemById.has('desired_charging_power')) {
      if (lower.includes('11 kw')) {
        facts.push({
          itemId: 'desired_charging_power',
          segmentId: seg.id,
          proposedValues: ['11 kW'],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
      } else if (lower.includes('22 kw')) {
        facts.push({
          itemId: 'desired_charging_power',
          segmentId: seg.id,
          proposedValues: ['22 kW (genehmigungspflichtig)'],
          verbatimQuote: seg.text,
          confidence: 0.95,
        });
      }
    }
    if (itemById.has('cable_route_notes') && lower.includes('leerrohr')) {
      facts.push({
        itemId: 'cable_route_notes',
        segmentId: seg.id,
        proposedValues: [seg.text.trim()],
        verbatimQuote: seg.text,
        confidence: 0.9,
      });
    }
  }

  return facts;
}

/**
 * Selects the authoritative transcript observation when multiple segments mention the same item:
 * If a consultant inspects on-site later in the conversation (e.g. opening the meter cabinet in TC-03),
 * that later consultant inspection supersedes an earlier homeowner guess.
 */
function selectPrimaryTranscriptFact(
  candidates: TranscriptFactObservation[],
  segById: Map<string, InputTranscriptSegment>,
  segIndexById: Map<string, number>,
): TranscriptFactObservation | undefined {
  const nonEmpty = candidates.filter((f) => f.proposedValues.length > 0);
  if (nonEmpty.length <= 1) return nonEmpty[0];
  return [...nonEmpty].sort((a, b) => {
    const segA = segById.get(a.segmentId);
    const segB = segById.get(b.segmentId);
    const consultantA = segA?.speaker === 'consultant' || segA?.speaker === 'voice_note' ? 1 : 0;
    const consultantB = segB?.speaker === 'consultant' || segB?.speaker === 'voice_note' ? 1 : 0;
    if (consultantA !== consultantB) return consultantB - consultantA;
    return (segIndexById.get(b.segmentId) ?? 0) - (segIndexById.get(a.segmentId) ?? 0);
  })[0];
}

/**
 * Core 5-Step Schema-Agnostic Pipeline (F1 + F3), Parallelized for < 20s Live Stage Execution:
 * - Steps 1, 2 & 3 run concurrently in `Promise.all` (with single-upload `analyzePhotosWithGemini` fast-path!)
 * - Step 4: Cross-Check + Deterministic Schema Verifier (`filled | missing | conflict | needs_human`)
 * - Step 5: Euro Risk Radar + Parallel Tavily Norm Citations
 */
/**
 * Every photo needs its own id: triage, facts and evidence are joined by `photoId`, so two
 * uploads sharing an id (e.g. `IMG_0001` twice) could let facts of a failed photo pass the
 * quality gate of the other one. Later duplicates get a stable `~2`, `~3` … suffix.
 */
export function withUniquePhotoIds(photos: InputPhoto[]): InputPhoto[] {
  const seen = new Set<string>();
  return photos.map((p) => {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      return p;
    }
    let n = 2;
    while (seen.has(`${p.id}~${n}`)) n += 1;
    const id = `${p.id}~${n}`;
    seen.add(id);
    return { ...p, id };
  });
}

export async function runSiteVisitPipeline(params: {
  visitId: string;
  schema?: ChecklistSchema;
  schemaId?: string;
  photos: InputPhoto[];
  transcript: InputTranscriptSegment[];
  hooks?: LlmProviderHooks;
}): Promise<SiteVisitPipelineResult> {
  // A transcript segment without words (e.g. silent voice note or video) is not evidence:
  // it must never reach fact extraction or the result.
  params = {
    ...params,
    transcript: params.transcript.filter(
      (s) => typeof s.text === 'string' && s.text.trim().length > 0,
    ),
    photos: withUniquePhotoIds(params.photos),
  };
  const pipelineStart = Date.now();
  const schema = params.schema ?? getSchemaById(params.schemaId);
  const allItems = flattenChecklistItems(schema);
  const imageSlotItems = allItems.filter((i) => i.type === 'Image');
  const steps: PipelineStepTrace[] = [];
  let usedLiveGemini = false;

  const hasPhotoBytes = (p: InputPhoto): boolean =>
    typeof p.base64Data === 'string' && p.base64Data.trim().length > 0;
  const isLiveMode = Boolean(
    params.hooks?.analyzePhotosWithGemini ||
    params.hooks?.triagePhotosWithGemini ||
    params.hooks?.extractPhotoFactsWithGemini ||
    params.hooks?.extractTranscriptFactsWithGemini,
  );
  const livePhotos = params.photos.filter(hasPhotoBytes);
  const metadataOnlyPhotos = params.photos.filter((p) => !hasPhotoBytes(p));
  const livePhotoIds = new Set(livePhotos.map((p) => p.id));
  const hasBase64Photos = livePhotos.length > 0;

  const metadataOnlyRejectedTriage = (): PhotoTriageItem[] =>
    metadataOnlyPhotos.map((p) => ({
      photoId: p.id,
      fileName: p.fileName,
      assignedSlotItemIds: [],
      qualityPassed: false,
      qualityIssues: ['obstructed'],
      summary: 'Nur Metadaten ohne Bilddaten — im Live-Modus nicht als Sichtbeleg zulässig.',
    }));

  const VALID_TRIAGE_ISSUES = new Set<PhotoTriageItem['qualityIssues'][number]>([
    'blurry',
    'too_dark',
    'closed_cover',
    'obstructed',
  ]);

  // Fail-closed sanitization applied to ALL Vision hook triage results (combined or split hooks):
  // enforces local quality warnings (blur, dark, glare, status='warn', reported issues),
  // strict boolean qualityPassed === true, valid qualityIssues array, and rejected rows for omitted photos.
  const sanitizeHookPhotoTriage = (
    rawTriage: PhotoTriageItem[],
    photosWithBytes: InputPhoto[],
  ): PhotoTriageItem[] => {
    const validRaw = Array.isArray(rawTriage) ? rawTriage : [];
    return photosWithBytes.map((p) => {
      const tr = validRaw.find((row) => row && typeof row === 'object' && row.photoId === p.id);
      const reportedIssues = (p.quality?.issues ?? []).map((x) => x.toLowerCase());
      const localBlur = Boolean(
        (p.quality && p.quality.sharpness < 35) || reportedIssues.includes('blurry'),
      );
      const localDark = Boolean(
        (p.quality && p.quality.brightness < 45) || reportedIssues.includes('too_dark'),
      );
      const localObstructed = Boolean(
        (p.quality?.glareRatio !== undefined && p.quality.glareRatio > 0.18) ||
        reportedIssues.some((i) => i === 'glare' || i === 'low_resolution' || i === 'obstructed'),
      );
      const localWarn = Boolean(
        p.quality?.status === 'warn' || reportedIssues.length > 0 || localObstructed,
      );

      const rawIssues = tr?.qualityIssues;
      const hasValidIssues =
        Array.isArray(rawIssues) &&
        rawIssues.every((x) => typeof x === 'string' && VALID_TRIAGE_ISSUES.has(x));
      const issues = new Set<PhotoTriageItem['qualityIssues'][number]>();
      if (Array.isArray(rawIssues)) {
        for (const x of rawIssues) {
          if (typeof x === 'string' && VALID_TRIAGE_ISSUES.has(x)) {
            issues.add(x);
          }
        }
      }
      if (localBlur) issues.add('blurry');
      if (localDark) issues.add('too_dark');
      if (localWarn && !issues.has('blurry') && !issues.has('too_dark')) {
        issues.add('obstructed');
      }

      const qualityPassed =
        Boolean(tr) &&
        tr?.qualityPassed === true &&
        hasValidIssues &&
        !localBlur &&
        !localDark &&
        !localWarn &&
        !issues.has('blurry') &&
        !issues.has('too_dark');

      const assignedSlotItemIds = Array.isArray(tr?.assignedSlotItemIds)
        ? tr.assignedSlotItemIds.filter((s): s is string => typeof s === 'string')
        : [];

      return {
        photoId: p.id,
        fileName: tr?.fileName || p.fileName,
        assignedSlotItemIds,
        qualityPassed,
        qualityIssues: Array.from(issues),
        summary:
          tr?.summary ||
          (tr
            ? `Aufnahme ${p.fileName}`
            : `Keine Triage-Bewertung für ${p.fileName} (fail-closed).`),
        ...(qualityPassed && tr?.focusBox2d ? { focusBox2d: tr.focusBox2d } : {}),
        ...(qualityPassed && tr?.slotBoxes ? { slotBoxes: tr.slotBoxes } : {}),
        ...(qualityPassed && tr?.slotSummaries ? { slotSummaries: tr.slotSummaries } : {}),
      };
    });
  };

  // --- PARALLEL EXECUTION OF VISION (STEP 1 + STEP 2) AND TRANSCRIPT (STEP 3) ---
  const tTranscriptStart = Date.now();
  const transcriptPromise =
    params.hooks?.extractTranscriptFactsWithGemini && params.transcript.length > 0
      ? params.hooks.extractTranscriptFactsWithGemini(params.transcript, allItems).then((res) => ({
          facts: res.facts,
          live: true,
          durationMs: Date.now() - tTranscriptStart,
          modelUsed: res.modelUsed,
        }))
      : Promise.resolve({
          facts: deterministicTranscriptFacts(params.transcript, allItems),
          live: false,
          durationMs: Date.now() - tTranscriptStart,
          modelUsed: '',
        });

  let photoTriage: PhotoTriageItem[];
  let photoFacts: PhotoFactObservation[];
  let transcriptOut: {
    facts: TranscriptFactObservation[];
    live: boolean;
    durationMs: number;
    modelUsed: string;
  };

  if (params.hooks?.analyzePhotosWithGemini && hasBase64Photos) {
    // Fast-path: Single multimodal upload for Step 1 + Step 2 running concurrently with Step 3!
    const tVisionStart = Date.now();
    const visionPromise = params.hooks
      .analyzePhotosWithGemini(livePhotos, imageSlotItems, allItems)
      .then((res) => ({
        ...res,
        durationMs: Date.now() - tVisionStart,
      }));

    const [visionOut, trOut] = await Promise.all([visionPromise, transcriptPromise]);
    transcriptOut = trOut;
    photoTriage = [
      ...sanitizeHookPhotoTriage(visionOut.triage, livePhotos),
      ...metadataOnlyRejectedTriage(),
    ];
    const passedPhotoIds = new Set(
      photoTriage.filter((tr) => tr.qualityPassed).map((tr) => tr.photoId),
    );
    // Deterministically drop non-unreadable value guesses from blurry/dark/warned/metadata-only photos!
    photoFacts = (Array.isArray(visionOut.facts) ? visionOut.facts : []).filter(
      (f) =>
        livePhotoIds.has(f.photoId) &&
        (passedPhotoIds.has(f.photoId) ||
          (Boolean(f.closedOrUnreadable) && f.proposedValues.length === 0)),
    );
    usedLiveGemini = true;

    steps.push({
      step: '1-photo-triage',
      mode: 'live-gemini',
      durationMs: visionOut.durationMs,
      summary: `${photoTriage.length} Fotos parallel sortiert & geprüft (${visionOut.modelUsed})`,
    });
    steps.push({
      step: '2-photo-facts-box2d',
      mode: 'live-gemini',
      durationMs: visionOut.durationMs,
      summary: `${photoFacts.length} Bild-Beobachtungen mit box_2d im Parallel-Pass extrahiert (${visionOut.modelUsed})`,
    });
  } else if (
    (params.hooks?.triagePhotosWithGemini || params.hooks?.extractPhotoFactsWithGemini) &&
    hasBase64Photos
  ) {
    // Parallel execution of separate hooks (Step 1 || Step 2 || Step 3) — never wait sequentially!
    const t1 = Date.now();
    const triagePromise = params.hooks?.triagePhotosWithGemini
      ? params.hooks.triagePhotosWithGemini(livePhotos, imageSlotItems).then((res) => ({
          triage: res.triage,
          live: true,
          durationMs: Date.now() - t1,
          modelUsed: res.modelUsed,
        }))
      : Promise.resolve({
          triage: deterministicTriage(livePhotos, imageSlotItems),
          live: false,
          durationMs: Date.now() - t1,
          modelUsed: '',
        });

    const t2 = Date.now();
    const factsPromise = params.hooks?.extractPhotoFactsWithGemini
      ? params.hooks.extractPhotoFactsWithGemini(livePhotos, allItems).then((res) => ({
          facts: res.facts,
          live: true,
          durationMs: Date.now() - t2,
          modelUsed: res.modelUsed,
        }))
      : Promise.resolve({
          facts: null as PhotoFactObservation[] | null,
          live: false,
          durationMs: Date.now() - t2,
          modelUsed: '',
        });

    const [triageOut, factsOut, trOut] = await Promise.all([
      triagePromise,
      factsPromise,
      transcriptPromise,
    ]);
    transcriptOut = trOut;
    photoTriage = [
      ...sanitizeHookPhotoTriage(triageOut.triage, livePhotos),
      ...metadataOnlyRejectedTriage(),
    ];
    const passedPhotoIds = new Set(
      photoTriage.filter((tr) => tr.qualityPassed).map((tr) => tr.photoId),
    );
    const rawFacts = factsOut.facts ?? deterministicPhotoFacts(livePhotos, photoTriage, allItems);
    photoFacts = rawFacts.filter(
      (f) =>
        livePhotoIds.has(f.photoId) &&
        (passedPhotoIds.has(f.photoId) ||
          (Boolean(f.closedOrUnreadable) && f.proposedValues.length === 0)),
    );

    if (triageOut.live || factsOut.live || trOut.live) usedLiveGemini = true;

    steps.push({
      step: '1-photo-triage',
      mode: triageOut.live ? 'live-gemini' : 'deterministic',
      durationMs: triageOut.durationMs,
      summary: `${photoTriage.length} Fotos sortiert & geprüft`,
    });
    steps.push({
      step: '2-photo-facts-box2d',
      mode: factsOut.live ? 'live-gemini' : 'deterministic',
      durationMs: factsOut.durationMs,
      summary: `${photoFacts.length} Bild-Beobachtungen mit box_2d extrahiert`,
    });
  } else if (isLiveMode) {
    // Live mode was requested, but zero photos carried actual image bytes (metadata-only uploads):
    // NEVER fall back to caption-based visual claims or mark photo slots `filled` in live mode!
    const tDet = Date.now();
    transcriptOut = await transcriptPromise;
    if (transcriptOut.live) usedLiveGemini = true;
    photoTriage = metadataOnlyRejectedTriage();
    photoFacts = [];
    const detMs = Date.now() - tDet;
    steps.push({
      step: '1-photo-triage',
      mode: 'deterministic',
      durationMs: detMs,
      summary: `${photoTriage.length} Metadaten-Foto(s) ohne Bilddaten im Live-Modus abgelehnt`,
    });
    steps.push({
      step: '2-photo-facts-box2d',
      mode: 'deterministic',
      durationMs: detMs,
      summary: '0 Bild-Beobachtungen (keine Bilddaten im Live-Modus vorhanden)',
    });
  } else {
    // Pure deterministic offline / test path (`mode: 'demo-fallback'`, step modes `'deterministic'`)
    const tDet = Date.now();
    transcriptOut = await transcriptPromise;
    photoTriage = deterministicTriage(params.photos, imageSlotItems);
    const passedPhotoIds = new Set(
      photoTriage.filter((tr) => tr.qualityPassed).map((tr) => tr.photoId),
    );
    photoFacts = deterministicPhotoFacts(params.photos, photoTriage, allItems).filter(
      (f) =>
        livePhotoIds.has(f.photoId) &&
        (passedPhotoIds.has(f.photoId) ||
          (Boolean(f.closedOrUnreadable) && f.proposedValues.length === 0)),
    );
    const detMs = Date.now() - tDet;
    steps.push({
      step: '1-photo-triage',
      mode: 'deterministic',
      durationMs: detMs,
      summary: `${photoTriage.length} Fotos geprüft (${photoTriage.filter((x) => !x.qualityPassed).length} Qualitätswarnungen)`,
    });
    steps.push({
      step: '2-photo-facts-box2d',
      mode: 'deterministic',
      durationMs: detMs,
      summary: `${photoFacts.length} Bild-Beobachtungen mit box_2d extrahiert`,
    });
  }

  steps.push({
    step: '3-transcript-quotes',
    mode: transcriptOut.live ? 'live-gemini' : 'deterministic',
    durationMs: transcriptOut.durationMs,
    summary: transcriptOut.live
      ? `${transcriptOut.facts.length} Gesprächs-Aussagen extrahiert (${transcriptOut.modelUsed})`
      : `${transcriptOut.facts.length} Gesprächs-Aussagen extrahiert`,
  });

  // Verify every quote strictly against the original transcript segment!
  const segById = new Map(params.transcript.map((s) => [s.id, s]));
  const segIndexById = new Map(params.transcript.map((s, idx) => [s.id, idx]));
  const transcriptFacts = transcriptOut.facts.map((tf) => ({
    ...tf,
    verbatimVerified: verifyQuoteIsVerbatim(tf.verbatimQuote, segById.get(tf.segmentId)),
  }));

  // --- STEP 4: CROSS-CHECK, CONDITIONAL VISIBILITY & DETERMINISTIC SCHEMA VERIFIER ---
  const t4 = Date.now();
  const evidenceList: GroundedEvidence[] = [];
  const evidenceMap = new Map<string, GroundedEvidence>();

  const registerPhotoEvidence = (pf: PhotoFactObservation): string => {
    const photo = params.photos.find((p) => p.id === pf.photoId);
    const evId = `ev-photo-${pf.photoId}-${pf.itemId}`;
    if (!evidenceMap.has(evId) && photo) {
      const normBox = normalizeComponentBox2d(pf.box_2d);
      const ev: GroundedEvidence = {
        id: evId,
        type: 'photo',
        photoId: photo.id,
        file: photo.fileName,
        label: `${photo.fileName}: ${pf.observation}`,
        ...(normBox.box_2d ? { box_2d: normBox.box_2d } : { wholeImage: true }),
      };
      evidenceMap.set(evId, ev);
      evidenceList.push(ev);
    }
    return evId;
  };

  // A photo assigned to two slots carries one box per slot; a part slot falls back to its parent.
  const slotValue = <T>(
    bySlot: Record<string, T> | undefined,
    item: { id: string; parentItemId?: string },
  ): T | undefined =>
    bySlot?.[item.id] ?? (item.parentItemId ? bySlot?.[item.parentItemId] : undefined);

  const findTightPhotoComponentBox = (
    photoId: string,
    preferredBox?: PhotoTriageItem['focusBox2d'],
  ) => {
    const fromTriage = normalizeComponentBox2d(preferredBox).box_2d;
    if (fromTriage) return fromTriage;
    for (const pf of photoFacts) {
      if (pf.photoId !== photoId) continue;
      const candidate = normalizeComponentBox2d(pf.box_2d).box_2d;
      if (candidate) return candidate;
    }
    return undefined;
  };

  const registerTranscriptEvidence = (tf: TranscriptFactObservation): string | null => {
    if (!tf.verbatimVerified) return null;
    const seg = segById.get(tf.segmentId);
    if (!seg || seg.source === 'client') return null;
    const evId = `ev-tr-${tf.segmentId}-${tf.itemId}`;
    if (!evidenceMap.has(evId)) {
      const ev: GroundedEvidence = {
        id: evId,
        type: 'transcript',
        segmentId: seg.id,
        segmentIndex: segIndexById.get(seg.id) ?? 0,
        label: `${seg.speaker === 'homeowner' ? 'Hausbesitzer' : seg.speaker === 'voice_note' ? 'Sprachnotiz Berater' : 'Berater'} · ${seg.timestamp}`,
        timestamp: seg.timestamp,
        excerpt: tf.verbatimQuote,
        verbatimVerified: true,
        ...(seg.source ? { source: seg.source } : {}),
      };
      evidenceMap.set(evId, ev);
      evidenceList.push(ev);
    }
    return evId;
  };

  const failedTriagePhotos = photoTriage.filter((tr) => !tr.qualityPassed);
  const itemLabelById = new Map(allItems.map((it) => [it.id, it.label.toLowerCase()]));
  const meterCabinetTriageFailed = photoTriage.filter(
    (tr) =>
      !tr.qualityPassed &&
      (tr.assignedSlotItemIds.some((id) => {
        const slotLbl = itemLabelById.get(id) ?? '';
        return (
          /photo_meter_cabinet|meter/i.test(id) ||
          slotLbl.includes('meter cabinet') ||
          slotLbl.includes('zählerschrank')
        );
      }) ||
        /meter|zähler|zaehler/i.test(tr.fileName)),
  );

  // Mirror verified transcript observations across duplicate optional registration questions (e.g. § 14a EnWG / EEBUS)
  const itemsByLabelKey = new Map<string, ChecklistItemSchema[]>();
  for (const it of allItems) {
    if (it.type === 'Title' || it.type === 'Signature' || it.type === 'Image') continue;
    const key = `${it.type}::${it.label.toLowerCase()}::${(it.options ?? []).join('|')}`;
    const list = itemsByLabelKey.get(key) ?? [];
    list.push(it);
    itemsByLabelKey.set(key, list);
  }
  for (const twins of itemsByLabelKey.values()) {
    if (twins.length < 2) continue;
    const sourceFact = transcriptFacts.find(
      (f) => f.verbatimVerified && twins.some((tw) => tw.id === f.itemId),
    );
    if (sourceFact) {
      for (const tw of twins) {
        if (!transcriptFacts.some((f) => f.itemId === tw.id && f.verbatimVerified)) {
          transcriptFacts.push({ ...sourceFact, itemId: tw.id });
        }
      }
    }
  }

  // Sync dictated meter serial numbers across equivalent "Meter number" / "Meter cabinet number" Freetext fields
  const meterSerialGroup = allItems.filter((it) => {
    const lbl = it.label.trim().toLowerCase();
    return (
      it.type === 'Freetext' &&
      (lbl === 'meter cabinet number' || lbl === 'meter number' || lbl === 'zählernummer')
    );
  });
  if (meterSerialGroup.length > 1) {
    const meterSources = transcriptFacts.filter(
      (f) =>
        f.verbatimVerified &&
        f.proposedValues.length > 0 &&
        meterSerialGroup.some((m) => m.id === f.itemId),
    );
    if (meterSources.length > 0) {
      for (const mItem of meterSerialGroup) {
        if (!transcriptFacts.some((f) => f.itemId === mItem.id && f.verbatimVerified)) {
          for (const srcFact of meterSources) {
            transcriptFacts.push({ ...srcFact, itemId: mItem.id });
          }
        }
      }
    }
  }

  const finalItems: PipelineItemResult[] = [];
  const inconsistencies: InconsistencyFinding[] = [];
  const resultByItemId = new Map<string, PipelineItemResult>();

  const isPartFilled = (itemId: string, partId: string): boolean => {
    const expanded = resultByItemId.get(`${itemId}::${partId}`);
    if (expanded) {
      return (
        !expanded.hiddenByCondition && expanded.status === 'filled' && expanded.value.length > 0
      );
    }
    const base = resultByItemId.get(itemId);
    if (!base || base.hiddenByCondition) return false;
    if (base.partValues && Array.isArray(base.partValues[partId])) {
      return base.partValues[partId].length > 0;
    }
    return Boolean(base.selectedPartIds?.includes(partId));
  };

  const isVisible = (cond?: ConditionalAction): boolean => {
    if (!cond) return true;
    const actualFilled = isPartFilled(cond.condition.itemId, cond.condition.partId);
    const conditionHolds = actualFilled === cond.condition.filled;
    return cond.action === 'show' ? conditionHolds : !conditionHolds;
  };

  const buildImagePartValues = (
    item: ChecklistItemSchema,
    triagePhotos: PhotoTriageItem[],
  ): Record<string, string[]> | undefined => {
    if (!item.optionParts || item.optionParts.length === 0) return undefined;
    const out: Record<string, string[]> = {};
    if (item.optionParts.length === 1) {
      out[item.optionParts[0].id] = triagePhotos.map((gp) => gp.fileName);
      return out;
    }
    for (const part of item.optionParts) {
      out[part.id] = [];
    }
    const nameplatePart = item.optionParts.find((p) => /nameplate|typenschild/i.test(p.text));
    const notToCoverPart = item.optionParts.find((p) => /not to cover|nicht.*beleg/i.test(p.text));
    for (const gp of triagePhotos) {
      const explicitParts = item.optionParts.filter(
        (part) =>
          gp.assignedSlotItemIds.includes(part.id) ||
          gp.assignedSlotItemIds.includes(`${item.id}::${part.id}`),
      );
      if (explicitParts.length > 0) {
        for (const ep of explicitParts) {
          if (!out[ep.id].includes(gp.fileName)) {
            out[ep.id].push(gp.fileName);
          }
        }
        continue;
      }
      const lower = `${gp.fileName} ${gp.summary}`.toLowerCase();
      if (nameplatePart && /nameplate|typenschild/.test(lower)) {
        out[nameplatePart.id].push(gp.fileName);
      } else if (
        notToCoverPart &&
        /not_to_cover|not to cover|nicht_beleg|nicht zu beleg|unbelegt/.test(lower)
      ) {
        out[notToCoverPart.id].push(gp.fileName);
      } else {
        out[item.optionParts[0].id].push(gp.fileName);
      }
    }
    return out;
  };

  for (const block of schema.blocks) {
    const blockVisible = isVisible(block.conditionalAction);
    for (const seg of block.segments) {
      const segVisible = blockVisible && isVisible(seg.conditionalAction);
      for (const item of seg.items) {
        const itemVisible = segVisible && isVisible(item.conditionalAction);

        if (!itemVisible) {
          const hidden: PipelineItemResult = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            required: item.required,
            value: [],
            status: 'filled',
            confidence: 1,
            evidence: [],
            evidenceIds: [],
            note: 'Durch Bedingung ausgeblendet (conditionalAction).',
            humanEdited: false,
            hiddenByCondition: true,
          };
          finalItems.push(hidden);
          resultByItemId.set(item.id, hidden);
          continue;
        }

        if (item.type === 'Title') {
          const titleRes: PipelineItemResult = {
            id: item.id,
            label: item.label,
            type: 'Title',
            value: [],
            status: 'filled',
            confidence: 1,
            evidence: [],
            evidenceIds: [],
            note: '',
            humanEdited: false,
          };
          finalItems.push(titleRes);
          resultByItemId.set(item.id, titleRes);
          continue;
        }

        if (item.type === 'Image') {
          const isExpandedPart = item.parentItemId !== undefined && item.id !== item.parentItemId;
          const matchingTriage = photoTriage.filter((tr) =>
            isExpandedPart
              ? tr.assignedSlotItemIds.includes(item.id) ||
                (item.partId !== undefined && tr.assignedSlotItemIds.includes(item.partId))
              : tr.assignedSlotItemIds.includes(item.id) ||
                (item.parentItemId !== undefined &&
                  tr.assignedSlotItemIds.includes(item.parentItemId)) ||
                Boolean(
                  item.optionParts?.some(
                    (part) =>
                      tr.assignedSlotItemIds.includes(part.id) ||
                      tr.assignedSlotItemIds.includes(`${item.id}::${part.id}`),
                  ),
                ),
          );
          const goodPhotos = matchingTriage.filter((tr) => tr.qualityPassed);
          const badPhotos = matchingTriage.filter((tr) => !tr.qualityPassed);

          let draft: PipelineItemResult;
          if (goodPhotos.length > 0) {
            const files = goodPhotos.map((gp) => gp.fileName);
            const partValues = buildImagePartValues(item, goodPhotos);
            const missingRequiredParts = (item.optionParts ?? []).filter(
              (part) => part.required && (partValues?.[part.id]?.length ?? 0) === 0,
            );
            const evIds = goodPhotos.map((gp) =>
              registerPhotoEvidence({
                itemId: item.id,
                photoId: gp.photoId,
                proposedValues: [gp.fileName],
                confidence: 0.95,
                box_2d: findTightPhotoComponentBox(
                  gp.photoId,
                  slotValue(gp.slotBoxes, item) ?? gp.focusBox2d,
                ),
                observation: slotValue(gp.slotSummaries, item) ?? gp.summary,
              }),
            );
            const hasMissingRequiredParts = missingRequiredParts.length > 0;
            const missingLabels = missingRequiredParts.map((p) => p.text).join(', ');
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              required: item.required,
              value: files,
              partValues,
              status: hasMissingRequiredParts ? 'needs_human' : 'filled',
              confidence: hasMissingRequiredParts ? 0.5 : 0.95,
              evidence: [],
              evidenceIds: evIds,
              note: hasMissingRequiredParts
                ? `${goodPhotos.length} geprüfte Aufnahme(n) zugeordnet, aber Pflicht-Teilslot(s) fehlen noch (${missingLabels}) — bitte ergänzen.`
                : `${goodPhotos.length} geprüfte Aufnahme(n) zugeordnet.`,
              humanEdited: false,
            };
          } else if (badPhotos.length > 0) {
            const files = badPhotos.map((b) => b.fileName);
            const evIds = badPhotos.map((bp) =>
              registerPhotoEvidence({
                itemId: item.id,
                photoId: bp.photoId,
                proposedValues: [bp.fileName],
                confidence: 0,
                observation: formatQualityIssueObservation(bp.qualityIssues),
              }),
            );
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              required: item.required,
              value: files,
              partValues: buildImagePartValues(item, []),
              status: 'needs_human',
              confidence: 0,
              evidence: [],
              evidenceIds: evIds,
              note: formatQualityIssueNote(badPhotos.flatMap((b) => b.qualityIssues)),
              humanEdited: false,
            };
          } else {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              required: item.required,
              value: [],
              partValues: buildImagePartValues(item, []),
              status: 'missing',
              confidence: 0,
              evidence: [],
              evidenceIds: [],
              note: 'Pflichtfoto fehlt — vor Abfahrt aufnehmen oder beim Kunden anfragen.',
              humanEdited: false,
            };
          }
          const guarded = enforceItemGuardrails(item, draft, evidenceMap);
          finalItems.push(guarded);
          resultByItemId.set(item.id, guarded);
          continue;
        }

        // Photo quality check item -> flag `needs_human` when any photo failed quality (schema-agnostic by label)!
        const itemLabelLower = item.label.trim().toLowerCase();
        if (
          (itemLabelLower === 'photo quality check' ||
            itemLabelLower.includes('photo quality') ||
            itemLabelLower.includes('fotoqualität')) &&
          failedTriagePhotos.length > 0
        ) {
          const evIds = failedTriagePhotos
            .filter((bp) => livePhotoIds.has(bp.photoId))
            .map((bp) =>
              registerPhotoEvidence({
                itemId: item.id,
                photoId: bp.photoId,
                proposedValues: [],
                confidence: 0,
                observation: formatQualityIssueObservation(bp.qualityIssues),
              }),
            );
          const guarded = enforceItemGuardrails(
            item,
            {
              id: item.id,
              label: item.label,
              type: item.type,
              required: item.required,
              value: [],
              status: 'needs_human',
              confidence: 0,
              evidence: [],
              evidenceIds: evIds,
              note: formatQualityIssueNote(failedTriagePhotos.flatMap((b) => b.qualityIssues)),
              humanEdited: false,
            },
            evidenceMap,
          );
          finalItems.push(guarded);
          resultByItemId.set(item.id, guarded);
          continue;
        }

        const pFacts = photoFacts.filter((f) => f.itemId === item.id);
        const tFacts = transcriptFacts.filter((f) => f.itemId === item.id && f.verbatimVerified);

        // If meter cabinet photo is blurry and there is no verified transcript answer, never guess replacement or meter number!
        if (
          meterCabinetTriageFailed.length > 0 &&
          pFacts.length === 0 &&
          tFacts.length === 0 &&
          (item.id === 'meter_cabinet_replacement' ||
            (itemLabelLower.includes('meter cabinet') &&
              (itemLabelLower.includes('replace') || itemLabelLower.includes('number'))) ||
            (itemLabelLower.includes('zählerschrank') && itemLabelLower.includes('ersetz')))
        ) {
          const bp = meterCabinetTriageFailed[0];
          const evId = registerPhotoEvidence({
            itemId: item.id,
            photoId: bp.photoId,
            proposedValues: [],
            confidence: 0,
            observation: formatQualityIssueObservation(bp.qualityIssues),
          });
          const notSureOpt = item.options?.find((o) => /^(not sure|nicht sicher)$/i.test(o.trim()));
          const isReplacementRadio = item.type === 'Radio';
          const guarded = enforceItemGuardrails(
            item,
            {
              id: item.id,
              label: item.label,
              type: item.type,
              value: isReplacementRadio && notSureOpt ? [notSureOpt] : [],
              status: isReplacementRadio ? 'needs_human' : 'missing',
              confidence: 0,
              evidence: [],
              evidenceIds: [evId],
              note:
                bp.qualityIssues.includes('too_dark') && !bp.qualityIssues.includes('blurry')
                  ? 'Foto zu dunkel. Kein Wert geraten.'
                  : 'Foto unscharf. Kein Wert geraten.',
              humanEdited: false,
            },
            evidenceMap,
          );
          finalItems.push(guarded);
          resultByItemId.set(item.id, guarded);
          continue;
        }

        const closedFact = pFacts.find((f) => f.closedOrUnreadable);
        if (closedFact && tFacts.length === 0) {
          const evId = registerPhotoEvidence(closedFact);
          const guarded = enforceItemGuardrails(
            item,
            {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: item.type,
              value: [],
              status: 'needs_human',
              confidence: 0,
              evidence: [],
              evidenceIds: [evId],
              note: closedFact.observation,
              humanEdited: false,
            },
            evidenceMap,
          );
          finalItems.push(guarded);
          resultByItemId.set(item.id, guarded);
          continue;
        }

        const photoConflict = detectPhotoInconsistency(item, pFacts);
        const transcriptConflict = detectTranscriptInconsistency(
          item,
          tFacts,
          segById,
          segIndexById,
          pFacts,
        );
        const pPrimary = pFacts.find((f) => !f.closedOrUnreadable && f.proposedValues.length > 0);
        const tPrimary = selectPrimaryTranscriptFact(tFacts, segById, segIndexById);

        let draft: PipelineItemResult;
        if (photoConflict) {
          const pA = photoConflict.primary;
          const pB = photoConflict.secondary;
          const photoEvIds = photoConflict.allConflicting.map((pf) => registerPhotoEvidence(pf));
          const tEvId = tPrimary ? registerTranscriptEvidence(tPrimary) : null;
          const evIds = Array.from(new Set([...photoEvIds, ...(tEvId ? [tEvId] : [])]));
          const valA = pA.proposedValues.join(', ');
          const valB = pB.proposedValues.join(', ');

          draft = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            value: pA.proposedValues,
            photoValue: pA.proposedValues,
            ...(tPrimary ? { transcriptValue: tPrimary.proposedValues } : {}),
            conflictKind: 'photo-vs-photo',
            conflictingValues: photoConflict.allConflicting.map((f) => f.proposedValues),
            status: 'conflict',
            confidence: Math.min(pA.confidence, pB.confidence),
            evidence: [],
            evidenceIds: evIds,
            note: `Widerspruch zwischen zwei Fotos („${valA}“ vs. „${valB}“). Bitte klären.`,
            humanEdited: false,
          };
          inconsistencies.push({
            id: `inc-photo-${item.id}`,
            kind: 'photo-vs-photo',
            severity: 'high',
            itemIds: [item.id],
            title: `Foto ↔ Foto Widerspruch bei „${item.label}“`,
            explanation: draft.note,
            sources: photoConflict.allConflicting.map((pf, idx) => ({
              kind: 'photo',
              id: pf.photoId,
              label: params.photos.find((p) => p.id === pf.photoId)?.fileName ?? pf.photoId,
              value: pf.proposedValues,
              evidenceId: photoEvIds[idx],
            })),
            evidenceIds: evIds,
          });
        } else if (transcriptConflict) {
          const tA = transcriptConflict.earlier;
          const tB = transcriptConflict.later;
          const trEvIds = transcriptConflict.allConflicting
            .map((tf) => registerTranscriptEvidence(tf))
            .filter((x): x is string => Boolean(x));
          const pEvId = pPrimary ? registerPhotoEvidence(pPrimary) : null;
          const evIds = Array.from(new Set([...(pEvId ? [pEvId] : []), ...trEvIds]));
          const segA = segById.get(tA.segmentId);
          const segB = segById.get(tB.segmentId);
          const tsA = segA?.timestamp ?? tA.segmentId;
          const tsB = segB?.timestamp ?? tB.segmentId;
          const valA = tA.proposedValues.join(', ');
          const valB = tB.proposedValues.join(', ');

          draft = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            value: pPrimary ? pPrimary.proposedValues : tB.proposedValues,
            ...(pPrimary ? { photoValue: pPrimary.proposedValues } : {}),
            transcriptValue: tB.proposedValues,
            conflictKind: 'transcript-vs-transcript',
            conflictingValues: transcriptConflict.allConflicting.map((f) => f.proposedValues),
            status: 'conflict',
            confidence: Math.min(tA.confidence, tB.confidence),
            evidence: [],
            evidenceIds: evIds,
            note: `Widerspruch im Gespräch: bei ${tsA} „${valA}“, später bei ${tsB} jedoch „${valB}“. Bitte mit Kunden klären.`,
            humanEdited: false,
          };
          inconsistencies.push({
            id: `inc-tr-${item.id}`,
            kind: 'transcript-vs-transcript',
            severity: 'high',
            itemIds: [item.id],
            title: `Gespräch ↔ Gespräch Widerspruch bei „${item.label}“`,
            explanation: draft.note,
            sources: transcriptConflict.allConflicting.map((tf, idx) => {
              const seg = segById.get(tf.segmentId);
              return {
                kind: 'transcript',
                id: tf.segmentId,
                label: `${seg?.speaker === 'homeowner' ? 'Hausbesitzer' : 'Berater'} · ${seg?.timestamp ?? tf.segmentId}`,
                value: tf.proposedValues,
                evidenceId: trEvIds[idx],
              };
            }),
            evidenceIds: evIds,
          });
        } else if (pPrimary && tPrimary) {
          const pEvId = registerPhotoEvidence(pPrimary);
          const tEvId = registerTranscriptEvidence(tPrimary);
          const evIds = [pEvId, ...(tEvId ? [tEvId] : [])];

          if (valuesConflict(item, pPrimary.proposedValues, tPrimary.proposedValues)) {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: item.type,
              value: pPrimary.proposedValues,
              photoValue: pPrimary.proposedValues,
              transcriptValue: tPrimary.proposedValues,
              conflictKind: 'photo-vs-transcript',
              conflictingValues: [pPrimary.proposedValues, tPrimary.proposedValues],
              status: 'conflict',
              confidence: Math.min(pPrimary.confidence, tPrimary.confidence),
              evidence: [],
              evidenceIds: evIds,
              note: `Widerspruch: Laut Gespräch „${tPrimary.proposedValues.join(', ')}“, auf dem Foto jedoch „${pPrimary.proposedValues.join(', ')}“ sichtbar.`,
              humanEdited: false,
            };
            inconsistencies.push({
              id: `inc-pt-${item.id}`,
              kind: 'photo-vs-transcript',
              severity: 'high',
              itemIds: [item.id],
              title: `Foto ↔ Gespräch Widerspruch bei „${item.label}“`,
              explanation: draft.note,
              sources: [
                {
                  kind: 'photo',
                  id: pPrimary.photoId,
                  label:
                    params.photos.find((p) => p.id === pPrimary.photoId)?.fileName ??
                    pPrimary.photoId,
                  value: pPrimary.proposedValues,
                  evidenceId: pEvId,
                },
                {
                  kind: 'transcript',
                  id: tPrimary.segmentId,
                  label: `${segById.get(tPrimary.segmentId)?.timestamp ?? tPrimary.segmentId}`,
                  value: tPrimary.proposedValues,
                  ...(tEvId ? { evidenceId: tEvId } : {}),
                },
              ],
              evidenceIds: evIds,
            });
          } else {
            const preferredVal =
              item.type === 'Freetext' && tPrimary.proposedValues[0]
                ? tPrimary.proposedValues
                : pPrimary.proposedValues;
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: item.type,
              value: preferredVal,
              status: 'filled',
              confidence: Math.max(pPrimary.confidence, tPrimary.confidence),
              evidence: [],
              evidenceIds: evIds,
              note: 'Übereinstimmend durch Foto und Gespräch belegt.',
              humanEdited: false,
            };
          }
        } else if (pPrimary) {
          const pEvId = registerPhotoEvidence(pPrimary);
          draft = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            value: pPrimary.proposedValues,
            status: 'filled',
            confidence: pPrimary.confidence,
            evidence: [],
            evidenceIds: [pEvId],
            note: pPrimary.observation,
            humanEdited: false,
          };
        } else if (tPrimary) {
          const tEvId = registerTranscriptEvidence(tPrimary);
          draft = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            value: tPrimary.proposedValues,
            status: 'filled',
            confidence: tPrimary.confidence,
            evidence: [],
            evidenceIds: tEvId ? [tEvId] : [],
            note: `Belegt durch wörtliches Zitat („${tPrimary.verbatimQuote}“).`,
            humanEdited: false,
          };
        } else {
          draft = {
            id: item.id,
            parentItemId: item.parentItemId,
            partId: item.partId,
            label: item.label,
            type: item.type,
            value: [],
            status: item.required ? 'missing' : 'needs_human',
            confidence: 0,
            evidence: [],
            evidenceIds: [],
            note: item.required
              ? 'Keine Angabe in Fotos oder Gespräch gefunden: bitte ergänzen.'
              : 'Nicht vor Ort erfasst: bei Bedarf durch Fachperson nachtragen.',
            humanEdited: false,
          };
        }

        const guarded = enforceItemGuardrails(item, draft, evidenceMap);
        finalItems.push(guarded);
        resultByItemId.set(item.id, guarded);
      }
    }
  }

  // Cross-field semantic & technical inconsistency pass (after all items are resolved)
  const crossFieldInconsistencies = detectCrossFieldInconsistencies({
    items: finalItems,
    photoFacts,
    photoTriage,
    transcript: params.transcript,
  });
  inconsistencies.push(...crossFieldInconsistencies);

  steps.push({
    step: '4-crosscheck-verifier',
    mode: 'deterministic',
    durationMs: Date.now() - t4,
    summary: `${finalItems.filter((i) => i.status === 'filled' && i.type !== 'Title').length} belegt, ${finalItems.filter((i) => i.status === 'conflict').length} Konflikte (${inconsistencies.length} Inkonsistenzen), ${finalItems.filter((i) => i.status === 'missing').length} offen, ${finalItems.filter((i) => i.status === 'needs_human').length} needs_human`,
  });

  // --- STEP 5: EURO RISK RADAR + PARALLEL TAVILY ---
  const t5 = Date.now();
  const { risks, totalRiskMinEur, totalRiskMaxEur } = await buildEuroRiskRadar({
    items: finalItems,
    schema,
    photoFacts,
    photoTriage,
    transcript: params.transcript,
    inconsistencies,
    lookupNorm: params.hooks?.lookupNorm,
  });
  const anyLiveTavily = risks.some((r) => r.citation.source === 'tavily-live');

  steps.push({
    step: '5-euro-risk-radar',
    mode: anyLiveTavily ? 'live-tavily' : 'deterministic',
    durationMs: Date.now() - t5,
    summary: `${risks.length} Flags (${risks.filter((r) => r.level !== 'low').length} Kostenrisiken): ${totalRiskMinEur} bis ${totalRiskMaxEur} €`,
  });

  return {
    visitId: params.visitId,
    schemaId: schema.id,
    schemaName: schema.name,
    mode: usedLiveGemini ? 'live-gemini' : 'demo-fallback',
    analyzedAt: new Date().toISOString(),
    totalDurationMs: Date.now() - pipelineStart,
    photoTriage,
    items: finalItems,
    evidence: evidenceList,
    inconsistencies,
    risks,
    totalRiskMinEur,
    totalRiskMaxEur,
    steps,
  };
}

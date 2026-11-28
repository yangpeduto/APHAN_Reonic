import { buildEuroRiskRadar, type NormLookupFn } from './risk-radar.ts';
import type { ConditionalAction } from './reonic-checklist.types.ts';
import { flattenChecklistItems, getSchemaById } from './schema.ts';
import type {
  ChecklistItemSchema,
  ChecklistSchema,
  GroundedEvidence,
  InputPhoto,
  InputTranscriptSegment,
  PhotoFactObservation,
  PhotoTriageItem,
  PipelineItemResult,
  PipelineStepTrace,
  SiteVisitPipelineResult,
  TranscriptFactObservation,
} from './types.ts';
import { enforceItemGuardrails, verifyQuoteIsVerbatim } from './verifier.ts';

export type LlmProviderHooks = {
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
 * Uses visualCaptionHint (from test cases) + quality metrics — NEVER pretends to be live AI (`mode: 'demo-fallback'`).
 */
function deterministicTriage(
  photos: InputPhoto[],
  imageSlotItems: ChecklistItemSchema[],
): PhotoTriageItem[] {
  return photos.map((p) => {
    const issues: PhotoTriageItem['qualityIssues'] = [];
    if (p.quality && p.quality.sharpness < 35) issues.push('blurry');
    if (p.quality && p.quality.brightness < 45) issues.push('too_dark');

    const text = `${p.visualCaptionHint ?? ''} ${p.fileName}`.toLowerCase();
    if (text.includes('closed') || text.includes('verplombt') || text.includes('geschlossen')) {
      issues.push('closed_cover');
    }

    const assignedSlotItemIds: string[] = [];
    for (const slot of imageSlotItems) {
      const slotKey = `${slot.id} ${slot.label}`.toLowerCase();
      if (
        (slotKey.includes('roof') || slotKey.includes('dach')) &&
        (text.includes('roof') ||
          text.includes('dach') ||
          text.includes('pfanne') ||
          text.includes('wellfaser'))
      ) {
        assignedSlotItemIds.push(slot.id);
      } else if (
        (slotKey.includes('connection') || slotKey.includes('hak')) &&
        (text.includes('hak') || text.includes('hausanschluss') || text.includes('connection_box'))
      ) {
        assignedSlotItemIds.push(slot.id);
      } else if (
        (slotKey.includes('meter') || slotKey.includes('zählerschrank')) &&
        (text.includes('meter') || text.includes('zähler') || text.includes('schraubsicherung'))
      ) {
        assignedSlotItemIds.push(slot.id);
      } else if (
        (slotKey.includes('heating') || slotKey.includes('heizung')) &&
        (text.includes('boiler') ||
          text.includes('tank') ||
          text.includes('speicher') ||
          text.includes('gaskessel') ||
          text.includes('heizung'))
      ) {
        assignedSlotItemIds.push(slot.id);
      } else if (
        (slotKey.includes('hp_location') || slotKey.includes('aufstellort')) &&
        (text.includes('outdoor') ||
          text.includes('garten') ||
          text.includes('außen') ||
          text.includes('aufstellort'))
      ) {
        assignedSlotItemIds.push(slot.id);
      }
    }

    return {
      photoId: p.id,
      fileName: p.fileName,
      assignedSlotItemIds,
      qualityPassed: !issues.includes('blurry') && !issues.includes('too_dark'),
      qualityIssues: issues,
      summary: p.visualCaptionHint ?? `Aufnahme ${p.fileName}`,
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

  for (const t of triage) {
    const photo = photos.find((p) => p.id === t.photoId)!;
    const hint = `${photo.visualCaptionHint ?? ''}`.toLowerCase();

    for (const slotId of t.assignedSlotItemIds) {
      if (t.qualityPassed && itemById.has(slotId)) {
        facts.push({
          itemId: slotId,
          photoId: photo.id,
          proposedValues: [photo.id],
          confidence: 0.95,
          box_2d: [80, 80, 920, 920],
          observation: `Foto im Slot zugeordnet (${photo.fileName}).`,
        });
      }
    }

    if (!t.qualityPassed) continue;

    if (hint.includes('frankfurter pfanne') || hint.includes('frankfurt pan')) {
      if (itemById.has('roof_tile_type')) {
        facts.push({
          itemId: 'roof_tile_type',
          photoId: photo.id,
          proposedValues: ['Frankfurter Pfanne'],
          confidence: 0.92,
          box_2d: [180, 140, 760, 860],
          observation: 'Betondachstein Frankfurter Pfanne im Dachfoto erkennbar.',
        });
      }
    }
    if (
      hint.includes('wellfaserzement') ||
      hint.includes('corrugated fibre cement') ||
      hint.includes('asbest')
    ) {
      if (itemById.has('roof_tile_type')) {
        facts.push({
          itemId: 'roof_tile_type',
          photoId: photo.id,
          proposedValues: ['Wellfaserzement (Asbest prüfen)'],
          confidence: 0.91,
          box_2d: [120, 100, 820, 900],
          observation: 'Graue gewellte Faserzementplatten — Asbestverdacht vor Montage klären.',
          hazardTags: ['corrugated_fibre_cement_asbestos'],
        });
      }
    }
    if (hint.includes('gerüst frei') || hint.includes('scaffolding clear')) {
      if (itemById.has('scaffolding_possible')) {
        facts.push({
          itemId: 'scaffolding_possible',
          photoId: photo.id,
          proposedValues: ['Ja'],
          confidence: 0.86,
          box_2d: [500, 100, 950, 880],
          observation: 'Freie Stellfläche an der Traufseite für Fassadengerüst sichtbar.',
        });
      }
    }
    if (
      hint.includes('schraubsicherung') ||
      hint.includes('screw fuse') ||
      hint.includes('holztafel')
    ) {
      if (itemById.has('meter_cabinet_replacement')) {
        facts.push({
          itemId: 'meter_cabinet_replacement',
          photoId: photo.id,
          proposedValues: ['Ja'],
          confidence: 0.94,
          box_2d: [150, 220, 780, 790],
          observation: 'Alte Zählertafel mit Schraubsicherungen ohne SLS/ÜSS erkannt.',
          hazardTags: ['old_meter_cabinet_screw_fuses'],
        });
      }
    } else if (hint.includes('moderner zählerschrank') || hint.includes('sls vorhanden')) {
      if (itemById.has('meter_cabinet_replacement')) {
        facts.push({
          itemId: 'meter_cabinet_replacement',
          photoId: photo.id,
          proposedValues: ['Nein'],
          confidence: 0.9,
          box_2d: [120, 200, 850, 800],
          observation: 'Moderner Zählerschrank nach VDE-AR-N 4100 mit SLS und Reservefeld.',
        });
      }
    }
    if (hint.includes('verplombt') || hint.includes('closed cover')) {
      if (itemById.has('main_fuse_rating')) {
        facts.push({
          itemId: 'main_fuse_rating',
          photoId: photo.id,
          proposedValues: [],
          confidence: 0.9,
          box_2d: [300, 280, 720, 720],
          closedOrUnreadable: true,
          observation: 'Hausanschlusskasten geschlossen/verplombt — Nennstrom nicht ablesbar.',
        });
      }
    } else if (hint.includes('nh00 63a') || hint.includes('hauptsicherung 63 a')) {
      if (itemById.has('main_fuse_rating')) {
        facts.push({
          itemId: 'main_fuse_rating',
          photoId: photo.id,
          proposedValues: ['63 A'],
          confidence: 0.91,
          box_2d: [340, 320, 640, 680],
          observation: 'Typenschild/Sicherungseinsatz 63 A lesbar.',
        });
      }
    }
    if (hint.includes('warmwasserspeicher') || hint.includes('hot water tank')) {
      if (itemById.has('hot_water_supply')) {
        facts.push({
          itemId: 'hot_water_supply',
          photoId: photo.id,
          proposedValues: ['Warmwasserspeicher'],
          confidence: 0.93,
          box_2d: [200, 420, 890, 860],
          observation: 'Stehender Warmwasserspeicher neben Heizkessel im Keller sichtbar.',
        });
      }
    }
    if (hint.includes('abstand 3m') || hint.includes('distance 3m')) {
      if (itemById.has('hp_distance_neighbours')) {
        facts.push({
          itemId: 'hp_distance_neighbours',
          photoId: photo.id,
          proposedValues: ['<5 m'],
          confidence: 0.85,
          box_2d: [250, 120, 850, 900],
          observation: 'Aufstellfläche nahe Nachbargrenze (< 5 m).',
          hazardTags: ['hp_distance_under_5m'],
        });
      }
    } else if (hint.includes('abstand 8m') || hint.includes('distance 8m')) {
      if (itemById.has('hp_distance_neighbours')) {
        facts.push({
          itemId: 'hp_distance_neighbours',
          photoId: photo.id,
          proposedValues: ['5–10 m'],
          confidence: 0.87,
          box_2d: [240, 150, 840, 860],
          observation: 'Freier Gartenstreifen mit ca. 7–8 m Abstand zum Nachbargebäude.',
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

  for (const seg of transcript) {
    const lower = seg.text.toLowerCase();

    if (
      itemById.has('implementation_timeline') &&
      (lower.includes('2 bis 3 monaten') ||
        lower.includes('2–3 monaten') ||
        lower.includes('2 to 3 months'))
    ) {
      facts.push({
        itemId: 'implementation_timeline',
        segmentId: seg.id,
        proposedValues: ['In 2–3 Monaten'],
        verbatimQuote: seg.text,
        confidence: 0.93,
      });
    } else if (itemById.has('implementation_timeline') && lower.includes('sofort')) {
      facts.push({
        itemId: 'implementation_timeline',
        segmentId: seg.id,
        proposedValues: ['Sofort (ASAP)'],
        verbatimQuote: seg.text,
        confidence: 0.92,
      });
    }

    if (
      itemById.has('listed_building') &&
      (lower.includes('kein denkmalschutz') || lower.includes('nicht unter denkmalschutz'))
    ) {
      facts.push({
        itemId: 'listed_building',
        segmentId: seg.id,
        proposedValues: ['Nein'],
        verbatimQuote: seg.text,
        confidence: 0.95,
      });
    }

    if (itemById.has('hot_water_supply') && lower.includes('durchlauferhitzer')) {
      facts.push({
        itemId: 'hot_water_supply',
        segmentId: seg.id,
        proposedValues: ['Durchlauferhitzer'],
        verbatimQuote: seg.text,
        confidence: 0.84,
      });
    } else if (itemById.has('hot_water_supply') && lower.includes('warmwasserspeicher')) {
      facts.push({
        itemId: 'hot_water_supply',
        segmentId: seg.id,
        proposedValues: ['Warmwasserspeicher'],
        verbatimQuote: seg.text,
        confidence: 0.88,
      });
    }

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
 * Core 5-Step Schema-Agnostic Pipeline (F1 + F3):
 * Step 1: Photo Triage & Quality Check
 * Step 2: Photo Facts with 2D Bounding Boxes (`box_2d`)
 * Step 3: Transcript Facts with Verbatim Quote Verification
 * Step 4: Cross-Check + Deterministic Schema Verifier (`filled | missing | conflict | needs_human`)
 * Step 5: Euro Risk Radar + Tavily Norm Citations
 */
export async function runSiteVisitPipeline(params: {
  visitId: string;
  schema?: ChecklistSchema;
  schemaId?: string;
  photos: InputPhoto[];
  transcript: InputTranscriptSegment[];
  hooks?: LlmProviderHooks;
}): Promise<SiteVisitPipelineResult> {
  const schema = params.schema ?? getSchemaById(params.schemaId);
  const allItems = flattenChecklistItems(schema);
  const imageSlotItems = allItems.filter((i) => i.type === 'Image');
  const steps: PipelineStepTrace[] = [];
  let usedLiveGemini = false;

  // --- STEP 1: PHOTO TRIAGE & QUALITY + PARALLEL STEP 3: TRANSCRIPT QUOTES ---
  const hasBase64Photos = params.photos.some((p) => p.base64Data);
  const t1 = Date.now();
  const triagePromise =
    params.hooks?.triagePhotosWithGemini && hasBase64Photos
      ? params.hooks.triagePhotosWithGemini(params.photos, imageSlotItems).then((res) => ({
          triage: res.triage,
          live: true,
          durationMs: Date.now() - t1,
          modelUsed: res.modelUsed,
        }))
      : Promise.resolve({
          triage: deterministicTriage(params.photos, imageSlotItems),
          live: false,
          durationMs: Date.now() - t1,
          modelUsed: '',
        });

  const t3 = Date.now();
  const transcriptPromise =
    params.hooks?.extractTranscriptFactsWithGemini && params.transcript.length > 0
      ? params.hooks.extractTranscriptFactsWithGemini(params.transcript, allItems).then((res) => ({
          facts: res.facts,
          live: true,
          durationMs: Date.now() - t3,
          modelUsed: res.modelUsed,
        }))
      : Promise.resolve({
          facts: deterministicTranscriptFacts(params.transcript, allItems),
          live: false,
          durationMs: Date.now() - t3,
          modelUsed: '',
        });

  const [triageOut, transcriptOut] = await Promise.all([triagePromise, transcriptPromise]);
  const photoTriage = triageOut.triage;
  const rawTranscriptFacts = transcriptOut.facts;
  if (triageOut.live || transcriptOut.live) usedLiveGemini = true;

  steps.push({
    step: '1-photo-triage',
    mode: triageOut.live ? 'live-gemini' : 'deterministic',
    durationMs: triageOut.durationMs,
    summary: triageOut.live
      ? `${photoTriage.length} Fotos sortiert & geprüft (${triageOut.modelUsed})`
      : `${photoTriage.length} Fotos geprüft (${photoTriage.filter((x) => !x.qualityPassed).length} Qualitätswarnungen)`,
  });

  // --- STEP 2: PHOTO FACTS + BOX_2D ---
  const t2 = Date.now();
  let photoFacts: PhotoFactObservation[];
  const usablePhotos = params.photos.filter((p) => {
    const tr = photoTriage.find((x) => x.photoId === p.id);
    return tr ? tr.qualityPassed : true;
  });

  if (params.hooks?.extractPhotoFactsWithGemini && usablePhotos.some((p) => p.base64Data)) {
    const res = await params.hooks.extractPhotoFactsWithGemini(usablePhotos, allItems);
    photoFacts = res.facts;
    usedLiveGemini = true;
    steps.push({
      step: '2-photo-facts-box2d',
      mode: 'live-gemini',
      durationMs: Date.now() - t2,
      summary: `${photoFacts.length} Bild-Beobachtungen mit box_2d extrahiert (${res.modelUsed})`,
    });
  } else {
    photoFacts = deterministicPhotoFacts(params.photos, photoTriage, allItems);
    steps.push({
      step: '2-photo-facts-box2d',
      mode: 'deterministic',
      durationMs: Date.now() - t2,
      summary: `${photoFacts.length} Bild-Beobachtungen mit box_2d extrahiert`,
    });
  }

  steps.push({
    step: '3-transcript-quotes',
    mode: transcriptOut.live ? 'live-gemini' : 'deterministic',
    durationMs: transcriptOut.durationMs,
    summary: transcriptOut.live
      ? `${rawTranscriptFacts.length} Gesprächs-Aussagen extrahiert (${transcriptOut.modelUsed})`
      : `${rawTranscriptFacts.length} Gesprächs-Aussagen extrahiert`,
  });

  // Verify every quote strictly against the original transcript segment!
  const segById = new Map(params.transcript.map((s) => [s.id, s]));
  const segIndexById = new Map(params.transcript.map((s, idx) => [s.id, idx]));
  const transcriptFacts = rawTranscriptFacts.map((tf) => ({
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
      const ev: GroundedEvidence = {
        id: evId,
        type: 'photo',
        photoId: photo.id,
        file: photo.fileName,
        label: `${photo.fileName} — ${pf.observation}`,
        box_2d: pf.box_2d,
      };
      evidenceMap.set(evId, ev);
      evidenceList.push(ev);
    }
    return evId;
  };

  const registerTranscriptEvidence = (tf: TranscriptFactObservation): string | null => {
    if (!tf.verbatimVerified) return null;
    const seg = segById.get(tf.segmentId);
    if (!seg) return null;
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
      };
      evidenceMap.set(evId, ev);
      evidenceList.push(ev);
    }
    return evId;
  };

  const finalItems: PipelineItemResult[] = [];
  const resultByItemId = new Map<string, PipelineItemResult>();

  const isPartFilled = (itemId: string, partId: string): boolean => {
    // Direct expanded ImagePart slot (`${itemId}::${partId}`)
    const expanded = resultByItemId.get(`${itemId}::${partId}`);
    if (expanded) {
      return !expanded.hiddenByCondition && expanded.value.length > 0;
    }
    const base = resultByItemId.get(itemId);
    if (!base || base.hiddenByCondition) return false;
    return Boolean(base.selectedPartIds?.includes(partId));
  };

  const isVisible = (cond?: ConditionalAction): boolean => {
    if (!cond) return true;
    const actualFilled = isPartFilled(cond.condition.itemId, cond.condition.partId);
    const conditionHolds = actualFilled === cond.condition.filled;
    return cond.action === 'show' ? conditionHolds : !conditionHolds;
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
          const matchingTriage = photoTriage.filter((tr) =>
            tr.assignedSlotItemIds.includes(item.id),
          );
          const goodPhotos = matchingTriage.filter((tr) => tr.qualityPassed);
          const badPhotos = matchingTriage.filter((tr) => !tr.qualityPassed);

          let draft: PipelineItemResult;
          if (goodPhotos.length > 0) {
            const evIds = goodPhotos.map((gp) =>
              registerPhotoEvidence({
                itemId: item.id,
                photoId: gp.photoId,
                proposedValues: [gp.photoId],
                confidence: 0.95,
                box_2d: [60, 60, 940, 940],
                observation: gp.summary,
              }),
            );
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              value: goodPhotos.map((gp) => gp.fileName),
              status: 'filled',
              confidence: 0.95,
              evidence: [],
              evidenceIds: evIds,
              note: `${goodPhotos.length} geprüfte Aufnahme(n) zugeordnet.`,
              humanEdited: false,
            };
          } else if (badPhotos.length > 0) {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              value: [],
              status: 'needs_human',
              confidence: 0,
              evidence: [],
              evidenceIds: [],
              note: `Aufnahme (${badPhotos.map((b) => b.fileName).join(', ')}) unscharf oder zu dunkel — bitte neu aufnehmen.`,
              humanEdited: false,
            };
          } else {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: 'Image',
              value: [],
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

        const pFacts = photoFacts.filter((f) => f.itemId === item.id);
        const tFacts = transcriptFacts.filter((f) => f.itemId === item.id && f.verbatimVerified);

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

        const pPrimary = pFacts.find((f) => !f.closedOrUnreadable && f.proposedValues.length > 0);
        const tPrimary = tFacts.find((f) => f.proposedValues.length > 0);

        let draft: PipelineItemResult;
        if (pPrimary && tPrimary) {
          const pNorm = JSON.stringify([...pPrimary.proposedValues].sort());
          const tNorm = JSON.stringify([...tPrimary.proposedValues].sort());
          const pEvId = registerPhotoEvidence(pPrimary);
          const tEvId = registerTranscriptEvidence(tPrimary);
          const evIds = [pEvId, ...(tEvId ? [tEvId] : [])];

          if (pNorm !== tNorm) {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: item.type,
              value: pPrimary.proposedValues,
              photoValue: pPrimary.proposedValues,
              transcriptValue: tPrimary.proposedValues,
              status: 'conflict',
              confidence: Math.min(pPrimary.confidence, tPrimary.confidence),
              evidence: [],
              evidenceIds: evIds,
              note: `Widerspruch: Laut Gespräch „${tPrimary.proposedValues.join(', ')}“, auf dem Foto jedoch „${pPrimary.proposedValues.join(', ')}“ sichtbar.`,
              humanEdited: false,
            };
          } else {
            draft = {
              id: item.id,
              parentItemId: item.parentItemId,
              partId: item.partId,
              label: item.label,
              type: item.type,
              value: pPrimary.proposedValues,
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
              ? 'Keine Angabe in Fotos oder Gespräch gefunden — bitte ergänzen.'
              : 'Nicht vor Ort erfasst — bei Bedarf durch Fachperson nachtragen.',
            humanEdited: false,
          };
        }

        const guarded = enforceItemGuardrails(item, draft, evidenceMap);
        finalItems.push(guarded);
        resultByItemId.set(item.id, guarded);
      }
    }
  }

  steps.push({
    step: '4-crosscheck-verifier',
    mode: 'deterministic',
    durationMs: Date.now() - t4,
    summary: `${finalItems.filter((i) => i.status === 'filled' && i.type !== 'Title').length} belegt, ${finalItems.filter((i) => i.status === 'conflict').length} Konflikte, ${finalItems.filter((i) => i.status === 'missing').length} offen, ${finalItems.filter((i) => i.status === 'needs_human').length} needs_human`,
  });

  // --- STEP 5: EURO RISK RADAR + TAVILY ---
  const t5 = Date.now();
  const { risks, totalRiskMinEur, totalRiskMaxEur } = await buildEuroRiskRadar({
    items: finalItems,
    photoFacts,
    lookupNorm: params.hooks?.lookupNorm,
  });
  const anyLiveTavily = risks.some((r) => r.citation.source === 'tavily-live');
  steps.push({
    step: '5-euro-risk-radar',
    mode: anyLiveTavily ? 'live-tavily' : 'deterministic',
    durationMs: Date.now() - t5,
    summary: `${risks.length} Kostenrisiken erkannt (${totalRiskMinEur}–${totalRiskMaxEur} €)`,
  });

  return {
    visitId: params.visitId,
    schemaId: schema.id,
    schemaName: schema.name,
    mode: usedLiveGemini ? 'live-gemini' : 'demo-fallback',
    analyzedAt: new Date().toISOString(),
    photoTriage,
    items: finalItems,
    evidence: evidenceList,
    risks,
    totalRiskMinEur,
    totalRiskMaxEur,
    steps,
  };
}

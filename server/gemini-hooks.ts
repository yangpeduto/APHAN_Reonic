import type { LlmProviderHooks } from '../src/pipeline/analyze.ts';
import type {
  BoundingBox2D,
  ChecklistItemSchema,
  HazardTag,
  InputPhoto,
  InputTranscriptSegment,
  PhotoFactObservation,
  PhotoTriageItem,
  TranscriptFactObservation,
} from '../src/pipeline/types.ts';
import { normalizeComponentBox2d } from '../src/pipeline/verifier.ts';
import { getServerConfig } from './env.ts';
import { cleanGermanModelText } from './german-text.ts';
import { generateGeminiJson, type GeminiInlinePart } from './partners/gemini.ts';
import { lookupNormViaTavily } from './partners/tavily.ts';

function sanitizeBox2d(raw: unknown): BoundingBox2D | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n)))));
  if (nums.some((n) => Number.isNaN(n))) return undefined;
  return normalizeComponentBox2d([nums[0], nums[1], nums[2], nums[3]]).box_2d;
}

function clampConfidence(raw: unknown, fallback = 0.88): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

/**
 * One spelling for a current rating: "63A", "63 Ampere", "3x 63A" all become "63 A", so the
 * same fuse from photo and conversation never shows up as two different values.
 */
export function normalizeAmpereValue(value: string): string {
  const m = value.trim().match(/^(?:[1-3]\s*[x×]\s*)?(\d{2,3})\s*(?:a|amps?|ampere)$/i);
  return m ? `${m[1]} A` : value.trim();
}

function normalizeProposedValues(raw: unknown): string[] {
  const values = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? [raw]
      : typeof raw === 'number' && Number.isFinite(raw)
        ? [String(raw)]
        : [];
  return values.map(normalizeAmpereValue).filter((s) => s.length > 0);
}

function unwrapArray<T>(val: unknown, key: string): T[] {
  if (Array.isArray(val)) return val as T[];
  if (val && typeof val === 'object' && Array.isArray((val as Record<string, unknown>)[key])) {
    return (val as Record<string, unknown>)[key] as T[];
  }
  return [];
}

const VALID_HAZARD_TAGS = new Set<HazardTag>([
  'corrugated_fibre_cement_asbestos',
  'old_meter_cabinet_screw_fuses',
  'main_fuse_35a_bottleneck',
  'scaffolding_blocked_conservatory',
  'beaver_tail_tiles',
  'narrow_access_stairs',
  'hp_distance_under_5m',
  'solar_thermal_present',
  'existing_pv_present',
  'sealed_hak_unreadable',
  'heritage_listed_building',
]);

const VALID_ISSUES = new Set<'blurry' | 'too_dark' | 'closed_cover' | 'obstructed'>([
  'blurry',
  'too_dark',
  'closed_cover',
  'obstructed',
]);

function sanitizeHazardTags(raw: unknown): HazardTag[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const filtered = raw.filter(
    (x): x is HazardTag => typeof x === 'string' && VALID_HAZARD_TAGS.has(x as HazardTag),
  );
  return filtered.length > 0 ? filtered : undefined;
}

function isPurelyNonVisualQuestion(label: string): boolean {
  const l = label.toLowerCase();
  return (
    l.includes('date of birth') ||
    l.includes('geburtsdatum') ||
    l.includes('competing offer') ||
    l.includes('gegenangebot') ||
    l.includes('when should') ||
    l.includes('ownership') ||
    l.includes('eigentum') ||
    l.includes('smart energy') ||
    l.includes('14a enwg') ||
    l.includes('reduced grid') ||
    l.includes('control box') ||
    l.includes('steuerbox') ||
    l.includes('apply for a meter') ||
    l.includes('need merging') ||
    l.includes('other customer wishes') ||
    l.includes('kundenwünsch') ||
    l.includes('heritage') ||
    l.includes('denkmalschutz') ||
    l.includes('photo quality check') ||
    l.includes('desired charging power') ||
    l.includes('ladeleistung') ||
    l === 'property type' ||
    l === 'meter cabinet number' ||
    l === 'meter number'
  );
}

type DedupedCatalogEntry = {
  code: string;
  items: ChecklistItemSchema[];
  promptEntry: {
    code: string;
    label: string;
    type: string;
    options?: string[];
    hint?: string;
  };
};

function buildDedupedCatalog(items: ChecklistItemSchema[]): {
  entries: DedupedCatalogEntry[];
  byCode: Map<string, ChecklistItemSchema[]>;
} {
  const bySignature = new Map<string, DedupedCatalogEntry>();
  const byCode = new Map<string, ChecklistItemSchema[]>();

  for (const it of items) {
    const sig = `${it.type}|${it.label.trim().toLowerCase()}|${(it.options ?? []).join('||')}`;
    const existing = bySignature.get(sig);
    if (existing) {
      existing.items.push(it);
      continue;
    }
    const code = `F${bySignature.size + 1}`;
    const shortHint = it.hint ? it.hint.trim().slice(0, 70) : undefined;
    const entry: DedupedCatalogEntry = {
      code,
      items: [it],
      promptEntry: {
        code,
        label: it.label,
        type: it.type,
        ...(it.options?.length ? { options: it.options } : {}),
        ...(shortHint ? { hint: shortHint } : {}),
      },
    };
    bySignature.set(sig, entry);
    byCode.set(code, entry.items);
  }

  return { entries: Array.from(bySignature.values()), byCode };
}

function hasPhotoBytes(p: InputPhoto): boolean {
  return typeof p.base64Data === 'string' && p.base64Data.trim().length > 0;
}

/**
 * Pure fail-closed parser for Gemini multimodal photo triage & facts responses.
 * Exported for unit-testing every fail-closed branch without live network calls.
 */
export function parseGeminiPhotoAnalysisResponse(params: {
  data: { triage?: unknown[]; facts?: unknown[] } | null | undefined;
  photos: InputPhoto[];
  imageSlotItems: ChecklistItemSchema[];
  byCode: Map<string, ChecklistItemSchema[]>;
  photoCodeToId: Map<string, string>;
  slotAliasToReal: Map<string, string>;
}): { triage: PhotoTriageItem[]; facts: PhotoFactObservation[] } {
  const { data, photos, imageSlotItems, byCode, photoCodeToId, slotAliasToReal } = params;
  const triageRows = unwrapArray<Record<string, unknown>>(data, 'triage');
  const photoIdToCode = new Map<string, string>();
  for (const [code, id] of photoCodeToId.entries()) {
    photoIdToCode.set(id, code);
  }

  const triage: PhotoTriageItem[] = photos.map((p) => {
    const pCode = photoIdToCode.get(p.id);
    const hasBytes = hasPhotoBytes(p);
    const found = hasBytes
      ? triageRows.find(
          (r) =>
            r &&
            typeof r === 'object' &&
            ((pCode !== undefined && (r.p ?? r.photo ?? r.photoId) === pCode) ||
              r.photoId === p.id),
        )
      : undefined;

    const rawSlotVal = found?.s ?? found?.slots ?? found?.assignedSlotItemIds;
    const rawSlots = Array.isArray(rawSlotVal) ? rawSlotVal.map(String) : [];
    const mappedSlots = hasBytes
      ? rawSlots
          .map((code) => slotAliasToReal.get(code) ?? code)
          .filter((id) => imageSlotItems.some((s) => s.id === id))
      : [];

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

    const rawIssVal = found?.iss !== undefined ? found.iss : found?.qualityIssues;
    // Fail closed: require an explicit, valid array of known issue codes (never accept missing/malformed fields).
    const hasValidIssuesField =
      Array.isArray(rawIssVal) &&
      rawIssVal.every((x) => typeof x === 'string' && VALID_ISSUES.has(x as 'blurry'));
    const issues = new Set<'blurry' | 'too_dark' | 'closed_cover' | 'obstructed'>();
    if (Array.isArray(rawIssVal)) {
      for (const x of rawIssVal) {
        if (typeof x === 'string' && VALID_ISSUES.has(x as 'blurry')) {
          issues.add(x as 'blurry');
        }
      }
    }
    if (localBlur) issues.add('blurry');
    if (localDark) issues.add('too_dark');
    if ((!hasBytes || localWarn) && !issues.has('blurry') && !issues.has('too_dark')) {
      issues.add('obstructed');
    }

    // Fail closed: require image bytes, a matching triage row, strict boolean ok === true,
    // a valid issues array, and zero local quality warnings.
    const rawOk = found?.ok !== undefined ? found.ok : found?.qualityPassed;
    const modelOk = hasBytes && found !== undefined && rawOk === true && hasValidIssuesField;
    const qualityPassed =
      modelOk &&
      !localBlur &&
      !localDark &&
      !localWarn &&
      !issues.has('blurry') &&
      !issues.has('too_dark');

    const focusBox2d = qualityPassed ? sanitizeBox2d(found?.box ?? found?.box_2d) : undefined;
    const slotBoxes: Record<string, BoundingBox2D> = {};
    const slotSummaries: Record<string, string> = {};
    if (qualityPassed && mappedSlots.length > 1 && Array.isArray(found?.per)) {
      for (const entry of found.per as { s?: unknown; box?: unknown; sum?: unknown }[]) {
        const slotId = slotAliasToReal.get(String(entry?.s ?? ''));
        if (!slotId || !mappedSlots.includes(slotId)) continue;
        const box = sanitizeBox2d(entry.box);
        if (box) slotBoxes[slotId] = box;
        if (typeof entry.sum === 'string' && entry.sum.trim()) {
          slotSummaries[slotId] = cleanGermanModelText(entry.sum.trim());
        }
      }
    }

    return {
      photoId: p.id,
      fileName: p.fileName,
      assignedSlotItemIds: mappedSlots,
      qualityPassed,
      qualityIssues: Array.from(issues),
      // Never echo caller-controlled file names into evidence summaries (Aikido retest #2, PR #38).
      summary: !hasBytes
        ? 'Metadaten-Foto ohne Bilddaten: abgelehnt.'
        : cleanGermanModelText(String(found?.sum || found?.summary || 'Geprüfte Aufnahme')),
      ...(focusBox2d ? { focusBox2d } : {}),
      ...(Object.keys(slotBoxes).length > 0 ? { slotBoxes } : {}),
      ...(Object.keys(slotSummaries).length > 0 ? { slotSummaries } : {}),
    };
  });

  const passedPhotoIds = new Set(triage.filter((t) => t.qualityPassed).map((t) => t.photoId));
  const bytesPhotoIds = new Set(photos.filter(hasPhotoBytes).map((p) => p.id));

  const factRows = unwrapArray<Record<string, unknown>>(data, 'facts');
  const facts: PhotoFactObservation[] = [];
  for (const r of factRows) {
    if (!r || typeof r !== 'object') continue;
    const matchedItems = byCode.get(String(r.i ?? r.item ?? r.itemId ?? ''));
    const realPhotoId = photoCodeToId.get(String(r.p ?? r.photo ?? r.photoId ?? ''));
    if (!matchedItems || !realPhotoId || !bytesPhotoIds.has(realPhotoId)) continue;
    const vals = normalizeProposedValues(r.v ?? r.proposedValues);
    const closed = Boolean(r.closed ?? r.closedOrUnreadable);
    if (!passedPhotoIds.has(realPhotoId) && !(closed && vals.length === 0)) continue;
    const box = sanitizeBox2d(r.box ?? r.box_2d);
    const haz = sanitizeHazardTags(r.haz ?? r.hazardTags);
    const conf = clampConfidence(r.c ?? r.confidence, 0.88);
    const obs = cleanGermanModelText(String(r.obs ?? r.observation ?? ''));

    for (const itemObj of matchedItems) {
      facts.push({
        itemId: itemObj.id,
        photoId: realPhotoId,
        proposedValues: vals,
        confidence: conf,
        box_2d: box,
        observation: obs,
        closedOrUnreadable: closed,
        hazardTags: haz,
      });
    }
  }

  return { triage, facts };
}

/**
 * Short-alias mapping (`P1..Pn`, `SLOT1..Sm`, `F1..Fk`, `S1..Sl`) + deduplicated question catalog +
 * `thinkingLevel: 'MINIMAL'` + `MEDIA_RESOLUTION_MEDIUM` single-upload multimodal pass.
 * Runs Vision (`analyzePhotosWithGemini`) in parallel with `extractTranscriptFactsWithGemini` (< 20s stage target).
 */
export function createLiveServerHooks(opts?: { useCache?: boolean }): LlmProviderHooks {
  const cfg = getServerConfig();
  if (!cfg.geminiKey) {
    return { lookupNorm: lookupNormViaTavily };
  }
  const useCache = opts?.useCache;

  return {
    lookupNorm: lookupNormViaTavily,

    async analyzePhotosWithGemini(
      photos: InputPhoto[],
      imageSlotItems: ChecklistItemSchema[],
      items: ChecklistItemSchema[],
    ) {
      const visualItems = items.filter(
        (i) =>
          i.type !== 'Title' &&
          i.type !== 'Signature' &&
          i.type !== 'Image' &&
          !isPurelyNonVisualQuestion(i.label),
      );
      const photoCodeToId = new Map<string, string>();
      const slotAliasToReal = new Map<string, string>();
      const { entries, byCode } = buildDedupedCatalog(visualItems);

      const parts: GeminiInlinePart[] = [];
      let liveIdx = 0;
      for (const p of photos) {
        if (!hasPhotoBytes(p)) continue;
        const pCode = `P${++liveIdx}`;
        photoCodeToId.set(pCode, p.id);
        parts.push({ text: `PHOTO="${pCode}"` });
        parts.push({ inlineData: { mimeType: p.mimeType, data: p.base64Data! } });
      }

      // Metadata-only photos are never sent to Gemini and always fail closed.
      if (liveIdx === 0) {
        const parsed = parseGeminiPhotoAnalysisResponse({
          data: { triage: [], facts: [] },
          photos,
          imageSlotItems,
          byCode,
          photoCodeToId,
          slotAliasToReal,
        });
        return { ...parsed, modelUsed: 'skipped-no-image-bytes' };
      }

      const slotCatalog = imageSlotItems.map((s, idx) => {
        const sCode = `SLOT${idx + 1}`;
        slotAliasToReal.set(sCode, s.id);
        return {
          code: sCode,
          label: s.label,
          req: Boolean(s.required),
          ...(s.hint ? { hint: s.hint.slice(0, 65) } : {}),
        };
      });

      parts.push({
        text: `Image Slots:\n${JSON.stringify(slotCatalog)}\n\nVisual Questions:\n${JSON.stringify(entries.map((e) => e.promptEntry))}`,
      });

      const { data, modelUsed } = await generateGeminiJson<{
        triage?: unknown[];
        facts?: unknown[];
      }>({
        systemInstruction: [
          'Multimodal Site-Visit Vision Analyzer (PV, Heat Pump & Electrical). Return BOTH `triage` and `facts` in one compact JSON object.',
          '1) `triage`: For EVERY photo P1..Pn, assign its best-matching primary SLOT code in `s` (normally 1 photo -> 1 primary slot; ONLY when one photo shows two different required components each completely and clearly, e.g. an open meter cabinet AND a closed HAK side by side, list both slot codes and add `per`, one entry per slot with its own tight `box` around THAT component and its own `sum`, e.g. "per":[{"s":"SLOT3","box":[...],"sum":"Zählerschrank modern, ..."},{"s":"SLOT4","box":[...],"sum":"Hausanschlusskasten 63 A, ..."}]: south facade/lawn/conservatory -> "Scaffolding area", full roof overview -> "Photos of the roof surfaces", close-up of roof tiles -> "Photo of a roof tile", open meter cabinet -> "Photos of the meter cabinet", closed grey/black house service connection box / HAK -> "Photo of the service connection box", boiler/storage tank OR boiler nameplate -> "Photos of the current heating system", outdoor yard/driveway spot -> "Heat pump location outdoors", roof with visible solar thermal collectors -> "Photos of the roof surfaces" OR "Photos of the solar thermal system").',
          '   Set `ok=false` and add `"blurry"` or `"too_dark"` to `iss` ONLY when the photo is severely motion-blurred/defocused or pitch-dark/underexposed so details cannot be read! NOTE: a closed/sealed HAK (`closed_cover`) or a conservatory blocking scaffolding (`obstructed`) is STILL a sharp valid photo (`ok=true`!). Keep `s` populated even if `ok=false`. Optionally include a tight `box` `[ymin,xmin,ymax,xmax]` (0..1000) around the main technical component in that photo (for a heating photo: boiler and storage tank together) (omit `box` if the whole scene is a wide overview).',
          '2) `facts`: Extract ONLY visual facts proven in SHARP (`ok=true`) photos.',
          '   - MULTI-PHOTO CONTRADICTIONS: If two DIFFERENT sharp photos show CONFLICTING facts for the same question (e.g. main house roof has Frankfurt pan tiles in P1 while garage/annex roof has corrugated fibre-cement/asbestos sheets in P2; OR east facade is clear for scaffolding in P3 while south facade has a glass conservatory blocking scaffolding in P4; OR upstairs modern sub-panel in P5 vs. basement old Diazed wooden panel in P6), emit SEPARATE fact entries for EACH photo with its own `p` and `v` so Step 4 detects the Photo-vs-Photo conflict!',
          '   - Radio/Checkbox `v` MUST match exact strings from `options` (distinguish `"Frankfurt pan tile"` = flat-trough concrete tile with rounded roll vs `"Pantile"` = continuous S-curved clay tile; for weathered grey corrugated fibre-cement / Eternit sheets choose `"Other"` plus `haz:["corrugated_fibre_cement_asbestos"]`!).',
          '   - If a sharp roof photo clearly shows solar thermal collectors (dark flat-plate or glass evacuated-tube solar thermal panels on the roof), extract `"Yes"` for `"Is there a solar thermal system?"` with `haz:["solar_thermal_present"]`.',
          '   - If a photo is a close-up of a heating appliance NAMEPLATE (Typenschild; file name often contains "typenschild"), triage it to the heating system slot and write in its `sum` only the values that are clearly legible: manufacturer and model, rated output in kW, year of manufacture, e.g. "Typenschild Viessmann Vitodens 200, 18 kW, Baujahr 2003". Leave out every value that is not legible; never guess or complete one.',
          '   - If a sharp photo shows a closed/sealed HAK with NO external amperage label (no "63A", no "35A"), set `iss:["closed_cover"]` in triage AND emit `haz:["sealed_hak_unreadable"]` (and `closed=true`, `v=[]` if a main-fuse question exists).',
          '   - TIGHT COMPONENT `box` (`[ymin,xmin,ymax,xmax]` 0..1000): Frame ONLY the exact physical component that proves the answer (e.g. ONLY the fuse/breaker row or Diazed screw-fuse block inside the meter cabinet, ONLY the cylindrical hot-water storage tank for a hot-water question, boiler AND storage tank together for the heating system photo slot, ONLY the HAK housing/35A label, ONLY the conservatory blocking the eaves, ONLY the solar thermal collector array, or a 3 to 5 tile patch). NEVER return full-image boxes covering >75% of the photo (such as `[50,50,950,950]`); omit `box` if the entire scene applies uniformly.',
          '   - Include <=10-word `obs`, and optional `haz` from `["corrugated_fibre_cement_asbestos","old_meter_cabinet_screw_fuses","main_fuse_35a_bottleneck","scaffolding_blocked_conservatory","beaver_tail_tiles","narrow_access_stairs","hp_distance_under_5m","solar_thermal_present","existing_pv_present","sealed_hak_unreadable"]`.',
          '   - Keine Gedankenstriche (— oder –) in Sätzen verwenden; stattdessen Doppelpunkt, Komma oder Punkt nutzen (no em-dashes or spaced en-dashes in `sum` or `obs`).',
          '   - Write `sum` and `obs` in plain German with real umlauts (ä, ö, ü, ß), e.g. "Zählerschrank", "Außenfläche", never "Zaehlerschrank" or "Aussenflaeche". Start `obs` and `sum` with a 2 to 4 word tag naming the component and its key finding, then a comma, then the detail (e.g. "Hausanschlusskasten 63 A, Plombe intakt", "Faserzement-Wellplatten, Asbestverdacht auf Nebengebäude", "Gastherme mit Speicher, Buderus und Viessmann"). The tag is shown on the photo: never a room or area word alone ("Heizungsraum", "Außenbereich", "Nebengebäude") and never a lone adjective.',
          'Return JSON: {"triage":[{"p":"P1","s":["SLOT1"],"ok":true,"iss":[],"sum":"...","box":[240,280,620,710]}],"facts":[{"i":"F1","p":"P1","v":["..."],"c":0.92,"box":[260,310,540,680],"obs":"...","closed":false,"haz":[]}]}',
        ].join('\n'),
        parts,
        thinkingLevel: 'LOW',
        mediaResolution: 'MEDIA_RESOLUTION_MEDIUM',
        timeoutMs: 22000,
        useCache,
      });

      const { triage, facts } = parseGeminiPhotoAnalysisResponse({
        data,
        photos,
        imageSlotItems,
        byCode,
        photoCodeToId,
        slotAliasToReal,
      });
      return { triage, facts, modelUsed };
    },

    async extractTranscriptFactsWithGemini(
      transcript: InputTranscriptSegment[],
      items: ChecklistItemSchema[],
    ) {
      // Untrusted caller-supplied client transcripts are never treated as verified visit evidence.
      const trustedTranscript = transcript.filter((s) => s.source !== 'client');
      if (trustedTranscript.length === 0) {
        return { facts: [], modelUsed: 'skipped-client-transcript' };
      }

      const targetItems = items.filter(
        (i) =>
          i.type !== 'Title' &&
          i.type !== 'Signature' &&
          i.type !== 'Image' &&
          i.label.toLowerCase() !== 'photo quality check',
      );
      const segCodeToId = new Map<string, string>();
      const { entries, byCode } = buildDedupedCatalog(targetItems);

      const transcriptLines = trustedTranscript
        .map((s, idx) => {
          const sCode = `S${idx + 1}`;
          segCodeToId.set(sCode, s.id);
          const tag = s.speaker === 'consultant' ? 'C' : s.speaker === 'voice_note' ? 'N' : 'H';
          return `${sCode} [${tag}]: ${s.text}`;
        })
        .join('\n');

      const { data, modelUsed } = await generateGeminiJson<unknown>({
        systemInstruction: [
          'Stage 3 Transcript Fact Extractor (`[H]`=homeowner, `[C]`=consultant, `[N]`=voice note).',
          'RULES:',
          '1. `q` MUST be an exact character-for-character contiguous substring copied from that segment (no `...`, no edits!).',
          '2. Radio/Checkbox `v` MUST use exact option strings from `options` (e.g. grey corrugated 1978 sheets -> `"Other"` when only standard clay/concrete tile names exist).',
          '3. CONTRADICTIONS vs. ON-SITE INSPECTION: If `[H]` guesses early on (e.g. assuming a closed meter cabinet needs no replacement) and `[C]` later physically opens/inspects it and states the technical finding, extract ONLY `[C]`’s inspected finding. HOWEVER, whenever speakers CONTRADICT themselves or each other WITHOUT a physical on-site inspection resolving it (e.g. `[H]` first says `"no heritage protection"` and later says `"actually our street facade is listed under heritage protection"`, OR changes desired kWp from `"10-15 kWp"` to `"5-7 kWp"`, OR first says `"owner and primary residence"` and later says `"deed is in my father\'s name, not the owner"`, OR two DIFFERENT meter serial numbers are stated, OR `[H]` says `"no existing PV"` while also mentioning an existing balcony solar system (`Existing PV system (incl. balcony solar)` -> `"No"` AND `"Yes"`)): you MUST extract ALL conflicting segments as SEPARATE fact entries so Step 4 detects the contradiction!',
          '4. Map any stated electricity meter serial number to `Meter cabinet number` / `Meter number`, and note special building constraints (e.g. 1978 corrugated sheets / conservatory) under `More information about the building`.',
          '5. UNCERTAINTY / MISSING: If a speaker explicitly says they are unsure about a question that has a `"Not sure"` option (such as Meter cabinet replacement), extract `"Not sure"`. If they say `"I don\'t know"` / `"haven\'t measured"` for a question WITHOUT a `"Not sure"` option, OMIT that fact; NEVER guess!',
          '6. Keine Gedankenstriche (— oder –) in generierten Sätzen verwenden; stattdessen Doppelpunkt, Komma oder Punkt nutzen (keep verbatim quote `q` 100% exact).',
          'Return JSON: {"facts":[{"i":"F1","s":"S5","v":["..."],"q":"exact substring","c":0.92}]}',
        ].join('\n'),
        parts: [
          {
            text: `Transcript:\n${transcriptLines}\n\nQuestions:\n${JSON.stringify(entries.map((e) => e.promptEntry))}`,
          },
        ],
        thinkingLevel: 'LOW',
        timeoutMs: 18000,
        useCache,
      });

      const rows = unwrapArray<Record<string, unknown>>(data, 'facts');

      const facts: TranscriptFactObservation[] = [];
      for (const r of rows) {
        if (!r || typeof r !== 'object') continue;
        const matchedItems = byCode.get(String(r.i ?? r.item ?? r.itemId ?? ''));
        const realSegId = segCodeToId.get(String(r.s ?? r.seg ?? r.segmentId ?? ''));
        if (!matchedItems || !realSegId) continue;
        const vals = normalizeProposedValues(r.v ?? r.proposedValues);
        const quote = String(r.q ?? r.verbatimQuote ?? '');
        const conf = clampConfidence(r.c ?? r.confidence, 0.88);
        for (const itemObj of matchedItems) {
          facts.push({
            itemId: itemObj.id,
            segmentId: realSegId,
            proposedValues: vals,
            verbatimQuote: quote,
            confidence: conf,
          });
        }
      }

      return { facts, modelUsed };
    },
  };
}

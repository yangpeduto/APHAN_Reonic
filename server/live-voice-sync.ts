import type { Status } from '../src/domain.ts';
import type { InputTranscriptSegment, VoiceTranscriptionMode } from '../src/pipeline/types.ts';
import { verifyQuoteIsVerbatim } from '../src/pipeline/verifier.ts';
import { getServerConfig } from './env.ts';
import { generateGeminiJson } from './partners/gemini.ts';
import { transcribeAudioBuffer } from './partners/gradium.ts';
import { lookupNormViaTavily } from './partners/tavily.ts';
import { formatSeconds } from './reonic-loader.ts';

export type LiveChecklistTarget = {
  id: string;
  label: string;
  zoneId?: string;
  status: Status;
  value: string[];
  hasPhotoEvidence?: boolean;
  requiresPhoto?: boolean;
  photoProposal?: string;
  humanEdited?: boolean;
};

export type LiveContextTurn = {
  timestamp: string;
  speaker: string;
  text: string;
};

export type LiveHazardKind =
  'none' | 'asbestos_roof' | 'old_meter_cabinet' | 'main_fuse_35a' | 'hp_distance_r290';

export type LiveChecklistFieldPatch = {
  itemId: string;
  nextStatus: Status;
  proposedValue: string;
  shortValue: string;
  verbatimQuote: string;
  speakerRole: 'Kunde' | 'Berater (Solo-Notiz)';
  note: string;
  transcriptProposal?: string;
  protectedHumanEdit?: boolean;
  photoStillRequired?: boolean;
};

export type LiveVoiceRiskPatch = {
  id: string;
  relatedItemId: string;
  severity: 'high' | 'medium';
  title: string;
  explanation: string;
  costMinEur: number;
  costMaxEur: number;
  normCode: string;
  normSnippet: string;
  normUrl?: string;
  normSource: 'tavily-live' | 'curated-fallback';
};

export type DetectedChecklistSuggestion = {
  schemaId: 'reonic-pv-heatpump-v1' | 'reonic-wallbox-check-v1';
  label: string;
  detectedScopes: ('solar' | 'heatpump')[];
};

export type LiveVoiceTurnResult = {
  skipped: boolean;
  transcript: string;
  transcriptionMode: VoiceTranscriptionMode | 'direct-text';
  extractionMode: 'live-gemini' | 'deterministic' | 'none';
  detectedChecklist?: DetectedChecklistSuggestion;
  segment?: {
    id: string;
    timestamp: string;
    startSeconds: number;
    speaker: 'homeowner' | 'consultant' | 'voice_note';
    speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)';
    text: string;
  };
  patches: LiveChecklistFieldPatch[];
  risks: LiveVoiceRiskPatch[];
};

type RawCandidateExtraction = {
  speaker?: string;
  updates?: {
    itemId?: string;
    proposedValue?: string;
    verbatimQuote?: string;
    contradictsPhoto?: boolean;
    requiresHumanReview?: boolean;
    hazard?: string;
    reason?: string;
  }[];
};

function isPurePhotoSlotItem(item: LiveChecklistTarget): boolean {
  if (item.requiresPhoto) return true;
  const idLower = item.id.toLowerCase();
  const labelLower = item.label.toLowerCase();
  return (
    idLower.includes('hak-photo') ||
    idLower.includes('outdoor-location') ||
    idLower.includes('connection-photo') ||
    idLower.startsWith('photo_') ||
    idLower.startsWith('photos_') ||
    /\bfotos?\b/.test(labelLower)
  );
}

function valuesClearlyConflict(existingPhotoVal: string, spokenVal: string): boolean {
  const a = existingPhotoVal.toLowerCase();
  const b = spokenVal.toLowerCase();
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return false;

  const pairs: [RegExp, RegExp][] = [
    [/speicher|boiler|300\s*l/, /durchlauferhitzer|frischwasser|kein(?:en)?\s*speicher/],
    [
      /frankfurter\s*pfanne|betondachstein/,
      /biberschwanz|schiefer|blech|trapez|wellplatte|holzschindel|bitumen/,
    ],
    [/biberschwanz/, /trapez|blech|schiefer|frankfurter\s*pfanne|holzschindel|bitumen/],
    [/vitocal|wärmepumpe/, /gaskessel|ölkessel|vitodens|buderus|vaillant/],
    [/2022/, /\b(198\d|199\d|200\d|201[0-8])\b/],
    [/heizkörper|plattenheizkörper/, /fußbodenheizung|flächenheizung/],
  ];

  for (const [r1, r2] of pairs) {
    if ((r1.test(a) && r2.test(b)) || (r2.test(a) && r1.test(b))) {
      return true;
    }
  }
  return false;
}

function inferSpeakerFromGermanText(text: string): 'Kunde' | 'Berater (Solo-Notiz)' {
  const l = text.toLowerCase();
  if (
    /\b(wir haben|hier haben wir|unser|unsere|bei uns|ich weiß nicht|unter der spüle|im erdgeschoss|meine frau|mein mann)\b/.test(
      l,
    )
  ) {
    return 'Kunde';
  }
  return 'Berater (Solo-Notiz)';
}

/**
 * Infers which Reonic checklist / trade scopes (`solar`, `heatpump`, `wallbox`) are being
 * discussed across the conversation (ignoring negated mentions like "keine Photovoltaik").
 */
export function detectChecklistFromConversation(
  currentText: string,
  recentSegments: LiveContextTurn[] = [],
): DetectedChecklistSuggestion | undefined {
  const combined = [...recentSegments.map((s) => s.text), currentText]
    .join(' ')
    .toLowerCase()
    .replace(
      /\b(kein|keine|keinen|ohne|nicht|auf keinen fall)\s+(?:\w+\s+){0,2}(photovoltaik\w*|solar\w*|pv\w*|wärmepump\w*|wallbox\w*|ladestation\w*)/g,
      ' ',
    );

  const hasWallbox = /\b(wallbox\w*|ladestation\w*|ladeleistung\w*|elektroauto\w*|e-auto\w*)/.test(
    combined,
  );
  const hasSolar =
    /\b(solar(?:anlage|dach|modul|panel)\w*|photovoltaik\w*|\bpv\b|dachziegel\w*|frankfurter\s*pfanne\w*|biberschwanz\w*|wechselrichter\w*|kwp\b|süddach|hauptdach|garagendach|wellplatten)/.test(
      combined,
    );
  const hasHeatpump =
    /\b(wärmepump\w*|außeneinheit\w*|fußbodenheizung\w*|heizkörper\w*|warmwasser\w*|durchlauferhitzer\w*|vitocal|vorlauftemperatur|aufstellort)/.test(
      combined,
    );

  const scopes: ('solar' | 'heatpump')[] = [];
  if (hasSolar) scopes.push('solar');
  if (hasHeatpump) scopes.push('heatpump');

  if (hasWallbox && !hasSolar && !hasHeatpump) {
    return {
      schemaId: 'reonic-wallbox-check-v1',
      label: 'Wallbox & Elektroinstallation',
      detectedScopes: [],
    };
  }
  if (hasSolar && hasHeatpump) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Kombi: Solar + Wärmepumpe + Wallbox' : 'Kombi: Solar + Wärmepumpe',
      detectedScopes: scopes,
    };
  }
  if (hasHeatpump) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Wärmepumpe + Wallbox' : 'Wärmepumpe & Heizung',
      detectedScopes: ['heatpump'],
    };
  }
  if (hasSolar) {
    return {
      schemaId: 'reonic-pv-heatpump-v1',
      label: hasWallbox ? 'Photovoltaik + Wallbox' : 'Photovoltaik & Dach',
      detectedScopes: ['solar'],
    };
  }
  return undefined;
}

function findMatchingSentenceOrClause(fullText: string, pattern: RegExp): string {
  const clauses = fullText
    .split(/(?<=[.!?])\s+|(?<!\d),(?!\d)\s*|\s*[;–—]\s*/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 5);
  const matches = clauses.filter((cl) => pattern.test(cl));
  if (matches.length > 0) {
    const hasSelfCorrection =
      /\b(moment|blödsinn|ach\s*nein|korrektur|stimmt\s*nicht|doch)\b/i.test(fullText);
    return hasSelfCorrection ? matches[matches.length - 1] : matches[0];
  }
  const m = fullText.match(pattern);
  if (!m || m.index === undefined) return fullText.trim();
  const start = Math.max(0, fullText.lastIndexOf(' ', Math.max(0, m.index - 18)));
  const endSpace = fullText.indexOf(' ', Math.min(fullText.length, m.index + m[0].length + 28));
  const end = endSpace === -1 ? fullText.length : endSpace;
  return fullText.slice(start, end).trim();
}

/**
 * Zero-latency deterministic German extractor used in offline/mock tests (`DEMO_FORCE_MOCK=1`)
 * and as a resilient fallback when LLM calls time out. Every quote is sliced directly from `text`!
 */
export function extractDeterministicLiveTurn(
  text: string,
  items: LiveChecklistTarget[],
): RawCandidateExtraction {
  const updates: NonNullable<RawCandidateExtraction['updates']> = [];
  const lower = text.toLowerCase();

  const trimmed = text.trim();
  if (trimmed.endsWith('?') && !/[.!]\s+\S/.test(trimmed)) {
    return { speaker: 'Berater (Solo-Notiz)', updates: [] };
  }

  const findItem = (matcher: RegExp) => items.find((it) => matcher.test(`${it.id} ${it.label}`));

  // 1. Wärmeverteilung (Fußbodenheizung / Heizkörper)
  if (/fußbodenheizung|flächenheizung|heizkörper|radiator/.test(lower)) {
    const target = findItem(/heat-distribution|wärmeverteilung|heizkörper|heating_distribution/i);
    if (target) {
      const hasUfh = /fußbodenheizung|flächenheizung/.test(lower);
      const hasRad = /heizkörper|radiator/.test(lower);
      const val =
        hasUfh && hasRad
          ? 'Fußbodenheizung & Heizkörper kombiniert'
          : hasUfh
            ? 'Fußbodenheizung'
            : 'Heizkörper';
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /fußbodenheizung|flächenheizung|heizkörper|radiator/i,
        ),
      });
    }
  }

  // 2. Warmwasser (Durchlauferhitzer / Frischwasserstation / Speicher)
  if (
    /durchlauferhitzer|frischwasserstation|warmwasserspeicher|standsicher|300\s*l|200\s*l|warmwasser/.test(
      lower,
    )
  ) {
    const target = findItem(/hot-water|hot_water|warmwasser/i);
    if (target) {
      const negatedTank = /kein(?:en)?\s+(?:\w+\s+)?(?:warmwasser)?speicher/.test(lower);
      const isInstant = /durchlauferhitzer|frischwasserstation/.test(lower);
      const isTank = !negatedTank && /warmwasserspeicher|speicher|300\s*l|200\s*l/.test(lower);
      if (isInstant || isTank || negatedTank) {
        const val = /frischwasserstation/.test(lower)
          ? 'Frischwasserstation'
          : isInstant || negatedTank
            ? 'Durchlauferhitzer'
            : 'Warmwasserspeicher';
        const existingPhoto = target.photoProposal || target.value.join(' ');
        updates.push({
          itemId: target.id,
          proposedValue: val,
          verbatimQuote: findMatchingSentenceOrClause(
            text,
            /durchlauferhitzer|frischwasserstation|warmwasserspeicher|speicher|warmwasser/i,
          ),
          contradictsPhoto: Boolean(
            target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
          ),
        });
      }
    }
  }

  // 3. Aufstellort / Außenbereich / Abstand
  if (
    /aufstellort|außeneinheit|(?:wärmepumpe|gerät|anlage|stehen|stellen|montieren).*(?:einfahrt|vorgarten|hauswand|gartenseite|nachbar|grenze|lichtschacht)|(?:einfahrt|hauswand|gartenseite).*(?:abstand|meter|nachbar|lichtschacht)/.test(
      lower,
    )
  ) {
    const target = findItem(/outdoor-location|outdoor|aufstellort/i);
    if (target) {
      const under3m =
        /(unter\s*[23]\s*m|anderthalb\s*meter|eineinhalb\s*meter|\b[012](?:[.,]\d+)?\s*(?:m|meter)\b.*(?:abstand|grenze|fenster|lichtschacht)|direkt\s*am\s*lichtschacht)/.test(
          lower,
        );
      const distMatch = text.match(/(\d+(?:[.,]\d+)?\s*(?:m|Meter)\b|anderthalb\s*Meter)/i);
      const locLabel = /einfahrt/i.test(text)
        ? 'Neben Einfahrt'
        : /garten/i.test(text)
          ? 'Gartenseite'
          : /hauswand/i.test(text)
            ? 'An Außenwand'
            : 'Außenbereich dokumentiert';
      const val = distMatch ? `${locLabel} (${distMatch[1]} Abstand)` : locLabel;
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /aufstellort|außeneinheit|einfahrt|garten|hauswand|anderthalb|lichtschacht/i,
        ),
        requiresHumanReview: under3m,
        hazard: under3m ? 'hp_distance_r290' : 'none',
      });
    }
  }

  // 4. Hauptdach / Dachziegel
  if (
    /frankfurter\s*pfanne|biberschwanz|tonziegel|schiefer|blechdach|trapezblech|holzschindel|bitumen/.test(
      lower,
    )
  ) {
    const target = findItem(/roof-main|roof_tile|hauptdach|dacheindeckung/i);
    if (target) {
      const clause = findMatchingSentenceOrClause(
        text,
        /frankfurter\s*pfanne|biberschwanz|tonziegel|schiefer|blechdach|trapezblech|holzschindel|bitumen/i,
      );
      const clLower = clause.toLowerCase();
      const val = /biberschwanz/.test(clLower)
        ? 'Biberschwanzziegel'
        : /schiefer/.test(clLower)
          ? 'Schieferdeckung'
          : /trapezblech|blechdach/.test(clLower)
            ? 'Trapezblech'
            : /holzschindel/.test(clLower)
              ? 'Holzschindeln'
              : /bitumen/.test(clLower)
                ? 'Bitumenschindeln'
                : /tonziegel/.test(clLower)
                  ? 'Tonziegel'
                  : 'Frankfurter Pfanne';
      const existingPhoto = target.photoProposal || target.value.join(' ');
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: clause,
        contradictsPhoto: Boolean(
          target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
        ),
      });
    }
  }

  // 5. Garage / Asbest / Wellplatten (inkl. phonetischer STT-Varianten wie "Ethanit")
  if (/eternit|ethanit|asbest|faserzement|wellplatten/.test(lower)) {
    const target = findItem(/roof-garage|garage|nebendach|anbau/i) ?? findItem(/roof_main|roof/i);
    if (target) {
      updates.push({
        itemId: target.id,
        proposedValue: 'Faserzement-Wellplatten · Asbest-Prüfung',
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /eternit|ethanit|asbest|faserzement|wellplatten/i,
        ),
        requiresHumanReview: true,
        hazard: 'asbestos_roof',
      });
    }
  }

  // 6. Zählerschrank / Schraubsicherungen / SLS / ÜSS
  if (
    /zählerschrank|schraubsicherung|diazed|holztafel|überspannungsschutz|über\s*spannungsschutz|sls/.test(
      lower,
    )
  ) {
    const target = findItem(/meter-cabinet|meter_cabinet|zählerschrank/i);
    if (target) {
      const isOld =
        /schraubsicherung|diazed|holztafel|kein\s*sls|kein(?:en)?\s*überspannung|überspannungsschutz\s+haben\s+wir\s+keinen|fehlt|alt/.test(
          lower,
        );
      updates.push({
        itemId: target.id,
        proposedValue: isOld
          ? 'Schraubsicherungen · Austausch prüfen'
          : 'Zählerschrank modernisiert (SLS/ÜSS)',
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /zählerschrank|schraubsicherung|diazed|holztafel|überspannungsschutz|über\s*spannungsschutz|sls/i,
        ),
        requiresHumanReview: isOld,
        hazard: isOld ? 'old_meter_cabinet' : 'none',
      });
    }
  }

  // 7. Hausanschlusskasten (HAK) / Ampere (Ziffern & Zahlwort)
  if (
    /hausanschlusskasten|\bhak\b|35\s*a|fünfunddreißig\s*ampere|63\s*a|dreiundsechzig\s*ampere|panzersicherung|plombe|verplombt/.test(
      lower,
    )
  ) {
    const target = findItem(/hak-photo|house_connection|hausanschluss/i);
    if (target) {
      const is35A = /35\s*a|fünfunddreißig\s*ampere/i.test(text);
      const is63A = /63\s*a|dreiundsechzig\s*ampere/i.test(text);
      const val = is35A
        ? 'HAK 35 A genannt (Engpass prüfen)'
        : is63A
          ? 'HAK 63 A genannt'
          : 'HAK-Position im Gespräch genannt';
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /hausanschlusskasten|\bhak\b|35\s*a|fünfunddreißig|63\s*a|verplombt/i,
        ),
        requiresHumanReview: is35A,
        hazard: is35A ? 'main_fuse_35a' : 'none',
      });
    }
  }

  // 8. Typenschild / Kessel / Baujahr (nicht auslösen, wenn Baujahr zu Dach/Eternit gehört!)
  const hasHeatingBrand =
    /typenschild|vitocal|vitodens|wie\s*todens|vaillant|buderus|heizkessel|gaskessel|ölkessel/.test(
      lower,
    );
  const hasStandaloneBoilerYear =
    /baujahr\s*(?:19|20)\d{2}/.test(lower) &&
    !/eternit|ethanit|wellplatten|garage|dach/.test(lower);
  if (hasHeatingBrand || hasStandaloneBoilerYear) {
    const target = findItem(/nameplate|typenschild|heating_system/i);
    if (target) {
      const yearMatch = text.match(/baujahr\s*((?:19|20)\d{2})/i);
      const brandMatch = text.match(
        /\b(Vitocal\s*[\w-]+|Vitodens\s*[\w-]+|Vaillant\s*[\w-]*|Buderus\s*[\w-]*|Gaskessel|Ölkessel)\b/i,
      );
      const val =
        [brandMatch?.[1]?.trim(), yearMatch ? `Bj. ${yearMatch[1]}` : '']
          .filter(Boolean)
          .join(' · ') || 'Gerätedaten im Gespräch genannt';
      const existingPhoto = target.photoProposal || target.value.join(' ');
      updates.push({
        itemId: target.id,
        proposedValue: val,
        verbatimQuote: findMatchingSentenceOrClause(
          text,
          /typenschild|baujahr|vitocal|vitodens|vaillant|buderus|gaskessel|ölkessel/i,
        ),
        contradictsPhoto: Boolean(
          target.hasPhotoEvidence && valuesClearlyConflict(existingPhoto, val),
        ),
      });
    }
  }

  return {
    speaker: inferSpeakerFromGermanText(text),
    updates,
  };
}

async function buildRiskForHazard(
  hazard: LiveHazardKind,
  itemId: string,
): Promise<LiveVoiceRiskPatch | null> {
  if (hazard === 'none') return null;

  if (hazard === 'asbestos_roof') {
    const cite = await lookupNormViaTavily('asbestos');
    return {
      id: `risk-live-asbestos-${itemId}`,
      relatedItemId: itemId,
      severity: 'high',
      title: 'Asbestverdacht Faserzement-Wellplatten',
      explanation:
        'Im Gespräch wurden ältere Wellplatten/Eternit erwähnt. Montageverbot ohne Schadstofffreigabe (Baujahr vor 1993 prüfen).',
      costMinEur: 1800,
      costMaxEur: 4200,
      normCode: cite.normCode || 'TRGS 519 · GefStoffV Anhang II Nr. 1',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'old_meter_cabinet') {
    const cite = await lookupNormViaTavily('meter_cabinet');
    return {
      id: `risk-live-cabinet-${itemId}`,
      relatedItemId: itemId,
      severity: 'high',
      title: 'Zählerschrank-Ertüchtigung / Kompletttausch',
      explanation:
        'Alte Schraubsicherungen bzw. fehlender SLS/ÜSS im Gespräch genannt — führt ohne Umbau zum Baustopp bei Inbetriebnahme.',
      costMinEur: 1500,
      costMaxEur: 3500,
      normCode: cite.normCode || 'VDE-AR-N 4100 / DIN VDE 0100-443',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'main_fuse_35a') {
    const cite = await lookupNormViaTavily('main_fuse_diversity');
    return {
      id: `risk-live-hak35-${itemId}`,
      relatedItemId: itemId,
      severity: 'medium',
      title: 'Hausanschluss 35 A — Leistungserhöhung prüfen',
      explanation:
        'Bei 35 A Hauptsicherung + Wärmepumpe/PV/Wallbox droht Gleichzeitigkeits-Engpass; Netzbetreiber-Freigabe auf 50/63 A kalkulieren.',
      costMinEur: 900,
      costMaxEur: 2200,
      normCode: cite.normCode || 'VDE-AR-N 4100 · § 14a EnWG',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  if (hazard === 'hp_distance_r290') {
    const cite = await lookupNormViaTavily('heat_pump_noise');
    return {
      id: `risk-live-r290-${itemId}`,
      relatedItemId: itemId,
      severity: 'medium',
      title: 'Aufstellort Wärmepumpe — Schutzbereich & Schallschutz',
      explanation:
        'Geringer Abstand zu Nachbargrenze, Fenster oder Kellerlichtschacht genannt. R290-Schutzzone und TA-Lärm vor Angebot messen.',
      costMinEur: 800,
      costMaxEur: 2000,
      normCode: cite.normCode || 'TA Lärm · Schutzbereich Kältemittel R290',
      normSnippet: cite.snippet,
      normUrl: cite.url,
      normSource: cite.source,
    };
  }

  return null;
}

/**
 * Real-time Continuous Conversation -> Checklist Auto-Sorter:
 * 1. Transcribes spoken audio chunk via Gradium EU ASR (or Gemini Audio fallback).
 * 2. Extracts structured checklist updates via Gemini 3.8 Flash (`thinkingLevel: 'LOW'`) with deterministic fallback.
 * 3. Enforces hard guardrails:
 *    - `verifyQuoteIsVerbatim` (every quote MUST exist character-for-character in the transcript)
 *    - Pure photo slots remain `missing` until a real photo exists (spoken details saved as verified note)
 *    - Contradictions against existing photo evidence immediately flip to `status: 'conflict'`
 *    - Human-edited items (`humanEdited: true`) are NEVER overwritten
 */
export async function processLiveVoiceTurn(params: {
  visitId: string;
  audioBase64?: string;
  mimeType?: string;
  segmentText?: string;
  startSeconds?: number;
  checklistItems: LiveChecklistTarget[];
  recentSegments?: LiveContextTurn[];
}): Promise<LiveVoiceTurnResult> {
  const cfg = getServerConfig();
  const startSec = Math.max(0, Math.round(Number(params.startSeconds ?? 0)));
  const timestamp = formatSeconds(startSec);

  let transcript = (params.segmentText ?? '').trim();
  let transcriptionMode: LiveVoiceTurnResult['transcriptionMode'] = transcript
    ? 'direct-text'
    : 'no-speech';

  if (!transcript && params.audioBase64) {
    const stt = await transcribeAudioBuffer({
      audio: Buffer.from(params.audioBase64, 'base64'),
      mimeType: params.mimeType,
      language: 'de',
    });
    transcript = stt.text.trim();
    transcriptionMode = stt.mode;
  }

  // Ignore silence, coughs, or 1-char noise (allow 2-char "Ja"/"No" when answering a recent context question)
  const minAlphaNum = (params.recentSegments?.length ?? 0) > 0 ? 2 : 3;
  if (transcript.replace(/[^a-zA-ZäöüÄÖÜß0-9]/g, '').length < minAlphaNum) {
    return {
      skipped: true,
      transcript: '',
      transcriptionMode,
      extractionMode: 'none',
      patches: [],
      risks: [],
    };
  }

  const segId = `live-seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let rawExtracted: RawCandidateExtraction | null = null;
  let extractionMode: LiveVoiceTurnResult['extractionMode'] = 'deterministic';

  if (cfg.geminiKey && params.checklistItems.length > 0) {
    try {
      const compactCatalog = params.checklistItems.map((it) => ({
        id: it.id,
        label: it.label,
        status: it.status,
        currentValue: it.value,
        hasPhotoEvidence: Boolean(it.hasPhotoEvidence),
        photoProposal: it.photoProposal,
      }));
      const contextBlock = (params.recentSegments ?? [])
        .slice(-5)
        .map((c) => `[${c.timestamp} ${c.speaker}]: ${c.text}`)
        .join('\n');

      const { data } = await generateGeminiJson<RawCandidateExtraction>({
        systemInstruction: [
          'Du bist der Echtzeit-Feld-Extraktor für eine PV- & Wärmepumpen-Hausbegehung.',
          'Analysiere NUR die aktuelle gesprochene Aussage (`AKTUELLES_SEGMENT`) im Kontext der bisherigen Sätze und ordne belegte Fakten den passenden `CHECKLISTEN_FELDERN` zu.',
          'STRENGE REGELN:',
          '1. `speaker`: `"Kunde"` (wenn Hausbesitzer über sein Haus spricht) oder `"Berater"` (wenn Handwerker/Techniker diktiert/prüft).',
          '2. `verbatimQuote` MUSS ein 100% buchstabengetreuer Teilstring aus `AKTUELLES_SEGMENT` sein (keine Auslassungspunkte `...`, keine Umformulierung!).',
          '3. Erfinde NIEMALS Werte für nicht erwähnte Felder (`updates: []`, wenn das Segment nur Smalltalk enthält).',
          '4. `proposedValue`: kurzer, präziser deutscher Fachwert (max. 45 Zeichen, z.B. `"Fußbodenheizung (EG)"`, `"Durchlauferhitzer"`, `"Neben Einfahrt (4 m Abstand)"`, `"Biberschwanzziegel"`). Bauteile immer ausschreiben, KEINE Abkürzungen wie `HK`, `FBH`, `WW`, `WP` oder `DLE` (also `"Heizkörper"`, `"Fußbodenheizung"`); nur Stockwerke dürfen kurz sein (`EG`, `OG`, `DG`, `KG`).',
          '5. `contradictsPhoto`: `true` NUR wenn `hasPhotoEvidence: true` ist UND die gesprochene Aussage dem vorhandenen `photoProposal`/`currentValue` inhaltlich widerspricht!',
          '6. `requiresHumanReview`: `true` bei Gefahren/Unsicherheit (Asbest/Wellplatten vor 1993 -> `hazard:"asbestos_roof"`, Schraubsicherungen/Holztafel/kein SLS -> `hazard:"old_meter_cabinet"`, 35A Hausanschluss -> `hazard:"main_fuse_35a"`, Wärmepumpe <3m vor Fenster/Lichtschacht/Grenze -> `hazard:"hp_distance_r290"`, oder unklare Kundenaussage). Sonst `hazard:"none"`.',
          'Antworte exakt als JSON: {"speaker":"Kunde","updates":[{"itemId":"...","proposedValue":"...","verbatimQuote":"...","contradictsPhoto":false,"requiresHumanReview":false,"hazard":"none","reason":"kurze deutsche Begründung"}]}',
        ].join('\n'),
        parts: [
          {
            text: [
              contextBlock ? `BISHERIGER_KONTEXT:\n${contextBlock}\n` : '',
              `AKTUELLES_SEGMENT:\n${transcript}\n`,
              `CHECKLISTEN_FELDER:\n${JSON.stringify(compactCatalog)}`,
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
        thinkingLevel: 'LOW',
        timeoutMs: 12000,
        useCache: false,
      });

      rawExtracted = data;
      extractionMode = 'live-gemini';
    } catch {
      rawExtracted = extractDeterministicLiveTurn(transcript, params.checklistItems);
      extractionMode = 'deterministic';
    }
  } else {
    rawExtracted = extractDeterministicLiveTurn(transcript, params.checklistItems);
    extractionMode = 'deterministic';
  }

  const speakerLabel: 'Kunde' | 'Berater (Solo-Notiz)' =
    typeof rawExtracted?.speaker === 'string' &&
    rawExtracted.speaker.toLowerCase().includes('kunde')
      ? 'Kunde'
      : rawExtracted?.speaker
        ? 'Berater (Solo-Notiz)'
        : inferSpeakerFromGermanText(transcript);

  const segmentForVerifier: InputTranscriptSegment = {
    id: segId,
    speaker: speakerLabel === 'Kunde' ? 'homeowner' : 'voice_note',
    startSeconds: startSec,
    timestamp,
    text: transcript,
  };

  const itemById = new Map(params.checklistItems.map((it) => [it.id, it]));
  const patches: LiveChecklistFieldPatch[] = [];
  const risks: LiveVoiceRiskPatch[] = [];
  const seenItemIds = new Set<string>();

  for (const rawUpd of rawExtracted?.updates ?? []) {
    const itemId = String(rawUpd.itemId ?? '').trim();
    if (!itemId || seenItemIds.has(itemId)) continue;
    const target = itemById.get(itemId);
    if (!target) continue;

    const proposedValue = String(rawUpd.proposedValue ?? '').trim();
    const quote = String(rawUpd.verbatimQuote ?? '').trim();
    const minQuoteLen = (params.recentSegments?.length ?? 0) > 0 ? 2 : 4;
    const normQuote = quote
      .toLowerCase()
      .replace(/[„“”"‚‘’']/g, '')
      .trim();
    const isShortVerbatim =
      normQuote.length >= minQuoteLen &&
      transcript
        .toLowerCase()
        .replace(/[„“”"‚‘’']/g, '')
        .includes(normQuote);
    if (!proposedValue || !(verifyQuoteIsVerbatim(quote, segmentForVerifier) || isShortVerbatim)) {
      continue;
    }

    seenItemIds.add(itemId);

    // Hard Guardrail: Human edits are NEVER silently overwritten or given stale new risk cards!
    if (target.humanEdited) {
      patches.push({
        itemId: target.id,
        nextStatus: target.status,
        proposedValue: target.value[0] ?? proposedValue,
        shortValue: target.value[0] ?? proposedValue,
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note: `Manuelle Klärung bleibt geschützt. Neuer Gesprächshinweis (${timestamp}): „${quote}“`,
        protectedHumanEdit: true,
      });
      continue;
    }

    const hazardRaw = String(rawUpd.hazard ?? 'none') as LiveHazardKind;
    const validHazard: LiveHazardKind =
      hazardRaw === 'asbestos_roof' ||
      hazardRaw === 'old_meter_cabinet' ||
      hazardRaw === 'main_fuse_35a' ||
      hazardRaw === 'hp_distance_r290'
        ? hazardRaw
        : 'none';

    if (validHazard !== 'none') {
      const riskPatch = await buildRiskForHazard(validHazard, target.id);
      if (riskPatch) risks.push(riskPatch);
    }

    // Hard Guardrail: Pure photo slots stay `missing` (or `needs_human` on hazard) without faking a photo
    if (isPurePhotoSlotItem(target) && !target.hasPhotoEvidence) {
      const nextStatus: Status = validHazard !== 'none' ? 'needs_human' : 'missing';
      patches.push({
        itemId: target.id,
        nextStatus,
        proposedValue: '',
        shortValue:
          validHazard !== 'none'
            ? `${proposedValue} · Foto fehlt`
            : 'Sprachhinweis notiert · Foto fehlt',
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note: `Im Gespräch genannt (${timestamp}): „${quote}“ — Pflichtfoto muss weiterhin aufgenommen werden.`,
        photoStillRequired: true,
      });
      continue;
    }

    const existingPhotoText = target.photoProposal || target.value.join(', ');
    const isConflict =
      Boolean(target.hasPhotoEvidence) &&
      target.status !== 'conflict' &&
      (Boolean(rawUpd.contradictsPhoto) || valuesClearlyConflict(existingPhotoText, proposedValue));

    if (isConflict) {
      patches.push({
        itemId: target.id,
        nextStatus: 'conflict',
        proposedValue,
        shortValue: 'Foto & Aussage widersprüchlich',
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        transcriptProposal: proposedValue,
        note:
          rawUpd.reason?.trim() ||
          `Widerspruch erkannt: Foto zeigt „${existingPhotoText}“, ${speakerLabel === 'Kunde' ? 'Kunde' : 'Berater'} sagt bei ${timestamp}: „${quote}“.`,
      });
      continue;
    }

    if (Boolean(rawUpd.requiresHumanReview) || validHazard !== 'none') {
      patches.push({
        itemId: target.id,
        nextStatus: 'needs_human',
        proposedValue,
        shortValue:
          proposedValue.length > 38
            ? `${proposedValue.slice(0, 35)}…`
            : `${proposedValue} · prüfen`,
        verbatimQuote: quote,
        speakerRole: speakerLabel,
        note:
          rawUpd.reason?.trim() ||
          `Fachprüfung aus Gespräch (${timestamp}) vorgemerkt: „${quote}“.`,
      });
      continue;
    }

    patches.push({
      itemId: target.id,
      nextStatus: 'filled',
      proposedValue,
      shortValue: proposedValue.length > 40 ? `${proposedValue.slice(0, 37)}…` : proposedValue,
      verbatimQuote: quote,
      speakerRole: speakerLabel,
      note:
        rawUpd.reason?.trim() || `Automatisch aus Live-Gespräch (${timestamp}) belegt: „${quote}“.`,
    });
  }

  const detectedChecklist = detectChecklistFromConversation(transcript, params.recentSegments);

  return {
    skipped: false,
    transcript,
    transcriptionMode,
    extractionMode,
    detectedChecklist,
    segment: {
      id: segId,
      timestamp,
      startSeconds: startSec,
      speaker: segmentForVerifier.speaker,
      speakerLabel,
      text: transcript,
    },
    patches,
    risks,
  };
}

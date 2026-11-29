/**
 * Acoustic + Dialogue Speaker Resolver (`voiceSpeakerSplit`)
 *
 * Prevents false back-and-forth flipping (`00:29 · Kunde`, `00:36 · Berater`, `00:42 · Kunde`)
 * when a single person speaks continuously across pauses:
 * 1. `solo_notes`: Always resolves to `'Berater (Solo-Notiz)'` (displayed as `Berater`), never `'Kunde'`.
 * 2. `two_party` / `conversation`: Combines real acoustic voice characteristics (median F0 pitch +
 *    spectral band tilt + optional `sherpa-onnx` speaker cluster IDs) with unmistakable German
 *    dialogue role cues. Neutral follow-up turns from the same voice stay locked to the active
 *    speaker (or remain honestly neutral `'Gespräch'` until a clear role is established).
 */

export type VoiceRecordingMode = 'solo_notes' | 'conversation' | 'two_party';

export type ResolvedSpeakerLabel = 'Kunde' | 'Berater (Solo-Notiz)' | 'Gespräch';

export type AcousticVoiceProfile = {
  f0Hz: number;
  bandRatioDb: number;
  zcrHz: number;
  voicedFrames: number;
};

export type AcousticComparison = 'same_voice' | 'clear_change' | 'ambiguous' | 'unknown';

export type LexicalRoleSignal = 'consultant' | 'customer' | 'neutral';

type VisitSpeakerMemoryEntry = {
  lastSpeaker?: ResolvedSpeakerLabel;
  lastAcousticProfile?: AcousticVoiceProfile | null;
  lastSherpaSpeakerId?: string;
  clusterRoles: Map<string, ResolvedSpeakerLabel>;
  voiceSlots: { role: ResolvedSpeakerLabel; profile: AcousticVoiceProfile }[];
  updatedAt: number;
};

const MAX_VISIT_SPEAKER_MEMORIES = 128;
const visitSpeakerMemories = new Map<string, VisitSpeakerMemoryEntry>();

export function resetVisitSpeakerMemory(visitId?: string): void {
  if (visitId) {
    visitSpeakerMemories.delete(visitId.trim());
  } else {
    visitSpeakerMemories.clear();
  }
}

function getOrCreateVisitSpeakerMemory(visitId: string): VisitSpeakerMemoryEntry {
  const key = visitId.trim() || 'visit-default';
  const existing = visitSpeakerMemories.get(key);
  if (existing) {
    existing.updatedAt = Date.now();
    return existing;
  }
  if (visitSpeakerMemories.size >= MAX_VISIT_SPEAKER_MEMORIES) {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [k, v] of visitSpeakerMemories) {
      if (v.updatedAt < oldestTs) {
        oldestTs = v.updatedAt;
        oldestKey = k;
      }
    }
    if (oldestKey !== null) visitSpeakerMemories.delete(oldestKey);
  }
  const created: VisitSpeakerMemoryEntry = {
    clusterRoles: new Map(),
    voiceSlots: [],
    updatedAt: Date.now(),
  };
  visitSpeakerMemories.set(key, created);
  return created;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Decodes a RIFF/WAVE binary buffer (`Uint8Array` or Node `Buffer`) into mono 16 kHz `Float32Array`.
 * Returns `null` if not a valid PCM WAV.
 */
export function decodeWavBytesToMono16k(wavBytes: Uint8Array): Float32Array | null {
  if (wavBytes.byteLength < 44) return null;
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const riff =
    String.fromCharCode(view.getUint8(0)) +
    String.fromCharCode(view.getUint8(1)) +
    String.fromCharCode(view.getUint8(2)) +
    String.fromCharCode(view.getUint8(3));
  const wave =
    String.fromCharCode(view.getUint8(8)) +
    String.fromCharCode(view.getUint8(9)) +
    String.fromCharCode(view.getUint8(10)) +
    String.fromCharCode(view.getUint8(11));
  if (riff !== 'RIFF' || wave !== 'WAVE') return null;

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= wavBytes.byteLength) {
    const chunkId =
      String.fromCharCode(view.getUint8(offset)) +
      String.fromCharCode(view.getUint8(offset + 1)) +
      String.fromCharCode(view.getUint8(offset + 2)) +
      String.fromCharCode(view.getUint8(offset + 3));
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= wavBytes.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataLength = Math.min(chunkSize, wavBytes.byteLength - bodyStart);
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (
    (audioFormat !== 1 && audioFormat !== 3) ||
    channels < 1 ||
    channels > 8 ||
    sampleRate < 8000 ||
    dataOffset < 0 ||
    dataLength <= 0
  ) {
    return null;
  }

  const bytesPerSample = bitsPerSample / 8;
  if (![1, 2, 3, 4].includes(bytesPerSample)) return null;
  const frameBytes = bytesPerSample * channels;
  const totalFrames = Math.floor(dataLength / frameBytes);
  if (totalFrames <= 0) return null;

  const mono = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    let sum = 0;
    const base = dataOffset + f * frameBytes;
    for (let ch = 0; ch < channels; ch++) {
      const o = base + ch * bytesPerSample;
      if (audioFormat === 3 && bytesPerSample === 4) {
        sum += view.getFloat32(o, true);
      } else if (bytesPerSample === 2) {
        sum += view.getInt16(o, true) / 32768;
      } else if (bytesPerSample === 1) {
        sum += (view.getUint8(o) - 128) / 128;
      } else if (bytesPerSample === 3) {
        const b0 = view.getUint8(o);
        const b1 = view.getUint8(o + 1);
        const b2 = view.getInt8(o + 2);
        sum += ((b2 << 16) | (b1 << 8) | b0) / 8388608;
      } else {
        sum += view.getInt32(o, true) / 2147483648;
      }
    }
    mono[f] = sum / channels;
  }

  const targetRate = 16_000;
  if (sampleRate === targetRate) return mono;

  const ratio = sampleRate / targetRate;
  const outLen = Math.max(1, Math.round(mono.length / ratio));
  const resampled = new Float32Array(outLen);
  if (ratio > 1) {
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(mono.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let acc = 0;
      for (let j = start; j < end; j++) acc += mono[j]!;
      resampled[i] = acc / (end - start);
    }
    return resampled;
  }
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const next = Math.min(idx + 1, mono.length - 1);
    const frac = pos - idx;
    resampled[i] = mono[idx]! * (1 - frac) + mono[next]! * frac;
  }
  return resampled;
}

/**
 * Extracts a fast, deterministic acoustic voiceprint (fundamental pitch `f0Hz`, high/low spectral
 * band tilt `bandRatioDb`, and voiced zero-crossing rate) from 16 kHz PCM samples.
 */
export function extractAcousticVoiceProfile(
  samples: Float32Array | Int16Array,
  sampleRate = 16_000,
): AcousticVoiceProfile | null {
  const n = samples.length;
  const frameLen = Math.round(sampleRate * 0.032); // 32 ms
  const hop = Math.round(sampleRate * 0.016); // 16 ms
  if (n < frameLen * 2) return null;

  const floatBuf =
    samples instanceof Float32Array
      ? samples
      : (() => {
          const out = new Float32Array(n);
          for (let i = 0; i < n; i++) out[i] = samples[i]! / 32768;
          return out;
        })();

  const numFrames = Math.floor((n - frameLen) / hop) + 1;
  const frameRms = new Float32Array(numFrames);
  let peakRms = 0;
  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sq = 0;
    for (let i = 0; i < frameLen; i++) {
      const s = floatBuf[base + i]!;
      sq += s * s;
    }
    const rms = Math.sqrt(sq / frameLen);
    frameRms[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }

  if (peakRms < 0.005) return null;
  const voiceGate = Math.max(0.0045, peakRms * 0.18);

  const minLag = Math.max(20, Math.floor(sampleRate / 330)); // ~330 Hz max F0
  const maxLag = Math.min(frameLen - 4, Math.ceil(sampleRate / 72)); // ~72 Hz min F0

  const f0Values: number[] = [];
  const bandRatiosDb: number[] = [];
  const zcrHzValues: number[] = [];

  for (let f = 0; f < numFrames; f++) {
    if (frameRms[f]! < voiceGate) continue;
    const base = f * hop;

    let zeroCrossings = 0;
    let lp = floatBuf[base]!;
    let lowEnergy = 0;
    let highEnergy = 0;
    for (let i = 0; i < frameLen; i++) {
      const x = floatBuf[base + i]!;
      if (i > 0 && x >= 0 !== floatBuf[base + i - 1]! >= 0) {
        zeroCrossings++;
      }
      // 1st-order ~850 Hz split at 16 kHz
      lp = 0.72 * lp + 0.28 * x;
      const hp = x - lp;
      lowEnergy += lp * lp;
      highEnergy += hp * hp;
    }

    const zcr = zeroCrossings / frameLen;
    // Skip unvoiced sibilant-only frames
    if (zcr < 0.012 || zcr > 0.36) continue;

    // Normalized autocorrelation with McLeod first-peak selection (prevents subharmonic octave-halving!)
    let globalMaxCorr = 0;
    let globalBestLag = -1;
    const corrByLag = new Float32Array(maxLag + 2);

    for (let lag = minLag; lag <= maxLag; lag++) {
      const len = frameLen - lag;
      let dot = 0;
      let e0 = 0;
      let e1 = 0;
      for (let i = 0; i < len; i++) {
        const a = floatBuf[base + i]!;
        const b = floatBuf[base + i + lag]!;
        dot += a * b;
        e0 += a * a;
        e1 += b * b;
      }
      const denom = Math.sqrt(e0 * e1);
      const r = denom > 1e-9 ? dot / denom : 0;
      corrByLag[lag] = r;
      if (r > globalMaxCorr) {
        globalMaxCorr = r;
        globalBestLag = lag;
      }
    }

    let bestLag = globalBestLag;
    if (globalMaxCorr >= 0.45) {
      const firstPeakThreshold = globalMaxCorr * 0.86;
      for (let lag = minLag + 1; lag < maxLag; lag++) {
        const r = corrByLag[lag]!;
        if (r >= firstPeakThreshold && r >= corrByLag[lag - 1]! && r >= corrByLag[lag + 1]!) {
          bestLag = lag;
          break;
        }
      }
    }

    if (bestLag >= minLag && globalMaxCorr >= 0.45) {
      // Parabolic interpolation around peak lag
      let refinedLag = bestLag;
      if (bestLag > minLag && bestLag < maxLag) {
        const rPrev = corrByLag[bestLag - 1]!;
        const rCurr = corrByLag[bestLag]!;
        const rNext = corrByLag[bestLag + 1]!;
        const denom = rPrev - 2 * rCurr + rNext;
        if (Math.abs(denom) > 1e-6) {
          const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (rPrev - rNext)) / denom));
          refinedLag = bestLag + delta;
        }
      }
      f0Values.push(sampleRate / refinedLag);
      bandRatiosDb.push(10 * Math.log10((highEnergy + 1e-9) / (lowEnergy + 1e-9)));
      zcrHzValues.push((zcr * sampleRate) / 2);
    }
  }

  if (f0Values.length < 3) return null;

  return {
    f0Hz: Math.round(median(f0Values) * 10) / 10,
    bandRatioDb: Math.round(median(bandRatiosDb) * 100) / 100,
    zcrHz: Math.round(median(zcrHzValues) * 10) / 10,
    voicedFrames: f0Values.length,
  };
}

export function extractAcousticVoiceProfileFromWav(
  wavBytes: Uint8Array,
): AcousticVoiceProfile | null {
  const mono16k = decodeWavBytesToMono16k(wavBytes);
  if (!mono16k) return null;
  return extractAcousticVoiceProfile(mono16k, 16_000);
}

/**
 * Compares two voice profiles. Requires clear pitch (semitones) and/or spectral separation
 * before declaring `'clear_change'`; normal single-speaker prosody stays `'same_voice'`.
 */
export function compareAcousticVoiceProfiles(
  prev: AcousticVoiceProfile | null | undefined,
  curr: AcousticVoiceProfile | null | undefined,
): AcousticComparison {
  if (!prev || !curr) return 'unknown';
  if (prev.voicedFrames < 3 || curr.voicedFrames < 3) return 'unknown';

  const semitoneDiff = 12 * Math.abs(Math.log2(curr.f0Hz / prev.f0Hz));
  const bandDiffDb = Math.abs(curr.bandRatioDb - prev.bandRatioDb);
  const zcrRatio = Math.abs(Math.log2((curr.zcrHz + 50) / (prev.zcrHz + 50)));

  if (
    semitoneDiff >= 4.5 ||
    (semitoneDiff >= 3.1 && (bandDiffDb >= 4.5 || zcrRatio >= 0.38)) ||
    bandDiffDb >= 7.5
  ) {
    return 'clear_change';
  }

  if (semitoneDiff <= 2.9 && bandDiffDb <= 4.2) {
    return 'same_voice';
  }

  return 'ambiguous';
}

export function normalizeHistorySpeakerLabel(raw?: string): ResolvedSpeakerLabel | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const low = trimmed.toLowerCase();
  if (low.startsWith('kunde') || low === 'homeowner') return 'Kunde';
  if (low.startsWith('berater') || low === 'consultant' || low === 'voice_note') {
    return 'Berater (Solo-Notiz)';
  }
  if (low.startsWith('gespräch') || low === 'neutral') return 'Gespräch';
  return undefined;
}

/**
 * Detects explicit, unmistakable German dialogue role signals in spoken text.
 * Neutral factual sentences ("Auf dem Dach liegen Frankfurter Pfannen", "Baujahr 2022")
 * intentionally return `'neutral'` so they NEVER trigger a false speaker flip!
 */
export function detectDialogueRoleSignal(
  text: string,
  options?: {
    prevSpeaker?: ResolvedSpeakerLabel;
    prevText?: string;
    acousticShift?: AcousticComparison;
  },
): LexicalRoleSignal {
  const trimmed = text.trim();
  if (!trimmed) return 'neutral';
  const lower = trimmed.toLowerCase();

  // 1. Explicit consultant technical inspection or direct customer addressing
  if (
    /\b(berater-notiz|vor\s+ort\s+geprüft|abgeklemmt|stillgelegt|außer\s+betrieb|demontiert|typenschild\s+geprüft|messung\s+vor\s+ort)\b/i.test(
      lower,
    )
  ) {
    return 'consultant';
  }

  const hasFirstPersonHomeowner =
    /\b(wir\s+(?:haben|nutzen|heizen|planen|möchten|wollen|wohnen|brauchen|überlegen|sind)|haben\s+wir\b|bei\s+uns\b|unser(?:e|em|en|er)?\s+(?:haus|dach|zählerschrank|zähler|heizung|keller|garage|einfahrt|spüle|anlage|speicher|bad|wohnzimmer|grundstück)|meine\s+frau|mein\s+mann|\bschatz\b|ich\s+wohne|ich\s+bin\s+eigentümer|ich\s+weiß\s+(?:ehrlich\s+gesagt\s+)?nicht|unter\s+der\s+spüle\s+haben)\b/i.test(
      lower,
    );

  const hasConsultantAddressOrPrompt =
    /\b(nächste\s+frage|letzte\s+frage|ich\s+notiere|ich\s+trage\s+ein|schauen\s+wir\s+uns|darf\s+ich\s+(?:kurz|mal)|können\s+sie\b|wissen\s+sie\b|haben\s+sie\b|nutzen\s+sie\b|planen\s+sie\b|möchten\s+sie\b|wollen\s+sie\b|sind\s+sie\s+eigentümer|wie\s+lautet\s+ihr|habt\s+ihr\b|euer\s+(?:haus|dach|zähler|keller)|eure\s+(?:heizung|anlage|garage)|das\s+bedeutet\s+für\s+sie|bedeutet\s+im\s+angebot|bei\s+ihnen\b|ihr(?:e|em|en|er)?\s+(?:haus|dach|zählerschrank|zähler|heizung|keller|anlage|wärmepumpe|speicher|geburtsdatum))\b/i.test(
      lower,
    );

  if (hasConsultantAddressOrPrompt && !hasFirstPersonHomeowner) {
    return 'consultant';
  }

  if (hasFirstPersonHomeowner && !hasConsultantAddressOrPrompt) {
    return 'customer';
  }

  // Direct checklist question asked by consultant (ends with `?` and starts/phrases as an open question)
  const isPureQuestion = trimmed.endsWith('?') && !/[.!]\s+\S/.test(trimmed);
  if (
    isPureQuestion &&
    !hasFirstPersonHomeowner &&
    /(?:^(?:wie|wo|wann|welche[rs]?|aus\s+welchem|gibt\s+es|steht\s+das|kann\s+ein|ist\s+(?:ein|im|bei)|liegt\s+schon|muss\s+der|soll(?:en)?|um\s+welchen)\b|\b(?:warmwasser|wärmeverteilung|dacheindeckung|dachziegel|zählerschrank|hausanschluss\w*|aufstellort|denkmalschutz|energiemanagement|vergleichsangebot|umgesetzt|ladeleistung|unterschreiben)\b)/i.test(
      lower,
    )
  ) {
    return 'consultant';
  }

  // Direct dialogic reply right after a consultant question (only when not acoustically proven to be the exact same voice continuing)
  const prevWasConsultantQuestion =
    options?.prevSpeaker === 'Berater (Solo-Notiz)' &&
    Boolean(options.prevText?.trim().endsWith('?'));
  if (
    prevWasConsultantQuestion &&
    !isPureQuestion &&
    options?.acousticShift !== 'same_voice' &&
    /^(?:ja\b|nein\b|genau\b|doch\b|stimmt\b|richtig\b|ehrlich\s+gesagt\b|aktuell\b|momentan\b)/i.test(
      lower,
    )
  ) {
    return 'customer';
  }

  return 'neutral';
}

const ANSWER_OPENER_AFTER_QUESTION_RE =
  /^(?:(?:äh+m?|ähm|hm+|also)[\s,]+)?(?:ja|jo|jawohl|jein|nein|nee|nö|genau|doch|stimmt|richtig|natürlich|klar|gerne|leider|auf\s+jeden\s+fall|auf\s+keinen\s+fall|ehrlich\s+gesagt|keine\s+ahnung)\b/i;

/**
 * Words that follow a question inside the same segment ("Welche Anlagengröße ist gewünscht? …"):
 * do they clearly come from another person? Only an answer opener ("Ja, …", "Nein, …",
 * "Genau, …") or an unmistakable homeowner phrase ("bei uns", "wir haben") counts. Anything else
 * ("Bei 1 Stunde.") is the asking speaker still talking and never answers their own question.
 */
export function answerAfterQuestionShowsSpeakerChange(answerPart: string): boolean {
  const trimmed = answerPart.replace(/^[\s,.;:!-]+/, '').trim();
  if (!trimmed) return false;
  const signal = detectDialogueRoleSignal(trimmed);
  if (signal === 'consultant') return false;
  return signal === 'customer' || ANSWER_OPENER_AFTER_QUESTION_RE.test(trimmed);
}

export function resolveTurnSpeaker(params: {
  visitId: string;
  text: string;
  recordingMode?: VoiceRecordingMode;
  recentSegments?: readonly { speaker?: string; text: string }[];
  acousticProfile?: AcousticVoiceProfile | null;
  diarizationSpeakers?: readonly string[];
  llmSpeakerHint?: string;
}): {
  speakerLabel: ResolvedSpeakerLabel;
  segmentSpeaker: 'homeowner' | 'consultant' | 'voice_note';
  acousticShift: AcousticComparison;
  lexicalSignal: LexicalRoleSignal;
} {
  // 1. In `solo_notes` ("Nur meine eigenen Notizen"), speaker is ALWAYS Berater (never Kunde).
  if (params.recordingMode === 'solo_notes') {
    return {
      speakerLabel: 'Berater (Solo-Notiz)',
      segmentSpeaker: 'consultant',
      acousticShift: 'same_voice',
      lexicalSignal: 'consultant',
    };
  }

  const mem = getOrCreateVisitSpeakerMemory(params.visitId);
  const lastRecent = params.recentSegments?.at(-1);
  const prevSpeaker = mem.lastSpeaker ?? normalizeHistorySpeakerLabel(lastRecent?.speaker);
  const dominantSherpaId =
    params.diarizationSpeakers && params.diarizationSpeakers.length === 1
      ? params.diarizationSpeakers[0]
      : undefined;

  let acousticShift: AcousticComparison = compareAcousticVoiceProfiles(
    mem.lastAcousticProfile,
    params.acousticProfile,
  );

  if (dominantSherpaId && mem.lastSherpaSpeakerId) {
    if (dominantSherpaId !== mem.lastSherpaSpeakerId) {
      acousticShift = 'clear_change';
    } else if (acousticShift !== 'clear_change') {
      acousticShift = 'same_voice';
    }
  }

  const lexicalSignal = detectDialogueRoleSignal(params.text, {
    prevSpeaker,
    prevText: lastRecent?.text,
    acousticShift,
  });

  let resolved: ResolvedSpeakerLabel;

  if (lexicalSignal === 'consultant') {
    resolved = 'Berater (Solo-Notiz)';
  } else if (lexicalSignal === 'customer') {
    resolved = 'Kunde';
  } else {
    // Neutral phrasing: NEVER flip-flop on pauses when the same voice keeps speaking!
    if (acousticShift === 'clear_change') {
      // Check if this persistent sherpa cluster or voice slot already has an anchored role
      const knownClusterRole = dominantSherpaId
        ? mem.clusterRoles.get(dominantSherpaId)
        : undefined;
      let matchedSlotRole: ResolvedSpeakerLabel | undefined;
      if (!knownClusterRole && params.acousticProfile) {
        for (const slot of mem.voiceSlots) {
          if (compareAcousticVoiceProfiles(slot.profile, params.acousticProfile) === 'same_voice') {
            matchedSlotRole = slot.role;
            break;
          }
        }
      }

      if (knownClusterRole) {
        resolved = knownClusterRole;
      } else if (matchedSlotRole) {
        resolved = matchedSlotRole;
      } else if (prevSpeaker === 'Berater (Solo-Notiz)') {
        resolved = 'Kunde';
      } else if (prevSpeaker === 'Kunde') {
        resolved = 'Berater (Solo-Notiz)';
      } else {
        const hinted = normalizeHistorySpeakerLabel(params.llmSpeakerHint);
        resolved = hinted ?? 'Gespräch';
      }
    } else {
      // Same voice or unknown acoustic delta + neutral text -> stay stably on previous speaker, or neutral 'Gespräch'
      resolved = prevSpeaker ?? 'Gespräch';
    }
  }

  // Persist visit voice state so subsequent chunks maintain speaker continuity
  mem.lastSpeaker = resolved;
  if (params.acousticProfile) {
    mem.lastAcousticProfile = params.acousticProfile;
    if (resolved !== 'Gespräch') {
      const existingSlot = mem.voiceSlots.find((s) => s.role === resolved);
      if (existingSlot) {
        existingSlot.profile = params.acousticProfile;
      } else if (mem.voiceSlots.length < 4) {
        mem.voiceSlots.push({ role: resolved, profile: params.acousticProfile });
      }
    }
  }
  if (dominantSherpaId) {
    mem.lastSherpaSpeakerId = dominantSherpaId;
    if (resolved !== 'Gespräch' && !mem.clusterRoles.has(dominantSherpaId)) {
      mem.clusterRoles.set(dominantSherpaId, resolved);
    }
  }

  const segmentSpeaker: 'homeowner' | 'consultant' | 'voice_note' =
    resolved === 'Kunde'
      ? 'homeowner'
      : resolved === 'Berater (Solo-Notiz)'
        ? 'consultant'
        : 'voice_note';

  return {
    speakerLabel: resolved,
    segmentSpeaker,
    acousticShift,
    lexicalSignal,
  };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANSWER_PLAUSIBILITY_RULES,
  UNIT_MISMATCH_REASON,
  checkAnswerPlausibility,
  extractNormalizedNumbers,
  normalizeKwhValue,
} from '../src/components/ui-brainstorming/answerPlausibility.ts';
import type { BrainstormChecklistItem } from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  applyManualChecklistEntry,
  getManualDraftPlausibilityReason,
} from '../src/components/ui-brainstorming/detailManualAndExampleLogic.ts';
import { tryInstantMatchActiveQuestion } from '../src/components/ui-brainstorming/liveRollingTranscript.ts';
import { getQuestionCardState } from '../src/components/ui-brainstorming/nextQuestion.ts';
import {
  confirmSpokenAnswer,
  decideSpokenAnswerHold,
  getSpokenAnswerHoldDecision,
  holdReasonNoticeLabel,
  isBlockingHoldReason,
} from '../src/components/ui-brainstorming/spokenAnswerHold.ts';
import { shapeSpokenAnswerPatch } from '../src/components/ui-brainstorming/spokenAnswerShape.ts';
import {
  getChecklistRowSubtitle,
  getDetailStatusEyebrow,
} from '../src/components/ui-brainstorming/visitCaseHelpers.ts';
import { buildVisitHandover } from '../src/components/ui-brainstorming/visitHandover.ts';

const FIXED_NOW = new Date('2026-11-29T10:00:00Z');

function makeItem(
  id: string,
  label: string,
  extra: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id,
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    itemType: 'Freetext',
    label,
    shortValue: '',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...extra,
  };
}

test('German number & kWh normalization handles digits, thousands dots, decimals, MWh, and number words', () => {
  for (const input of [
    '4,5 Tausend',
    'viertausendfünfhundert',
    'vier tausend fünf hundert',
    'viereinhalbtausend',
    '4.500',
    '4500 kWh',
    '4,5 MWh',
    '4.500 kWh im Jahr',
  ]) {
    assert.equal(normalizeKwhValue(input), 4500, `Expected 4500 kWh for "${input}"`);
  }
  assert.equal(normalizeKwhValue('250.000 kWh'), 250_000);
  assert.equal(normalizeKwhValue('zweihundertfünfzigtausend kWh'), 250_000);
  assert.deepEqual(extractNormalizedNumbers('drei Komma sieben kW'), [3.7]);
  assert.deepEqual(extractNormalizedNumbers('140 m²'), [140], 'm² superscript must not add a 2');
  assert.deepEqual(extractNormalizedNumbers('10-15 kWp'), [10, 15], 'range hyphen is not minus');
});

test('plausibility rules: plausible and implausible cases across every regulated field (German & English)', () => {
  // 1. Jährlicher Stromverbrauch (500..30.000 kWh)
  const kwhDe = makeItem(
    'conv_annual_consumption',
    'Wie hoch ist der jährliche Stromverbrauch in kWh?',
  );
  const kwhEn = makeItem('custom-kwh', 'Annual electricity consumption');
  for (const okVal of [
    '500 kWh',
    '4.500',
    '4500 kWh',
    '4,5 Tausend',
    'viertausendfünfhundert',
    '4,5 MWh',
    '30.000 kWh',
  ]) {
    assert.deepEqual(
      checkAnswerPlausibility(kwhDe, okVal, { now: FIXED_NOW }),
      { ok: true },
      okVal,
    );
    assert.deepEqual(
      checkAnswerPlausibility(kwhEn, okVal, { now: FIXED_NOW }),
      { ok: true },
      okVal,
    );
  }
  assert.deepEqual(checkAnswerPlausibility(kwhDe, '120 kWh', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Ungewöhnlich niedrig für ein Wohnhaus',
  });
  assert.deepEqual(checkAnswerPlausibility(kwhDe, '250.000 kWh', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Ungewöhnlich hoch für ein Wohnhaus',
  });
  assert.deepEqual(checkAnswerPlausibility(kwhEn, '50 MWh', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Ungewöhnlich hoch für ein Wohnhaus',
  });

  // 2. Anlagengröße (1..30 kWp)
  const kwpDe = makeItem('conv_system_size', 'Welche Anlagengröße in kWp ist gewünscht?');
  const kwpReonic = makeItem('6c27d96c-a094-4a04-a792-66b929c22029', 'Desired system size in kWp');
  assert.deepEqual(checkAnswerPlausibility(kwpDe, '10 kWp'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(kwpReonic, '10-15 kWp'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(kwpDe, '12 kW'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(kwpDe, '0,5 kWp').ok, false);
  assert.deepEqual(checkAnswerPlausibility(kwpReonic, '45 kWp'), {
    ok: false,
    reason: 'Ungewöhnlich große Anlagengröße für ein Wohnhaus',
  });
  // Balcony solar / existing system freetext must not be rejected for < 1 kWp
  const existingPv = makeItem(
    'existing-pv-details',
    'Details of the existing system (kWp, inverter type, year installed)',
  );
  assert.deepEqual(checkAnswerPlausibility(existingPv, '0,8 kWp Balkonkraftwerk, 2023'), {
    ok: true,
  });

  // 3. Dachneigung (0..70°)
  const pitchDe = makeItem('conv_roof_pitch', 'Wie steil ist die Dachneigung?');
  const pitchEn = makeItem('faf31360-166e-49e0-b2e1-0448c2138fc5', 'Roof pitch');
  assert.deepEqual(checkAnswerPlausibility(pitchDe, '35°'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(pitchDe, 'Flachdach'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(pitchEn, '0 Grad'), { ok: true });
  assert.equal(checkAnswerPlausibility(pitchDe, '85 Grad').ok, false);
  assert.equal(checkAnswerPlausibility(pitchEn, '-5°').ok, false);

  // 4. Beheizte Wohnfläche (30..600 m²)
  const areaDe = makeItem('conv_living_area', 'Wie groß ist die beheizte Wohnfläche in m²?');
  const areaEn = makeItem('area-en', 'Heated living area');
  assert.deepEqual(checkAnswerPlausibility(areaDe, '145 m²'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(areaEn, '180 qm'), { ok: true });
  assert.equal(checkAnswerPlausibility(areaDe, '15 m²').ok, false);
  assert.equal(checkAnswerPlausibility(areaEn, '900 m²').ok, false);

  // 5. Baujahr (1800..aktuelles Jahr, kein Zukunftsjahr)
  const yearDe = makeItem('conv_building_year', 'In welchem Jahr wurde das Haus gebaut?');
  const yearEn = makeItem('year-en', 'Year of construction');
  assert.deepEqual(checkAnswerPlausibility(yearDe, '1998', { now: FIXED_NOW }), { ok: true });
  assert.deepEqual(
    checkAnswerPlausibility(yearDe, 'neunzehnhundertachtundsiebzig', { now: FIXED_NOW }),
    { ok: true },
  );
  assert.deepEqual(checkAnswerPlausibility(yearEn, '2026', { now: FIXED_NOW }), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(yearDe, '1750', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Unplausibles Baujahr (vor 1800)',
  });
  assert.deepEqual(checkAnswerPlausibility(yearDe, '2028', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Baujahr liegt in der Zukunft',
  });

  // 6. Geburtsdatum (18..105 Jahre, kein 31.02., nicht in der Zukunft)
  const birthDe = makeItem('conv_birth_date', 'Wie lautet das Geburtsdatum für den Netzantrag?');
  const birthEn = makeItem('birth-en', "Customer's date of birth");
  assert.deepEqual(checkAnswerPlausibility(birthDe, '16.06.1985', { now: FIXED_NOW }), {
    ok: true,
  });
  assert.deepEqual(checkAnswerPlausibility(birthEn, '29.02.2000', { now: FIXED_NOW }), {
    ok: true,
  });
  assert.deepEqual(checkAnswerPlausibility(birthDe, '31.02.1985', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Kein gültiges Kalenderdatum',
  });
  assert.deepEqual(checkAnswerPlausibility(birthDe, '29.02.2023', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Kein gültiges Kalenderdatum',
  });
  assert.deepEqual(checkAnswerPlausibility(birthDe, '01.05.2030', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Geburtsdatum liegt in der Zukunft',
  });
  assert.deepEqual(checkAnswerPlausibility(birthDe, '01.05.2015', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Kunde wäre unter 18 Jahre alt',
  });
  assert.deepEqual(checkAnswerPlausibility(birthEn, '01.01.1910', { now: FIXED_NOW }), {
    ok: false,
    reason: 'Ungewöhnlich hohes Alter (über 105 Jahre)',
  });

  // 7. Hauptsicherung (25, 32, 35, 40, 50, 63, 80, 100 A)
  const fuse = makeItem('main_fuse_rating', 'Hauptsicherung / SLS-Nennstrom (A)');
  for (const okAmp of [
    '25 A',
    '32 A',
    '35 A (Engpass prüfen)',
    '40 A',
    '50 A',
    '63 A',
    '80 A',
    '100 Ampere',
    'dreiundsechzig Ampere',
    '3x 63 A',
  ]) {
    assert.deepEqual(checkAnswerPlausibility(fuse, okAmp), { ok: true }, okAmp);
  }
  for (const badAmp of ['16 A', '45 A', '125 A', '200 Ampere']) {
    assert.deepEqual(
      checkAnswerPlausibility(fuse, badAmp),
      { ok: false, reason: 'Unüblicher Sicherungswert' },
      badAmp,
    );
  }

  // 8. Abstand Wärmepumpe zum Nachbargebäude (0,5..200 m)
  const distDe = makeItem(
    'hp_distance_neighbours',
    'Abstand des Wärmepumpen-Aufstellorts zum Nachbargebäude',
  );
  const distEn = makeItem(
    'a2aa5384-bca5-49f5-8528-3055955fa440',
    "How far is the heat pump's location from neighbouring buildings?",
  );
  assert.deepEqual(checkAnswerPlausibility(distDe, '4 m'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(distDe, '0,5 m'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(distEn, '10–20 m'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(distEn, '<5 m'), { ok: true });
  assert.equal(checkAnswerPlausibility(distDe, '0,2 m').ok, false);
  assert.equal(checkAnswerPlausibility(distDe, '20 cm').ok, false);
  assert.equal(checkAnswerPlausibility(distEn, '350 m').ok, false);

  // 9. Engster Durchgang (Breite 40..300 cm, Höhe 120..300 cm)
  const passage = makeItem(
    '4de79312-09c1-4786-af04-56ff91d32a12',
    "What are the dimensions of the narrowest and lowest passage on the way to the room where the new heat pump's indoor unit will stand?",
  );
  assert.deepEqual(checkAnswerPlausibility(passage, '80 x 200 cm'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(passage, '0,85 x 2,00 m'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(passage, '85 cm breit, 195 cm hoch'), { ok: true });
  assert.equal(checkAnswerPlausibility(passage, '30 x 200 cm').ok, false);
  assert.equal(checkAnswerPlausibility(passage, '80 x 100 cm').ok, false);
  assert.equal(checkAnswerPlausibility(passage, '80 x 350 cm').ok, false);

  // 10. Wallbox-Ladeleistung (3,7 / 4,6 / 7,4 / 11 / 22 kW)
  const wallbox = makeItem('desired_charging_power', 'Gewünschte Ladeleistung');
  for (const okKw of [
    '3,7 kW',
    '4,6 kW',
    '7,4 kW',
    '11 kW',
    '22 kW (genehmigungspflichtig)',
    'elf Kilowatt',
  ]) {
    assert.deepEqual(checkAnswerPlausibility(wallbox, okKw), { ok: true }, okKw);
  }
  assert.equal(checkAnswerPlausibility(wallbox, '50 kW').ok, false);
  assert.equal(checkAnswerPlausibility(wallbox, '15 kW').ok, false);

  // 11. Ja/Nein-Fragen
  const heritage = makeItem('listed_building', 'Steht das Gebäude unter Denkmalschutz?', {
    itemType: 'Radio',
  });
  const ownershipEn = makeItem('f2e029d6-2700-460b-b79b-1c1789c52e39', 'Ownership', {
    itemType: 'Radio',
  });
  assert.deepEqual(checkAnswerPlausibility(heritage, 'Nein'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(heritage, 'Ja'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(ownershipEn, 'Owner and primary residence'), {
    ok: true,
  });
  assert.deepEqual(checkAnswerPlausibility(heritage, 'Banane'), {
    ok: false,
    reason: 'Keine klare Ja/Nein-Antwort erkannt',
  });
  assert.equal(checkAnswerPlausibility(ownershipEn, 'Banane').ok, false);

  // 12. Felder ohne Regel -> immer plausibel
  const hotWater = makeItem('hot-water', 'Warmwasser');
  const heatDist = makeItem('heat-distribution', 'Heizkörper oder Fußbodenheizung?');
  const wishes = makeItem('3a610b58-00e9-4a9f-8250-dfde30075803', 'Other customer wishes');
  assert.deepEqual(checkAnswerPlausibility(hotWater, 'Durchlauferhitzer'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(heatDist, 'Fußbodenheizung'), { ok: true });
  assert.deepEqual(checkAnswerPlausibility(wishes, 'Beliebiger Freitext ohne Limit'), { ok: true });
});

test('unit compatibility: rejects mismatched time/length/energy/power units ("1 Stunde" on kWp, kWh vs kWp)', () => {
  const kwp = makeItem('conv_system_size', 'Welche Anlagengröße in kWp ist gewünscht?');
  const kwh = makeItem(
    'conv_annual_consumption',
    'Wie hoch ist der jährliche Stromverbrauch in kWh?',
  );
  const wallbox = makeItem('desired_charging_power', 'Gewünschte Ladeleistung');
  const pitch = makeItem('conv_roof_pitch', 'Wie steil ist die Dachneigung?');
  const fuse = makeItem('main_fuse_rating', 'Hauptsicherung / SLS-Nennstrom (A)');

  // Real reported case: "Welche Anlagengröße in kWp ist gewünscht?" -> "1 Stunde"
  assert.deepEqual(checkAnswerPlausibility(kwp, '1 Stunde'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwp, '15 Minuten'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwp, '10 Meter'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwp, '4.500 kWh'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwp, '10 kWh'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });

  // Cross-unit on Stromverbrauch: kWp, kW, time, length -> "Einheit passt nicht · nachfragen"
  assert.deepEqual(checkAnswerPlausibility(kwh, '10 kWp'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwh, '11 kW'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwh, '2 Stunden'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(kwh, '500 Meter'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });

  // Other numeric fields reject incompatible units even when the number itself is in range
  assert.deepEqual(checkAnswerPlausibility(wallbox, '11 kWh'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(pitch, '20 Meter'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
  assert.deepEqual(checkAnswerPlausibility(fuse, '63 Grad'), {
    ok: false,
    reason: UNIT_MISMATCH_REASON,
  });
});

test('spoken pipeline integration: implausible answer becomes non-blocking ! proposal, card advances, summary stays open', () => {
  const kwhItem = makeItem(
    'conv_annual_consumption',
    'Wie hoch ist der jährliche Stromverbrauch in kWh?',
  );
  const kwpItem = makeItem('conv_system_size', 'Welche Anlagengröße in kWp ist gewünscht?');
  const birthItem = makeItem('conv_birth_date', 'Wie lautet das Geburtsdatum für den Netzantrag?');
  const items = [kwhItem, kwpItem, birthItem];

  // 1. Instant match hears "Wir verbrauchen 250.000 kWh im Jahr." verbatim (value never altered)
  const instant = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Wir verbrauchen 250.000 kWh im Jahr.',
    latestSliceText: 'Wir verbrauchen 250.000 kWh im Jahr.',
    startSeconds: 14,
    activeQuestion: {
      id: kwhItem.id,
      label: kwhItem.label,
      questionText: kwhItem.label,
      status: 'missing',
      value: [],
    },
  });
  assert.ok(instant);
  assert.equal(instant.proposedValue, '250.000 kWh');
  assert.ok('Wir verbrauchen 250.000 kWh im Jahr.'.includes(instant.verbatimQuote));

  const decision = getSpokenAnswerHoldDecision(kwhItem, instant, {
    segmentText: instant.answerText,
    now: FIXED_NOW,
  });
  assert.deepEqual(decision, {
    reason: 'implausible',
    plausibilityReason: 'Ungewöhnlich hoch für ein Wohnhaus',
  });
  assert.equal(isBlockingHoldReason(decision?.reason), false);

  // Even if LLM/server set `nextStatus: 'needs_human'`, an implausible value still becomes a proposal
  assert.equal(
    decideSpokenAnswerHold(
      kwpItem,
      {
        itemId: kwpItem.id,
        nextStatus: 'needs_human',
        proposedValue: '1 Stunde',
        shortValue: '1 Stunde',
        verbatimQuote: '1 Stunde',
      },
      { segmentText: '1 Stunde', now: FIXED_NOW },
    ),
    'implausible',
  );

  // Impossible calendar date ("31.02.1985") is shaped without hiding behind `hedged`
  const shapedBadDate = shapeSpokenAnswerPatch(birthItem, birthItem.label, {
    itemId: birthItem.id,
    nextStatus: 'filled',
    proposedValue: '31.02.1985',
    shortValue: '31.02.1985',
    verbatimQuote: '31.02.1985',
  });
  assert.equal(shapedBadDate?.hedged, undefined);
  assert.deepEqual(getSpokenAnswerHoldDecision(birthItem, shapedBadDate!, { now: FIXED_NOW }), {
    reason: 'implausible',
    plausibilityReason: 'Kein gültiges Kalenderdatum',
  });

  // Question card advances immediately to the next open question (`kwpItem`)
  const awaiting = new Set([kwhItem.id]);
  const nextCard = getQuestionCardState(items, 'all', null, awaiting);
  assert.equal(nextCard.kind, 'question');
  assert.equal(nextCard.item?.id, kwpItem.id);

  // Checklist subtitle & detail eyebrow
  const pendingEntry = {
    itemId: kwhItem.id,
    answer: '250.000 kWh',
    holdReason: 'implausible' as const,
  };
  assert.equal(
    getChecklistRowSubtitle(kwhItem, undefined, pendingEntry),
    '250.000 kWh · nachfragen',
  );
  assert.equal(getDetailStatusEyebrow(kwhItem, true, 'implausible'), 'Nachfragen');

  // Handover / VisitSummarySheet: never counted as filled, open subtitle matches checklist
  const handover = buildVisitHandover({
    visit: {
      id: 'appt-berger',
      customerName: 'Frau Berger',
      address: 'Lindenstraße 12',
      visitReason: 'PV & Wärmepumpe',
      scopes: ['solar', 'heatpump'],
    },
    sourceLabel: 'Live-Sprachanalyse',
    items,
    evidenceMap: {},
    risks: [],
    awaitingConfirmationItemIds: [kwhItem.id],
    pendingAnswers: [pendingEntry],
  });
  assert.equal(handover.counts.filled, 0);
  const openKwh = handover.openItems.find((o) => o.id === kwhItem.id);
  assert.ok(openKwh);
  assert.equal(openKwh.shortValue, '250.000 kWh · nachfragen');

  // Tapping "Übernehmen" confirms the value (`filled`, `humanEdited: true`)
  const confirmed = confirmSpokenAnswer(items, {
    itemId: kwhItem.id,
    answer: '250.000 kWh',
    proposedValue: '250.000 kWh',
    quote: 'Wir verbrauchen 250.000 kWh im Jahr.',
    speakerLabel: 'Kunde',
    timestamp: '00:14',
    evidenceId: 'ev-1',
  });
  assert.equal(confirmed[0]!.status, 'filled');
  assert.equal(confirmed[0]!.humanEdited, true);
  assert.deepEqual(confirmed[0]!.value, ['250.000 kWh']);

  // Plausible spoken value ("4.500 kWh") ticks immediately with zero hold
  const plausibleInstant = tryInstantMatchActiveQuestion({
    rollingWindowText: 'Wir verbrauchen 4.500 kWh im Jahr.',
    latestSliceText: 'Wir verbrauchen 4.500 kWh im Jahr.',
    startSeconds: 20,
    activeQuestion: {
      id: kwhItem.id,
      label: kwhItem.label,
      questionText: kwhItem.label,
      status: 'missing',
      value: [],
    },
  });
  assert.ok(plausibleInstant);
  assert.equal(plausibleInstant.proposedValue, '4.500 kWh');
  assert.equal(getSpokenAnswerHoldDecision(kwhItem, plausibleInstant, { now: FIXED_NOW }), null);
});

test('manual entry integration: shows calm reason before saving, allows saving as confirmed without !', () => {
  const kwhItem = makeItem(
    'conv_annual_consumption',
    'Wie hoch ist der jährliche Stromverbrauch in kWh?',
  );
  assert.equal(getManualDraftPlausibilityReason(kwhItem, '4.500 kWh', { now: FIXED_NOW }), null);
  assert.equal(
    getManualDraftPlausibilityReason(kwhItem, '250.000 kWh', { now: FIXED_NOW }),
    'Ungewöhnlich hoch für ein Wohnhaus',
  );
  assert.equal(
    getManualDraftPlausibilityReason(kwhItem, '10 kWp', { now: FIXED_NOW }),
    UNIT_MISMATCH_REASON,
  );

  // Saving an implausible manual value is allowed and marks the item confirmed (`filled`, `humanEdited`)
  const saved = applyManualChecklistEntry(kwhItem, '250.000 kWh', { now: FIXED_NOW });
  assert.ok(saved);
  assert.equal(saved.status, 'filled');
  assert.equal(saved.humanEdited, true);
  assert.deepEqual(saved.value, ['250.000 kWh']);
  assert.equal(getDetailStatusEyebrow(saved, false), 'Bestätigt');

  // Photo-only deferral reason never triggers answer plausibility warnings
  const hakPhoto = makeItem('hak-photo', 'Foto vom Hausanschlusskasten (HAK)', {
    itemType: 'Image',
  });
  assert.equal(
    getManualDraftPlausibilityReason(hakPhoto, 'Raum verschlossen', {
      isPhotoOnly: true,
      now: FIXED_NOW,
    }),
    null,
  );
});

test('UI copy rule: no em or en dashes in plausibility reasons or hold labels', () => {
  for (const r of ANSWER_PLAUSIBILITY_RULES) {
    for (const msg of [r.lowReason, r.highReason, r.invalidReason]) {
      if (msg) assert.doesNotMatch(msg, /[—–]/, msg);
    }
  }
  assert.doesNotMatch(UNIT_MISMATCH_REASON, /[—–]/);
  for (const reason of ['replace', 'hedged', 'sensitive', 'implausible'] as const) {
    assert.doesNotMatch(holdReasonNoticeLabel(reason), /[—–]/);
  }
});

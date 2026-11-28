import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrainstormChecklistItem } from '../../src/components/ui-brainstorming/brainstormingData.ts';
import {
  formatConciseQuestion,
  getOrderedOpenQuestions,
  getQuestionCardState,
  isPhotoOnlyItem,
} from '../../src/components/ui-brainstorming/nextQuestion.ts';

function makeItem(
  overrides: Partial<BrainstormChecklistItem> & Pick<BrainstormChecklistItem, 'id' | 'label'>,
): BrainstormChecklistItem {
  return {
    zoneId: 'keller',
    scopes: ['solar', 'heatpump'],
    shortValue: '',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    ...overrides,
  };
}

test('question ordering puts spoken questions strictly before photo-only slots across zones and statuses', () => {
  const hakPhoto = makeItem({
    id: 'hak-photo',
    label: 'Hausanschlusskasten',
    zoneId: 'keller',
    status: 'missing',
  });
  const outdoorPhoto = makeItem({
    id: 'outdoor-location',
    label: 'Aufstellort',
    zoneId: 'aussen',
    status: 'missing',
  });
  const meterCabinet = makeItem({
    id: 'meter-cabinet',
    label: 'Zählerschrank',
    zoneId: 'keller',
    status: 'needs_human',
  });
  const hotWaterConflict = makeItem({
    id: 'hot-water',
    label: 'Warmwasser',
    zoneId: 'keller',
    status: 'conflict',
    photoProposal: 'Speicher',
    transcriptProposal: 'Durchlauferhitzer',
  });
  const roofDone = makeItem({
    id: 'roof-main',
    label: 'Dacheindeckung Hauptdach',
    zoneId: 'dach',
    status: 'filled',
  });

  assert.equal(isPhotoOnlyItem(hakPhoto), true);
  assert.equal(isPhotoOnlyItem(outdoorPhoto), true);
  assert.equal(isPhotoOnlyItem(meterCabinet), false);
  assert.equal(isPhotoOnlyItem(hotWaterConflict), false);

  const orderedAll = getOrderedOpenQuestions(
    [hakPhoto, outdoorPhoto, meterCabinet, hotWaterConflict, roofDone],
    'all',
  );
  assert.deepEqual(
    orderedAll.map((i) => i.id),
    ['hot-water', 'meter-cabinet', 'hak-photo', 'outdoor-location'],
  );

  // Even when the user selects 'aussen' (where only outdoor-location photo is open),
  // spoken questions still precede photo-only points!
  const orderedAussen = getOrderedOpenQuestions(
    [outdoorPhoto, meterCabinet, hotWaterConflict],
    'aussen',
  );
  assert.deepEqual(
    orderedAussen.map((i) => i.id),
    ['hot-water', 'meter-cabinet', 'outdoor-location'],
  );
});

test('photo-only open items say all questions are clarified instead of asking for photos', () => {
  const hakPhoto = makeItem({
    id: 'hak-photo',
    label: 'Hausanschlusskasten',
    status: 'missing',
  });
  const roofPhotos = makeItem({
    id: 'photos_roof_surfaces',
    label: 'Fotos der Dachflächen',
    zoneId: 'dach',
    status: 'missing',
  });
  const filledQuestion = makeItem({
    id: 'hot_water_supply',
    label: 'Wie wird Warmwasser aktuell erzeugt?',
    status: 'filled',
  });

  const twoPhotosState = getQuestionCardState([hakPhoto, roofPhotos, filledQuestion], 'all');
  assert.equal(twoPhotosState.kind, 'photos_only');
  assert.equal(twoPhotosState.headline, 'Alle Fragen geklärt');
  assert.equal(twoPhotosState.subline, undefined);

  const onePhotoState = getQuestionCardState([hakPhoto, filledQuestion], 'all');
  assert.equal(onePhotoState.kind, 'photos_only');
  assert.equal(onePhotoState.headline, 'Alle Fragen geklärt');
});

test('conflict points ask to clarify with both values when available and fall back cleanly otherwise', () => {
  const conciseConflict = makeItem({
    id: 'hot-water',
    label: 'Warmwasser',
    status: 'conflict',
    photoProposal: 'Speicher',
    transcriptProposal: 'Durchlauferhitzer',
  });
  assert.equal(
    formatConciseQuestion(conciseConflict),
    'Speicher oder Durchlauferhitzer — was stimmt?',
  );

  const studioConflict = makeItem({
    id: 'hot-water',
    label: 'Warmwasser',
    status: 'conflict',
    photoProposal: 'Zentral über Warmwasserspeicher (300 l)',
    transcriptProposal: 'Dezentral über Durchlauferhitzer',
  });
  assert.equal(
    formatConciseQuestion(studioConflict),
    'Warmwasserspeicher oder Durchlauferhitzer — was stimmt?',
  );

  const tc04EnglishConflict = makeItem({
    id: 'b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a',
    label: 'How is hot water supplied?',
    status: 'conflict',
    photoProposal: 'Hot water storage tank',
    transcriptProposal: 'Instantaneous water heater',
  });
  assert.equal(
    formatConciseQuestion(tc04EnglishConflict),
    'Warmwasserspeicher oder Durchlauferhitzer — was stimmt?',
  );

  const conflictWithoutProposals = makeItem({
    id: 'hot_water_supply',
    label: 'Wie wird Warmwasser aktuell erzeugt?',
    status: 'conflict',
  });
  assert.equal(
    formatConciseQuestion(conflictWithoutProposals),
    'Wie wird Warmwasser aktuell erzeugt?',
  );
});

test('real Reonic checklist labels and generic fallback produce natural German questions without "... prüfen"', () => {
  const cases: Array<{ id: string; label: string; expected: string }> = [
    // Labels that are already German questions stay verbatim
    {
      id: 'hot_water_supply',
      label: 'Wie wird Warmwasser aktuell erzeugt?',
      expected: 'Wie wird Warmwasser aktuell erzeugt?',
    },
    {
      id: 'scaffolding_possible',
      label: 'Kann ein Gerüst gestellt werden?',
      expected: 'Kann ein Gerüst gestellt werden?',
    },
    {
      id: 'implementation_timeline',
      label: 'Wann soll das Projekt umgesetzt werden?',
      expected: 'Wann soll das Projekt umgesetzt werden?',
    },
    {
      id: 'listed_building',
      label: 'Steht das Gebäude unter Denkmalschutz?',
      expected: 'Steht das Gebäude unter Denkmalschutz?',
    },
    {
      id: 'meter_cabinet_replacement',
      label: 'Muss der Zählerschrank ersetzt werden?',
      expected: 'Muss der Zählerschrank ersetzt werden?',
    },
    {
      id: 'custom_question',
      label: 'Gibt es bereits einen Zweirichtungszähler?',
      expected: 'Gibt es bereits einen Zweirichtungszähler?',
    },

    // Noun labels from PV_HEATPUMP_SCHEMA, WALLBOX_ELECTRICAL_SCHEMA & Studio
    {
      id: 'roof_tile_type',
      label: 'Dacheindeckung / Ziegeltyp',
      expected: 'Welche Dacheindeckung liegt vor?',
    },
    {
      id: 'hp_distance_neighbours',
      label: 'Abstand des Wärmepumpen-Aufstellorts zum Nachbargebäude',
      expected: 'Wie groß ist der Abstand zum Nachbargebäude?',
    },
    {
      id: 'main_fuse_rating',
      label: 'Hauptsicherung / SLS-Nennstrom (A)',
      expected: 'Wie viel Ampere hat die Hauptsicherung?',
    },
    {
      id: 'desired_charging_power',
      label: 'Gewünschte Ladeleistung',
      expected: 'Welche Ladeleistung soll die Wallbox haben?',
    },
    {
      id: 'cable_route_notes',
      label: 'Leitungsweg Keller zu Stellplatz / Garage',
      expected: 'Wie verläuft der Leitungsweg zur Garage?',
    },
    {
      id: 'unmapped_heat_dist',
      label: 'Wärmeverteilung',
      expected: 'Wie wird die Wärme im Haus verteilt?',
    },

    // Official Reonic ground-truth test case labels (TC-01..TC-05 expected.json)
    {
      id: '6c27d96c-a094-4a04-a792-66b929c22029',
      label: 'Desired system size in kWp',
      expected: 'Welche Anlagengröße in kWp ist gewünscht?',
    },
    {
      id: 'b5e75f13-f2fc-4213-8877-e749616d3f8e',
      label: 'Does the customer want smart energy management?',
      expected: 'Ist ein Energiemanagement gewünscht?',
    },
    {
      id: 'f2e029d6-2700-460b-b79b-1c1789c52e39',
      label: 'Ownership',
      expected: 'Sind Sie Eigentümer des Hauses?',
    },
    {
      id: '4de79312-09c1-4786-af04-56ff91d32a12',
      label:
        "What are the dimensions of the narrowest and lowest passage on the way to the room where the new heat pump's indoor unit will stand?",
      expected: 'Wie breit und hoch ist der engste Durchgang zum Aufstellraum?',
    },
  ];

  for (const c of cases) {
    const actual = formatConciseQuestion(makeItem({ id: c.id, label: c.label }));
    assert.equal(actual, c.expected, `Label "${c.label}"`);
  }

  // Generic fallback on arbitrary unseen German labels must never output "... prüfen"
  const genericLabels = [
    'Wärmeverteilung im Altbau',
    'Stromverbrauch pro Jahr',
    'Kellerdeckenhöhe',
    'Blitzschutz',
    'Sonderwünsche',
  ];
  for (const label of genericLabels) {
    const q = formatConciseQuestion(makeItem({ id: `unknown-${label}`, label }));
    assert.ok(q.endsWith('?'), `Expected question mark for "${label}", got "${q}"`);
    assert.ok(!/\bprüfen\b/i.test(q), `Must not contain "prüfen" for "${label}", got "${q}"`);
  }
});

test('end state shows "Alles erfasst" with next step "Oben ✓ tippen zum Abschließen"', () => {
  const allFilled = [
    makeItem({ id: 'hot-water', label: 'Warmwasser', status: 'filled' }),
    makeItem({ id: 'hak-photo', label: 'Hausanschlusskasten', status: 'filled' }),
  ];
  const state = getQuestionCardState(allFilled, 'all');
  assert.equal(state.kind, 'complete');
  assert.equal(state.eyebrow, 'Begehung vollständig');
  assert.equal(state.headline, 'Alles erfasst');
  assert.equal(state.subline, 'Oben ✓ tippen zum Abschließen');
});

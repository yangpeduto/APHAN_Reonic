import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
} from '../../src/components/ui-brainstorming/brainstormingData.ts';
import {
  applyManualChecklistEntry,
  getInitialManualDraft,
  isPhotoOnlyChecklistItem,
  matchExamplePhotoKey,
  removePendingAnswersForItem,
  shouldShowExamplePhoto,
} from '../../src/components/ui-brainstorming/detailManualAndExampleLogic.ts';

function makeItem(overrides: Partial<BrainstormChecklistItem>): BrainstormChecklistItem {
  return {
    id: 'heat-distribution',
    zoneId: 'wohnraum',
    scopes: ['heatpump'],
    label: 'Wärmeverteilung',
    shortValue: 'Heizkörper',
    value: ['Heizkörper'],
    status: 'filled',
    evidenceIds: ['ev-audio-heat'],
    note: 'Wörtliches Zitat im Gespräch bei 00:18 verifiziert.',
    humanEdited: false,
    ...overrides,
  };
}

const FIXED_TIME = new Date(2026, 10, 28, 14, 35, 0);

test('manual entry: saves non-photo-only item as filled, humanEdited, preserves evidence, and supports re-editing', () => {
  const initial = makeItem({
    id: 'heat-distribution',
    label: 'Wärmeverteilung',
    value: ['Heizkörper'],
    status: 'filled',
    evidenceIds: ['ev-audio-heat'],
    humanEdited: false,
  });

  assert.equal(isPhotoOnlyChecklistItem(initial), false);
  assert.equal(getInitialManualDraft(initial), 'Heizkörper');

  // Empty or whitespace input cannot be saved
  assert.equal(applyManualChecklistEntry(initial, '', { now: FIXED_TIME }), null);
  assert.equal(applyManualChecklistEntry(initial, '   ', { now: FIXED_TIME }), null);

  const firstSave = applyManualChecklistEntry(initial, '  Fußbodenheizung EG, Heizkörper OG  ', {
    now: FIXED_TIME,
  });
  assert.ok(firstSave);
  assert.equal(firstSave.status, 'filled');
  assert.deepEqual(firstSave.value, ['Fußbodenheizung EG, Heizkörper OG']);
  assert.equal(firstSave.shortValue, 'Fußbodenheizung EG, Heizkörper OG');
  assert.equal(firstSave.humanEdited, true);
  assert.match(firstSave.note, /Vom Berater eingetragen \(14:35 Uhr\)/);
  assert.deepEqual(firstSave.evidenceIds, ['ev-audio-heat'], 'existing evidence stays linked');

  // Re-opening later prefills the updated answer and allows a second edit
  assert.equal(getInitialManualDraft(firstSave), 'Fußbodenheizung EG, Heizkörper OG');
  const secondSave = applyManualChecklistEntry(firstSave, 'Komplett Fußbodenheizung', {
    now: new Date(2026, 10, 28, 15, 2, 0),
  });
  assert.ok(secondSave);
  assert.equal(secondSave.status, 'filled');
  assert.deepEqual(secondSave.value, ['Komplett Fußbodenheizung']);
  assert.equal(secondSave.humanEdited, true);
  assert.match(secondSave.note, /15:02 Uhr/);
  assert.deepEqual(secondSave.evidenceIds, ['ev-audio-heat']);
});

test('manual entry: photo-only points require a reason and set needs_human (never filled), and signatures are never text-signed', () => {
  const hakPhoto = makeItem({
    id: 'hak-photo',
    zoneId: 'keller',
    label: 'Hausanschlusskasten',
    shortValue: 'Foto fehlt',
    value: [],
    status: 'missing',
    evidenceIds: [],
    humanEdited: false,
  });

  assert.equal(isPhotoOnlyChecklistItem(hakPhoto), true);
  assert.equal(
    isPhotoOnlyChecklistItem({
      id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
      label: 'Photo of the service connection box',
    }),
    true,
  );
  assert.equal(
    isPhotoOnlyChecklistItem({
      id: '9b1143a1-f60c-4c6a-8344-c20a9f6817ee',
      label: 'Fotos vom Zählerschrank',
    }),
    true,
  );
  assert.equal(
    isPhotoOnlyChecklistItem({
      id: '148134d0-069e-402e-8098-3799af32c279',
      label: 'Photo quality check',
    }),
    false,
  );

  // Empty reason rejected
  assert.equal(applyManualChecklistEntry(hakPhoto, '  ', { now: FIXED_TIME }), null);

  const deferred = applyManualChecklistEntry(
    hakPhoto,
    'Kellerraum abgeschlossen, Hausverwaltung hat Schlüssel',
    { now: FIXED_TIME },
  );
  assert.ok(deferred);
  assert.equal(deferred.status, 'needs_human');
  assert.notEqual(deferred.status, 'filled');
  assert.equal(deferred.humanEdited, true);
  assert.match(deferred.note, /Vor Ort nicht möglich \(14:35 Uhr\)/);
  assert.match(deferred.note, /Kellerraum abgeschlossen, Hausverwaltung hat Schlüssel/);

  // Editing the reason later prefills the clean reason without duplicating prefix
  assert.equal(
    getInitialManualDraft(deferred),
    'Kellerraum abgeschlossen, Hausverwaltung hat Schlüssel',
  );

  // Signature items are never filled via text input
  const signatureItem = makeItem({
    id: 'visit_signature',
    label: 'Unterschrift Begehungsprotokoll',
    status: 'needs_human',
    value: [],
  });
  assert.equal(
    applyManualChecklistEntry(signatureItem, 'Max Mustermann', { now: FIXED_TIME }),
    null,
  );
});

test('manual entry: removes pending spoken answer proposal only for the saved item in the active visit', () => {
  const pending = [
    { visitId: 'visit-1', itemId: 'heat-distribution', answer: 'Heizkörper' },
    { visitId: 'visit-1', itemId: 'roof-main', answer: 'Biberschwanz' },
    { visitId: 'visit-2', itemId: 'heat-distribution', answer: 'Fußbodenheizung' },
  ];
  const cleaned = removePendingAnswersForItem(pending, 'visit-1', 'heat-distribution');
  assert.deepEqual(cleaned, [
    { visitId: 'visit-1', itemId: 'roof-main', answer: 'Biberschwanz' },
    { visitId: 'visit-2', itemId: 'heat-distribution', answer: 'Fußbodenheizung' },
  ]);
});

test('example photo matching: maps German and English photo items accurately, returns null on non-matching items, and hides once photo exists', () => {
  assert.equal(matchExamplePhotoKey({ id: 'hak-photo', label: 'Hausanschlusskasten' }), 'hak');
  assert.equal(
    matchExamplePhotoKey({
      id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
      label: 'Foto vom Hausanschlusskasten (HAK)',
    }),
    'hak',
  );
  assert.equal(
    matchExamplePhotoKey({
      id: '2dd18f63-5bfd-474b-81d0-f7a8f4ebc287',
      label: 'Photo of the service connection box',
    }),
    'hak',
  );
  assert.equal(
    matchExamplePhotoKey({
      id: '9b1143a1-f60c-4c6a-8344-c20a9f6817ee',
      label: 'Fotos vom Zählerschrank',
    }),
    'meter_cabinet',
  );
  assert.equal(
    matchExamplePhotoKey({
      id: '9b1143a1-f60c-4c6a-8344-c20a9f6817ee',
      label: 'Photos of the meter cabinet',
    }),
    'meter_cabinet',
  );
  assert.equal(
    matchExamplePhotoKey({
      id: 'aaa8f15f-fa0b-41ec-bb58-486e92a2e8d9',
      label: 'Heat pump location outdoors',
    }),
    'outdoor_location',
  );
  assert.equal(
    matchExamplePhotoKey({ id: '1aa2942f', label: 'Fotos der Dachflächen' }),
    'roof_overview',
  );
  assert.equal(
    matchExamplePhotoKey({ id: '8386b490', label: 'Photo of a roof tile' }),
    'roof_tile',
  );
  assert.equal(
    matchExamplePhotoKey({ id: '1c1070c9', label: 'Fotos der bestehenden Heizungsanlage' }),
    'heating_system',
  );
  assert.equal(
    matchExamplePhotoKey({ id: 'nameplate', label: 'Typenschild Wärmeerzeuger' }),
    'nameplate',
  );

  // Non-photo questions and unrelated items -> null (show nothing)
  assert.equal(
    matchExamplePhotoKey({
      id: 'implementation_timeline',
      label: 'Wann soll das Projekt umgesetzt werden?',
    }),
    null,
  );
  assert.equal(
    matchExamplePhotoKey({
      id: 'meter_cabinet_replacement',
      label: 'Muss der Zählerschrank ersetzt werden?',
    }),
    null,
  );
  assert.equal(matchExamplePhotoKey({ id: '02312763', label: 'Meter number' }), null);
  assert.equal(
    matchExamplePhotoKey({ id: 'c53e0089', label: 'Photo or file of the power of attorney' }),
    null,
  );

  const evidenceMap: Record<string, Pick<BrainstormEvidence, 'type'>> = {
    'ev-photo-hak': { type: 'photo' },
    'ev-audio-hak': { type: 'transcript' },
  };

  // Missing photo -> example key shown
  assert.equal(
    shouldShowExamplePhoto(
      makeItem({
        id: 'hak-photo',
        label: 'Hausanschlusskasten',
        status: 'missing',
        evidenceIds: [],
      }),
      evidenceMap,
    ),
    'hak',
  );

  // Transcript-only note on photo-only item -> photo still missing -> example key shown
  assert.equal(
    shouldShowExamplePhoto(
      makeItem({
        id: 'hak-photo',
        label: 'Hausanschlusskasten',
        status: 'needs_human',
        evidenceIds: ['ev-audio-hak'],
        humanEdited: false,
      }),
      evidenceMap,
    ),
    'hak',
  );

  // Once real photo evidence exists or status is filled -> example hidden
  assert.equal(
    shouldShowExamplePhoto(
      makeItem({
        id: 'hak-photo',
        label: 'Hausanschlusskasten',
        status: 'needs_human',
        evidenceIds: ['ev-photo-hak'],
      }),
      evidenceMap,
    ),
    null,
  );
  assert.equal(
    shouldShowExamplePhoto(
      makeItem({
        id: 'hak-photo',
        label: 'Hausanschlusskasten',
        status: 'filled',
        evidenceIds: ['ev-photo-hak'],
      }),
      evidenceMap,
    ),
    null,
  );
});

test('detail manual input CSS isolation: never collides with .ap-manual-input flex-basis 180px in column layout', () => {
  const uiDir = path.resolve(process.cwd(), 'src/components/ui-brainstorming');
  const tsx = fs.readFileSync(path.join(uiDir, 'DetailItemManualAndExample.tsx'), 'utf8');
  const detailCss = fs.readFileSync(path.join(uiDir, 'detailManualAndExample.css'), 'utf8');
  const statesCss = fs.readFileSync(path.join(uiDir, 'visitCaseStates.css'), 'utf8');

  assert.doesNotMatch(
    tsx,
    /className="ap-manual-input"/,
    'DetailItemManualAndExample must use isolated .ap-detail-manual-input class',
  );
  assert.match(tsx, /className="ap-detail-manual-input"/);
  assert.match(detailCss, /\.ap-detail-manual-input\s*\{[\s\S]*?flex:\s*0\s+0\s+auto;/);
  assert.match(detailCss, /\.ap-detail-manual-input\s*\{[\s\S]*?height:\s*42px;/);
  assert.doesNotMatch(
    statesCss,
    /^\s*\.ap-manual-input\s*\{/m,
    'visitCaseStates.css must scope .ap-manual-input under .ap-manual-entry',
  );
});

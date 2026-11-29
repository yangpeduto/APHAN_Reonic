import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeLiveFrameAnswer,
  validateLiveFrameBody,
  type LiveFrameTarget,
} from '../server/live-frame-check.ts';
import {
  allChipsSeen,
  cameraFailLine,
  cameraPassLine,
  inferCameraGuideForItem,
  liveFrameElements,
  type CameraPartKind,
} from '../src/components/ui-brainstorming/cameraGuide.ts';

// The schema's photo points, as the camera receives them.
const POINTS: [string, string, CameraPartKind][] = [
  ['photos_roof_surfaces', 'Fotos der Dachflächen', 'roof'],
  ['photo_house_connection_box', 'Foto vom Hausanschlusskasten (HAK)', 'hak'],
  ['photos_meter_cabinet', 'Fotos vom Zählerschrank', 'meter'],
  ['photos_heating_system', 'Fotos der bestehenden Heizungsanlage', 'heating'],
  ['photos_hp_location', 'Fotos des geplanten Außen-Aufstellorts', 'outdoor'],
  ['nameplate', 'Typenschild', 'nameplate'],
];

const DASH = /[—–]/;

test('camera chips: every photo point gets 2 to 3 short chips of its own part', () => {
  for (const [id, label, kind] of POINTS) {
    const guide = inferCameraGuideForItem({ id, label });
    assert.equal(guide.kind, kind, label);
    assert.ok(guide.chips.length >= 2 && guide.chips.length <= 3, label);
    for (const chip of guide.chips) {
      assert.ok(chip.name.split(/\s+/).length <= 2, `${label}: "${chip.name}" over 2 words`);
      assert.ok(chip.name.length <= 32, chip.name);
      assert.doesNotMatch(`${chip.name} ${chip.missingLine}`, DASH);
      assert.doesNotMatch(chip.missingLine, /&/);
    }
    assert.ok(guide.short && guide.short.length <= 14, `${label}: short "${guide.short}"`);
  }
  const roof = inferCameraGuideForItem({ id: 'photos_roof_surfaces', label: 'Dachflächen' });
  assert.deepEqual(
    roof.chips.map((c) => c.name),
    ['Ganze Fläche', 'Ziegel erkennbar', 'Dachfenster, Kamin'],
  );
  const hak = inferCameraGuideForItem({ id: 'hak-photo', label: 'Hausanschlusskasten' });
  assert.deepEqual(
    hak.chips.map((c) => c.name),
    ['Geschlossen', 'Plombe', 'Typenschild'],
  );
  // Unknown point: 2 generic chips and a short name from the label.
  const other = inferCameraGuideForItem({ id: 'photo_misc', label: 'Foto vom Kellerfenster' });
  assert.equal(other.kind, 'generic');
  assert.equal(other.chips.length, 2);
  assert.equal(other.short, 'Kellerfenster');
});

test('camera chips: the live check gets exactly the chips the person sees', () => {
  const guide = inferCameraGuideForItem({ id: 'photos_roof_surfaces', label: 'Dachflächen' });
  const elements = liveFrameElements(guide);
  const body = validateLiveFrameBody({
    imageBase64: Buffer.alloc(96, 7).toString('base64'),
    mimeType: 'image/jpeg',
    mode: 'photo-verify',
    focusItemId: 'photos_roof_surfaces',
    targets: [{ id: 'photos_roof_surfaces', label: 'Dachflächen', elements }],
  });
  assert.deepEqual(
    body.targets[0].elements?.map((e) => e.name),
    guide.chips.map((c) => c.name),
  );

  const target: LiveFrameTarget = body.targets[0];
  // The model answers per chip; the result keeps the chips in order, unanswered = not visible.
  const out = normalizeLiveFrameAnswer(
    {
      component: 'Satteldach mit Ziegeln',
      matchedItemId: 'photos_roof_surfaces',
      verdict: 'check',
      fullyVisible: true,
      legible: true,
      sharpEnough: true,
      infoSufficient: true,
      rejectReasons: [],
      upright: true,
      textOrientation: 'none',
      elements: [
        { name: 'Ziegel erkennbar', visible: true },
        { name: 'Ganze Fläche', visible: true },
      ],
    },
    [target],
    { mode: 'photo-verify', focusItemId: 'photos_roof_surfaces' },
  );
  assert.deepEqual(out.elements, [
    { name: 'Ganze Fläche', visible: true },
    { name: 'Ziegel erkennbar', visible: true },
    { name: 'Dachfenster, Kamin', visible: false },
  ]);
  // A chip that was not seen blocks the pass, even when the model said "check".
  assert.equal(out.verdict, 'retry');
});

test('camera chips: video scan ticks chips only on the point being aimed at', () => {
  const guide = inferCameraGuideForItem({ id: 'photos_meter_cabinet', label: 'Zählerschrank' });
  const targets: LiveFrameTarget[] = [
    { id: 'photos_meter_cabinet', label: 'Zählerschrank', elements: liveFrameElements(guide) },
    { id: 'hak-photo', label: 'Hausanschlusskasten' },
  ];
  const answer = {
    component: 'Hausanschlusskasten',
    matchedItemId: 'hak-photo',
    verdict: 'retry',
    elements: [{ name: 'Tür offen', visible: true }],
  };
  const elsewhere = normalizeLiveFrameAnswer(answer, targets, {
    mode: 'video-scan',
    focusItemId: 'photos_meter_cabinet',
  });
  assert.equal(elsewhere.elements, undefined);
  const onPoint = normalizeLiveFrameAnswer(
    { ...answer, matchedItemId: 'photos_meter_cabinet', component: 'Zählerschrank offen' },
    targets,
    { mode: 'video-scan', focusItemId: 'photos_meter_cabinet' },
  );
  assert.deepEqual(
    onPoint.elements?.filter((e) => e.visible).map((e) => e.name),
    ['Tür offen'],
  );
  assert.equal(allChipsSeen(guide, ['Tür offen', 'Zählerfeld']), false);
  assert.equal(allChipsSeen(guide, ['Sicherungen', 'Tür offen', 'Zählerfeld']), true);
});

test('fail line: reason and action match the part, one short line', () => {
  const g = (id: string, label: string) => inferCameraGuideForItem({ id, label });
  const roof = g('photos_roof_surfaces', 'Dachflächen');
  const hak = g('photo_house_connection_box', 'Hausanschlusskasten');
  const meter = g('photos_meter_cabinet', 'Zählerschrank');

  assert.deepEqual(
    cameraFailLine({ guide: roof, reasons: ['cropped'], missing: ['Ziegel erkennbar'] }),
    {
      line: 'Ziegel nicht erkennbar · näher ran',
      missingChips: ['Ziegel erkennbar'],
    },
  );
  assert.equal(
    cameraFailLine({ guide: roof, reasons: ['cropped'] }).line,
    'Dach abgeschnitten · Schritt zurück',
  );
  assert.equal(
    cameraFailLine({ guide: roof, reasons: ['blurry'] }).line,
    'Unscharf · Handy ruhig halten',
  );
  // A cause the person can fix comes before what it hides.
  assert.equal(
    cameraFailLine({ guide: meter, reasons: ['obstructed', 'cropped'], missing: ['Sicherungen'] })
      .line,
    'Verdeckt · Finger aus dem Bild',
  );
  assert.equal(
    cameraFailLine({ guide: meter, reasons: ['cropped'], missing: ['Tür offen'] }).line,
    'Tür zu · Schranktür öffnen',
  );
  assert.equal(
    cameraFailLine({ guide: hak, reasons: ['wrong_subject'], otherShort: 'Zählerschrank' }).line,
    'Zählerschrank erkannt · Hausanschluss suchen',
  );
  const open = cameraFailLine({ guide: hak, reasons: ['open_hak', 'cropped'] });
  assert.equal(open.warning, 'Nicht anfassen. Netzbetreiber informieren.');
  assert.deepEqual(open.missingChips, ['Geschlossen']);
  // Local codes from the pixel check use the same lines.
  assert.equal(
    cameraFailLine({ guide: roof, reasons: ['too_dark'] }).line,
    'Zu dunkel · Licht einschalten',
  );
  assert.equal(
    cameraFailLine({ guide: roof, reasons: ['ai_unavailable'] }).line,
    'Prüfung nicht möglich · neu aufnehmen',
  );
  // A chip of another part never shows up on this one.
  const foreignChip = cameraFailLine({
    guide: roof,
    reasons: ['cropped'],
    missing: ['Sicherungen'],
  });
  assert.equal(foreignChip.line, 'Dach abgeschnitten · Schritt zurück');
  assert.ok(!foreignChip.missingChips.includes('Sicherungen'));

  // Every line of every part: no part words of other parts, no dashes, no "&", short.
  const foreign: Record<string, RegExp> = {
    roof: /typenschild|sicherung|zähler|kessel|plombe/i,
    hak: /ziegel|dach|kessel/i,
    meter: /ziegel|dach|kessel|plombe/i,
    heating: /ziegel|dach|sicherung|plombe/i,
    outdoor: /ziegel|typenschild|sicherung|plombe/i,
  };
  const reasonSets = [
    ['cropped'],
    ['unreadable_details'],
    ['blurry'],
    ['too_dark'],
    ['glare'],
    ['tilted'],
    ['wrong_subject'],
  ];
  for (const [id, label] of POINTS) {
    const guide = g(id, label);
    const lines = [
      ...reasonSets.map((reasons) => cameraFailLine({ guide, reasons }).line),
      ...guide.chips.map(
        (c) => cameraFailLine({ guide, reasons: ['cropped'], missing: [c.name] }).line,
      ),
    ];
    for (const line of lines) {
      assert.doesNotMatch(line, DASH, line);
      assert.doesNotMatch(line, /&|bzw\./, line);
      assert.ok(line.length <= 44, `${label}: "${line}" too long`);
      assert.equal(line.split(' · ').length, 2, `${label}: "${line}" not reason · action`);
      if (foreign[guide.kind]) assert.doesNotMatch(line, foreign[guide.kind], `${label}: ${line}`);
    }
  }
});

test('pass line: short part name, offline says saved', () => {
  const roof = inferCameraGuideForItem({ id: 'photos_roof_surfaces', label: 'Dachflächen' });
  assert.equal(cameraPassLine(roof, false), 'Passt · Dach');
  assert.equal(cameraPassLine(roof, true), 'Gespeichert · Dach');
});

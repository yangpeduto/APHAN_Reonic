import assert from 'node:assert/strict';
import test from 'node:test';
import {
  componentCriteria,
  normalizeLiveFrameAnswer,
  validateLiveFrameBody,
  type LiveFrameTarget,
} from '../server/live-frame-check.ts';
import {
  allChipsSeen,
  cameraFailLine,
  cameraPassLine,
  cameraPointName,
  confirmedWalkChecks,
  hotWaterTankFromAnswer,
  isTankStep,
  loadWalkDone,
  saveWalkDone,
  suggestWalkStep,
  tankStepWanted,
  walkGroups,
  walkSteps,
  walkTarget,
  cameraGuideContext,
  cameraRouteRank,
  cameraShotCount,
  cameraShotGuide,
  hasRoofTilePoint,
  inferCameraGuideForItem,
  inferCameraPartKind,
  liveFrameElements,
  type CameraPartKind,
} from '../src/components/ui-brainstorming/cameraGuide.ts';

// The schema's photo points, as the camera receives them.
const POINTS: [string, string, CameraPartKind][] = [
  ['photos_roof_surfaces', 'Fotos der Dachflächen', 'roof'],
  ['8386b490-4831-4fd2-b8b1-2b2029872d15', 'Dachziegel', 'roof_tile'],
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
  // From below the whole roof is rarely visible: no "Ganze Fläche" chip any more.
  assert.deepEqual(
    roof.chips.map((c) => c.name),
    ['Dachfläche', 'Dachfenster, Kamin'],
  );
  const hak = inferCameraGuideForItem({ id: 'hak-photo', label: 'Hausanschlusskasten' });
  assert.deepEqual(
    hak.chips.map((c) => c.name),
    ['Geschlossen', 'Plombe', 'Aufdruck'],
  );
  // Unknown point: 2 generic chips and a short name from the label.
  const other = inferCameraGuideForItem({ id: 'photo_misc', label: 'Foto vom Kellerfenster' });
  assert.equal(other.kind, 'generic');
  assert.equal(other.chips.length, 2);
  assert.equal(other.short, 'Kellerfenster');
});

test('camera chips: the live check gets exactly the chips the person sees', () => {
  const guide = cameraShotGuide(
    inferCameraGuideForItem({ id: 'photos_roof_surfaces', label: 'Dachflächen' }),
    1,
  );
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
      elements: [{ name: 'Ziegel nah', visible: true }],
    },
    [target],
    { mode: 'photo-verify', focusItemId: 'photos_roof_surfaces' },
  );
  assert.deepEqual(out.elements, [
    { name: 'Ziegel nah', visible: true },
    { name: 'Profil erkennbar', visible: false },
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
  assert.equal(allChipsSeen(guide, ['Tür offen', 'Zähler']), false);
  assert.equal(allChipsSeen(guide, ['Sicherungen', 'Tür offen', 'Zähler']), true);
});

test('fail line: reason and action match the part, one short line', () => {
  const g = (id: string, label: string) => inferCameraGuideForItem({ id, label });
  const roof = g('photos_roof_surfaces', 'Dachflächen');
  const tile = cameraShotGuide(roof, 1);
  const hak = g('photo_house_connection_box', 'Hausanschlusskasten');
  const meter = g('photos_meter_cabinet', 'Zählerschrank');

  assert.deepEqual(cameraFailLine({ guide: tile, reasons: ['cropped'], missing: ['Ziegel nah'] }), {
    line: 'Ziegel zu weit weg · näher ran oder zoomen',
    missingChips: ['Ziegel nah'],
  });
  assert.equal(
    cameraFailLine({ guide: roof, reasons: ['cropped'] }).line,
    'Kaum Dach im Bild · Handy höher halten',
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
  assert.equal(foreignChip.line, 'Kaum Dach im Bild · Handy höher halten');
  assert.ok(!foreignChip.missingChips.includes('Sicherungen'));

  // Every line of every part: no part words of other parts, no dashes, no "&", short.
  const foreign: Record<string, RegExp> = {
    roof: /typenschild|sicherung|zähler|kessel|plombe/i,
    roof_tile: /typenschild|sicherung|zähler|kessel|plombe|zurück/i,
    meter_reading: /ziegel|dach|kessel|plombe/i,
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
  const guides = POINTS.flatMap(([id, label]) => {
    const point = g(id, label);
    return point.shots ?? [point];
  });
  for (const guide of guides) {
    const label = guide.short;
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
  assert.equal(cameraPassLine(roof, false), 'Passt · Dach Übersicht');
  assert.equal(cameraPassLine(roof, true), 'Gespeichert · Dach Übersicht');
  assert.equal(cameraPassLine(cameraShotGuide(roof, 1), false), 'Passt · Ziegel nah');
});

test('roof shots: one roof point guides overview then tile; a visit with a tile point splits them', () => {
  const single = inferCameraGuideForItem({ id: 'photos_roof_surfaces', label: 'Dachflächen' });
  assert.equal(cameraShotCount(single), 2);
  const [overview, tile] = [cameraShotGuide(single, 0), cameraShotGuide(single, 1)];
  assert.equal(overview.short, 'Dach Übersicht');
  assert.equal(overview.shot, 'roof_overview');
  assert.equal(overview.exampleKey, 'roof_overview');
  assert.equal(tile.short, 'Ziegel nah');
  assert.equal(tile.shot, 'roof_tile');
  assert.equal(tile.exampleKey, 'roof_tile');
  assert.deepEqual(
    tile.chips.map((c) => c.name),
    ['Ziegel nah', 'Profil erkennbar'],
  );
  // Out of range stays on the last shot; a point with one shot is its own shot.
  assert.equal(cameraShotGuide(single, 5).short, 'Ziegel nah');
  const hak = inferCameraGuideForItem({ id: 'hak-photo', label: 'Hausanschlusskasten' });
  assert.equal(cameraShotCount(hak), 1);
  assert.equal(cameraShotGuide(hak, 1), hak);

  // Reonic checklist: "Photos of the roof surfaces" and "Photo of a roof tile" are two points.
  const visit = [
    { id: '1aa2942f-cf3c-4dbc-bd41-354d75390a11', label: 'Dachflächen' },
    { id: '8386b490-4831-4fd2-b8b1-2b2029872d15', label: 'Dachziegel' },
    { id: 'photos_meter_cabinet', label: 'Zählerschrank' },
  ];
  assert.equal(hasRoofTilePoint(visit), true);
  assert.equal(hasRoofTilePoint([visit[0], visit[2]]), false);
  const surfaces = inferCameraGuideForItem(visit[0], { hasRoofTileSlot: true });
  assert.equal(cameraShotCount(surfaces), 1);
  assert.equal(surfaces.short, 'Dach Übersicht');
  const tilePoint = inferCameraGuideForItem(visit[1], { hasRoofTileSlot: true });
  assert.equal(tilePoint.kind, 'roof_tile');
  assert.equal(tilePoint.short, 'Ziegel nah');
  assert.equal(inferCameraPartKind({ id: 'x', label: 'Photo of a roof tile' }), 'roof_tile');
});

test('roof shots: the live check gets the shot and judges with the same tolerance', () => {
  const point = { id: 'photos_roof_surfaces', label: 'Dachflächen' };
  const single = inferCameraGuideForItem(point);
  for (const [index, shot, phrase] of [
    [0, 'roof_overview', /Teilansicht schräg von unten zählt/],
    [1, 'roof_tile', /Zoom vom Boden, Blick aus dem Fenster/],
  ] as const) {
    const guide = cameraShotGuide(single, index);
    const body = validateLiveFrameBody({
      imageBase64: Buffer.alloc(96, 7).toString('base64'),
      mimeType: 'image/jpeg',
      mode: 'photo-verify',
      focusItemId: point.id,
      targets: [
        { ...point, requirement: guide.requirement, elements: liveFrameElements(guide), shot },
      ],
    });
    assert.equal(body.targets[0].shot, shot);
    assert.match(componentCriteria(body.targets[0]) ?? '', phrase);
  }
  // Unknown shot values are dropped, the label still decides.
  const odd = validateLiveFrameBody({
    imageBase64: Buffer.alloc(96, 7).toString('base64'),
    mimeType: 'image/jpeg',
    targets: [{ id: 'roof-tile', label: 'Dachziegel', shot: 'selfie' }],
  });
  assert.equal(odd.targets[0].shot, undefined);
  assert.match(componentCriteria(odd.targets[0]) ?? '', /Nahaufnahme der Eindeckung/);
  // The overview never asks for the whole roof or a sharp tile profile.
  const overview = cameraShotGuide(single, 0);
  assert.doesNotMatch(
    [overview.requirement, ...overview.chips.map((c) => `${c.name} ${c.check}`)].join(' '),
    /ganze Fläche ist Hauptmotiv|Ganze Fläche|Ziegelprofil/,
  );
});

test('heating steps: room, nameplate close-up, optional storage and distribution', () => {
  const heating = inferCameraGuideForItem({
    id: 'photos_heating_system',
    label: 'Fotos der bestehenden Heizungsanlage',
  });
  const steps = heating.shots ?? [];
  assert.deepEqual(
    steps.map((s) => s.short),
    ['Heizraum', 'Typenschild nah', 'Speicher', 'Verteiler'],
  );
  assert.ok(steps.length <= 4);
  assert.deepEqual(
    steps.map((s) => Boolean(s.optional)),
    [false, false, true, true],
  );
  assert.deepEqual(
    steps.map((s) => s.chips.map((c) => c.name)),
    [
      ['Wärmeerzeuger', 'Platz daneben'],
      ['Modell', 'Leistung kW', 'Baujahr'],
      ['Speicher', 'Liter-Angabe'],
      ['Pumpen', 'Heizkreise'],
    ],
  );
  // The nameplate photo is tagged so the analysis routes it to the nameplate part.
  assert.equal(steps[1].fileTag, 'typenschild');
  // An overview of the boiler for the nameplate step: "Schild zu klein · näher ran".
  assert.equal(
    cameraFailLine({ guide: steps[1], reasons: ['cropped'], missing: ['Modell', 'Leistung kW'] })
      .line,
    'Schild zu klein · näher ran',
  );
  assert.equal(
    cameraFailLine({ guide: steps[1], reasons: ['wrong_subject'] }).line,
    'Typenschild nicht erkannt · neu ausrichten',
  );
});

test('meter cabinet: overview then meter close-up, unless the visit has its own 1.8.0 point', () => {
  const cabinet = { id: 'photos_meter_cabinet', label: 'Fotos vom Zählerschrank' };
  const reading = { id: 'meter-180', label: 'Photo of meter 1.8.0' };
  const alone = inferCameraGuideForItem(cabinet, cameraGuideContext([cabinet]));
  assert.deepEqual(
    alone.shots?.map((s) => s.short),
    ['Zählerschrank', 'Zähler nah'],
  );
  const context = cameraGuideContext([cabinet, reading]);
  assert.equal(context.hasMeterReadingSlot, true);
  assert.equal(cameraShotCount(inferCameraGuideForItem(cabinet, context)), 1);
  const readingGuide = inferCameraGuideForItem(reading, context);
  assert.equal(readingGuide.kind, 'meter_reading');
  assert.deepEqual(
    readingGuide.chips.map((c) => c.name),
    ['Zählernummer', 'Zählerstand'],
  );
  // Existing slots of the long Reonic list map to their own guides, no new points.
  assert.equal(
    inferCameraPartKind({ id: 'x', label: "Location of the new heat pump's indoor unit" }),
    'indoor',
  );
  assert.equal(inferCameraPartKind({ id: 'y', label: 'Wall penetration, inside/outside' }), 'wall');
});

test('walk order: cellar first, then outside', () => {
  const labels = [
    ['photos_hp_location', 'Fotos des geplanten Außen-Aufstellorts'],
    ['photos_roof_surfaces', 'Fotos der Dachflächen'],
    ['photos_heating_system', 'Fotos der bestehenden Heizungsanlage'],
    ['photos_meter_cabinet', 'Fotos vom Zählerschrank'],
    ['photo_house_connection_box', 'Foto vom Hausanschlusskasten (HAK)'],
    ['wall', 'Wall penetration, inside/outside'],
  ];
  const sorted = [...labels]
    .sort(
      (a, b) =>
        cameraRouteRank(inferCameraPartKind({ id: a[0], label: a[1] })) -
        cameraRouteRank(inferCameraPartKind({ id: b[0], label: b[1] })),
    )
    .map(([id]) => id);
  assert.deepEqual(sorted, [
    'photo_house_connection_box',
    'photos_meter_cabinet',
    'photos_heating_system',
    'photos_roof_surfaces',
    'photos_hp_location',
    'wall',
  ]);
});

test('heating and meter shots: the AI check gets the same tolerance per step', () => {
  const heating = inferCameraGuideForItem({
    id: 'photos_heating_system',
    label: 'Fotos der bestehenden Heizungsanlage',
  });
  const nameplate = cameraShotGuide(heating, 1);
  const body = validateLiveFrameBody({
    imageBase64: Buffer.alloc(96, 7).toString('base64'),
    mimeType: 'image/jpeg',
    mode: 'photo-verify',
    focusItemId: 'photos_heating_system',
    targets: [
      {
        id: 'photos_heating_system',
        label: 'Fotos der bestehenden Heizungsanlage',
        requirement: nameplate.requirement,
        elements: liveFrameElements(nameplate),
        shot: nameplate.shot,
      },
    ],
  });
  assert.equal(body.targets[0].shot, 'heating_nameplate');
  const criteria = componentCriteria(body.targets[0]) ?? '';
  assert.match(criteria, /Typenschild/);
  assert.match(criteria, /Übersichtsfoto des ganzen Kessels .* cropped/);
  // Without a shot the heating point keeps its overview criteria.
  assert.match(
    componentCriteria({ id: 'photos_heating_system', label: 'Heizung' }) ?? '',
    /Heizkessel oder Therme/,
  );
});

/* ---------------- Assisted walk (capture by what is seen, grouped steps) ---------------- */

const WALK_POINTS = [
  { id: 'photo_house_connection_box', label: 'Foto vom Hausanschlusskasten (HAK)' },
  { id: 'photos_meter_cabinet', label: 'Fotos vom Zählerschrank' },
  { id: 'photos_heating_system', label: 'Fotos der bestehenden Heizungsanlage' },
  { id: 'photos_roof_surfaces', label: 'Fotos der Dachflächen' },
];

test('walk: every step is its own live target, chips only on the suggested one', () => {
  const steps = walkSteps(WALK_POINTS);
  assert.deepEqual(
    steps.map((s) => s.key),
    [
      'photo_house_connection_box#0',
      'photos_meter_cabinet#0',
      'photos_meter_cabinet#1',
      'photos_heating_system#0',
      'photos_heating_system#1',
      'photos_heating_system#2',
      'photos_heating_system#3',
      'photos_roof_surfaces#0',
      'photos_roof_surfaces#1',
    ],
  );
  const nameplate = steps.find((s) => s.key === 'photos_heating_system#1')!;
  const target = walkTarget(nameplate, true);
  assert.equal(target.shot, 'heating_nameplate');
  assert.match(target.label, /Typenschild nah/);
  assert.ok(target.elements?.length);
  assert.equal(walkTarget(nameplate, false).elements, undefined);
  // The server accepts the step ids and keeps the shot, so each step gets its own criteria.
  const body = validateLiveFrameBody({
    imageBase64: Buffer.alloc(96, 7).toString('base64'),
    targets: steps.map((s) => walkTarget(s, false)),
  });
  assert.equal(body.targets.length, steps.length);
  assert.match(componentCriteria(body.targets[4]) ?? '', /Typenschild/);
});

test('walk: the pill suggests the next open step, required before optional, steps that never show do not block', () => {
  const steps = walkSteps(WALK_POINTS);
  const done = new Set(['photo_house_connection_box#0', 'photos_meter_cabinet#0']);
  const isDone = (k: string) => done.has(k);
  assert.equal(suggestWalkStep(steps, isDone)?.key, 'photos_meter_cabinet#1');
  // After the nameplate: storage and distribution are optional, the roof comes first.
  assert.equal(
    suggestWalkStep(steps, isDone, 'photos_heating_system#1')?.key,
    'photos_roof_surfaces#0',
  );
  // Wraps around to an open step before the current one.
  assert.equal(
    suggestWalkStep(steps, isDone, 'photos_roof_surfaces#1')?.key,
    'photos_meter_cabinet#1',
  );
  const allRequired = new Set(steps.filter((s) => !s.guide.optional).map((s) => s.key));
  assert.equal(
    suggestWalkStep(steps, (k) => allRequired.has(k))?.guide.short,
    'Speicher',
    'only optional steps left: they are suggested last',
  );
  assert.equal(
    suggestWalkStep(steps, () => true),
    undefined,
  );
});

test('walk: one stray frame never captures, two answers in a row do', () => {
  assert.deepEqual(confirmedWalkChecks([], ['a#0']), []);
  assert.deepEqual(confirmedWalkChecks(['a#0'], ['a#0', 'b#2']), ['a#0']);
  assert.deepEqual(confirmedWalkChecks(['b#2'], ['a#0']), []);
});

test('walk: the tank step only with a tank (checklist answer first, else seen by the camera)', () => {
  const tank = walkSteps(WALK_POINTS).find((s) => isTankStep(s.guide));
  assert.equal(tank?.guide.short, 'Speicher');
  assert.equal(tankStepWanted(true, false), true);
  assert.equal(tankStepWanted(false, true), false, 'the answer "no tank" wins over the image');
  assert.equal(tankStepWanted(null, false), false);
  assert.equal(tankStepWanted(null, true), true);
  assert.equal(hotWaterTankFromAnswer(['Warmwasserspeicher']), true);
  assert.equal(hotWaterTankFromAnswer(['Durchlauferhitzer']), false);
  assert.equal(hotWaterTankFromAnswer(['Kombitherme']), false);
  assert.equal(hotWaterTankFromAnswer([]), null);
});

test('walk: steps captured in an earlier camera session of the visit stay done, per visit', () => {
  const data = new Map<string, string>();
  const store = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  saveWalkDone('appt-weber', ['photos_heating_system#1', 'photos_heating_system#1'], store);
  assert.deepEqual(loadWalkDone('appt-weber', store), ['photos_heating_system#1']);
  assert.deepEqual(loadWalkDone('appt-berger', store), []);
  assert.deepEqual(loadWalkDone(undefined, store), []);
  data.set('aphan-camera-walk-done:broken', '{not json');
  assert.deepEqual(loadWalkDone('broken', store), []);
});

test('walk: grouped by part, optional steps never block "part complete"', () => {
  const steps = walkSteps(WALK_POINTS);
  const done = new Set(['photos_heating_system#0', 'photos_heating_system#1']);
  const groups = walkGroups(steps, (k) => done.has(k));
  assert.deepEqual(
    groups.map((g) => g.name),
    ['Hausanschluss', 'Zählerschrank', 'Heizung', 'Dach'],
  );
  const heating = groups.find((g) => g.name === 'Heizung')!;
  assert.equal(heating.steps.length, 4);
  assert.equal(heating.done, 2);
  assert.equal(heating.complete, true, 'Speicher and Verteiler are optional');
  assert.equal(groups.find((g) => g.name === 'Dach')!.complete, false);
  assert.equal(cameraPointName({ id: 'x', label: 'Fotos vom Zählerschrank' }), 'Zählerschrank');
});

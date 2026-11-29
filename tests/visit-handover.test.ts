import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BrainstormChecklistItem,
  BrainstormEvidence,
  BrainstormRisk,
} from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  buildHandoverFileName,
  buildHandoverSummaryText,
  buildVisitHandover,
} from '../src/components/ui-brainstorming/visitHandover.ts';

test('visitHandover keeps open points open with empty values, never auto-fills signatures, and preserves parent::part ids', () => {
  const items: BrainstormChecklistItem[] = [
    {
      id: '1aa2942f-cf3c-4dbc-bd41-354d75390a11::f91a2c01-0001-4000-8000-000000000001',
      zoneId: 'keller',
      scopes: ['solar', 'heatpump'],
      label: 'Foto Hausanschlusskasten',
      shortValue: 'Foto fehlt',
      value: ['Sollte niemals als Wert erscheinen'],
      status: 'missing',
      evidenceIds: [],
      note: 'Noch kein Foto vorhanden.',
      humanEdited: false,
      required: true,
    },
    {
      id: 'meter-cabinet',
      zoneId: 'keller',
      scopes: ['solar'],
      label: 'Zählerschrank',
      shortValue: 'Fachprüfung',
      value: [],
      status: 'needs_human',
      evidenceIds: [],
      note: 'Schraubsicherungen prüfen.',
      humanEdited: false,
    },
    {
      id: 'visit-signature-customer',
      zoneId: 'wohnraum',
      scopes: ['solar'],
      label: 'Unterschrift Kunde',
      shortValue: 'Max Mustermann',
      value: ['Max Mustermann'],
      status: 'filled',
      evidenceIds: [],
      note: '',
      humanEdited: false,
    },
  ];

  const doc = buildVisitHandover({
    visit: {
      id: 'appt-1',
      customerName: 'Frau Berger',
      address: 'Lindenstraße 12',
      visitReason: 'Bestandsaufnahme · 3 offen',
      scopes: ['solar', 'heatpump'],
    },
    sourceLabel: 'Beispielfall',
    generatedAt: '2026-11-28T10:45:00.000Z',
    items,
    evidenceMap: {},
    risks: [],
  });

  const missingItem = doc.items[0]!;
  assert.equal(
    missingItem.id,
    '1aa2942f-cf3c-4dbc-bd41-354d75390a11::f91a2c01-0001-4000-8000-000000000001',
  );
  assert.equal(missingItem.status, 'missing');
  assert.deepEqual(missingItem.value, []);

  const needsHumanItem = doc.items[1]!;
  assert.equal(needsHumanItem.status, 'needs_human');
  assert.deepEqual(needsHumanItem.value, []);

  const signatureItem = doc.items[2]!;
  assert.equal(signatureItem.status, 'needs_human');
  assert.deepEqual(signatureItem.value, []);
  assert.equal(signatureItem.humanEdited, false);

  assert.equal(doc.openItems.length, 3);
  assert.equal(doc.counts.filled, 0);
  assert.equal(doc.counts.missing, 1);
  assert.equal(doc.counts.needsHuman, 2);
  assert.equal(doc.counts.open, 3);
  assert.equal(doc.meta.visitReason, 'Bestandsaufnahme');
  assert.equal(doc.meta.dataOrigin, 'example-case');
  assert.equal(doc.meta.mediaEmbedded, false);
});

test('visitHandover preserves humanEdited, carries photo & transcript evidence, computes exact counts, and strips blob:/data: binary payloads', () => {
  const blobUrl = 'blob:http://127.0.0.1:5185/9d2b6c2e-1111-4444-8888-abcdef123456';
  const dataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQN';

  const evidenceMap: Record<string, BrainstormEvidence> = {
    'ev-local-1': {
      id: 'ev-local-1',
      type: 'photo',
      title: 'Vor-Ort-Foto · Hausanschlusskasten',
      slotLabel: 'Kamera · Lokal',
      customImageUrl: blobUrl,
      box_2d: [220, 240, 790, 760],
      boxLabel: 'HAK 63 A lesbar',
      boxTone: 'ok',
    },
    'ev-server-photo': {
      id: 'ev-server-photo',
      type: 'photo',
      title: 'Kellerfoto · Warmwasserspeicher',
      slotLabel: 'Foto 04 · Speicher',
      customImageUrl: '/api/test-case-photo/tc-04-live/04_gas_boiler_with_hot_water_tank.jpg',
      box_2d: [261, 638, 965, 811],
      boxLabel: '160-Liter-Speicher',
      boxTone: 'conflict',
    },
    'ev-inline-frame': {
      id: 'ev-inline-frame',
      type: 'photo',
      title: 'Video-Standbild · Dach',
      slotLabel: 'Frame 01',
      customImageUrl: dataUrl,
      boxLabel: 'Frankfurter Pfanne',
      boxTone: 'ok',
    },
    'ev-quote-1': {
      id: 'ev-quote-1',
      type: 'transcript',
      title: 'Kundenaussage · Warmwasser',
      slotLabel: 'Ton 00:42',
      speaker: 'Kunde',
      timestamp: '00:42',
      excerpt: '„Unter der Spüle haben wir einen kleinen Durchlauferhitzer.“',
    },
  };

  const items: BrainstormChecklistItem[] = [
    {
      id: 'hak-photo',
      zoneId: 'keller',
      scopes: ['solar', 'heatpump'],
      label: 'Hausanschlusskasten',
      shortValue: '63 A bestätigt',
      value: ['HAK 63 A'],
      status: 'filled',
      evidenceIds: ['ev-local-1'],
      note: `Vom Berater geprüft (${blobUrl})`,
      humanEdited: true,
    },
    {
      id: 'roof-main',
      zoneId: 'dach',
      scopes: ['solar'],
      label: 'Dacheindeckung',
      shortValue: 'Frankfurter Pfanne',
      value: ['Frankfurter Pfanne'],
      status: 'filled',
      evidenceIds: ['ev-inline-frame'],
      note: 'Aus Video-Frame erkannt.',
      humanEdited: false,
    },
    {
      id: 'hot-water',
      zoneId: 'keller',
      scopes: ['heatpump'],
      label: 'Warmwasser',
      shortValue: 'Widerspruch',
      value: ['Warmwasserspeicher', 'Durchlauferhitzer'],
      status: 'conflict',
      evidenceIds: ['ev-server-photo', 'ev-quote-1'],
      photoProposal: 'Warmwasserspeicher',
      transcriptProposal: 'Durchlauferhitzer',
      note: 'Foto widerspricht Aussage.',
      humanEdited: false,
    },
    {
      id: 'outdoor-location',
      zoneId: 'aussen',
      scopes: ['heatpump'],
      label: 'Aufstellort',
      shortValue: 'Foto fehlt',
      value: [],
      status: 'missing',
      evidenceIds: [],
      note: 'Bitte nachreichen.',
      humanEdited: false,
    },
  ];

  const risks: BrainstormRisk[] = [
    {
      id: 'risk-dhw',
      relatedItemId: 'hot-water',
      severity: 'high',
      title: 'Warmwasser-Hydraulik klären',
      explanation: 'Abweichung zwischen Bestandsspeicher und Kundenaussage.',
      costMinEur: 1200,
      costMaxEur: 2200,
      normCode: 'VDI 4645',
    },
  ];

  const doc = buildVisitHandover({
    visit: {
      id: 'tc-04-live',
      customerName: 'Herr Müller',
      address: 'Gartenweg 8',
      visitReason: 'Erstbegehung',
      scopes: ['solar', 'heatpump'],
    },
    sourceLabel: 'Pipeline live · tc-04-live',
    generatedAt: '2026-11-28T14:20:00.000Z',
    items,
    evidenceMap,
    risks,
    localFileNamesByUrl: {
      [blobUrl]: 'hak_keller_aufnahme.jpg',
    },
  });

  assert.equal(doc.meta.dataOrigin, 'pipeline');
  assert.equal(doc.meta.sourceLabel, 'Pipeline live · tc-04-live');
  assert.equal(doc.counts.total, 4);
  assert.equal(doc.counts.filled, 2);
  assert.equal(doc.counts.conflict, 1);
  assert.equal(doc.counts.missing, 1);
  assert.equal(doc.counts.needsHuman, 0);
  assert.equal(doc.counts.open, 2);
  assert.equal(doc.counts.humanEdited, 1);
  assert.equal(doc.totalRiskMinEur, 1200);
  assert.equal(doc.totalRiskMaxEur, 2200);

  const hak = doc.items.find((i) => i.id === 'hak-photo')!;
  assert.equal(hak.humanEdited, true);
  assert.equal(hak.evidence[0]?.type, 'photo');
  if (hak.evidence[0]?.type === 'photo') {
    assert.equal(hak.evidence[0].fileReference, 'hak_keller_aufnahme.jpg');
    assert.equal(hak.evidence[0].boxLabel, 'HAK 63 A lesbar');
  }

  const roof = doc.items.find((i) => i.id === 'roof-main')!;
  if (roof.evidence[0]?.type === 'photo') {
    assert.equal(roof.evidence[0].fileReference, null);
  }

  const hw = doc.items.find((i) => i.id === 'hot-water')!;
  assert.equal(hw.status, 'conflict');
  assert.equal(hw.evidence.length, 2);
  const photoEv = hw.evidence.find((e) => e.type === 'photo');
  const trEv = hw.evidence.find((e) => e.type === 'transcript');
  assert.ok(photoEv && photoEv.type === 'photo');
  assert.equal(photoEv.fileReference, '04_gas_boiler_with_hot_water_tank.jpg');
  assert.ok(trEv && trEv.type === 'transcript');
  assert.equal(trEv.speaker, 'Kunde');
  assert.equal(trEv.timestamp, '00:42');
  assert.equal(trEv.excerpt, 'Unter der Spüle haben wir einen kleinen Durchlauferhitzer.');

  const serializedJson = JSON.stringify(doc);
  const summaryText = buildHandoverSummaryText(doc);
  assert.equal(serializedJson.includes('blob:'), false);
  assert.equal(serializedJson.includes(';base64,'), false);
  assert.equal(serializedJson.includes('/9j/4AAQ'), false);
  assert.equal(summaryText.includes('blob:'), false);
  assert.ok(summaryText.includes('2 belegt · 1 offen · 0 Fachprüfung · 1 Widerspruch'));
  assert.ok(summaryText.includes('Menschlich bestätigt: 1 Angabe'));
  assert.ok(summaryText.includes('1.200 bis 2.200 €'));
  assert.ok(summaryText.includes('nicht in dieser Datei eingebettet'));

  assert.equal(buildHandoverFileName(doc), 'aphan-uebergabe-herr-mueller-2026-11-28.json');
});

test('visitHandover never exports pre-checked pending audio items without transcript proof as filled', () => {
  const doc = buildVisitHandover({
    visit: {
      id: 'appt-pending-1',
      customerName: 'Frau Berger',
      address: 'Lindenstraße 12',
      visitReason: 'PV & Wärmepumpe',
      scopes: ['solar', 'heatpump'],
    },
    sourceLabel: 'Live-Sprachanalyse',
    generatedAt: '2026-11-29T00:40:00.000Z',
    items: [
      {
        id: 'heat-distribution',
        zoneId: 'wohnraum',
        scopes: ['heatpump'],
        label: 'Wärmeverteilung',
        shortValue: 'Beleg im Ton fehlt',
        value: [],
        status: 'missing',
        evidenceIds: [],
        pendingAudioEvidenceAtSeconds: 42,
        pendingAudioEvidenceState: 'missing_in_audio',
        note: 'Vorab abgehakt, aber im Ton wurde keine passende Antwort erkannt.',
        humanEdited: false,
      },
    ],
    evidenceMap: {},
    risks: [],
  });

  assert.equal(doc.counts.filled, 0);
  assert.equal(doc.counts.missing, 1);
  assert.equal(doc.openItems[0]?.id, 'heat-distribution');
  assert.equal(doc.openItems[0]?.shortValue, 'Beleg im Ton fehlt');
  assert.deepEqual(doc.items[0]?.value, []);
});

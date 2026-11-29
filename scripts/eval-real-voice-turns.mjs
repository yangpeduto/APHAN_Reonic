const items = [
  ['conv_birth_date', 'Wie lautet das Geburtsdatum für den Netzantrag?'],
  ['conv_building_year', 'In welchem Jahr wurde das Haus gebaut?'],
  ['conv_annual_consumption', 'Wie hoch ist der jährliche Stromverbrauch in kWh?'],
  ['conv_system_size', 'Welche Anlagengröße in kWp ist gewünscht?'],
  ['conv_empty_conduit', 'Gibt es ein Leerrohr vom Dach in den Keller?'],
  ['conv_battery', 'Ist ein Batteriespeicher gewünscht?'],
  ['conv_backup_power', 'Ist Notstrom bei Stromausfall gewünscht?'],
  ['conv_roof_pitch', 'Wie steil ist die Dachneigung?'],
].map(([id, label]) => ({ id, label, zoneId: 'x', status: 'missing', value: [] }));
// [text, activeQuestionId, expectation: {id: value-substring | null (must NOT be filled) }]
const turns = [
  [
    'Wie hoch sind die äh jährliche Stromverbrauch in Kilowattstunden?',
    'conv_annual_consumption',
    { conv_annual_consumption: null },
  ],
  [
    'Ja, ungefähr 60 Kilowattstunden ist der jährliche Stromverbrauch.',
    'conv_annual_consumption',
    { conv_annual_consumption: '60' },
  ],
  [
    'Geht es ein Leerrohr vom Dach in den Keller?',
    'conv_empty_conduit',
    { conv_empty_conduit: null },
  ],
  [
    'Ähm mein leider gibt es kein ähm Leerrohr und auch bis zum Keller.',
    'conv_empty_conduit',
    { conv_empty_conduit: 'nein' },
  ],
  ['Aber wir haben ein Lehrer', 'conv_battery', { conv_battery: null }],
  ['zum äh', 'conv_battery', { conv_battery: null }],
  ['Wie ist es noch mal von', 'conv_battery', { conv_battery: null }],
  ['von dem Dach bis zum Erdgeschoss', 'conv_battery', { conv_battery: null }],
  [
    'Batteriespeicher Batteriespeicher sind auf jeden Fall gewünscht ja',
    'conv_battery',
    { conv_battery: 'ja' },
  ],
  [
    'Wie lautet das Geburtsdatum für den Netzantrag, also ihr Geburtsdatum, Entschuldigung.',
    'conv_birth_date',
    { conv_birth_date: null },
  ],
  [
    'Ja, mein Geburtsdatum ist der 16.06.2006.',
    'conv_birth_date',
    { conv_birth_date: '=16.06.2006' },
  ],
  [
    'Ah, okay, gut zu wissen, dass hier äh das Geburtsdatum der 16.06.2006 ist.',
    'conv_building_year',
    { conv_building_year: null },
  ],
  ['In welchem Jahr wurde das Haus gebaut?', 'conv_building_year', { conv_building_year: null }],
  [
    'Ja, das Haus wurde im Jahr 1945 gebaut.',
    'conv_building_year',
    { conv_building_year: '=1945' },
  ],
  [
    'Und wie genau sieht es mit dem jährlichen Stromverbrauch aus?',
    'conv_annual_consumption',
    { conv_annual_consumption: null },
  ],
  ['Das wäre auch ganz gut.', 'conv_annual_consumption', { conv_annual_consumption: null }],
  ['zu wissen', 'conv_annual_consumption', { conv_annual_consumption: null }],
  ['So, ich bin mir da unsicher.', 'conv_annual_consumption', {}],
  ['Ja, ich verstehe, ich verstehe.', 'conv_system_size', { conv_system_size: null }],
  ['Wie viel Kilowatt peak hätten Sie gerne?', 'conv_system_size', { conv_system_size: null }],
  ['Ja 60', 'conv_system_size', { conv_system_size: '60' }],
  ['Wie steil ist das Dach ungefähr?', 'conv_roof_pitch', { conv_roof_pitch: null }],
  ['Keine Ahnung, muss ich nachschauen.', 'conv_roof_pitch', { conv_roof_pitch: '!filled' }],
];
const recent = [];
let fails = 0,
  falseTicks = 0,
  sec = 0;
for (const [text, aq, exp] of turns) {
  const q = items.find((i) => i.id === aq);
  const body = {
    visitId: 'real-' + process.pid,
    segmentText: text,
    startSeconds: (sec += 5),
    checklistItems: items,
    recentSegments: recent.slice(-5),
    activeQuestion: { itemId: q.id, label: q.label, question: q.label },
    stream: true,
  };
  const t0 = Date.now();
  const r = await fetch('http://127.0.0.1:8787/api/voice-live-turn', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const lines = (await r.text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  const early = lines.length > 1 ? lines[0] : null;
  const fin = lines[lines.length - 1];
  for (const p of fin.patches ?? []) {
    const it = items.find((i) => i.id === p.itemId);
    if (it && !p.protectedHumanEdit) {
      it.status = p.nextStatus;
      it.value = [String(p.proposedValue)];
    }
  }
  recent.push({
    timestamp: `00:${String(sec).padStart(2, '0')}`,
    speaker: fin.segment?.speakerLabel ?? 'Gespräch',
    text,
  });
  const fmt = (ps) =>
    (ps ?? [])
      .map((p) => `${p.itemId.replace('conv_', '')}=${p.nextStatus}:${p.proposedValue}`)
      .join(' | ') || '–';
  const res = Object.entries(exp).map(([id, want]) => {
    const ps = [...(early?.patches ?? []), ...(fin.patches ?? [])].filter((p) => p.itemId === id);
    const finP = (fin.patches ?? []).find((p) => p.itemId === id);
    if (want === null) {
      const bad = ps.length > 0;
      if (bad) falseTicks++;
      return bad ? `FALSE-TICK ${id}` : `ok ${id}`;
    }
    if (want === '!filled') {
      const bad = ps.some((p) => p.nextStatus === 'filled');
      if (bad) falseTicks++;
      return bad ? `FALSE-TICK ${id}` : `ok ${id}`;
    }
    const val = String(finP?.proposedValue ?? '').toLowerCase();
    const ok = want.startsWith('=') ? val === want.slice(1).toLowerCase() : val.includes(want);
    if (!ok) fails++;
    return ok ? `ok ${id}` : `MISS ${id} (got ${val || '–'})`;
  });
  console.log(
    `${String(Date.now() - t0).padStart(5)}ms early[${fmt(early?.patches)}] final[${fmt(fin.patches)}] ${res.join(' ')}  « ${text}`,
  );
}
console.log(`\nfalsche Haken: ${falseTicks} · verpasst/falsch: ${fails} · Sätze: ${turns.length}`);

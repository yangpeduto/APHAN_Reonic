import test from 'node:test';
import assert from 'node:assert/strict';
import { inferAnswerType, isSentenceFragment, judgeAnswerFit } from '../../server/answer-type.ts';

const kwh = {
  id: 'conv_annual_consumption',
  label: 'Wie hoch ist der jährliche Stromverbrauch in kWh?',
};
const kwp = { id: 'conv_system_size', label: 'Welche Anlagengröße in kWp ist gewünscht?' };
const birth = { id: 'conv_birth_date', label: 'Wie lautet das Geburtsdatum für den Netzantrag?' };
const year = { id: 'conv_building_year', label: 'In welchem Jahr wurde das Haus gebaut?' };
const battery = { id: 'conv_battery', label: 'Ist ein Batteriespeicher gewünscht?' };

test('question types', () => {
  assert.equal(inferAnswerType(kwh), 'number');
  assert.equal(inferAnswerType(kwp), 'number');
  assert.equal(inferAnswerType(birth), 'date');
  assert.equal(inferAnswerType(year), 'year');
  assert.equal(inferAnswerType(battery), 'yesno');
});

test('the consultant remark "Das wäre auch ganz gut" is never a consumption value', () => {
  assert.equal(judgeAnswerFit(kwh, 'Das wäre auch ganz gut', 'Das wäre auch ganz gut.').ok, false);
});

test('a bare number after a number question is an answer', () => {
  const fit = judgeAnswerFit(kwp, '60 kWp', 'Ja 60');
  assert.deepEqual(fit, { ok: true, value: '60 kWp' });
});

test('only the date is kept from a whole sentence', () => {
  const fit = judgeAnswerFit(
    birth,
    'Ja, mein Geburtsdatum ist der 16.06.2006',
    'Ja, mein Geburtsdatum ist der 16.06.2006.',
  );
  assert.deepEqual(fit, { ok: true, value: '16.06.2006' });
});

test('year needs a year', () => {
  assert.deepEqual(judgeAnswerFit(year, '1945', 'Ja, das Haus wurde im Jahr 1945 gebaut.'), {
    ok: true,
    value: '1945',
  });
  assert.equal(judgeAnswerFit(year, 'Alt', 'Das ist schon alt').ok, false);
});

test('uncertainty is kept as a state, not dropped', () => {
  assert.equal(
    judgeAnswerFit(kwh, 'Unbekannt / unsicher', 'So, ich bin mir da unsicher.').ok,
    true,
  );
});

test('yes or no needs a yes or no', () => {
  assert.equal(
    judgeAnswerFit(battery, 'Ja', 'Batteriespeicher sind auf jeden Fall gewünscht ja').ok,
    true,
  );
  assert.equal(judgeAnswerFit(battery, 'Speicher', 'Wie ist es noch mal').ok, false);
});

test('sentence fragments', () => {
  for (const t of ['zum äh', 'zu wissen', 'Wie ist es noch mal von', 'Aber wir haben ein'])
    assert.equal(isSentenceFragment(t), true, t);
  for (const t of [
    'Ja 60',
    'Nein',
    '16.06.2006',
    'Batteriespeicher sind gewünscht',
    'Das ist Baujahr 1984.',
  ])
    assert.equal(isSentenceFragment(t), false, t);
});

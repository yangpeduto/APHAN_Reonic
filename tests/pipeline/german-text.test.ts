import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanGermanModelText, restoreGermanUmlauts } from '../../server/german-text.ts';

test('german text: transliterated umlauts from the model become real umlauts', () => {
  // Measured 29.11.2026 on /api/analyze (TC-01, TC-03): these exact observations came back.
  assert.equal(
    restoreGermanUmlauts('Aussenansicht Hausfassade und Rasenflaeche'),
    'Außenansicht Hausfassade und Rasenfläche',
  );
  assert.equal(
    restoreGermanUmlauts('Geoeffneter Zaehlerschrank von Hager'),
    'Geöffneter Zählerschrank von Hager',
  );
  assert.equal(
    restoreGermanUmlauts('Kiesbett fuer geplante Waermepumpenaufstellung'),
    'Kiesbett für geplante Wärmepumpenaufstellung',
  );
  assert.equal(
    restoreGermanUmlauts('Nachbargebaeude liegt ueber 5 m entfernt'),
    'Nachbargebäude liegt über 5 m entfernt',
  );
  assert.equal(restoreGermanUmlauts('Grosser Warmwasserspeicher'), 'Großer Warmwasserspeicher');
});

test('german text: correct words with "ue" or "ae" stay untouched', () => {
  const correct = 'Neue Feuerstelle, aktuelle Quelle, Steuerbox, Dachaufbau mit Bauelementen';
  assert.equal(restoreGermanUmlauts(correct), correct);
  assert.equal(restoreGermanUmlauts('Zählerschrank mit Fläche'), 'Zählerschrank mit Fläche');
});

test('german text: no dashes in sentences', () => {
  assert.equal(
    cleanGermanModelText('Zaehlerschrank — Tür offen - Sicherungen sichtbar'),
    'Zählerschrank: Tür offen, Sicherungen sichtbar',
  );
});

test('values: one spelling for a fuse rating', async () => {
  const { normalizeAmpereValue } = await import('../../server/gemini-hooks.ts');
  // F-40 runde 1: photo said "63A", the expected value is "63 A".
  for (const raw of ['63A', '63 A', '63 Ampere', '3x 63A', '3 x 63 A', ' 63a ']) {
    assert.equal(normalizeAmpereValue(raw), '63 A', raw);
  }
  assert.equal(normalizeAmpereValue('35 A'), '35 A');
  // Anything else stays as it is.
  assert.equal(normalizeAmpereValue('Frankfurter Pfanne'), 'Frankfurter Pfanne');
  assert.equal(normalizeAmpereValue('400 V'), '400 V');
});

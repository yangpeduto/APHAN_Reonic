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

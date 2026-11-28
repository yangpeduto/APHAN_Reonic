import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisit, resolveHotWater, mergeProposals, addExamplePhoto, exportVisit } from '../src/domain.ts';

test('a correction needs an explicit choice and rationale', () => {
  assert.throws(() => resolveHotWater(createVisit(), [], 'confirmed'));
  assert.throws(() => resolveHotWater(createVisit(), ['Durchlauferhitzer'], '  '));
});
test('correction retains contradictory source evidence and survives a new proposal', () => {
  const corrected = resolveHotWater(createVisit(), ['Durchlauferhitzer', 'Warmwasserspeicher'], 'Beide Anlagen bestätigt.');
  const result = mergeProposals(corrected.answers, createVisit().answers);
  assert.equal(result[0].humanEdited, true);
  assert.equal(result[0].status, 'filled');
  assert.deepEqual(result[0].evidenceIds, ['tank', 'conversation']);
  assert.deepEqual(result[0].value, ['Durchlauferhitzer', 'Warmwasserspeicher']);
});
test('adding a demo photo does not resolve unrelated human review or duplicate evidence', () => {
  const visit = addExamplePhoto(addExamplePhoto(createVisit()));
  assert.equal(visit.answers[1].status, 'filled');
  assert.deepEqual(visit.answers[1].evidenceIds, ['connection']);
  assert.equal(visit.answers[0].status, 'conflict');
  assert.equal(visit.answers[2].status, 'needs_human');
});
test('export labels illustrative data and excludes file contents', () => {
  const v = createVisit();
  v.media.push({ id:'m', name:'photo.png', type:'image/png', bytes:3, blob:new Blob(['abc']), createdAt:'2026-11-28' });
  const result = exportVisit(v);
  assert.equal(result.mode, 'illustrative-demo');
  assert.equal('blob' in result.media[0], false);
  assert.match(result.notice, /Keine KI-Auswertung/);
});

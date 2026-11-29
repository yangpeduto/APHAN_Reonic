import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVisit,
  resolveHotWater,
  mergeProposals,
  addExamplePhoto,
  exportVisit,
} from '../src/domain.ts';
import { adaptPipelineResultForUi } from '../src/components/ui-brainstorming/studioPipelineBridge.ts';
import tc04Snapshot from '../data/test-cases/TC-04-hot-water-conflict/live-result.json' with { type: 'json' };
import type { SiteVisitPipelineResult } from '../src/pipeline/types.ts';
import './ui-security.test.ts';
import './device-layout.test.ts';

test('a correction needs an explicit choice and rationale', () => {
  assert.throws(() => resolveHotWater(createVisit(), [], 'confirmed'));
  assert.throws(() => resolveHotWater(createVisit(), ['Durchlauferhitzer'], '  '));
});
test('correction retains contradictory source evidence, preserves human value, and surfaces conflicting re-analysis proposals', () => {
  const corrected = resolveHotWater(
    createVisit(),
    ['Durchlauferhitzer', 'Warmwasserspeicher'],
    'Beide Anlagen bestätigt.',
  );
  const result = mergeProposals(corrected.answers, createVisit().answers);
  assert.equal(result[0].humanEdited, true);
  assert.equal(result[0].status, 'conflict');
  assert.deepEqual(result[0].evidenceIds, ['tank', 'conversation']);
  assert.deepEqual(result[0].value, ['Durchlauferhitzer', 'Warmwasserspeicher']);
  assert.deepEqual(result[0].conflictingProposal?.value, [
    'Durchlauferhitzer',
    'Speicher: Nutzung unklar',
  ]);
  assert.match(result[0].note, /Beide Anlagen bestätigt\./);
  assert.match(result[0].note, /Neuer Konflikt aus Re-Analyse/);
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
  v.media.push({
    id: 'm',
    name: 'photo.png',
    type: 'image/png',
    bytes: 3,
    blob: new Blob(['abc']),
    createdAt: '2026-11-28',
  });
  const result = exportVisit(v);
  assert.equal(result.mode, 'illustrative-demo');
  assert.equal('blob' in result.media[0], false);
  assert.match(result.notice, /Keine KI-Auswertung/);
});

test('UI pipeline bridge maps real TC-04 snapshot to UI zones and protects humanEdited fields on re-analysis', () => {
  const firstPass = adaptPipelineResultForUi(tc04Snapshot as unknown as SiteVisitPipelineResult, {
    testCaseId: 'TC-04-hot-water-conflict',
  });
  assert.ok(firstPass.items.length > 0);
  const conflictItem = firstPass.items.find((i) => i.status === 'conflict');
  assert.ok(conflictItem, 'expected hot-water conflict item in TC-04');
  assert.ok(['dach', 'keller', 'wohnraum', 'aussen'].includes(conflictItem.zoneId));

  const humanResolved = firstPass.items.map((item) =>
    item.id === conflictItem.id
      ? {
          ...item,
          status: 'filled' as const,
          value: ['Warmwasserspeicher vor Ort bestätigt'],
          shortValue: 'Warmwasserspeicher vor Ort bestätigt',
          humanEdited: true,
          note: 'Vom Planer geklärt.',
        }
      : item,
  );

  const secondPass = adaptPipelineResultForUi(tc04Snapshot as unknown as SiteVisitPipelineResult, {
    testCaseId: 'TC-04-hot-water-conflict',
    currentItems: humanResolved,
  });
  const afterMerge = secondPass.items.find((i) => i.id === conflictItem.id);
  assert.ok(afterMerge);
  assert.equal(afterMerge.humanEdited, true);
  assert.equal(afterMerge.status, 'conflict');
  assert.deepEqual(afterMerge.value, ['Warmwasserspeicher vor Ort bestätigt']);
  assert.ok(afterMerge.conflictingProposal);
  assert.match(afterMerge.note, /Vom Planer geklärt\./);
  assert.match(afterMerge.note, /Neuer Konflikt aus Re-Analyse/);
});

test('mergeProposals surfaces later conflict from new unknown evidence without overwriting humanEdited value', () => {
  const corrected = resolveHotWater(
    createVisit(),
    ['Warmwasserspeicher'],
    'Vor Ort bestätigt: Speicher aktiv.',
  );

  // 1. New unknown evidence with a differing value -> human value stays protected, status becomes conflict, evidence appended
  const contradictingProposal = corrected.answers.map((a) =>
    a.id === 'hot-water'
      ? {
          ...a,
          value: ['Durchlauferhitzer'],
          status: 'filled' as const,
          evidenceIds: ['tank', 'conversation', 'photo-under-sink-new'],
          note: 'Neues Foto zeigt aktiven Durchlauferhitzer.',
          humanEdited: false,
        }
      : a,
  );
  const mergedDiff = mergeProposals(corrected.answers, contradictingProposal);
  const hwDiff = mergedDiff.find((a) => a.id === 'hot-water')!;
  assert.equal(hwDiff.humanEdited, true);
  assert.deepEqual(hwDiff.value, ['Warmwasserspeicher']);
  assert.equal(hwDiff.status, 'conflict');
  assert.deepEqual(hwDiff.evidenceIds, ['tank', 'conversation', 'photo-under-sink-new']);
  assert.match(hwDiff.note, /Vor Ort bestätigt: Speicher aktiv\./);
  assert.match(hwDiff.note, /Neuer Konflikt aus Re-Analyse/);
  assert.match(hwDiff.note, /photo-under-sink-new/);

  // 2. Re-running with the same now-known evidence is idempotent (no duplicate evidenceIds or notes)
  const mergedAgain = mergeProposals(mergedDiff, contradictingProposal);
  const hwAgain = mergedAgain.find((a) => a.id === 'hot-water')!;
  assert.deepEqual(hwAgain.evidenceIds, ['tank', 'conversation', 'photo-under-sink-new']);
  assert.equal(hwAgain.note, hwDiff.note);

  // 3. New unknown evidence with status === 'conflict' even when primary value matches human value -> surfaces conflict
  const conflictStatusProposal = corrected.answers.map((a) =>
    a.id === 'hot-water'
      ? {
          ...a,
          value: ['Warmwasserspeicher'],
          status: 'conflict' as const,
          evidenceIds: ['tank', 'conversation', 'transcript-followup-2'],
          note: 'Neues Gesprächssegment widerspricht Speicher.',
          humanEdited: false,
        }
      : a,
  );
  const mergedConflictStatus = mergeProposals(corrected.answers, conflictStatusProposal);
  const hwConflictStatus = mergedConflictStatus.find((a) => a.id === 'hot-water')!;
  assert.equal(hwConflictStatus.humanEdited, true);
  assert.deepEqual(hwConflictStatus.value, ['Warmwasserspeicher']);
  assert.equal(hwConflictStatus.status, 'conflict');
  assert.deepEqual(hwConflictStatus.evidenceIds, ['tank', 'conversation', 'transcript-followup-2']);
  assert.match(hwConflictStatus.note, /transcript-followup-2/);

  // 4. New unknown evidence that agrees with the human value does NOT create a false conflict
  const corroboratingProposal = corrected.answers.map((a) =>
    a.id === 'hot-water'
      ? {
          ...a,
          value: ['Warmwasserspeicher'],
          status: 'filled' as const,
          evidenceIds: ['tank', 'conversation', 'photo-boiler-2'],
          note: 'Bestätigt Speicher.',
          humanEdited: false,
        }
      : a,
  );
  const mergedCorroborating = mergeProposals(corrected.answers, corroboratingProposal);
  const hwCorroborating = mergedCorroborating.find((a) => a.id === 'hot-water')!;
  assert.equal(hwCorroborating.status, 'filled');
  assert.deepEqual(hwCorroborating.value, ['Warmwasserspeicher']);
});

test('Aikido retest3 #1: mergeProposals surfaces conflicts even when re-analyzed with the SAME evidenceIds', () => {
  const corrected = resolveHotWater(
    createVisit(),
    ['Warmwasserspeicher'],
    'Vor Ort bestätigt: Speicher aktiv.',
  );

  // 1. Same evidenceIds, different normalized value -> MUST surface conflict while protecting human value
  const sameEvidenceDifferentValue = corrected.answers.map((a) =>
    a.id === 'hot-water'
      ? {
          ...a,
          value: ['Durchlauferhitzer'],
          status: 'filled' as const,
          evidenceIds: ['tank', 'conversation'], // exact same evidenceIds as before!
          note: 'Neues Modell erkennt Durchlauferhitzer auf demselben Beleg.',
          humanEdited: false,
        }
      : a,
  );
  const merged = mergeProposals(corrected.answers, sameEvidenceDifferentValue);
  const hw = merged.find((a) => a.id === 'hot-water')!;
  assert.equal(hw.humanEdited, true);
  assert.deepEqual(hw.value, ['Warmwasserspeicher']);
  assert.equal(hw.status, 'conflict');
  assert.deepEqual(hw.evidenceIds, ['tank', 'conversation']);
  assert.deepEqual(hw.conflictingProposal?.value, ['Durchlauferhitzer']);
  assert.match(hw.note, /Vor Ort bestätigt: Speicher aktiv\./);
  assert.match(hw.note, /Neuer Konflikt aus Re-Analyse/);

  // 2. Repeated re-analysis with identical conflicting proposal is idempotent (no duplicate notes)
  const mergedRepeat = mergeProposals(merged, sameEvidenceDifferentValue);
  assert.equal(mergedRepeat.find((a) => a.id === 'hot-water')!.note, hw.note);

  // 3. Same evidenceIds, same normalized value (only whitespace/case/dash differs), status 'filled' -> stays 'filled'
  const sameValueProposal = corrected.answers.map((a) =>
    a.id === 'hot-water'
      ? {
          ...a,
          value: ['  warmwasserspeicher '],
          status: 'filled' as const,
          evidenceIds: ['tank', 'conversation'],
          note: 'Bestätigt Speicher.',
          humanEdited: false,
        }
      : a,
  );
  const mergedAgreed = mergeProposals(corrected.answers, sameValueProposal);
  const hwAgreed = mergedAgreed.find((a) => a.id === 'hot-water')!;
  assert.equal(hwAgreed.status, 'filled');
  assert.equal(hwAgreed.conflictingProposal, undefined);
  assert.deepEqual(hwAgreed.value, ['Warmwasserspeicher']);
});

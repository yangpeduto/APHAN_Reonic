import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TAG_ROOM,
  computeDetectionTagPlacement,
} from '../src/components/ui-brainstorming/detectionTagPlacement.ts';

test('tag sits above a box that leaves room at the top', () => {
  const p = computeDetectionTagPlacement([300, 100, 700, 400]);
  assert.equal(p.vertical, 'above');
  assert.equal(p.bottom, 700);
  assert.equal(p.horizontal, 'left');
  assert.equal(p.inset, 100);
});

test('tag drops below a box that starts at the top edge', () => {
  const p = computeDetectionTagPlacement([20, 550, 600, 950]);
  assert.equal(p.vertical, 'below');
  assert.equal(p.top, 600);
  assert.equal(p.horizontal, 'right');
  assert.equal(p.inset, 50);
});

test('a box filling the photo height keeps its tag inside the photo, never cut off below', () => {
  // Old placement put the tag at 88 % + 6 px under such a box: on a phone stage a two line
  // tag ran out of the photo and was clipped.
  for (const box of [
    [40, 100, 960, 900],
    [0, 0, 1000, 700],
    [TAG_ROOM - 1, 200, 1000 - TAG_ROOM + 1, 800],
  ] as const) {
    const p = computeDetectionTagPlacement([...box]);
    assert.equal(p.vertical, 'inside', `box ${box.join(',')}`);
    assert.equal(p.top, box[0]);
  }
});

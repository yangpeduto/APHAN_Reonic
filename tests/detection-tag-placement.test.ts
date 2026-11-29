import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TAG_ROOM,
  computeDetectionTagPlacement,
  computeTagStageStyle,
  shortenDetectionTag,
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

test('portrait photo in the 4:3 stage: the tag may use the dark bars beside the photo', () => {
  // F-03 runde 1: 9:16 photo in a 343 x 257 stage is only ~145 px wide. Inside the photo the
  // tag "Hausanschlusskasten Hensel" wrapped into three lines and ran out at the top.
  const stage = { width: 343, height: 257 };
  const photo = { left: 99, top: 0, width: 145, height: 257 };
  const style = computeTagStageStyle([217, 244, 632, 834], photo, stage);
  assert.ok(style.maxWidth >= 200, `room for one line, got ${style.maxWidth}`);
  const anchor = style.right ?? style.left ?? 0;
  assert.ok(stage.width - anchor - 8 >= Math.min(style.maxWidth, stage.width * 0.6) - 0.5);
  // above the box: the box starts 56 px below the stage top
  assert.ok(style.bottom !== undefined && stage.height - style.bottom >= 0);
});

test('a box filling the stage height keeps its tag inside the box top', () => {
  const style = computeTagStageStyle(
    [10, 100, 990, 900],
    { left: 0, top: 0, width: 343, height: 257 },
    { width: 343, height: 257 },
  );
  assert.equal(style.bottom, undefined);
  assert.ok(style.top !== undefined && style.top > 0 && style.top < 30);
});

test('tag text names the part: no single adjective, no filler, no half sentence', () => {
  // F-06 runde 1 showed only "Moderner".
  assert.equal(
    shortenDetectionTag(
      'Moderner, geöffneter Zählerschrank mit digitalem Zähler und Sicherungsreihen.',
    ),
    'Moderner geöffneter Zählerschrank',
  );
  assert.equal(
    shortenDetectionTag('Typenschild der bestehenden Viessmann Vitodens 200 Gastherme.'),
    'Typenschild Viessmann Vitodens 200',
  );
  assert.equal(
    shortenDetectionTag('Hausanschlusskasten mit Aufschrift NH00 3x 63A'),
    'Hausanschlusskasten',
  );
  assert.equal(
    shortenDetectionTag('Vorbereiteter Aufstellort mit Kiesbett an der Hauswand im Außenbereich.'),
    'Vorbereiteter Aufstellort',
  );
});

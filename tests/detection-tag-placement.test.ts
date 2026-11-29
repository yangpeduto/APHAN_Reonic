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

test('two-line or corner tags from runde 2 stay whole inside the round stage', () => {
  const stage = { width: 342, height: 257 };
  const portrait = { left: 99, top: 0, width: 145, height: 257 };
  // F-70: box starts 37 px below the top, tag would need more room above than that.
  const f70 = computeTagStageStyle(
    [146, 240, 876, 730],
    portrait,
    stage,
    'Moderner geöffneter Zählerschrank',
  );
  assert.equal(f70.bottom, undefined, 'no room above: below or inside the box');
  assert.ok((f70.top ?? 0) >= 8);
  // One line: the tag slid towards the middle so its whole text fits.
  const width = 33 + 'Moderner geöffneter Zählerschrank'.length * 6.6;
  assert.ok(stage.width - (f70.left ?? f70.right ?? 0) - 8 >= width - 0.5);

  // F-72: tag above the box near the top edge keeps clear of the 24 px round corner.
  const f72 = computeTagStageStyle(
    [178, 137, 631, 882],
    portrait,
    stage,
    'Hausanschlusskasten Jean Müller',
  );
  assert.ok(f72.bottom !== undefined);
  assert.ok((f72.right ?? f72.left ?? 0) >= 24);
});

test('tag text drops "Foto eines" and articles (runde 2)', () => {
  assert.equal(
    shortenDetectionTag('Foto eines Typenschilds der Buderus Logamax plus GB172'),
    'Typenschild Buderus Logamax plus GB172',
  );
  assert.equal(
    shortenDetectionTag('Typenschild einer Stiebel Eltron Wärmepumpe WPL 15 ACS'),
    'Typenschild Stiebel Eltron Wärmepumpe',
  );
});

test('tag never ends on a joining word (F-11 runde 3)', () => {
  assert.equal(
    shortenDetectionTag('Buderus Heizkessel und Warmwasserspeicher Logalux im Heizungskeller'),
    'Buderus Heizkessel',
  );
});

test('a lone area word gets the part it is about (F-15 runde 3)', () => {
  assert.equal(
    shortenDetectionTag(
      'Außenbereich mit neu gegossenem Betonfundament und Elektroanschlüssen für die Wärmepumpe an der Hauswand.',
    ),
    'Außenbereich mit Betonfundament',
  );
  assert.equal(
    shortenDetectionTag('Heizungsraum mit Buderus Gastherme und Viessmann Warmwasserspeicher.'),
    'Heizungsraum mit Buderus Gastherme',
  );
});

test('a wide tag below the box near the bottom keeps both ends clear of the round corners (F-90)', () => {
  const stage = { width: 342, height: 257 };
  const text = 'Gas-Brennwerttherme Viessmann Vitodens';
  const style = computeTagStageStyle(
    [0, 242, 839, 963],
    { left: 99, top: 0, width: 145, height: 257 },
    stage,
    text,
  );
  const width = Math.min(style.maxWidth, 33 + text.length * 6.6);
  const right = style.right ?? stage.width - (style.left ?? 0) - width;
  const left = stage.width - right - width;
  const top = style.top ?? 0;
  if (top + 24.5 > stage.height - 24) {
    assert.ok(left >= 24 - 0.5 && right >= 24 - 0.5, `left ${left}, right ${right}`);
  }
});

test('tag drops a closing bracket (F-05 runde 4)', () => {
  assert.equal(
    shortenDetectionTag('Zählerschrank (Schraubsicherungen) mit Ferraris-Zähler'),
    'Zählerschrank Schraubsicherungen',
  );
});

test('on-screen tag is always completely inside the stage', async () => {
  const { computeTagScreenPosition, TAG_SCREEN_MARGIN_PX: m } =
    await import('../src/components/ui-brainstorming/detectionTagPlacement.ts');
  const stage = { width: 343, height: 257 };
  const tag = { width: 262, height: 27 };
  const inside = (p: { left: number; top: number }) =>
    p.left >= m &&
    p.top >= m &&
    p.left + tag.width <= stage.width - m &&
    p.top + tag.height <= stage.height - m;
  // Every box position, also zoomed boxes that reach far outside the stage.
  for (let x = -400; x <= 500; x += 45) {
    for (let y = -300; y <= 400; y += 35) {
      for (const [w, h] of [
        [60, 40],
        [200, 150],
        [700, 500],
      ]) {
        const p = computeTagScreenPosition({
          box: { left: x, top: y, right: x + w, bottom: y + h },
          stage,
          tag,
        });
        assert.ok(inside(p), `box ${x},${y} ${w}x${h} -> ${p.left},${p.top}`);
      }
    }
  }
});

test('on-screen tag prefers above, then below, and keeps off the round buttons', async () => {
  const { computeTagScreenPosition } =
    await import('../src/components/ui-brainstorming/detectionTagPlacement.ts');
  const stage = { width: 658, height: 411 };
  const tag = { width: 200, height: 27 };
  const above = computeTagScreenPosition({
    box: { left: 100, top: 150, right: 300, bottom: 300 },
    stage,
    tag,
  });
  assert.equal(above.top, 150 - 6 - 27);
  const below = computeTagScreenPosition({
    box: { left: 100, top: 20, right: 300, bottom: 200 },
    stage,
    tag,
  });
  assert.equal(below.top, 206);
  // Box at the bottom right, where the camera and magnifier buttons sit.
  const avoid = { left: 550, top: 350, right: 646, bottom: 399 };
  const p = computeTagScreenPosition({
    box: { left: 420, top: 10, right: 640, bottom: 340 },
    stage,
    tag,
    avoid,
  });
  const overlaps =
    p.left < avoid.right &&
    p.left + tag.width > avoid.left &&
    p.top < avoid.bottom &&
    p.top + tag.height > avoid.top;
  assert.equal(overlaps, false);
});

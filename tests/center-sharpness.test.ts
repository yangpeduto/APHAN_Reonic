import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCenterBlurry,
  measureCenterSharpness,
  withCenterBlurWarning,
} from '../src/components/ui-brainstorming/centerSharpness.ts';

function picture(width: number, height: number, pixel: (x: number, y: number) => number) {
  const luma = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) luma[y * width + x] = pixel(x, y);
  return luma;
}

const checker = (x: number, y: number) => ((Math.floor(x / 3) + Math.floor(y / 3)) % 2 ? 230 : 25);

test('a sharp subject in the middle passes', () => {
  const luma = picture(320, 240, checker);
  assert.equal(isCenterBlurry(measureCenterSharpness(luma, 320, 240)), false);
});

test('a smeared middle in front of a sharp background is blurry', () => {
  // Sharp edges everywhere except the middle half, which is a soft horizontal gradient.
  const luma = picture(320, 240, (x, y) =>
    x > 64 && x < 256 && y > 48 && y < 192 ? 100 + (x - 64) * 0.4 : checker(x, y),
  );
  const m = measureCenterSharpness(luma, 320, 240);
  assert.equal(isCenterBlurry(m), true);
});

test('a plain wall with one detailed field in the middle is not called blurry', () => {
  const luma = picture(320, 240, (x, y) =>
    x > 133 && x < 186 && y > 100 && y < 140 ? checker(x, y) : 128,
  );
  assert.equal(isCenterBlurry(measureCenterSharpness(luma, 320, 240)), false);
});

test('the warning uses the general blurry code', () => {
  const report = withCenterBlurWarning({
    status: 'good',
    issues: [],
    summary: 'ok',
    guidance: 'ok',
    metrics: { width: 1, height: 1, brightness: 100, sharpness: 500, glareRatio: 0 },
  });
  assert.equal(report.status, 'warn');
  assert.deepEqual(report.issues, ['blurry']);
});

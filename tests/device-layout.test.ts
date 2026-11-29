import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PC_MIN_WIDTH,
  PHONE_MAX_WIDTH,
  detectDeviceViewForViewport,
  isStudioDevtoolsSearch,
  resolveDeviceLayout,
} from '../src/components/ui-brainstorming/useDeviceLayout.ts';

test('responsive breakpoints map <768 to handy, 768..1179 to tablet, >=1180 to pc', () => {
  assert.equal(PHONE_MAX_WIDTH, 768);
  assert.equal(PC_MIN_WIDTH, 1180);

  // Phone viewports (< 768px)
  assert.equal(detectDeviceViewForViewport(320, 568), 'handy');
  assert.equal(detectDeviceViewForViewport(390, 844), 'handy');
  assert.equal(detectDeviceViewForViewport(430, 932), 'handy');
  assert.equal(detectDeviceViewForViewport(767, 1024), 'handy');

  // Landscape touch phone stays in scrollable phone mode instead of fixed-height tablet shell
  assert.equal(detectDeviceViewForViewport(844, 390, true), 'handy');

  // Tablet / compact laptop viewports (768px – 1179px)
  assert.equal(detectDeviceViewForViewport(768, 1024), 'tablet');
  assert.equal(detectDeviceViewForViewport(820, 1180), 'tablet');
  assert.equal(detectDeviceViewForViewport(1024, 768), 'tablet');
  assert.equal(detectDeviceViewForViewport(1179, 820), 'tablet');

  // Full PC / planner viewports (>= 1180px)
  assert.equal(detectDeviceViewForViewport(1180, 820), 'pc');
  assert.equal(detectDeviceViewForViewport(1280, 800), 'pc');
  assert.equal(detectDeviceViewForViewport(1440, 900), 'pc');
  assert.equal(detectDeviceViewForViewport(1200, 1400), 'pc');
});

test('studio/devtools switcher bar stays off by default and activates only for ?studio=1 or ?devtools=1', () => {
  assert.equal(isStudioDevtoolsSearch(''), false);
  assert.equal(isStudioDevtoolsSearch('?ui=light'), false);
  assert.equal(isStudioDevtoolsSearch('?studio=0'), false);
  assert.equal(isStudioDevtoolsSearch('?devtools=false'), false);

  assert.equal(isStudioDevtoolsSearch('?studio=1'), true);
  assert.equal(isStudioDevtoolsSearch('?devtools=1'), true);
  assert.equal(isStudioDevtoolsSearch('?ui=light&studio=true'), true);
  assert.equal(isStudioDevtoolsSearch('?devtools'), true);
});

test('native product mode never enables artificial device frames across handy, tablet, and pc', () => {
  // Handy: full-bleed single column, no tablet layout, no frame
  assert.deepEqual(resolveDeviceLayout('handy', 390, 844, true, null, false), {
    layout: null,
    framed: false,
    orientation: null,
  });

  // Native tablet / compact window (768..1179): always unframed, even on non-touch desktop browser
  assert.deepEqual(resolveDeviceLayout('tablet', 900, 1050, false, 'landscape', false), {
    layout: 'portrait',
    framed: false,
    orientation: 'portrait',
  });
  assert.deepEqual(resolveDeviceLayout('tablet', 1024, 768, true, null, false), {
    layout: 'portrait',
    framed: false,
    orientation: 'landscape',
  });

  // Native PC (>= 1180): two-column side-by-side planner layout, unframed even on tall monitors
  assert.deepEqual(resolveDeviceLayout('pc', 1280, 800, false, null, false), {
    layout: 'landscape',
    framed: false,
    orientation: 'landscape',
  });
  assert.deepEqual(resolveDeviceLayout('pc', 1220, 1400, false, null, false), {
    layout: 'landscape',
    framed: false,
    orientation: 'landscape',
  });
});

test('studio mode preserves framed desktop tablet preview and manual orientation override', () => {
  assert.deepEqual(resolveDeviceLayout('tablet', 1440, 960, false, 'portrait', true), {
    layout: 'portrait',
    framed: true,
    orientation: 'portrait',
  });
  assert.deepEqual(resolveDeviceLayout('tablet', 1440, 960, false, 'landscape', true), {
    layout: 'portrait',
    framed: true,
    orientation: 'landscape',
  });
  // Touch tablet never shows a fake bezel even if ?studio=1 is in the URL
  assert.equal(resolveDeviceLayout('tablet', 1366, 1024, true, null, true).framed, false);
});

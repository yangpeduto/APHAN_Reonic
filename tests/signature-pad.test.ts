import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrainstormChecklistItem } from '../src/components/ui-brainstorming/brainstormingData.ts';
import {
  HAND_SIGNATURE_VALUE,
  applyHandSignature,
  countHumanStrokes,
  isHandSignedItem,
  isHumanStroke,
} from '../src/components/ui-brainstorming/signaturePadLogic.ts';

const PNG = `data:image/png;base64,${'iVBORw0KGgo'.repeat(12)}`;
const NOW = new Date(2026, 10, 29, 14, 35, 0);

function makeSignatureItem(
  overrides: Partial<BrainstormChecklistItem> = {},
): BrainstormChecklistItem {
  return {
    id: 'visit_signature',
    zoneId: 'allgemein',
    scopes: ['solar', 'heatpump'],
    itemType: 'Signature',
    label: 'Unterschrift Begehungsprotokoll',
    shortValue: 'Unterschrift manuell erforderlich',
    value: [],
    status: 'needs_human',
    evidenceIds: [],
    note: 'Unterschriften bleiben grundsätzlich leer und müssen vor Ort manuell geleistet werden.',
    humanEdited: false,
    ...overrides,
  };
}

test('signature guardrail: a tap or an empty pad never counts as a human stroke', () => {
  assert.equal(isHumanStroke([], 300, 120), false);
  assert.equal(isHumanStroke([{ x: 0.5, y: 0.5 }], 300, 120), false);
  // 1.5 px of jitter is a tap, not a stroke.
  assert.equal(
    isHumanStroke(
      [
        { x: 0.5, y: 0.5 },
        { x: 0.505, y: 0.5 },
      ],
      300,
      120,
    ),
    false,
  );
  assert.equal(
    isHumanStroke(
      [
        { x: 0.1, y: 0.5 },
        { x: 0.4, y: 0.6 },
      ],
      300,
      120,
    ),
    true,
  );
  assert.equal(
    countHumanStrokes(
      [
        [{ x: 0.5, y: 0.5 }],
        [
          { x: 0.1, y: 0.5 },
          { x: 0.4, y: 0.6 },
        ],
      ],
      300,
      120,
    ),
    1,
  );
});

test('signature guardrail: nothing is saved without a human stroke or a real PNG proof', () => {
  const item = makeSignatureItem();
  assert.equal(applyHandSignature(item, { dataUrl: PNG, humanStrokeCount: 0, now: NOW }), null);
  assert.equal(applyHandSignature(item, { dataUrl: '', humanStrokeCount: 1, now: NOW }), null);
  assert.equal(
    applyHandSignature(item, { dataUrl: 'Max Mustermann', humanStrokeCount: 1, now: NOW }),
    null,
  );
  assert.equal(
    applyHandSignature(item, { dataUrl: 'data:image/svg+xml;base64,AAAA', humanStrokeCount: 3 }),
    null,
  );
  assert.equal(isHandSignedItem(item), false);

  // A pipeline item that claims "filled" without a drawn proof is still not a hand signature.
  assert.equal(
    isHandSignedItem(makeSignatureItem({ status: 'filled', value: ['Unterschrieben'] })),
    false,
  );
});

test('signature guardrail: only signature items can be hand-signed', () => {
  const textField = makeSignatureItem({
    id: 'heat-distribution',
    itemType: 'Freetext',
    label: 'Wärmeverteilung',
  });
  assert.equal(applyHandSignature(textField, { dataUrl: PNG, humanStrokeCount: 2 }), null);
});

test('signature: a human signature is stored as filled, humanEdited proof with time', () => {
  const signed = applyHandSignature(makeSignatureItem(), {
    dataUrl: PNG,
    humanStrokeCount: 2,
    now: NOW,
  });
  assert.ok(signed);
  assert.equal(signed.status, 'filled');
  assert.equal(signed.humanEdited, true);
  assert.deepEqual(signed.value, [HAND_SIGNATURE_VALUE]);
  assert.equal(signed.shortValue, 'Eigenhändig unterschrieben · 14:35 Uhr');
  assert.match(signed.note, /14:35 Uhr/);
  assert.equal(signed.signatureDataUrl, PNG);
  assert.equal(signed.signedAt, NOW.toISOString());
  assert.equal(isHandSignedItem(signed), true);
});

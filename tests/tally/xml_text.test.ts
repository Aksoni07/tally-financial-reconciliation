import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCharRefs } from '../../src/tally/xml_text';

test('decodeCharRefs: decimal and hex references become characters', () => {
  assert.equal(decodeCharRefs('Rent &#13;&#10;'), 'Rent \r\n');
  assert.equal(decodeCharRefs('A&#x41;&#66;'), 'AAB');
  assert.equal(decodeCharRefs('Rent &#13;&#10;').trim(), 'Rent');
});

test('decodeCharRefs: control characters other than tab/LF/CR are dropped', () => {
  assert.equal(decodeCharRefs('A&#4;B&#0;C'), 'ABC');
  assert.equal(decodeCharRefs('A&#9;B'), 'A\tB');
});

test('decodeCharRefs: out-of-range references are dropped, plain text untouched', () => {
  assert.equal(decodeCharRefs('X&#99999999;Y'), 'XY');
  assert.equal(decodeCharRefs('no references here'), 'no references here');
});

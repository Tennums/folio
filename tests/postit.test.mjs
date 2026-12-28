// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinMarks, printOf, sameMarks } from '../js/notes.js';
import { changed, fit, newNote, wrap } from '../js/postit.js';

const wide = (s) => s.length; // (every letter as wide as the next)
const seen = (l) => l.map(printOf);
const copy = (x) => JSON.parse(JSON.stringify(x));
const stroke = { tool: 'pen', pts: [0.1, 0.1, 0.2, 0.1], w: 0.002, wf: [1, 1] };

test('a post-it changed on two devices is still one: the last change stays, on both alike', () => {
  const was = newNote({ u: 0.5, v: 0.5, c: 'yellow' });
  const here = changed(was, { text: 'here' });
  const there = { ...changed(was, { text: 'there' }), at: here.at + 5 };
  for (const [a, b] of [[here, there], [there, here]]) {
    const both = joinMarks([stroke, copy(a)], seen([stroke, was]), [stroke, b]);
    assert.equal(both.length, 2);
    assert.ok(sameMarks(both, [stroke, there]));
  }
});

test('one taken off goes everywhere, unless it was written on meanwhile', () => {
  const was = newNote({ u: 0.5, v: 0.5, c: 'yellow' });
  const now = changed(was, { text: 'more' });
  assert.deepEqual(joinMarks([was], seen([was]), []), []);
  assert.deepEqual(joinMarks([now], seen([was]), []), [now]);
  assert.deepEqual(joinMarks([], seen([was]), [now]), [now]);
});

test('a changed one is later than what it was, and the same after a trip to the server', () => {
  const was = { ...newNote({ u: 0.123456, v: 0.5, c: 'blue', on: [[0.1, 0.2, 0.3, 0.4]], t: 'words' }), at: Date.now() + 1e6 };
  const now = changed(was, { see: true });
  assert.ok(now.at > was.at);
  assert.equal(now.id, was.id);
  assert.equal(printOf(copy(now)), printOf(now));
  assert.ok(!('see' in changed(now, { see: false })));
});

test('the text is broken into lines, long words too, and cut short only at the smallest size', () => {
  assert.deepEqual(wrap('een twee drie\n\nvier', 8, wide), ['een twee', 'drie', '', 'vier']);
  assert.deepEqual(wrap('abcdefghij k', 4, wide), ['abcd', 'efgh', 'ij k']);
  const measure = (size) => (s) => s.length * size * 0.5;
  assert.equal(fit('kort', 100, 100, { big: 10, small: 5, measure }).size, 10);
  const long = fit('woord '.repeat(400), 100, 100, { big: 10, small: 5, measure });
  assert.equal(long.size, 5);
  assert.ok(long.lines.at(-1).endsWith('…'));
  assert.ok(long.lines.length * 5 * 1.24 <= 100);
});

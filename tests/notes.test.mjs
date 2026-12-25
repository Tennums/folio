// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { flagsOn, joinFlags, joinMarks, joinPlace, keyOf, placeIn, printOf, rescale, sameMarks, samePlace, setFlags, setPlace } from '../js/notes.js';
import { Notes } from '../server/notes.mjs';

const made = [];
const folder = async () => {
  const d = await mkdtemp(join(tmpdir(), 'folio-'));
  made.push(d);
  return d;
};
after(() => Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))));

const stroke = (n) => ({ tool: 'pen', pts: [0.1, 0.1 * n, 0.2, 0.1 * n], w: 0.002, c: [1, 2, 3], a: 1, tip: 'round', wf: [1, 1] });
const [a, b, c, d] = [1, 2, 3, 4].map(stroke);
const seen = (l) => l.map(printOf);
const copy = (x) => JSON.parse(JSON.stringify(x));

test('marks of two devices on one page: all stay, and what was erased goes', () => {
  assert.deepEqual(joinMarks([a, b], null, [c]), [a, b, c]); // (never met before)
  assert.deepEqual(joinMarks([a, c], seen([a, b]), [a, b, d]), [a, c, d]); // b erased there, d written here
  assert.deepEqual(joinMarks([a, b, c], seen([a, b]), [b]), [b, c]); // a erased here, c written there
  assert.deepEqual(joinMarks([], seen([a]), [a]), []);
  assert.deepEqual(joinMarks([a, b], seen([a, b]), []), []);
});

test('a stroke is the same after a trip to the server, and mine stays the object it is', () => {
  assert.equal(printOf(copy(a)), printOf(a));
  assert.equal(joinMarks([copy(a), b], seen([a]), [a])[0], a);
  assert.ok(sameMarks([a, b], [copy(b), copy(a)]));
  assert.ok(!sameMarks([a, b], [a]));
});

test('flags: added, taken off and renamed on either side', () => {
  assert.deepEqual(joinFlags({ 4: '', 8: 'x' }, { 4: '', 6: '' }, { 4: 'mine', 6: '', 10: '' }), { 4: 'mine', 8: 'x', 10: '' });
  assert.deepEqual(joinFlags({ 4: '', 6: '' }, { 4: '', 6: '' }, { 6: '' }), { 6: '' });
  assert.deepEqual(joinFlags({ 4: 'name' }, null, { 4: '' }), { 4: 'name' });
  assert.deepEqual(joinFlags({ 4: 'name' }, { 4: 'name' }, { 4: '' }), { 4: '' });
});

test('places and flags hold where a book’s pages lie on other leaves', () => {
  for (const from of [1, 2, 3]) {
    const m = { pages: 300, from, spread: 40, openedAt: 5, bookmarks: [12, 40], flagNames: { 12: 'twelve' } };
    for (const to of [1, 2, 3]) {
      const other = { pages: 300, from: to };
      setPlace(other, placeIn(m));
      setFlags(other, flagsOn(m));
      assert.ok(samePlace(placeIn(other), placeIn(m)), `${from} → ${to}`);
      assert.deepEqual(flagsOn(other), flagsOn(m));
    }
  }
  // one page at a time: exactly that page
  const solo = { pages: 300, from: 3, spread: 10, side: 1, openedAt: 5 };
  assert.equal(placeIn(solo).page, 23);
  const other = { pages: 300, from: 2 };
  setPlace(other, placeIn(solo));
  assert.equal(2 * other.spread + other.from - 1 + other.side, 23);
});

test('your place: the last one counts, not the one of a book only opened', () => {
  const at = (page, t) => ({ page, at: t });
  assert.equal(joinPlace(at(200, 10), at(50, 1), at(50, 99), true).page, 200); // opened here later, but not read on
  assert.equal(joinPlace(at(200, 10), at(50, 1), at(60, 9), true).page, 200);
  assert.equal(joinPlace(at(200, 10), at(50, 1), at(60, 11), true).page, 60);
  assert.equal(joinPlace(at(200, 10), at(200, 10), at(180, 9), false).page, 180); // (its clock is slow)
  assert.equal(joinPlace(at(200, 10), null, at(0, 99), true).page, 200);
  assert.equal(joinPlace(null, null, at(0, 99), false), null);
});

test('an e-book goes by its file and how it is set', () => {
  assert.equal(keyOf({ fingerprint: 'x:1' }), 'x:1');
  assert.equal(keyOf({ fingerprint: 'x:1', epub: 1 }), null);
  assert.equal(keyOf({ fingerprint: 'x:1', epub: 1, set: '9-z' }), 'x:1~9-z');
  const m = { spread: 50, pages: 200 };
  rescale(m, 200, 300);
  assert.equal(m.spread, 75);
});

test('the server: only what was made from the latest is taken', async () => {
  const n = new Notes(await folder());
  const { lib } = n.since('', 0);
  const it = (base, v, item = 'p1') => ({ book: 'x', item, base, v });
  assert.equal(n.take({ lib, items: [it(0, [a]), it(0, { 4: '' }, 'flags')] }).items[1].rev, 2);
  assert.deepEqual(n.take({ lib, items: [it(0, [b])] }).items[0], { book: 'x', item: 'p1', rev: 1, v: copy([a]), clash: true });
  assert.equal(n.take({ lib, items: [it(1, null)] }).items[0].rev, 3);
  assert.deepEqual(n.since(lib, 2), { lib, rev: 3, items: [{ book: 'x', item: 'p1', rev: 3, v: null }], more: false });
  assert.deepEqual(n.since(lib, 3).items, []);
  assert.throws(() => n.take({ lib: 'other', items: [] }), { status: 409 });
  assert.throws(() => n.take({ lib, items: [{ book: 'x' }] }), { status: 400 });
  // a device that saw more than there is: an older copy was put back
  const again = n.since(lib, 9);
  assert.notEqual(again.lib, lib);
  assert.equal(again.items.length, 2);
  n.close();
});

test('the server: a long list comes in parts, and all is there after a restart', async () => {
  const dir = await folder();
  let n = new Notes(dir);
  const { lib } = n.since('', 0);
  const big = 'x'.repeat(1.5e6);
  for (let i = 0; i < 5; i++) n.take({ lib, items: [{ book: 'b', item: `p${i}`, base: 0, v: [big] }] });
  n.close();
  n = new Notes(dir);
  let rev = 0;
  let got = 0;
  let parts = 0;
  for (let more = true; more; parts++) {
    const r = n.since(lib, rev);
    assert.equal(r.lib, lib);
    ({ rev, more } = r);
    got += r.items.length;
  }
  assert.deepEqual([got, parts > 1, rev], [5, true, 5]);
  n.close();
});

test('over the wire: nothing from another site, and only PDFs', async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [new URL('../server/index.mjs', import.meta.url).pathname], { env: { ...process.env, PORT: port, NOTES_DIR: await folder(), BOOKS_DIR: '', ZOTERO_API_KEY: '' }, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(server.stdout, 'data');
    const call = (path, opts) => fetch(`http://127.0.0.1:${port}/sync/${path}`, opts);
    const { lib } = await (await call('changes')).json();
    const post = (headers) => call('changes', { method: 'POST', headers, body: JSON.stringify({ lib, items: [{ book: 'x', item: 'p1', base: 0, v: [] }] }) });
    assert.equal((await post({ 'Content-Type': 'text/plain' })).status, 403);
    assert.equal((await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post({ 'Content-Type': 'application/json' })).status, 200);
    const put = (body) => call('pdf?key=x~1', { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body });
    assert.equal((await put('<html>')).status, 400);
    assert.equal((await call('pdf?key=x~1')).status, 404);
    assert.equal((await put('%PDF-1.4 …')).status, 200);
    assert.equal(await (await call('pdf?key=x~1')).text(), '%PDF-1.4 …');
    assert.equal((await call('changes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  } finally {
    server.kill();
  }
});

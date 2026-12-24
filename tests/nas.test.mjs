// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { compareNas, nasNames, placeNas } from '../js/nas.js';
import { blurbOf, readOpf } from '../js/epub.js';
import { Books, walk } from '../server/books.mjs';

// (in the browser the page's import map says where three.js is)
registerHooks({ resolve: (name, context, next) => next(name === 'three' ? new URL('../vendor/three/three.module.min.js', import.meta.url).href : name, context) });
const { onPlanks, sortBooks } = await import('../js/arrange.js');

const book = (id, dir = [], more = {}) => ({ id, dir, file: `${id}.pdf`, title: id, author: '', pages: 100, aspect: 1.4, pageW: 400, pageH: 560, size: 1000, print: `p-${id}`, ...more });
const here = (id, more = {}) => ({ id: `here-${id}`, title: id, author: '', fingerprint: `p-${id}`, away: true, nas: { id, title: id, author: '' }, ...more });
const lib = (books, more = {}) => ({ complete: true, shut: 0, books, ...more });
const placed = (books) => [...placeNas(books).values()].map((p) => [p.shelf, p.section]);

/** The smallest PDF with a title in it. */
function pdf(title) {
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] >>', `<< /Title (${title}) /Author (Jan Peeters) >>`];
  let s = '%PDF-1.4\n';
  const at = parts.map((p, i) => {
    const from = s.length;
    s += `${i + 1} 0 obj\n${p}\nendobj\n`;
    return from;
  });
  const xref = s.length;
  s += `xref\n0 5\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return s;
}
const made = [];
async function folder(files) {
  const root = await mkdtemp(join(tmpdir(), 'folio-'));
  made.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}
after(() => Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))));

test('folders become shelves, what is under them sections', () => {
  assert.deepEqual(placed([book('a', ['Law', 'Civil', 'Old']), book('b', ['Novels']), book('c')]), [['Law', 'Civil / Old'], ['Novels', null], ['Books', null]]);
  assert.deepEqual(placed([book('a', ['Library', 'Law']), book('b', ['Library', 'Novels', 'Dutch'])]), [['Law', null], ['Novels', 'Dutch']]);
  assert.deepEqual(placed([book('a', ['Law']), book('b', ['Law'])]), [['Law', null], ['Law', null]]);
});

test('a folder for every writer: together by letter', () => {
  const many = Array.from({ length: 30 }, (_, i) => book(`b${i}`, [`${String.fromCharCode(65 + (i % 26))}. Writer ${i}`]));
  many.push(book('v', ['Jules Verne'], { sort: 'Verne, Jules' }), book('e', ['Élise']), book('n', ['1984']));
  const got = placed(many);
  assert.deepEqual(got[0], ['A', 'A. Writer 0']);
  assert.deepEqual(got.slice(-3), [['V', 'Jules Verne'], ['E', 'Élise'], ['#', '1984']]);
});

test('what is new, what has moved, what is gone', () => {
  const metas = [here('stays'), here('moves'), here('goes'), here('read', { openedAt: 5 }), { id: 'own', title: 'x', fingerprint: 'p-own' }];
  const d = compareNas(metas, lib([book('stays'), book('moved', ['There'], { print: 'p-moves' }), book('own', ['Law']), book('new'), book('twice', [], { print: 'p-new' }), book('removed')]), ['removed']);
  assert.deepEqual(d.fresh.map((b) => b.id), ['new']);
  assert.deepEqual(d.placed.map((p) => [p.meta.id, p.book.id]), [['here-moves', 'moved'], ['own', 'own']]);
  assert.deepEqual(d.lost.map((m) => m.id), ['here-goes']);
  assert.equal(metas[1].nas.id, 'moved');
  assert.equal(metas[4].away, undefined);
});

test('another file under the same name', () => {
  const metas = [here('a'), here('b', { away: undefined, openedAt: 5 })];
  const d = compareNas(metas, lib([book('a', [], { print: 'x', pages: 7 }), book('b', [], { print: 'y', pages: 7 })]));
  assert.deepEqual([d.changed.map((m) => m.id), metas[0].pages, metas[1].pages], [['here-a'], 7, undefined]);
});

test('nothing is lost while the folder can’t be trusted', () => {
  for (const l of [lib([]), lib([book('a')], { complete: false }), lib([book('a')], { shut: 1 })]) assert.equal(compareNas([here('goes')], l).lost.length, 0);
});

test('names follow the folder, unless you changed them', () => {
  const m = here('old');
  assert.equal(nasNames(m, book('old', [], { title: 'New', author: 'A' })), true);
  assert.deepEqual([m.title, m.author], ['New', 'A']);
  m.title = 'Mine';
  assert.equal(nasNames(m, book('old', [], { title: 'Newer', author: 'A' })), false);
  assert.equal(m.title, 'Mine');
});

test('rows on planks', () => {
  const metas = Array.from({ length: 25 }, (_, i) => ({ id: i }));
  const L = { mode: 'case', rows: [{ key: 'r', label: '', metas, sections: [{ label: 'A', from: 0, to: 12 }, { label: 'B', from: 12, to: 25 }] }, { key: 's', label: 'Empty', metas: [], sections: null }] };
  const { rows } = onPlanks(L, () => 1, { wide: 10, gap: 1 });
  assert.deepEqual(rows.map((r) => [r.key, r.metas.length, r.unit]), [['r', 10, 0], ['r/1', 9, 0], ['r/2', 6, 0], ['s', 0, 1]]);
  assert.deepEqual(rows.flatMap((r) => r.metas), metas);
  assert.deepEqual(rows[1].sections, [{ label: 'A', from: 0, to: 2, on: true }, { label: 'B', from: 2, to: 9, on: false }]);
  assert.equal(rows[1].label, 'A – B');
});

test('what Calibre wrote', () => {
  const opf = '<dc:title>Reis &amp; terug</dc:title><dc:creator opf:role="trl" opf:file-as="X">X</dc:creator><dc:creator opf:file-as="Verne, Jules" opf:role="aut">Jules Verne</dc:creator>';
  assert.deepEqual(readOpf(opf), { title: 'Reis & terug', author: 'Jules Verne', sort: 'Verne, Jules' });
  assert.deepEqual(readOpf('<dc:title>T</dc:title><dc:creator>Unknown</dc:creator>'), { title: 'T', author: '', sort: '' });
});

test('through the folder: what a NAS leaves lying about is passed over', async () => {
  const root = await folder({ 'Law/a.PDF': '', 'Law/@eaDir/a.pdf/thumb.pdf': '', '#recycle/b.pdf': '', '.hidden/c.pdf': '', '._a.pdf': '', 'd.epub': '', 'e.mobi': '', 'e.pdf': '', 'e.epub': '', 'f.mobi': '', 'f.AZW3': '', 'g.mobi': '', 'g.epub': '', 'h.azw': '', 'k.djvu': '', 'notes.txt': '', 'Verne/Reis (12)/r.pdf': '', 'Verne/Reis (12)/metadata.opf': '' });
  await symlink(root, join(root, 'round'));
  const w = await walk(root);
  assert.deepEqual(w.files.map((f) => [f.name, f.dir]).sort(), [['a.PDF', ['Law']], ['d.epub', []], ['e.pdf', []], ['f.AZW3', []], ['g.epub', []], ['h.azw', []], ['r.pdf', ['Verne']]]);
  assert.equal(w.others, 1);
});

test('looked into once; a broken one doesn’t stop the others', async () => {
  const root = await folder({ 'Law/one.pdf': pdf('Eerste boek'), 'bad.pdf': 'not a pdf', 'empty.pdf': '' });
  const cache = await folder({});
  const a = new Books({ dir: root, cache });
  await a.refresh();
  const got = a.library();
  assert.deepEqual(got.books.map((b) => [b.title, b.author, b.pages, b.dir]), [['Eerste boek', 'Jan Peeters', 1, ['Law']]]);
  assert.deepEqual([got.complete, got.left, got.unread, got.error], [true, 0, 2, null]);

  const b = new Books({ dir: root, cache });
  const known = await b.recall();
  known.get('Law/one.pdf').about.title = 'From the cache';
  b.known = known;
  await b.refresh();
  assert.equal(b.library().books[0].title, 'From the cache');

  await writeFile(join(root, 'bad.pdf'), pdf('Hersteld'));
  await writeFile(join(root, 'new.pdf'), pdf('Nieuw'));
  await rm(join(root, 'Law/one.pdf'));
  b.library(); // (not due yet)
  assert.equal(b.busy, null);
  b.again();
  b.again(); // (while it is busy: once more after that)
  while (b.busy) await b.busy;
  assert.deepEqual(b.library().books.map((x) => x.title).sort(), ['Hersteld', 'Nieuw']);

  const none = new Books({ dir: join(root, 'nowhere') });
  await none.refresh();
  assert.match(none.library().error, /not there/);
  assert.equal(none.library().complete, false);
});

test('over HTTP: the list, a book, a part of it, and nothing outside the folder', async () => {
  const content = pdf('Boek');
  const root = await folder({ 'Law/een.pdf': content });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [new URL('../server/index.mjs', import.meta.url).pathname], { env: { ...process.env, PORT: port, BOOKS_DIR: root, CACHE_DIR: '', ZOTERO_API_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(server.stdout, 'data');
    const get = (path, headers) => fetch(`http://127.0.0.1:${port}/${path}`, { headers });
    let list;
    for (let i = 0; i < 100 && !list?.complete; i++) {
      list = await (await get('nas/library')).json();
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(list.books.length, 1);
    assert.equal((await get(`nas/library?have=${list.version}`)).status, 204);
    assert.equal((await get('nas/refresh')).status, 405);
    assert.equal((await fetch(`http://127.0.0.1:${port}/nas/library`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`http://127.0.0.1:${port}/nas/refresh`, { method: 'POST' })).status, 202);
    const url = `nas/file/${list.books[0].id}`;
    assert.equal(await (await get(url)).text(), content);
    const part = await get(url, { range: 'bytes=5-9' });
    assert.deepEqual([part.status, await part.text(), part.headers.get('content-range')], [206, content.slice(5, 10), `bytes 5-9/${content.length}`]);
    assert.equal(await (await get(url, { range: 'bytes=-6' })).text(), content.slice(-6));
    assert.equal((await get(url, { range: 'bytes=999999-' })).status, 416);
    for (const bad of ['nas/file/0000000000000000', 'nas/file/..%2F..%2Fetc%2Fpasswd', 'nas/file/']) assert.equal((await get(bad)).status, 404, bad);
  } finally {
    server.kill();
  }
});

test('a series and what a book is about, as Calibre has them', () => {
  const opf = `<dc:title>Twee</dc:title><dc:creator>A</dc:creator><dc:description>&lt;div&gt;&lt;p&gt;Eerste &amp;amp; &lt;i&gt;laatste&lt;/i&gt;.&lt;/p&gt;&lt;p&gt;Einde&amp;nbsp;&amp;mdash; echt&lt;/p&gt;&lt;/div&gt;</dc:description>
    <meta name="calibre:series" content="Reis &amp; terug"/><meta name="calibre:series_index" content="2.5"/>`;
  const b = readOpf(opf);
  assert.deepEqual(b.series, { name: 'Reis & terug', index: 2.5 });
  assert.equal(b.blurb, 'Eerste & laatste.\nEinde — echt');
  assert.deepEqual(readOpf('<dc:title>T</dc:title><meta property="belongs-to-collection" id="c">Set</meta><meta refines="#c" property="group-position">3</meta>').series, { name: 'Set', index: 3 });
  assert.equal(blurbOf('gewoon tekst<br/>en meer'), 'gewoon tekst\nen meer');
  assert.ok(blurbOf(`<p>${'woord '.repeat(9000)}</p>`).length <= 6001);
  assert.equal(blurbOf('<p> </p>'), '');
});

test('a series stands together, in its own order', () => {
  const m = (title, author, addedAt, name, index) => ({ id: title, title, author, addedAt, ...(name && { series: { name, index } }) });
  const list = [m('Zilver', 'B', 9, 'Reeks', 1), m('Appel', 'B', 1, 'Reeks', 3), m('Maan', 'B', 5, 'Reeks', 2), m('Boom', 'A', 4), m('Los', 'B', 6), m('Extra', 'B', 2, 'Reeks', null)];
  const ids = (...a) => sortBooks(list, ...a).map((x) => x.title);
  assert.deepEqual(ids('title'), ['Zilver', 'Maan', 'Appel', 'Extra', 'Boom', 'Los']);
  assert.deepEqual(ids('title', true), ['Zilver', 'Maan', 'Appel', 'Extra', 'Los', 'Boom']);
  assert.deepEqual(ids('author'), ['Boom', 'Zilver', 'Maan', 'Appel', 'Extra', 'Los']);
  assert.deepEqual(new Set(ids('size')), new Set(list.map((x) => x.title)));
  assert.equal(list[0].title, 'Zilver');
});

test('a series or a text that changes in the folder', () => {
  const s = { name: 'R', index: 1 };
  const metas = [here('a'), here('b', { series: s, blurb: 'oud', nas: { id: 'b', title: 'b', author: '', series: true, said: '1', read: '1' } }), here('c', { series: s })];
  const l = lib([book('a', [], { series: s, said: '7' }), book('b'), book('c')]);
  const d = compareNas(metas, l);
  assert.deepEqual(d.series.map((x) => x.title), ['a', 'b']);
  assert.deepEqual(d.touched.map((x) => x.title), ['a', 'b']);
  assert.deepEqual([metas[0].series, metas[0].nas.said, metas[1].series, metas[1].blurb, metas[2].series], [s, '7', undefined, undefined, s]);
  assert.equal(compareNas(metas, l).touched.length, 0);
});

test('the folder says what a book is about', async () => {
  const opf = (n, text) => `<package><metadata><dc:title>Deel ${n}</dc:title><dc:creator>Jan</dc:creator><dc:description>${text}</dc:description><meta name="calibre:series" content="Reeks"/><meta name="calibre:series_index" content="${n}"/></metadata></package>`;
  const root = await folder({ 'Jan/Deel 1 (1)/a.pdf': pdf('x'), 'Jan/Deel 1 (1)/metadata.opf': opf(1, 'Waarover'), 'los.pdf': pdf('Los') });
  const books = new Books({ dir: root });
  const read = async () => {
    await books.refresh();
    return books.library().books;
  };
  const one = (await read()).find((b) => b.title === 'Deel 1');
  assert.deepEqual(one.series, { name: 'Reeks', index: 1 });
  assert.deepEqual(books.about(one.id), { blurb: 'Waarover' });
  assert.equal((await read()).find((b) => b.title === 'Los').said, undefined);
  assert.throws(() => books.about('0'.repeat(16)), /No such book/);
  await writeFile(join(root, 'Jan/Deel 1 (1)/metadata.opf'), opf(4, 'Anders'));
  const two = (await read()).find((b) => b.id === one.id);
  assert.equal(two.series.index, 4);
  assert.notEqual(two.said, one.said);
});

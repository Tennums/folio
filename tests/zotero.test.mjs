// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { collectionTree, placeBooks, reference, takeNames, takeSource, zoteroLink } from '../js/zotero.js';
import { Zotero, digest, peopleOf, sourceOf, titleOf } from '../server/zotero.mjs';

// (in the browser the page's import map says where three.js is)
registerHooks({ resolve: (name, context, next) => next(name === 'three' ? new URL('../vendor/three/three.module.min.js', import.meta.url).href : name, context) });
const { authorName, layout } = await import('../js/arrange.js');

const pdf = (key, more = {}) => ({ key, itemType: 'attachment', contentType: 'application/pdf', linkMode: 'imported_file', filename: `${key}.pdf`, title: 'Full Text PDF', dateAdded: '2024-01-01T00:00:00Z', ...more });
const by = (creatorType, lastName, firstName) => ({ creatorType, lastName, firstName });

test('titles: markup taken out, other names for a title', () => {
  assert.equal(titleOf({ title: 'On <i>De  rerum</i> natura, H<sub>2</sub>O and a < b' }), 'On De rerum natura, H2O and a < b');
  assert.equal(titleOf({ caseName: 'Marckx t. België' }), 'Marckx t. België');
  assert.equal(titleOf({ nameOfAct: 'Burgerlijk Wetboek' }), 'Burgerlijk Wetboek');
});

test('who made it', () => {
  assert.deepEqual(peopleOf({ creators: [by('editor', 'Red', 'R.'), by('author', 'Van den Broeck', 'Jan')] }), [{ family: 'Van den Broeck', given: 'Jan' }]);
  assert.deepEqual(peopleOf({ creators: [by('translator', 'T', 'T.'), by('editor', 'Red', 'R.')] }), [{ family: 'Red', given: 'R.' }]);
  assert.deepEqual(peopleOf({ creators: [by('producer', 'P', 'P.'), by('director', 'Akerman', 'Chantal')] }), [{ family: 'Akerman', given: 'Chantal' }]);
  assert.deepEqual(peopleOf({ creators: [{ creatorType: 'author', name: 'Food and Agriculture Organization' }] }), [{ family: 'Food and Agriculture Organization', given: '' }]);
  assert.deepEqual(peopleOf({}), []);
});

test('which PDFs, and what they are called', () => {
  const d = digest(
    [
      { key: 'ITEM0001', itemType: 'book', title: 'A', creators: [], collections: ['C1'] },
      pdf('PDF00002', { parentItem: 'ITEM0001', title: 'Appendix.pdf', dateAdded: '2024-02-01T00:00:00Z' }),
      pdf('PDF00001', { parentItem: 'ITEM0001' }),
      pdf('PDF00003', { collections: ['C1'] }),
      pdf('PDF00004', { linkMode: 'linked_file' }),
      pdf('PDF00005', { parentItem: 'INTHEBIN' }),
      { key: 'SNAPSHOT', itemType: 'attachment', contentType: 'text/html', linkMode: 'imported_url' },
    ],
    [{ key: 'C1', name: 'One', parentCollection: false }],
  );
  assert.deepEqual(d.books.map((b) => [b.key, b.title]), [['PDF00001', 'A'], ['PDF00003', null], ['PDF00002', 'A (Appendix)']]);
  assert.equal(d.linked, 1);
  assert.deepEqual(d.books[0].collections, ['C1']);
});

test('shelves and sections', () => {
  const lib = {
    collections: [{ key: 'A', name: 'Recht', parent: null }, { key: 'B', name: 'Familie', parent: 'A' }, { key: 'C', name: 'Afstamming', parent: 'B' }],
    books: [{ key: '1', collections: ['C'] }, { key: '2', collections: ['A', 'C'] }, { key: '3', collections: [] }],
  };
  assert.deepEqual(collectionTree(lib).map((r) => [r.name, r.depth, r.books]), [['Recht', 0, 2], ['Familie', 1, 2], ['Afstamming', 2, 2], ['In no collection', 0, 1]]);
  const all = placeBooks(lib, ['A', '-']);
  assert.deepEqual(all.get('A').books.map((b) => b.section), ['Familie / Afstamming', 'Familie / Afstamming']);
  assert.equal(all.get('-').books.length, 1);
  assert.deepEqual(placeBooks(lib, ['A', 'B']).get('B').books.map((b) => b.section), ['Afstamming', 'Afstamming']);
  assert.equal(placeBooks(lib, []).size, 0);
});

test('names: Zotero first, your own changes stay until Zotero changes', () => {
  const book = { key: 'K', title: 'Echt', people: [{ given: 'Jan', family: 'Van den Broeck' }, { given: 'An', family: 'Smets' }] };
  const m = { title: 'scan_001', author: 'Admin' };
  assert.equal(takeNames(m, book), true);
  assert.deepEqual([m.title, m.author], ['Echt', 'Jan Van den Broeck; An Smets']);
  assert.equal(takeNames(m, book), false);
  m.title = 'Mijn titel';
  assert.equal(takeNames(m, { ...book, people: [] }), true);
  assert.deepEqual([m.title, m.author], ['Mijn titel', '']);
  takeNames(m, { ...book, title: 'Echt, 2de druk' });
  assert.equal(m.title, 'Echt, 2de druk');
});

test('sorted under the family name Zotero has', () => {
  assert.equal(authorName('Jan Van den Broeck', [{ given: 'Jan', family: 'Van den Broeck' }]).surname, 'Van den Broeck');
  assert.equal(authorName('Ludwig van Beethoven').surname, 'Beethoven'); // (as it was)
  const book = (id, given, family) => ({ id, title: id, author: `${given} ${family}`, people: [{ given, family }], addedAt: 0 });
  const { rows } = layout([book('1', 'Jan', 'Van den Broeck'), book('2', 'An', 'Smets')], { group: 'author' });
  assert.deepEqual(rows[0].sections.map((s) => s.label), ['S', 'V']);
});

test('after a change only what changed is read again', async (t) => {
  let version = 1;
  let gone = [];
  let items = [];
  for (let i = 0; i < 150; i++) {
    const n = String(i).padStart(4, '0');
    items.push({ v: 1, key: `ITEM${n}`, itemType: 'book', title: `Boek ${i}`, creators: [], collections: [] }, { v: 1, ...pdf(`PDFS${n}`, { parentItem: `ITEM${n}` }) });
  }
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const u = new URL(url);
    const q = u.searchParams;
    asked.push(u.pathname + u.search);
    const h = { 'last-modified-version': String(version) };
    if (u.pathname.endsWith('/deleted')) return Response.json({ items: gone }, { headers: h });
    if (u.pathname.endsWith('/collections')) return Response.json([], { headers: { ...h, 'total-results': '0' } });
    if (headers['If-Modified-Since-Version'] === String(version)) return new Response(null, { status: 304, headers: h });
    const list = items.filter((d) => d.v > +(q.get('since') || 0) && (q.get('includeTrashed') || !d.deleted));
    const from = +(q.get('start') || 0);
    return Response.json(list.slice(from, from + +q.get('limit')).map((data) => ({ data })), { headers: { ...h, 'total-results': String(list.length) } });
  });
  const z = new Zotero({ key: 'k', group: '1' });
  assert.equal((await z.library()).books.length, 150);

  version = 2;
  Object.assign(items[0], { v: 2, title: 'Verbeterd' });
  Object.assign(items[2], { v: 2, deleted: 1 }); // (in the bin: its PDF goes with it)
  gone = ['ITEM0002', 'PDFS0002'];
  items = items.filter((d) => !gone.includes(d.key));
  asked.length = 0;
  const { books } = await z.library();
  assert.equal(books.length, 148);
  assert.equal(books.find((b) => b.key === 'PDFS0000').title, 'Verbeterd');
  assert.ok(asked.length <= 4, asked.join('\n'));

  version = 3; // … and out of the bin again
  gone = [];
  Object.assign(items.find((d) => d.key === 'ITEM0001'), { v: 3, deleted: 0 });
  assert.equal((await z.library()).books.length, 149);
  asked.length = 0;
  await z.library();
  assert.equal(asked.length, 1);
});

test('a reference, from what Zotero knows', () => {
  assert.deepEqual(sourceOf({ key: 'I', date: '12 mei 2019', publicationTitle: '<i>RW</i>', volume: '82', issue: '3' }), { item: 'I', in: 'RW', volume: '82', issue: '3', year: '2019' });
  assert.equal(sourceOf({ key: 'I', date: '2019-05-12' }).year, '2019');
  assert.equal(sourceOf({ key: 'I', date: '12051934' }).year, undefined);
  assert.equal(sourceOf({ key: 'I', date: 'z.d.' }).year, undefined);

  const book = { key: 'PDF', title: 'Echt', people: [{ given: 'Jan', family: 'Claes' }, { given: 'An', family: 'Smets' }], about: { item: 'ITEM', in: 'RW', volume: '82', issue: '3', year: '2019' } };
  const m = { title: '', author: '' };
  takeNames(m, book);
  assert.equal(takeSource(m, book, 'library'), true);
  assert.equal(takeSource(m, book, 'library'), false);
  assert.equal(reference(m, '46'), 'Jan Claes, An Smets, Echt, RW 82(3), 2019, p. 46');
  assert.equal(reference(m, '(46)'), 'Jan Claes, An Smets, Echt, RW 82(3), 2019, PDF p. 46');
  assert.equal(zoteroLink(m), 'zotero://select/library/items/ITEM');
  takeNames(m, { ...book, title: 'Echt, 2de druk' }); // (what it had besides stays)
  assert.equal(takeSource(m, book, 'groups/12'), true);
  assert.equal(zoteroLink(m), 'zotero://select/groups/12/items/ITEM');

  assert.equal(reference({ title: 'Los', author: '' }, 'xii'), 'Los, p. xii');
  assert.equal(zoteroLink({ title: 'Los' }), null);
});

// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readOpf } from '../js/epub.js';
import { compareNas } from '../js/nas.js';
import { placeTags, toggleTag } from '../js/tags.js';
import { Books } from '../server/books.mjs';

let n = 0;
const some = (count, tags, more = {}) => Array.from({ length: count }, () => ({ id: `b${n++}`, ...(tags && { tags }), ...more }));
const seen = (metas, choice) => Object.fromEntries(placeTags(metas, choice).rows.map((r) => [r.label, r.metas.length]));

test('tags in an OPF', () => {
  const tags = (xml) => readOpf(`<dc:title>T</dc:title>${xml}`).tags;
  assert.deepEqual(tags('<dc:subject>Fantasy</dc:subject>\n<dc:subject>Kunst &amp; cultuur</dc:subject><dc:subject>fantasy</dc:subject>'), ['Fantasy', 'Kunst & cultuur']);
  assert.deepEqual(tags('<dc:subject id="a">Magie, Draken</dc:subject><dc:subject/><dc:subject></dc:subject>'), ['Magie', 'Draken']);
  assert.deepEqual(tags('<dc:subject/><dc:subject opf:x="1"/><dc:subject>Een</dc:subject>'), ['Een']);
  assert.equal(tags(''), undefined);
});

test('every book has one place, and no bookcase is nearly empty', () => {
  const metas = [...some(6, ['Fantasy', 'Magic']), ...some(4, ['Magic', 'Thriller']), ...some(3, ['thriller']), ...some(1, ['Thriller', 'Rare']), ...some(2, ['Cooking']), ...some(2)];
  assert.deepEqual(seen(metas), { Fantasy: 6, Thriller: 8, 'Other subjects': 2, 'No tag': 2 });
  const all = placeTags(metas).rows.flatMap((r) => r.metas);
  assert.equal(all.length, metas.length);
  assert.equal(new Set(all).size, metas.length);
  assert.deepEqual(placeTags(metas).tags.map((t) => [t.key, t.count, t.on]), [['magic', 10, false], ['thriller', 8, true], ['fantasy', 6, true], ['cooking', 2, false], ['rare', 1, false]]);
});

test('a tag for nearly everything comes last', () => {
  assert.deepEqual(seen([...some(5, ['Fiction', 'Fantasy']), ...some(4, ['Fiction', 'Thriller']), ...some(3, ['Fiction']), ...some(3, ['History'])]), { Fantasy: 5, Fiction: 3, History: 3, Thriller: 4 });
});

test('steps in a tag are sections', () => {
  const metas = [...some(3, ['Art.Music']), ...some(1, ['Art.Dance']), ...some(3, ['ASP.NET']), ...some(3, ['Law / Civil / General']), ...some(4, ['Sci-Fi/Fantasy'])];
  const { rows, sectionOf } = placeTags(metas);
  assert.deepEqual(rows.map((r) => [r.label, [...new Set(r.metas.map(sectionOf))]]), [['Art', ['Music', 'Dance']], ['ASP.NET', ['']], ['Law', ['Civil']], ['Sci-Fi/Fantasy', ['']]]);
  // (where nearly everything is Fiction, what is under it counts)
  assert.deepEqual(seen([...some(4, ['Fiction / Fantasy']), ...some(3, ['FICTION / Thrillers / Crime']), ...some(2, ['Fantasy'])]), { Fantasy: 6, Thrillers: 3 });
});

test('a series stays in one bookcase', () => {
  const series = (index) => ({ series: { name: 'Potter', index } });
  const metas = [...some(1, ['Fantasy'], series(1)), ...some(1, ['Fantasy', 'School'], series(2)), ...some(1, ['School', 'Fantasy'], series(3)), ...some(1, null, series(4)), ...some(1, ['Magic'], series(5)), ...some(8, ['School']), ...some(6, ['Magic'])];
  const row = placeTags(metas).rows.find((r) => r.metas.includes(metas[0]));
  for (const m of metas.slice(0, 5)) assert.ok(row.metas.includes(m));
});

test('you decide which tags have a bookcase', () => {
  const metas = [...some(6, ['Novel', 'Thriller']), ...some(5, ['Novel']), ...some(9, ['History']), ...some(4, ['Travel']), ...some(1, ['Rare', 'Travel'])];
  assert.deepEqual(seen(metas), { History: 9, Novel: 11, Travel: 5 });
  let c = toggleTag(metas, { off: [], on: [] }, 'thriller');
  assert.deepEqual(c, { off: [], on: ['thriller'] });
  assert.deepEqual(seen(metas, c), { History: 9, Novel: 5, Thriller: 6, Travel: 5 });
  c = toggleTag(metas, c, 'novel');
  assert.deepEqual(seen(metas, c), { History: 9, Thriller: 6, Travel: 5, 'Other subjects': 5 });
  assert.deepEqual(toggleTag(metas, c, 'novel'), { off: [], on: ['thriller'] });
  assert.equal(seen(metas, toggleTag(metas, c, 'rare')).Rare, 1);
});

test('without tags', () => {
  assert.deepEqual(seen(some(3)), { 'All books': 3 });
  assert.deepEqual(seen([]), { 'All books': 0 });
});

test('tags that change in the folder', () => {
  const here = (id, more) => ({ id, title: id, author: '', fingerprint: id, nas: { id, title: id, author: '' }, ...more });
  const book = (id, tags) => ({ id, dir: [], file: `${id}.pdf`, title: id, author: '', print: id, ...(tags && { tags }) });
  const metas = [here('a'), here('b', { tags: ['Oud'], nas: { id: 'b', title: 'b', author: '', tags: true } }), here('c', { tags: ['Zelf'] })];
  const lib = { complete: true, shut: 0, books: [book('a', ['Nieuw']), book('b'), book('c')] };
  const d = compareNas(metas, lib);
  assert.deepEqual([d.tags.map((m) => m.id), d.touched.length], [['a', 'b'], 2]);
  assert.deepEqual(metas.map((m) => m.tags), [['Nieuw'], undefined, ['Zelf']]);
  assert.equal(compareNas(metas, lib).touched.length, 0);
});

test('from Calibre’s metadata.opf to the list; what was looked into before isn’t again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'folio-'));
  try {
    const dir = join(root, 'books', 'Jan', 'Boek (1)');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'b.epub'), 'not an epub at all');
    await writeFile(join(dir, 'metadata.opf'), '<dc:title>Boek</dc:title><dc:subject>Reizen</dc:subject>');
    const books = new Books({ dir: join(root, 'books'), cache: join(root, 'cache') });
    const { size, mtimeMs } = await (await import('node:fs/promises')).lstat(join(dir, 'b.epub'));
    const path = join('Jan', 'Boek (1)', 'b.epub');
    // (as the version before this one kept it)
    books.known = new Map([[path, { path, size, mtime: Math.floor(mtimeMs), v: 2, about: { title: 'x', author: '', epub: 1, pages: 9, aspect: 0.7, print: 'p' } }]]);
    await books.refresh();
    assert.deepEqual(books.library().books.map((b) => [b.title, b.tags, b.pages]), [['Boek', ['Reizen'], 9]]);
    await rm(join(dir, 'metadata.opf'));
    await books.refresh();
    assert.equal(books.library().books.length, 0); // (looked into again: it can't be read)
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

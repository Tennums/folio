// node --test tests/*.test.mjs
// (tests/books: one small book, made into each kind by Calibre)
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EBOOK, isEbookType, openEbook, typeOf } from '../js/ebook.js';
import { pictureOf, resolve } from '../js/epub.js';
import { openMobi } from '../js/mobi.js';
import { Books } from '../server/books.mjs';

const at = (name) => new URL(`books/${name}`, import.meta.url);
const book = async (name) => new Blob([await readFile(at(name))]);
const words = (html) => html.replace(/<head\b[\s\S]*?<\/head>|<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, '\u00a0').replace(/ +/g, ' ').trim();

/** A file as a Palm Pilot keeps it, of these records. */
function palm(records) {
  const head = new Uint8Array(78 + 8 * records.length + 2);
  const v = new DataView(head.buffer);
  head.set(new TextEncoder().encode('BOOKMOBI'), 60);
  v.setUint16(76, records.length);
  let from = head.length;
  records.forEach((r, i) => (v.setUint32(78 + 8 * i, from), (from += r.length)));
  return new Blob([head, ...records]);
}
/** The first record of an older book, in Windows letters. */
function first({ squeezed = 1, records = 1, locked = 0, flags = 0, huff = 0xffffffff, huffs = 0 } = {}) {
  const b = new Uint8Array(16 + 232 + 4);
  const v = new DataView(b.buffer);
  v.setUint16(0, squeezed);
  v.setUint16(8, records);
  v.setUint16(12, locked);
  b.set(new TextEncoder().encode('MOBI'), 16);
  v.setUint32(20, 232);
  v.setUint32(28, 1252);
  v.setUint32(36, 6);
  v.setUint32(84, 248);
  v.setUint32(88, 4);
  v.setUint32(108, 0xffffffff);
  v.setUint32(112, huff);
  v.setUint32(116, huffs);
  v.setUint16(242, flags);
  v.setUint32(244, 0xffffffff);
  b.set(new TextEncoder().encode('Boek'), 248);
  return b;
}
const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

for (const name of ['klein-old.mobi', 'klein-both.mobi', 'klein.azw3'])
  test(`what is in ${name}`, async () => {
    const b = await openEbook(await book(name));
    assert.deepEqual([b.title, b.author, b.lang, b.fixed], ['Reis & terug', 'Jules Verne; Zoë Peeters', 'nl', false]);
    assert.match(b.print, /^[0-9a-f]{32}$/);
    const cover = pictureOf(new Uint8Array(await (await b.blob(b.cover)).arrayBuffer()));
    assert.deepEqual([cover.w, cover.h], [60, 90]);
    const pages = await Promise.all(b.spine.map((p) => b.text(p)));
    const all = pages.map(words).join(' ');
    assert.match(all, /^Één: heen Café ’t Zoet, €\u00a05\. Noot Zin 0 van de reis naar zee\./);
    assert.match(all, /Zin 119 van de reis naar zee\. Onderweg De trein\. +Twee: terug Weer thuis\. De noot zelf\. *$/);
    // where its contents and its links lead to
    const found = (href) => {
      const [path, frag] = resolve('x', href);
      const html = pages[b.spine.indexOf(path)];
      return words(frag ? html.slice(html.indexOf('>', html.indexOf(`id="${frag}"`)) + 1) : html);
    };
    const ncx = await b.text(b.ncx);
    const to = [...ncx.matchAll(/<text>([^<]*)<\/text><\/navLabel><content src="([^"]*)"/g)];
    assert.deepEqual(to.map(([, t]) => t), ['Één: heen', 'Onderweg', 'Twee: terug']);
    for (const [, t, href] of to) assert.ok(found(href).startsWith(t), `${t}: ${found(href).slice(0, 40)}`);
    // (Calibre writes the older kind's contents all on one level)
    if (!name.includes('old')) assert.match(ncx, /Onderweg<\/text><\/navLabel><content[^>]*><\/navPoint><\/navPoint>/);
    const note = /<a\b[^>]*href="([^"]*)"[^>]*>(?:<[^>]*>)*Noot/.exec(pages[0])[1];
    assert.ok(found(note).startsWith('De noot zelf.'), found(note));
    // its picture
    const src = /<img\b[^>]*\bsrc="([^"]*)"/.exec(pages.join(''))[1];
    assert.equal(pictureOf(new Uint8Array(await (await b.blob(resolve(b.spine[0], src)[0])).arrayBuffer())).w, 40);
  });

test('the newer kind keeps how it was set', async () => {
  const b = await openEbook(await book('klein-both.mobi'));
  const css = /<link\b[^>]*href="([^"]*)"/.exec(await b.text(b.spine[0]))[1];
  assert.match(await b.text(css), /italic/);
});

test('old ones: Windows letters, breaks, spaces, and a page with its contents', async () => {
  const body = '<html><head><guide><reference type="toc" filepos=0000000085 /></guide></head><body><p>x</p>';
  const text = `${body}<a filepos=0000000999><b>Caf\u00e9 \u0080 1</b></a><mbp:pagebreak/><p height="2em" width="5">Eerst</p><mbp:pagebreak/><p>Dan</p></body></html>`;
  const n = text.indexOf('<a filepos');
  const fixed = text.replace('0000000085', String(n).padStart(10, '0')).replace('0000000999', String(text.indexOf('<p>Dan')).padStart(10, '0'));
  const b = await openMobi(palm([first({ flags: 3, records: 2 }), latin(`${fixed.slice(0, 90)}\0\x81`), latin(`${fixed.slice(90)}\0\x81`)]));
  assert.equal(b.title, 'Boek');
  assert.equal(b.spine.length, 3);
  assert.match(await b.text(b.spine[0]), /Café € 1/);
  assert.match(await b.text(b.spine[1]), /<p style="margin-top:2em;text-indent:5px"/);
  const [, title, href] = /<text>(.*?)<\/text>.*?src="(.*?)"/.exec(await b.text(b.ncx));
  assert.equal(title, 'Café € 1');
  assert.match(await b.text(b.spine[2]), new RegExp(`id="${href.split('#')[1]}"[^>]*>Dan`));
});

test('squeezed with a book of phrases', async () => {
  // every code is a byte: 255 the first phrase, 254 the second, which is made of others itself
  const huff = new Uint8Array(24 + 1024 + 256);
  const h = new DataView(huff.buffer);
  huff.set(latin('HUFF'));
  h.setUint32(8, 24);
  h.setUint32(12, 24 + 1024);
  for (let i = 0; i < 256; i++) h.setUint32(24 + 4 * i, (255 << 8) | 128 | 8);
  const phrases = [['<p>zee', 1], ['\xff\xfd', 0], [' en land', 1]];
  const cdic = new Uint8Array(100);
  const c = new DataView(cdic.buffer);
  cdic.set(latin('CDIC'));
  c.setUint32(8, 3);
  c.setUint32(12, 8);
  let o = 6;
  phrases.forEach(([s, plain], i) => {
    c.setUint16(16 + 2 * i, o);
    c.setUint16(16 + o, s.length | (plain ? 0x8000 : 0));
    cdic.set(latin(s), 18 + o);
    o += 2 + s.length;
  });
  const b = await openMobi(palm([first({ squeezed: 17480, huff: 2, huffs: 2 }), latin('\xfe\xfd'), huff, cdic]));
  assert.match(await b.text(b.spine[0]), /<p>zee en land en land</);
});

test('locked, damaged, or something else', async () => {
  await assert.rejects(openMobi(palm([first({ locked: 2 }), latin('x')])), /copy-protected/);
  await assert.rejects(openMobi(new Blob(['nothing'])), /not a Kindle book/);
  await assert.rejects(openMobi(palm([latin('CONT')])), /not a Kindle book/);
  // (whatever is wrong with it: it says so, or reads what there is, and comes to an end)
  const good = new Uint8Array(await (await book('klein-both.mobi')).arrayBuffer());
  let seed = 7;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 300; i++) {
    const bad = good.slice(0, i % 3 ? undefined : any(good.length));
    for (let k = 0; k < 12; k++) bad[any(bad.length)] = any(256);
    await openMobi(new Blob([bad])).catch((err) => assert.ok(err instanceof Error));
  }
});

test('names and types', () => {
  assert.deepEqual(['a.MOBI', 'a.azw', 'a.azw3', 'a.epub', 'a.pdf', 'a.azw4'].map((n) => EBOOK.test(n)), [true, true, true, true, false, false]);
  assert.equal(typeOf('a.PDF'), 'application/pdf');
  for (const n of ['a.epub', 'a.mobi', 'a.azw', 'a.azw3']) assert.ok(isEbookType(typeOf(n)), n);
});

test('on the server', async () => {
  const root = await mkdtemp(join(tmpdir(), 'folio-'));
  try {
    await cp(at('klein-old.mobi'), join(root, 'reis.mobi'));
    await cp(at('klein.azw3'), join(root, 'anders.azw3'));
    const b = new Books({ dir: root });
    await b.refresh();
    const { books, unread } = b.library();
    assert.equal(unread, 0);
    assert.deepEqual(books.map((x) => [x.file, x.title, x.epub, x.pageW, x.pageH]).sort(), [['anders.azw3', 'Reis & terug', 1, 408, 612], ['reis.mobi', 'Reis & terug', 1, 408, 612]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

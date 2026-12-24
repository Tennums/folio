// node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decode, estimate, openEpub, pictureOf, resolve } from '../js/epub.js';
import { zip } from '../js/zip.js';
import { Books } from '../server/books.mjs';

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGNgYPgPQVAKACHuBftjB4XoAAAAAElFTkSuQmCC'), (c) => c.charCodeAt(0));
const page = (body) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Not this</title></head><body>${body}</body></html>`;
async function epub({ files = {}, meta = '', items = '', spine = '<itemref idref="a"/><itemref idref="b"/><itemref idref="n" linear="no"/>' } = {}) {
  const all = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/x.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/x.opf': `<package><metadata><dc:title>Reis &amp; terug</dc:title><dc:creator opf:file-as="Verne, Jules">Jules Verne</dc:creator><dc:language>nl</dc:language>${meta}</metadata>
      <!-- <item id="a" href="wrong.xhtml"/> --><manifest><item href="text/een%20twee.xhtml" id="a" media-type="application/xhtml+xml"/><item id="b" media-type="application/xhtml+xml" href="text/b.xhtml"/><item id="n" href="notes.xhtml" media-type="application/xhtml+xml"/><item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${items}</manifest><spine toc="toc">${spine}</spine></package>`,
    'OEBPS/text/een twee.xhtml': page(`<p>${'woord '.repeat(1500)}</p>`),
    'OEBPS/text/b.xhtml': page('<p>kort</p>'),
    'OEBPS/notes.xhtml': page('n'),
    'OEBPS/toc.ncx': '<ncx/>',
    ...files,
  };
  return zip(Object.entries(all).filter(([, v]) => v !== null).map(([name, v]) => ({ name, blob: new Blob([v]) })));
}

test('what is in an EPUB, in which order', async () => {
  const b = await openEpub(await epub());
  assert.deepEqual([b.title, b.author, b.sort, b.lang, b.fixed, b.cover, b.ncx], ['Reis & terug', 'Jules Verne', 'Verne, Jules', 'nl', false, null, 'OEBPS/toc.ncx']);
  assert.deepEqual(b.spine, ['OEBPS/text/een twee.xhtml', 'OEBPS/text/b.xhtml']);
  assert.match(b.print, /^[0-9a-f]{32}$/);
  assert.equal((await openEpub(await epub())).print, b.print);
  assert.notEqual((await openEpub(await epub({ files: { 'OEBPS/toc.ncx': '<ncx> </ncx>' } }))).print, b.print);
});

test('its cover, said in either way', async () => {
  const files = { 'OEBPS/i/c.png': PNG };
  const items = (more = '') => `<item id="pic" href="i/c.png" media-type="image/png"${more}/>`;
  assert.equal((await openEpub(await epub({ files, items: items(' properties="cover-image"') }))).cover, 'OEBPS/i/c.png');
  assert.equal((await openEpub(await epub({ files, items: items(), meta: '<meta name="cover" content="pic"/>' }))).cover, 'OEBPS/i/c.png');
  assert.equal((await openEpub(await epub({ files, items: items() }))).cover, null);
  assert.deepEqual(pictureOf(PNG), { type: 'image/png', w: 2, h: 3 });
  assert.equal(pictureOf(new TextEncoder().encode('<svg onload="x"/>')), null);
});

test('about how many pages', async () => {
  const { pages, width } = await estimate(await openEpub(await epub()));
  assert.deepEqual([pages, width], [6, 396]);
});

test('locked by a shop, or not an EPUB at all', async () => {
  const lock = (a) => ({ files: { 'META-INF/encryption.xml': `<encryption><EncryptionMethod Algorithm="${a}"/></encryption>` } });
  await assert.rejects(openEpub(await epub(lock('http://www.w3.org/2001/04/xmlenc#aes128-cbc'))), /copy-protected/);
  await openEpub(await epub(lock('http://www.idpf.org/2008/embedding'))); // (only its types)
  await assert.rejects(openEpub(new Blob(['nothing'])), /not an EPUB/);
  await assert.rejects(openEpub(await epub({ files: { 'OEBPS/x.opf': null } })), /not an EPUB/);
  await assert.rejects(openEpub(await epub({ spine: '' })), /nothing to read/);
});

test('links and letters', () => {
  assert.deepEqual(resolve('a/b/c.xhtml', '../d%20e.xhtml#f%C3%A9'), ['a/d e.xhtml', 'fé']);
  assert.deepEqual(resolve('a/c.xhtml', '#x'), ['a/c.xhtml', 'x']);
  assert.deepEqual(resolve('a/c.xhtml', '../../../etc/passwd'), ['etc/passwd', '']);
  assert.equal(decode(Uint8Array.from([0xff, 0xfe, 0xe9, 0])), 'é');
  assert.equal(decode(new Uint8Array([...new TextEncoder().encode('<?xml version="1.0" encoding="windows-1252"?>'), 0xe9])).at(-1), 'é');
});

test('on the server', async () => {
  const root = await mkdtemp(join(tmpdir(), 'folio-'));
  try {
    await writeFile(join(root, 'reis.epub'), new Uint8Array(await (await epub()).arrayBuffer()));
    await writeFile(join(root, 'bad.epub'), 'nothing');
    const b = new Books({ dir: root });
    await b.refresh();
    const { books, unread } = b.library();
    assert.equal(unread, 1);
    const [{ title, sort, pages, epub: is, pageW, pageH, print, size }] = books;
    assert.deepEqual([title, sort, pages, is, pageW, pageH], ['Reis & terug', 'Verne, Jules', 6, 1, 396, 612]);
    assert.equal(print, `${(await openEpub(await epub())).print}:${size}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

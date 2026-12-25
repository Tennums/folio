// Looks into one book at a time for books.mjs: its title, author, number of pages and their shape, by the same rules as the
// app itself (js/pdfdoc.js, js/ebook.js). Only the parts of the file that say so are read. An EPUB or a Kindle book has no
// pages until the app sets it in type: about how many there will be.

import { openAsBlob } from 'node:fs';
import { open } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';

// (pdf.js wants these to be there; nothing is drawn here)
for (const k of ['DOMMatrix', 'ImageData', 'Path2D']) globalThis[k] ??= class {};
const { warn } = console;
console.warn = console.log = () => {};
const { getDocument, PDFDataRangeTransport } = await import('../vendor/pdfjs/pdf.min.mjs');
const { prettyFileName, readMeta } = await import('../js/pdfdoc.js');
const { EBOOK, openEbook } = await import('../js/ebook.js');
const { estimate, PAGE } = await import('../js/epub.js');
console.warn = warn;

class FromDisk extends PDFDataRangeTransport {
  constructor(file, size) {
    super(size, null);
    this.file = file;
  }
  async requestDataRange(from, to) {
    const buf = new Uint8Array(to - from);
    try {
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await this.file.read(buf, got, buf.length - got, from + got);
        if (!bytesRead) throw new Error('The file ends too soon');
        got += bytesRead;
      }
      this.onDataRange(from, buf);
    } catch (err) {
      this.failed(err);
    }
  }
}

async function look(path, name) {
  const file = await open(path, 'r');
  let task = null;
  try {
    const { size } = await file.stat();
    if (!size) throw new Error('The file is empty');
    const range = new FromDisk(file, size);
    const failed = new Promise((_, no) => (range.failed = no));
    failed.catch(() => {});
    task = getDocument({ range, length: size, rangeChunkSize: 1 << 16, disableAutoFetch: true, disableStream: true, isEvalSupported: false, verbosity: 0 });
    const read = async () => {
      const doc = await task.promise;
      const { title, author, pages, aspect, pageW, pageH } = await readMeta(doc, name);
      if (!pages || !(aspect > 0)) throw new Error('It has no pages');
      return { title, author, pages, aspect, pageW, pageH, print: (doc.fingerprints && doc.fingerprints[0]) || '' };
    };
    return await Promise.race([read(), failed]);
  } finally {
    if (task) await task.destroy().catch(() => {});
    await file.close().catch(() => {});
  }
}

async function lookEbook(path, name) {
  const book = await openEbook(await openAsBlob(path));
  const { pages, width } = await estimate(book);
  const { title, author, sort, series, blurb, tags, print } = book;
  return { title: title || prettyFileName(name), author, ...(sort && { sort }), ...(series && { series }), ...(blurb && { blurb }), ...(tags && { tags }), pages, aspect: width / PAGE.h, pageW: width, pageH: PAGE.h, print, epub: 1 };
}

parentPort.on('message', async ({ i, path, name }) => {
  try {
    parentPort.postMessage({ i, ...(await (EBOOK.test(name) ? lookEbook : look)(path, name)) });
  } catch (err) {
    parentPort.postMessage({ i, error: err.message || String(err) });
  }
});

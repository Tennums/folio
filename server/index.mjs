// Serves Folio, and beside it a small read-only window on a Zotero library (zotero.mjs):
//
//   GET /zotero/library      its collections and PDFs, with their titles and authors
//   GET /zotero/file/<key>   one PDF
//
// … and on a folder with books, on a NAS for instance (books.mjs):
//
//   GET /nas/library         its PDFs, EPUBs and Kindle books, with their folders, titles, authors and sizes; ?have=<version>: 204 if that is still so
//   POST /nas/refresh        look through the folder now, not when it is due again
//   GET /nas/file/<id>       one of them, or a part of it (Range)
//   GET /nas/about/<id>      what it is about, as Calibre or the book itself says
//   GET /nas/cover/<id>      the picture on the cover of an EPUB or a Kindle book
//
// … and it keeps what you wrote in your books and where you were in them (notes.mjs), the only thing that is ever written:
//
//   GET /sync/changes        ?lib=<library>&since=<number>: what has changed after that
//   POST /sync/changes       changes made on a device
//   GET, PUT /sync/pdf       ?key=<book~edition>: an e-book as it was set in type
//
// No sign-in of its own: whoever reaches this can read the library and change the notes. Keep it behind a proxy that asks
// who is there.

import { createReadStream, openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { openEbook, typeOf } from '../js/ebook.js';
import { pictureOf } from '../js/epub.js';
import { Books } from './books.mjs';
import { Zotero } from './zotero.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// (only the app itself: not the server, nor what else lies in a working copy)
const PUBLIC = /^(index\.html|sw\.js|manifest\.webmanifest|(assets|css|fonts|icons|js|vendor)\/.+)$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.md': 'text/plain; charset=utf-8',
};

const env = process.env;
const zotero = env.ZOTERO_API_KEY
  ? new Zotero({
      key: env.ZOTERO_API_KEY.trim(),
      group: env.ZOTERO_GROUP_ID,
      api: env.ZOTERO_API_URL || undefined,
      webdav: { url: env.ZOTERO_WEBDAV_URL, user: env.ZOTERO_WEBDAV_USER, password: env.ZOTERO_WEBDAV_PASSWORD },
      storage: env.ZOTERO_STORAGE_DIR,
    })
  : null;

const books = env.BOOKS_DIR ? new Books({ dir: env.BOOKS_DIR, cache: env.CACHE_DIR }) : null;

let notes = null;
let notesFail = '';
if (env.NOTES_DIR) {
  try {
    const { Notes } = await import('./notes.mjs');
    notes = new Notes(env.NOTES_DIR);
  } catch (err) {
    // (the books can still be read)
    notesFail = 'The server can’t write in its folder for notes';
    console.error('Notes:', err.message);
  }
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function fromZotero(path, res) {
  if (!zotero) return json(res, 404, { error: 'Zotero is not set up' });
  if (path === 'library') return json(res, 200, await zotero.library());
  const key = /^file\/(\w+)$/.exec(path);
  if (!key) return json(res, 404, { error: 'Not found' });
  const { stream, size } = await zotero.file(key[1]);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', ...(size ? { 'Content-Length': size } : {}) });
  await pipeline(stream, res);
}

async function fromBooks(path, query, req, res) {
  if (!books) return json(res, 404, { error: 'There is no folder with books' });
  if (path === 'refresh') {
    books.again();
    return json(res, 202, { busy: true });
  }
  if (path === 'library') {
    const lib = books.library();
    if (query.get('have') !== lib.version) return json(res, 200, lib);
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  const said = /^about\/([0-9a-f]{16})$/.exec(path);
  if (said) return json(res, 200, books.about(said[1]));
  const id = /^(?:file|cover)\/([0-9a-f]{16})$/.exec(path);
  if (!id) return json(res, 404, { error: 'Not found' });
  const { path: file, epub } = books.file(id[1]);
  const s = await stat(file).catch(() => null);
  if (!s || !s.isFile()) return json(res, 404, { error: 'The book is not in its folder any more' });
  if (path.startsWith('cover/')) return coverOf(epub && file, res);
  const head = { 'Content-Type': typeOf(file), 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  const part = partOf(req.headers.range, s.size);
  if (part === null) {
    res.writeHead(416, { 'Content-Range': `bytes */${s.size}` });
    return res.end();
  }
  const [from, to] = part || [0, s.size - 1];
  res.writeHead(part ? 206 : 200, { ...head, 'Content-Length': to - from + 1, ...(part && { 'Content-Range': `bytes ${from}-${to}/${s.size}` }) });
  if (req.method === 'HEAD' || !s.size) return res.end();
  await pipeline(createReadStream(file, { start: from, end: to }), res);
}

async function fromNotes(path, query, req, res) {
  if (!notes) return notesFail ? json(res, 503, { error: notesFail }) : json(res, 404, { error: 'Notes are not kept here' });
  const { method } = req;
  // (a page elsewhere could have your browser send something here, signed in and all; of these two kinds it can't)
  const site = req.headers['sec-fetch-site'];
  if (method !== 'GET' && ((site && site !== 'same-origin') || !/^application\/(json|pdf)\b/.test(req.headers['content-type'] || ''))) return json(res, 403, { error: 'Only from Folio itself' });
  if (path === 'changes' && method === 'GET') return json(res, 200, notes.since(query.get('lib') || '', Number(query.get('since')) || 0));
  if (path === 'changes' && method === 'POST') {
    const { bodyOf } = await import('./notes.mjs');
    return json(res, 200, notes.take(await bodyOf(req)));
  }
  if (path === 'pdf' && method === 'PUT') {
    await notes.keepPdf(query.get('key'), req);
    return json(res, 200, { ok: true });
  }
  if (path === 'pdf' && method === 'GET') {
    const file = notes.pdf(query.get('key'));
    const s = await stat(file).catch(() => null);
    if (!s) return json(res, 404, { error: 'It is not here' });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Length': s.size });
    return pipeline(createReadStream(file), res);
  }
  return json(res, 404, { error: 'Not found' });
}

async function coverOf(file, res) {
  const book = file && (await openEbook(await openAsBlob(file)));
  const pic = book && book.cover && new Uint8Array(await (await book.blob(book.cover)).arrayBuffer());
  const kind = pic && pictureOf(pic); // (never what the book says it is)
  if (!kind) return json(res, 404, { error: 'It has no cover' });
  res.writeHead(200, { 'Content-Type': kind.type, 'Cache-Control': 'no-store', 'Content-Length': pic.length });
  res.end(pic);
}

/** The part of a file a Range header asks for: [from, to]; undefined: all of it; null: there is no such part. */
function partOf(range, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
  if (!m || (!m[1] && !m[2])) return undefined;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from <= to ? [from, to] : null;
}

async function fromApp(path, req, res) {
  const name = normalize(path || 'index.html').split(sep).join('/');
  const file = join(ROOT, name);
  const s = PUBLIC.test(name) ? await stat(file).catch(() => null) : null;
  if (!s || !s.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const etag = `"${s.size.toString(36)}-${Math.floor(s.mtimeMs).toString(36)}"`;
  // (asked after every time: the app keeps its own copy, and has to see when there is a new version)
  const head = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, head);
    return res.end();
  }
  res.writeHead(200, { ...head, 'Content-Type': TYPES[extname(name)] || 'application/octet-stream', 'Content-Length': s.size });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file), res);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    let path;
    let query;
    try {
      const url = new URL(req.url, 'http://folio');
      path = decodeURIComponent(url.pathname).slice(1);
      query = url.searchParams;
    } catch {
      return json(res, 400, { error: 'Bad address' });
    }
    if (path.startsWith('sync/')) return await fromNotes(path.slice(5), query, req, res);
    if (path === 'nas/refresh' ? req.method !== 'POST' : req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Read only' });
    if (path === 'healthz') return json(res, 200, { ok: true, zotero: !!zotero, books: !!books, notes: !!notes });
    if (path.startsWith('zotero/')) await fromZotero(path.slice(7), res);
    else if (path.startsWith('nas/')) await fromBooks(path.slice(4), query, req, res);
    else await fromApp(path, req, res);
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(new Date().toISOString(), req.url, err.message);
    if (res.headersSent) res.destroy();
    else json(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong' });
  }
});

const port = parseInt(env.PORT || '8080', 10);
server.listen(port, () => console.log(`Folio on :${port}, Zotero ${zotero ? 'connected' : 'not set up'}, ${books ? `books from ${env.BOOKS_DIR}` : 'no folder with books'}, notes ${notes ? `kept in ${env.NOTES_DIR}` : 'only in the browser'}`));
if (books) books.refresh();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => (server.close(() => (notes && notes.close(), process.exit(0))), server.closeAllConnections()));

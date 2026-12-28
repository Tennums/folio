// IndexedDB persistence. Everything is on the device: PDF bytes, covers, reading position, annotations. (Where Folio's own
// server keeps notes, sync.js sees to it that the last two are there as well.)
//
// stores
//   books  { id, title, author, pages, aspect, size, fileName, addedAt, openedAt, spread (leaves on the left), from, cut (leaves.js), bookmarks[], look{}, outline?,
//            shelf?, shelfName? (one of your shelves), order? (your own order),
//            series?, blurb?, tags? (what an e-book or Calibre says of it),
//            epub? (typeset.js), set? (how its pages were set: sync.js),
//            zotero?, people? (zotero.js), nas?, away? (nas.js) }
//   files  { id, blob }                 — the original PDF (of a book on the NAS: once you have opened it)
//   covers { id, blob }                 — JPEG of page 1, rendered once at import
//   marks  { key:"<id>|<page>", bookId, page, strokes[] } — ink.js; the post-its are among them (postit.js)

import { drop } from './pagestore.js';
import { drop as dropText } from './textstore.js';
import { forget } from './synced.js';

const DB_NAME = 'folio-library';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('covers')) db.createObjectStore('covers', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('marks')) {
        const s = db.createObjectStore('marks', { keyPath: 'key' });
        s.createIndex('bookId', 'bookId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      // a newer version of the database (from a newer Folio) still opens, at its own version
      if (req.error && req.error.name === 'VersionError') {
        const again = indexedDB.open(DB_NAME);
        again.onsuccess = () => resolve(again.result);
        again.onerror = () => reject(again.error);
      } else reject(req.error);
    };
  });
  return dbp;
}

function tx(storeNames, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(storeNames, mode);
        let result;
        Promise.resolve(fn(t)).then((r) => (result = r));
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      }),
  );
}

const reqP = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function persist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {}
  return false;
}

export function listBooks() {
  return tx(['books'], 'readonly', (t) => reqP(t.objectStore('books').getAll()));
}

// ------------------------------------------------------------------ who wants to know
const watchers = new Set();
/** fn(book id, page) after a page's marks were written, fn(book id) after anything else about a book. */
export const watch = (fn) => watchers.add(fn);

// Folio may be open in several tabs, each with its own idea of a book. One that is out of date would write back what
// another has just changed, so they tell each other: { marks: [id, page] } or { books: [their flags and places] }.
const tabs = typeof BroadcastChannel === 'function' && typeof window === 'object' ? new BroadcastChannel('folio') : null;
export const onOtherTab = (fn) => tabs && (tabs.onmessage = (e) => fn(e.data));
const PLACES = ['bookmarks', 'flagNames', 'spread', 'side', 'near', 'openedAt', 'from', 'pages', 'set'];

const wrote = (done, books) =>
  done.then((r) => {
    for (const b of books) for (const fn of watchers) fn(b.id);
    if (tabs && books.length < 100) tabs.postMessage({ books: books.map((b) => ({ id: b.id, ...Object.fromEntries(PLACES.map((k) => [k, b[k]])) })) });
    return r;
  });
const wroteMarks = (done, id, page) =>
  done.then((r) => {
    if (r === false) return r;
    for (const fn of watchers) fn(id, page);
    if (tabs) tabs.postMessage({ marks: [id, page] });
    return r;
  });

// (`commit`: written even if the app is closed the next moment)
const commit = (t) => t.commit && t.commit();

export function putBook(book) {
  const done = tx(['books'], 'readwrite', (t) => {
    t.objectStore('books').put(book);
    commit(t);
  });
  return wrote(done, [book]);
}

/** Save several books in one transaction. */
export function putBooks(books) {
  if (!books.length) return Promise.resolve();
  const done = tx(['books'], 'readwrite', (t) => {
    const s = t.objectStore('books');
    for (const b of books) s.put(b);
  });
  return wrote(done, books);
}

export async function addBook(book, fileBlob, coverBlob) {
  const done = tx(['books', 'files', 'covers'], 'readwrite', (t) => {
    t.objectStore('books').put(book);
    t.objectStore('files').put({ id: book.id, blob: fileBlob });
    if (coverBlob) t.objectStore('covers').put({ id: book.id, blob: coverBlob });
  });
  return wrote(done, [book]);
}

export function getFile(id) {
  return tx(['files'], 'readonly', (t) => reqP(t.objectStore('files').get(id))).then((r) => r && r.blob);
}

/** A PDF that came later than its book. */
export function putFile(id, blob) {
  return tx(['files'], 'readwrite', (t) => {
    t.objectStore('files').put({ id, blob });
  });
}

/** Another file instead of the one there was: what was made from that goes. */
export async function replaceFile(id, blob) {
  await putFile(id, blob);
  await Promise.all([drop(id), dropText(id)]);
}

/** The same for a cover. */
export function putCover(id, blob) {
  return tx(['covers'], 'readwrite', (t) => {
    t.objectStore('covers').put({ id, blob });
  });
}

/** Take several books away that have nothing but their entry and perhaps a cover. */
export async function forgetBooks(ids) {
  await forget(ids).catch(() => {});
  return tx(['books', 'covers'], 'readwrite', (t) => {
    for (const id of ids) {
      t.objectStore('books').delete(id);
      t.objectStore('covers').delete(id);
    }
  });
}

export function getCover(id) {
  return tx(['covers'], 'readonly', (t) => reqP(t.objectStore('covers').get(id))).then((r) => r && r.blob);
}

export async function deleteBook(id) {
  drop(id);
  dropText(id);
  await forget([id]).catch(() => {});
  const keys = await tx(['marks'], 'readonly', (t) =>
    reqP(t.objectStore('marks').index('bookId').getAllKeys(IDBKeyRange.only(id))),
  );
  return tx(['books', 'files', 'covers', 'marks'], 'readwrite', (t) => {
    t.objectStore('books').delete(id);
    t.objectStore('files').delete(id);
    t.objectStore('covers').delete(id);
    const m = t.objectStore('marks');
    for (const k of keys) m.delete(k);
  });
}

export async function getMarks(bookId) {
  const rows = await tx(['marks'], 'readonly', (t) =>
    reqP(t.objectStore('marks').index('bookId').getAll(IDBKeyRange.only(bookId))),
  );
  const map = new Map();
  for (const r of rows) if (r.strokes && r.strokes.length) map.set(r.page, r.strokes);
  return map;
}

export function putMarks(bookId, page, strokes) {
  const done = tx(['marks'], 'readwrite', (t) => {
    writeMarks(t.objectStore('marks'), bookId, page, strokes);
    commit(t);
  });
  return wroteMarks(done, bookId, page);
}
function writeMarks(s, bookId, page, strokes) {
  const key = `${bookId}|${page}`;
  if (!strokes || !strokes.length) s.delete(key);
  else s.put({ key, bookId, page, strokes });
}

/** The marks on one page. */
export function pageMarks(bookId, page) {
  return tx(['marks'], 'readonly', (t) => reqP(t.objectStore('marks').get(`${bookId}|${page}`))).then((r) => (r && r.strokes) || []);
}

/** Change them as they are at that moment: fn(strokes) → the new ones, or null to leave them. True if they were changed. */
export function changeMarks(bookId, page, fn) {
  let changed = false;
  const done = tx(['marks'], 'readwrite', (t) => {
    const s = t.objectStore('marks');
    const req = s.get(`${bookId}|${page}`);
    req.onsuccess = () => {
      const next = fn((req.result && req.result.strokes) || []);
      if (!next) return;
      changed = true;
      writeMarks(s, bookId, page, next);
    };
  });
  return wroteMarks(done.then(() => changed), bookId, page);
}

/** The pages with marks: Map(bookId → pages). Keys only. */
export async function markedPages() {
  const keys = await tx(['marks'], 'readonly', (t) => reqP(t.objectStore('marks').getAllKeys()));
  const out = new Map();
  for (const k of keys) {
    const at = String(k).lastIndexOf('|');
    const id = k.slice(0, at);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(Number(k.slice(at + 1)));
  }
  return out;
}

/** How many pages of each book carry marks: Map(bookId → count). */
export async function countMarks() {
  return new Map([...(await markedPages())].map(([id, pages]) => [id, pages.length]));
}

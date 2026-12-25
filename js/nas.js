// Books from a folder beside this Folio, a NAS for instance (server/books.mjs). There may be thousands, so only what they
// are called and how thick they are comes along; a PDF is fetched when you open it, and stays from then on (an EPUB or a
// Kindle book is set in type then, typeset.js). Each folder is a bookcase of its own, what lies under it its sections. Nothing is ever written back.
//
// On a book: nas { id (in the folder), title, author (as the folder last had them) }, away: true while its PDF is not here; epub: it is
// one, or a Kindle book (while it is away its number of pages is a guess)

import { typeOf } from './ebook.js';

const KEPT = 'folio.nas';
const LOOSE = 'Books'; // what lies in no folder

/** gone: books you removed here; shelves: folder → its shelf here */
export function loadNas() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(KEPT));
  } catch {}
  return { gone: [], shelves: {}, ...v };
}
export function saveNas(link) {
  try {
    localStorage.setItem(KEPT, JSON.stringify(link));
  } catch {
    /* not remembered */
  }
}
/** You removed these: they don't come back by themselves. */
export function leaveOnNas(ids) {
  if (!ids.length) return;
  const link = loadNas();
  link.gone = [...new Set([...link.gone, ...ids])];
  saveNas(link);
}

/** What is in the folder: null if there is none, 'same' if it still is as in version `have`. Throws when it can't be read. */
export async function readNas(have = '') {
  const res = await fetch(`nas/library?have=${encodeURIComponent(have)}`, { cache: 'no-store' });
  if (res.status === 204) return 'same';
  if (!/json/.test(res.headers.get('content-type') || '')) return null; // (a plain web server)
  const body = await res.json();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

/** Have the folder looked through now. Resolves when that has begun. */
export async function askNas() {
  const res = await fetch('nas/refresh', { method: 'POST' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
}

export const nasUrl = (meta) => new URL(`nas/file/${meta.nas.id}`, location.href).href;
/** The picture an EPUB or a Kindle book has for its cover. */
export const nasCover = (meta) => new URL(`nas/cover/${meta.nas.id}`, location.href).href;

/** What it is about, as the folder has it. */
export async function askAbout(meta) {
  const res = await fetch(new URL(`nas/about/${meta.nas.id}`, location.href).href, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).blurb || '';
}

/** Its file, whole. `step` (0 … 1) as it comes in. */
export async function fetchFromNas(meta, step = () => {}) {
  const res = await fetch(nasUrl(meta), { cache: 'no-store' }).catch(() => {
    throw new Error('This book is on the NAS, which can’t be reached now');
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  const all = Number(res.headers.get('content-length')) || meta.size || 0;
  const parts = [];
  let got = 0;
  const from = res.body.getReader();
  for (;;) {
    const { done, value } = await from.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (all) step(Math.min(1, got / all));
  }
  if (all && got < all) throw new Error('The connection to the NAS broke off');
  return new Blob(parts, { type: typeOf(meta.fileName || '') });
}

// ------------------------------------------------------------------ where they stand
const names = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const initial = (s) => {
  const c = (s || '').trim().normalize('NFD').charAt(0).toUpperCase();
  return /\p{L}/u.test(c) ? c : '#';
};

/**
 * Which shelf and section each book gets: Map(book → { shelf, section }). The folder at the top is the shelf, those under it
 * the section. A folder that holds all the others says nothing and is passed over; and where there are very many with only a
 * few books each (a folder for every writer, as Calibre has them) they stand together by letter, each a section.
 */
export function placeNas(books) {
  let skip = 0;
  while (books.length && books.every((b) => b.dir.length > skip && b.dir[skip] === books[0].dir[skip]) && books.some((b) => b.dir.length > skip + 1)) skip++;
  const tops = new Map();
  for (const b of books) if (b.dir.length > skip) tops.set(b.dir[skip], (tops.get(b.dir[skip]) || 0) + 1);
  const crumbs = tops.size > 24 && [...tops.values()].reduce((a, n) => a + n, 0) / tops.size < 8;
  const out = new Map();
  for (const b of books) {
    const [top, ...rest] = b.dir.slice(skip);
    if (!top) out.set(b, { shelf: LOOSE, section: null });
    else if (crumbs) out.set(b, { shelf: initial(b.sort || top), section: [top, ...rest].join(' / ') });
    else out.set(b, { shelf: top, section: rest.join(' / ') || null });
  }
  return out;
}

/** The order in which they come to stand: folder by folder. */
export const byFolder = (a, b) => names.compare([...a.dir, ''].join('/'), [...b.dir, ''].join('/')) || names.compare(a.file, b.file);

/** Give a book the title and author the folder has now, unless you changed them here. True if that made a difference. */
export function nasNames(meta, book) {
  const was = meta.nas;
  if (was.title === book.title && was.author === book.author) return false;
  let changed = false;
  if (meta.title === was.title && meta.title !== book.title) (meta.title = book.title), (changed = true);
  if ((meta.author || '') === (was.author || '') && !meta.people && meta.author !== book.author) (meta.author = book.author), (changed = true);
  meta.nas = { ...was, title: book.title, author: book.author };
  return changed;
}

/** The place in a series and the tags it has in the folder, and which text goes with it (nas.said; nas.read: the one that is here). */
function nasAbout(meta, book) {
  const { nas } = meta;
  const [a, b] = [meta.series, book.series];
  const other = b ? !a || a.name !== b.name || a.index !== b.index : !!(a && nas.series);
  if (other && b) (meta.series = b), (nas.series = true);
  else if (other) delete meta.series, delete nas.series;
  const [x, y] = [meta.tags, book.tags];
  const tags = y ? !x || x.join('\n') !== y.join('\n') : !!(x && nas.tags);
  if (tags && y) (meta.tags = y), (nas.tags = true);
  else if (tags) delete meta.tags, delete nas.tags;
  const text = (nas.said || '') !== (book.said || '');
  if (text) nas.said = book.said;
  if (!book.said && nas.read) delete meta.blurb, delete nas.read;
  return { other, tags, text };
}

/**
 * What is different between the folder and the books here. Changes `metas` in place where a book is only called or lies
 * somewhere else.
 *   fresh   books that aren't here yet
 *   placed  [{ meta, book }] those that lie in another folder now, or were here already from elsewhere
 *   changed metas whose file is another one now, and that you never opened
 *   series  metas that got another place in a series
 *   tags    metas with other tags
 *   renamed, touched   metas: with another name; everything that wants saving
 *   lost    metas that are gone from the folder and that you never opened
 */
export function compareNas(metas, lib, gone = []) {
  const out = { fresh: [], placed: [], changed: [], series: [], tags: [], renamed: [], touched: [], lost: [] };
  const left = new Set(gone);
  const inFolder = new Map(lib.books.map((b) => [b.id, b]));
  const byId = new Map(metas.filter((m) => m.nas).map((m) => [m.nas.id, m]));
  const byPrint = new Map(metas.filter((m) => m.fingerprint).map((m) => [m.fingerprint, m]));
  for (const book of lib.books) {
    const mine = byId.get(book.id);
    if (mine) {
      const names = mine.nas.title !== book.title || mine.nas.author !== book.author;
      if (nasNames(mine, book)) out.renamed.push(mine);
      // (another edition under the same name; one you have opened stays as you know it)
      const other = mine.away && mine.fingerprint !== book.print;
      if (other) {
        Object.assign(mine, shapeOf(book));
        out.changed.push(mine);
      }
      const about = nasAbout(mine, book);
      if (about.other) out.series.push(mine);
      if (about.tags) out.tags.push(mine);
      if (names || other || about.other || about.tags || about.text) out.touched.push(mine);
      continue;
    }
    if (left.has(book.id)) continue;
    const same = byPrint.get(book.print);
    if (same) {
      // the same PDF twice in the folder: one is enough
      if (same.nas && (inFolder.has(same.nas.id) || same.fresh)) continue;
      const moved = !!same.nas;
      same.nas = { ...same.nas, id: book.id, title: moved ? same.nas.title : book.title, author: moved ? same.nas.author : book.author };
      const about = nasAbout(same, book);
      if (about.other) out.series.push(same);
      if (about.tags) out.tags.push(same);
      out.touched.push(same);
      if (moved && nasNames(same, book)) out.renamed.push(same);
      if (moved || !same.shelf) out.placed.push({ meta: same, book });
      continue;
    }
    out.fresh.push(book);
    byPrint.set(book.print, { nas: { id: book.id }, fresh: true });
  }
  // (an empty folder is more likely a NAS that isn't there than one without books)
  if (lib.complete && lib.books.length && !lib.shut) for (const m of metas) if (m.nas && m.away && !m.openedAt && !inFolder.has(m.nas.id) && !(m.bookmarks || []).length) out.lost.push(m);
  return out;
}

export const shapeOf = (b) => ({ pages: b.pages, aspect: b.aspect, pageW: b.pageW, pageH: b.pageH, size: b.size, fingerprint: b.print, fileName: b.file, epub: b.epub ? 1 : undefined });

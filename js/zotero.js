// Books from Zotero, where Folio is served beside a Zotero library (server/): which of its collections come in, as a
// shelf each, and the titles and authors Zotero has for them. Nothing is ever written back, and a book that is gone from
// Zotero stays here, with all you wrote in it.
//
// On a book: zotero { key (of the PDF), title, names (as Zotero last had them) }, people [{ family, given }]

const KEPT = 'folio.zotero';
export const LOOSE = '-'; // what is in no collection

/** follow: the collections that come in; gone: PDFs not to fetch again; shelves: collection → its shelf here */
export function loadLink() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(KEPT));
  } catch {}
  return { follow: [], gone: [], shelves: {}, ...v };
}
export function saveLink(link) {
  try {
    localStorage.setItem(KEPT, JSON.stringify(link));
  } catch {
    /* not remembered */
  }
}

/** You removed these: they don't come back by themselves. */
export function dontFetch(keys) {
  if (!keys.length) return;
  const link = loadLink();
  link.gone = [...new Set([...link.gone, ...keys])];
  saveLink(link);
}

/** The library beside this Folio; null if there is none. Throws when there is, but it can't be read. */
export async function readLibrary() {
  const res = await fetch('zotero/library', { cache: 'no-store' });
  if (!/json/.test(res.headers.get('content-type') || '')) return null; // (a plain web server)
  const body = await res.json();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

/** The collections as a tree, by name: [{ key, name, depth, books }], `books`: how many PDFs it has with all below it. */
export function collectionTree({ collections, books }) {
  const names = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const known = new Set(collections.map((c) => c.key));
  const below = new Map();
  for (const c of collections) {
    const up = known.has(c.parent) ? c.parent : null;
    if (!below.has(up)) below.set(up, []);
    below.get(up).push(c);
  }
  const out = [];
  const walk = (up, depth) => {
    const all = new Set();
    for (const c of (below.get(up) || []).sort((a, b) => names.compare(a.name, b.name))) {
      const row = { key: c.key, name: c.name, depth, books: 0 };
      out.push(row);
      const its = walk(c.key, depth + 1);
      for (const b of books) if (b.collections.includes(c.key)) its.add(b.key);
      row.books = its.size;
      for (const k of its) all.add(k);
    }
    return all;
  };
  walk(null, 0);
  const loose = books.filter((b) => !b.collections.some((k) => known.has(k))).length;
  if (loose) out.push({ key: LOOSE, name: 'In no collection', depth: 0, books: loose });
  return out;
}

/**
 * Where each book goes: the nearest collection above it that comes in is its shelf, those in between its section.
 * → Map(collection key → { name, books: [{ book, section }] })
 */
export function placeBooks({ collections, books }, follow) {
  const byKey = new Map(collections.map((c) => [c.key, c]));
  const wanted = new Set(follow);
  const out = new Map();
  for (const book of books) {
    const its = book.collections.filter((k) => byKey.has(k));
    let best = null;
    for (const k of its) {
      const between = [];
      const seen = new Set();
      for (let c = byKey.get(k); c && !seen.has(c.key); c = byKey.get(c.parent)) {
        if (wanted.has(c.key)) {
          if (!best || between.length > best.between.length) best = { key: c.key, name: c.name, between }; // (in several: where it is filed most precisely)
          break;
        }
        seen.add(c.key);
        between.unshift(c.name);
      }
    }
    if (!its.length && wanted.has(LOOSE)) best = { key: LOOSE, name: 'Zotero', between: [] };
    if (!best) continue;
    if (!out.has(best.key)) out.set(best.key, { name: best.name, books: [] });
    out.get(best.key).books.push({ book, section: best.between.join(' / ') || null });
  }
  return out;
}

const written = (people) => people.map((p) => [p.given, p.family].filter(Boolean).join(' ')).join('; ');

/**
 * Give a book the title and authors Zotero has. What you changed here yourself stays until it changes in Zotero.
 * True if anything is different now.
 */
export function takeNames(meta, book) {
  const was = meta.zotero || {};
  if (book.title == null) {
    // (a PDF on its own, without an item: Zotero knows no more than the file does)
    if (was.key === book.key) return false;
    meta.zotero = { key: book.key };
    return true;
  }
  const author = written(book.people);
  // (the same letters, but another surname: "Jan Van | den Broeck")
  const names = JSON.stringify(book.people);
  if (was.key === book.key && was.title === book.title && was.names === names) return false;
  if (was.title !== book.title) meta.title = book.title;
  if (was.names !== names) {
    meta.author = author;
    meta.people = book.people;
  }
  meta.zotero = { key: book.key, title: book.title, names };
  return true;
}

/** A PDF in Zotero as importFiles takes a file: fetched only when its turn comes. */
export function remoteFile(book) {
  return {
    name: book.file,
    type: 'application/pdf',
    size: 0,
    book,
    async arrayBuffer() {
      const res = await fetch(`zotero/file/${book.key}`, { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      this.size = buf.byteLength;
      return buf;
    },
  };
}

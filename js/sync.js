// The same marks, flags and places on every device, where Folio is served beside a place to keep them (server/notes.mjs).
//
// This device stays whole by itself: everything is written here first (store.js) and read here. Beside it lie, in a store
// of their own, a copy of what the server has (items) and what of it this device has taken in (seen); from those two and
// what is here now follows what to send and what to change (notes.js). So nothing has to be remembered when you are
// offline or the app is shut halfway: it is found again. The order matters: "seen" is only written when a change is really
// in the library, for what was seen and isn't there counts as taken away.
//
// Removing a book here takes nothing away elsewhere: when it comes back, so does what you wrote in it.

import { openPdf } from './pdfdoc.js';
import { bookOf, flagsOn, hash, joinFlags, joinMarks, joinPlace, keyOf, placeIn, printOf, rescale, sameFlags, sameMarks, samePlace, setFlags, setPlace } from './notes.js';
import * as store from './store.js';
import * as kept from './synced.js';

const REST = 30e3; // (ms) between two looks at what is new
const SOON = 2500; // … after a change here
const BATCH = 2e6; // characters sent at a time
const ROUNDS = 8;

class Away extends Error {} // the server can't be reached (or wants you to sign in again)

const pageItem = /^p(\d+)$/;
// (what was seen by a book that was removed and came back, or is another file now, doesn't count: all is taken in again)
const lifeOf = (meta) => `${keyOf(meta)}@${meta.addedAt || 0}`;

export class Sync {
  constructor(app) {
    this.app = app;
    this.todo = new Map(); // book id → { all, pages }: to be looked at
    this.whole = new Map(); // book id → its life (lifeOf) in which all of it was looked at
    this.later = new Set(); // book ids: your place there can't be moved just now
    this.on = null; // null: not known yet; false: there is no such server
    this.at = 0; // when all was in order last
    this.trouble = '';
    this.refused = new Set();
    this.changed = new Map(); // book id → { flags, place, marks, pages }
    this.ready = new Promise((r) => (this.isReady = r)); // the first look at the server is over
  }

  start() {
    store.watch((id, page) => {
      this.note(id, page);
      this.soon();
    });
    for (const m of this.app.metas) this.note(m.id);
    document.addEventListener('visibilitychange', () => this.now(!document.hidden));
    window.addEventListener('online', () => this.now());
    setInterval(() => !document.hidden && this.now(), REST);
    return this.now();
  }

  /** Something about this book has changed: a page's marks, or (no page) its flags or its place. */
  note(id, page = null) {
    let t = this.todo.get(id);
    if (!t) this.todo.set(id, (t = { pages: new Set() }));
    if (page != null) t.pages.add(page);
  }

  soon(ms = SOON) {
    if (this.on === false || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      this.now(false);
    }, ms);
  }

  /** `ask`: also what is new on the server. One at a time, also over several tabs. */
  now(ask = true) {
    if (this.on === false) return Promise.resolve();
    this.ask ||= ask;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const go = async () => {
      do {
        this.again = false;
        const pull = this.ask || !this.at;
        this.ask = false;
        await this.run(pull);
      } while (this.again && this.on);
    };
    const { locks } = navigator;
    this.running = (locks ? locks.request('folio-sync', go) : go())
      .catch((err) => {
        console.warn('sync', err);
        this.trouble = err.message || String(err);
      })
      .finally(() => {
        this.running = null;
        this.isReady();
        this.tell();
      });
    return this.running;
  }

  async run(pull) {
    let online = true;
    this.trouble = '';
    Object.assign(this, { lib: null, rev: 0 }, await kept.state());
    try {
      if (pull) await this.pull();
      this.on = true;
    } catch (err) {
      if (!(err instanceof Away)) throw err;
      if (this.on === false) return;
      online = false;
      this.trouble = err.message;
    }
    this.isReady();
    if (!this.lib) return; // (never been in touch yet)
    for (const id of this.later) this.note(id);
    this.later.clear();
    this.unsent = 0;
    for (let i = 0; i < ROUNDS && this.todo.size; i++) {
      const out = await this.round();
      this.unsent = out.length;
      if (!out.length) continue;
      for (const x of out) this.note(x.id, x.page); // (to be looked at again: taken in if it was sent, sent if it wasn't)
      if (!online) break;
      try {
        await this.push(out);
        this.unsent = 0;
      } catch (err) {
        if (!(err instanceof Away)) throw err;
        this.trouble = err.message;
        break;
      }
    }
    if (this.later.size && this.app.reader.phase !== 'reading') this.soon();
    if (!this.trouble) this.at = Date.now();
  }

  /** What has changed here goes to the app. */
  tell() {
    if (!this.changed.size) return;
    const { changed } = this;
    this.changed = new Map();
    this.app.synced(changed);
  }
  did(id, what) {
    this.changed.set(id, { ...this.changed.get(id), [what]: true });
  }

  // ---------------------------------------------------------------- the server
  async call(path, opts = {}) {
    let res;
    try {
      res = await fetch(`sync/${path}`, { cache: 'no-store', ...opts });
    } catch {
      throw new Away('Your server can’t be reached now');
    }
    return res;
  }
  async json(path, opts) {
    const res = await this.call(path, opts);
    const its = /json/.test(res.headers.get('content-type') || '');
    if (this.on === null && !this.lib && (res.status === 404 || (res.ok && !its))) this.on = false; // (a plain web server, or it doesn't keep notes)
    if (!its) throw new Away(res.status === 401 || res.status === 403 ? 'Sign in to your server again' : 'Your server can’t be reached now');
    const body = await res.json().catch(() => {
      throw new Away('Your server can’t be reached now');
    });
    if (!res.ok) throw Object.assign(new Away(body.error || `HTTP ${res.status}`), { status: res.status });
    return body;
  }

  async pull() {
    for (;;) {
      const got = await this.json(`changes?lib=${encodeURIComponent(this.lib || '')}&since=${this.rev}`);
      const other = got.lib !== this.lib;
      if (other) {
        // (the first time, or its notes were put back from a copy: all of both counts)
        this.whole.clear();
        for (const m of this.app.metas) this.note(m.id);
      }
      await kept.take(got.lib, got.rev, got.items, other);
      this.lib = got.lib;
      this.rev = got.rev;
      this.dirty(got.items);
      if (!got.more) return;
    }
  }

  /** Whose are these? */
  dirty(items) {
    if (!items.length) return;
    const byKey = new Map();
    for (const m of this.app.metas) for (const k of new Set([bookOf(m), keyOf(m)])) if (k) byKey.set(k, [...(byKey.get(k) || []), m.id]);
    for (const { book, item } of items)
      for (const id of byKey.get(book) || []) {
        const p = pageItem.exec(item);
        this.note(id, p ? Number(p[1]) : null);
      }
  }

  async push(out) {
    const list = out.map(({ book, item, base, v }) => ({ book, item, base, v }));
    while (list.length) {
      const batch = [];
      let size = 0;
      while (list.length && (!batch.length || size < BATCH)) {
        size += JSON.stringify(list[0]).length;
        batch.push(list.shift());
      }
      const body = JSON.stringify({ lib: this.lib, items: batch });
      let got;
      try {
        // (put away or closed: a small one still arrives)
        got = await this.json('changes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: document.hidden && body.length < 20e3 });
      } catch (err) {
        if (err.status === 409) this.ask = this.again = true;
        else if ((err.status === 413 || err.status === 400) && batch.length === 1) this.refused.add(`${batch[0].book}|${batch[0].item}`);
        throw err;
      }
      await kept.put(got.items.map((r, i) => ({ book: r.book, item: r.item, rev: r.rev, v: r.clash ? r.v : batch[i].v })).filter((r) => r.rev));
    }
  }

  // ---------------------------------------------------------------- one book after another
  /** Look at all there is to look at. → what is to be sent. */
  async round() {
    const todo = [...this.todo];
    const metas = new Map(this.app.metas.map((m) => [m.id, m]));
    const out = [];
    let have = null;
    while (todo.length) {
      const [id, t] = todo.shift();
      this.todo.delete(id);
      const meta = metas.has(id) && this.app.liveMeta(id);
      if (!meta) continue;
      try {
        const whole = this.whole.get(id);
        if (!whole || whole !== lifeOf(meta) || meta.epub) have ||= { items: await kept.keys(), seen: await kept.seenKeys(), pages: await store.markedPages() };
        await this.look(meta, t.pages, have, out);
      } catch (err) {
        this.note(id);
        for (const p of t.pages) this.note(id, p);
        if (!(err instanceof Away)) {
          for (const [k, x] of todo) for (const p of [null, ...x.pages]) this.note(k, p);
          throw err;
        }
        // (an e-book whose pages couldn't be had: the others go on)
        this.todo.delete(id);
        this.whole.delete(id);
        this.later.add(id);
        this.trouble = err.message;
      }
    }
    return out;
  }

  async look(meta, pages, have, out) {
    const { id } = meta;
    if (meta.epub && !(await this.set(meta, have))) return;
    const key = keyOf(meta);
    const life = lifeOf(meta);
    const items = new Set(['place', 'flags', ...[...pages].map((p) => `p${p}`)]);
    if (this.whole.get(id) !== life) {
      const all = [...(have.items.get(key) || []), ...(have.seen.get(id) || []), ...(have.pages.get(id) || []).map((p) => `p${p}`)];
      if (!all.length && !meta.openedAt && !(meta.bookmarks || []).length) return void this.whole.set(id, life);
      for (const i of all) items.add(i);
    }
    for (const item of items) {
      if (this.refused.has(`${key}|${item}`)) continue;
      const theirs = await kept.get(key, item);
      const seen = await kept.seen(id, life, item);
      const p = pageItem.exec(item);
      const send = p ? await this.page(meta, Number(p[1]), theirs, seen, life) : item === 'flags' ? await this.flags(meta, theirs, seen, life) : item === 'place' ? await this.place(meta, theirs, seen, life) : undefined;
      if (send !== undefined) out.push({ id, page: p ? Number(p[1]) : null, book: key, item, base: theirs ? theirs.rev : 0, v: send });
    }
    this.whole.set(id, life);
  }

  // Each of these: undefined if there is nothing to send, else the item as it should be on the server.

  async page(meta, n, theirs, seen, life) {
    const { id } = meta;
    const its = (theirs && theirs.v) || [];
    const was = seen && seen.v;
    const mine = await this.app.marksOn(id, n);
    const both = joinMarks(its, was, mine);
    if (!sameMarks(both, its)) return both.length ? both : null;
    if (!theirs || (seen && seen.rev === theirs.rev && sameMarks(mine, its))) return undefined;
    if (await this.app.changeMarks(id, n, (now) => joinMarks(its, was, now))) this.did(id, 'marks');
    await kept.saw(id, life, theirs, its.map(printOf));
    return undefined;
  }

  async flags(meta, theirs, seen, life) {
    const its = (theirs && theirs.v) || {};
    const was = seen && seen.v;
    const mine = flagsOn(meta);
    if (theirs && seen && seen.rev === theirs.rev && sameFlags(mine, was)) return undefined;
    const both = joinFlags(its, was, mine);
    if (!sameFlags(both, its)) return Object.keys(both).length ? both : null;
    if (!theirs) return undefined;
    await this.change(meta.id, 'flags', (m) => {
      const now = flagsOn(m);
      const next = joinFlags(its, was, now);
      if (sameFlags(now, next)) return false;
      setFlags(m, next);
      return true;
    });
    const like = { ...this.app.liveMeta(meta.id) };
    setFlags(like, its);
    await kept.saw(meta.id, life, theirs, flagsOn(like)); // (as they are counted here)
    return undefined;
  }

  async place(meta, theirs, seen, life) {
    const its = theirs && theirs.v;
    const was = seen && seen.v;
    const mine = placeIn(meta);
    const news = !!theirs && (!seen || seen.rev !== theirs.rev);
    if (theirs && !news && samePlace(mine, was)) return undefined;
    const both = joinPlace(its, was, mine, news);
    if (!both) return undefined;
    if (!its || !samePlace(both, its)) return both;
    if (!samePlace(mine, its)) {
      if (!this.app.canFollow(meta.id)) return void this.later.add(meta.id);
      await this.change(meta.id, 'place', (m) => {
        const now = placeIn(m);
        if (!samePlace(now, mine)) return false; // (you went on meanwhile)
        setPlace(m, its);
        this.app.follow(m.id);
        return true;
      });
    }
    const like = { ...this.app.liveMeta(meta.id) };
    setPlace(like, its);
    await kept.saw(meta.id, life, theirs, placeIn(like));
    return undefined;
  }

  /** Change a book as it is now, and be sure that it is the library's own that was changed. `fn(meta)`: did it change anything? */
  async change(id, what, fn) {
    for (;;) {
      const m = this.app.liveMeta(id);
      if (!m || !fn(m)) return;
      this.did(id, what);
      await store.putBook(m);
      if (this.app.liveMeta(id) === m) return;
    }
  }

  // ---------------------------------------------------------------- e-books: everywhere the same pages
  /** The way an e-book is set on the server: { id, pages, cover }, or undefined. */
  async setThere(meta) {
    const r = await kept.get(bookOf(meta), 'set');
    return r && r.v;
  }

  /**
   * Its pages as another device set them, to be used here too: { pdf, cover, id }, or null: there are none (yet), or they
   * can't be had.
   */
  async pagesFor(meta) {
    if (this.on === false) return null;
    await Promise.race([this.ready, new Promise((r) => setTimeout(r, 8000))]);
    const there = await this.setThere(meta).catch(() => null);
    if (!there) return null;
    try {
      return { ...there, pdf: await this.fetchSet(meta, there) };
    } catch (err) {
      console.warn('pages', meta.title, err);
      return null;
    }
  }
  async fetchSet(meta, there) {
    const res = await this.call(`pdf?key=${encodeURIComponent(`${bookOf(meta)}~${there.id}`)}`);
    if (!res.ok || !/pdf/.test(res.headers.get('content-type') || '')) throw new Away('The pages of an e-book could not be fetched');
    const pdf = await res.blob().catch(() => {
      throw new Away('Your server can’t be reached now');
    });
    return new Blob([pdf], { type: 'application/pdf' });
  }

  /**
   * See to it that an e-book has the same pages here as on the server. False if it isn't time for its marks yet. The first
   * device that opened it says how it is set; one where nothing was written in it yet takes that over.
   */
  async set(meta, have, again = false) {
    const { id } = meta;
    const book = bookOf(meta);
    const there = again || (have.items.get(book) || []).includes('set') ? await this.setThere(meta) : undefined;
    if (meta.away) {
      if (!there) return false;
      if (meta.set !== there.id) {
        // (how many pages it has was a guess until now)
        meta.set = there.id;
        meta.pages = there.pages;
        await store.putBook(meta);
        this.did(id, 'pages');
      }
      return true;
    }
    const wrote = !!(meta.bookmarks || []).length || !!(have.pages.get(id) || []).length || (await this.app.hasMarks(id));
    const place = placeIn(meta);
    if (!there && !wrote && !(place && place.page > 1)) return false;
    if (!meta.set) {
      const file = await store.getFile(id);
      if (!file) return false;
      meta.set = await setOf(file);
      await store.putBook(meta);
    }
    if (there && there.id === meta.set) return true;
    if (there && !wrote) {
      if (this.app.isReading(id)) {
        this.later.add(id);
        return false;
      }
      const pdf = await this.fetchSet(meta, there);
      if (this.app.isReading(id)) {
        this.later.add(id);
        return false;
      }
      const m = this.app.liveMeta(id);
      rescale(m, m.pages, there.pages);
      await store.replaceFile(id, pdf);
      m.set = there.id;
      delete m.nums; // (which numbers are printed on which pages)
      await this.app.takePages(m, pdf, there.cover);
      await store.putBook(m);
      this.did(id, 'pages');
      return true;
    }
    // both were written in: this one keeps its own pages, and its marks are kept apart
    if (there && [...(have.items.get(`${book}~${there.id}`) || [])].some((i) => i !== 'place')) return true;
    const file = await store.getFile(id);
    if (!file) return false;
    const res = await this.call(`pdf?key=${encodeURIComponent(keyOf(meta))}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file });
    if (!res.ok) throw new Away('The pages of an e-book could not be kept on the server');
    const theirs = await kept.get(book, 'set');
    await this.push([{ book, item: 'set', base: theirs ? theirs.rev : 0, v: { id: meta.set, pages: meta.pages, cover: meta.cut === 2 } }]);
    return again ? false : this.set(meta, have, true); // (another device may have been first)
  }
}

/** How a book was set: a print of where its words stand, from a dozen of its pages. */
async function setOf(file) {
  const doc = await openPdf(file);
  try {
    const n = doc.numPages;
    const said = [];
    for (const p of new Set(Array.from({ length: Math.min(12, n) }, (_, i) => 1 + Math.floor(((i + 0.5) * n) / Math.min(12, n))))) {
      const { items } = await (await doc.getPage(p)).getTextContent();
      const lines = new Map();
      for (const it of items) if (it.str && it.str.trim()) lines.set(Math.round(it.transform[5]), (lines.get(Math.round(it.transform[5])) || '') + it.str.replace(/\s+/g, ''));
      said.push([p, [...lines].sort((a, b) => b[0] - a[0]).map(([, s]) => s)]);
    }
    return `${n}-${hash(JSON.stringify(said))}`;
  } finally {
    doc.destroy();
  }
}

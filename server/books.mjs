// A folder of PDFs, EPUBs and Kindle books (a NAS, say), read only: which books are in it, what they are called and how thick
// they are, and the books themselves. Folder names stay as they are: Folio makes bookcases of them (js/nas.js).
//
// Looking into thousands of books over a network takes minutes, so it is done once, in the background and in a thread of
// its own (look.mjs), and what was found is kept in a file. Until a book has been looked into, it isn't in the list.

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { KINDS } from '../js/ebook.js';
import { readOpf } from '../js/epub.js';

const REST = 5 * 60e3; // (ms) between two walks through the folder
const AT_ONCE = 3; // books looked into at a time
const PATIENCE = 90e3; // (ms) for one book
const SAVE_EVERY = 200;
const V = 3; // of what is kept about a book
// (since 2 an e-book also says what it is about, since 3 its tags; where Calibre says so there is no need to look again)
const fits = (b, opf) => b.v === V || (!!b.about && !b.about.epub) || (b.v === 2 && (!!opf || !b.about));
// what a NAS and its computers leave lying about
const JUNK = /^(?:[.@#~]|\$RECYCLE\.BIN$|System Volume Information$|__MACOSX$|lost\+found$)/i;
const OTHERS = /\.(kfx|djvu|cbz|cbr|fb2)$/i;

export class BooksError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

const bare = (name) => name.replace(/\.[^.]*$/, '').toLowerCase().normalize();
const kindOf = (name) => KINDS.indexOf(name.replace(/^.*\./, '').toLowerCase());
/** A short mark that goes with what a book is about, so that it is asked for once. */
const markOf = (a) => (a && a.blurb ? (a.mark ||= createHash('sha256').update(a.blurb).digest('hex').slice(0, 8)) : '');
const idOf = (path) => createHash('sha256').update(path).digest('hex').slice(0, 16);

/**
 * Every PDF, EPUB and Kindle book under a folder: { files: [{ path, name, dir: [folders], opf? }], others: books of another
 * kind, shut: folders that may not be read }. Of a book that lies there in several kinds, only the best to read (KINDS).
 */
export async function walk(root) {
  const out = { files: [], others: 0, shut: 0 };
  const into = async (dir, parts) => {
    let list;
    try {
      list = await readdir(join(root, dir), { withFileTypes: true });
    } catch (err) {
      if (!parts.length) throw err;
      out.shut++;
      return;
    }
    const opf = list.some((e) => e.isFile() && e.name === 'metadata.opf') ? join(dir, 'metadata.opf') : null;
    const best = new Map();
    for (const e of list) {
      const kind = e.isFile() && !JUNK.test(e.name) ? kindOf(e.name) : -1;
      if (kind >= 0) best.set(bare(e.name), Math.min(kind, best.get(bare(e.name)) ?? kind));
    }
    for (const e of list) {
      if (JUNK.test(e.name)) continue;
      const path = join(dir, e.name);
      // (links are not followed: they may lead out of the folder, or round in a circle)
      if (e.isDirectory()) await into(path, [...parts, e.name]);
      else if (!e.isFile()) continue;
      else if (kindOf(e.name) > best.get(bare(e.name))) continue;
      else if (kindOf(e.name) >= 0) out.files.push({ path, name: e.name, dir: opf && parts.length ? parts.slice(0, -1) : parts, opf });
      else if (OTHERS.test(e.name)) out.others++;
    }
  };
  await into('', []);
  return out;
}

export class Books {
  constructor({ dir, cache = '' }) {
    this.dir = dir;
    this.cache = cache;
    this.known = null; // path → what is known about it
    this.list = [];
    this.byId = new Map();
    this.counts = { others: 0, shut: 0, unread: 0 };
    this.walked = 0;
    this.error = null;
    this.todo = 0;
    this.stamp = 0;
  }

  /** As far as it is known now; it is brought up to date behind the scenes. */
  library() {
    if (!this.busy && Date.now() - this.walked > REST) this.refresh();
    return {
      version: `${this.born ||= Date.now().toString(36)}-${this.stamp}`,
      complete: !this.error && this.walked > 0 && !this.busy,
      busy: !!this.busy,
      at: this.walked,
      left: this.todo,
      error: this.error,
      ...this.counts,
      books: this.list,
    };
  }

  /** Asked for by hand: at once (or once more, after the walk that is going on), and what couldn't be read is tried again. */
  again() {
    this.retry = true;
    if (this.busy) this.more = true;
    else this.refresh();
  }

  refresh() {
    return (this.busy ||= this.read()
      .catch((err) => {
        console.error(new Date().toISOString(), 'books', err.message);
        this.error = err.code === 'ENOENT' ? 'The folder with books is not there' : err.code === 'EACCES' ? 'The folder with books may not be read' : 'The folder with books can’t be read';
      })
      .finally(() => {
        this.busy = null;
        this.walked = Date.now();
        this.stamp++;
        if (this.more) {
          this.more = false;
          this.refresh();
        }
      }));
  }

  async read() {
    this.known ||= await this.recall();
    const { retry } = this;
    this.retry = false;
    const { files, others, shut } = await walk(this.dir);
    this.error = null;
    const now = new Map();
    const fresh = [];
    const opfs = new Map();
    const each = async (f) => {
      const s = await lstat(join(this.dir, f.path)).catch(() => null);
      if (!s) return;
      const was = this.known.get(f.path);
      const same = was && fits(was, f.opf) && !(retry && was.bad) && was.size === s.size && was.mtime === Math.floor(s.mtimeMs);
      const b = { ...f, size: s.size, mtime: Math.floor(s.mtimeMs), ...(same && { v: was.v, about: was.about, bad: was.bad }) };
      if (f.opf) {
        if (!opfs.has(f.opf)) opfs.set(f.opf, readFile(join(this.dir, f.opf), 'utf8').then(readOpf, () => null));
        b.calibre = await opfs.get(f.opf);
      }
      now.set(f.path, b);
      if (!same) fresh.push(b);
    };
    const queue = [...files];
    await Promise.all(Array.from({ length: 16 }, async () => {
      for (let f = queue.pop(); f; f = queue.pop()) await each(f);
    }));
    this.known = now;
    this.counts = { others, shut, unread: 0 };
    this.publish();
    fresh.sort((a, b) => a.path.localeCompare(b.path));
    if (!fresh.length) return;
    console.log(`Books: ${files.length} books, ${fresh.length} to look into`);
    this.todo = fresh.length;
    let done = 0;
    await lookInto(fresh.map((b) => join(this.dir, b.path)), async (i, res) => {
      const b = fresh[i];
      b.v = V;
      if (res.error) b.bad = res.error;
      else b.about = res;
      this.todo--;
      if (++done % 25 === 0) this.publish();
      if (done % SAVE_EVERY === 0) await this.keep();
    });
    this.todo = 0;
    this.publish();
    await this.keep();
    console.log(`Books: done, ${this.counts.unread} can’t be read`);
  }

  /** The list as the browser gets it. */
  publish() {
    const list = [];
    this.counts.unread = 0;
    this.byId = new Map();
    for (const b of this.known.values()) {
      if (b.bad) this.counts.unread++;
      if (!b.about) continue;
      const { title, author, sort, epub, pages, aspect, pageW, pageH, print } = b.about;
      const c = b.calibre || {};
      const series = b.calibre ? c.series : b.about.series; // (Calibre's word counts, also where it says nothing)
      const tags = b.calibre ? c.tags : b.about.tags;
      const said = markOf(c) || markOf(b.about);
      const id = idOf(b.path);
      this.byId.set(id, b);
      list.push({ id, file: b.name, dir: b.dir, title: c.title || title, author: c.author || author, ...((c.sort || sort) && { sort: c.sort || sort }), ...(series && { series }), ...(tags && { tags }), ...(said && { said }), ...(epub && { epub }), pages, aspect, pageW, pageH, size: b.size, print: `${print}:${b.size}` });
    }
    this.list = list;
    this.stamp++;
  }

  /** Where a book is, for the server to send. */
  file(id) {
    const b = this.byId.get(id);
    if (!b) throw new BooksError('No such book', 404);
    return { path: join(this.dir, b.path), size: b.size, epub: !!b.about.epub };
  }

  /** What it is about. */
  about(id) {
    const b = this.byId.get(id);
    if (!b) throw new BooksError('No such book', 404);
    return { blurb: (b.calibre && b.calibre.blurb) || b.about.blurb || '' };
  }

  async recall() {
    if (!this.cache) return new Map();
    try {
      const { of, books } = JSON.parse(await readFile(join(this.cache, 'books.json'), 'utf8'));
      return new Map(of === this.dir ? books.map((b) => [b.path, b]) : []);
    } catch {
      return new Map();
    }
  }

  async keep() {
    if (!this.cache) return;
    const books = [...this.known.values()].filter((b) => b.v).map(({ path, size, mtime, v, about, bad }) => ({ path, size, mtime, v, about, bad }));
    try {
      await mkdir(this.cache, { recursive: true });
      const to = join(this.cache, 'books.json');
      await writeFile(`${to}.new`, JSON.stringify({ of: this.dir, books }));
      await rename(`${to}.new`, to);
    } catch (err) {
      console.error('Books: what was found can’t be kept:', err.message);
    }
  }
}

/**
 * Look into books, a few at a time, in a thread of its own; `found(i, result)`. One that takes too long is given up, and so is
 * the thread: a broken file can keep it busy for ever.
 */
export async function lookInto(paths, found) {
  let at = 0;
  let worker = null;
  const running = new Map(); // i → { settle, timer }
  const drop = (why) => {
    const w = worker;
    worker = null;
    if (w) w.removeAllListeners(), w.on('error', () => {}), w.terminate();
    for (const { settle } of running.values()) settle(why);
  };
  const look = (i) =>
    new Promise((done) => {
      if (!worker) {
        worker = new Worker(new URL('./look.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
        worker.on('message', ({ i: n, ...res }) => running.get(n)?.settle(res));
        worker.on('error', () => drop(null));
        worker.on('exit', () => drop(null));
      }
      const timer = setTimeout(() => {
        settle({ error: 'It takes too long' });
        drop(null);
      }, PATIENCE);
      const settle = (res) => {
        clearTimeout(timer);
        running.delete(i);
        done(res);
      };
      running.set(i, { settle, timer });
      worker.postMessage({ i, path: paths[i], name: basename(paths[i]) });
    });
  const again = [];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (at < paths.length) {
      const i = at++;
      const res = await look(i);
      if (res) await found(i, res);
      else again.push(i); // (the thread fell over: by this one, or by one beside it)
    }
  }));
  for (const i of again) await found(i, (await look(i)) || { error: 'It can’t be read' });
  drop(null);
}

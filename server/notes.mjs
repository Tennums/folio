// What you wrote in your books and where you were in them, so that it is the same on every device and outlives any browser.
//
// It knows nothing of books: it keeps items, each a value under (book, item), and gives each change the next number (rev).
// A device asks for everything after the number it had last. It may only replace an item if it has seen it as it is now;
// otherwise it gets that back, joins the two and tries again (js/sync.js). What is gone stays as an item without a value,
// so that the other devices hear of it too.
//
// Beside it lie the e-books as they were set in type by the first device that opened them (a browser breaks lines in its
// own way): marks are places on a page, so all devices must have the same pages.

import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';

const AT_ONCE = 4e6; // characters in one answer (one item more may go over it)
const BODY = 32e6; // bytes in one request
const PDF = 600e6;

export class NotesError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const isName = (s) => typeof s === 'string' && s.length > 0 && s.length <= 300;

export class Notes {
  constructor(dir) {
    mkdirSync(dir, { recursive: true });
    this.pdfs = join(dir, 'typeset');
    const db = (this.db = new DatabaseSync(join(dir, 'notes.db')));
    // (an answer is only given when it is on the disk)
    db.exec(`PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS items (book TEXT NOT NULL, item TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, value TEXT, PRIMARY KEY (book, item));
      CREATE UNIQUE INDEX IF NOT EXISTS by_rev ON items (rev);
      CREATE TABLE IF NOT EXISTS about (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    this.one = db.prepare('SELECT rev, value FROM items WHERE book = ? AND item = ?');
    this.after = db.prepare('SELECT book, item, rev, value FROM items WHERE rev > ? ORDER BY rev');
    this.put = db.prepare('INSERT INTO items (book, item, rev, at, value) VALUES (?, ?, ?, ?, ?) ON CONFLICT (book, item) DO UPDATE SET rev = excluded.rev, at = excluded.at, value = excluded.value');
    const was = db.prepare("SELECT value FROM about WHERE name = 'lib'").get();
    if (was) this.lib = was.value;
    else this.renew();
    this.rev = db.prepare('SELECT MAX(rev) AS rev FROM items').get().rev || 0;
  }

  /** Another library, as far as the devices know: each gives all it has again, and nothing is taken for removed. */
  renew() {
    this.lib = randomUUID();
    this.db.prepare("INSERT OR REPLACE INTO about (name, value) VALUES ('lib', ?)").run(this.lib);
  }

  /** What has changed since: { lib, rev, items: [{ book, item, rev, v }], more }. */
  since(lib, rev) {
    // (a device that has seen more than there is: an older copy was put back here)
    if (lib === this.lib && rev > this.rev) this.renew();
    if (lib !== this.lib) rev = 0;
    const items = [];
    let size = 0;
    let more = false;
    for (const { value, ...it } of this.after.iterate(rev)) {
      if (size > AT_ONCE) {
        more = true;
        break;
      }
      size += (value || '').length + 100;
      items.push({ ...it, v: value == null ? null : JSON.parse(value) });
    }
    return { lib: this.lib, rev: items.length ? items[items.length - 1].rev : rev, items, more };
  }

  /**
   * Take in changes: [{ book, item, base (the rev it was made from, 0: none), v (null: gone) }], all or none written.
   * → { lib, items: [{ book, item, rev }, or, not taken: { book, item, rev, v (as it is here), clash: true }] }
   */
  take({ lib, items } = {}) {
    if (!Array.isArray(items) || !items.every((x) => x && isName(x.book) && isName(x.item) && Number.isInteger(x.base) && x.v !== undefined)) throw new NotesError('Not a list of changes');
    if (lib !== this.lib) throw new NotesError('Another library', 409);
    const now = Date.now();
    let { rev } = this;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = items.map(({ book, item, base, v }) => {
        const cur = this.one.get(book, item);
        if ((cur ? cur.rev : 0) !== base) return { book, item, rev: cur ? cur.rev : 0, v: cur && cur.value != null ? JSON.parse(cur.value) : null, clash: true };
        this.put.run(book, item, ++rev, now, v === null ? null : JSON.stringify(v));
        return { book, item, rev };
      });
      this.db.exec('COMMIT');
      this.rev = rev;
      return { lib: this.lib, items: out };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Where the pages of a book are kept. */
  pdf(key) {
    if (!isName(key)) throw new NotesError('Which book?');
    return join(this.pdfs, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.pdf`);
  }

  async keepPdf(key, stream) {
    const to = this.pdf(key);
    await mkdir(this.pdfs, { recursive: true });
    const part = `${to}.${randomUUID()}.part`;
    let size = 0;
    let head = '';
    const measure = new Transform({
      transform(chunk, _, done) {
        size += chunk.length;
        if (head.length < 5) head += chunk.toString('latin1', 0, 5);
        done(size > PDF ? new NotesError('Too large', 413) : null, chunk);
      },
    });
    try {
      await pipeline(stream, measure, createWriteStream(part, { flush: true }));
      if (!head.startsWith('%PDF-')) throw new NotesError('Not a PDF');
      await rename(part, to);
    } catch (err) {
      await rm(part, { force: true });
      throw err;
    }
  }

  close() {
    this.db.close();
  }
}

/** The JSON somebody sent. */
export async function bodyOf(req) {
  const parts = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > BODY) throw new NotesError('Too large', 413);
    parts.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new NotesError('Not JSON');
  }
}

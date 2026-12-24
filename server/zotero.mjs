// Zotero, read only: which PDFs, EPUBs and Kindle books are in the library, what Zotero knows about them, and the PDFs themselves.
// The API key stays here; the browser never sees it.

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { unzip } from '../js/zip.js';

const PAGE = 100;
const AT_ONCE = 4; // (as many as Zotero allows)
const TRIES = 5;
const KEY = /^[A-Z0-9]{8}$/;

export class ZoteroError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

// ------------------------------------------------------------------ what an item says
/** Zotero keeps a little markup in titles (<i>, <sub>, <span class="nocase">): only its text is wanted. */
export const plain = (s) =>
  String(s || '')
    .replace(/<\/?(?:i|b|sub|sup|sc|span)(?:\s[^<>]*)?>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Its title; court cases, statutes and e-mails keep theirs under another name. */
export const titleOf = (d) => plain(d.title || d.caseName || d.nameOfAct || d.subject);

const SECONDARY = new Set(['editor', 'seriesEditor', 'translator', 'contributor', 'bookAuthor', 'reviewedAuthor', 'commenter', 'counsel', 'recipient', 'castMember', 'producer', 'scriptwriter', 'wordsBy', 'guest', 'attorneyAgent', 'cosponsor']);
/**
 * Who made it: its authors; for what has none, those its kind has instead (a film's director, a map's cartographer);
 * then its editors; then whoever is named first. → [{ family, given }], an institution without `given`.
 */
export function peopleOf(d) {
  const all = d.creators || [];
  const has = (t) => all.some((c) => c.creatorType === t);
  const own = all.find((c) => !SECONDARY.has(c.creatorType));
  const type = has('author') ? 'author' : own ? own.creatorType : has('editor') ? 'editor' : all[0] && all[0].creatorType;
  return all
    .filter((c) => c.creatorType === type)
    .map((c) => (c.lastName ? { family: plain(c.lastName), given: plain(c.firstName) } : { family: plain(c.name || c.firstName), given: '' }))
    .filter((p) => p.family);
}

/**
 * What else a reference names: { item (its key), in (the journal or book it stands in), volume, issue, publisher, year }, as
 * far as Zotero has them.
 */
export function sourceOf(d) {
  const about = {
    item: d.key,
    in: plain(d.publicationTitle || d.bookTitle || d.proceedingsTitle || d.encyclopediaTitle || d.dictionaryTitle || d.websiteTitle || d.blogTitle || d.reporter || d.code),
    volume: plain(d.volume || d.reporterVolume || d.codeVolume),
    issue: plain(d.issue),
    publisher: plain(d.publisher || d.university || d.institution || d.court),
    // (a date is written in any way at all: "12 mei 2019", "2019-05-12", "ca. 1890")
    year: (/(?<!\d)(?:1\d|20)\d\d(?!\d)/.exec(d.date || d.dateDecided || d.dateEnacted || d.issueDate || '') || [''])[0],
  };
  return Object.fromEntries(Object.entries(about).filter(([, v]) => v));
}

const BOOK = /\.(pdf|epub|mobi|azw3?)$/i;
const kindOf = (d) => (BOOK.exec(d.filename || '') || ['', /epub/i.test(d.contentType) ? 'epub' : /mobipocket/i.test(d.contentType) ? 'mobi' : 'pdf'])[1].toLowerCase();
const isBook = (d) => d.itemType === 'attachment' && (d.contentType === 'application/pdf' || BOOK.test(d.filename || '') || kindOf(d) !== 'pdf');

/** All items and collections, as Zotero gives them → what Folio needs. */
export function digest(items, collections) {
  const byKey = new Map(items.map((d) => [d.key, d]));
  const pdfs = items.filter(isBook).sort((a, b) => String(a.dateAdded).localeCompare(String(b.dateAdded)) || a.key.localeCompare(b.key));
  const books = [];
  const withOne = new Set(); // items whose first PDF has been seen
  let linked = 0;
  for (const a of pdfs) {
    if (a.linkMode === 'linked_file') {
      linked++; // (only a path on some computer: Zotero never uploads those)
      continue;
    }
    if (!['imported_file', 'imported_url'].includes(a.linkMode)) continue;
    const item = a.parentItem ? byKey.get(a.parentItem) : null;
    if (a.parentItem && !item) continue; // (its item is in the bin)
    let title = item ? titleOf(item) : '';
    if (title && withOne.has(item.key)) title += ` (${plain(a.title).replace(BOOK, '') || kindOf(a).toUpperCase()})`; // a second file: an appendix, say
    if (item) withOne.add(item.key);
    books.push({
      key: a.key,
      file: a.filename || `${a.key}.${kindOf(a)}`,
      title: title || null, // null: Zotero doesn't know, Folio reads the PDF itself
      people: item ? peopleOf(item) : [],
      about: item ? sourceOf(item) : null,
      collections: (item || a).collections || [],
    });
  }
  return {
    collections: collections.map((c) => ({ key: c.key, name: c.name, parent: c.parentCollection || null })),
    books,
    linked,
  };
}

// ------------------------------------------------------------------ the library
export class Zotero {
  constructor({ key, group = '', api = 'https://api.zotero.org', webdav = null, storage = '' }) {
    this.key = key;
    this.group = group;
    this.api = api.replace(/\/+$/, '');
    this.webdav = webdav && webdav.url ? { ...webdav, url: webdav.url.replace(/\/+$/, '').replace(/\/zotero$/, '') } : null;
    this.storage = storage;
    this.calm = 0; // not before then (Zotero asked for some rest)
    this.kept = null; // { version, items: Map(key → item), data }
  }

  async ask(path, headers = {}) {
    let last = '';
    for (let i = 0; i < TRIES; i++) {
      const wait = (this.calm - Date.now()) / 1000;
      if (wait > 0) await sleep(wait);
      let res;
      try {
        // (Authorization, not Zotero-API-Key: fetch drops it when a file's request is sent on to another host)
        res = await fetch(this.api + path, { headers: { 'Zotero-API-Version': '3', Authorization: `Bearer ${this.key}`, ...headers } });
      } catch (err) {
        last = (err.cause && err.cause.code) || err.message;
        await sleep(2 ** i * 0.5);
        continue;
      }
      const rest = parseInt(res.headers.get('backoff') || res.headers.get('retry-after') || '0', 10);
      if (rest > 0) this.calm = Math.max(this.calm, Date.now() + rest * 1000);
      if (res.status !== 429 && res.status < 500) return res;
      last = `HTTP ${res.status}`;
      await res.body?.cancel();
      if (!rest) await sleep(2 ** i * 0.5);
    }
    throw new ZoteroError(`Zotero doesn't answer (${last})`);
  }

  async json(path, headers) {
    const res = await this.ask(path, headers);
    if (res.status === 403) throw new ZoteroError('Zotero refuses the API key');
    if (res.status === 304) return { res, body: null };
    if (!res.ok) throw new ZoteroError(`Zotero: HTTP ${res.status}`);
    return { res, body: await res.json() };
  }

  /** /users/123 or /groups/456 */
  async prefix() {
    if (this.group) return `/groups/${this.group}`;
    if (!this.user) {
      const { body } = await this.json('/keys/current');
      this.user = body.userID;
    }
    return `/users/${this.user}`;
  }

  /** Every page of a list. */
  async all(path) {
    const sep = path.includes('?') ? '&' : '?';
    const at = (start) => this.json(`${path}${sep}format=json&limit=${PAGE}&start=${start}`);
    const first = await at(0);
    const total = parseInt(first.res.headers.get('total-results') || '0', 10);
    const pages = [first.body];
    const starts = [];
    for (let s = PAGE; s < total; s += PAGE) starts.push(s);
    const run = async () => {
      for (let s = starts.shift(); s != null; s = starts.shift()) pages[s / PAGE] = (await at(s)).body;
    };
    await Promise.all(Array.from({ length: AT_ONCE }, run));
    return { version: first.res.headers.get('last-modified-version'), list: pages.flat().map((x) => x.data) };
  }

  /** The library as it is now. Read anew only when something in it changed. */
  library() {
    return (this.reading ||= this.read().finally(() => (this.reading = null)));
  }

  async read() {
    const at = await this.prefix();
    if (this.kept) {
      const { body } = await this.json(`${at}/items?limit=1&format=json`, { 'If-Modified-Since-Version': this.kept.version });
      if (!body) return this.kept.data;
    }
    // (the items' version is the one kept: a change made meanwhile is found next time)
    const { version, items } = this.kept ? await this.changed(at) : await this.everything(at);
    const collections = await this.all(`${at}/collections`);
    this.kept = { version, items, data: { ...digest([...items.values()], collections.list), at: this.group ? `groups/${this.group}` : 'library' } };
    return this.kept.data;
  }

  async everything(at) {
    const { version, list } = await this.all(`${at}/items?itemType=-annotation`);
    return { version, items: new Map(list.map((d) => [d.key, d])) };
  }

  /** The items as they were, with what was changed, binned and deleted since. */
  async changed(at) {
    const since = this.kept.version;
    const { version, list } = await this.all(`${at}/items?itemType=-annotation&includeTrashed=1&since=${since}`);
    const { body: gone } = await this.json(`${at}/deleted?since=${since}`);
    const items = new Map(this.kept.items);
    for (const d of list) {
      if (d.deleted) items.delete(d.key);
      else items.set(d.key, d);
    }
    for (const key of gone.items || []) items.delete(key);
    return { version, items };
  }

  /** One PDF → { stream, size? }. From the folder if there is one, then Zotero's storage, then WebDAV. */
  async file(key) {
    if (!KEY.test(key)) throw new ZoteroError('No such file', 404);
    const { books } = this.kept ? this.kept.data : await this.library();
    const book = books.find((b) => b.key === key);
    if (!book) throw new ZoteroError('No such file', 404);
    return (await this.fromFolder(book)) || (await this.fromZotero(book)) || (await this.fromWebdav(book)) || Promise.reject(new ZoteroError('The PDF is not in the Zotero storage', 404));
  }

  async fromFolder({ key }) {
    if (!this.storage) return null;
    const dir = join(this.storage, key); // (named after its key, which is letters and digits only)
    const name = (await readdir(dir).catch(() => [])).find((n) => BOOK.test(n) && !n.startsWith('.'));
    if (!name) return null;
    const s = await stat(join(dir, name));
    return s.isFile() ? { stream: createReadStream(join(dir, name)), size: s.size } : null;
  }

  async fromZotero({ key }) {
    const res = await this.ask(`${await this.prefix()}/items/${key}/file`);
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) return null;
      throw new ZoteroError(res.status === 403 ? 'The API key may not read files' : `Zotero: HTTP ${res.status}`);
    }
    return { stream: Readable.fromWeb(res.body), size: parseInt(res.headers.get('content-length') || '0', 10) || undefined };
  }

  /** On WebDAV every attachment is a ZIP of its own. */
  async fromWebdav({ key }) {
    if (!this.webdav) return null;
    const { url, user, password } = this.webdav;
    const res = await fetch(`${url}/zotero/${key}.zip`, { headers: user ? { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` } : {} }).catch((err) => {
      throw new ZoteroError(`WebDAV doesn't answer (${(err.cause && err.cause.code) || err.message})`);
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) return null;
      throw new ZoteroError(`WebDAV: HTTP ${res.status}`);
    }
    const parts = await unzip(await res.blob());
    const pdf = [...parts].find(([name]) => BOOK.test(name)) || [...parts][0];
    return pdf ? { stream: Readable.fromWeb(pdf[1].stream()), size: pdf[1].size } : null;
  }
}

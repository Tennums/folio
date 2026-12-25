// What is in a Kindle book: MOBI, AZW, AZW3. It comes out as an EPUB does (epub.js), so that everything after it needn't know
// the difference. No DOM: the server reads them too.
//
// The file is a row of records, as on a Palm Pilot: the first says what the rest are, then comes the text, squeezed, then
// lists and pictures. There are two kinds. The older one (MOBI 6) is one long web page, where a link says how many bytes from
// its beginning it leads to. The newer one (KF8, an AZW3) is an EPUB taken apart: every chapter a skeleton, with the pieces
// that go into it. Many files hold the same book in both; then the newer is read.

import { blurbOf, pictureOf, plainText, tagsOf } from './epub.js';

const NONE = 0xffffffff;
const COMING = 64; // records of text fetched at a time

/** Bytes as a string, a letter to a byte, and back: so that places counted in bytes stay right while text is put in. */
function letters(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
  return s;
}
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function joined(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  return out;
}

// ------------------------------------------------------------------ squeezed text
/** PalmDOC: bytes as they are, a space with a letter, or "what stood so far back, so many of them". */
function unsqueeze(b) {
  let out = new Uint8Array(8192);
  let n = 0;
  const put = (c) => {
    if (n === out.length) out = joined([out, new Uint8Array(n)]);
    out[n++] = c;
  };
  for (let i = 0; i < b.length; ) {
    const c = b[i++];
    if (c >= 1 && c <= 8) for (let k = 0; k < c && i < b.length; k++) put(b[i++]);
    else if (c < 0x80) put(c);
    else if (c >= 0xc0) put(32), put(c ^ 0x80);
    else {
      const v = (c << 8) | b[i++];
      const back = (v >> 3) & 0x7ff;
      if (!back || back > n) break; // (broken)
      for (let k = (v & 7) + 3; k > 0; k--) put(out[n - back]);
    }
  }
  return out.subarray(0, n);
}

/** HUFF/CDIC: codes for whole phrases from a book of phrases, which are squeezed in the same way themselves. */
function phraseBook(huff, cdics) {
  const v = view(huff);
  if (tag(huff, 0) !== 'HUFF') throw new Error('This Kindle book is damaged');
  const [quick, slow] = [v.getUint32(8), v.getUint32(12)];
  const top = (code, len) => (code + 1) * 2 ** (32 - len) - 1;
  const first = Array.from({ length: 256 }, (_, i) => {
    const e = v.getUint32(quick + 4 * i);
    return { len: e & 31, done: !!(e & 128), max: top(e >>> 8, e & 31) };
  });
  const min = [0];
  const max = [0];
  for (let len = 1; len <= 32; len++) {
    min[len] = v.getUint32(slow + 8 * (len - 1)) * 2 ** (32 - len);
    max[len] = top(v.getUint32(slow + 8 * (len - 1) + 4), len);
  }
  const phrases = [];
  for (const c of cdics) {
    const d = view(c);
    const count = Math.min(2 ** d.getUint32(12), d.getUint32(8) - phrases.length);
    for (let i = 0; i < count; i++) {
      const at = 16 + d.getUint16(16 + 2 * i);
      const len = d.getUint16(at);
      phrases.push({ bytes: c.subarray(at + 2, at + 2 + (len & 0x7fff)), plain: !!(len & 0x8000) });
    }
  }
  const read = (b, depth = 0) => {
    const out = [];
    let size = 0;
    const all = b.length * 8;
    for (let bit = 0; bit < all; ) {
      const i = bit >> 3;
      const s = bit & 7;
      const word = (((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) << s) | ((b[i + 4] || 0) >> (8 - s));
      const code = word >>> 0;
      let { len, done, max: high } = first[code >>> 24];
      if (!done) {
        while (len < 32 && code < min[len]) len++;
        high = max[len];
      }
      bit += len;
      if (!len || bit > all) break;
      const p = phrases[Math.floor((high - code) / 2 ** (32 - len))];
      if (!p || depth > 24 || (size += p.bytes.length) > 1 << 20) throw new Error('This Kindle book is damaged');
      if (!p.plain) (p.bytes = read(p.bytes, depth + 1)), (p.plain = true);
      out.push(p.bytes);
    }
    return joined(out);
  };
  return read;
}

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const tag = (b, at) => (b.length >= at + 4 ? String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]) : '');

/** What hangs on after the text of a record: `flags` say which things do, each with its own length at its end. */
function trimmed(b, flags) {
  let end = b.length;
  for (let f = flags >> 1; f; f >>= 1) {
    if (!(f & 1)) continue;
    let size = 0;
    for (let i = Math.max(0, end - 4); i < end; i++) size = b[i] & 0x80 ? b[i] & 0x7f : (size << 7) | (b[i] & 0x7f);
    end = Math.max(0, end - size);
  }
  if (flags & 1 && end) end = Math.max(0, end - (b[end - 1] & 3) - 1);
  return b.subarray(0, end);
}

// ------------------------------------------------------------------ its lists
/** A number in as many bytes as it needs, seven bits in each, the last one marked: [value, where it ends]. */
function number(b, at) {
  let v = 0;
  for (let k = 0; k < 5 && at < b.length; k++) {
    const c = b[at++];
    v = v * 128 + (c & 0x7f);
    if (c & 0x80) break;
  }
  return [v, at];
}
const bits = (v) => (v ? (v & 1) + bits(v >> 1) : 0);

/** An index: [{ name, of: { tag: [values] } }], and the words it refers to: said(offset). */
async function list(rec, at, decode) {
  const head = await rec(at);
  if (tag(head, 0) !== 'INDX') return { rows: [], said: () => '' };
  const h = view(head);
  const count = h.getUint32(24);
  const words = await Promise.all(Array.from({ length: Math.min(h.getUint32(52), 0xffff) }, (_, i) => rec(at + 1 + count + i)));
  const x = h.getUint32(4);
  const kinds = [];
  if (tag(head, x) !== 'TAGX') return { rows: [], said: () => '' };
  for (let i = x + 12; i + 4 <= Math.min(head.length, x + h.getUint32(x + 4)); i += 4) kinds.push(head.subarray(i, i + 4));
  const control = h.getUint32(x + 8);
  const rows = [];
  for (let r = 0; r < count; r++) {
    const b = await rec(at + 1 + r);
    const v = view(b);
    const starts = v.getUint32(20);
    for (let i = 0, n = v.getUint32(24); i < n; i++) {
      const from = v.getUint16(starts + 4 + 2 * i);
      const name = letters(b.subarray(from + 1, from + 1 + b[from]));
      const till = i + 1 < n ? v.getUint16(starts + 6 + 2 * i) : Math.min(starts, b.length);
      if (till <= from) throw new Error('This Kindle book is damaged');
      let c = from + 1 + b[from];
      let p = c + control;
      const todo = [];
      for (const [t, each, mask, end] of kinds) {
        if (end & 1) {
          c++;
          continue;
        }
        const value = b[c] & mask;
        if (!value) continue;
        if (value === mask && bits(mask) > 1) {
          const [size, next] = number(b, p);
          p = next;
          todo.push([t, null, size]);
        } else todo.push([t, each * (value / (mask & -mask)), 0]);
      }
      const of = {};
      for (const [t, many, size] of todo) {
        const values = (of[t] = []);
        const stop = p + size;
        while (p < till && (many === null ? p < stop : values.length < many)) {
          const [value, next] = number(b, p);
          values.push(value);
          p = next;
        }
      }
      rows.push({ name, of });
    }
  }
  const said = (offset) => {
    const b = words[offset >> 16];
    if (!b) return '';
    const [size, from] = number(b, offset & 0xffff);
    return plainText(decode(b.subarray(from, from + size)));
  };
  return { rows, said };
}

// ------------------------------------------------------------------ places in the text
/** What stands in a file, and names for the places in it that are linked to. */
class Part {
  constructor(path, start, html) {
    Object.assign(this, { path, start, html, edits: [], named: new Map() });
    const body = /<body\b[^>]*>/i.exec(html);
    this.body = body ? body.index + body[0].length : 0;
  }
  /** The link to a place: a tag there gets a name, unless it has one. */
  link(at) {
    if (at <= this.body || at >= this.html.length) return this.path;
    const { html, named } = this;
    let open = html.lastIndexOf('<', at);
    const close = open < 0 ? -1 : html.indexOf('>', open);
    if (close < at) open = -1; // (in the middle of words)
    const key = open < 0 ? at : open;
    if (!named.has(key)) {
      const t = open < 0 ? '' : html.slice(open, close + 1);
      const own = /\sid\s*=\s*["']([\w.:-]+)["']/i.exec(t);
      let id = own ? own[1] : `at${this.start + key}`;
      if (/^<mbp:/i.test(t)) id = '';
      else if (!own) {
        const is = /^<[a-z][\w]*/i.exec(t);
        if (is && !/\sid\s*=/i.test(t)) this.edits.push([open + is[0].length, ` id="${id}"`]);
        else this.edits.push([key, `<a id="${id}"></a>`]);
      }
      named.set(key, id);
    }
    const id = named.get(key);
    return id ? `${this.path}#${id}` : this.path;
  }
  /** With the names put in. */
  text() {
    let out = '';
    let at = 0;
    for (const [to, s] of this.edits.sort((a, b) => a[0] - b[0])) (out += this.html.slice(at, to) + s), (at = to);
    return out + this.html.slice(at);
  }
}

/** Which part a place is in. */
function partAt(parts, at) {
  let [lo, hi] = [0, parts.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (parts[mid].start <= at) lo = mid;
    else hi = mid - 1;
  }
  return parts[lo];
}

const escaped = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** A table of contents as an EPUB has it: [{ title, href, depth }]. */
function ncxOf(entries) {
  let out = '';
  let open = 0;
  for (const { title, href, depth } of entries) {
    const d = Math.min(depth, open); // (never two deeper at once)
    for (; open > d; open--) out += '</navPoint>';
    out += `<navPoint><navLabel><text>${escaped(title)}</text></navLabel><content src="${escaped(href)}"/>`;
    open++;
  }
  return `<ncx><navMap>${out}${'</navPoint>'.repeat(open)}</navMap></ncx>`;
}

const name4 = (n) => String(n).padStart(4, '0');
const picturePath = (n) => `picture${name4(n)}`;

// ------------------------------------------------------------------ the older kind
/** A length as these say it: "1em", "5%", or a bare number of pixels. */
const length = (v) => (/^-?[\d.]+$/.test(v) ? `${v}px` : /^-?[\d.]+(em|ex|pt|px|%|in|cm|mm)$/i.test(v) ? v : null);
const attr = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3]).trim() : null;
};

/** One long page → a file for every piece between two page breaks. */
function older(raw, contents) {
  const parts = [];
  const add = (from, to) => parts.push(new Part(`part${name4(parts.length)}.html`, from, raw.slice(from, to)));
  let from = 0;
  for (const m of raw.matchAll(/<mbp:pagebreak\b[^>]*>/gi)) {
    // (nothing on it yet: the next goes on it)
    if (!/<img\b/i.test(raw.slice(from, m.index)) && !raw.slice(from, m.index).replace(/<head\b[\s\S]*?<\/head>|<[^>]*>|&nbsp;|\s/gi, '')) continue;
    add(from, m.index);
    from = m.index;
  }
  add(from, raw.length);
  const link = (at) => {
    const p = partAt(parts, at);
    return p.link(at - p.start);
  };
  const LINK = /<a\b[^>]*?\sfilepos\s*=\s*["']?(\d+)[^>]*>/gi;
  let toc = contents.map(({ of, title, depth }) => ({ title, depth, href: link((of[1] || [0])[0]) }));
  if (!toc.length) {
    // (its contents are only a page with links, which it does point out)
    const guide = (raw.match(/<reference\b[^>]*>/gi) || []).find((t) => /\btype\s*=\s*["']?toc\b/i.test(t));
    const at = guide && Number(attr(guide, 'filepos'));
    if (at) {
      const p = partAt(parts, at);
      for (const m of p.html.slice(at - p.start).matchAll(new RegExp(`${LINK.source}([\\s\\S]*?)</a>`, 'gi'))) toc.push({ title: m[2].replace(/<[^>]*>/g, ' '), depth: 0, href: link(Number(m[1])), raw: true });
    }
  }
  const to = new Map();
  for (const [, at] of raw.matchAll(LINK)) if (!to.has(at)) to.set(at, link(Number(at)));
  const finish = (html) =>
    html
      .replace(/<head\b[\s\S]*?<\/head>|<\/?(?:html|body|guide|reference|mbp:[\w-]+)\b[^>]*>/gi, '')
      .replace(LINK, (t, at) => t.replace(/\sfilepos\s*=\s*["']?\d+["']?/i, ` href="${to.get(at)}"`))
      .replace(/<img\b([^>]*)>/gi, (t, a) => {
        const n = parseInt(attr(a, 'hirecindex') || attr(a, 'recindex') || attr(a, 'lowrecindex'), 10);
        return n ? `<img src="${picturePath(n)}"${a}>` : t;
      })
      // (the space above it and how far its first line stands in)
      .replace(/<(p|div|blockquote|h[1-6]|li)\b([^>]*)>/gi, (t, tagName, a) => {
        const css = [['height', 'margin-top'], ['width', 'text-indent']].map(([k, prop]) => [prop, length(attr(a, k) || '')]).filter(([, v]) => v);
        return css.length && attr(a, 'style') === null ? `<${tagName} style="${css.map((c) => c.join(':')).join(';')}"${a}>` : t;
      });
  const texts = parts.map((p) => [p.path, `<html><head><style>p{margin:0;text-indent:1.2em}</style></head><body>${finish(p.text())}</body></html>`]);
  return { texts, toc };
}

// ------------------------------------------------------------------ the newer kind
const SVG = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg\b/i;
const base32 = (s) => parseInt(s, 32);
const POS = /kindle:pos:fid:([0-9a-v]{4}):off:([0-9a-v]{10})/gi;

async function newer(raw, rec, h, contents) {
  // the text, and beside it the style sheets and drawings
  let flows = [raw];
  if (h.fdst !== NONE) {
    const b = await rec(h.fdst);
    if (tag(b, 0) === 'FDST') {
      const v = view(b);
      flows = Array.from({ length: Math.min(v.getUint32(8), (b.length - 12) >> 3) }, (_, i) => raw.slice(v.getUint32(12 + 8 * i), v.getUint32(16 + 8 * i)));
      if (flows.reduce((n, f) => n + f.length, 0) > raw.length) throw new Error('This Kindle book is damaged');
    }
  }
  const text = flows[0];
  const [{ rows: skeletons }, { rows: pieces, said }] = await Promise.all([list(rec, h.skeletons, h.decode), list(rec, h.pieces, h.decode)]);
  const parts = [];
  let next = 0;
  let room = text.length; // (nothing stands in two places)
  for (const { of } of skeletons) {
    const [start, size] = of[6];
    let html = text.slice(start, start + size);
    let at = start + size;
    for (let k = 0; k < of[1][0] && next < pieces.length; k++) {
      const p = pieces[next++];
      const slice = text.slice(at, at + p.of[6][1]);
      if (html.length + slice.length > room) throw new Error('This Kindle book is damaged');
      at += p.of[6][1];
      let into = Number(p.name) - start;
      if (html.lastIndexOf('<', into - 1) > html.lastIndexOf('>', into - 1)) {
        // (in the middle of a tag that can't be right; it also says which tag it goes in)
        const [, aid] = /aid=['"]([^'"]+)/.exec(said(p.of[2][0])) || [];
        const its = aid ? html.search(new RegExp(`\\said=['"]${aid.replace(/\W/g, '\\$&')}['"]`)) : -1;
        into = html.indexOf('>', its < 0 ? into : its) + 1;
      }
      html = html.slice(0, into) + slice + html.slice(into);
    }
    if ((room -= html.length) < 0) throw new Error('This Kindle book is damaged');
    parts.push(new Part(`part${name4(parts.length)}.xhtml`, start, html));
  }
  if (!parts.length) parts.push(new Part('part0000.xhtml', 0, text));

  const link = (fid, off) => {
    const piece = pieces[fid];
    if (!piece) return parts[0].path;
    const at = Number(piece.name) + off;
    const p = partAt(parts, at);
    return p.link(at - p.start);
  };
  const toc = contents.map(({ of, title, depth }) => ({ title, depth, href: of[6] ? link(...of[6]) : link(0, (of[1] || [0])[0]) }));
  const to = new Map();
  for (const [all, fid, off] of text.matchAll(POS)) if (!to.has(all)) to.set(all, link(base32(fid), base32(off)));
  const refs = (s) =>
    s
      .replace(POS, (all) => to.get(all) || '')
      .replace(/kindle:embed:([0-9a-v]{4})(?:\?mime=[\w/+.-]*)?/gi, (_, n) => picturePath(base32(n)))
      .replace(/kindle:flow:([0-9a-v]{4})(?:\?mime=[\w/+.-]*)?/gi, (_, n) => `flow${name4(base32(n))}`);
  const drawing = (n) => SVG.test(flows[n] || '') && /<image\b/i.test(flows[n]);
  const texts = parts.map((p) => [
    p.path,
    // (a drawing made of pictures goes into the page itself: only there can it show them)
    refs(p.text().replace(/<img\b[^>]*\ssrc\s*=\s*["']kindle:flow:([0-9a-v]{4})[^>]*>/gi, (t, n) => (drawing(base32(n)) ? flows[base32(n)].slice(flows[base32(n)].search(/<svg\b/i)) : t))),
  ]);
  for (let i = 1; i < flows.length; i++) texts.push([`flow${name4(i)}`, refs(flows[i])]);
  return { texts, toc, spine: parts.length };
}

// ------------------------------------------------------------------ the whole
/** What the record at `at` says about the book. */
async function headerOf(rec, at) {
  const b = await rec(at);
  if (tag(b, 16) !== 'MOBI') throw new Error('This is not a Kindle book that can be read');
  const v = view(b);
  const size = v.getUint32(20);
  // (short ones are old: what they don't say isn't there)
  const u32 = (o, or = NONE) => (o + 4 <= 16 + size && o + 4 <= b.length ? v.getUint32(o) : or);
  if (v.getUint16(12)) throw new Error('This Kindle book is copy-protected');
  const words = new TextDecoder(u32(28, 1252) === 65001 ? 'utf-8' : 'windows-1252');
  const h = {
    at,
    squeezed: v.getUint16(0),
    records: v.getUint16(8),
    version: u32(36, 6),
    first: u32(108),
    huff: u32(112),
    huffs: u32(116, 0),
    flags: 16 + size >= 244 ? v.getUint16(242) : 0,
    contents: u32(244),
    pieces: u32(248),
    skeletons: u32(252),
    fdst: u32(192),
    decode: (bytes) => words.decode(bytes),
    said: new Map(),
  };
  const [from, long] = [u32(84, 0), u32(88, 0)];
  h.name = h.decode(b.subarray(from, from + long));
  const x = 16 + size;
  if (u32(128, 0) & 0x40 && tag(b, x) === 'EXTH') {
    for (let i = 0, o = x + 12, n = v.getUint32(x + 8); i < n && o + 8 <= b.length; i++) {
      const [kind, len] = [v.getUint32(o), v.getUint32(o + 4)];
      if (len < 8) break;
      if (!h.said.has(kind)) h.said.set(kind, []);
      h.said.get(kind).push(b.subarray(o + 8, Math.min(b.length, o + len)));
      o += len;
    }
  }
  h.text = (kind) => (h.said.get(kind) || []).map((s) => plainText(h.decode(s))).filter(Boolean);
  h.number = (kind) => {
    const s = (h.said.get(kind) || [])[0];
    return s && s.length === 4 ? view(s).getUint32(0) : NONE;
  };
  return h;
}

/** All of its text, as one string with a letter to a byte. */
async function textOf(rec, some, h) {
  let open;
  if (h.squeezed === 1) open = (b) => b;
  else if (h.squeezed === 2) open = unsqueeze;
  else if (h.squeezed === 17480) {
    const [huff, ...cdics] = await Promise.all(Array.from({ length: Math.min(h.huffs, 0xffff) }, (_, i) => rec(h.at + h.huff + i)));
    open = phraseBook(huff, cdics);
  } else throw new Error('This is not a Kindle book that can be read');
  const out = [];
  for (let i = 1; i <= h.records; i += COMING) for (const b of await some(h.at + i, Math.min(COMING, h.records + 1 - i))) out.push(open(trimmed(b, h.flags)));
  return letters(joined(out));
}

/** Is it a Kindle book, by its first bytes (68 or more)? */
export const isMobi = (b) => b.length >= 68 && tag(b, 60) + tag(b, 64) === 'BOOKMOBI';

/** Open one: what openEpub (epub.js) gives. */
export async function openMobi(file) {
  const bytes = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const top = await bytes(0, 78);
  if (!isMobi(top) || top.length < 78) throw new Error('This is not a Kindle book that can be read');
  const count = view(top).getUint16(76);
  const places = view(await bytes(78, 78 + 8 * count));
  const start = (i) => (i < count ? places.getUint32(8 * i) : file.size);
  if (places.byteLength < 8 * count) throw new Error('This Kindle book is damaged');
  for (let i = 0; i < count; i++) if (start(i) > start(i + 1)) throw new Error('This Kindle book is damaged'); // (or broken off)
  const rec = async (i) => (i >= 0 && i < count ? bytes(start(i), start(i + 1)) : new Uint8Array(0));
  const some = async (i, n) => {
    const end = Math.min(count, i + n);
    if (i >= end) return [];
    const all = await bytes(start(i), start(end));
    return Array.from({ length: end - i }, (_, k) => all.subarray(start(i + k) - start(i), start(i + k + 1) - start(i)));
  };

  const front = await headerOf(rec, 0);
  let h = front;
  const second = front.number(121); // where the same book begins in the newer kind
  if (front.version < 8 && second !== NONE && second < count) h = await headerOf(rec, second).catch(() => front);
  const mine = (i) => rec(h.at + i);
  const raw = await textOf(rec, some, h);

  const index = h.contents === NONE ? { rows: [] } : await list(mine, h.contents, h.decode);
  const contents = index.rows.map(({ of }) => ({ of, title: index.said((of[3] || [0])[0]), depth: (of[4] || [0])[0] })).filter((c) => c.title);
  // (kept a level at a time, not one under the other)
  if (contents.some((c) => c.depth)) order(index.rows, contents);
  const { texts, toc, spine } = h.version >= 8 ? await newer(raw, mine, h, contents) : older(raw, contents);
  const said = (s) => h.decode(bytesOf(s));
  const written = new Map(texts.map(([path, s]) => [path, said(s)]));
  for (const t of toc) if (t.raw) t.title = plainText(said(t.title));
  const entries = toc.filter((t) => t.title);
  if (entries.length) written.set('toc.ncx', ncxOf(entries));

  const fixed = h.version >= 8 && h.text(122)[0] === 'true';
  const [, w, high] = /^(\d+)x(\d+)$/i.exec(h.text(307)[0] || '') || [];
  if (fixed && w) for (const [path, s] of written) if (/^part/.test(path) && !/\bviewport\b/i.test(s)) written.set(path, s.replace(/<head\b[^>]*>/i, `$&<meta name="viewport" content="width=${w}, height=${high}"/>`));

  // the pictures are counted from the first; both kinds share them
  const pictureAt = (path) => {
    const m = /^picture(\d+)$/.exec(path);
    const i = m && front.first !== NONE ? front.first + Number(m[1]) - 1 : -1;
    return i > 0 && i < count ? i : -1;
  };
  const has = (path) => written.has(path) || pictureAt(path) >= 0;
  const blob = async (path) => {
    if (written.has(path)) return new Blob([written.get(path)]);
    const i = pictureAt(path);
    if (i < 0) throw new Error(`${path} is missing`);
    return new Blob([await rec(i)]);
  };
  let cover = null;
  const offset = [h.number(201), front.number(201)].find((n) => n !== NONE);
  if (offset !== undefined) {
    const path = picturePath(offset + 1);
    if (has(path) && pictureOf(await rec(pictureAt(path)))) cover = path;
  }
  if (!raw.trim()) throw new Error('There is nothing to read in this Kindle book');
  const about = (h.said.get(103) || []).map((s) => blurbOf(h.decode(s)))[0];
  const tags = tagsOf(h.text(105));
  const names = h.text(100).filter((n) => !/^(unknown|onbekend)$/i.test(n));
  return {
    title: h.text(503)[0] || plainText(h.name),
    author: names.join('; '),
    sort: '',
    ...(about && { blurb: about }),
    ...(tags.length && { tags }),
    lang: h.text(524)[0] || '',
    fixed,
    types: new Map(texts.filter(([, s]) => SVG.test(s)).map(([path]) => [path, 'image/svg+xml'])),
    spine: texts.slice(0, spine ?? texts.length).map(([path]) => path),
    toc: null,
    ncx: entries.length ? 'toc.ncx' : null,
    cover,
    print: printOf(await rec(0), places),
    has,
    blob,
    text: async (path) => written.get(path) ?? '',
  };
}

/** Put a table of contents that is kept level by level in the order it is read in: each under the one it belongs to. */
function order(rows, contents) {
  const byRow = new Map(contents.map((c) => [c.of, c]));
  const under = new Map();
  rows.forEach(({ of }) => {
    const over = of[21] ? of[21][0] : -1;
    if (!under.has(over)) under.set(over, []);
    under.get(over).push(of);
  });
  const at = new Map(rows.map(({ of }, i) => [of, i]));
  const out = [];
  const walk = (over, depth) => {
    for (const of of under.get(over) || []) {
      const c = byRow.get(of);
      if (c && out.length < contents.length) out.push({ ...c, depth });
      if (depth < 12) walk(at.get(of), depth + 1);
    }
  };
  walk(-1, 0);
  if (out.length === contents.length) contents.splice(0, contents.length, ...out);
}

/** Sixteen bytes that go with this book: from what its first record says, and how long all of them are. */
function printOf(first, places) {
  const h = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x6a09e667];
  const take = (b, from, to) => {
    for (let i = from; i < to; i++) h[i & 3] = Math.imul(h[i & 3] ^ b.getUint8(i) ^ (h[(i + 1) & 3] >>> 13), 0x01000193);
  };
  take(view(first), 0, first.length);
  take(places, 0, places.byteLength);
  return h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

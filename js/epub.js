// What is in an EPUB: a ZIP with a web page for every chapter, and a list (the OPF) that says what the book is called and in
// which order they come. Only read here, by the app and by the server alike (server/look.mjs); js/typeset.js sets it in
// type. No DOM: a server has none.

import { openZip } from './zip.js';

/** The types an EPUB is set in, and the page: all in points. Its height is always the same, its width goes with the cover's shape. */
export const PAGE = { w: 396, h: 612, side: 46, head: 46, foot: 58, size: 11, lead: 1.4 };
const LINES = Math.floor((PAGE.h - PAGE.head - PAGE.foot) / (PAGE.size * PAGE.lead));
export const TEXT_H = LINES * PAGE.size * PAGE.lead;

/** How wide the pages of a book are whose cover has this shape (width against height; 0: it has none). */
export const pageWidth = (cover) => (cover ? Math.round(PAGE.h * Math.min(0.8, Math.max(0.58, cover))) : PAGE.w);

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: '\u00a0', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', aacute: 'á', agrave: 'à', oacute: 'ó', ccedil: 'ç' };
export const plainText = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
      const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : 0;
      if (code) return code <= 0x10ffff ? String.fromCodePoint(code) : '';
      return ENTITIES[name] ?? all;
    })
    .replace(/\s+/g, ' ')
    .trim();

/** The tags in a piece of XML: [{ name (without its prefix), attrs, at, end }]. Good enough for a list of files. */
function tags(xml) {
  const out = [];
  for (const m of xml.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)).matchAll(/<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    const attrs = {};
    for (const [, k, a, b] of m[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[k.replace(/^.*:/, '')] = plainText(a ?? b);
    out.push({ name: m[1].replace(/^.*:/, '').toLowerCase(), attrs, at: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** What a book is about, often written as a web page: its words only, a line for every paragraph. */
export function blurbOf(html) {
  const lines = html
    .replace(/<!--[\s\S]*?-->|<(style|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^>]*>|<\/?(?:p|div|li|ul|ol|h[1-6]|blockquote|tr|table)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .split('\n')
    .map(plainText)
    .filter(Boolean);
  const text = lines.join('\n');
  return text.length > 6000 ? `${text.slice(0, 6000).replace(/\s+\S*$/, '')} …` : text;
}

/** The series a book belongs to: { name, index }, as Calibre writes it, or as an EPUB 3 does. */
function seriesOf(xml) {
  const metas = tags(xml).filter((t) => t.name === 'meta');
  const said = (name) => (metas.find((t) => t.attrs.name === name) || { attrs: {} }).attrs.content;
  let name = said('calibre:series');
  let index = said('calibre:series_index');
  if (!name) {
    const inside = (t) => plainText(xml.slice(t.end, Math.max(t.end, xml.indexOf('<', t.end))));
    const about = (t, property) => metas.find((o) => o.attrs.refines === `#${t.attrs.id}` && o.attrs.property === property);
    const set = metas.find((t) => t.attrs.property === 'belongs-to-collection' && (!about(t, 'collection-type') || inside(about(t, 'collection-type')) === 'series'));
    if (!set) return null;
    name = inside(set);
    index = about(set, 'group-position') && inside(about(set, 'group-position'));
  }
  if (!name) return null;
  const n = parseFloat(index);
  return { name, index: Number.isFinite(n) ? n : null };
}

/** What a book is filed under, each once. (A comma divides them, as in Calibre.) */
export function tagsOf(names) {
  const seen = new Map();
  for (const t of names.flatMap((n) => plainText(n).split(/[,;]/)).map((n) => n.trim().slice(0, 80))) if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  return [...seen.values()].slice(0, 40);
}

/** What Calibre or an EPUB says about a book in its OPF: { title, author, sort: "Verne, Jules", series, blurb, tags }, as far as it is there. */
export function readOpf(xml) {
  const title = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(xml);
  const all = [...xml.matchAll(/<dc:creator\b([^>]*)>([\s\S]*?)<\/dc:creator>/gi)].map(([, attrs, name]) => ({
    name: plainText(name),
    role: (/\brole="([^"]*)"/i.exec(attrs) || [])[1] || 'aut',
    sort: plainText((/\bfile-as="([^"]*)"/i.exec(attrs) || ['', ''])[1]),
  }));
  const makers = all.some((c) => c.role === 'aut') ? all.filter((c) => c.role === 'aut') : all;
  const names = makers.map((c) => c.name).filter((n) => n && !/^(unknown|onbekend)$/i.test(n));
  const about = /<dc:description\b[^>]*>([\s\S]*?)<\/dc:description>/i.exec(xml);
  // (the web page is written out as text there: &lt;p&gt; …)
  const blurb = about ? blurbOf(/<!\[CDATA\[|</.test(about[1]) ? about[1].replace(/<!\[CDATA\[|\]\]>/g, '') : plainText(about[1])) : '';
  const series = seriesOf(xml);
  const tags = tagsOf([...xml.matchAll(/<dc:subject\b(?:[^>]*[^>/])?>([\s\S]*?)<\/dc:subject>/gi)].map((m) => m[1]));
  return { title: title ? plainText(title[1]) : '', author: names.join('; '), sort: names.length ? makers[0].sort : '', ...(series && { series }), ...(blurb && { blurb }), ...(tags.length && { tags }) };
}

/** Text as it was written: by its first bytes, what it says of itself, or else UTF-8. */
export function decode(bytes) {
  const [a, b] = bytes;
  let as = a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : null;
  if (!as) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    as = (/^\s*<\?xml[^>]*\bencoding=["']([\w-]+)/.exec(head) || /<meta[^>]*\bcharset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
    if (/^utf-?16/i.test(as)) as = 'utf-8'; // (then we couldn't have read that)
  }
  try {
    return new TextDecoder(as).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Where a link in the file `from` leads: [path in the archive, fragment]. */
export function resolve(from, href) {
  const [path, frag = ''] = href.split('#');
  const un = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  if (!path) return [from, un(frag)];
  const out = path.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const p of un(path.split('?')[0]).split('/')) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return [out.join('/'), un(frag)];
}

/** Sixteen bytes that go with what is in an archive, whatever its file is called. */
function printOf(files) {
  const h = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 0x6a09e667];
  for (const [name, { size, crc }] of files) {
    for (const v of [size, crc, name.length]) {
      for (let k = 0; k < 4; k++) {
        h[k] = Math.imul(h[k] ^ v ^ (k * 0x5bd1e995), 0x01000193 + 2 * k);
        h[k] ^= h[k] >>> 15;
      }
    }
  }
  return h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Open an EPUB: { title, author, sort, lang, fixed (every page laid out by itself), types: Map(path → media type),
 * spine: [path] in reading order, toc, ncx: paths, cover: path of its picture, print, has(path), blob(path), text(path) }
 */
export async function openEpub(file) {
  const files = await openZip(file).catch(() => {
    throw new Error('This is not an EPUB');
  });
  const lower = new Map([...files.keys()].map((k) => [k.toLowerCase(), k]));
  const nameOf = (path) => (files.has(path) ? path : lower.get(path.toLowerCase()));
  const has = (path) => !!nameOf(path);
  const blob = async (path) => {
    const f = files.get(nameOf(path));
    const b = f && (await f.get());
    if (!b) throw new Error(`${path} is missing`);
    return b;
  };
  const text = async (path) => decode(new Uint8Array(await (await blob(path)).arrayBuffer()));

  const locked = has('META-INF/encryption.xml') ? await text('META-INF/encryption.xml') : '';
  // (letters may be scrambled, so that a type isn't taken out: nothing we need)
  if ([...locked.matchAll(/EncryptionMethod[^>]*Algorithm\s*=\s*["']([^"']+)/g)].some(([, a]) => !/2008\/embedding|#RC$/i.test(a))) throw new Error('This EPUB is copy-protected');

  const box = has('META-INF/container.xml') ? tags(await text('META-INF/container.xml')).find((t) => t.name === 'rootfile' && t.attrs['full-path']) : null;
  const opf = box ? box.attrs['full-path'] : [...files.keys()].find((k) => /\.opf$/i.test(k));
  if (!opf || !has(opf)) throw new Error('This is not an EPUB');
  const xml = await text(opf);
  const all = tags(xml);
  const items = new Map();
  for (const { name, attrs } of all) if (name === 'item' && attrs.id && attrs.href) items.set(attrs.id, { path: resolve(opf, attrs.href)[0], type: (attrs['media-type'] || '').toLowerCase(), props: (attrs.properties || '').split(/\s+/) });
  const spine = all.filter((t) => t.name === 'itemref' && t.attrs.linear !== 'no').map((t) => items.get(t.attrs.idref)).filter((i) => i && has(i.path)).map((i) => i.path);
  if (!spine.length) throw new Error('There is nothing to read in this EPUB');
  const list = [...items.values()];
  const picture = (i) => i && /^image\//.test(i.type) && has(i.path);
  const said = all.find((t) => t.name === 'meta' && t.attrs.name === 'cover');
  const cover =
    list.find((i) => i.props.includes('cover-image') && picture(i)) ||
    (said && [items.get(said.attrs.content), list.find((i) => i.path.endsWith(said.attrs.content || '\0'))].find(picture)) ||
    list.find((i) => picture(i) && /(^|\/)cover\.(jpe?g|png|webp|gif)$/i.test(i.path));
  const tocId = (all.find((t) => t.name === 'spine') || { attrs: {} }).attrs.toc;
  const { path: ncx } = items.get(tocId) || list.find((i) => i.type === 'application/x-dtbncx+xml') || {};
  const { path: toc } = list.find((i) => i.props.includes('nav')) || {};
  const layout = /<meta\b[^>]*property="rendition:layout"[^>]*>\s*pre-paginated/i.test(xml) || /<meta\b[^>]*name="fixed-layout"[^>]*content="true"/i.test(xml);
  return {
    ...readOpf(xml),
    lang: plainText((/<dc:language\b[^>]*>([\s\S]*?)<\/dc:language>/i.exec(xml) || ['', ''])[1]),
    fixed: layout,
    types: new Map(list.map((i) => [i.path, i.type])),
    spine,
    toc: toc && has(toc) ? toc : null,
    ncx: ncx && has(ncx) ? ncx : null,
    cover: cover ? cover.path : null,
    print: printOf(files),
    has,
    blob,
    text,
  };
}

/** What a picture is and how large, by its first bytes: { type, w, h }, or null. */
export function pictureOf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const is = (at, s) => b.length >= at + s.length && [...s].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (is(1, 'PNG\r\n') && b.length > 24) return { type: 'image/png', w: v.getUint32(16), h: v.getUint32(20) };
  if (is(0, 'GIF8') && b.length > 10) return { type: 'image/gif', w: v.getUint16(6, true), h: v.getUint16(8, true) };
  if (is(0, 'RIFF') && is(8, 'WEBP') && b.length > 30) {
    if (is(12, 'VP8X')) return { type: 'image/webp', w: 1 + (v.getUint32(24, true) & 0xffffff), h: 1 + (v.getUint32(26, true) >>> 8) };
    if (is(12, 'VP8L')) return { type: 'image/webp', w: 1 + (v.getUint32(21, true) & 0x3fff), h: 1 + ((v.getUint32(21, true) >>> 14) & 0x3fff) };
    return { type: 'image/webp', w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff };
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let turned = false;
  for (let p = 2; p + 9 < b.length; ) {
    if (b[p] !== 0xff) {
      p++;
      continue;
    }
    const m = b[p + 1];
    if (m === 0xff || m === 1 || (m >= 0xd0 && m <= 0xd8)) {
      p += m === 0xff ? 1 : 2;
      continue;
    }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: 'image/jpeg', w: v.getUint16(p + 7), h: v.getUint16(p + 5), parts: b[p + 9], bits: b[p + 4], plain: m <= 0xc2, turned };
    const len = v.getUint16(p + 2);
    if (m === 0xe1 && is(p + 4, 'Exif') && p + 18 < b.length) turned = turnedBy(v, p + 10, Math.min(b.length, p + 2 + len));
    p += 2 + len;
  }
  return null;
}

/** Does a photograph say that it is to be turned? */
function turnedBy(v, at, end) {
  const le = v.getUint16(at) === 0x4949;
  const dir = at + v.getUint32(at + 4, le);
  if (dir + 2 > end) return false;
  for (let i = 0, n = v.getUint16(dir, le); i < n && dir + 14 + 12 * i <= end; i++) {
    const e = dir + 2 + 12 * i;
    if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le) > 1;
  }
  return false;
}

/** The size a page of its own says it has: [w, h], or null. */
export function viewOf(html) {
  const tag = (/<meta\b[^>]*\bname=["']viewport["'][^>]*>/i.exec(html) || [''])[0];
  const [w, h] = ['width', 'height'].map((k) => parseFloat((new RegExp(`[\\s"',;]${k}\\s*=\\s*([\\d.]+)`).exec(tag) || [])[1]));
  return w > 0 && h > 0 ? [w, h] : null;
}

// (measured on what js/typeset.js makes of it)
const LETTERS = 1860; // on a full page

/** About how many pages it will have, and their width: before it is set in type, for its place on the shelf. */
export async function estimate(book) {
  let shape = 0;
  if (book.cover) {
    const pic = pictureOf(new Uint8Array(await (await book.blob(book.cover)).arrayBuffer()));
    if (pic && pic.w && pic.h) shape = pic.w / pic.h;
  }
  const width = pageWidth(shape);
  if (book.fixed) {
    const view = viewOf(await book.text(book.spine.at(-1)));
    return { pages: book.spine.length, width: view ? Math.round((PAGE.h * view[0]) / view[1]) : width };
  }
  const full = LETTERS * ((width - 2 * PAGE.side) / (PAGE.w - 2 * PAGE.side));
  let pages = shape ? 1 : 0;
  for (const path of book.spine) {
    const html = (await book.text(path)).replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '');
    const pictures = (html.match(/<(img|image|svg)\b/gi) || []).length;
    const letters = html.replace(/<[^>]*>/g, ' ').replace(/&\w+;/g, '-').replace(/\s+/g, ' ').length;
    if (letters > 1 || pictures) pages += Math.max(1, Math.ceil(letters / full + 0.35 * pictures + 0.15));
  }
  return { pages: Math.max(1, pages), width };
}

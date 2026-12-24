// Sets an EPUB or a Kindle book in type: what comes out is a PDF, so that everything a book can do here (marks, words, search, flags, export)
// it can do as well. The browser lays every chapter out, in columns as large as a page, with the book's own styles; from
// where each word came to stand the pages are written (pdfwrite.js), in Folio's own types.
//
// A chapter is laid out in a frame that may run nothing and fetch nothing: whatever is in the file, it stays there.

import { EBOOK, isEbookType, openEbook } from './ebook.js';
import { estimate, PAGE, pictureOf, plainText, resolve, TEXT_H, viewOf } from './epub.js';
import { DrawnFace, Face, num, Pdf } from './pdfwrite.js';

/** How EPUBs and Kindle books are set (meta.epub). */
export const EPUB_V = 1;

const base = new URL('../', import.meta.url).href;
const FACES = [
  // key, family, bold, italic, file
  ['F0', 'Folio Book', 0, 0, 'fonts/folio-book.ttf.gz'],
  ['F1', 'Folio Book', 0, 1, 'fonts/folio-book-italic.ttf.gz'],
  ['F2', 'Folio Book', 1, 0, 'fonts/folio-book-bold.ttf.gz'],
  ['F3', 'Folio Book', 1, 1, 'fonts/folio-book-bold-italic.ttf.gz'],
  ['F4', 'Folio Sans', 0, 0, 'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf'],
  ['F5', 'Folio Sans', 0, 1, 'vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf'],
  ['F6', 'Folio Sans', 1, 0, 'vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf'],
  ['F7', 'Folio Sans', 1, 1, 'vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf'],
  ['F8', 'Folio Code', 0, 0, 'fonts/folio-code.ttf.gz'],
  ['F9', 'Folio Code', 1, 0, 'fonts/folio-code-bold.ttf.gz'],
];
const STACK = { 'Folio Book': "'Folio Book', 'Folio Sans', 'Folio Code', serif", 'Folio Sans': "'Folio Sans', 'Folio Book', 'Folio Code', sans-serif", 'Folio Code': "'Folio Code', 'Folio Sans', 'Folio Book', monospace" };

const BEFORE = `
html { font-size: 16px; }
body { font-family: ${STACK['Folio Book']}; line-height: ${PAGE.lead}; color: #000; text-align: justify; -webkit-hyphens: auto; hyphens: auto; overflow-wrap: break-word; widows: 2; orphans: 2; }
h1, h2, h3, h4, h5, h6 { text-align: left; line-height: 1.25; -webkit-hyphens: manual; hyphens: manual; break-after: avoid; break-inside: avoid; }
a { color: inherit; text-decoration: none; }
pre, code, kbd, samp, tt { font-family: ${STACK['Folio Code']}; font-size: 0.82em; -webkit-hyphens: manual; hyphens: manual; }
pre { white-space: pre-wrap; text-align: left; }
pre code { font-size: 1em; }
table { border-collapse: collapse; font-size: 0.9em; text-align: left; }
td, th { padding: 0.15em 0.4em; vertical-align: top; }
figure { margin: 1em 0; break-inside: avoid; }
figcaption { font-size: 0.9em; }
hr { border: 0; border-top: 1px solid #000; width: 30%; margin: 1.2em auto; }`;
const after = (w, h) => `
html { margin: 0 !important; padding: 0 !important; border: 0 !important; width: ${w}px !important; height: ${h}px !important; overflow: visible !important; background: none !important; }
body { box-sizing: content-box !important; position: static !important; float: none !important; display: block !important; margin: 0 !important; padding: 0 !important; border: 0 !important; width: ${w}px !important; min-width: 0 !important; max-width: none !important; height: ${h}px !important; min-height: 0 !important; max-height: none !important; overflow: visible !important; columns: auto !important; column-width: ${w}px !important; column-gap: ${w}px !important; column-fill: auto !important; column-rule: none !important; }
body * { columns: auto !important; position: static !important; max-width: 100% !important; }
img, svg { max-height: ${h - 1}px !important; object-fit: contain; break-inside: avoid; }
table.folio-tight td, table.folio-tight th { overflow-wrap: anywhere; padding-left: 0.2em; padding-right: 0.2em; }
${COMMON}`;
const COMMON = `
* { writing-mode: horizontal-tb !important; animation: none !important; transition: none !important; text-rendering: geometricPrecision !important; font-kerning: normal !important; font-variant-ligatures: none !important; font-variant-numeric: normal !important; font-feature-settings: normal !important; font-stretch: normal !important; -webkit-text-size-adjust: none !important; text-size-adjust: none !important; }
[hidden] { display: none !important; }`;

let types = null;
/** The types, for the browser and for the PDF. */
function loadTypes() {
  return (types ||= Promise.all(
    FACES.map(async ([key, family, bold, italic, file]) => {
      const res = await fetch(base + file);
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      let data = await res.arrayBuffer();
      // (a server may have undone the squeezing itself)
      if (new DataView(data).getUint16(0) === 0x1f8b) data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      return { key, family, bold, italic, data };
    }),
  ).catch((err) => {
    types = null;
    throw err;
  }));
}

/** The type a book asks for, as the nearest of ours. */
function familyFor(css) {
  if (css.startsWith("'Folio") || css.startsWith('"Folio')) return null;
  const first = css.toLowerCase();
  if (/mono|courier|consol|menlo|typewriter|\bcode\b/.test(first)) return 'Folio Code';
  const generic = /(^|[^-])\b(sans-serif|serif)\b/.exec(first.replace(/sans-serif/g, 'sans-serif '));
  if (/sans|arial|helvet|verdana|tahoma|calibri|segoe|roboto|gothic|futura|frutiger|univers|gill/.test(first) && !(generic && generic[2] === 'serif' && !/sans-serif/.test(first))) return 'Folio Sans';
  return 'Folio Book';
}

const HTML = 'http://www.w3.org/1999/xhtml';
const NAMED = { nbsp: 160, shy: 173, ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221, bdquo: 8222, hellip: 8230, laquo: 171, raquo: 187, bull: 8226, middot: 183, copy: 169, reg: 174, trade: 8482, deg: 176, eacute: 233, egrave: 232, euml: 235, ccedil: 231, agrave: 224, ouml: 246, uuml: 252, iuml: 239, times: 215, thinsp: 8201, ensp: 8194, emsp: 8195, zwnj: 8204, zwj: 8205, euro: 8364, sect: 167, para: 182, dagger: 8224 };

function parse(text) {
  // (an XML reader knows none of the names a web page may use for its signs)
  const xml = text.replace(/<!DOCTYPE[^>[]*(\[[^\]]*\])?[^>]*>/i, '').replace(/&(\w+);/g, (all, n) => (NAMED[n] ? `&#${NAMED[n]};` : all));
  const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
  if (!doc.querySelector('parsererror') && doc.documentElement.namespaceURI === HTML && doc.querySelector('body')) return doc;
  // (what is closed in itself, <a id="x"/>, a web page would leave open)
  return new DOMParser().parseFromString(text.replace(/<\?xml[^>]*\?>/, '').replace(/<(?!(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|image|path|rect|circle|line|use)\b)([\w:-]+)((?:"[^"]*"|'[^']*'|[^'">])*)\/>/gi, '<$1$2></$1>'), 'text/html');
}

const rgb = (css) => {
  const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(css);
  return m ? { c: [m[1], m[2], m[3]].map((v) => v / 255), a: m[4] == null ? 1 : Number(m[4]) } : { c: [0, 0, 0], a: 1 };
};
const ink = (c) => c.map((v) => num(v)).join(' ');
const GAP = /[\s\u00a0]/;
const NOTHING = /[\u00ad\u200b-\u200f\u2060\ufeff]/;
// written from the right, or with letters that join: drawn by the browser, a word at a time
const JOINED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const LETTER = /[\p{L}\p{M}]/u;
const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

function marker(kind, n) {
  const roman = () => {
    let s = '';
    let k = n;
    for (const [v, r] of ROMAN) while (k >= v && s.length < 15) (s += r), (k -= v);
    return s;
  };
  const alpha = () => {
    let s = '';
    for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(97 + ((k - 1) % 26)) + s;
    return s;
  };
  if (kind === 'none') return '';
  if (kind === 'disc') return '•';
  if (kind === 'circle') return '◦';
  if (kind === 'square') return '▪';
  if (/^["']/.test(kind)) return kind.slice(1, -1).trim();
  const s = /roman/.test(kind) ? roman() : /alpha|latin/.test(kind) ? alpha() : String(n);
  return `${(/upper/.test(kind) ? s.toUpperCase() : s) || n}.`;
}

class Setter {
  constructor(book, width) {
    this.book = book;
    this.width = width; // of a page (pt)
    this.pdf = new Pdf();
    this.faces = new Map();
    this.drawn = new DrawnFace();
    this.pictures = new Map(); // path → { url, id? }
    this.styles = new Map();
    this.spots = new Map(); // "path#id" → { page, y }
    this.links = []; // to elsewhere in the book: filled in when every place is known
    this.pairs = new Map();
    this.body = 16; // how large the book has most of its letters (px)
    this.numbers = 0; // page 1 of the numbers in print is page 1 + this
  }

  async begin() {
    const all = await loadTypes();
    const f = (this.frame = document.createElement('iframe'));
    f.setAttribute('sandbox', 'allow-same-origin');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:-20000px;top:0;width:600px;height:900px;border:0;visibility:hidden;pointer-events:none';
    f.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:; style-src 'unsafe-inline'"></head><body></body></html>`;
    await new Promise((done) => {
      f.onload = done;
      document.body.appendChild(f);
    });
    this.doc = f.contentDocument;
    const Type = f.contentWindow.FontFace;
    this.ruler = this.doc.createElement('canvas').getContext('2d');
    await Promise.all(
      all.map(async ({ key, family, bold, italic, data }) => {
        const t = new Type(family, data.slice(0), { weight: bold ? 'bold' : 'normal', style: italic ? 'italic' : 'normal' });
        this.doc.fonts.add(await t.load());
        const face = new Face(`${family.replace(' ', '')}-${key}`, data);
        Object.assign(face, { key, family, css: `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}1000px '${family}'` });
        this.faces.set(key, face);
      }),
    );
  }
  end() {
    this.frame && this.frame.remove();
    for (const p of this.pictures.values()) if (p.url) URL.revokeObjectURL(p.url);
  }

  /** The types for a style, the first that has a letter gets it: as the browser goes about it. */
  chain(family, bold, italic) {
    const key = `${family}|${bold}|${italic}`;
    this.chains ||= new Map();
    let c = this.chains.get(key);
    if (!c) {
      const of = { 'Folio Book': 0, 'Folio Sans': 4, 'Folio Code': 8 };
      const order = STACK[family].match(/Folio \w+/g);
      c = order.map((name) => {
        const code = name === 'Folio Code';
        return { face: this.faces.get(`F${of[name] + (code ? bold : 2 * bold + italic)}`), slant: code && italic };
      });
      this.chains.set(key, c);
    }
    return c;
  }

  /** How much nearer (-) two letters stand than they are wide, in ems. */
  kern(face, a, b) {
    const key = face.key + a + b;
    let k = this.pairs.get(key);
    if (k === undefined) {
      const { ruler } = this;
      if (ruler.font !== face.css) ruler.font = face.css;
      const w = (s) => ruler.measureText(s).width;
      // (f with i or l may be one sign in the ruler, but isn't on the page)
      k = (a === 'f' && /[fil]/.test(b)) ? 0 : (w(a + b) - w(a) - w(b)) / 1000;
      if (Math.abs(k) < 0.002 || Math.abs(k) > 0.4) k = 0;
      this.pairs.set(key, k);
    }
    return k;
  }

  // ---------------------------------------------------------------- pictures
  async picture(path) {
    let p = this.pictures.get(path);
    if (p) return p;
    this.pictures.set(path, (p = { url: null }));
    try {
      const blob = await this.book.blob(path);
      const type = this.book.types.get(path) || (/\.svg$/i.test(path) ? 'image/svg+xml' : '');
      p.blob = type ? blob.slice(0, blob.size, type) : blob;
      p.url = URL.createObjectURL(p.blob);
    } catch (err) {
      console.warn('ebook', err.message);
    }
    return p;
  }

  /** The picture as it goes into the PDF: a JPEG as it is, any other drawn anew. Its id there, or 0. */
  async printed(p, img) {
    if (p.id !== undefined) return p.id;
    p.id = 0;
    try {
      const pic = p.blob && pictureOf(new Uint8Array(await p.blob.arrayBuffer()));
      if (pic && pic.type === 'image/jpeg' && pic.plain && pic.bits === 8 && (pic.parts === 1 || pic.parts === 3) && !pic.turned) p.id = this.pdf.jpeg(p.blob, pic);
      else p.id = await this.redrawn(img, pic && pic.type);
    } catch (err) {
      console.warn('ebook', err);
    }
    return p.id;
  }
  async redrawn(img, type, w = img.naturalWidth, h = img.naturalHeight) {
    if (!w || !h) return 0;
    const vector = !type;
    const k = Math.min(vector ? 3 : 1, 2000 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, c.width, c.height);
    const { data } = x.getImageData(0, 0, c.width, c.height);
    // drawings keep their sharp edges, photographs would take too much room that way
    let id;
    if (this.flat(data)) {
      const px = new Uint8Array((data.length / 4) * 3);
      for (let i = 0, o = 0; i < data.length; i += 4) (px[o++] = data[i]), (px[o++] = data[i + 1]), (px[o++] = data[i + 2]);
      id = await this.pdf.pixels(px, c.width, c.height);
    } else {
      const blob = await new Promise((done) => c.toBlob(done, 'image/jpeg', 0.9));
      id = this.pdf.jpeg(blob, { w: c.width, h: c.height, parts: 3 });
    }
    c.width = c.height = 1;
    return id;
  }
  /** Large even areas: is a point mostly the same as the one before? */
  flat(data) {
    let same = 0;
    let n = 0;
    for (let i = 4; i < data.length; i += 4 * 7, n++) if (data[i] === data[i - 4] && data[i + 1] === data[i - 3] && data[i + 2] === data[i - 2]) same++;
    return same > 0.7 * n;
  }

  // ---------------------------------------------------------------- a chapter in the frame
  async css(path, text, depth = 0) {
    let out = text.replace(/\/\*[\s\S]*?\*\//g, '');
    const parts = [];
    for (const [all, , href] of out.matchAll(/@import\s+(url\()?["']?([^"')\s;]+)["']?\)?[^;]*;/gi)) {
      out = out.replace(all, '');
      if (depth < 3) parts.push(await this.style(resolve(path, href)[0], depth + 1));
    }
    out = out
      .replace(/@font-face\s*\{[^}]*\}/gi, '')
      .replace(/url\([^)]*\)/gi, 'none')
      .replace(/page-break-(before|after)\s*:\s*(always|left|right)/gi, 'break-$1: column')
      .replace(/(^|[^-\w])break-(before|after)\s*:\s*(always|page|left|right|recto|verso)/gi, '$1break-$2: column');
    return parts.join('\n') + out;
  }
  async style(path, depth = 0) {
    if (!this.styles.has(path)) {
      this.styles.set(path, '');
      if (this.book.has(path)) this.styles.set(path, await this.css(path, await this.book.text(path), depth));
    }
    return this.styles.get(path);
  }

  /** Put a chapter in the frame, laid out: { fixed: [w, h] | null, picture } */
  async show(path) {
    const { doc, book } = this;
    if (/^image\//.test(book.types.get(path) || '')) {
      doc.head.querySelectorAll('style').forEach((s) => s.remove());
      doc.body.replaceChildren(doc.createElement('img'));
      doc.body.firstChild.dataset.path = path;
      doc.body.removeAttribute('style');
      this.measure(null, '');
      await this.fill();
      return { fixed: null };
    }
    const source = await book.text(path);
    const from = parse(source);
    const css = [];
    for (const s of from.querySelectorAll('style, link')) {
      if (s.localName === 'style') css.push(await this.css(path, s.textContent));
      else if (/\bstylesheet\b/i.test(s.getAttribute('rel') || '') && !/alternate/i.test(s.getAttribute('rel')) && s.getAttribute('href')) css.push(await this.style(resolve(path, s.getAttribute('href'))[0]));
    }
    let fixed = null;
    if (book.fixed) {
      fixed = viewOf(source) || [this.width * 2, PAGE.h * 2];
    }
    const body = from.querySelector('body');
    for (const e of body.querySelectorAll('script, style, link, iframe, object, embed, video, audio, template, input, button, select, textarea, meta, base, title')) {
      // (what stands in for a film may be read)
      e.remove();
    }
    for (const svg of body.querySelectorAll('svg')) {
      const inside = svg.querySelectorAll('image');
      if (inside.length !== 1 || svg.querySelector('text, path, rect, circle, polygon')) continue;
      // (a picture wrapped up to fill the screen: covers mostly)
      const img = body.ownerDocument.createElementNS(HTML, 'img');
      img.setAttribute('src', inside[0].getAttribute('href') || inside[0].getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '');
      svg.replaceWith(img);
    }
    for (const e of body.querySelectorAll('*')) {
      for (const { name } of [...e.attributes]) if (/^on|^(srcset|loading|action|formaction|background|autofocus|contenteditable|tabindex)$/i.test(name)) e.removeAttribute(name);
      const at = e.getAttribute('style');
      if (at) e.setAttribute('style', await this.css(path, at));
      if (e.localName === 'img') {
        const src = e.getAttribute('src') || '';
        e.removeAttribute('src');
        if (/^data:image\//i.test(src)) e.dataset.data = src;
        else if (src && !/^[a-z][\w+.-]*:/i.test(src)) e.dataset.path = resolve(path, src)[0];
      } else if (e.namespaceURI !== HTML) {
        for (const k of ['href', 'xlink:href']) if (e.hasAttribute(k) && !/^(#|data:image\/(png|jpe?g|gif|webp))/i.test(e.getAttribute(k))) e.removeAttribute(k);
      }
    }
    const its = doc.importNode(body, true);
    doc.body.replaceChildren(...its.childNodes);
    for (const { name } of [...doc.body.attributes]) doc.body.removeAttribute(name);
    for (const { name, value } of [...its.attributes]) if (!/^(xmlns|on)/i.test(name)) doc.body.setAttribute(name, value);
    const lang = from.documentElement.getAttribute('lang') || from.documentElement.getAttribute('xml:lang') || book.lang || '';
    doc.documentElement.lang = lang;
    doc.documentElement.className = from.documentElement.getAttribute('class') || '';
    for (const e of doc.body.querySelectorAll('[*|lang]')) if (!e.lang && e.getAttribute('xml:lang')) e.lang = e.getAttribute('xml:lang');
    this.measure(fixed, css.join('\n'));
    this.said(css.join('\n'));
    await this.fill();
    if (!fixed) for (const t of doc.body.querySelectorAll('table')) if (t.offsetWidth > this.w + 1) t.classList.add('folio-tight');
    return { fixed };
  }

  /** The styles, and the size of the page: in the frame's px, which are such that the book's usual letter comes out right. */
  measure(fixed, css) {
    const { doc, frame } = this;
    const k = fixed ? PAGE.h / fixed[1] : PAGE.size / this.body; // pt for a px
    const w = fixed ? fixed[0] : (this.width - 2 * PAGE.side) / k;
    const h = fixed ? fixed[1] : TEXT_H / k;
    Object.assign(this, { k, w, h });
    frame.style.width = `${w}px`;
    frame.style.height = `${h}px`;
    doc.head.querySelectorAll('style').forEach((s) => s.remove());
    const last = fixed ? `html, body { margin: 0 !important; width: ${w}px; height: ${h}px; } ${COMMON}` : after(w, h);
    for (const text of [BEFORE, css, last]) doc.head.appendChild(doc.createElement('style')).textContent = text;
  }

  /** What a style sheet writes itself: the signs before a list's items, quotation marks, ornaments. Now it is in the text. */
  said(css) {
    const { doc } = this;
    const win = this.frame.contentWindow;
    const own = /::?(before|after)\b/i.test(css);
    for (const e of doc.body.querySelectorAll(own ? '*' : 'q')) {
      if (e.namespaceURI !== HTML) continue;
      for (const where of ['before', 'after']) {
        const s = win.getComputedStyle(e, `::${where}`);
        let text = '';
        if (s.content === 'open-quote') text = '“';
        else if (s.content === 'close-quote') text = '”';
        else if (/^"/.test(s.content)) text = [...s.content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('');
        if (!text || s.display === 'none') continue;
        const span = doc.createElement('span');
        span.textContent = text;
        span.style.cssText = `font-style:${s.fontStyle};font-weight:${s.fontWeight};font-size:${s.fontSize};color:${s.color};${s.display === 'block' ? 'display:block;text-align:' + s.textAlign : ''}`;
        e[where === 'before' ? 'prepend' : 'append'](span);
      }
    }
    doc.head.appendChild(doc.createElement('style')).textContent = '*::before, *::after { content: none !important; } li { list-style: none !important; }';
    const off = doc.head.lastChild;
    off.disabled = true;
    const marks = [];
    for (const li of doc.body.querySelectorAll('li')) {
      const s = win.getComputedStyle(li);
      if (s.display !== 'list-item' || !li.textContent.trim()) continue;
      const list = li.parentElement;
      let n = 1;
      if (list && list.localName === 'ol') {
        const its = [...list.children].filter((x) => x.localName === 'li');
        n = list.hasAttribute('start') ? parseInt(list.getAttribute('start'), 10) || 1 : 1;
        for (const x of its) {
          if (x.hasAttribute('value')) n = parseInt(x.getAttribute('value'), 10) || n;
          if (x === li) break;
          n++;
        }
      }
      const text = marker(s.listStyleType, n);
      if (text) marks.push([li, text, s.listStylePosition === 'inside']);
    }
    for (const [li, text, inside] of marks) {
      const span = doc.createElement('span');
      span.textContent = text;
      span.style.cssText = inside ? 'margin-right:0.4em' : 'display:inline-block;width:3em;margin-left:-3.5em;margin-right:0.5em;text-align:right;text-indent:0;white-space:nowrap;max-width:none!important';
      // (in the first line of its text)
      let at = li;
      while (at.firstElementChild && !(at.firstChild.nodeType === 3 && at.firstChild.data.trim()) && /^(p|div|section|h\d)$/.test(at.firstElementChild.localName)) at = at.firstElementChild;
      at.prepend(span);
    }
    off.disabled = false;
  }

  /** The pictures: nothing is where it will be until they are there. */
  async fill() {
    const imgs = [...this.doc.querySelectorAll('img')];
    await Promise.all(
      imgs.map(async (img) => {
        const { path, data } = img.dataset;
        let p = null;
        if (path) p = await this.picture(path);
        else if (data) {
          p = this.pictures.get(data) || {};
          if (!p.url) {
            p.blob = await fetch(data).then((r) => r.blob()).catch(() => null);
            if (p.blob) p.url = URL.createObjectURL(p.blob);
            this.pictures.set(data, p);
          }
        }
        if (!p || !p.url) return img.remove();
        img.folio = p;
        await new Promise((done) => {
          img.onload = img.onerror = done;
          setTimeout(done, 15e3);
          img.src = p.url;
        });
        if (!img.naturalWidth && !img.complete) img.remove();
      }),
    );
  }

  /** The size most letters of a chapter have, in px. */
  usual() {
    const win = this.frame.contentWindow;
    const n = new Map();
    const walk = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const len = t.data.trim().length;
      if (!len) continue;
      const s = Math.round(parseFloat(win.getComputedStyle(t.parentElement).fontSize) * 10) / 10;
      n.set(s, (n.get(s) || 0) + len);
    }
    const [size] = [...n].sort((a, b) => b[1] - a[1])[0] || [16];
    return Math.min(48, Math.max(7, size));
  }

  // ---------------------------------------------------------------- from the frame onto pages
  /** Everything of the chapter now in the frame. */
  async write(path, fixed) {
    const { doc, k, w, h } = this;
    const win = this.frame.contentWindow;
    const first = this.pdf.pages.length;
    const [pw, ph] = fixed ? [fixed[0] * k, PAGE.h] : [this.width, PAGE.h];
    const left = fixed ? 0 : PAGE.side;
    const top = fixed ? 0 : PAGE.head;
    const pages = [];
    const page = (n) => {
      while (pages.length <= n) pages.push({ back: [], front: [], pictures: new Set(), links: [], text: 0 });
      return pages[n];
    };
    // where a point of the frame lies: which page, and how far from its left edge
    const pageAt = (x) => (fixed ? 0 : Math.max(0, Math.floor((x + w / 2) / (2 * w))));
    const X = (x, n) => left + (fixed ? x : x - 2 * w * n) * k;
    const Y = (y) => ph - top - y * k;
    const looks = new Map();
    const lookOf = (e) => {
      let l = looks.get(e);
      if (l) return l;
      let s = win.getComputedStyle(e);
      const wanted = familyFor(s.fontFamily);
      const up = e.parentElement && e !== doc.body ? lookOf(e.parentElement) : null;
      const bold = parseInt(s.fontWeight, 10) >= 600 ? 1 : 0;
      const italic = s.fontStyle === 'normal' ? 0 : 1;
      const lines = s.textDecorationLine || 'none';
      const colour = rgb(s.color);
      l = {
        s,
        family: wanted || /Folio \w+/.exec(s.fontFamily)[0],
        size: parseFloat(s.fontSize),
        colour: colour.c.every((v) => v < 0.25) ? '0 g' : `${ink(colour.c)} rg`,
        seen: s.visibility === 'visible' && colour.a > 0.05 && (!up || up.seen || s.visibility === 'visible'),
        space: parseFloat(s.letterSpacing) || 0,
        turn: s.textTransform,
        caps: /small-caps/.test(s.fontVariantCaps),
        under: (up && up.under) || /underline/.test(lines),
        through: (up && up.through) || /line-through/.test(lines),
        chain: null,
      };
      l.chain = this.chain(l.family, bold, italic);
      l.bold = bold;
      l.italic = italic;
      looks.set(e, l);
      return l;
    };
    // (the book's own names for its types mean nothing here: ours, before anything is measured)
    const all = [doc.body, ...doc.body.querySelectorAll('*')];
    const swap = [];
    for (const e of all) {
      if (e.namespaceURI !== HTML) continue;
      const f = familyFor(win.getComputedStyle(e).fontFamily);
      if (f) swap.push([e, f]);
    }
    for (const [e, f] of swap) e.style.setProperty('font-family', STACK[f], 'important');

    let rest = performance.now();
    const breathe = async () => {
      if (performance.now() - rest < 40) return;
      await new Promise((r) => setTimeout(r, 0));
      rest = performance.now();
    };
    const range = doc.createRange();
    let run = null; // the line of text being written
    const flush = () => {
      if (run) this.flush(run, page(run.n));
      run = null;
    };

    /** A letter at x, on the line y of page n. */
    const set = (n, x, y, c, look, size, tint = look.colour) => {
      const code = c.codePointAt(0);
      let face = null;
      let gid = 0;
      let slant = 0;
      for (const t of look.chain)
        if ((gid = t.face.glyph(code))) {
          ({ face } = t);
          slant = t.slant;
          break;
        }
      if (!face) return this.sign(c, x, n, y, look, size, page(n), flush, X, Y, tint);
      if (!face.used.has(gid)) face.used.set(gid, c);
      const same = run && run.n === n && run.face === face && Math.abs(run.size - size) < 0.01 && run.tint === tint && run.slant === slant && Math.abs(run.y - y) < 0.05 && x > run.end - 0.4 * size && x < run.end + 6 * size;
      if (!same) {
        flush();
        run = { n, face, size, y, tint, slant, x0: x, end: x, codes: [], X: X(x, n), Y: Y(y), k };
      }
      const off = (x - run.end) / size;
      if (Math.abs(off) > 0.0005) run.codes.push(off);
      run.codes.push(gid);
      const wide = face.width(gid) * size;
      run.end = x + wide;
      return wide;
    };

    const text = (node, look) => {
      const s = node.data;
      for (let i = 0; i < s.length; ) {
        if (GAP.test(s[i])) {
          i++;
          continue;
        }
        let j = i + 1;
        while (j < s.length && !GAP.test(s[j])) j++;
        range.setStart(node, i);
        range.setEnd(node, j);
        const boxes = [...range.getClientRects()].filter((b) => b.width > 0.01);
        if (boxes.length) {
          let from = i;
          if (boxes.length === 1) word(look, s.slice(i, j), boxes[0], false);
          else {
            // over two lines (or its first letter is a large one): which letters are where?
            let part = null;
            for (let q = i; q < j; ) {
              const len = s.codePointAt(q) > 0xffff ? 2 : 1;
              range.setStart(node, q);
              range.setEnd(node, q + len);
              // (the first letter of a line comes with the hyphen at the end of the one before)
              const b = [...range.getClientRects()].findLast((r) => r.width > 0.01);
              if (b) {
                if (part && (Math.abs(b.top - part.top) > 1 || Math.abs(b.height - part.height) > 1 || b.left < part.left - 1)) {
                  const said = s.slice(from, q);
                  const line = Math.abs(b.top - part.top) > 0.6 * Math.min(b.height, part.height) || b.left < part.left - 1;
                  word(look, said, part, line && LETTER.test(said.replace(/\u00ad/g, '').slice(-1)) && LETTER.test(s.slice(q).replace(/^\u00ad+/, '')[0] || '') && !JOINED.test(said) && !/[\u3000-\u9fff\uac00-\ud7af]/.test(said));
                  from = q;
                  part = null;
                }
                part = part ? { left: Math.min(part.left, b.left), top: part.top, height: part.height, width: 0 } : { left: b.left, top: b.top, height: b.height, width: 0 };
              }
              q += len;
            }
            if (part) word(look, s.slice(from, j), part, false);
          }
        }
        // the space after it, so that a line reads as one
        i = j;
        if (i < s.length && /[ \n\t\r]/.test(s[i]) && run) run.gap = true;
      }
    };
    const word = (look, str, box, broken) => {
      const main = look.chain[0].face;
      const n = pageAt(box.left);
      // (a first letter with a size of its own shows only in how high it is)
      let { size } = look;
      const high = (Math.round(main.asc * size) || 1) + Math.round(main.desc * size);
      if (Math.abs(box.height / high - 1) > 0.12 && Math.abs(box.height - high) > 2 && !JOINED.test(str) && look.chain.some((t) => t.face.glyph(str.codePointAt(0)))) size *= box.height / high;
      const up = Number.isInteger(box.height) ? Math.round(main.asc * size) : (box.height * main.asc) / (main.asc + main.desc);
      const y = box.top + up;
      if (y * k < -4 || y > h * 1.03) return; // (off the page)
      const letters = [];
      if (JOINED.test(str)) letters.push([str, size]);
      else
        for (const c of str + (broken ? '-' : '')) {
          if (NOTHING.test(c)) continue;
          let t = c;
          if (look.turn === 'uppercase') t = c.toUpperCase();
          else if (look.turn === 'lowercase') t = c.toLowerCase();
          else if (look.turn === 'capitalize' && !letters.length) t = c.toUpperCase();
          const small = look.caps && t !== t.toUpperCase();
          // (an accent of its own goes with its letter where there is one sign for the two)
          if (/\p{M}/u.test(t) && letters.length) {
            const both = (letters.at(-1)[0] + t).normalize('NFC');
            if ([...both].length === 1) {
              letters.at(-1)[0] = both;
              continue;
            }
          }
          for (const u of small ? t.toUpperCase() : t) letters.push([u, small ? size * 0.7 : size]);
        }
      if (!letters.length) return;
      // as wide as the browser made it, and what little there is between the two spread over it
      const wide = letters.map(([c, z], i) => {
        const t = look.chain.find((q) => q.face.glyph(c.codePointAt(0)));
        if (!t || c.length > 2) return null;
        const next = letters[i + 1];
        return z * (t.face.width(t.face.glyph(c.codePointAt(0))) + (next && next[1] === z && t.face.glyph(next[0].codePointAt(0)) ? this.kern(t.face, c, next[0]) : 0)) + look.space;
      });
      const known = !wide.includes(null);
      const sum = known ? wide.reduce((a, b) => a + b, 0) : 0;
      const more = box.width && known ? (box.width - sum) / letters.length : 0;
      let x = box.left;
      if (run && run.gap && run.n === n && Math.abs(run.y - y) < 0.05 && x > run.end && Math.abs(run.size - size) < 0.01) {
        const g = run.face.glyph(32);
        run.face.used.set(g, ' ');
        run.codes.push(g);
        run.end += run.face.width(g) * run.size;
      }
      if (run) run.gap = false;
      const p = page(n);
      p.text += letters.length;
      letters.forEach(([c, z], i) => {
        const own = look.seen ? set(n, x, y, c, look, z) : 0;
        x += known ? wide[i] + more : (own || z) + look.space;
      });
      if (look.under || look.through) {
        const at = look.under ? y + 0.12 * size : y - 0.27 * size;
        p.front.push(`${look.colour} ${num(X(box.left, n))} ${num(Y(at))} ${num((x - box.left) * k)} ${num(-0.055 * size * k)} re f`);
      }
    };

    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (e) => (e.parentElement.localName === 'svg' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    for (let e = doc.body; e; e = walk.nextNode()) {
      await breathe();
      if (e.nodeType === 3) {
        if (!e.data.trim()) {
          if (run && e.data) run.gap = true;
          continue;
        }
        if (e.parentElement.namespaceURI === HTML || /MathML/.test(e.parentElement.namespaceURI)) text(e, lookOf(e.parentElement));
        continue;
      }
      if (e.id || (e.localName === 'a' && e.getAttribute('name'))) {
        const b = e.getClientRects()[0] || e.getBoundingClientRect();
        const n = pageAt(b.left);
        for (const id of new Set([e.id, e.getAttribute('name')])) if (id) this.spots.set(`${path}#${id}`, { page: first + n, y: Math.min(ph, Y(b.top) + 6) });
      }
      if (e.localName === 'svg') {
        flush();
        const b = e.getBoundingClientRect();
        if (b.width > 1 && b.height > 1) {
          const n = pageAt(b.left);
          const id = await this.drawing(e, b).catch(() => 0);
          if (id) this.lay(page(n), id, X(b.left, n), Y(b.bottom), b.width * k, b.height * k);
        }
        continue;
      }
      if (e.namespaceURI !== HTML) continue;
      const look = lookOf(e);
      if (e.localName === 'img') {
        const b = e.getBoundingClientRect();
        if (!e.folio || b.width < 1 || b.height < 1 || !look.seen) continue;
        const id = await this.printed(e.folio, e);
        if (!id) continue;
        const n = pageAt(b.left);
        const s = Math.min(b.width / (e.naturalWidth || b.width), b.height / (e.naturalHeight || b.height));
        const [iw, ih] = [(e.naturalWidth || b.width) * s, (e.naturalHeight || b.height) * s];
        this.lay(page(n), id, X(b.left + (b.width - iw) / 2, n), Y(b.top + (b.height + ih) / 2), iw * k, ih * k);
        continue;
      }
      this.box(e, look, page, pageAt, X, Y);
      const href = e.localName === 'a' && (e.getAttribute('href') || '');
      if (href) {
        const boxes = [...e.getClientRects()].filter((b) => b.width > 1);
        let url = null;
        if (/^(https?|mailto):/i.test(href)) {
          try {
            url = new URL(href).href;
          } catch {
            continue;
          }
        } else if (/^[a-z][\w+.-]*:/i.test(href)) continue;
        for (const b of boxes) {
          const n = pageAt(b.left);
          const link = { box: [X(b.left, n), Y(b.bottom), X(b.right, n), Y(b.top)], ...(url ? { url } : { to: null }) };
          if (!url) this.links.push([link, resolve(path, href)]);
          page(n).links.push(link);
        }
      }
    }
    flush();
    // (an empty page at the end comes from a margin)
    while (pages.length && !pages.at(-1).back.length && !pages.at(-1).front.length) pages.pop();
    if (pages.length) this.spots.set(path, { page: first, y: ph });
    for (const p of pages) {
      const n = this.pdf.pages.length + 1 - this.numbers;
      // (not under a picture that has the page to itself)
      if (!fixed && p.text) this.number(p, n, pw);
      await this.pdf.page(pw, ph, [...p.back, ...p.front].join('\n'), p.pictures, p.links);
    }
    return pages.length;
  }

  number(p, n, width) {
    const face = this.faces.get('F0');
    const s = String(n);
    const size = 8.5;
    const gids = [...s].map((c) => face.glyph(c.charCodeAt(0)));
    gids.forEach((g, i) => face.used.set(g, s[i]));
    const w = gids.reduce((a, g) => a + face.width(g), 0) * size;
    p.front.push(`BT 0 g /F0 ${size} Tf 1 0 0 1 ${num((width - w) / 2)} 30 Tm <${gids.map((g) => g.toString(16).padStart(4, '0')).join('')}> Tj ET`);
  }

  flush(run, p) {
    const out = [];
    let hex = '';
    // (whole numbers of thousandths: what is lost by it is made up for at the next)
    let owed = 0;
    for (const c of run.codes) {
      if (Number.isInteger(c)) hex += c.toString(16).padStart(4, '0');
      else {
        const want = -c * 1000 + owed;
        const n = Math.round(want);
        owed = want - n;
        if (!n) continue;
        if (hex) out.push(`<${hex}>`);
        hex = '';
        out.push(n);
      }
    }
    if (hex) out.push(`<${hex}>`);
    p.front.push(`BT ${run.tint} /${run.face.key} ${num(run.size * run.k)} Tf 1 0 ${run.slant ? 0.2 : 0} 1 ${num(run.X)} ${num(run.Y)} Tm [${out.join(' ')}] TJ ET`);
  }

  /** A sign that none of the types has: drawn. */
  sign(c, x, n, y, look, size, p, flush, X, Y, tint) {
    flush();
    // (a reader takes it that what is written from the right was put down from the left, letter by letter)
    const said = /[\u0590-\u08ff\ufb1d-\ufefc]/.test(c) ? [...c].reverse().join('') : c;
    const g = this.drawn.glyph(`${c}|${look.bold}|${look.italic}`, said, () => {
      const EM = 120;
      const cv = document.createElement('canvas');
      const cx = cv.getContext('2d', { willReadFrequently: true });
      const font = `${look.italic ? 'italic ' : ''}${look.bold ? 'bold ' : ''}${EM}px serif`;
      cx.font = font;
      const m = cx.measureText(c);
      const [l, r, a, d] = [m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent].map(Math.ceil);
      const cols = Math.min(8000, l + r + 2);
      const rows = a + d + 2;
      if (!(cols > 2 && rows > 2)) return { w: m.width / EM };
      cv.width = cols;
      cv.height = rows;
      cx.font = font;
      cx.fillText(c, l + 1, a + 1);
      const { data } = cx.getImageData(0, 0, cols, rows);
      const line = Math.ceil(cols / 8);
      const bits = new Uint8Array(line * rows).fill(255);
      const there = (i) => data[4 * i + 3] > 110;
      // (of a coloured one, an emoji, its outline and what is dark)
      const dark = (i) => 0.3 * data[4 * i] + 0.6 * data[4 * i + 1] + 0.1 * data[4 * i + 2] < 120 || [-3, 3, -3 * cols, 3 * cols].some((o) => !there(i + o));
      for (let i = 0; i < cols * rows; i++) if (there(i) && dark(i)) bits[line * Math.floor(i / cols) + ((i % cols) >> 3)] &= ~(128 >> (i % cols & 7));
      return { w: m.width / EM, x: -(l + 1) / EM, y: -(d + 1) / EM, cols, rows, bits, dot: 1 / EM };
    });
    p.front.push(`BT ${tint} /D${g.set} ${num(size * this.k)} Tf 1 0 0 1 ${num(X(x, n))} ${num(Y(y))} Tm <${g.code.toString(16).padStart(2, '0')}> Tj ET`);
    return g.w * size;
  }

  lay(p, id, x, y, w, h) {
    p.pictures.add(id);
    p.front.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /P${id} Do Q`);
  }

  async drawing(svg, b) {
    const copy = svg.cloneNode(true);
    copy.setAttribute('width', b.width);
    copy.setAttribute('height', b.height);
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await this.redrawn(img, null, b.width, b.height);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** What is behind and around an element: its ground, its rules. */
  box(e, { s, seen }, page, pageAt, X, Y) {
    if (!seen || s.display === 'none') return;
    const ground = rgb(s.backgroundColor);
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((d) => {
      const w = /none|hidden/.test(s[`border${d}Style`]) ? 0 : parseFloat(s[`border${d}Width`]) || 0;
      return w && { w, ...rgb(s[`border${d}Color`]) };
    });
    const filled = ground.a > 0.02 && e !== this.doc.body;
    if (!filled && !sides.some((q) => q && q.a > 0.02)) return;
    const boxes = [...e.getClientRects()];
    boxes.forEach((b, i) => {
      const n = pageAt(b.left);
      const p = page(n).back;
      const area = (c, x, y, w, h) => w > 0 && h > 0 && p.push(`${ink(c)} rg ${num(X(x, n))} ${num(Y(y + h))} ${num(w * this.k)} ${num(h * this.k)} re f`);
      if (filled) area(ground.c.map((v) => 1 - ground.a * (1 - v)), b.left, b.top, b.width, b.height);
      const [t, r, d, l] = sides;
      if (t && t.a > 0.02 && !i) area(t.c, b.left, b.top, b.width, t.w);
      if (d && d.a > 0.02 && i === boxes.length - 1) area(d.c, b.left, b.bottom - d.w, b.width, d.w);
      if (l && l.a > 0.02) area(l.c, b.left, b.top, l.w, b.height);
      if (r && r.a > 0.02) area(r.c, b.right - r.w, b.top, r.w, b.height);
    });
  }

  // ---------------------------------------------------------------- the whole
  /** The table of contents, from either kind of list: [{ title, path, frag, depth }]. */
  async contents() {
    const { book } = this;
    const out = [];
    const add = (title, from, href, depth) => {
      const t = plainText(title || '');
      if (!t || out.length > 2000) return;
      const [path, frag] = href ? resolve(from, href) : [null, ''];
      out.push({ title: t, path, frag, depth });
    };
    if (book.toc) {
      const doc = parse(await book.text(book.toc));
      const navs = [...doc.querySelectorAll('nav')];
      const nav = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '')) || navs[0];
      const walk = (ol, depth) => {
        for (const li of ol.children) {
          if (li.localName !== 'li') continue;
          const a = [...li.children].find((c) => /^(a|span)$/.test(c.localName));
          if (a) add(a.textContent, book.toc, a.getAttribute('href'), depth);
          for (const c of li.children) if (c.localName === 'ol') walk(c, depth + 1);
        }
      };
      const ol = nav && nav.querySelector('ol');
      if (ol) walk(ol, 0);
    }
    if (!out.length && book.ncx) {
      const doc = new DOMParser().parseFromString((await book.text(book.ncx)).replace(/<!DOCTYPE[^>[]*(\[[^\]]*\])?[^>]*>/i, ''), 'text/xml');
      const walk = (e, depth) => {
        for (const p of e.children) {
          if (p.localName !== 'navPoint') continue;
          const own = (name) => [...p.children].find((c) => c.localName === name);
          add((own('navLabel') || {}).textContent, book.ncx, (own('content') || { getAttribute: () => '' }).getAttribute('src'), depth);
          walk(p, depth + 1);
        }
      };
      const map = [...doc.querySelectorAll('*')].find((e) => e.localName === 'navMap');
      if (map) walk(map, 0);
    }
    return out;
  }

  /** A first page with the cover's picture and nothing else. */
  async coverPage() {
    const p = await this.picture(this.book.cover);
    const img = new Image();
    img.src = p.url;
    await img.decode();
    const id = await this.printed(p, img);
    if (!id) return false;
    const [w, h] = [this.width, PAGE.h];
    // (a cover of an unusual shape: all of it, on a ground of its own colour as it is at the edge)
    const s = Math.abs(w / h / (img.naturalWidth / img.naturalHeight) - 1) < 0.03 ? null : Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const [iw, ih] = s ? [img.naturalWidth * s, img.naturalHeight * s] : [w, h];
    await this.pdf.page(w, h, `q ${num(iw)} 0 0 ${num(ih)} ${num((w - iw) / 2)} ${num((h - ih) / 2)} cm /P${id} Do Q`, [id], []);
    return true;
  }

  async run(step) {
    const { book } = this;
    const hasCover = book.cover && !book.fixed ? await this.coverPage().catch((err) => (console.warn('ebook cover', err), false)) : false;
    if (hasCover) this.numbers = 1;
    // the longest chapter says how large the book has its letters
    const files = await Promise.all(book.spine.map(async (p) => (/^image\//.test(book.types.get(p) || '') ? 0 : (await book.blob(p)).size)));
    if (!book.fixed) {
      await this.show(book.spine[files.indexOf(Math.max(...files))]);
      this.body = this.usual();
    }
    const all = files.reduce((a, b) => a + b, 0) || 1;
    let done = 0;
    let shown = 0;
    for (let i = 0; i < book.spine.length; i++) {
      const path = book.spine[i];
      try {
        const { fixed } = await this.show(path);
        const { body } = this.doc;
        // (its own page with the cover: that was the first)
        const twice = hasCover && i < 2 && body.querySelectorAll('img').length === 1 && body.textContent.trim().length < 40;
        if (twice) this.spots.set(path, { page: 0, y: PAGE.h });
        else shown += await this.write(path, fixed);
      } catch (err) {
        console.warn('ebook', path, err);
      }
      done += files[i];
      step(done / all);
    }
    if (!shown) throw new Error('There is nothing to read in this book');
    const spot = ([path, frag]) => this.spots.get(`${path}#${frag}`) || this.spots.get(path) || null;
    for (const [link, to] of this.links) link.to = spot(to);
    const outline = [];
    let last = 0;
    for (const { title, path, frag, depth } of await this.contents().catch(() => [])) {
      const at = path ? spot([path, frag]) : null;
      if (at) last = at.page;
      // (a heading without a place of its own: where the next one is, or else the last)
      outline.push({ title, depth, page: at ? at.page : null, y: at ? at.y : PAGE.h });
    }
    for (let i = outline.length - 1, next = last; i >= 0; i--) outline[i].page === null ? (outline[i].page = next) : (next = outline[i].page);
    const { title, author, lang, print } = book;
    return { pdf: await this.pdf.end({ title, author, lang, print, faces: this.faces, drawn: this.drawn, outline }), cover: hasCover || !!(book.fixed && book.cover) };
  }
}

/** Is a file one of those, by its name or type? */
export const isEbook = (f) => isEbookType(f.type) || EBOOK.test(f.name);

/** An opened book (openEbook) → { pdf: Blob, cover: whether page 1 is its cover }. `step` (0 … 1) as it goes. One at a time. */
let turn = Promise.resolve();
export function typeset(book, step = () => {}) {
  const job = turn.then(async () => {
    const { width } = await estimate(book);
    const setter = new Setter(book, width);
    try {
      await setter.begin();
      return await setter.run(step);
    } finally {
      setter.end();
    }
  });
  turn = job.catch(() => {});
  return job;
}

export { openEbook };

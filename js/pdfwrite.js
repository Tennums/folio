// Writes a PDF as js/typeset.js needs it: pages of text and pictures, in TrueType types of which only the letters used go
// along. What is large (pictures) stays a Blob, so a book full of them isn't held in memory.

const enc = new TextEncoder();
export const num = (n) => String(Math.round(n * 1000) / 1000);
const hex4 = (n) => n.toString(16).padStart(4, '0');

/** Squeezed as a PDF wants it. */
async function squeeze(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}
/** A text outside the pages (a title), in UTF-16. */
const words = (s) => `<feff${[...Array(s.length).keys()].map((i) => hex4(s.charCodeAt(i))).join('')}>`;
const utf16 = (s) => [...Array(s.length).keys()].map((i) => hex4(s.charCodeAt(i))).join('');

/** Which letter each code of a type stands for, so that text can be searched and copied. */
function toUnicode(pairs, digits) {
  const h = (n) => n.toString(16).padStart(digits, '0');
  const out = [`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Folio def /CMapType 2 def 1 begincodespacerange <${h(0)}> <${'f'.repeat(digits)}> endcodespacerange`];
  for (let i = 0; i < pairs.length; i += 100) {
    const part = pairs.slice(i, i + 100);
    out.push(`${part.length} beginbfchar`, ...part.map(([code, s]) => `<${h(code)}> <${utf16(s)}>`), 'endbfchar');
  }
  out.push('endcmap end end');
  return enc.encode(out.join('\n'));
}

// ------------------------------------------------------------------ types
/** A TrueType type: which letters it has, how wide they are, and those that were used cut out of it. */
export class Face {
  constructor(name, data) {
    this.name = name;
    this.data = new Uint8Array(data);
    const v = (this.v = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength));
    this.tables = new Map();
    for (let i = 0, n = v.getUint16(4); i < n; i++) {
      const p = 12 + 16 * i;
      this.tables.set(String.fromCharCode(...this.data.subarray(p, p + 4)), [v.getUint32(p + 8), v.getUint32(p + 12)]);
    }
    const at = (t) => this.tables.get(t)[0];
    const head = at('head');
    this.em = v.getUint16(head + 18);
    this.box = [36, 38, 40, 42].map((k) => (v.getInt16(head + k) * 1000) / this.em);
    this.long = v.getInt16(head + 50) === 1;
    this.asc = v.getInt16(at('hhea') + 4) / this.em;
    this.desc = -v.getInt16(at('hhea') + 6) / this.em;
    this.wide = v.getUint16(at('hhea') + 34);
    this.glyphs = v.getUint16(at('maxp') + 4);
    this.used = new Map([[0, '']]); // glyph → what it stands for
    this.known = new Map();
    const cmap = at('cmap');
    for (let i = 0, n = v.getUint16(cmap + 2); i < n; i++) {
      const p = cmap + v.getUint32(cmap + 8 + 8 * i);
      const kind = v.getUint16(p);
      if (kind === 12 || (kind === 4 && !this.map)) this.map = [kind, p];
    }
  }

  /** The glyph for a character, 0 if there is none. */
  glyph(c) {
    let g = this.known.get(c);
    if (g === undefined) this.known.set(c, (g = this.look(c)));
    return g;
  }
  look(c) {
    const { v } = this;
    const [kind, p] = this.map;
    if (kind === 12) {
      for (let i = 0, n = v.getUint32(p + 12), q = p + 16; i < n; i++, q += 12) if (c >= v.getUint32(q) && c <= v.getUint32(q + 4)) return v.getUint32(q + 8) + c - v.getUint32(q);
      return 0;
    }
    const n = v.getUint16(p + 6);
    for (let k = 0; k < n; k += 2) {
      if (c > v.getUint16(p + 14 + k)) continue;
      const from = v.getUint16(p + 16 + n + k);
      if (c < from) return 0;
      const shift = v.getUint16(p + 16 + 2 * n + k);
      const q = p + 16 + 3 * n + k;
      const off = v.getUint16(q);
      const g = off ? v.getUint16(q + off + 2 * (c - from)) : c;
      return g && (g + shift) & 0xffff;
    }
    return 0;
  }

  /** How far it moves on, in ems. */
  width(g) {
    return this.v.getUint16(this.tables.get('hmtx')[0] + 4 * Math.min(g, this.wide - 1)) / this.em;
  }

  outline(g) {
    const loca = this.tables.get('loca')[0];
    const off = (i) => (this.long ? this.v.getUint32(loca + 4 * i) : 2 * this.v.getUint16(loca + 2 * i));
    const glyf = this.tables.get('glyf')[0];
    return [glyf + off(g), off(g + 1) - off(g)];
  }

  /** The type with the outlines of the letters used only, the others empty: every glyph keeps its number. */
  cut() {
    const keep = new Set(this.used.keys());
    for (const g of keep) {
      const [p, len] = this.outline(g);
      if (!len || this.v.getInt16(p) >= 0) continue;
      // (put together from others)
      for (let q = p + 10, more = true; more; ) {
        const flags = this.v.getUint16(q);
        keep.add(this.v.getUint16(q + 2));
        q += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        more = !!(flags & 0x20);
      }
    }
    const loca = new DataView(new ArrayBuffer(4 * (this.glyphs + 1)));
    const parts = [];
    let at = 0;
    for (let g = 0; g < this.glyphs; g++) {
      loca.setUint32(4 * g, at);
      if (!keep.has(g)) continue;
      const [p, len] = this.outline(g);
      const b = new Uint8Array((len + 3) & ~3);
      b.set(this.data.subarray(p, p + len));
      parts.push(b);
      at += b.length;
    }
    loca.setUint32(4 * this.glyphs, at);
    const glyf = new Uint8Array(at);
    at = 0;
    for (const b of parts) glyf.set(b, at), (at += b.length);

    const own = (t) => this.data.slice(this.tables.get(t)[0], this.tables.get(t)[0] + this.tables.get(t)[1]);
    const head = own('head');
    new DataView(head.buffer).setInt16(50, 1);
    const tables = [['glyf', glyf], ['head', head], ['loca', new Uint8Array(loca.buffer)]];
    for (const t of ['cvt ', 'fpgm', 'hhea', 'hmtx', 'maxp', 'prep']) if (this.tables.has(t)) tables.push([t, own(t)]);
    tables.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const n = tables.length;
    const top = 12 + 16 * n;
    const out = new Uint8Array(tables.reduce((s, [, b]) => s + ((b.length + 3) & ~3), top));
    const v = new DataView(out.buffer);
    const pow = 31 - Math.clz32(n);
    v.setUint32(0, 0x00010000);
    [n, 16 << pow, pow, 16 * n - (16 << pow)].forEach((x, i) => v.setUint16(4 + 2 * i, x));
    let to = top;
    tables.forEach(([t, b], i) => {
      const p = 12 + 16 * i;
      out.set(enc.encode(t), p);
      out.set(b, to);
      let sum = 0;
      for (let k = to; k < to + b.length; k += 4) sum = (sum + v.getUint32(k)) >>> 0;
      v.setUint32(p + 4, sum);
      v.setUint32(p + 8, to);
      v.setUint32(p + 12, b.length);
      to += (b.length + 3) & ~3;
    });
    return out;
  }
}

/**
 * A type made of pictures of letters, for writing that none of the types has (Chinese, Arabic, a rare sign): the browser
 * draws each once, with a type of its own. A code is one byte, so it comes in sets of 250.
 */
export class DrawnFace {
  constructor() {
    this.sets = [];
    this.known = new Map();
  }
  /** `draw()` → { w (how far it moves on), x, y (its lower left corner), cols, rows, bits, dot (the size of one) } in ems. */
  glyph(key, text, draw) {
    let g = this.known.get(key);
    if (g) return g;
    let set = this.sets.at(-1);
    if (!set || set.length >= 250) this.sets.push((set = []));
    g = { set: this.sets.length - 1, code: set.length + 1, text, ...draw() };
    set.push(g);
    this.known.set(key, g);
    return g;
  }
}

// ------------------------------------------------------------------ the file
export class Pdf {
  constructor() {
    this.parts = [];
    this.size = 0;
    this.at = []; // where each object begins
    this.pages = [];
    this.root = this.id();
    this.tree = this.id();
    this.shared = this.id(); // the types
    this.put(enc.encode('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n'));
  }
  id() {
    this.at.push(0);
    return this.at.length;
  }
  put(b) {
    this.parts.push(b);
    this.size += b.size ?? b.length;
  }
  obj(id, dict, data = null) {
    this.at[id - 1] = this.size;
    if (data) {
      this.put(enc.encode(`${id} 0 obj\n<< ${dict} /Length ${data.size ?? data.length} >>\nstream\n`));
      this.put(data);
      this.put(enc.encode('\nendstream\nendobj\n'));
    } else this.put(enc.encode(`${id} 0 obj\n${dict}\nendobj\n`));
    return id;
  }
  async stream(dict, bytes, id = this.id()) {
    return this.obj(id, `${dict} /Filter /FlateDecode`, await squeeze(bytes));
  }

  jpeg(blob, { w, h, parts }) {
    return this.obj(this.id(), `/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8 /ColorSpace /${parts === 1 ? 'DeviceGray' : 'DeviceRGB'} /Filter /DCTDecode`, blob);
  }
  /** Three bytes for each point. */
  pixels(rgb, w, h) {
    return this.stream(`/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8 /ColorSpace /DeviceRGB`, rgb);
  }

  /** `content`: what is drawn; `pictures`: ids of those on it, called /P<id> there; links: [{ box, url | to: { page, y } }]. */
  async page(w, h, content, pictures, links) {
    const id = this.id();
    const body = await this.stream('', enc.encode(content));
    this.pages.push({ id, w, h, body, pictures: [...pictures], links });
  }

  /** `outline`: [{ title, page, y, depth }] in order. */
  async end({ title, author, lang, print, faces, drawn, outline }) {
    const fonts = [];
    for (const [key, f] of faces) if (f.used.size > 1) fonts.push(`/${key} ${await this.face(f)} 0 R`);
    for (let i = 0; i < drawn.sets.length; i++) fonts.push(`/D${i} ${await this.drawnSet(drawn.sets[i])} 0 R`);
    this.obj(this.shared, `<< ${fonts.join(' ')} >>`);
    const spot = ({ page, y }) => `[${this.pages[page].id} 0 R /XYZ null ${num(y)} null]`;
    for (const p of this.pages) {
      const notes = p.links
        .filter((l) => l.url || (l.to && this.pages[l.to.page]))
        .map((l) => `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${l.box.map(num).join(' ')}] ${l.url ? `/A << /S /URI /URI (${l.url.replace(/[()\\]/g, '\\$&')}) >>` : `/Dest ${spot(l.to)}`} >>`);
      this.obj(p.id, `<< /Type /Page /Parent ${this.tree} 0 R /MediaBox [0 0 ${num(p.w)} ${num(p.h)}] /Contents ${p.body} 0 R /Resources << /Font ${this.shared} 0 R${p.pictures.length ? ` /XObject << ${p.pictures.map((i) => `/P${i} ${i} 0 R`).join(' ')} >>` : ''} >>${notes.length ? ` /Annots [${notes.join('\n')}]` : ''} >>`);
    }
    this.obj(this.tree, `<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((p) => `${p.id} 0 R`).join(' ')}] >>`);
    const marks = this.outline(outline.filter((o) => this.pages[o.page]), spot);
    this.obj(this.root, `<< /Type /Catalog /Pages ${this.tree} 0 R${marks ? ` /Outlines ${marks} 0 R` : ''}${lang ? ` /Lang ${words(lang)}` : ''} >>`);
    const info = this.obj(this.id(), `<<${title ? ` /Title ${words(title)}` : ''}${author ? ` /Author ${words(author)}` : ''} /Producer (Folio) >>`);
    const from = this.size;
    const n = this.at.length + 1;
    this.put(enc.encode(`xref\n0 ${n}\n0000000000 65535 f \n${this.at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${n} /Root ${this.root} 0 R /Info ${info} 0 R /ID [<${print}> <${print}>] >>\nstartxref\n${from}\n%%EOF\n`));
    return new Blob(this.parts, { type: 'application/pdf' });
  }

  outline(list, spot) {
    if (!list.length) return 0;
    const top = { id: this.id(), kids: [], depth: -1 };
    const line = [top];
    for (const o of list) {
      while (line.length > 1 && line.at(-1).depth >= o.depth) line.pop();
      const node = { ...o, id: this.id(), kids: [], up: line.at(-1) };
      node.up.kids.push(node);
      line.push(node);
    }
    const write = (node) => {
      const { kids } = node;
      const ends = kids.length ? ` /First ${kids[0].id} 0 R /Last ${kids.at(-1).id} 0 R /Count ${node === top ? kids.length : -kids.length}` : '';
      if (node === top) this.obj(top.id, `<< /Type /Outlines${ends} >>`);
      else {
        const its = node.up.kids;
        const i = its.indexOf(node);
        this.obj(node.id, `<< /Title ${words(node.title)} /Parent ${node.up.id} 0 R${i ? ` /Prev ${its[i - 1].id} 0 R` : ''}${i < its.length - 1 ? ` /Next ${its[i + 1].id} 0 R` : ''} /Dest ${spot(node)}${ends} >>`);
      }
      kids.forEach(write);
    };
    write(top);
    return top.id;
  }

  async face(f) {
    const gids = [...f.used.keys()].sort((a, b) => a - b);
    const cut = f.cut();
    const file = await this.stream(`/Length1 ${cut.length}`, cut);
    const name = `FOLIOA+${f.name}`;
    const about = this.obj(this.id(), `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${f.box.map(Math.round).join(' ')}] /ItalicAngle 0 /Ascent ${Math.round(f.asc * 1000)} /Descent ${-Math.round(f.desc * 1000)} /CapHeight 700 /StemV 80 /FontFile2 ${file} 0 R >>`);
    const cid = this.obj(this.id(), `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${about} 0 R /DW 0 /W [${gids.map((g) => `${g} [${num(f.width(g) * 1000)}]`).join(' ')}] /CIDToGIDMap /Identity >>`);
    const uni = await this.stream('', toUnicode(gids.filter((g) => f.used.get(g)).map((g) => [g, f.used.get(g)]), 4));
    return this.obj(this.id(), `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${uni} 0 R >>`);
  }

  async drawnSet(set) {
    const procs = [];
    const pics = [];
    for (const g of set) {
      const k = 1000;
      let body = `${num(g.w * k)} 0 0 0 0 0 d1`;
      if (g.cols) {
        const pic = await this.stream(`/Type /XObject /Subtype /Image /ImageMask true /Width ${g.cols} /Height ${g.rows} /BitsPerComponent 1`, g.bits);
        pics.push(`/G${g.code} ${pic} 0 R`);
        const [W, H] = [g.cols * g.dot * k, g.rows * g.dot * k];
        body = `${num(g.w * k)} 0 ${num(g.x * k)} ${num(g.y * k)} ${num(g.x * k + W)} ${num(g.y * k + H)} d1 q ${num(W)} 0 0 ${num(H)} ${num(g.x * k)} ${num(g.y * k)} cm /G${g.code} Do Q`;
      }
      procs.push(`/g${g.code} ${await this.stream('', enc.encode(body))} 0 R`);
    }
    const uni = await this.stream('', toUnicode(set.map((g) => [g.code, g.text]), 2));
    return this.obj(this.id(), `<< /Type /Font /Subtype /Type3 /FontBBox [-500 -1000 4000 1500] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 1 /LastChar ${set.length} /Widths [${set.map((g) => num(g.w * 1000)).join(' ')}] /Encoding << /Type /Encoding /Differences [1 ${set.map((g) => `/g${g.code}`).join(' ')}] >> /CharProcs << ${procs.join(' ')} >> /Resources << /XObject << ${pics.join(' ')} >> >> /ToUnicode ${uni} 0 R >>`);
  }
}

// Import PDFs, EPUBs and Kindle books into the library and export them back out with annotations flattened in.

import { EPUB_V, isEbook, openEbook, typeset } from './typeset.js';
import { openPdf, readMeta, readOutline, renderPageToCanvas, canvasToBlob } from './pdfdoc.js';
import { chooseLook } from './textures.js';
import { bookDims } from './book3d.js';
import { strokePolygons, strokeLook } from './ink.js';
import { fromFor } from './leaves.js';
import { isNote, noteColor } from './postit.js';
import * as store from './store.js';
import { analyseCover, COVER_V, coverCut, judgeCover } from './cover.js';

const AHEAD = 2; // files fetched while another is being bound

function newId() {
  return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * Import files one at a time (keeps memory low on iPad).
 *   shelf, shelfName  put the new books on one of your shelves
 *   sectionFor(file)  their section on it (a folder's subfolder), or null
 *   metaFor(file, meta)  change what is known about it (its title, its author) before it is bound and stored
 *   onAdded(meta)     after each book is stored
 * @returns {Promise<{added: object[], skipped: string[], failed: string[], known: {meta, file}[]}>}
 *   known: files that were already in the library, with the book they are
 */
export async function importFiles(files, existing, onProgress, { shelf = null, shelfName = null, order = null, sectionFor = null, metaFor = null, onAdded = null } = {}) {
  const added = [];
  const skipped = [];
  const failed = [];
  const already = [];
  const byPrint = new Map(existing.filter((m) => m.fingerprint).map((m) => [m.fingerprint, m]));
  const known = new Set(byPrint.keys());
  const list = [...files];
  // (from Zotero: while one is being bound, the next are on their way)
  const coming = new Map();
  const fetchAhead = (i) => {
    for (let j = i; j <= Math.min(i + AHEAD, list.length - 1); j++) {
      if (!list[j].fetch || coming.has(j)) continue;
      const pdf = list[j].fetch();
      pdf.catch(() => {}); // (said when its turn comes)
      coming.set(j, pdf);
    }
  };
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (!isBook(file)) {
      skipped.push(file.name);
      continue;
    }
    onProgress && onProgress(i, list.length, file.name);
    let doc = null;
    try {
      fetchAhead(i);
      // (a copy: a chosen file may be moved or changed)
      let pdf = await (coming.get(i) || file.arrayBuffer().then((buf) => new Blob([buf], { type: 'application/pdf' })));
      const epub = isEbook(file) ? await openEbook(pdf) : null;
      if (!epub) doc = await openPdf(pdf);
      const fp = `${epub ? epub.print : (doc.fingerprints && doc.fingerprints[0]) || ''}:${file.size}`;
      if (known.has(fp)) {
        skipped.push(file.name);
        if (byPrint.has(fp)) already.push({ meta: byPrint.get(fp), file });
        continue;
      }
      let ownCover = false;
      if (epub) {
        ({ pdf, cover: ownCover } = await typeset(epub, (k) => onProgress && onProgress(i + k - 0.5, list.length, file.name)));
        doc = await openPdf(pdf);
      }
      const m = await readMeta(doc, file.name);
      const names = { title: m.title, author: m.author };
      if (metaFor) metaFor(file, names);
      const outline = await readOutline(doc);
      const coverW = 1024;
      const cover = await renderPageToCanvas(doc, 1, coverW, Math.round(coverW / m.coverAspect));
      const analysis = ownCover ? knownCover(cover) : await judgeCover(cover, doc);
      const coverBlob = await canvasToBlob(cover, 'image/jpeg', 0.86);
      cover.width = cover.height = 1;
      const id = newId();
      const look = chooseLook(id, names.title, analysis);
      const meta = {
        id,
        ...names,
        ...(epub && epub.series && { series: epub.series }),
        ...(epub && epub.blurb && { blurb: epub.blurb }),
        ...(epub && epub.tags && { tags: epub.tags }),
        pages: m.pages,
        aspect: m.aspect,
        pageW: m.pageW,
        pageH: m.pageH,
        size: pdf.size,
        fileName: file.name,
        addedAt: Date.now() + i,
        openedAt: 0,
        spread: 0,
        bookmarks: [],
        outline: outline.slice(0, 400),
        fingerprint: fp,
        look,
        ...(epub && { epub: EPUB_V }),
        coverV: COVER_V,
        shelf,
        shelfName,
        section: (shelf && sectionFor && sectionFor(file)) || null,
        ...(order != null ? { order: order + i } : {}),
      };
      if (ownCover) meta.cut = 2; // (then its first page)
      else if (analysis.text) meta.cut = 1; // (should you want it on the outside, it is still there to read)
      else if (look.coverMode === 'image') meta.cut = await coverCut(doc).catch(() => undefined);
      if (fromFor(meta) > 1) meta.from = fromFor(meta);
      await store.addBook(meta, pdf, coverBlob);
      known.add(fp);
      byPrint.set(fp, meta);
      added.push(meta);
      onAdded && onAdded(meta);
    } catch (err) {
      console.error('import failed', file.name, err);
      failed.push(/copy-protected/.test(err.message) ? `${file.name} (copy-protected)` : file.name);
    } finally {
      coming.delete(i);
      if (doc) doc.destroy();
    }
  }
  return { added, skipped, failed, known: already };
}

/** A file that can be a book here. */
export const isBook = (f) => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name) || isEbook(f);

/** What judgeCover says, where the book itself says that its first page is the cover. */
export const knownCover = (canvas) => ({ ...analyseCover(canvas), designed: true, filled: true, text: false });

// ------------------------------------------------------------------ folders
const HIDDEN = (seg) => seg.startsWith('.') || seg === '__MACOSX';

/**
 * Sort a folder's files into shelves: the folder itself becomes a shelf (several dropped folders, several
 * shelves) and each subfolder a section on it ("Ancient / Greek" for a folder inside a folder). Hidden files
 * and macOS's "._" companions are left out. `pathOf(file)` gives "Folder/Sub/file.pdf".
 * @returns {{ name: string, files: File[], sectionOf: Map<File, string|null> }[]}
 */
export function folderShelves(files, pathOf = (f) => f.webkitRelativePath || f.name) {
  const out = new Map();
  const list = [...files]
    .map((f) => ({ f, parts: pathOf(f).split('/').filter(Boolean) }))
    .filter(({ f, parts }) => isBook(f) && !parts.some(HIDDEN))
    .sort((a, b) => collator.compare(a.parts.join('/'), b.parts.join('/')));
  for (const { f, parts } of list) {
    const name = parts.length > 1 ? parts[0] : '';
    if (!out.has(name)) out.set(name, { name, files: [], sectionOf: new Map() });
    const g = out.get(name);
    g.files.push(f);
    const sub = parts.slice(1, -1);
    g.sectionOf.set(f, sub.length ? sub.join(' / ') : null);
  }
  return [...out.values()];
}
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Every file under the folders dropped on the page (desktop browsers), as [File, "Folder/Sub/file.pdf"]. */
export async function filesFromDrop(items) {
  const entries = [...items].map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
  const out = [];
  const readAll = (dir) =>
    new Promise((resolve) => {
      const reader = dir.createReader();
      const all = [];
      const more = () =>
        reader.readEntries(
          (batch) => {
            if (!batch.length) return resolve(all);
            all.push(...batch);
            more();
          },
          () => resolve(all),
        );
      more();
    });
  const walk = async (entry, path) => {
    if (entry.isFile) {
      const file = await new Promise((res) => entry.file(res, () => res(null)));
      if (file) out.push([file, path + entry.name]);
    } else if (entry.isDirectory && !HIDDEN(entry.name)) {
      for (const child of await readAll(entry)) await walk(child, `${path}${entry.name}/`);
    }
  };
  for (const e of entries) await walk(e, '');
  return { pairs: out, hasFolder: entries.some((e) => e.isDirectory) };
}

/** Map a point in the book's page box (u across, v down) to PDF user space for this page. */
function boxToPdf(u, v, page, boxAspect) {
  const crop = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  // size of the page as displayed (rotation applied)
  const vw = rot % 180 === 0 ? crop.width : crop.height;
  const vh = rot % 180 === 0 ? crop.height : crop.width;
  // the page was fitted (letterboxed) into the box when rendered
  const pageAspect = vw / vh;
  let fw = 1;
  let fh = 1;
  if (pageAspect > boxAspect) fh = boxAspect / pageAspect;
  else fw = pageAspect / boxAspect;
  const pu = (u - (1 - fw) / 2) / fw;
  const pv = (v - (1 - fh) / 2) / fh;
  let X;
  let Y;
  switch (rot) {
    case 90:
      X = crop.x + pv * crop.width;
      Y = crop.y + pu * crop.height;
      break;
    case 180:
      X = crop.x + crop.width - pu * crop.width;
      Y = crop.y + pv * crop.height;
      break;
    case 270:
      X = crop.x + crop.width - pv * crop.width;
      Y = crop.y + crop.height - pu * crop.height;
      break;
    default:
      X = crop.x + pu * crop.width;
      Y = crop.y + crop.height - pv * crop.height;
  }
  return { X, Y, boxW: vw / fw };
}

export async function exportAnnotated(meta) {
  const { PDFDocument, PDFHexString, rgb, BlendMode } = await import('../vendor/pdf-lib/pdf-lib.esm.min.js');
  const blob = await store.getFile(meta.id);
  if (!blob) throw new Error('The PDF file is missing.');
  const bytes = await blob.arrayBuffer();
  const marks = await store.getMarks(meta.id);
  const d = bookDims(meta.pages, meta.aspect);
  const boxAspect = d.Wp / d.Hp;
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  let count = 0;
  for (const [pageNum, strokes] of marks) {
    if (pageNum < 1 || pageNum > pdf.getPageCount()) continue;
    const page = pdf.getPage(pageNum - 1);
    // page box (u across, v down) → PDF user space is a similarity: fix it from three points
    const o = boxToPdf(0, 0, page, boxAspect);
    const ex = boxToPdf(1, 0, page, boxAspect);
    const ey = boxToPdf(0, 1, page, boxAspect);
    const W = o.boxW; // the stroke outlines are built in points, so their curves keep their detail
    const H = W / boxAspect;
    const at = (u, v) => [o.X + (ex.X - o.X) * u + (ey.X - o.X) * v, o.Y + (ex.Y - o.Y) * u + (ey.Y - o.Y) * v];
    for (const s of strokes) {
      if (isNote(s)) {
        // a post-it goes along as what a PDF has for that: a note to open, in any reader
        const c = noteColor(s.c).rgb.map((x) => x / 255);
        for (const [x0, y0, x1, y1] of s.on || []) {
          const path = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([u, v], i) => at(u, v).map((x, k) => (k ? -x : x).toFixed(2)).join(' ').replace(/^/, i ? 'L' : 'M')).join('');
          page.drawSvgPath(`${path}Z`, { x: 0, y: 0, color: rgb(...c), opacity: 0.5, blendMode: BlendMode.Multiply });
        }
        const [X, Y] = at(Math.min(0.97, Math.max(0.03, s.u)), s.v);
        const said = [s.t && `“${s.t}”`, s.text].filter(Boolean).join('\n\n');
        page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Name: 'Note', Rect: [X - 10, Y - 10, X + 10, Y + 10], Contents: PDFHexString.fromText(said), C: c, F: 4, Open: false })));
        count++;
        continue;
      }
      if (!s.pts || s.pts.length < 2) continue;
      const look = strokeLook(s);
      let path = '';
      for (const poly of strokePolygons(s, W, H)) {
        for (let i = 0; i < poly.length; i += 2) {
          const u = poly[i] / W;
          const v = poly[i + 1] / H;
          const X = o.X + (ex.X - o.X) * u + (ey.X - o.X) * v;
          const Y = o.Y + (ex.Y - o.Y) * u + (ey.Y - o.Y) * v;
          // drawSvgPath draws relative to (0,0) with y pointing down → negate Y
          path += `${i ? 'L' : 'M'}${X.toFixed(2)} ${(-Y).toFixed(2)}`;
        }
        path += 'Z';
      }
      // one nonzero fill per stroke: like on screen, a stroke never darkens where it crosses itself
      page.drawSvgPath(path, {
        x: 0,
        y: 0,
        color: rgb(look.rgb[0] / 255, look.rgb[1] / 255, look.rgb[2] / 255),
        // a pencil's grain stays on screen; in the PDF it is an even grey of the same weight
        opacity: look.alpha * look.cover,
        blendMode: look.kind === 'pen' ? BlendMode.Normal : BlendMode.Multiply,
      });
      count++;
    }
  }
  const out = await pdf.save();
  const base = (meta.fileName || meta.title || 'book').replace(/\.(pdf|epub|mobi|azw3?)$/i, '');
  return { blob: new Blob([out], { type: 'application/pdf' }), name: `${base} (annotated).pdf`, count };
}

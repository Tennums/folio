// Folio — app bootstrap: renderer, scene, lights, camera framing, input routing, library state.

import * as THREE from 'three';
import { SECTION_GAP, Shelf, SHELF_Z, SPINE_GAP } from './shelf.js';
import { Hall, PLANK_WIDE } from './hall.js';
import { Reader } from './reader.js';
import { Lighting } from './lighting.js';
import { Palette, WALLS } from './palette.js';
import { Stage } from './stage.js';
import { LampShow } from './lampshow.js';
import { Titles } from './titles.js';
import { edgesPicture } from './bookmats.js';
import { loadBindings, setDefaultBinding } from './binding.js';
import { bookDims, restyleBookMaterials, SHELF_SCALE } from './book3d.js';
import { UI } from './ui.js';
import { Loupe } from './loupe.js';
import * as store from './store.js';
import { makeBackup, openBackup, restoreBackup } from './backup.js';
import { importFiles, exportAnnotated, folderShelves, filesFromDrop, knownCover } from './library.js';
import { EPUB_V, openEbook, typeset } from './typeset.js';
import { dontFetch, loadLink, placeBooks, readLibrary, remoteFile, saveLink, takeNames, takeSource } from './zotero.js';
import { loadTags, saveTags, toggleTag } from './tags.js';
import { askAbout, askNas, byFolder, compareNas, fetchFromNas, leaveOnNas, loadNas, nasCover, nasUrl, placeNas, readNas, saveNas, shapeOf } from './nas.js';
import { fromFor, fromOf, relay } from './leaves.js';
import { sameMarks } from './notes.js';
import { Sync } from './sync.js';
import { canvasToBlob, openPdf, openRemotePdf, readMeta, readOutline, renderPageToCanvas, samplePages, TONE_V } from './pdfdoc.js';
import { COVER_V, coverCut, judgeCover } from './cover.js';
import { GROUPS, ORDERS, authorName, layout as arrangeLayout, onPlanks, titleKey, sortBooks, loadShelves, saveShelves, reconcileShelves, newShelfId, seedManualOrder, orderBetween } from './arrange.js';
import { chooseLook, hexToRgb, luminance } from './textures.js';
import { PaperMaps } from './papermaps.js';
import { fromType, reliefOf, resolvePaper, loadLibraryPaper, saveLibraryPaper, loadLivingWear, saveLivingWear, loadStrongThrough, saveStrongThrough } from './paper.js';
import { clamp, lerp } from './anim.js';
import { nameIt } from './icons.js';

const DEG = Math.PI / 180;
const ZOTERO_REST = 10 * 60e3; // (ms) between two looks at what is new in Zotero
const NAS_REST = 5 * 60e3; // … at the folder on the NAS
const NAS_SOON = 6e3; // … while its books are still being looked into
const FOV = 18;
const _corner = new THREE.Vector3();
const _v = new THREE.Vector3();

/** Two colours the same but for rounding? */
const near = (a, b) => hexToRgb(a).every((v, i) => Math.abs(v - hexToRgb(b)[i]) <= 8);

function pref(key, fallback) {
  try {
    const v = localStorage.getItem('folio.' + key);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function setPref(key, value) {
  try {
    localStorage.setItem('folio.' + key, value);
  } catch {}
}

/**
 * A font face that failed to load (a hiccup while the offline cache was filling, say) stays failed for the
 * whole visit, and the browser quietly draws with Georgia or the system mono instead. Load any such face again
 * from its own @font-face rule before the first spine or title is drawn.
 */
async function retryFailedFonts() {
  const failed = [...document.fonts].filter((f) => f.status === 'error');
  if (!failed.length) return;
  const rules = [];
  for (const sheet of document.styleSheets) {
    let list;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    for (const r of list) if (r.type === CSSRule.FONT_FACE_RULE) rules.push(r);
  }
  const norm = (v) => String(v || '').replace(/['"]/g, '').trim().toLowerCase();
  const jobs = [];
  for (const f of failed) {
    for (const r of rules) {
      const st = r.style;
      if (norm(st.getPropertyValue('font-family')) !== norm(f.family)) continue;
      if (norm(st.getPropertyValue('font-weight') || '400') !== norm(f.weight)) continue;
      if (norm(st.getPropertyValue('font-style') || 'normal') !== norm(f.style)) continue;
      const m = /url\((['"]?)(.*?)\1\)/.exec(st.getPropertyValue('src'));
      if (!m) continue;
      const url = new URL(m[2], r.parentStyleSheet.href || location.href).href;
      const range = st.getPropertyValue('unicode-range');
      const face = new FontFace(f.family, `url(${url})`, { weight: f.weight, style: f.style, ...(range ? { unicodeRange: range } : {}) });
      document.fonts.add(face);
      jobs.push(face.load().catch(() => {}));
    }
  }
  await Promise.all(jobs);
}

// with these you read on, or look closer: they don't call the bars over the text
const READING_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'PageUp', 'PageDown', '+', '=', '-', '0', 'Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

class App {
  constructor() {
    this.canvas = document.getElementById('stage');
    this.isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1;
    this.penSeen = false;
    this.metas = [];
    this.sort = ORDERS.some((o) => o.key === pref('sort', 'added')) ? pref('sort', 'added') : 'added';
    this.group = GROUPS.some((g) => g.key === pref('group', 'none')) ? pref('group', 'none') : 'none';
    this.reverse = pref('reverse', '0') === '1';
    this.plank = pref('plank', 'none');
    this.ownPlank = pref('plank', null) != null; // (you chose it)
    this.shelves = loadShelves();
    this.tags = loadTags(); // which of them have a bookcase
    this.marks = new Map();
    this.libraryPaper = loadLibraryPaper(); // the paper of every book that hasn't one of its own
    this.livingWear = loadLivingWear(); // books wear as you read them (an option in Settings)
    this.strongThrough = loadStrongThrough(); // the other side's print shows more than it would (another)
    this.handledCache = new WeakMap();
    this.theme = WALLS.some((w) => w.key === pref('theme', 'light')) ? pref('theme', 'light') : 'light';
    this.dirty = 3;
    this.lastT = performance.now() / 1000;
    this.pending = null;
    this.clock = 0; // app time in seconds (scaled), drives every animation
    this.timeScale = 1; // debugging: < 1 for slow motion
    this.tapMs = 450; // longest press that still counts as a tap
  }

  async init() {
    // canvas text needs the faces loaded before any spine / cover is drawn
    await Promise.all([
      document.fonts.load('400 40px "Folio Serif"'),
      document.fonts.load('italic 400 40px "Folio Serif"'),
      document.fonts.load('400 40px "Folio Caps"'),
      document.fonts.load('400 40px "Folio Display"'),
      document.fonts.load('italic 400 40px "Folio Display"'),
    ]).catch(() => {});
    await retryFailedFonts();

    this.initRenderer();
    this.initScene();
    this.ui = new UI(this);
    this.shelf = new Shelf(this);
    this.hall = new Hall(this);
    this.reader = new Reader(this);
    this.lighting = new Lighting(this);
    this.magnifier = new Loupe();
    this.sync = new Sync(this);
    this.shelf.onSelect = (e) => this.onSelect(e);
    this.setTheme(null, true);
    this.ui.setSortLabel(this.arrangeLabel());
    this.shelf.onRowChange = (row) => this.onRowChange(row);
    this.shelf.setPlank(this.plank, this.theme === 'dark');
    this.resize();
    this.bindInput();
    await this.loadLibrary();
    this.lighting.restore(); // the room light left on last time
    this.ui.syncLight(this.lighting);
    store.persist();
    if (this.shelf.rows.length > 3) this.enterHall(true); // (a library of some size: all of it first)
    store.onOtherTab((news) => this.fromOtherTab(news));
    this.sync.start(); // (before the books of the NAS: most of what comes is for those)
    this.findZotero();
    this.watchZotero();
    this.findNas();
    requestAnimationFrame((t) => this.frame(t));
    setTimeout(() => this.reader.warm(), 1500); // the open book's parts and shaders, before the first one opens
  }

  // ================================================================= renderer & scene
  initRenderer() {
    const r = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = r;
    this.maxAniso = Math.min(8, r.capabilities.getMaxAnisotropy());
    this.canvas.addEventListener('webglcontextlost', (e) => e.preventDefault()); // (it comes back)
    this.canvas.addEventListener('webglcontextrestored', () => this.repaint());
  }

  /**
   * The system took the graphics chip away for a while, as an iPad may from an app in the background. What is still in
   * memory three.js sends again by itself; this draws again what was only kept on the chip.
   */
  repaint() {
    loadBindings(this.renderer, () => this.invalidate());
    this.shared.paper.restore();
    this.lighting.beams.restore();
    this.stage.stale = true;
    this.hall.repaint();
    this.reader.repaint();
    this.invalidate();
  }

  initScene() {
    const scene = new THREE.Scene();
    this.scene = scene;
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 1200);
    this.cameraBase = new THREE.Vector3(0, 0, 54);

    this.palette = new Palette();
    this.stage = new Stage(this); // what the books stand on
    scene.add(this.stage.mesh);
    this.lamps = new LampShow(this); // the candle and the lamps
    scene.add(this.lamps.group);
    this.titles = new Titles(this); // the titles, in a row behind the books
    scene.add(this.titles.group);

    // shared textures / materials
    const redraw = () => this.invalidate();
    // (a paper's picture loads when a book opens, or once you rest on a book on the shelf: onSelect)
    const paper = new PaperMaps(this.renderer, { aniso: this.maxAniso, changed: redraw, relief: reliefOf });
    loadBindings(this.renderer, redraw); // cloth and leather
    this.shared = { paper, edges: edgesPicture(this.maxAniso, redraw) };
  }

  get width() {
    return this.w || window.innerWidth;
  }
  get height() {
    return this.h || window.innerHeight;
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.w = w;
    this.h = h;
    this.lightRate = 30; // how often a second moving light is drawn; frame() lowers it where the device can't keep up
    this.strain = 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2); // (another screen, or the browser's own zoom, changes it)
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // framing: books ≈ 64 % of the height, but always show a few volumes either side
    const tanH = Math.tan((FOV * DEG) / 2);
    const bookH = 24.3 * 0.8;
    const aspect = w / h;
    const dH = bookH / (0.64 * 2 * tanH);
    const minW = aspect < 0.8 ? 27 : 34;
    const dW = minW / (2 * tanH * aspect);
    const dist = Math.max(dH, dW);
    const centerPx = h * 0.515;
    const yOff = ((centerPx - h / 2) / h) * 2 * tanH * dist;
    this.cameraBase.set(0, yOff, SHELF_Z + dist);
    this.camera.position.copy(this.cameraBase);
    this.camera.updateProjectionMatrix();
    if (this.stage) this.stage.stale = true;
    this.magnifier && this.magnifier.setSize(w, h, this.renderer.getPixelRatio(), this.renderer.capabilities.maxTextureSize);
    this.titles.layout();
    if (this.reader) this.reader.resize();
    if (this.hall) this.hall.resize();
    if (this.ui) this.ui.placePop();
    this.invalidate();
  }

  worldPerPx(z) {
    const dist = this.cameraBase.z - z;
    return (2 * Math.tan((FOV * DEG) / 2) * dist) / this.height;
  }

  invalidate() {
    this.dirty = Math.max(this.dirty, 2);
  }

  // ================================================================= library
  async loadLibrary(selectId, { animate = false } = {}) {
    this.metas = await store.listBooks();
    // books from before one type system for every spine were given a random style (serif, mono or sans): they
    // take the house style once; a style picked later in Details stays
    const retype = this.metas.filter((m) => m.look && (m.look.type || 0) < 2);
    for (const m of retype) {
      m.look = { ...m.look, spineStyle: 'serif', type: 2 };
      // and the foils that stood apart from the rest (coral, mint) become gold
      if (['#e58a6a', '#9fd0c0'].includes(m.look.accent)) m.look.accent = '#d9ab5f';
    }
    if (retype.length) store.putBooks(retype).catch((e) => console.warn('retype', e));
    this.marks = await store.countMarks().catch(() => new Map());
    const laid = [];
    for (const m of this.metas) if (await this.lay(m)) laid.push(m);
    if (laid.length) store.putBooks(laid).catch((e) => console.warn('lay', e));
    if (reconcileShelves(this.shelves, this.metas)) saveShelves(this.shelves);
    if (!selectId) {
      const recent = [...this.metas].sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))[0];
      selectId = recent ? recent.id : null;
    }
    this.arrange(selectId, { animate });
    this.ui.setCount(this.metas.length);
    this.invalidate();
    this.backfillPaperTone();
  }

  /**
   * A cover printed on the outside is not a page inside as well (leaves.js): when that has changed for a book, or more is
   * known about it, its pages are laid on the leaves anew. Whether anything changed (then it wants saving).
   */
  async lay(meta) {
    let kept = false;
    const r = this.reader;
    const open = r.isOpen && r.meta.id === meta.id;
    if (meta.cut == null && fromFor(meta) > 1) {
      // (you wrote on page 1: it stays inside too)
      const marks = open ? r.ink.marks : await store.getMarks(meta.id).catch(() => new Map());
      if ((marks.get(1) || []).length) {
        meta.cut = 1;
        kept = true;
      }
    }
    const to = fromFor(meta);
    if (to === fromOf(meta) || (open && r.phase !== 'reading')) return kept; // (one just being opened: once it is shut)
    relay(meta, to);
    if (open) r.relaid(to);
    else this.shelf.relaid(meta);
    return true;
  }

  /**
   * The colour of a book's pages (a scan's yellowed leaves), for its page block on the shelf: measured in the background
   * after it was added, one book at a time, never while one is being read (its own pages come first) and not the very
   * large files (they get it when opened).
   */
  async backfillPaperTone() {
    if (this.toneBusy) return;
    this.toneBusy = true;
    const tried = (this.toneTried = this.toneTried || new Set());
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      for (;;) {
        await wait(1200);
        while (this.reader.active) await wait(2500);
        // (page 1 is outside: is it a cover, and what comes behind it?)
        const unsure = (x) => x.look && x.look.coverMode === 'image' && x.pages > 1 && (x.cut == null || x.coverV !== COVER_V);
        // (the books you are reading first)
        const m = this.metas
          .filter((x) => !x.away && (!x.pageTone || x.inner == null || unsure(x)) && !tried.has(x.id))
          .sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0))[0];
        if (!m) break;
        tried.add(m.id);
        const blob = await store.getFile(m.id).catch(() => null);
        if (!blob) continue;
        if (blob.size > 150e6) {
          if (unsure(m) && m.pageTone) await this.judge(m, null).catch((err) => console.warn('cover', m.title, err));
          continue;
        }
        let doc = null;
        try {
          doc = await openPdf(blob);
          if (unsure(m)) await this.judge(m, doc);
          if (m.pageTone && m.inner != null) continue;
          const { tone, inner } = await samplePages(doc, fromOf(m));
          // the library may have been reloaded meanwhile: write to the book as it is now
          const cur = this.metas.find((x) => x.id === m.id);
          if (!cur) continue;
          cur.inner ??= inner;
          const toned = !tone || cur.pageTone;
          if (!toned) {
            cur.pageTone = tone;
            cur.toneV = TONE_V;
          }
          await store.putBook(cur);
          const e = this.shelf.all.get(cur.id);
          if (e) e.meta.inner = cur.inner;
          if (toned) continue;
          if (e) {
            e.meta.pageTone = tone;
            if (e !== this.shelf.hiddenEntry) this.shelf.syncPaper(e);
          }
          this.invalidate();
        } catch (err) {
          console.warn('paper tone', m.title, err);
        } finally {
          if (doc) doc.destroy();
        }
      }
    } finally {
      this.toneBusy = false;
    }
  }

  /**
   * Page 1 is on the outside of this book: is that right (cover.js)? If it only got there by its colour, as it did before
   * COVER_V 2, it comes back inside and the book gets a cloth like any other; what you chose yourself stays. A page of print
   * is inside either way. `doc` is null for a very large file: its cover's picture and its paper's colour have to do.
   */
  async judge(meta, doc) {
    let canvas;
    if (doc) {
      const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
      canvas = await renderPageToCanvas(doc, 1, 1024, Math.round((1024 * height) / width));
    } else {
      const pic = await createImageBitmap(await store.getCover(meta.id));
      canvas = document.createElement('canvas');
      canvas.width = pic.width;
      canvas.height = pic.height;
      canvas.getContext('2d').drawImage(pic, 0, 0);
      pic.close();
    }
    const v = await judgeCover(canvas, doc, meta.pageTone);
    canvas.width = canvas.height = 1;
    const cut = v.text ? 1 : meta.cut ?? (doc ? await coverCut(doc) : undefined);
    const cur = this.metas.find((x) => x.id === meta.id); // (the library may have been reloaded meanwhile)
    const r = this.reader;
    if (!cur || !cur.look || cur.look.coverMode !== 'image') return;
    if (r.isOpen && r.meta.id === cur.id) {
      this.toneTried.delete(cur.id); // (its pages stay where they are while you read: again when it is shut)
      return;
    }
    const wrong = cur.coverV !== COVER_V && v.filled && !v.designed;
    if (cur.cut !== 1) cur.cut = cut;
    cur.coverV = COVER_V;
    if (wrong) {
      const was = chooseLook(cur.id, cur.title, { ...v, designed: true });
      const { cloth, ink, accent, coverMode } = chooseLook(cur.id, cur.title, v);
      // (a cloth of your own choice stays)
      this.setLook(cur, near(cur.look.cloth, was.cloth) ? { cloth, ink, accent, coverMode } : { coverMode });
    } else {
      await this.lay(cur);
      await store.putBook(cur);
    }
  }

  // ---------------------------------------------------------------- flags
  /**
   * A tap on a flag. The first only raises it and shows where it leads, so a stray tap never takes you away;
   * tapping it again (or its label) goes there, keeping your place to go back to.
   */
  flagTap(hit, where) {
    const pk = this.peek;
    if (pk && pk.where === where && pk.flag.key === hit.flag.key && pk.entry === hit.entry) {
      this.goToFlag();
      return;
    }
    this.clearPeek();
    this.peek = { ...hit, where };
    if (where === 'shelf') this.shelf.liftFlag(hit.entry, hit.flag.key);
    this.ui.showFlagTip(hit.flag, () => this.goToFlag());
    clearTimeout(this.peekT);
    this.peekT = setTimeout(() => this.clearPeek(), this.peekMs || 6000);
    this.invalidate();
  }

  clearPeek() {
    const pk = this.peek;
    if (!pk) return;
    this.peek = null;
    clearTimeout(this.peekT);
    if (pk.where === 'shelf') this.shelf.liftFlag(pk.entry, null);
    this.ui.hideFlagTip();
    this.invalidate();
  }

  goToFlag() {
    const pk = this.peek;
    if (!pk) return;
    this.clearPeek();
    if (pk.flag.note) this.reader.goToPage(pk.flag.page);
    else if (pk.where === 'reader') this.reader.jumpTo(pk.flag.spread);
    else if (!this.reader.isOpen) {
      this.ui.closePanel();
      this.reader.open(pk.entry, { at: pk.flag.page });
    }
  }

  /** Keep a raised flag's label beside it (or drop the flag when it has gone from view). */
  placePeek() {
    const pk = this.peek;
    if (!pk) return;
    let box = null;
    if (pk.where === 'reader') box = this.reader.isOpen ? this.reader.flagBox(pk.flag.key) : null;
    else if (!this.reader.isOpen) {
      const it = this.shelf.flagBoxes(pk.entry).find((x) => x.flag.key === pk.flag.key);
      box = it ? it.box : null;
    }
    if (!box) this.clearPeek();
    else this.ui.placeFlagTip(box);
  }

  /** Stand the books on the shelf as the current grouping and order say. */
  arrange(selectId = null, { animate = false } = {}) {
    const L = arrangeLayout(this.metas, { group: this.group, order: this.sort, reverse: this.reverse, shelves: this.shelves, tags: this.tags, marks: this.marks });
    const wide = (m) => bookDims(m.pages, m.aspect, this.paperFor(m).calRel, fromOf(m)).T * SHELF_SCALE + SPINE_GAP;
    this.shelf.setLayout(onPlanks(L, wide, { wide: PLANK_WIDE, gap: SECTION_GAP }), selectId, { animate: animate && !this.hall.on });
    // (bookcases are of oak, unless you want them otherwise)
    const plank = this.shelf.rows.length > 3 ? 'oak' : 'none';
    if (!this.ownPlank && plank !== this.plank) this.shelf.setPlank((this.plank = plank), this.theme === 'dark');
    this.hall.stale = true;
    if (this.hall.on) this.hall.set();
    this.titles.set(this.shelf.entries.map((e) => e.meta));
    this.ui.setSortLabel(this.arrangeLabel());
  }

  arrangeLabel() {
    const g = GROUPS.find((x) => x.key === this.group) || GROUPS[0];
    const o = ORDERS.find((x) => x.key === this.sort) || ORDERS[0];
    return `${g.title} · ${o.short}${this.reverse ? ' ↓' : ''}`;
  }

  /** Change how the books stand: { group, order, reverse, plank }. The books glide to their new places. */
  async setArrangement(patch) {
    if (patch.plank) {
      this.plank = patch.plank;
      this.ownPlank = true;
      setPref('plank', this.plank);
      this.shelf.setPlank(this.plank, this.theme === 'dark');
      this.hall.restyle();
    }
    if (patch.group) {
      this.group = patch.group;
      setPref('group', this.group);
    }
    if (patch.order) {
      if (patch.order === 'manual' && this.sort !== 'manual' && !this.metas.some((m) => m.order != null)) {
        // "My order" starts from the order the shelf shows now
        store.putBooks(seedManualOrder(sortBooks(this.metas, this.sort, this.reverse, this.marks))).catch((e) => console.warn('save order', e));
      }
      this.sort = patch.order;
      setPref('sort', this.sort);
    }
    if (patch.reverse != null) {
      this.reverse = !!patch.reverse;
      setPref('reverse', this.reverse ? '1' : '0');
    }
    this.ui.setSortLabel(this.arrangeLabel());
    if (patch.group || patch.order || patch.reverse != null) {
      if (this.reader.isOpen) {
        this.libraryDirty = true;
        return;
      }
      if (patch.order === 'marked') this.marks = await store.countMarks().catch(() => this.marks);
      const cur = this.currentMeta();
      this.arrange(cur && cur.id, { animate: true });
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- paper
  /** A book's paper, ready for the renderer: its own, or the library's (paper.js). */
  paperFor(meta) {
    return resolvePaper(meta.paper || this.libraryPaper, {
      scanTone: meta.pageTone || null,
      lived: this.livingWear ? this.livedWear(meta) : 0,
      type: fromType(meta),
      strong: this.strongThrough,
    });
  }

  /**
   * Give a book its own paper (settings, see paper.fullSettings), or back to the library's (null). `final`:
   * the change is done (a slider let go): save it and stand the shelf again (a new weight is a new thickness).
   * While the slider moves, an open book shows it at once.
   */
  setBookPaper(meta, settings, { final = true } = {}) {
    if (settings) meta.paper = { ...settings };
    else delete meta.paper;
    if (this.reader.isOpen && this.reader.meta === meta) this.reader.applyPaper(!final);
    if (!final) return;
    store.putBook(meta).catch(() => {});
    this.repaper();
  }

  /** The library's paper (every book without its own). */
  setLibraryPaper(settings, { final = true } = {}) {
    this.libraryPaper = { ...settings };
    if (this.reader.isOpen && !this.reader.meta.paper) this.reader.applyPaper(!final);
    if (!final) return;
    saveLibraryPaper(this.libraryPaper);
    this.repaper();
  }

  setLivingWear(on) {
    this.livingWear = !!on;
    saveLivingWear(this.livingWear);
    if (this.reader.isOpen) this.reader.applyPaper();
    this.repaper();
  }

  setStrongThrough(on) {
    this.strongThrough = !!on;
    saveStrongThrough(this.strongThrough);
    if (this.reader.isOpen) this.reader.applyPaper();
    this.invalidate();
  }

  /** Papers changed: page blocks recoloured, and books whose paper got thicker or thinner rebuilt. */
  repaper() {
    if (this.reader.isOpen) {
      // the open book keeps its shape until it is closed
      this.libraryDirty = true;
      for (const e of this.shelf.all.values()) if (e !== this.shelf.hiddenEntry) this.shelf.syncPaper(e);
      return;
    }
    const cur = this.currentMeta();
    this.arrange(cur && cur.id);
    this.invalidate();
  }

  /** Wear from reading (0…1): grows with the pages turned by hand, ≈ 0.15 after reading a 600-page book once. */
  livedWear(meta) {
    return 1 - Math.exp(-(meta.turns || 0) / 1800);
  }

  /** Whether leaf k of a book has been turned by hand (books wear as you read them). */
  handled(meta, k) {
    const bits = this.handledBits(meta);
    return k >= 0 && (bits[k >> 3] & (1 << (k & 7))) !== 0;
  }

  handledBits(meta) {
    let c = this.handledCache.get(meta);
    if (!c || c.src !== meta.handled) {
      const n = Math.ceil(Math.ceil((meta.pages || 1) / 2) / 8);
      const bits = new Uint8Array(n);
      try {
        if (meta.handled) {
          const raw = atob(meta.handled);
          for (let i = 0; i < Math.min(n, raw.length); i++) bits[i] = raw.charCodeAt(i);
        }
      } catch {
        /* start afresh */
      }
      c = { src: meta.handled, bits };
      this.handledCache.set(meta, c);
    }
    return c.bits;
  }

  /** A leaf turned by hand: remember it and count the turn (saved a moment later). */
  noteTurn(meta, k) {
    const bits = this.handledBits(meta);
    if (k >> 3 < bits.length) bits[k >> 3] |= 1 << (k & 7);
    meta.handled = btoa(String.fromCharCode(...bits));
    this.handledCache.get(meta).src = meta.handled;
    meta.turns = (meta.turns || 0) + 1;
    clearTimeout(this.turnSaveT);
    this.turnSave = () => {
      this.turnSave = null;
      store.putBook(meta).catch(() => {});
    };
    this.turnSaveT = setTimeout(() => this.turnSave && this.turnSave(), 2000);
  }

  /** The app is being put away or closed: whatever was still waiting to be saved is saved at once. */
  saveNow() {
    clearTimeout(this.turnSaveT);
    if (this.turnSave) this.turnSave();
    this.reader.saveNow();
  }

  // ---------------------------------------------------------------- the same on every device (sync.js)
  /** A book as it is now: the open one is the reader's own object, whatever the library was loaded into meanwhile. */
  liveMeta(id) {
    return this.isReading(id) ? this.reader.meta : this.metas.find((m) => m.id === id);
  }
  isReading(id) {
    return !!(this.reader.active && this.reader.meta && this.reader.meta.id === id);
  }

  /** The marks of a book that is open are in the reader's hands: { ink }, once they are loaded; else null. */
  async inkOf(id) {
    const of = () => (this.isReading(id) && this.reader.ink && this.reader.ink.bookId === id ? this.reader.ink : null);
    const ink = of();
    if (!ink) return null;
    await ink.ready;
    return of() === ink ? { ink } : null;
  }
  async marksOn(id, page) {
    const open = await this.inkOf(id);
    return open ? open.ink.marks.get(page) || [] : store.pageMarks(id, page);
  }
  async hasMarks(id) {
    const open = await this.inkOf(id);
    return open ? open.ink.count() > 0 : (await store.getMarks(id)).size > 0;
  }
  /** fn(strokes) → the new ones. True if that made a difference. */
  async changeMarks(id, page, fn) {
    const change = (now) => {
      const next = fn(now);
      return sameMarks(now, next) ? null : next;
    };
    const open = await this.inkOf(id);
    if (!open) return store.changeMarks(id, page, change);
    const next = change(open.ink.marks.get(page) || []);
    if (!next) return false;
    open.ink.take(page, next);
    await store.putMarks(id, page, next);
    return true;
  }

  /** May your place in this book be moved now? In an open one only if you are doing nothing in it. */
  canFollow(id) {
    const r = this.reader;
    return !this.isReading(id) || (r.canTurn() && !r.tool && !r.finger && !r.zoomed && !r.flights.length && !r.ink.live && !r._saveT);
  }
  follow(id) {
    if (!this.isReading(id)) return;
    const { spread, side } = this.reader.meta;
    if (spread === this.reader.s) return;
    this.reader.goToSpread(spread, side ?? 0);
    this.ui.toast('To where you were on another device', 3500);
  }

  /** What came from other devices is in the library: show it. `changed`: Map(book id → { flags, place, marks, pages }). */
  async synced(changed) {
    for (const [id, what] of changed) {
      if (what.flags && this.isReading(id)) {
        this.reader.syncFlags();
        this.reader.updateBar();
      }
      const e = this.shelf.all.get(id);
      if (what.flags && e && e !== this.shelf.hiddenEntry) this.shelf.syncMarkers(e);
    }
    const all = [...changed.values()];
    if (all.some((w) => w.marks)) this.marks = await store.countMarks().catch(() => this.marks);
    // (do the books stand otherwise now?)
    if (all.some((w) => w.pages || (w.place && ['recent', 'progress'].includes(this.sort)) || (w.marks && this.sort === 'marked')) || (this.group === 'status' && all.some((w) => w.place))) this.restand();
    this.invalidate();
  }

  /** Stand the books again as soon as nobody has one in hand. */
  restand() {
    clearTimeout(this.restandT);
    if (this.reader.isOpen) this.libraryDirty = true;
    else if (this.shelf.lift || this.ui.panelMode || this.hall.walk || this.setting) this.restandT = setTimeout(() => this.restand(), 2000);
    else {
      const cur = this.currentMeta();
      this.arrange(cur && cur.id);
      this.invalidate();
    }
  }

  /** Another tab changed something: from here on it is so in this one too. */
  async fromOtherTab({ marks, books = [] }) {
    if (marks) {
      const [id, page] = marks;
      const open = await this.inkOf(id);
      if (!open || open.ink.saveTimers.has(page)) return;
      const now = await store.pageMarks(id, page);
      if (!open.ink.saveTimers.has(page) && !sameMarks(now, open.ink.marks.get(page) || [])) open.ink.take(page, now);
      return;
    }
    for (const { id, ...its } of books) {
      const m = this.liveMeta(id);
      if (!m) continue;
      if (this.isReading(id)) {
        if (fromOf(m) !== fromOf(its)) continue;
        Object.assign(m, { bookmarks: its.bookmarks, flagNames: its.flagNames }); // (each its own place)
        this.reader.syncFlags();
        this.reader.updateBar();
      } else {
        Object.assign(m, its);
        const e = this.shelf.all.get(id);
        if (e) this.shelf.syncMarkers(e);
      }
    }
  }

  // ---------------------------------------------------------------- your shelves
  createShelf(name) {
    const s = { id: newShelfId(), name: (name || '').trim().slice(0, 40) || 'New shelf' };
    this.shelves.push(s);
    saveShelves(this.shelves);
    this.relayout(null, true);
    return s;
  }

  renameShelf(id, name) {
    const s = this.shelves.find((x) => x.id === id);
    const n = (name || '').trim().slice(0, 40);
    if (!s || !n) return;
    s.name = n;
    saveShelves(this.shelves);
    const books = this.metas.filter((m) => m.shelf === id);
    for (const m of books) m.shelfName = n;
    store.putBooks(books).catch(() => {});
    this.relayout();
  }

  moveShelf(id, dir) {
    const i = this.shelves.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.shelves.length) return;
    [this.shelves[i], this.shelves[j]] = [this.shelves[j], this.shelves[i]];
    saveShelves(this.shelves);
    this.relayout();
  }

  async deleteShelf(id) {
    const changed = this.metas.filter((m) => m.shelf === id);
    for (const m of changed) {
      m.shelf = null;
      m.shelfName = null;
      m.section = null;
    }
    await store.putBooks(changed);
    this.shelves = this.shelves.filter((x) => x.id !== id);
    saveShelves(this.shelves);
    this.relayout();
  }

  /** Put a book on one of your shelves (null: on none). One shelf per book. */
  async setBookShelf(meta, shelfId, section = null) {
    const s = this.shelves.find((x) => x.id === shelfId);
    // sections belong to a shelf: a book changing shelves leaves its section behind
    if ((meta.shelf || null) !== (s ? s.id : null) || section != null) meta.section = s && section ? section : null;
    meta.shelf = s ? s.id : null;
    meta.shelfName = s ? s.name : null;
    await store.putBook(meta);
    this.relayout(meta.id);
  }

  /** A book's section on its shelf ('' or null: none). */
  async setBookSection(meta, name) {
    const v = (name || '').trim().slice(0, 60) || null;
    if ((meta.section || null) === v) return;
    meta.section = meta.shelf ? v : null;
    await store.putBook(meta);
    this.relayout(meta.id);
  }

  /** Rename a section of a shelf (every book in it); an empty name dissolves it. */
  async renameSection(shelfId, from, to) {
    const v = (to || '').trim().slice(0, 60) || null;
    const books = this.metas.filter((m) => m.shelf === shelfId && m.section === from);
    if (!books.length || v === from) return;
    for (const m of books) m.section = v;
    await store.putBooks(books);
    this.relayout();
  }

  /** Give a tag a bookcase or take it away; null: as Folio shares them out. */
  setTag(key) {
    this.tags = key == null ? { off: [], on: [] } : toggleTag(this.metas, this.tags, key);
    saveTags(this.tags);
    this.relayout();
  }

  /** Re-stand the books after a change, keeping the face-out book (or `selectId`). */
  relayout(selectId = null, toNewShelf = false) {
    if (this.reader.isOpen) {
      this.libraryDirty = true;
      return;
    }
    const cur = this.currentMeta();
    this.arrange(selectId || (cur && cur.id), { animate: true });
    if (toNewShelf && this.group === 'shelves') {
      const { id } = this.shelves[this.shelves.length - 1];
      this.shelf.goToRow(this.shelf.rows.findIndex((r) => r.shelfId === id));
    }
    this.invalidate();
  }

  onRowChange(row) {
    this.titles.set(row.entries.map((e) => e.meta));
    this.setShelfName();
  }

  sortedMetas() {
    return sortBooks(this.metas, this.sort, this.reverse, this.marks);
  }

  currentMeta() {
    if (this.reader.isOpen) return this.reader.meta;
    const e = this.shelf.entries[this.shelf.selected];
    return e ? e.meta : null;
  }

  onSelect(entry) {
    if (this.peek && this.peek.where === 'shelf' && this.peek.entry !== entry) this.clearPeek();
    // its paper's maps, ready by the time it opens: once you've rested on it a moment (not for every book scrolled
    // past, nor at launch)
    clearTimeout(this.paperPrepT);
    const type = this.paperFor(entry.meta).type;
    this.paperPrepT = setTimeout(() => this.shared.paper.prepare(type), 2500);
    if (this.theme === 'color') this.setTheme(entry.look);
  }

  /** The theme's colours, or a book's ('color'). */
  setTheme(look, now = false) {
    this.ui.setTheme(this.theme);
    this.palette.set(this.theme, look, now);
    this.invalidate();
  }

  /** The wall: plaster ('light'), black ('dark'), or the colour of the book you are at ('color'). */
  setWall(theme) {
    this.theme = theme;
    setPref('theme', theme);
    const e = this.shelf.entries[this.shelf.selected];
    this.setTheme(this.reader.isOpen ? this.reader.entry.look : e && e.look);
    this.shelf.setPlank(this.plank, this.theme === 'dark');
    this.hall.restyle();
  }

  /** Turn the book in front round: on its back stands what it is about. */
  turnBook() {
    const e = this.shelf.entries[this.shelf.selected];
    if (this.reader.isOpen || this.hall.on || !e || !e.meta.blurb) return;
    this.clearPeek();
    this.shelf.turnOver();
    this.syncTurn();
  }

  /** The button on the corner of the book in front, if there is something on its back. */
  syncTurn() {
    const e = !this.reader.active && !this.reader.isOpen && !this.hall.on ? this.shelf.atRest : null;
    const b = (this.turnBtn ||= document.getElementById('turn-btn'));
    if (e && e !== this.rested) this.readBack(e.meta);
    this.rested = e;
    const on = !!(e && e.meta.blurb);
    if (on) {
      const { closedW, Hc, T } = e.d;
      this.camera.updateMatrixWorld();
      e.slot.getWorldPosition(_corner);
      _corner.add(_v.set(closedW, -Hc, T).multiplyScalar(SHELF_SCALE / 2)).project(this.camera);
      const at = `translate(${Math.round(((_corner.x + 1) / 2) * this.width - 32)}px, ${Math.round(((1 - _corner.y) / 2) * this.height - 32)}px)`;
      if (b.style.transform !== at) b.style.transform = at;
      const back = this.shelf.turned === e;
      if (b.getAttribute('aria-pressed') !== String(back)) {
        b.setAttribute('aria-pressed', String(back));
        nameIt(b, back ? 'Turn it to the front' : 'Read the back');
      }
    }
    if (b.hidden === on) b.hidden = !on;
  }

  /** What a book from the NAS is about, fetched the first time you stand before it. True if that is new here. */
  async readBack(meta) {
    const { nas } = meta;
    if (!nas || !nas.said || nas.read === nas.said) return false;
    this.askedBacks ||= new Map();
    if (performance.now() - (this.askedBacks.get(meta.id) ?? -1e9) < 60e3) return false;
    this.askedBacks.set(meta.id, performance.now());
    try {
      const { said } = nas;
      const blurb = await askAbout(meta);
      const cur = this.metas.find((m) => m.id === meta.id);
      if (!cur || !cur.nas) return false;
      cur.nas.read = said;
      if (blurb) cur.blurb = blurb;
      const e = this.shelf.all.get(cur.id);
      if (e) this.shelf.releaseBack(e);
      this.invalidate();
      await store.putBook(cur);
      return true;
    } catch (err) {
      console.warn('about', meta.title, err); // (away from home, say)
      return false;
    }
  }

  selectBook(id) {
    if (this.reader.isOpen) return;
    if (this.hall.on) {
      const ri = this.shelf.rows.findIndex((r) => r.entries.some((e) => e.meta.id === id));
      if (ri >= 0) this.goToBook(ri, this.shelf.rows[ri].entries.findIndex((e) => e.meta.id === id));
      return;
    }
    this.shelf.selectById(id);
  }

  // ---------------------------------------------------------------- the whole library (hall.js)
  /** Step back until you see all the bookcases. `now`: be there at once. */
  enterHall(now = false) {
    if (this.hall.on || this.reader.isOpen || !this.metas.length) return;
    this.clearPeek();
    this.pending = null;
    const from = { ri: this.shelf.r, i: Math.max(0, this.shelf.selected) };
    const go = () => {
      this.stepT = 0;
      if (this.reader.isOpen || this.hall.on) return;
      this.shelf.spines = false;
      this.shelfPointer = null;
      this.keepPicture();
      this.hall.enter();
      if (now) {
        this.hall.standBefore(from.ri);
        Object.assign(this.hall.at, this.hall.to);
      } else this.hall.stepBack(from.ri, from.i);
      this.ui.setHall(true);
      this.invalidate();
    };
    if (now) return go();
    // (the book in front turns back to its place first)
    this.shelf.spines = true;
    this.invalidate();
    clearTimeout(this.stepT);
    this.stepT = setTimeout(go, 260);
  }

  /** From the hall to a book, on whichever plank it stands. */
  goToBook(ri, i) {
    const { hall, shelf } = this;
    if (!hall.on || hall.walk) return;
    shelf.spines = true;
    shelf.standAt(ri, i);
    hall.walkTo(ri, i, () => {
      this.keepPicture();
      hall.leave();
      shelf.spines = false;
      this.stage.stale = true;
      this.ui.setHall(false);
      this.setShelfName();
      const e = shelf.entries[shelf.selected];
      if (e) this.onSelect(e);
      this.invalidate();
    });
  }

  /** What is on the screen now, laid over what comes and fading from it. */
  keepPicture() {
    const c = document.getElementById('veil');
    const from = this.renderer.domElement;
    if (!this.lastRenderT) return;
    c.width = Math.round(from.width / 2);
    c.height = Math.round(from.height / 2);
    this.draw(this.camera); // (what was drawn before is gone from its canvas)
    c.getContext('2d').drawImage(from, 0, 0, c.width, c.height);
    c.classList.remove('off');
    void c.offsetWidth;
    c.classList.add('off');
  }

  setShelfName() {
    this.ui.setShelfName(this.shelf.mode === 'case' ? this.shelf.row.label : null);
  }

  /** The letter a book stands under in the order there is now ('' if it is no matter of letters). */
  initialOf(meta) {
    const n = this.sort === 'author' ? (authorName(meta.author, meta.people) || {}).surname : this.sort === 'title' ? titleKey(meta.title) : '';
    const c = (n || '').normalize('NFD').charAt(0).toUpperCase();
    return !n ? '' : /\p{L}/u.test(c) ? c : '#';
  }

  openSelected() {
    if (this.reader.isOpen || this.hall.on || !this.shelf.entries.length) return;
    const e = this.shelf.entries[this.shelf.selected];
    if (!e) return;
    this.ui.closePanel();
    if (this.unset(e.meta)) return;
    if (this.shelf.turned || Math.abs(this.shelf.p - this.shelf.selected) > 0.02 || Math.abs(e.yaw) > 0.05) {
      // let the book finish turning face-out first
      this.pending = { id: e.meta.id };
      this.shelf.select(this.shelf.selected);
      return;
    }
    this.reader.open(e);
  }

  openBookById(id, page) {
    const meta = this.metas.find((m) => m.id === id);
    if (!meta) return;
    if (this.reader.isOpen) {
      if (this.reader.meta.id === id) {
        if (page) this.reader.goToPage(page);
        return;
      }
      this.pending = { id, page };
      this.reader.close();
      return;
    }
    // opened at a page: where you were reading is kept to go back to
    this.pending = { id, at: page || null };
    this.selectBook(id);
  }

  async onReaderClosed(entry) {
    if (this.magnifier.enabled) this.toggleMagnifier();
    if (this.theme === 'color') this.setTheme(this.shelf.entries[this.shelf.selected]?.look);
    if (await this.lay(entry.meta)) await store.putBook(entry.meta).catch(() => {});
    if (this.pending && this.pending.remove) {
      const meta = this.pending.remove;
      this.pending = null;
      this.removeBook(meta);
      return;
    }
    if (this.pending && this.pending.removeMany) {
      const metas = this.pending.removeMany;
      this.pending = null;
      this.removeBooks(metas);
      return;
    }
    if (this.libraryDirty) {
      // books were added or the order changed while reading
      this.libraryDirty = false;
      await this.loadLibrary(entry && entry.meta.id);
    }
    if (this.pending && this.pending.id) {
      const { id, page } = this.pending;
      this.pending = null;
      this.openBookById(id, page);
    }
  }

  async updateMeta(meta, { retexture = false } = {}) {
    await store.putBook(meta);
    if (retexture) {
      this.shelf.refreshEntry(meta);
      this.titles.set(this.shelf.entries.map((e) => e.meta));
    }
    this.invalidate();
  }

  setLook(meta, patch) {
    const look = { ...meta.look, ...patch };
    if (patch.cloth) {
      const dark = luminance(look.cloth) < 0.3;
      look.ink = dark ? '#efebe2' : '#1f1d1a';
      if (dark && luminance(look.accent) < 0.3) look.accent = '#d9ab5f';
      if (!dark && luminance(look.accent) > 0.4) look.accent = '#1d1b19';
    }
    meta.look = look;
    const e = this.shelf.all.get(meta.id);
    if (e) e.look = look;
    if (patch.coverMode) {
      if (meta.coverV !== COVER_V && meta.cut !== 1) delete meta.cut; // (a page of print, perhaps: to be looked at)
      meta.coverV = COVER_V;
      this.recover(meta);
    }
    this.updateMeta(meta, { retexture: true });
    if (this.theme === 'color') this.setTheme(look);
  }

  /** Its cover went outside or came back in. */
  async recover(meta) {
    if (await this.lay(meta)) await store.putBook(meta).catch(() => {});
    if (this.toneTried) this.toneTried.delete(meta.id);
    this.backfillPaperTone(); // (what isn't known about it yet)
  }

  /** Bind every book in cloth or leather, and new books too. */
  async setMaterialAll(kind) {
    setDefaultBinding(kind);
    const changed = this.metas.filter((m) => (m.look.material || 'cloth') !== kind);
    for (const meta of changed) {
      meta.look = { ...meta.look, material: kind };
      const e = this.shelf.all.get(meta.id); // (on whichever shelf it stands)
      if (e) {
        e.meta = meta;
        e.look = meta.look;
        if (e.mats) restyleBookMaterials(e.mats, meta.look);
      }
    }
    this.invalidate();
    await store.putBooks(changed);
  }

  async removeBook(meta) {
    if (this.reader.isOpen && this.reader.meta.id === meta.id) {
      this.pending = { remove: meta };
      this.reader.close();
      return;
    }
    await store.deleteBook(meta.id);
    if (meta.zotero) dontFetch([meta.zotero.key]);
    if (meta.nas) leaveOnNas([meta.nas.id]);
    const row = this.shelf.entries;
    const idx = this.shelf.selected;
    const next = row[idx + 1] || row[idx - 1];
    await this.loadLibrary(next && next.meta.id !== meta.id ? next.meta.id : null);
  }

  /** Delete several books at once (the index's select mode): the open one closes first; the library reloads once. */
  async removeBooks(metas) {
    if (!metas.length) return;
    const ids = new Set(metas.map((m) => m.id));
    if (this.reader.isOpen && ids.has(this.reader.meta.id)) {
      this.pending = { removeMany: metas };
      this.reader.close();
      return;
    }
    for (const m of metas) await store.deleteBook(m.id);
    dontFetch(metas.filter((m) => m.zotero).map((m) => m.zotero.key));
    leaveOnNas(metas.filter((m) => m.nas).map((m) => m.nas.id));
    const cur = this.currentMeta();
    await this.loadLibrary(cur && !ids.has(cur.id) ? cur.id : null);
  }

  async exportBook(meta) {
    try {
      if (meta.away) await this.pdfOf(meta);
      this.ui.toast('Exporting…', 6000);
      const { blob, name, count } = await exportAnnotated(meta);
      if (await this.giveFile(new File([blob], name, { type: 'application/pdf' }), meta.title)) this.ui.toast(count ? `Exported with ${count} mark${count === 1 ? '' : 's'}` : 'Exported');
    } catch (err) {
      console.error(err);
      this.ui.toast('Export failed: ' + (err.message || err));
    }
  }

  /** Hand a file over: on a tablet to its share sheet, else as a download. False: it was turned down. */
  async giveFile(file, title, tapped = false) {
    if (navigator.canShare && this.isTouch && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title });
        return true;
      } catch (err) {
        if (err.name === 'AbortError') return false;
        // (it took longer to make than a tap counts for: one more)
        if (err.name === 'NotAllowedError' && !tapped) return (await this.ui.offer(file.name)) ? this.giveFile(file, title, true) : false;
      }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    return true;
  }

  /** Everything in one file (backup.js). */
  async backUp() {
    if (this.backing) return;
    this.backing = true;
    try {
      this.saveNow();
      const here = this.metas.filter((m) => !m.away); // (the others are on the NAS, as they were)
      const file = await makeBackup(here, (i, n, title) => this.ui.toast(title || 'Backup', 60000, (i + 0.5) / n));
      this.ui.hideToast();
      if (await this.giveFile(file, 'Folio')) this.ui.toast(`${here.length} ${here.length === 1 ? 'book' : 'books'} saved`, 3000);
    } catch (err) {
      console.error('backup', err);
      this.ui.toast('The backup failed: ' + (err.message || err), 7000);
    } finally {
      this.backing = false;
    }
  }

  /** … and brought back: what is missing here is added, nothing is taken away. */
  bringBack(file) {
    return this.queueImport(1, async () => {
      const back = await openBackup(file);
      if (!back) return this.ui.toast('That is not a Folio backup', 5000);
      this.saveNow();
      const res = await restoreBackup(back, this.metas, (i, n, title) => this.ui.toast(title, 60000, (i + 0.5) / n));
      if (res.settings) {
        location.reload(); // (the settings came along: they count from the start)
        return;
      }
      this.shelves = loadShelves();
      const parts = [`${res.added.length} added`];
      if (res.joined) parts.push(`${res.joined} already here`);
      if (res.lost.length) parts.push(`no PDF for ${res.lost.slice(0, 2).join(', ')}${res.lost.length > 2 ? ` and ${res.lost.length - 2} more` : ''}`);
      this.ui.toast(parts.join(', '), res.lost.length ? 9000 : 3000);
      if (this.reader.isOpen) {
        this.metas = await store.listBooks().then((all) => all.map((m) => this.metas.find((x) => x.id === m.id) || m)); // (the open book stays the same object)
        this.libraryDirty = true;
        if (res.marked.includes(this.reader.meta.id)) await this.reader.reloadMarks();
        this.reader.syncFlags();
      } else await this.loadLibrary(res.added.length ? res.added[res.added.length - 1].id : null);
    });
  }

  pickFiles() {
    const input = document.getElementById('file-input');
    input.value = '';
    input.click();
  }

  pickFolder() {
    const input = document.getElementById('folder-input');
    input.value = '';
    input.click();
  }

  /**
   * Add a whole folder as one of your shelves; its subfolders become sections on it. Several folders (dropped
   * together) give several shelves. A shelf of the same name gets the new books; books already in the library
   * that stand on no shelf join it. The bookcase shows the shelf while it fills.
   */
  addFolder(files, pathOf) {
    return this.queueImport(files.length, () => this.takeFolder(files, pathOf));
  }

  async takeFolder(files, pathOf) {
    let groups = folderShelves(files, pathOf);
    if (!groups.length) {
      this.ui.toast('No PDFs or e-books in that folder', 2600);
      return;
    }
    // without folder paths (an older iPad) the files still make one new shelf; loose files dropped beside
    // folders are added the ordinary way
    const loose = groups.find((g) => !g.name);
    if (loose && groups.length === 1) loose.name = 'New shelf';
    else if (loose) groups = groups.filter((g) => g !== loose);
    await this.takeGroups(groups);
    if (loose && loose.name === '') this.addFiles(loose.files); // (next in the queue)
  }

  /**
   * Files in groups, a shelf each: { name, files, sectionOf: Map(file → section), shelfId? (the shelf, if it is still
   * there) }. metaFor: importFiles; onKnown(meta, file): a file that was here already, true if that changed the book;
   * quiet: it came by itself, so the view stays as it is, and only what is new is worth a word.
   */
  async takeGroups(groups, { metaFor = null, onKnown = null, quiet = false } = {}) {
    const total = groups.reduce((n, g) => n + g.files.length, 0);
    const reading = this.reader.isOpen;
    let done = 0;
    let lastId = null;
    const report = { added: 0, moved: 0, skipped: 0, failed: [], shelves: [] };
    try {
      if (this.group !== 'shelves' && !quiet) {
        this.group = 'shelves';
        setPref('group', this.group);
        this.ui.setSortLabel(this.arrangeLabel());
      }
      for (const g of groups) {
        const name = g.name.trim().slice(0, 40) || 'New shelf';
        let s = this.shelves.find((x) => x.id === g.shelfId) || this.shelves.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!s) {
          s = { id: newShelfId(), name };
          this.shelves.push(s);
          saveShelves(this.shelves);
        }
        g.shelfId = s.id;
        report.shelves.push(s);
        // show the shelf straight away, and let it fill
        if (!reading && !quiet) {
          this.arrange(null, { animate: true });
          const ri = this.shelf.rows.findIndex((r) => r.shelfId === s.id);
          if (ri >= 0) this.shelf.goToRow(ri);
        }
        const order = this.sort === 'manual' ? Math.max(0, ...this.metas.map((m) => m.order || 0)) + 1024 : null;
        const res = await importFiles(
          g.files,
          this.metas,
          (i, n, fname) => this.ui.toast(fname, 60000, (done + i + 0.5) / total),
          {
            shelf: s.id,
            shelfName: s.name,
            order,
            sectionFor: (f) => g.sectionOf.get(f),
            metaFor,
            onAdded: (m) => {
              this.metas.push(m);
              lastId = m.id;
              this.importTick(m.id);
            },
          },
        );
        done += g.files.length;
        const moved = [];
        const renamed = [];
        for (const { meta, file } of res.known) {
          if (onKnown && onKnown(meta, file)) renamed.push(meta);
          if (meta.shelf) continue;
          meta.shelf = s.id;
          meta.shelfName = s.name;
          meta.section = g.sectionOf.get(file) || null;
          moved.push(meta);
        }
        if (moved.length || renamed.length) await store.putBooks([...new Set([...moved, ...renamed])]);
        report.added += res.added.length;
        report.moved += moved.length;
        report.skipped += res.skipped.length - moved.length;
        report.failed.push(...res.failed);
      }
      // the summary
      const said = [];
      const shelfNames = report.shelves.map((x) => `“${x.name}”`).join(', ');
      if (report.added || report.moved) {
        const n = report.added + report.moved;
        const secs = new Set(this.metas.filter((m) => report.shelves.some((x) => x.id === m.shelf) && m.section).map((m) => m.shelf + '|' + m.section)).size;
        said.push(`${n} added to ${shelfNames}${secs ? ` in ${secs} section${secs === 1 ? '' : 's'}` : ''}`);
      } else said.push(`Nothing new for ${shelfNames}`);
      if (!quiet || report.added || report.moved) this.importDone({ skipped: quiet ? 0 : report.skipped, failed: quiet ? [] : report.failed, said }, 4200);
      else this.ui.hideToast();
      clearTimeout(this.importT);
      this.importT = 0;
      if (reading || this.reader.isOpen) this.libraryDirty = true; // (also one opened meanwhile)
      else {
        await this.loadLibrary((!quiet && lastId) || (this.currentMeta() && this.currentMeta().id));
        const last = report.shelves[report.shelves.length - 1];
        const ri = this.shelf.rows.findIndex((r) => r.shelfId === last.id);
        if (!quiet && ri >= 0 && ri !== this.shelf.r) this.shelf.goToRow(ri);
      }
    } finally {
      clearTimeout(this.importT);
      this.importT = 0;
    }
  }

  // ---------------------------------------------------------------- Zotero (zotero.js)
  /** Is there a Zotero library beside this Folio? Then it can be chosen from, and what is new in it comes in. */
  async findZotero() {
    this.zoteroAt = Date.now();
    try {
      const lib = await readLibrary();
      if (!lib) return;
      this.zotero = true;
      this.ui.showZotero();
      await this.queueImport(0, () => this.takeZotero(lib, true));
    } catch (err) {
      // (away from home, say: there is nothing to be done about it now)
      console.warn('zotero', err);
      if (loadLink().follow.length) {
        this.zotero = true;
        this.ui.showZotero();
      }
    }
  }

  /**
   * Folio may stay open for days: now and then, and when you come back to it, what is new in Zotero comes in. Not while a
   * book is carried or a panel is open: the shelf would be laid anew under your hands.
   */
  watchZotero() {
    const look = () => {
      if (!this.zotero || document.hidden || this.importing || this.ui.panelMode || this.shelf.lift || Date.now() - this.zoteroAt < ZOTERO_REST) return;
      if (loadLink().follow.length) this.findZotero();
    };
    document.addEventListener('visibilitychange', look);
    setInterval(look, 60e3);
  }

  /** Bring in these collections, and from now on whatever is added to them. */
  followZotero(lib, follow) {
    const link = loadLink();
    link.follow = follow;
    // (asked for by hand: also what was removed here before)
    const asked = new Set([...placeBooks(lib, follow).values()].flatMap((g) => g.books.map((b) => b.book.key)));
    link.gone = link.gone.filter((k) => !asked.has(k));
    saveLink(link);
    return this.queueImport(asked.size, () => this.takeZotero(lib, false));
  }

  async takeZotero(lib, quiet) {
    const link = loadLink();
    const books = new Map(lib.books.map((b) => [b.key, b]));
    // the names of what is here
    const renamed = this.metas.filter((m) => m.zotero && books.has(m.zotero.key) && takeNames(m, books.get(m.zotero.key)));
    const known = this.metas.filter((m) => m.zotero && books.has(m.zotero.key) && takeSource(m, books.get(m.zotero.key), lib.at));
    if (renamed.length || known.length) await store.putBooks([...new Set([...renamed, ...known])]);
    if (renamed.length) this.showNames(renamed);
    // the books that aren't
    const have = new Set([...link.gone, ...this.metas.map((m) => m.zotero && m.zotero.key)]);
    // (what couldn't be had this time isn't fetched again every few minutes: only when you ask, or Folio starts)
    const missed = (this.zoteroMissed ||= new Set());
    if (quiet) for (const k of missed) have.add(k);
    const groups = [];
    for (const [key, { name, books: its }] of placeBooks(lib, link.follow)) {
      const sectionOf = new Map(its.filter((b) => !have.has(b.book.key)).map((b) => [remoteFile(b.book), b.section]));
      if (sectionOf.size) groups.push({ key, name, shelfId: link.shelves[key], files: [...sectionOf.keys()], sectionOf });
    }
    if (!groups.length) {
      if (!quiet) this.ui.toast(renamed.length ? `${renamed.length} renamed` : 'Nothing new', 2200);
      return;
    }
    const joined = [];
    const twice = [];
    await this.takeGroups(groups, {
      quiet,
      metaFor: (file, names) => {
        takeNames(names, file.book);
        takeSource(names, file.book, lib.at);
      },
      onKnown: (meta, { book }) => {
        // the same PDF under two items: the first gives it its name
        if (meta.zotero && meta.zotero.key !== book.key && books.has(meta.zotero.key)) {
          twice.push(book.key);
          return false;
        }
        joined.push(meta.id);
        const named = takeNames(meta, book);
        return takeSource(meta, book, lib.at) || named;
      },
    });
    dontFetch(twice);
    const here = new Set([...twice, ...this.metas.map((m) => m.zotero && m.zotero.key)]);
    for (const { book } of groups.flatMap((g) => g.files)) {
      if (here.has(book.key)) missed.delete(book.key);
      else missed.add(book.key);
    }
    const now = loadLink();
    for (const g of groups) if (g.shelfId) now.shelves[g.key] = g.shelfId;
    saveLink(now);
    this.showNames(this.metas.filter((m) => joined.includes(m.id)));
  }

  // ---------------------------------------------------------------- a folder on the NAS (nas.js)
  /** Is there a folder with books beside this Folio? Its books come to stand here, and what is added to it later. */
  async findNas() {
    clearTimeout(this.nasT);
    let next = NAS_REST;
    try {
      const lib = document.hidden ? 'same' : await readNas(this.nasVersion);
      if (!lib) return; // (there is none)
      if (lib !== 'same') {
        this.nasLeft = lib.left || lib.busy;
        this.nasAt = lib.at;
        this.ui.showNas();
        // (not while a book is carried or a panel is open: the shelf would be laid anew under your hands)
        if (this.shelf.lift || this.ui.panelMode || this.hall.walk) next = NAS_SOON;
        else {
          await this.queueImport(0, () => this.takeNas(lib));
          this.nasVersion = lib.version;
        }
      }
      if (this.nasLeft) next = NAS_SOON;
    } catch (err) {
      // (away from home, say)
      console.warn('nas', err);
    }
    if (!this.nasAsked) this.nasT = setTimeout(() => this.findNas(), next);
  }

  /** Asked for by hand: the folder is looked through now, and what has changed is said. `back`: also what was removed here. */
  async refreshNas(back = false) {
    if (this.nasAsked) return;
    this.nasAsked = true;
    clearTimeout(this.nasT);
    this.ui.toast('Looking through the NAS …', 90000);
    try {
      await askNas();
      const until = performance.now() + 60e3; // (a very large folder: the rest comes in by itself)
      let lib;
      do {
        await new Promise((r) => setTimeout(r, 600));
        lib = await readNas();
      } while (lib && lib.busy && !lib.left && performance.now() < until);
      if (!lib) throw new Error('There is no folder with books');
      this.nasLeft = lib.left || lib.busy;
      this.nasAt = lib.at;
      if (this.triedCovers) this.triedCovers.clear(); // (a cover that couldn't be had)
      await this.queueImport(0, () => this.takeNas(lib, { asked: true, back }));
      this.nasVersion = lib.version;
    } catch (err) {
      console.warn('nas', err);
      this.ui.toast(err instanceof TypeError ? 'The NAS can’t be reached now' : err.message || String(err), 5000);
    } finally {
      this.nasAsked = false;
      this.nasT = setTimeout(() => this.findNas(), this.nasLeft ? NAS_SOON : NAS_REST);
    }
  }

  /** `asked`: by hand, so say what has changed; `back`: what was removed here before may come again. */
  async takeNas(lib, { asked = false, back = false } = {}) {
    const link = loadNas();
    if (back) link.gone = [];
    const first = !this.metas.some((m) => m.nas);
    const diff = compareNas(this.metas, lib, link.gone);
    const where = placeNas(lib.books);
    const shelfFor = (name) => {
      let s = this.shelves.find((x) => x.id === link.shelves[name]) || this.shelves.find((x) => x.name.toLowerCase() === name.toLowerCase().slice(0, 40));
      if (!s) this.shelves.push((s = { id: newShelfId(), name: name.slice(0, 40) }));
      link.shelves[name] = s.id;
      return s;
    };
    const stand = (meta, book) => {
      const { shelf, section } = where.get(book);
      const s = shelfFor(shelf);
      Object.assign(meta, { shelf: s.id, shelfName: s.name, section });
    };
    for (const { meta, book } of diff.placed) stand(meta, book);
    for (const m of diff.changed) {
      // (its cover is to be seen anew)
      relay(m, 1);
      for (const k of ['coverV', 'cut', 'outline', 'pageTone', 'inner', 'set']) delete m[k];
      if (m.look.coverMode === 'image') m.look = chooseLook(m.id, m.nas.title, null);
    }
    const ids = new Set(this.metas.map((m) => m.id));
    let order = this.sort === 'manual' ? this.metas.reduce((o, m) => Math.max(o, m.order || 0), 0) + 1024 : null;
    const now = Date.now();
    const added = diff.fresh.sort(byFolder).map((book, i) => {
      let id = `n${book.id}`;
      if (ids.has(id)) id += now.toString(36);
      const meta = {
        id,
        title: book.title,
        author: book.author,
        ...shapeOf(book),
        ...(book.series && { series: book.series }),
        ...(book.tags && { tags: book.tags }),
        addedAt: now + i,
        openedAt: 0,
        spread: 0,
        bookmarks: [],
        look: chooseLook(id, book.title, null),
        nas: { id: book.id, title: book.title, author: book.author, ...(book.series && { series: true }), ...(book.tags && { tags: true }), ...(book.said && { said: book.said }) },
        away: true,
        ...(order != null && { order: order++ }),
      };
      stand(meta, book);
      return meta;
    });
    saveNas(link);
    saveShelves(this.shelves);
    if (diff.lost.length) {
      await store.forgetBooks(diff.lost.map((m) => m.id));
      const lost = new Set(diff.lost);
      this.metas = this.metas.filter((m) => !lost.has(m));
    }
    await store.putBooks([...new Set([...added, ...diff.touched])]);
    this.metas.push(...added);
    if (first && added.length) {
      // the folders become bookcases: show them so
      this.group = 'shelves';
      setPref('group', this.group);
    }
    if (added.length || diff.lost.length || diff.placed.length || diff.changed.length || diff.series.length || (diff.tags.length && this.group === 'tags')) {
      this.ui.setCount(this.metas.length);
      if (this.reader.isOpen) this.libraryDirty = true;
      else {
        const cur = this.currentMeta();
        this.arrange(cur && this.metas.includes(cur) ? cur.id : null);
        if (first && this.shelf.rows.length > 1) this.enterHall(true);
        this.invalidate();
      }
    }
    if (diff.renamed.length) this.showNames(diff.renamed);
    const all = lib.books.length + lib.left;
    if (lib.left) this.ui.toast(`Looking through the NAS: ${lib.books.length} of ${all}`, NAS_SOON + 4e3, lib.books.length / all);
    else if (asked) {
      const said = [[added, 'new'], [diff.placed, 'moved'], [diff.changed, 'changed'], [diff.renamed, 'renamed'], [diff.series, 'with another place in a series'], [diff.tags, 'with other tags'], [diff.lost, 'gone']].filter(([l]) => l.length).map(([l, w]) => `${l.length} ${w}`);
      if (!said.length && lib.books.length) said.push('nothing has changed');
      if (lib.unread) said.push(`${lib.unread} can’t be read`);
      this.ui.toast(lib.error || (lib.busy ? 'Still looking through the NAS: what is new comes in by itself' : said.length ? `On the NAS: ${said.join(', ')}` : 'There are no PDFs or e-books in the folder on the NAS'), lib.error ? 6000 : 4500);
    } else if (added.length || this.nasBusy) this.ui.toast(`${lib.books.length} books on the NAS`, 3000);
    this.nasBusy = lib.left > 0;
  }

  /** A book's PDF: the one kept here, or else fetched from the NAS, and kept from now on. */
  async pdfOf(meta) {
    const kept = await store.getFile(meta.id);
    if (kept || !meta.nas) return kept;
    let said = 0;
    const show = (k) => {
      if (performance.now() - said < 200) return;
      said = performance.now();
      this.ui.toast(meta.title, 60000, k);
    };
    // (an e-book gets the pages it has on your other devices, or else is set in type here)
    const there = meta.epub ? await this.sync.pagesFor(meta) : null;
    let pdf;
    if (there) {
      ({ pdf } = there);
      await this.takePages(meta, pdf, there.cover);
      meta.set = there.id;
    } else {
      pdf = await fetchFromNas(meta, (k) => show(meta.epub ? k / 3 : k));
      if (meta.epub) {
        pdf = await this.setInType(meta, pdf, (k) => show((1 + 2 * k) / 3));
        delete meta.set;
      }
    }
    this.ui.hideToast();
    try {
      await store.putFile(meta.id, pdf);
      delete meta.away;
      await store.putBook(meta);
      this.backfillPaperTone();
    } catch (err) {
      console.warn('not kept', meta.title, err); // (no room left: it is fetched again next time)
    }
    return pdf;
  }

  /** An EPUB or a Kindle book from the NAS becomes a PDF (typeset.js); only now it is known how many pages it has. */
  async setInType(meta, file, step) {
    const { pdf, cover } = await typeset(await openEbook(file), step);
    await this.takePages(meta, pdf, cover);
    return pdf;
  }

  /** An e-book gets these pages. `cover`: the first is its cover. */
  async takePages(meta, pdf, cover) {
    const doc = await openPdf(pdf);
    try {
      const { pages, aspect, pageW, pageH, coverAspect } = await readMeta(doc, meta.fileName);
      const outline = (await readOutline(doc)).slice(0, 400);
      if (meta.coverV == null) await this.dressAs(meta, await renderPageToCanvas(doc, 1, 1024, Math.round(1024 / coverAspect)), cover);
      Object.assign(meta, { pages, aspect, pageW, pageH, outline, size: pdf.size, epub: EPUB_V, cut: cover ? 2 : 1 });
      relay(meta, fromFor(meta)); // (it may have flags already, from another device)
    } finally {
      doc.destroy();
    }
  }

  /**
   * An EPUB or a Kindle book on the NAS is set in type before it opens: how thick it is and where its pages lie depends on it. Is this one
   * still to be done? Then that begins, and it opens by itself when it is ready, if you are still standing before it.
   */
  unset(meta) {
    if (!meta.epub || !meta.away) return false;
    if (this.setting) return true; // (one at a time)
    this.setting = meta.id;
    this.pdfOf(meta)
      .then(() => {
        const here = !this.hall.on && !this.reader.isOpen && (this.currentMeta() || {}).id === meta.id;
        if (this.reader.isOpen) this.libraryDirty = true;
        else this.arrange((this.currentMeta() || {}).id || null);
        if (meta.away) this.ui.toast('There is no room left to keep this book', 5000);
        else if (here) this.pending = { id: meta.id };
        this.invalidate();
      })
      .catch((err) => {
        console.error(err);
        this.ui.toast(err.message || 'Could not open this book', 5000);
      })
      .finally(() => (this.setting = null));
    return true;
  }

  /** The picture on page 1, or its cover's, for a book that had none yet, and a cloth to go with it. */
  async dressAs(meta, canvas, isCover) {
    const v = isCover ? knownCover(canvas) : { designed: false };
    if (isCover) await store.putCover(meta.id, await canvasToBlob(canvas, 'image/jpeg', 0.86));
    canvas.width = canvas.height = 1;
    meta.coverV = COVER_V;
    this.clothe(meta, v);
  }

  /** (A cloth or a cover of your own choice stays.) */
  clothe(meta, v) {
    const was = chooseLook(meta.id, meta.nas.title, null);
    if (!v.designed || !near(meta.look.cloth, was.cloth) || meta.look.coverMode !== was.coverMode) return;
    const { cloth, ink, accent, coverMode } = chooseLook(meta.id, meta.nas.title, v);
    meta.look = { ...meta.look, cloth, ink, accent, coverMode };
    this.hall.stale = true;
  }

  /**
   * A book from the NAS that you stand before for the first time: its first page is fetched, and if that is a cover the book
   * gets it, with a cloth to go with it (as every book does when it is added: library.js).
   */
  lookInside(entry) {
    const { meta } = entry;
    this.unseen ||= [];
    this.triedCovers ||= new Set();
    if (this.triedCovers.has(meta.id) || this.unseen.includes(entry)) return;
    this.unseen.push(entry);
    if (!this.coverBusy) this.coverBusy = this.fetchCovers().finally(() => (this.coverBusy = null));
  }

  async fetchCovers() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(350);
    while (this.unseen.length) {
      while (this.reader.active || this.hall.on) await wait(1000);
      // (the nearest to where you are now; those you have long passed don't matter)
      const { entries, p } = this.shelf;
      const far = (e) => (entries.includes(e) ? Math.abs(entries.indexOf(e) - p) : 99);
      this.unseen = this.unseen.filter((e) => far(e) < 6).sort((a, b) => far(a) - far(b));
      const e = this.unseen.shift();
      if (!e) break;
      this.triedCovers.add(e.meta.id);
      await this.fetchCover(e.meta).catch((err) => console.warn('cover', e.meta.title, err));
    }
  }

  async fetchCover(meta) {
    if (meta.epub) return this.fetchPicture(meta);
    const doc = await openRemotePdf(nasUrl(meta));
    try {
      const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
      const canvas = await renderPageToCanvas(doc, 1, 1024, Math.round((1024 * height) / width));
      const v = await judgeCover(canvas, doc);
      await store.putCover(meta.id, await canvasToBlob(canvas, 'image/jpeg', 0.86));
      canvas.width = canvas.height = 1;
      const cut = v.text ? 1 : v.designed ? await coverCut(doc).catch(() => undefined) : undefined;
      const cur = this.metas.find((x) => x.id === meta.id);
      if (!cur) return;
      cur.coverV = COVER_V;
      if (cut != null) cur.cut = cut;
      this.clothe(cur, v);
      await this.lay(cur);
      await store.putBook(cur);
      if (!(this.reader.active && this.reader.meta.id === cur.id)) this.shelf.refreshEntry(cur);
    } finally {
      doc.destroy();
    }
  }

  /** The same for an EPUB or a Kindle book, which has its cover as a picture of its own. */
  async fetchPicture(meta) {
    const res = await fetch(nasCover(meta), { cache: 'no-store' });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    const pic = res.ok ? await createImageBitmap(await res.blob()) : null;
    const canvas = document.createElement('canvas');
    if (pic) {
      canvas.width = 1024;
      canvas.height = Math.round(Math.min(2.2, pic.height / pic.width) * 1024);
      canvas.getContext('2d').drawImage(pic, 0, 0, canvas.width, canvas.height);
      pic.close();
    }
    const cur = this.metas.find((x) => x.id === meta.id);
    if (!cur || !cur.away) return; // (it was opened meanwhile)
    await this.dressAs(cur, canvas, !!pic);
    if (pic) cur.cut = 2;
    await this.lay(cur);
    await store.putBook(cur);
    this.shelf.refreshEntry(cur);
  }

  /** These books are called something else now. */
  showNames(metas) {
    if (!metas.length) return;
    for (const m of metas) this.shelf.refreshEntry(m);
    if (this.reader.isOpen) this.libraryDirty = true;
    else this.relayout();
    this.titles.set(this.shelf.entries.map((e) => e.meta));
    this.invalidate();
  }

  /** While a folder comes in: stand the new books on the shelf every couple of seconds. */
  importTick(id) {
    if (this.reader.isOpen || this.importT) return;
    this.importT = setTimeout(() => {
      this.importT = 0;
      if (this.reader.isOpen || this.shelf.lift) return;
      const cur = this.currentMeta();
      const r = this.shelf.r;
      this.arrange(this.shelf.entries.length ? cur && cur.id : id, { animate: true });
      if (this.shelf.r !== r && r < this.shelf.rows.length) this.shelf.goToRow(r);
      this.ui.setCount(this.metas.length);
    }, 1800);
  }

  /** What a finished import has to say; while more waits, it is kept for the end. `said`: about a folder's shelves. */
  importDone({ added = 0, skipped = 0, failed = [], said = [] }, ms) {
    const t = (this.imported ||= { added: 0, skipped: 0, failed: [], said: [] });
    t.added += added;
    t.skipped += skipped;
    t.failed.push(...failed);
    t.said.push(...said);
    if (this.importing > 1) return;
    this.imported = null;
    const parts = t.said;
    if (t.added) parts.push(`${t.added} added`);
    if (t.skipped) parts.push(`${t.skipped} already here`);
    const n = t.failed.length;
    if (n) parts.push(`can’t read ${t.failed.slice(0, 2).join(', ')}${n > 2 ? ` and ${n - 2} more` : ''}`);
    const msg = parts.join(', ') || 'Nothing new';
    this.ui.toast(msg[0].toUpperCase() + msg.slice(1), n ? 9000 : ms);
  }

  /**
   * One lot of books comes in at a time. What is chosen meanwhile waits its turn, and says so. `importing`: how many lots
   * are still to be done.
   */
  queueImport(count, job) {
    if (this.importing && count) this.ui.toast(`${count} more to come`, 1600);
    this.importing = (this.importing || 0) + 1;
    this.imports = (this.imports || Promise.resolve()).then(job).catch((err) => {
      console.error('import', err);
      this.ui.toast('Import failed: ' + (err.message || err), 6000);
    }).finally(() => this.importing--);
    return this.imports;
  }

  addFiles(files) {
    const back = files.filter((f) => /\.zip$/i.test(f.name));
    for (const f of back) this.bringBack(f);
    files = files.filter((f) => !back.includes(f));
    if (!files.length) return this.imports;
    // in the bookcase, new books go onto the shelf you are looking at (now, not when their turn comes)
    const shelfId = this.shelf.mode === 'case' ? this.shelf.row.shelfId : null;
    return this.queueImport(files.length, () => this.takeFiles(files, shelfId));
  }

  async takeFiles(files, shelfId) {
    const s = this.shelves.find((x) => x.id === shelfId);
    const res = await importFiles(
      files,
      this.metas,
      (i, n, name) => this.ui.toast(name, 60000, (i + 0.5) / n),
      { shelf: s ? s.id : null, shelfName: s ? s.name : null, order: this.sort === 'manual' ? Math.max(0, ...this.metas.map((m) => m.order || 0)) + 1024 : null },
    );
    this.importDone({ added: res.added.length, skipped: res.skipped.length, failed: res.failed }, 2200);
    if (res.added.length && !this.reader.isOpen) {
      this.metas = await store.listBooks();
      await this.loadLibrary(res.added[res.added.length - 1].id);
    } else if (res.added.length) {
      this.metas = await store.listBooks();
      this.libraryDirty = true;
    }
  }

  toggleMagnifier() {
    this.magnifier.enabled = !this.magnifier.enabled;
    if (this.magnifier.enabled) this.magnifier.point(this.width / 2, this.height / 2, true);
    this.ui.setMagnifier(this.magnifier.enabled);
    this.reader.onZoomSettled(); // (finer pages for it to look at)
    this.invalidate();
  }

  // ================================================================= input
  bindInput() {
    const c = this.canvas;
    window.addEventListener('resize', () => this.resize());
    // moved to another screen: the same size, but other pixels
    const watch = () =>
      matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => (this.resize(), watch()), { once: true });
    watch();
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    const input = document.getElementById('file-input');
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      input.value = ''; // (so that the same file can be chosen again)
      if (files.length) this.addFiles(files);
    });
    const back = document.getElementById('backup-input');
    back.addEventListener('change', () => {
      const [file] = back.files || [];
      back.value = '';
      if (file) this.bringBack(file);
    });
    const folder = document.getElementById('folder-input');
    folder.addEventListener('change', () => {
      const files = [...(folder.files || [])];
      folder.value = '';
      if (files.length) this.addFolder(files);
    });

    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    // (a tap that opened a post-it to write on: the click a browser makes of it would take the keyboard away again)
    c.addEventListener('touchend', (e) => this.ui.note && e.cancelable && e.preventDefault(), { passive: false });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    window.addEventListener('keydown', (e) => this.onKey(e));
    // is Ctrl (⌘) really held? a pinch on a touchpad only says so (see wheelZoom)
    for (const type of ['keydown', 'keyup']) window.addEventListener(type, (e) => (this.ctrlDown = e.ctrlKey || e.metaKey), true);
    window.addEventListener('blur', () => (this.ctrlDown = false));
    window.addEventListener('pagehide', () => this.saveNow());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.saveNow();
      else {
        this.lastT = performance.now() / 1000;
        this.invalidate();
      }
    });

    // drag & drop
    let dragDepth = 0;
    const drop = document.getElementById('drop');
    window.addEventListener('dragenter', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      dragDepth++;
      drop.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) drop.hidden = true;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      drop.hidden = true;
      const files = [...(e.dataTransfer?.files || [])];
      const items = e.dataTransfer?.items;
      // a dropped folder becomes a shelf (the entries must be taken while the event lasts)
      const walk = items && items.length && items[0].webkitGetAsEntry ? filesFromDrop(items) : null;
      if (walk)
        walk
          .then(({ pairs, hasFolder }) => {
            if (!hasFolder) return files.length && this.addFiles(files);
            const paths = new Map(pairs);
            return this.addFolder(
              pairs.map((p) => p[0]),
              (f) => paths.get(f),
            );
          })
          .catch(() => files.length && this.addFiles(files));
      else if (files.length) this.addFiles(files);
    });
  }

  ndc(x, y) {
    return new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1);
  }

  onPointerDown(e) {
    if (this.reader.isOpen && this.ui.chromeHidden && (e.clientY < 70 || e.clientY > this.height - 90) && !this.reader.hitBook(e.clientX, e.clientY)) {
      this.ui.pokeChrome(); // a touch at the top or bottom edge brings the bars back (but a page's corner is there to be taken hold of)
      return;
    }
    try {
      this.canvas.setPointerCapture?.(e.pointerId);
    } catch {
      /* a pointer the browser no longer tracks: carry on without capture */
    }
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    const beside = this.ui.panelMode && e.pointerType !== 'mouse'; // (a tap beside a panel closes it, and turns nothing)
    if (beside) this.ui.closePanel();
    // a touch beside a popover closes it, and does nothing else (but a pen that comes down writes at once)
    if (this.ui.closePopovers() && !(this.reader.isOpen && this.reader.tool)) return;
    if (this.hall.on) return void this.hall.pointerDown(e);
    if (this.lens) {
      // two fingers move and zoom the page, glass or not
      const l = this.lens;
      this.lens = null;
      this.reader.pointerDown({ pointerId: l.id, pointerType: 'touch', clientX: l.x, clientY: l.y, timeStamp: e.timeStamp });
    } else if (this.magnifier.enabled && this.reader.isOpen && e.pointerType === 'touch' && !this.reader.tool && !this.reader.pointers.size) {
      // take hold of it where the finger is; anywhere else, it comes to the finger
      const m = this.magnifier;
      const on = m.holds(e.clientX, e.clientY);
      this.lens = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: on ? m.target.x - e.clientX : 0, dy: on ? m.target.y - e.clientY : -70 };
      m.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
      this.invalidate();
      return;
    }
    if (this.reader.isOpen) {
      this.reader.pointerDown(e);
      if (beside && this.reader.gesture) this.reader.gesture.quiet = true;
      return;
    }
    const sp = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: false, lx: e.clientX, ly: e.clientY, lt: performance.now(), vx: 0, vy: 0, type: e.pointerType, axis: null, lift: false };
    this.shelfPointer = sp;
    // press and hold a book to lift it and carry it to a new place
    clearTimeout(this.liftTimer);
    this.liftTimer = setTimeout(() => {
      if (this.shelfPointer !== sp || sp.moved || this.reader.isOpen) return;
      const hit = this.shelf.pick(this.ndc(sp.x0, sp.y0));
      if (!hit || !hit.entry || hit.entry.row !== this.shelf.r) return;
      if (this.shelf.liftStart(hit.entry, sp.x0)) {
        sp.lift = true;
        navigator.vibrate && navigator.vibrate(8);
      }
    }, this.liftMs || 430);
  }

  onPointerMove(e) {
    if (this.hall.on) return void this.hall.pointerMove(e);
    if (this.reader.isOpen && e.pointerType === 'mouse' && !e.buttons) {
      // the mouse near the top or the bottom brings the bars; while you're close to the text, only right at the edge, and if it stays
      const near = this.reader.zoomed;
      clearTimeout(this.edgeT);
      if (e.clientY < (near ? 60 : 80) || e.clientY > this.height - (near ? 60 : 110)) {
        if (near && this.ui.chromeHidden) this.edgeT = setTimeout(() => this.reader.isOpen && this.ui.pokeChrome(), 200);
        else this.ui.pokeChrome();
      }
    }
    if (this.magnifier.enabled && this.reader.isOpen) {
      if (this.lens && this.lens.id === e.pointerId) {
        this.magnifier.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
        this.lens.x = e.clientX;
        this.lens.y = e.clientY;
        this.invalidate();
        return;
      }
      if (e.pointerType === 'mouse') {
        this.magnifier.point(e.clientX, e.clientY);
        this.invalidate();
      }
    }
    if (this.reader.isOpen) {
      this.reader.pointerMove(e);
      return;
    }
    const sp = this.shelfPointer;
    if (sp && sp.id === e.pointerId) {
      const dx = e.clientX - sp.x0;
      const dy = e.clientY - sp.y0;
      const now = performance.now();
      const dt = Math.max(1, now - sp.lt);
      sp.vx = sp.vx * 0.5 + (((e.clientX - sp.lx) / dt) * 1000) * 0.5;
      sp.vy = sp.vy * 0.5 + (((e.clientY - sp.ly) / dt) * 1000) * 0.5;
      sp.lx = e.clientX;
      sp.ly = e.clientY;
      sp.lt = now;
      if (sp.lift) {
        this.shelf.liftMove(e.clientX);
        return;
      }
      if (!sp.moved && Math.hypot(dx, dy) > 6) {
        sp.moved = true;
        clearTimeout(this.liftTimer);
        this.clearPeek();
        // up and down moves between the bookcase's shelves; sideways browses
        sp.axis = this.shelf.mode === 'case' && Math.abs(dy) > Math.abs(dx) * 1.2 ? 'y' : 'x';
        if (sp.axis === 'y') this.shelf.rowDragStart();
        else this.shelf.dragStart();
      }
      if (sp.moved) {
        if (sp.axis === 'y') this.shelf.rowDragMove(dy);
        else this.shelf.dragMove(dx);
      }
      return;
    }
    if (e.pointerType === 'mouse' && !e.buttons) this.shelfHover(e.clientX, e.clientY);
  }

  onPointerUp(e) {
    if (this.hall.on) return void this.hall.pointerUp(e);
    if (this.lens && this.lens.id === e.pointerId) {
      this.lens = null;
      return;
    }
    if (this.reader.isOpen) {
      this.reader.pointerUp(e);
      return;
    }
    const sp = this.shelfPointer;
    if (!sp || sp.id !== e.pointerId) return;
    this.shelfPointer = null;
    clearTimeout(this.liftTimer);
    if (sp.lift) {
      this.placeLifted(this.shelf.liftEnd());
      return;
    }
    if (sp.moved) {
      const still = performance.now() - sp.lt > 80;
      if (sp.axis === 'y') this.shelf.rowDragEnd(still ? 0 : sp.vy);
      else this.shelf.dragEnd(still ? 0 : sp.vx);
      return;
    }
    if (e.type === 'pointercancel') return;
    // tap / click on the shelf: the face-out book opens; a spine is brought forward first; a section's label
    // brings that section; a shelf's name plate opens the shelf's settings
    // a flag on the face-out book: the first tap raises it, a second opens the book there
    const fh = this.shelf.pickFlag(e.clientX, e.clientY);
    if (fh) return void this.flagTap(fh, 'shelf');
    this.clearPeek();
    const hit = this.shelf.pick(this.ndc(e.clientX, e.clientY));
    if (!hit) return;
    if (hit.tab) return void this.shelf.select(hit.tab.section.from);
    if (hit.plate && hit.plate.row.named) return void this.ui.toggleArrangePop(true);
    if (hit.plate) return void this.ui.openShelfPanel(hit.plate.row);
    if (hit.entry.row !== this.shelf.r) {
      // a book on another shelf of the bookcase: go there
      this.shelf.selectById(hit.entry.meta.id);
      return;
    }
    const i = this.shelf.entryIndex(hit.entry);
    if (hit.entry === this.shelf.turned) this.turnBook();
    else if (i === this.shelf.selected && Math.abs(hit.entry.yaw) < 0.3) this.openSelected();
    else this.shelf.select(i);
  }

  /** A carried book was put down: give it its place in your own order. */
  placeLifted(res) {
    if (!res) return Promise.resolve();
    let changed;
    // on your own shelves a book can be carried into another section
    const meta = res.entry.meta;
    const newSection = res.section !== undefined && (meta.section || '') !== res.section;
    if (newSection) meta.section = res.section || null;
    if (this.sort !== 'manual') {
      // from now on the shelf keeps the order you make; start from what it shows (with the move)
      const shown = [];
      for (const r of this.shelf.rows) for (const e of r.entries) shown.push(e.meta);
      const rest = this.metas.filter((m) => !shown.includes(m));
      changed = seedManualOrder([...shown, ...rest]);
      this.sort = 'manual';
      this.reverse = false;
      setPref('sort', this.sort);
      setPref('reverse', '0');
      this.ui.setSortLabel(this.arrangeLabel());
    } else {
      res.entry.meta.order = orderBetween(res.prev && res.prev.meta, res.next && res.next.meta);
      changed = [res.entry.meta];
    }
    if (newSection && !changed.includes(meta)) changed.push(meta);
    this.titles.set(this.shelf.entries.map((x) => x.meta));
    if (newSection) {
      // a section may have emptied: stand the shelf again from the books
      this.arrange(meta.id, { animate: true });
    }
    this.invalidate();
    return store.putBooks(changed).catch((e) => console.warn('save order', e));
  }

  shelfHover(x, y) {
    const hit = this.shelf.pickFlag(x, y) || this.shelf.pick(this.ndc(x, y));
    this.canvas.style.cursor = hit ? 'pointer' : 'default';
  }

  onWheel(e) {
    e.preventDefault();
    if (this.reader.isOpen) {
      this.reader.wheel(e);
      return;
    }
    if (this.hall.on) return void this.hall.wheel(e);
    // a pinch on a touchpad, fingers together: a step back
    if (e.ctrlKey) {
      if (e.deltaY > 4) this.enterHall();
      return;
    }
    // in the bookcase, a vertical wheel moves between shelves (one shelf per gesture)
    if (this.shelf.mode === 'case' && Math.abs(e.deltaY) > Math.abs(e.deltaX) * 1.5) {
      const now = performance.now();
      if (Math.abs(e.deltaY) > 4 && now - (this.rowWheelT || 0) > 380) this.shelf.stepRow(e.deltaY > 0 ? 1 : -1);
      if (Math.abs(e.deltaY) > 4) this.rowWheelT = now;
      return;
    }
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    this.shelf.wheel(e.deltaMode === 1 ? d * 30 : d);
  }

  onKey(e) {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (this.reader.isOpen && !READING_KEYS.has(e.key)) this.ui.pokeChrome();
    if (e.key === 'Escape') {
      if (this.ui.escape()) return;
      if (this.peek) return this.clearPeek();
    }
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
      if (this.metas.length) this.ui.openSearch();
      e.preventDefault();
      return;
    }
    const plain = !e.ctrlKey && !e.metaKey;
    if (plain && (e.key === 'l' || (e.key === 'c' && this.reader.isOpen))) {
      this.ui.toggleLightPop();
      e.preventDefault();
      return;
    }
    if (this.reader.isOpen) {
      if (e.key === 'm') {
        this.toggleMagnifier();
        e.preventDefault();
        return;
      }
      if (this.reader.key(e)) e.preventDefault();
      return;
    }
    if (this.hall.on) {
      const { hall } = this;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') hall.step(e.key === 'ArrowRight' ? 1 : -1);
      else if (e.key === '+' || e.key === '=') hall.zoomBy(0.8);
      else if (e.key === '-') hall.zoomBy(1.25);
      else if (e.key === '0') hall.standBefore(this.shelf.r);
      else if (e.key === 'Enter') this.goToBook(this.shelf.r, Math.max(0, this.shelf.selected));
      else if (e.key === 'i') return void this.ui.openIndex();
      else return;
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case 'Escape':
      case '-':
        if (this.shelf.turned) this.turnBook();
        else this.enterHall();
        break;
      case 'ArrowRight':
        this.shelf.step(1);
        e.preventDefault();
        break;
      case 'ArrowLeft':
        this.shelf.step(-1);
        e.preventDefault();
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (this.shelf.mode === 'case') {
          this.shelf.stepRow(e.key === 'ArrowDown' ? 1 : -1);
          e.preventDefault();
        }
        break;
      case 'Enter':
      case ' ':
        this.openSelected();
        e.preventDefault();
        break;
      case 't':
        this.turnBook();
        break;
      case 'd':
        this.ui.openDetails(this.currentMeta());
        break;
      case 'i':
        this.ui.openIndex();
        break;
      case 'o':
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          this.pickFiles();
        }
        break;
    }
  }

  /** The candle (kept for scripts and old tests). */
  get candle() {
    return this.lighting.candle;
  }
  lightCandle(minutes) {
    this.lighting.lightCandle(minutes);
    this.ui.syncLight(this.lighting);
  }

  /** Debug/testing: step the simulation by `sec` seconds without waiting for frames. */
  advance(sec, step = 1 / 60) {
    const n = Math.max(1, Math.round(sec / step));
    this.stepping = true; // (work that is spread over frames is done at once)
    for (let i = 0; i < n; i++) {
      const dt = sec / n;
      this.clock += dt;
      if (this.hall.on) this.hall.update(dt);
      if (!this.hall.on || this.hall.walk) this.shelf.update(dt);
      this.reader.update(dt, this.clock);
      this.lighting.update(dt);
      this.palette.update(dt, this.lighting.evening);
    }
    this.stepping = false;
    this.syncTurn();
    this.invalidate();
  }

  // ================================================================= loop
  frame(tms) {
    requestAnimationFrame((t) => this.frame(t));
    if (document.hidden) return;
    const t = tms / 1000;
    const gap = t - this.lastT;
    const dt = Math.min(0.05, Math.max(0, gap)) * this.timeScale;
    this.lastT = t;
    if (this.lightOnly && gap < 1) this.strain += ((gap > 0.025 ? 1 : 0) - this.strain) * 0.08;
    this.lightOnly = false;
    if (this.strain > 0.5) this.lightRate = 15; // (this device can't draw them faster without working hard all the time)
    this.clock += dt;

    let busy = false;
    const inHall = this.hall.on;
    if (inHall && this.hall.update(dt)) busy = true;
    // (while you stand before the cases the shelf rests; on your way to a book it is got ready)
    if ((!inHall || this.hall.walk) && this.shelf.update(dt)) busy = true;
    if (this.reader.update(dt, this.clock)) busy = true;
    if (this.magnifier.enabled && this.magnifier.update(dt)) busy = true;
    const lightFps = this.lighting.update(dt);
    if (this.palette.update(dt, this.lighting.evening)) busy = true;
    if (this.lighting.candleLit && t - (this.lightUiT || 0) > 0.5) {
      this.lightUiT = t;
      this.ui.syncLight(this.lighting);
    }

    // pending open once the shelf has settled
    if (this.pending && this.pending.id && !this.pending.page && !this.reader.isOpen && !this.hall.on) {
      const e = this.shelf.entries[this.shelf.selected];
      if (e && e.meta.id === this.pending.id && Math.abs(this.shelf.p - this.shelf.selected) < 0.02 && Math.abs(e.yaw) < 0.04) {
        const at = this.pending.at ?? null;
        this.pending = null;
        if (!this.unset(e.meta)) this.reader.open(e, { at });
      }
    }

    if (!this.hall.on && this.titles.update(dt, this.shelf.p)) busy = true;
    if (this.peek) this.placePeek();
    this.syncTurn();

    // camera: zoom/pan while reading
    const cam = this.camera;
    const z = this.reader.isOpen ? this.reader.zoom : 1;
    const px = this.reader.isOpen ? this.reader.pan.x : 0;
    const py = this.reader.isOpen ? this.reader.pan.y : 0;
    if (cam.zoom !== z || cam.position.x !== this.cameraBase.x + px || cam.position.y !== this.cameraBase.y + py) {
      cam.zoom = z;
      cam.position.set(this.cameraBase.x + px, this.cameraBase.y + py, this.cameraBase.z);
      cam.updateProjectionMatrix();
      this.stage.stale = true;
      busy = true;
    }
    if (busy) this.dirty = Math.max(this.dirty, 2);
    // a light alone needs only the frames it asks for (flames, leaves and rain 30 a second, or 15 where that is
    // hard work, a lamp none): kinder to the battery during a long sitting
    if (lightFps && !busy && !this.hall.on && this.dirty === 0 && t - (this.lastRenderT || 0) >= 1 / (lightFps + 1)) {
      this.dirty = 1;
      this.lightOnly = true;
    }
    if (this.dirty > 0) {
      this.lastRenderT = t;
      this.dirty--;
      this.draw(cam);
    }
  }

  draw(cam) {
    if (this.hall.on) return this.hall.render(this.renderer);
    this.lighting.beforeRender(this.renderer);
    this.lamps.update();
    this.reader.beforeRender(this.renderer, cam);
    this.stage.render(this.renderer, cam);
    // The page's background is drawn here too, so that every pixel leaves this canvas finished. (A clear canvas over the
    // page would have to ask the browser to add light to it, and not every browser does: some cut it off.)
    this.renderer.setClearColor(this.palette.bg, 1);
    this.renderer.render(this.scene, cam);
    this.renderer.setClearColor(0x000000, 0);
    if (this.magnifier.enabled && this.reader.isOpen) this.magnifier.render(this.renderer, this.scene, cam, this.stage.uniforms.under.value, this.reader.model.group.position.z);
  }
}

const app = new App();
window.folio = app;
app.init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<p style="position:fixed;left:16px;bottom:60px;font:12px monospace">Could not start: ${String(err.message || err)}</p>`);
});

// Offline support. Service workers need a secure context (https:// or localhost); add ?dev to the URL
// while editing the app so a cached copy never shadows your changes.
if ('serviceWorker' in navigator && window.isSecureContext) {
  if (!new URLSearchParams(location.search).has('dev')) navigator.serviceWorker.register('sw.js').catch(() => {});
  else
    // ?dev: let go of a worker registered on an earlier visit, so its cache can't serve old files
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => regs.forEach((r) => r.unregister()))
      .catch(() => {});
}

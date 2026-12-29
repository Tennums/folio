// Post-its in the open book (postit.js says what one is). Each lies on its page and goes with the paper wherever that goes.
// While another page lies over it, it sticks a little out of the fore-edge, at its own height, as they do; tapped there,
// it says what is on it, and tapped once more it takes you to it. Mixed into Reader (reader.js).
import * as THREE from 'three';
import { LV, NR } from './airleaf.js';
import { clamp, lerp, smoothstep } from './anim.js';
import { makeSkin } from './binding.js';
import { NARC, STATIONS } from './block.js';
import { pickBox } from './markers.js';
import { EYE, PAD, askew, isNote, newNote, noteColor, paint } from './postit.js';
import { _N, _P, _T, _U, _w } from './reader-common.js';
import { canvasTexture } from './textures.js';
import { boxes } from './text.js';

export const TAB = 0.75; // cm it sticks out
const RAISED = 0.45; // … and further, tapped
const HELD = 0.3; // cm of it inside the block, seen or not
const G = 12; // its grid: cells across and down
const PX = 640; // its picture, without the shadow round it
const NC = NARC + 1;
const SPHERE = new THREE.Sphere(new THREE.Vector3(), 60);
const INDEX = (() => {
  const out = [];
  for (let j = 0; j < G; j++)
    for (let i = 0; i < G; i++) {
      const q = j * (G + 1) + i;
      out.push(q, q + G + 1, q + 1, q + 1, q + G + 1, q + G + 2);
    }
  return out;
})();

function makeSheet() {
  const n = (G + 1) * (G + 1);
  const g = new THREE.BufferGeometry();
  const uv = new Float32Array(n * 2);
  for (let j = 0; j <= G; j++)
    for (let i = 0; i <= G; i++) uv.set([i / G, 1 - j / G], (j * (G + 1) + i) * 2);
  const dyn = () => new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', dyn());
  g.setAttribute('normal', dyn());
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(INDEX);
  g.boundingSphere = SPHERE; // (as a leaf's: it goes anywhere over the book)
  const m = new THREE.Mesh(g);
  m.frustumCulled = false;
  return m;
}

function makePaper(color, note, aniso) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = Math.round((note ? PX : 128) * (1 + 2 * PAD));
  paint(cv.getContext('2d'), cv.width / (1 + 2 * PAD), color, note);
  const m = makeSkin({ map: canvasTexture(cv, { aniso }), rough: 0.85, gloss: 0.25, byThePage: true, cut: true });
  m.side = THREE.DoubleSide;
  return m;
}
function dropPaper(m) {
  m.uniforms.art.value.dispose();
  m.dispose();
}

export class PostIts {
  initNotes() {
    this.stuck = new Map(); // id → { note, page, mesh, own (its picture: { mat, note }), hid, corners }
    this.bare = new Map(); // colour → the paper of those that only stick out
    this.sticking = false; // the next tap on a page sticks one there
    this.moving = null; // one that is being moved: { id, u, v }
    this.notesOut = false; // the book is fitted with room for them
    this.notesStale = true;
    // (its letters may only just be on their way)
    document.fonts.load('italic 20px "Folio Serif"').then((f) => f.length && this.stuck && this.repaintNotes(), () => {});
  }

  disposeNotes() {
    for (const x of this.stuck.values()) this.dropNote(x);
    for (const m of this.bare.values()) dropPaper(m);
    this.stuck = this.bare = this.moving = null;
    this.sticking = false;
  }

  dropNote(x) {
    x.mesh.removeFromParent();
    x.mesh.geometry.dispose();
    if (x.own) dropPaper(x.own.mat);
    x.own = null;
  }

  /** Their pictures are to be drawn again. */
  repaintNotes() {
    for (const x of this.stuck.values()) {
      if (x.own) dropPaper(x.own.mat);
      x.own = null;
    }
    this.app.invalidate();
  }

  /** How large one is (cm). */
  get noteSize() {
    return clamp(0.36 * this.d.Wp, 3.2, 6.2);
  }

  /** The notes as the page's marks have them now. */
  readNotes() {
    this.notesStale = false;
    const here = new Set();
    const { pages } = this.d;
    for (const [page, marks] of this.ink.marks) {
      if (page > pages) continue;
      for (const note of marks) {
        if (!isNote(note)) continue;
        here.add(note.id);
        const x = this.stuck.get(note.id);
        if (x) Object.assign(x, { note, page });
        else this.stuck.set(note.id, { note, page, mesh: makeSheet(), own: null, hid: 1, corners: null });
      }
    }
    for (const [id, x] of this.stuck)
      if (!here.has(id)) {
        this.dropNote(x);
        this.stuck.delete(id);
      }
    [...this.stuck.values()].sort((a, b) => a.note.at - b.note.at || (a.note.id < b.note.id ? -1 : 1)).forEach((x, i) => (x.mesh.renderOrder = 4 + i));
    this.wantRoom();
  }

  // =============================================================== where each lies
  /** How far out of sight a note on leaf k is: 0 its page lies open … 1 another page lies on it. */
  noteHidden(k, front, leaf) {
    const { fan } = this;
    if (!leaf) return 1;
    if (fan && k >= fan.kMin && k <= fan.kMax) return (front ? k === fan.kMin : k === fan.kMax) ? 0 : 1;
    // (0 on the right … 1 on the left: seen from a page on the left, the other way round)
    const way = (t) => (front ? t : 1 - t);
    const own = this.air.find((f) => f.k === k);
    if (own) return smoothstep(0.55, 0.95, way(own.t));
    if (leaf.side !== (front ? 0 : 1)) return 1;
    // it lies open, or under a leaf that comes or goes
    let open = 1;
    for (const f of this.air) if (front ? f.k < k : f.k > k) open = Math.min(open, way(f.t));
    if (fan && (front ? fan.kMax < k : fan.kMin > k)) open = Math.min(open, way(fan.dir > 0 ? fan.jump.e : 1 - fan.jump.e));
    return 1 - smoothstep(0.02, 0.4, open);
  }

  /** Every frame: they lie where the paper is. */
  updateNotes(dt, c) {
    if (!this.ink) return false;
    if (this.notesStale) this.readNotes();
    if (!this.stuck.size) return false;
    const { d, fan } = this;
    const { group, shape } = this.model;
    const N = d.leaves;
    const S = this.noteSize;
    const at = (this._at ||= {});
    const peek = this.app.peek && this.app.peek.where === 'reader' ? this.app.peek.flag.key : null;
    let busy = false;
    for (const x of this.stuck.values()) {
      const { note, page, mesh } = x;
      const k = this.leafWith(page);
      const front = !!this.sideWith(page);
      const leaf = this.leafOf.get(k);
      const inFan = fan && k >= fan.kMin && k <= fan.kMax;
      const hid = (x.hid = this.noteHidden(k, front, leaf));
      const { ui } = this.app;
      if (hid > 0.5 && ui.note && ui.note.id === note.id) ui.shut('note-pop'); // (its page is gone)
      const up = peek === `n${note.id}` ? RAISED : 0;
      const was = x.up || 0;
      x.up = Math.abs(was - up) < 0.004 ? up : was + (up - was) * (1 - Math.exp(-dt * 16));
      if (x.up !== up) busy = true;
      if ((inFan && hid === 1) || k < -1 || k >= N) {
        mesh.visible = false; // (inside a block of leaves on its way over: it's there when that lands)
        x.corners = null;
        continue;
      }
      // its middle, out from the spine and up the page (cm)
      const { u, v } = this.moving && this.moving.id === note.id ? this.moving : note;
      const half = S / 2;
      const own = (front ? u : 1 - u) * d.Wp;
      const over = (own + half - d.Wp) * this.openness;
      const out = Math.max(over, TAB * this.openness) + x.up;
      const air = leaf && this.air.find((f) => f.k === k);
      const left = leaf && !air ? leaf.side === 1 : air ? air.t > 0.5 : k < c;
      const place = { x: d.Wp - half + lerp(Math.min(own + half - d.Wp, over), out, hid), y: (1 - v) * d.Hp, half, front, left, hid, turn: hid > 0.5 ? 0 : askew(note.id) * (1 - hid) };
      if (leaf) this.layOnLeaf(x, leaf, place);
      else {
        // as deep in its stack as its leaf (reader.updateMarkers)
        const sd = k < c ? 1 : 0;
        const n = sd ? (fan ? shape.hL / (d.tp / N) : c) : fan ? shape.hR / (d.tp / N) : N - c;
        const from = sd ? (k + 0.5) / Math.max(n, 0.5) : (N - k - 0.5) / Math.max(n, 0.5);
        shape.at(sd, Math.min(from, 1 - 0.05 / Math.max(0.06, shape.side[sd].h)), d.Wp, at);
        _P.set(at.x, 0, at.z);
        _T.set(Math.cos(at.a), 0, Math.sin(at.a));
        this.layInStack(x, place);
      }
      if (mesh.parent !== group) group.add(mesh);
      mesh.visible = true;
      if (ui.note && ui.note.id === note.id && !ui.note.placed) ui.placeNote();
      mesh.material = hid > 0.5 ? this.barePaper(note.c) : this.notePaper(x);
      if (hid > 0.5 && x.own && !leaf) {
        dropPaper(x.own.mat);
        x.own = null;
      }
    }
    return busy;
  }

  notePaper(x) {
    if (x.own && x.own.note !== x.note) {
      const a = x.own.note;
      const b = x.note;
      if (a.text === b.text && a.c === b.c && !a.see === !b.see) x.own.note = b;
      else {
        dropPaper(x.own.mat);
        x.own = null;
      }
    }
    x.own ||= { note: x.note, mat: makePaper(x.note.c, x.note, this.app.maxAniso) };
    return x.own.mat;
  }
  barePaper(c) {
    const { id } = noteColor(c);
    if (!this.bare.has(id)) this.bare.set(id, makePaper(id, null, 4));
    return this.bare.get(id);
  }

  /** Put its points down: `spot(x, y, P, N)` says where the paper is, x cm out from the spine and y up. */
  layNote(x, { x: cx, y: cy, half, front, left, hid, turn }, spot) {
    const { position, normal } = x.mesh.geometry.attributes;
    const s = front ? 1 : -1;
    const ca = Math.cos(turn);
    const sa = Math.sin(turn);
    const size = half * (1 + 2 * PAD);
    const { openness } = this;
    const { Wp } = this.d;
    // Out of sight, it is under its page: a row of its points lies right along the page's edge, so that it comes out from
    // there and nowhere else, and of the rest only a little is left.
    const under = hid > 0.5;
    let across = null;
    const last = cx + (1 - 2 / G) * size;
    if (under && last > Wp + 0.02) {
      const from = hid === 1 ? Wp - HELD : cx - size;
      across = (i) => (i <= G - 3 ? lerp(from, Wp, i / (G - 3)) : i === G - 2 ? (Wp + last) / 2 : i === G - 1 ? last : cx + size);
    }
    // It's on the underside of its own page then, or another page lies on it. Quite out of sight, it goes into the book in
    // both cases: a leaf is so thin that, on top of its own, it would come through the one above.
    const away = hid === 1 || (under && left === front);
    let q = 0;
    for (let j = 0; j <= G; j++)
      for (let i = 0; i <= G; i++, q++) {
        const a = ((2 * i) / G - 1) * size;
        const b = ((2 * j) / G - 1) * size;
        const y = cy - (a * sa + b * ca);
        const px = across ? across(front ? i : G - i) : cx + s * (a * ca - b * sa);
        spot(px, y, _w, _N);
        // stuck down along its head, it stands off the page a little toward its foot
        const f = clamp((b / half + 1) / 2, 0, 1);
        const free = 0.2 * (1 - hid) * openness;
        const off = away && !(across && px > Wp - 1e-6) ? 0.03 : 0.022 * (1 - hid) + 0.004;
        const h = (hid === 1 ? (left ? 1 : -1) : s) * (off + free * f * f * f);
        _w.addScaledVector(_N, h);
        // (what sticks out from the lowest leaves lies on the board; under its page it stays under it, however thin the stack)
        if (openness === 1 && px > Wp + 1e-6) _w.z = Math.max(_w.z, 0.02);
        position.setXYZ(q, _w.x, _w.y, _w.z);
        _N.multiplyScalar(s);
        _N.y += (free * 3 * f * f) / (2 * half);
        _N.normalize();
        normal.setXYZ(q, _N.x, _N.y, _N.z);
      }
    position.needsUpdate = normal.needsUpdate = true;
    // the part that sticks out, for a finger
    const outer = cx + half;
    x.corners = outer > this.d.Wp + 0.1 ? [[this.d.Wp, cy - half], [this.d.Wp, cy + half], [outer, cy - half], [outer, cy + half]].map(([px, py]) => spot(px, py, new THREE.Vector3(), _N)) : null;
  }

  layOnLeaf(x, leaf, place) {
    const { P, N } = leaf;
    const { Wp, Hp } = this.d;
    this.layNote(x, place, (px, py, p, n) => {
      const u = px / Wp;
      const v = py / Hp;
      let i = 0;
      while (i < NARC - 1 && STATIONS[i + 1] < u) i++;
      let j = 0;
      while (j < NR - 2 && LV[j + 1] < v) j++;
      // (past the edge of the page it goes on as the paper does there)
      const fx = Math.max(0, (u - STATIONS[i]) / (STATIONS[i + 1] - STATIONS[i]));
      const fy = (v - LV[j]) / (LV[j + 1] - LV[j]);
      const gx = Math.min(1, fx);
      const gy = clamp(fy, 0, 1);
      const o = (j * NC + i) * 3;
      const mix = (Q, e, f, g) => (Q[o + e] * (1 - f) + Q[o + 3 + e] * f) * (1 - g) + (Q[o + NC * 3 + e] * (1 - f) + Q[o + NC * 3 + 3 + e] * f) * g;
      n.set(mix(N, 0, gx, gy), mix(N, 1, gx, gy), mix(N, 2, gx, gy)).normalize();
      return p.set(mix(P, 0, fx, fy), mix(P, 1, fx, fy), mix(P, 2, fx, fy));
    });
  }

  /** In a stack: only what sticks out, straight on from the edge at _P along _T. */
  layInStack(x, place) {
    const { Wp, Hp } = this.d;
    const P = _P;
    const T = _T;
    _U.set(0, 1, 0);
    const n0 = new THREE.Vector3().crossVectors(T, _U).normalize();
    this.layNote(x, place, (px, py, p, n) => {
      n.copy(n0);
      p.copy(P).addScaledVector(T, px - Wp);
      p.y = py - Hp / 2;
      return p;
    });
  }

  // =============================================================== under a finger
  /** The note under it, on an open page: { x, page, a, b (0 … 1 across it and down), eye }, or null. */
  hitNote(px, py) {
    if (!this.stuck || !this.stuck.size || this.phase !== 'reading' || this.fan) return null;
    const meshes = [];
    const of = new Map();
    for (const x of this.stuck.values()) {
      const leaf = this.leafOf.get(this.leafWith(x.page));
      if (x.hid > 0.05 || !x.mesh.visible || !leaf || !leaf.resting) continue;
      meshes.push(x.mesh);
      of.set(x.mesh, x);
    }
    if (!meshes.length) return null;
    this.raycaster.setFromCamera(this.ndc(px, py), this.app.camera);
    let best = null;
    for (const h of this.raycaster.intersectObjects(meshes, false)) {
      const a = h.uv.x * (1 + 2 * PAD) - PAD;
      const b = (1 - h.uv.y) * (1 + 2 * PAD) - PAD;
      if (Math.min(a, b) < -0.03 || Math.max(a, b) > 1.03 || (best && best.x.mesh.renderOrder >= h.object.renderOrder)) continue;
      const x = of.get(h.object);
      best = { x, page: x.page, a, b, eye: a > 1 - EYE && b < EYE };
    }
    return best;
  }

  /** One that sticks out from between the pages, as a flag to tap (App.flagTap), or null. */
  pickTab(px, py) {
    if (!this.stuck || !this.stuck.size || this.phase !== 'reading' || this.fan || this.hitPage(px, py)) return null;
    const items = [];
    for (const x of this.stuck.values()) if (x.hid > 0.95 && x.corners) items.push({ x, box: this.tabBox(x) });
    const hit = pickBox(items, px, py, this.app.isTouch ? 6 : 2);
    if (!hit) return null;
    const { note, page } = hit.x;
    const said = (note.text || note.t || '').replace(/\s+/g, ' ').trim();
    return { key: `n${note.id}`, note: true, page, label: this.pageName(page), name: said.length > 60 ? `${said.slice(0, 58)}…` : said };
  }

  /** That part of it on the screen. */
  tabBox(x) {
    if (!x.corners) return null;
    const { app } = this;
    const { group } = this.model;
    group.updateWorldMatrix(true, false);
    const out = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity, z: 0 };
    for (const c of x.corners) {
      _w.copy(c).applyMatrix4(group.matrixWorld).project(app.camera);
      const sx = (_w.x * 0.5 + 0.5) * app.width;
      const sy = (-_w.y * 0.5 + 0.5) * app.height;
      out.l = Math.min(out.l, sx);
      out.r = Math.max(out.r, sx);
      out.t = Math.min(out.t, sy);
      out.b = Math.max(out.b, sy);
      out.z += _w.z / 4;
    }
    return out;
  }

  /** The note on its open page, on the screen: { l, r, t, b }, or null. */
  noteBox(id) {
    const x = this.stuck && this.stuck.get(id);
    if (!x || !x.mesh.visible || x.hid > 0.5) return null;
    const { group } = this.model;
    const p = x.mesh.geometry.attributes.position;
    group.updateWorldMatrix(true, false);
    this.app.camera.updateMatrixWorld();
    const out = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity };
    for (const q of [0, G, G * (G + 1), G * (G + 2)]) {
      _w.fromBufferAttribute(p, q).applyMatrix4(group.matrixWorld).project(this.app.camera);
      const sx = (_w.x * 0.5 + 0.5) * this.app.width;
      const sy = (-_w.y * 0.5 + 0.5) * this.app.height;
      out.l = Math.min(out.l, sx);
      out.r = Math.max(out.r, sx);
      out.t = Math.min(out.t, sy);
      out.b = Math.max(out.b, sy);
    }
    return out;
  }

  // =============================================================== sticking one down, moving it
  /** Take one off the pad (or put it back): the next tap on a page sticks it there. Words picked up get it at once. */
  takeNote(on = !this.sticking) {
    if (on && this.picked) return this.notePicked();
    if (on && this.tool) this.setTool(this.tool);
    this.sticking = on;
    this.hover.target = 0;
    this.app.canvas.style.cursor = on ? 'copy' : 'default';
    if (on) this.app.ui.toast('Tap the page where the post-it goes', 2600);
    this.updateBar();
  }

  /** As far as one may be moved: on its page, or sticking out of it a little. */
  noteSpot(page, u, v) {
    const { Wp, Hp } = this.d;
    const half = this.noteSize / 2;
    const x = clamp(this.sideWith(page) ? u : 1 - u, (half + 0.4) / Wp, 1 - (half - TAB) / Wp);
    return { u: this.sideWith(page) ? x : 1 - x, v: clamp(v, (half + 0.1) / Hp, 1 - (half + 0.1) / Hp) };
  }

  stickNote(page, spot, words = {}) {
    const note = newNote({ ...this.noteSpot(page, spot.u, spot.v), c: this.app.ui.noteColour(), ...words });
    this.ink.addStrokes(page, [note]);
    this.updateBar();
    return note;
  }

  /** On the words that are picked up: at the page's edge beside them, below them where there is room. */
  notePicked() {
    const P = this.picked;
    if (!P) return;
    const wash = boxes(P.t, P.a, P.b);
    const t = this.pickedText();
    const half = this.noteSize / 2 / this.d.Hp;
    const gap = 0.3 / this.d.Hp;
    const top = Math.min(...wash.map((b) => b.y0));
    const foot = Math.max(...wash.map((b) => b.y1));
    const v = foot + gap + 2 * half < 1 ? foot + gap + half : top - gap - half;
    this.dropPicked();
    const note = this.stickNote(P.page, { u: this.sideWith(P.page) ? 1 : 0, v }, { on: wash.map((b) => [b.x0, b.y0, b.x1, b.y1]), t });
    this.app.ui.openNote(P.page, note.id, true);
  }

  /** A finger comes down: on a note, on one that sticks out, or where a new one goes. True if it is for the notes. */
  noteDown(e) {
    const { clientX: x, clientY: y } = e;
    if (this.sticking) {
      const hit = this.hitPage(x, y);
      this.takeNote(false);
      if (!hit) return true;
      const note = this.stickNote(hit.page, hit);
      this.gesture = { mode: 'note', page: hit.page, id: note.id, du: hit.u - note.u, dv: hit.v - note.v, fresh: true };
      return true;
    }
    const hit = this.hitNote(x, y);
    if (hit) {
      const { note } = hit.x;
      const at = this.spotOn(hit.page, x, y);
      this.dropPicked();
      this.gesture = { mode: 'note', page: hit.page, id: note.id, eye: hit.eye, du: at ? at[0] - note.u : 0, dv: at ? at[1] - note.v : 0 };
      return true;
    }
    const tab = this.tool ? null : this.pickTab(x, y);
    if (!tab) return false;
    this.dropPicked();
    this.gesture = { mode: 'tab', tab };
    return true;
  }

  noteMove(g, p) {
    if (!g.moved && Math.hypot(p.x - p.x0, p.y - p.y0) < 8) return;
    g.moved = true;
    const at = this.spotOn(g.page, p.x, p.y);
    if (!at) return;
    this.moving = { id: g.id, ...this.noteSpot(g.page, at[0] - g.du, at[1] - g.dv) };
    this.app.invalidate();
  }

  noteUp(g, dropped) {
    const to = this.moving;
    this.moving = null;
    this.app.invalidate();
    if (dropped) return;
    if (g.moved && to) this.ink.changeNote(g.page, g.id, { u: to.u, v: to.v }, !g.fresh);
    else if (g.eye) this.seeThrough(g.page, g.id);
    if (g.fresh || !(g.moved || g.eye)) this.app.ui.openNote(g.page, g.id, !!g.fresh);
    this.updateBar();
  }

  /** See the page through it, or not any more. */
  seeThrough(page, id) {
    const note = this.ink.noteOn(page, id);
    if (note) this.ink.changeNote(page, id, { see: !note.see }, false);
  }
}

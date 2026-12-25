// The whole library at once: a wall of bookcases, joined as in an old reading room, every book in its place, its title on its
// spine. From here you walk up to a book, and stand at its plank (shelf.js), where it can be taken out and read.
//
// It is the same arrangement as the shelf's: each of its rows is a plank here, six to a case, and a book is as wide and as
// high as it is there. So when the walk ends the shelf can take over in the same spot. Thousands of books are drawn as
// boxes, one draw for each case; their lettering is stamped by the same dies as the real ones (stamping.js), small, into one
// picture a case, for the cases near you only.

import * as THREE from 'three';
import { clamp, lerp, smoothDamp } from './anim.js';
import { SHELF_SCALE as S } from './book3d.js';
import { pictureFrom } from './bookmats.js';
import { BASE_Y, ROW_SPACING, SECTION_GAP, SHELF_Z, SPINE_GAP } from './shelf.js';
import { labelText } from './shelfdeco.js';
import { spineArt } from './stamping.js';
import { FONTS } from './textures.js';

export const PLANK_WIDE = 84; // what stands on one plank of a case (world units, as on the shelf)
const PLANKS = 6; // to a case
const BOARD = 1.3; // how thick the boards are
const SIDE = 3.2; // half a pilaster: two neighbours carry one between them
const CASE_W = PLANK_WIDE + 2 + 2 * SIDE;
const PLINTH = 14; // the panelled foot
const CORNICE = 14; // architrave, frieze (with the case's name), dentils and crown
const FRIEZE = 5; // the frieze's middle, over the architrave's foot
const DEEP = 18.5;
const SPINES = -2.6; // the books stand a little back from the boards' front edge
const TOP = PLINTH + BOARD + PLANKS * ROW_SPACING + CORNICE;
const FOV = 18;
const TAN = Math.tan((FOV * Math.PI) / 360);

// the picture with a case's spines: one strip to a plank, and under it one with the cards on the board's edge
const RES = 14; // pixels to a unit
const STRIP = Math.ceil(19 * RES);
const CARD = Math.round(2.5 * RES); // (hung over the edge: from here they have to be larger than on the shelf)
const PIC_W = Math.ceil((PLANK_WIDE + 2) * RES);
const PIC_H = PLANKS * (STRIP + CARD);
const BUDGET = 7; // (ms) of stamping a frame

const plankY = (k) => PLINTH + BOARD + (PLANKS - 1 - k) * ROW_SPACING; // the top of board k, counted from above

// ------------------------------------------------------------------ the shaders
const LIGHT = /* glsl */ `
uniform vec3 day; // what is left of the daylight
uniform float lamp; // the lights over the cases, in the evening
/** Inside a case: h over the board, deep behind its front, y over the floor. */
vec3 inCase(float h, float deep, float y) {
  float under = smoothstep(-9.0, 9.0, ${(ROW_SPACING - BOARD).toFixed(1)} - h - 0.62 * deep);
  float k = mix(0.2, 1.0, under) * (1.0 - 0.38 * exp(-h / 1.6)) * exp(-0.045 * max(0.0, deep - 3.0));
  return k * (day + lamp * vec3(1.0, 0.72, 0.42) * (0.3 + 0.85 * smoothstep(0.0, ${TOP.toFixed(1)}, y)));
}
vec3 outside(vec3 n, float y) {
  return (0.62 + 0.3 * n.y - 0.12 * n.x + 0.3 * max(0.0, n.z)) * (day + lamp * vec3(1.0, 0.72, 0.42) * (0.25 + 0.95 * smoothstep(20.0, ${TOP.toFixed(1)}, y)));
}`;

const WOOD_VERT = /* glsl */ `
attribute float inner;
attribute float shade;
varying float vShade;
varying vec3 vP;
varying vec3 vN;
varying vec2 vUv;
varying float vIn;
void main() {
  vP = position;
  vN = normal;
  vUv = uv;
  vIn = inner;
  vShade = shade;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const WOOD_FRAG = /* glsl */ `
${LIGHT}
uniform sampler2D map;
uniform vec3 tint;
uniform float grain;
varying vec3 vP;
varying vec3 vN;
varying vec2 vUv;
varying float vIn;
varying float vShade; // what the mouldings keep from each other
void main() {
  vec3 c = tint * mix(vec3(1.0), texture2D(map, vUv).rgb, grain);
  float h = mod(vP.y - ${(PLINTH + BOARD).toFixed(2)} + 0.02, ${ROW_SPACING.toFixed(2)});
  vec3 E = vIn > 0.5 ? inCase(h, -vP.z, vP.y) * (vN.y < -0.5 ? 0.45 : 1.0) : outside(vN, vP.y);
  gl_FragColor = vec4(c * E * vShade, 1.0);
  #include <colorspace_fragment>
}`;

const BOOK_VERT = /* glsl */ `
attribute vec3 at;
attribute vec3 size;
attribute vec3 cloth;
attribute vec4 pic; // where its spine is in the picture
uniform float pulled;
uniform float pull;
varying vec3 vP;
varying vec3 vN;
varying vec3 vCloth;
varying vec2 vUv;
varying vec2 vOn; // on the book: across, and from its spine back
varying vec3 vSize;
void main() {
  vec3 p = at + position * size;
  float out1 = abs(float(gl_InstanceID) - pulled) < 0.5 ? pull : 0.0;
  p.z += out1 * 3.4;
  vP = p;
  vN = normal;
  vCloth = cloth;
  vUv = mix(pic.xy, pic.zw, vec2(position.x + 0.5, position.y));
  vOn = vec2(position.x, -position.z);
  vSize = size;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const BOOK_FRAG = /* glsl */ `
${LIGHT}
uniform sampler2D pictures;
uniform float stamped;
varying vec3 vP;
varying vec3 vN;
varying vec3 vCloth;
varying vec2 vUv;
varying vec2 vOn;
varying vec3 vSize;
void main() {
  float h = mod(vP.y - ${(PLINTH + BOARD).toFixed(2)} + 0.02, ${ROW_SPACING.toFixed(2)});
  vec3 E = inCase(h, max(0.0, -vP.z), vP.y);
  vec3 c = vCloth;
  if (vN.z > 0.5) {
    if (stamped > 0.0) c = mix(c, texture2D(pictures, vUv).rgb, stamped);
    float x = vOn.x * 2.0; // the spine is round
    E *= (1.04 - 0.16 * x) * (1.0 - 0.5 * pow(abs(x), 5.0));
  } else if (vN.y > 0.5) {
    // the leaves between the boards
    float edge = (0.5 - abs(vOn.x)) * vSize.x;
    float back = vOn.y * vSize.z;
    c = mix(c, vec3(0.74, 0.68, 0.56), step(0.17, edge) * step(0.35, back));
    E *= 0.8;
  } else E *= 0.5;
  gl_FragColor = vec4(c * E, 1.0);
  #include <colorspace_fragment>
}`;

const CARD_VERT = 'varying vec2 vUv;\nvarying float vY;\nvoid main() { vUv = uv; vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const CARD_FRAG = /* glsl */ `
${LIGHT}
uniform sampler2D pictures;
uniform float stamped;
varying vec2 vUv;
varying float vY;
void main() {
  vec4 c = texture2D(pictures, vUv);
  float a = c.a * stamped;
  if (a < 0.02) discard;
  gl_FragColor = vec4(c.rgb * outside(vec3(0.0, 0.0, 1.0), vY), a);
  #include <colorspace_fragment>
}`;

const FLOOR_VERT = 'varying vec3 vP;\nvoid main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';
const FLOOR_FRAG = /* glsl */ `
${LIGHT}
uniform sampler2D map;
uniform vec2 span; // from the first case to the last
varying vec3 vP;
void main() {
  // boards of a hand's breadth, each from another part of the tree
  float row = floor(vP.z / 11.0);
  vec2 uv = vec2(vP.x / 70.0 + fract(row * 0.618) * 7.0, 0.16 + 0.8 * fract(vP.z / 11.0));
  vec3 c = texture2D(map, uv).rgb * vec3(0.5, 0.44, 0.4) * (0.88 + 0.24 * fract(sin(row * 12.99) * 43758.5));
  float seam = fract(vP.z / 11.0);
  c *= 1.0 - 0.45 * (smoothstep(0.03, 0.0, seam) + smoothstep(0.97, 1.0, seam));
  float beside = max(0.0, max(span.x - vP.x, vP.x - span.y));
  float near = exp(-max(0.0, vP.z) / 9.0) * exp(-beside / 9.0);
  gl_FragColor = vec4(c * (day + lamp * vec3(0.5, 0.34, 0.18)) * (1.0 - 0.6 * near), 1.0);
  #include <colorspace_fragment>
}`;

// ------------------------------------------------------------------ the case
const caseGeos = new Map();
/** One case, its front at z = 0, its left side at x = 0, standing on y = 0. Half of each pilaster is its own; where the wall
 * ends (`first`, `last`) it has the other half as well, and the mouldings go round the corner. */
function caseGeometry(first, last) {
  const key = `${first}${last}`;
  if (caseGeos.has(key)) return caseGeos.get(key);
  const pos = [];
  const nor = [];
  const uv = [];
  const inner = [];
  const shades = [];
  const idx = [];
  // four corners, going round; a normal and a shade for all or for each. The grain runs along the longer edge, or, where
  // pieces have to look like one, along the wall: twice over a case, so that it goes on in the next
  const face = (p, n, shade = 1, inside = false, level = false) => {
    const i = pos.length / 3;
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const a = sub(p[1], p[0]);
    const b = sub(p[3], p[0]);
    const la = Math.hypot(...a);
    const lb = Math.hypot(...b);
    const shift = (i * 0.137) % 1;
    p.forEach((v, j) => {
      const s = j === 1 || j === 2 ? 1 : 0;
      const t = j > 1 ? 1 : 0;
      pos.push(...v);
      nor.push(...(n[0].length ? n[j] : n));
      const [along, across] = la >= lb ? [s * la, t * lb] : [t * lb, s * la];
      const down = (TOP - v[1] + Math.abs(v[2])) % 52;
      if (level) uv.push((v[0] * 2) / CASE_W, 0.14 + 0.84 * (1 - Math.abs(down / 26 - 1)));
      else uv.push(along / 44 + shift, 0.14 + 0.84 * Math.min(1, across / 26));
      inner.push(inside ? 1 : 0);
      shades.push(shade.length ? shade[j] : shade);
    });
    // (whichever way round it was given, you see it from where its normal points)
    const m = n[0].length ? n[0] : n;
    const d = sub(p[2], p[0]);
    const e = sub(p[3], p[1]);
    const out = (d[1] * e[2] - d[2] * e[1]) * m[0] + (d[2] * e[0] - d[0] * e[2]) * m[1] + (d[0] * e[1] - d[1] * e[0]) * m[2] > 0;
    idx.push(...(out ? [i, i + 1, i + 2, i, i + 2, i + 3] : [i, i + 2, i + 1, i, i + 3, i + 2]));
  };
  const quad = (o, a, b, n, inside, shade) => {
    const at = (s, t) => [0, 1, 2].map((k) => o[k] + s * a[k] + t * b[k]);
    face([at(0, 0), at(1, 0), at(1, 1), at(0, 1)], n, shade, inside);
  };
  const front = (x0, x1, y0, y1, z = 0, shade = 1) => face([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, 1], shade);
  // a moulding from x0 to x1: its profile from the foot up, [height, how far forward, shade]. It turns the corner at an end
  // that is free, and goes back as far as `back`
  const moulding = (x0, x1, line, { left = false, right = false, back = 0 } = {}) => {
    const x = (z, end) => (end ? x1 + (right ? Math.max(0, z - back) : 0) : x0 - (left ? Math.max(0, z - back) : 0));
    for (let i = 1; i < line.length; i++) {
      const [y0, z0, s0 = 1] = line[i - 1];
      const [y1, z1, s1 = 1] = line[i];
      const l = Math.hypot(y1 - y0, z1 - z0);
      const n = [(y1 - y0) / l, (z0 - z1) / l]; // (forward, up)
      face([[x(z0, 0), y0, z0], [x(z0, 1), y0, z0], [x(z1, 1), y1, z1], [x(z1, 0), y1, z1]], [0, n[1], n[0]], [s0, s0, s1, s1], false, Math.abs(y1 - y0) < 20);
      for (const [end, free, side] of [[0, left, -1], [1, right, 1]])
        if (free) face([[x(z0, end), y0, z0], [x(z0, end), y0, back], [x(z1, end), y1, back], [x(z1, end), y1, z1]], [side * n[0], n[1], 0], [s0, s0, s1, s1]);
    }
  };
  /** A quarter round or a hollow between two points of a profile. */
  const curve = (y0, z0, y1, z1, hollow, s0 = 1, s1 = 1, n = 5) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = (i / n) * (Math.PI / 2);
      const [u, v] = hollow ? [Math.sin(a), 1 - Math.cos(a)] : [1 - Math.cos(a), Math.sin(a)];
      return [lerp(y0, y1, u), lerp(z0, z1, v), lerp(s0, s1, i / n)];
    });

  const W = CASE_W;
  const foot = PLINTH + BOARD;
  const head = TOP - CORNICE;
  const from = first ? -SIDE : 0;
  const to = last ? W + SIDE : W;
  const wall = { left: first, right: last };
  // the inside: its sides, its boards with a rounded edge, and the back, a panel to each
  quad([SIDE, foot, 0], [0, 0, -DEEP], [0, head - foot, 0], [1, 0, 0], true);
  quad([W - SIDE, foot, -DEEP], [0, 0, DEEP], [0, head - foot, 0], [-1, 0, 0], true);
  for (let k = 0; k < PLANKS; k++) {
    const y = plankY(k);
    quad([SIDE, y, 0], [W - 2 * SIDE, 0, 0], [0, 0, -DEEP], [0, 1, 0], true);
    front(SIDE, W - SIDE, y - BOARD, y - 0.95, 0, 0.62);
    front(SIDE, W - SIDE, y - 0.95, y - 0.3, 0, [0.9, 0.9, 1.02, 1.02]);
    front(SIDE, W - SIDE, y - 0.3, y, 0, 1.22);
    quad([SIDE, y, -DEEP], [W - 2 * SIDE, 0, 0], [0, k ? ROW_SPACING - BOARD : ROW_SPACING, 0], [0, 0, 1], true, 0.8);
    quad([SIDE, k ? y - BOARD + ROW_SPACING : head, -DEEP], [W - 2 * SIDE, 0, 0], [0, 0, DEEP], [0, -1, 0], true);
  }
  // a flat arch over the upper plank, with a bead along it and a keystone
  const arch = (u) => head - 1.5 - 3.6 * (1 - Math.sqrt(1 - 0.96 * u * u));
  const N = 36;
  for (let i = 0; i < N; i++) {
    // (closer together towards the sides, where it bends)
    const [u0, u1] = [i, i + 1].map((j) => Math.sin((j / N - 0.5) * Math.PI));
    const [x0, x1] = [u0, u1].map((u) => W / 2 + u * (W / 2 - SIDE));
    const [y0, y1] = [arch(u0), arch(u1)];
    face([[x0, y0 + 0.5, 0], [x1, y1 + 0.5, 0], [x1, head, 0], [x0, head, 0]], [0, 0, 1], [0.95, 0.95, 0.72, 0.72], false, true);
    face([[x0, y0, 0.3], [x1, y1, 0.3], [x1, y1 + 0.55, 0.3], [x0, y0 + 0.55, 0.3]], [0, 0, 1], [0.8, 0.8, 1.25, 1.25], false, true);
    face([[x0, y0, 0.3], [x1, y1, 0.3], [x1, y1, -1.6], [x0, y0, -1.6]], [0, -1, 0], 0.7);
  }
  const mid = W / 2;
  face([[mid - 1.3, head - 2.5, 1], [mid + 1.3, head - 2.5, 1], [mid + 1.9, head + 0.4, 1], [mid - 1.9, head + 0.4, 1]], [0, 0, 1], [0.95, 0.95, 1.12, 1.12]);
  face([[mid + 1.3, head - 2.5, 1], [mid + 1.3, head - 2.5, 0], [mid + 1.9, head + 0.4, 0], [mid + 1.9, head + 0.4, 1]], [1, 0, 0], 0.8);
  face([[mid - 1.3, head - 2.5, 1], [mid - 1.3, head - 2.5, 0], [mid - 1.9, head + 0.4, 0], [mid - 1.9, head + 0.4, 1]], [-1, 0, 0]);
  face([[mid - 1.3, head - 2.5, 1], [mid + 1.3, head - 2.5, 1], [mid + 1.3, head - 2.5, 0], [mid - 1.3, head - 2.5, 0]], [0, -1, 0], 0.8);

  // the foot: a skirting, three raised panels, and a ledge under the books
  const skirting = (z) => [[0, z, 0.7], [2.4, z], ...curve(2.4, z, 3.4, z - 0.8, true, 1.1, 0.9)];
  front(SIDE, W - SIDE, 0, PLINTH, 0, [0.95, 0.95, 0.9, 0.9]);
  moulding(SIDE, W - SIDE, skirting(1.1));
  moulding(SIDE, W - SIDE, [...curve(PLINTH - 1.3, 0, PLINTH - 0.4, 0.8, true, 0.6, 0.9), [PLINTH, 0.8, 1.15], [PLINTH, 0, 1.1]]);
  const panel = (x0, x1, y0, y1, z) => {
    // rings, each a little further in: [how far, the shade of its upper, lower, left and right side]
    const rings = [[0, 0.38, 1.3, 0.48, 1.2], [0.5, 0.8, 0.8, 0.8, 0.8], [0.85, 1.32, 0.58, 1.18, 0.68], [1.7, 1, 1, 1, 1]];
    rings.forEach(([d, up, low, left, right], i) => {
      if (i === rings.length - 1) return front(x0 + d, x1 - d, y0 + d, y1 - d, z);
      const e = rings[i + 1][0];
      const c = (k, kk) => [[x0 + k, y0 + kk, z], [x1 - k, y0 + kk, z], [x1 - k, y1 - kk, z], [x0 + k, y1 - kk, z]];
      const o = c(d, d);
      const n = c(e, e);
      [low, right, up, left].forEach((s, j) => face([o[j], o[(j + 1) % 4], n[(j + 1) % 4], n[j]], [0, 0, 1], s));
    });
  };
  const wide = (W - 2 * SIDE - 2 * 1.8 - 2 * 2.4) / 3;
  for (let i = 0; i < 3; i++) panel(SIDE + 1.8 + i * (wide + 2.4), SIDE + 1.8 + i * (wide + 2.4) + wide, 4.6, PLINTH - 2.2, 0.12);

  // the pilasters, by halves: a pedestal, a base, the fluted shaft, a capital
  const pilaster = (x, dir) => {
    const half = (w, line, back = 0) => (dir > 0 ? moulding(x, x + w, line, { right: true, back }) : moulding(x - w, x, line, { left: true, back }));
    const Z = 1.3;
    front(x + (dir < 0 ? -SIDE : 0), x + (dir < 0 ? 0 : SIDE), 0, head);
    half(3, [[0, Z, 0.95], [PLINTH, Z]]);
    half(3, skirting(Z + 0.9), Z);
    panel(x - 2, x + 2, 4.6, PLINTH - 2.2, Z + 0.1);
    half(3, [...curve(PLINTH - 1.3, Z, PLINTH - 0.4, Z + 0.6, true, 0.65, 0.95), [PLINTH, Z + 0.6, 1.15], [PLINTH, Z, 1.1]], Z);
    // (two rings and a hollow)
    const b = PLINTH;
    half(2.5, [[b, Z + 0.5, 0.9], [b + 0.8, Z + 0.5, 1.1], ...curve(b + 0.8, Z + 0.5, b + 1.5, Z + 0.1, true, 0.75, 0.75), ...curve(b + 1.5, Z + 0.1, b + 2.2, Z + 0.35, false, 0.8, 1.15), [b + 2.4, Z, 1]], 0);
    const y0 = b + 2.2;
    const y1 = head - 4.6;
    half(2.45, [[y0, Z], [y1 + 0.2, Z, 0.8]]);
    // three flutes, dark on the side the light comes from (the middle one is shared)
    for (const [u0, u1, s0, s1] of dir > 0 ? [[0, 0.55, 0.72, 1.22], [1.1, 1.65, 0.4, 0.72], [1.65, 2.2, 0.72, 1.22]] : [[-0.55, 0, 0.4, 0.72], [-2.2, -1.65, 0.4, 0.72], [-1.65, -1.1, 0.72, 1.22]]) {
      front(x + u0, x + u1, y0 + 1.6, y1 - 1.6, Z + 0.1, [s0, s1, s1, s0]);
      front(x + u0, x + u1, y1 - 1.6, y1 - 1.2, Z + 0.1, 0.42);
      front(x + u0, x + u1, y0 + 1.2, y0 + 1.6, Z + 0.1, 1.25);
    }
    half(2.45, [...curve(y1, Z, y1 + 0.35, Z + 0.3, false, 0.8, 1.1), ...curve(y1 + 0.35, Z + 0.3, y1 + 0.7, Z, true, 1.1, 0.7)], Z);
    half(2.5, [[y1 + 0.7, Z, 0.9], [y1 + 2, Z, 0.8], ...curve(y1 + 2, Z, y1 + 3.3, Z + 0.75, true, 0.75, 1.1), [y1 + 3.3, Z + 0.95, 0.9], [head, Z + 0.95, 1.1]], 0.9);
    // over it the frieze comes forward too, with a small panel
    half(3, [[head + 1.6, Z, 0.9], [head + 8.4, Z, 0.68]]);
    panel(x - 1.9, x + 1.9, head + 2.9, head + 7.1, Z + 0.1);
  };
  pilaster(0, 1);
  pilaster(W, -1);
  if (first) pilaster(0, -1);
  if (last) pilaster(W, 1);
  if (first) quad([from, 0, -DEEP], [0, 0, DEEP], [0, TOP, 0], [-1, 0, 0], false);
  if (last) quad([to, 0, 0], [0, 0, -DEEP], [0, TOP, 0], [1, 0, 0], false);

  // the entablature: architrave, frieze, dentils, and a crown that goes from one end of the wall to the other
  moulding(from, to, [[head, 0, 0.6], [head, 1.5, 0.7], [head + 0.8, 1.5, 1], [head + 0.8, 1.8, 0.8], ...curve(head + 0.8, 1.8, head + 1.6, 2.2, true, 0.95, 1.15), [head + 1.6, 0, 1.1]], wall);
  moulding(from, to, [[head + 1.6, 0.5], [head + 8.4, 0.5, 0.66]]);
  const d0 = head + 8.4;
  moulding(from, to, [...curve(d0, 0.5, d0 + 0.6, 1.7, false, 0.7, 1.05), [d0 + 0.6, 1.8], [d0 + 2.1, 1.8, 0.4]], wall);
  const teeth = Math.round(W / 2.3);
  const t = W / teeth;
  for (let i = first ? -1 : 0; i < teeth + (last ? 1 : 0); i++) {
    const x0 = (i + 0.22) * t;
    const x1 = (i + 0.78) * t;
    front(x0, x1, d0 + 0.7, d0 + 2.1, 2.9, [1.12, 1.12, 0.85, 0.85]);
    quad([x0, d0 + 0.7, 1.8], [x1 - x0, 0, 0], [0, 0, 1.1], [0, -1, 0], false, 0.8);
    quad([x1, d0 + 0.7, 1.8], [0, 0, 1.1], [0, 1.4, 0], [1, 0, 0], false, 0.7);
    quad([x0, d0 + 0.7, 1.8], [0, 0, 1.1], [0, 1.4, 0], [-1, 0, 0], false, 0.9);
  }
  const c0 = d0 + 2.1;
  moulding(from, to, [[c0, 1.8, 0.5], [c0, 3.6, 0.7], [c0 + 0.9, 3.6, 1.05], [c0 + 0.9, 3.9, 0.7], ...curve(c0 + 0.9, 3.9, c0 + 1.8, 4.6, true, 0.75, 0.95), ...curve(c0 + 1.8, 4.6, c0 + 2.7, 5.4, false, 0.95, 1.12), [c0 + 2.7, 5.7, 0.9], [TOP, 5.7, 1.2], [TOP, -DEEP, 1]], wall);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('inner', new THREE.Float32BufferAttribute(inner, 1));
  g.setAttribute('shade', new THREE.Float32BufferAttribute(shades, 1));
  g.setIndex(idx);
  caseGeos.set(key, g);
  return g;
}

/** A book as a box one unit large, its spine at z = 0: its spine, top and two boards (the rest is never seen). */
function bookBox() {
  const pos = [];
  const nor = [];
  const idx = [];
  const quad = (p, n) => {
    const i = pos.length / 3;
    for (const v of p) (pos.push(...v), nor.push(...n));
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const h = 0.5;
  quad([[-h, 0, 0], [h, 0, 0], [h, 1, 0], [-h, 1, 0]], [0, 0, 1]);
  quad([[-h, 1, 0], [h, 1, 0], [h, 1, -1], [-h, 1, -1]], [0, 1, 0]);
  quad([[-h, 0, -1], [-h, 0, 0], [-h, 1, 0], [-h, 1, -1]], [-1, 0, 0]);
  quad([[h, 0, 0], [h, 0, -1], [h, 1, -1], [h, 1, 0]], [1, 0, 0]);
  return { pos, nor, idx };
}
const BOX = bookBox();

const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** A paper card in a brass rim, `h` pixels high, its middle at x; at most `room` wide. Returns how wide it became (0: no room). */
function drawCard(ctx, text, x, y, h, room, { middle = true } = {}) {
  const rim = Math.max(1, Math.round(h * 0.08));
  ctx.font = `400 ${h * 0.74}px ${FONTS.caps}`;
  const pad = h * 0.45;
  let t = text;
  while (t.length > 3 && ctx.measureText(t).width + 2 * pad > room) t = `${t.replace(/…$/, '').slice(0, -1).trimEnd()}…`;
  const w = Math.ceil(ctx.measureText(t).width + 2 * pad);
  if (w > room) return 0;
  const x0 = Math.round(middle ? x - w / 2 : x);
  ctx.fillStyle = '#b98f4a';
  ctx.fillRect(x0, y, w, h);
  ctx.fillStyle = '#f1ebdc';
  ctx.fillRect(x0 + rim, y + rim, w - 2 * rim, h - 2 * rim);
  ctx.fillStyle = '#2b2723';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(t, x0 + w / 2, y + h * 0.5 + h * 0.74 * 0.235);
  return w;
}

export class Hall {
  constructor(app) {
    this.app = app;
    this.on = false;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 10, 4000);
    this.cases = [];
    this.kept = new Map(); // a case's contents → its picture, while they stay as they are
    this.at = { x: 0, y: 0, d: 600 };
    this.to = { x: 0, y: 0, d: 600 };
    this.vel = { x: { v: 0 }, y: { v: 0 }, d: { v: 0 } };
    this.walk = null; // on the way to a book, or back from one
    this.hover = null;
    this.pointers = new Map();
    this.span = new THREE.Vector2();
    this.oak = pictureFrom('assets/oak.webp', '#af865b', () => app.invalidate());
    this.oak.colorSpace = THREE.SRGBColorSpace;
    this.oak.wrapS = this.oak.wrapT = THREE.RepeatWrapping;
    this.oak.anisotropy = 8;
    this.light = { day: { value: new THREE.Color(1, 1, 1) }, lamp: { value: 0 } };
    const mat = (vertexShader, fragmentShader, uniforms, more) => new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { ...this.light, ...uniforms }, ...more });
    this.mat = mat;
    this.wood = mat(WOOD_VERT, WOOD_FRAG, { map: { value: this.oak }, tint: { value: new THREE.Color(1, 1, 1) }, grain: { value: 1 } });
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat(FLOOR_VERT, FLOOR_FRAG, { map: { value: this.oak }, span: { value: this.span } }));
    this.floor.frustumCulled = false;
    this.scene.add(this.floor);
  }

  // ------------------------------------------------------------------ what stands where
  /** Furnish it with the shelf's rows, a plank each. */
  set() {
    const { shelf } = this.app;
    const rows = shelf.rows.filter((r) => r.entries.length || shelf.rows.length > 1);
    this.leaveBook();
    this.stale = false;
    const sizes = new Map();
    for (const r of rows) sizes.set(r.unit, (sizes.get(r.unit) || 0) + 1);
    // a shelf with many planks gets cases of its own; small ones share
    const cases = [];
    let c = null;
    let x = 0;
    let was = null;
    const next = () => {
      if (c) x += CASE_W;
      cases.push((c = { x, planks: [], units: new Set(), mesh: null }));
    };
    for (const r of rows) {
      const starts = r.unit !== was;
      const n = sizes.get(r.unit);
      if (!c || c.planks.length === PLANKS) next();
      else if (starts && (c.planks.length + n > PLANKS || n > PLANKS / 2)) next();
      was = r.unit;
      c.units.add(r.unit);
      c.planks.push(this.layPlank(r, shelf.rows.indexOf(r)));
    }
    // (subjects that share a case: each has its name where it begins)
    for (const k of cases) {
      if (k.units.size < 2) continue;
      for (const { row, books, cards } of k.planks) {
        if (!row.named || row.part || !books.length) continue;
        const label = labelText(row.label);
        const till = cards.length ? cards[0].x0 : Infinity;
        if (till <= books[0].x) cards[0].label = `${label}: ${cards[0].label}`;
        else cards.unshift({ label, x0: 0, x1: Math.max(...books.filter((b) => b.x < till).map((b) => b.x + b.w / 2)) });
      }
    }
    const old = this.cases;
    this.cases = cases;
    for (const k of cases) {
      k.sig = k.planks.map((p) => p.books.map((b) => `${b.e.meta.id}${b.e.meta.title}${b.e.meta.author}${JSON.stringify(b.e.look)}${b.w.toFixed(2)}`).join() + p.cards.map((s) => s.label)).join('|');
      k.sign = this.signOf(k);
    }
    // (pictures that are still right are kept)
    this.kept.clear();
    for (const k of old) {
      if (k.pic && k.pic.done) this.kept.set(k.sig, k.pic);
      else if (k.pic) k.pic.tex.dispose();
      k.pic = null;
      this.takeDown(k);
    }
    for (const k of cases)
      if (this.kept.has(k.sig)) {
        k.pic = this.kept.get(k.sig);
        this.kept.delete(k.sig);
      }
    for (const p of this.kept.values()) p.tex.dispose();
    this.kept.clear();
    const last = cases[cases.length - 1];
    this.width = last ? last.x + CASE_W : 0;
    this.span.set(-SIDE, this.width + SIDE);
    this.floor.scale.set(this.width + 4000, 1, 460);
    this.floor.position.set(this.width / 2, 0, 230 - DEEP - 1);
    this.restyle();
    this.frame();
    this.app.ui.setCases(this.on ? this.spots() : null);
    this.app.invalidate();
  }

  layPlank(row, ri) {
    const starts = new Set(row.sections ? row.sections.slice(1).map((s) => s.from) : []);
    let x = 0;
    const books = row.entries.map((e, i) => {
      if (starts.has(i)) x += SECTION_GAP;
      const w = e.d.T * S;
      const b = { e, x: x + (w + SPINE_GAP) / 2, w, h: e.d.Hc * S, deep: e.d.closedW * S };
      x += w + SPINE_GAP;
      return b;
    });
    const cards = [];
    if (row.sections)
      for (const s of row.sections) {
        if (!s.label || s.to <= s.from) continue;
        const a = books[s.from];
        const z = books[s.to - 1];
        cards.push({ label: labelText(s.label), x0: a.x - a.w / 2, x1: z.x + z.w / 2 });
      }
    // (a shelf that shares its case: its name stands where it begins)
    return { row, ri, books, cards };
  }

  signOf(k) {
    const names = [];
    for (const p of k.planks) if (p.row.shelfId || p.row.named || p.row.parts === 1) names.push(labelText(p.row.label || ''));
    const own = [...new Set(names.filter(Boolean))];
    if (own.length) return own.length < 3 ? own.join(' · ') : `${own[0]} – ${own[own.length - 1]}`;
    const secs = k.planks.flatMap((p) => p.cards.map((s) => s.label));
    if (secs.length) return [...new Set([secs[0], secs[secs.length - 1]])].join(' – ');
    const all = k.planks.flatMap((p) => p.books);
    return all.length ? [...new Set([all[0], all[all.length - 1]].map((b) => this.app.initialOf(b.e.meta)).filter(Boolean))].join(' – ') : '';
  }

  /** The cases in oak, stained dark as in an old library, or painted like the shelf's boards. */
  restyle() {
    const { plank, theme } = this.app;
    const painted = plank === 'painted' || plank === 'glass';
    this.wood.uniforms.grain.value = painted ? 0.12 : 1;
    this.wood.uniforms.tint.value.set(!painted ? '#cdb09c' : theme === 'dark' ? '#33302a' : '#dcd8cc');
    this.app.invalidate();
  }

  // ------------------------------------------------------------------ building a case
  putUp(k) {
    if (k.mesh) return;
    const g = (k.mesh = new THREE.Group());
    g.position.x = k.x;
    g.add(new THREE.Mesh(caseGeometry(k === this.cases[0], k === this.cases[this.cases.length - 1]), this.wood));
    const books = k.planks.flatMap((p, pi) => p.books.map((b) => ({ ...b, pi })));
    const at = new Float32Array(books.length * 3);
    const size = new Float32Array(books.length * 3);
    const cloth = new Float32Array(books.length * 3);
    const pic = new Float32Array(books.length * 4);
    const col = new THREE.Color();
    books.forEach((b, i) => {
      at.set([SIDE + 1 + b.x, plankY(b.pi), SPINES], 3 * i);
      size.set([b.w, b.h, b.deep], 3 * i);
      col.set(b.e.look.cloth).toArray(cloth, 3 * i);
      const y = b.pi * (STRIP + CARD) + STRIP; // (its foot, from the top)
      pic.set([((b.x - b.w / 2) * RES) / PIC_W, 1 - y / PIC_H, ((b.x + b.w / 2) * RES) / PIC_W, 1 - (y - b.h * RES) / PIC_H], 4 * i);
    });
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(BOX.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(BOX.nor, 3));
    geo.setIndex(BOX.idx);
    for (const [name, a, n] of [['at', at, 3], ['size', size, 3], ['cloth', cloth, 3], ['pic', pic, 4]]) geo.setAttribute(name, new THREE.InstancedBufferAttribute(a, n));
    geo.instanceCount = books.length;
    k.u = { pictures: { value: null }, stamped: { value: 0 }, pulled: { value: -1 }, pull: { value: 0 } };
    const m = new THREE.Mesh(geo, this.mat(BOOK_VERT, BOOK_FRAG, k.u));
    m.frustumCulled = false;
    g.add(m);
    // the cards on the boards' edges
    const cards = new THREE.BufferGeometry();
    const p = [];
    const uv = [];
    const ix = [];
    k.planks.forEach((pl, pi) => {
      if (!pl.cards.length) return;
      const y1 = plankY(pi) - 0.12;
      const i = p.length / 3;
      const v = pi * (STRIP + CARD) + STRIP;
      for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        p.push(SIDE + 1 + (s * PIC_W) / RES, y1 - (1 - t) * ((CARD - 2) / RES), pi === PLANKS - 1 ? 0.95 : 0.12); // (the lowest hang over the ledge)
        uv.push(s, 1 - (v + 2 + (1 - t) * (CARD - 2)) / PIC_H);
      }
      ix.push(i, i + 1, i + 2, i, i + 2, i + 3);
    });
    if (ix.length) {
      cards.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      cards.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      cards.setIndex(ix);
      g.add(new THREE.Mesh(cards, this.mat(CARD_VERT, CARD_FRAG, k.u, { transparent: true })));
    }
    if (k.sign) g.add(this.makeSign(k.sign));
    this.scene.add(g);
    if (k.pic && k.pic.done) {
      k.u.pictures.value = k.pic.tex;
      k.u.stamped.value = 1;
    }
  }

  makeSign(text) {
    const h = 5;
    const res = 22;
    const c = makeCanvas((CASE_W - 4 * SIDE) * res, h * res);
    const x = c.getContext('2d');
    const w = drawCard(x, text, c.width / 2, 0, c.height, c.width);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const geo = new THREE.PlaneGeometry(w / res, h);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 0.5 + ((uv.getX(i) - 0.5) * w) / c.width);
    geo.translate(CASE_W / 2, TOP - CORNICE + FRIEZE, 0.75);
    const m = new THREE.Mesh(geo, this.mat(CARD_VERT, CARD_FRAG, { pictures: { value: tex }, stamped: { value: 1 } }, { transparent: true }));
    m.userData.tex = tex;
    return m;
  }

  takeDown(k) {
    if (!k.mesh) return;
    this.scene.remove(k.mesh);
    for (const m of k.mesh.children) {
      if (m.material === this.wood) continue; // (every case is the same one)
      m.geometry.dispose();
      m.material.dispose();
      if (m.userData.tex) m.userData.tex.dispose();
    }
    k.mesh = k.u = null;
  }

  // ------------------------------------------------------------------ the lettering
  /** Stamp the spines of the cases near you, a few a frame. True while there is more to do. */
  stamp(dt) {
    const near = this.near();
    const most = this.app.isTouch ? 5 : 9;
    const want = near.slice(0, most);
    // (far ones let go of their pictures)
    for (const k of this.cases)
      if (k.pic && !want.includes(k) && near.indexOf(k) < 0) {
        k.pic.tex.dispose();
        k.pic = null;
        if (k.u) {
          k.u.pictures.value = null;
          k.u.stamped.value = 0;
        }
      }
    let busy = false;
    const till = performance.now() + (this.app.stepping ? 1e9 : BUDGET);
    for (const k of want) {
      if (k.pic && k.pic.done) {
        if (k.u && k.u.stamped.value < 1) {
          k.u.stamped.value = Math.min(1, k.u.stamped.value + dt * 3.5);
          busy = true;
        }
        continue;
      }
      if (this.moving && this.walk) continue; // (not while you are on your way)
      busy = true;
      if (performance.now() > till) break;
      this.stampCase(k, till);
    }
    return busy;
  }

  stampCase(k, till) {
    if (!k.pic) {
      const canvas = makeCanvas(PIC_W, PIC_H);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      k.pic = { canvas, tex, ctx: canvas.getContext('2d'), p: 0, i: 0, done: false };
    }
    const P = k.pic;
    const { app } = this;
    while (P.p < k.planks.length) {
      const pl = k.planks[P.p];
      const foot = P.p * (STRIP + CARD) + STRIP;
      while (P.i < pl.books.length) {
        const b = pl.books[P.i++];
        this.stampSpine(P.ctx, b, (b.x - b.w / 2) * RES, foot, app.maxAniso);
        if (performance.now() > till) return;
      }
      // its cards: the widest section first, so that a name isn't kept out by a shorter one
      const taken = [];
      for (const s of [...pl.cards].sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))) {
        const mid = ((s.x0 + s.x1) / 2) * RES;
        const reach = (side) => Math.min(...taken.map((t) => (side < 0 ? (t[1] <= mid ? mid - t[1] : 1e9) : t[0] >= mid ? t[0] - mid : 1e9)), side < 0 ? mid : PIC_W - mid);
        const room = 2 * Math.min(reach(-1), reach(1)) - 8;
        const wide = Math.max((s.x1 - s.x0) * RES, 9 * RES);
        const w = drawCard(P.ctx, s.label, mid, foot + 3, CARD - 4, Math.min(room, wide + 6 * RES));
        if (w) taken.push([mid - w / 2, mid + w / 2]);
      }
      P.p++;
      P.i = 0;
    }
    P.done = true;
    P.tex.needsUpdate = true;
    P.tex.onUpdate = () => {
      P.canvas.width = P.canvas.height = 1; // (the graphics chip has it now)
      P.tex.onUpdate = null;
    };
    if (k.u) k.u.pictures.value = P.tex;
  }

  stampSpine(ctx, b, x, foot) {
    const { e } = b;
    const art = spineArt(e.meta, e.look, e.d.arc, e.d.Hc, e.d.T + 0.35, 1, 26);
    const { data, width, height } = art.image;
    const row = new ImageData(new Uint8ClampedArray(data), width, height);
    for (let i = 3; i < row.data.length; i += 4) row.data[i] = 255;
    const c = (this.scratch ||= makeCanvas(8, 8));
    if (c.width < width || c.height < height) {
      c.width = Math.max(c.width, width);
      c.height = Math.max(c.height, height);
    }
    (this.pen ||= c.getContext('2d')).putImageData(row, 0, 0);
    art.dispose();
    // (its rows come from the bottom up; a pixel more to either side, for the smaller sizes the chip makes of it)
    const h = b.h * RES;
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(0, foot);
    ctx.scale(1, -1);
    ctx.drawImage(c, 0, 0, width, height, x - 1, -1, b.w * RES + 2, h + 2);
    ctx.restore();
  }

  /** The chip has lost its pictures: they are drawn again. */
  repaint() {
    for (const k of this.cases) {
      if (k.pic) k.pic.tex.dispose();
      k.pic = null;
      if (k.u) k.u.stamped.value = 0;
    }
  }

  // ------------------------------------------------------------------ looking around
  /** The cases you see, the nearest to the middle first. */
  near() {
    const half = TAN * this.at.d * this.camera.aspect + CASE_W * 0.35;
    const mid = (k) => Math.abs(k.x + CASE_W / 2 - this.at.x);
    return this.cases.filter((k) => k.x < this.at.x + half && k.x + CASE_W > this.at.x - half).sort((a, b) => mid(a) - mid(b));
  }

  /** From where you see the cases whole, between the bar and what stands at the foot of the screen. */
  frame() {
    const { width: W, height: H } = this.app;
    this.camera.aspect = W / H;
    const [top, foot] = [70, 84];
    const unit = (TOP + 1) / Math.max(120, H - top - foot); // a pixel, at the cases' front
    this.home = { d: Math.max((unit * H) / (2 * TAN), W / H < 0.8 ? (CASE_W + 4) / (2 * TAN * (W / H)) : 0) };
    const u = (2 * TAN * this.home.d) / H;
    this.home.y = (H / 2 - foot) * u;
    this.clampTo();
    this.app.invalidate();
  }

  resize() {
    const was = this.home && this.home.d;
    this.frame();
    if (was) {
      this.at.d = this.to.d = (this.to.d / was) * this.home.d;
      this.clampTo();
      this.at.y = this.to.y;
    }
  }

  clampTo(slack = 0) {
    const { to, home } = this;
    const all = (this.width + 30) / (2 * TAN * this.camera.aspect); // (no further than to see them all)
    to.d = clamp(to.d, home.d * 0.3, Math.max(home.d, Math.min(home.d * 2, all)));
    const half = TAN * to.d * this.camera.aspect;
    const edge = 8 + SIDE;
    if (this.width + 2 * edge <= 2 * half) to.x = this.width / 2;
    else to.x = clamp(to.x, half - edge - slack, this.width - half + edge + slack);
    const k = clamp((home.d - to.d) / (home.d * 0.35), 0, 1); // (up and down only once you are close)
    const v = TAN * to.d;
    const low = Math.min(home.y, v * 0.8);
    const high = Math.max(home.y, TOP + 4 - v * 0.8);
    to.y = lerp(home.y, clamp(to.y, low, high), k);
  }

  /** Stand before the case with this book (or before the first). */
  standBefore(ri = 0) {
    const k = this.cases.find((c) => c.planks.some((p) => p.ri === ri)) || this.cases[0];
    if (!k) return;
    this.to.d = this.home.d;
    this.to.x = k.x + CASE_W / 2;
    this.to.y = this.home.y;
    this.clampTo();
  }

  /** The case in the middle, and one further. */
  step(dir) {
    const mid = (k) => k.x + CASE_W / 2;
    const i = this.cases.reduce((b, k, j) => (Math.abs(mid(k) - this.to.x) < Math.abs(mid(this.cases[b]) - this.to.x) ? j : b), 0);
    const from = this.to.x;
    for (let j = i + dir; this.cases[j]; j += dir) {
      this.to.x = mid(this.cases[j]);
      this.clampTo();
      if (Math.abs(this.to.x - from) > 1) break;
    }
    this.app.invalidate();
  }

  zoomBy(f, px = this.app.width / 2, py = this.app.height / 2) {
    const { to } = this;
    const [nx, ny] = this.ndc(px, py);
    const d = to.d;
    to.d *= f;
    const { d: want } = to;
    this.clampTo();
    const kept = to.d - d;
    // what is under the pointer stays there
    to.x -= nx * TAN * this.camera.aspect * kept;
    to.y -= ny * TAN * kept;
    to.d = Math.min(want, to.d);
    this.clampTo();
    this.app.invalidate();
  }

  ndc(px, py) {
    return [(px / this.app.width) * 2 - 1, 1 - (py / this.app.height) * 2];
  }

  // ------------------------------------------------------------------ finding a book
  /** The book under a point of the screen: { k (its case), p (plank), i, b }, or null. */
  pick(px, py, reach = 0) {
    const [nx, ny] = this.ndc(px, py);
    const far = this.at.d - SPINES;
    const x = this.at.x + nx * TAN * this.camera.aspect * far;
    const y = this.at.y + ny * TAN * far;
    const k = this.cases.find((c) => x > c.x && x < c.x + CASE_W);
    if (!k) return null;
    const pi = PLANKS - 1 - Math.floor((y - PLINTH - BOARD) / ROW_SPACING);
    const p = k.planks[pi];
    if (!p || pi < 0) return null;
    const up = y - plankY(pi);
    const lx = x - k.x - SIDE - 1;
    let best = null;
    let miss = Infinity;
    p.books.forEach((b, i) => {
      const off = Math.max(0, Math.abs(lx - b.x) - (b.w + SPINE_GAP) / 2) + Math.max(0, up - b.h);
      if (off < miss) (miss = off), (best = { k, p, pi, i, b });
    });
    return best && miss <= reach ? best : null;
  }

  /** The books you can jump to by name: { label, x, ri }. */
  spots() {
    const { app } = this;
    const planks = this.cases.flatMap((k) => k.planks.map((p) => ({ k, p })));
    const units = new Map();
    for (const { p } of planks) if (!units.has(p.row.unit)) units.set(p.row.unit, p.row);
    let list = [];
    const add = (label, k, p, x) => label && list.push({ label, x: k.x + SIDE + 1 + x, ri: p.ri });
    if (units.size > 1) for (const { k, p } of planks) !p.row.part && add(labelText(p.row.label), k, p, CASE_W / 2);
    else if (planks.some(({ p }) => p.cards.length)) for (const { k, p } of planks) for (const s of p.cards) list.at(-1)?.label !== s.label && add(s.label, k, p, s.x0);
    else for (const { k, p } of planks) for (const b of p.books) add(app.initialOf(b.e.meta), k, p, b.x);
    if (list.length > 40 || (units.size === 1 && !planks.some(({ p }) => p.cards.length))) {
      const seen = new Map();
      for (const s of list) {
        const L = s.label.normalize('NFD').charAt(0).toUpperCase();
        if (!seen.has(L)) seen.set(L, { ...s, label: L });
      }
      list = [...seen.values()];
    }
    return list.length > 1 ? list : [];
  }

  goTo(spot) {
    this.to.x = spot.x;
    this.clampTo();
    this.app.invalidate();
  }

  // ------------------------------------------------------------------ in and out
  enter() {
    if (this.on) return;
    this.on = true;
    if (this.stale || !this.cases.length) this.set();
    this.app.ui.setCases(this.spots());
  }

  leave() {
    this.on = false;
    this.walk = null;
    this.leaveBook();
    this.pointers.clear();
    this.app.ui.setCases(null);
  }

  /** From where the shelf is looked at when this book stands in its middle. */
  poseAt(ri, i) {
    const { cameraBase } = this.app;
    for (const k of this.cases) {
      const pi = k.planks.findIndex((p) => p.ri === ri);
      if (pi < 0) continue;
      const b = k.planks[pi].books[i];
      return { x: k.x + SIDE + 1 + (b ? b.x : PLANK_WIDE / 2), y: plankY(pi) - BASE_Y + cameraBase.y, d: cameraBase.z - SHELF_Z + SPINES };
    }
    return null;
  }

  /** Walk up to a book; `then` when you are there. */
  walkTo(ri, i, then) {
    const to = this.poseAt(ri, i);
    if (!to) return then();
    this.leaveBook();
    this.app.ui.setCases(null);
    this.walk = { from: { ...this.at }, to, t: 0, long: 0.95, then };
    this.app.invalidate();
  }

  /** Step back from a book until you see the cases. */
  stepBack(ri, i) {
    this.standBefore(ri);
    const from = this.poseAt(ri, i);
    if (!from) return Object.assign(this.at, this.to);
    Object.assign(this.at, from);
    this.walk = { from, to: { ...this.to }, t: 0, long: 1.05, then: null };
  }

  /** True while anything moves. */
  update(dt) {
    let busy = false;
    const { at, to, walk } = this;
    if (walk) {
      busy = true;
      walk.t = Math.min(1, walk.t + dt / walk.long);
      const t = walk.t;
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      // (nearer in even steps, not even distances; and across as much as what you see gets smaller)
      const { from, to: end } = walk;
      at.d = from.d * Math.pow(end.d / from.d, e);
      const s = Math.abs(end.d - from.d) < 1 ? e : (from.d - at.d) / (from.d - end.d);
      at.x = lerp(from.x, end.x, s);
      at.y = lerp(from.y, end.y, s);
      if (walk.t >= 1) {
        this.walk = null;
        if (walk.then) walk.then();
        else Object.assign(to, end);
      }
    } else {
      const soft = this.pointers.size ? 0.05 : 0.16;
      for (const k of ['x', 'y', 'd']) {
        const was = at[k];
        at[k] = dt > 0 ? smoothDamp(at[k], to[k], this.vel[k], soft, dt) : to[k];
        if (Math.abs(at[k] - to[k]) < 0.01) at[k] = to[k];
        if (Math.abs(at[k] - was) > 1e-4) busy = true;
      }
    }
    this.moving = busy;
    const seen = this.near();
    for (const k of this.cases) {
      const show = seen.includes(k);
      if (show) this.putUp(k);
      if (k.mesh) k.mesh.visible = show;
    }
    if (this.stamp(dt)) busy = true;
    for (const k of this.cases) {
      if (!k.u) continue;
      const want = this.hover && this.hover.k === k ? 1 : 0;
      if (k.u.pull.value === want) continue;
      const v = k.u.pull.value + (want - k.u.pull.value) * (1 - Math.exp(-dt * 14));
      k.u.pull.value = Math.abs(v - want) < 0.01 ? want : v;
      busy = true;
    }
    return busy;
  }

  render(renderer) {
    const { app, at, camera } = this;
    const { evening } = app.lighting;
    this.light.day.value.copy(evening).multiplyScalar(0.98);
    this.light.lamp.value = clamp(1 - (0.2126 * evening.r + 0.7152 * evening.g + 0.0722 * evening.b) * 1.1, 0, 0.85);
    camera.position.set(at.x, at.y, at.d);
    camera.near = Math.max(1, at.d - 420);
    camera.far = at.d + 80;
    camera.updateProjectionMatrix();
    renderer.setClearColor(app.palette.bg, 1);
    renderer.render(this.scene, camera);
    renderer.setClearColor(0x000000, 0);
  }

  // ------------------------------------------------------------------ hands
  hoverAt(px, py) {
    if (this.walk) return;
    const hit = this.pick(px, py);
    this.app.canvas.style.cursor = hit ? 'pointer' : 'default';
    if (!hit) return this.leaveBook();
    if (this.hover && this.hover.b === hit.b) return;
    this.hover = hit;
    const { u } = hit.k;
    if (u) {
      const at = hit.k.planks.slice(0, hit.pi).reduce((n, p) => n + p.books.length, 0) + hit.i;
      if (u.pulled.value !== at) (u.pulled.value = at), (u.pull.value = 0);
    }
    const far = this.at.d - SPINES;
    const sx = (hit.k.x + SIDE + 1 + hit.b.x - this.at.x) / (TAN * this.camera.aspect * far);
    const sy = (plankY(hit.pi) + hit.b.h - this.at.y) / (TAN * far);
    this.app.ui.nameBook(hit.b.e.meta, ((sx + 1) / 2) * this.app.width, ((1 - sy) / 2) * this.app.height);
    this.app.invalidate();
  }

  leaveBook() {
    if (!this.hover) return;
    this.hover = null;
    this.app.ui.nameBook(null);
    this.app.invalidate();
  }

  pointerDown(e) {
    if (this.walk) return;
    this.leaveBook();
    const p = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: performance.now(), vx: 0, moved: this.pointers.size > 0 };
    for (const q of this.pointers.values()) q.moved = true;
    this.pointers.set(e.pointerId, p);
  }

  /** What a pixel is, at the cases. */
  get unit() {
    return (2 * TAN * this.to.d) / this.app.height;
  }

  pointerMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === 'mouse' && !e.buttons && e.target === this.app.canvas) this.hoverAt(e.clientX, e.clientY);
      else if (e.pointerType === 'mouse' && !e.buttons) this.leaveBook();
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 7) return;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const before = Math.hypot(a.x - b.x, a.y - b.y);
      p.x = e.clientX;
      p.y = e.clientY;
      const now = Math.hypot(a.x - b.x, a.y - b.y);
      this.to.x -= (dx / 2) * this.unit;
      this.to.y += (dy / 2) * this.unit;
      if (before > 10 && now > 10) this.zoomBy(before / now, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    const t = performance.now();
    p.vx = 0.6 * p.vx + (0.4 * dx * 1000) / Math.max(1, t - p.t);
    p.t = t;
    p.x = e.clientX;
    p.y = e.clientY;
    p.moved = true;
    this.to.x -= dx * this.unit;
    this.to.y += dy * this.unit;
    this.clampTo(20);
    this.app.invalidate();
  }

  pointerUp(e) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (!p || this.walk) return;
    if (p.moved || e.type === 'pointercancel') {
      if (!this.pointers.size && performance.now() - p.t < 80) this.to.x -= p.vx * 0.25 * this.unit; // (it runs on a little)
      this.clampTo();
      this.app.invalidate();
      return;
    }
    const hit = this.pick(e.clientX, e.clientY, e.pointerType === 'mouse' ? 0.4 : 3);
    if (hit) this.app.goToBook(hit.p.ri, hit.i);
  }

  wheel(e) {
    if (this.walk) return;
    this.leaveBook();
    const k = e.deltaMode === 1 ? 30 : 1;
    if (e.ctrlKey || e.metaKey) return this.zoomBy(Math.exp(clamp(e.deltaY * k, -60, 60) * 0.006), e.clientX, e.clientY);
    // a wheel goes along the cases; once you are close, up and down as well
    const close = this.to.d < this.home.d * 0.8;
    this.to.x += (close || Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * k * this.unit;
    if (close) this.to.y -= e.deltaY * k * this.unit;
    this.clampTo();
    this.app.invalidate();
  }
}

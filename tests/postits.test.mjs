// A post-it under a page stays under it, however that page bends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// (in the browser the page's import map says where three.js is)
registerHooks({ resolve: (name, context, next) => next(name === 'three' ? new URL('../vendor/three/three.module.min.js', import.meta.url).href : name, context) });
const THREE = await import('three');
const { PostIts, TAB } = await import('../js/postits.js');

const G = 12;
const Wp = 11;
const HALF = 3.8;
// a page on the left that comes down from a thick book and lands on the board 2 cm from its edge
const page = (x) => 0.03 + 0.2 * Math.max(0, Wp - 2 - x) ** 2;
const slope = (x) => -0.4 * Math.max(0, Wp - 2 - x);
const spot = (x, y, p, n) => {
  // (its front faces the board; out from the spine is to the left)
  n.set(-slope(x), 0, -1).normalize();
  return p.set(-x, y, page(x));
};

const lay = (front) => {
  const geometry = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array((G + 1) ** 2 * 3), 3));
  const x = { mesh: { geometry } };
  PostIts.prototype.layNote.call({ d: { Wp }, openness: 1 }, x, { x: Wp - HALF + TAB, y: 10, half: HALF, front, left: true, hid: 1, turn: 0 }, spot);
  return geometry.attributes.position;
};

for (const front of [true, false])
  test(`a post-it on the ${front ? 'front' : 'back'} of a turned leaf shows only past the edge of the page`, () => {
    const at = lay(front);
    let out = 0;
    for (let j = 0; j <= G; j++)
      for (let i = 0; i < G; i++) {
        const q = j * (G + 1) + i;
        for (let f = 0; f <= 1; f += 0.1) {
          const x = -(at.getX(q) * (1 - f) + at.getX(q + 1) * f);
          const z = at.getZ(q) * (1 - f) + at.getZ(q + 1) * f;
          out = Math.max(out, x);
          if (x < Wp - 1e-4) assert.ok(z < page(x), `${x.toFixed(2)} cm out it lies ${(z - page(x)).toFixed(3)} cm over the page`);
        }
      }
    assert.ok(out > Wp + TAB - 0.1, 'and it does stick out');
  });

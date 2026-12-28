// What of a book goes to every device (sync.js), in a shape that is the same on all of them, and how two versions of it are
// joined. The items of a book:
//   place     { page (the left-hand one that is open; one: exactly this page), at (when you came there) }
//   flags     { page (as above): its name, or '' }
//   p<n>      the strokes (ink.js) and post-its (postit.js) on page n
// Pages count as if the first lay on the front of the first leaf: on which leaf it really lies depends on the device
// (leaves.js: meta.from).
//
// Joining takes three: theirs (as the server has it), mine, and what both had when they last agreed ("seen"). What I have
// and wasn't seen I added; what was seen and I haven't, I took away. Those two go into theirs. Without a "seen" nothing
// counts as taken away: all of both stays.

import { fromOf, leavesOf, relay } from './leaves.js';
import { isNote } from './postit.js';

/** Under what name a book is known everywhere: its file. An e-book also by how it was set in type (meta.set). */
export const bookOf = (meta) => meta.fingerprint || `id:${meta.id}`;
export const keyOf = (meta) => (meta.epub ? (meta.set ? `${bookOf(meta)}~${meta.set}` : null) : bookOf(meta));

// ------------------------------------------------------------------ marks
const prints = new WeakMap();
/** A short print of a stroke: strokes never change once they are drawn. */
export function printOf(stroke) {
  let p = prints.get(stroke);
  if (!p) prints.set(stroke, (p = hash(JSON.stringify(stroke))));
  return p;
}

/** 53 bits of a text (cyrb53), as a short word. */
export function hash(s) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** `seen`: prints. → the strokes of both, mine as the very objects they are. */
export function joinMarks(theirs, seen, mine) {
  const own = new Map(mine.map((s) => [printOf(s), s]));
  const was = new Set(seen || []);
  const out = [];
  const have = new Set();
  for (const s of theirs) {
    const p = printOf(s);
    if (have.has(p) || (was.has(p) && !own.has(p))) continue;
    have.add(p);
    out.push(own.get(p) || s);
  }
  for (const [p, s] of own) if (!have.has(p) && !was.has(p)) out.push(s);
  return lastNotes(out);
}
/** A post-it changed on two devices is still one: as it was changed last. */
function lastNotes(marks) {
  const best = new Map();
  const later = (a, b) => (a.at || 0) - (b.at || 0) || (printOf(a) < printOf(b) ? -1 : 1);
  for (const s of marks) if (isNote(s) && (!best.has(s.id) || later(s, best.get(s.id)) > 0)) best.set(s.id, s);
  return best.size ? marks.filter((s) => !isNote(s) || best.get(s.id) === s) : marks;
}
export function sameMarks(a, b) {
  const [x, y] = [a, b].map((l) => new Set(l.map(printOf)));
  return x.size === y.size && [...x].every((p) => y.has(p));
}

// ------------------------------------------------------------------ flags
export function flagsOn(meta) {
  const m = { ...meta };
  relay(m, 1);
  const names = m.flagNames || {};
  return Object.fromEntries((m.bookmarks || []).map((s) => [2 * s, names[s] || '']));
}
export function joinFlags(theirs, seen, mine) {
  const out = { ...theirs };
  const was = seen || {};
  for (const k of new Set([...Object.keys(was), ...Object.keys(mine)])) {
    if (mine[k] === was[k]) continue;
    if (!(k in mine)) delete out[k];
    else if (mine[k] || !(k in out) || k in was) out[k] = mine[k]; // (one without a name doesn't take a name away)
  }
  return out;
}
export const sameFlags = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
export function setFlags(meta, flags) {
  const spreads = Object.keys(flags).map((p) => Math.floor(p / 2));
  const m = { pages: meta.pages, bookmarks: spreads.sort((a, b) => a - b), flagNames: Object.fromEntries(Object.entries(flags).filter(([, n]) => n).map(([p, n]) => [Math.floor(p / 2), n])) };
  relay(m, fromOf(meta));
  meta.bookmarks = m.bookmarks;
  if (Object.keys(m.flagNames).length) meta.flagNames = m.flagNames;
  else delete meta.flagNames;
}

// ------------------------------------------------------------------ your place
/** null: not begun. */
export function placeIn(meta) {
  if (!meta.openedAt) return null;
  const m = { ...meta };
  relay(m, 1);
  const one = m.side != null;
  const page = 2 * (m.spread || 0) + (one ? m.side : 0);
  return { page, ...(one && { one }), at: meta.openedAt };
}
/** The same page open? (One device shows two at a time, another one.) */
export const samePlace = (a, b) => (!a || !b ? a === b : a.one && b.one ? a.page === b.page : a.page >> 1 === b.page >> 1);
/** `moved`: theirs is another than the one that was seen. */
export function joinPlace(theirs, seen, mine, moved) {
  if (!theirs) return mine && mine.page > 1 ? mine : null;
  if (!mine || samePlace(mine, theirs) || (seen && samePlace(mine, seen))) return theirs;
  if (!seen && mine.page < 2) return theirs; // (only looked at here)
  return moved && theirs.at > mine.at ? theirs : mine;
}
export function setPlace(meta, place) {
  const m = { pages: meta.pages, spread: place.page >> 1, ...(place.one && { side: place.page & 1 }) };
  const to = fromOf(meta);
  relay(m, to);
  meta.spread = Math.min(m.spread, leavesOf(meta.pages || 1, to));
  if (m.side != null) meta.side = m.side;
  else delete meta.side;
  delete meta.near;
  meta.openedAt = Math.max(meta.openedAt || 0, place.at || 0);
}

/** The place in a book of `was` pages, in one of `now`: about as far. */
export function rescale(meta, was, now) {
  if (!meta.spread || !was || was === now) return;
  meta.spread = Math.min(Math.round((meta.spread * now) / was), leavesOf(now, fromOf(meta)));
  if (meta.side != null) meta.side = 0;
  delete meta.near;
}

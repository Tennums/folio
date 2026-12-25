// Bookcases by subject: which of its tags (Calibre's, or what an e-book says of itself) a book stands under.
//
// A book has one place, as in any library, but often many tags. So the tags share the books out: the one that most books
// still wait for gets a bookcase, takes them, and so on, until what is left would make too small a case; those stand together
// under "Other subjects". Tags that go for more than half of the library ("Fiction") say little and come last. The books of
// a series stay in one case. You can say that a tag gets no bookcase, or that it gets one whatever happens.
//
// "Fiction / Fantasy" and Calibre's own "Fiction.Fantasy" are a case with a section. A tag as it is compared (its key) is
// its name in small letters.

const KEPT = 'folio.tags';
const least = (books) => Math.min(12, Math.max(3, Math.ceil(books / 400))); // to a bookcase: more in a large library

/** off, on: keys of tags that get no bookcase, or always one */
export function loadTags() {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(KEPT));
  } catch {}
  return { off: [], on: [], ...v };
}
export function saveTags(choice) {
  try {
    localStorage.setItem(KEPT, JSON.stringify(choice));
  } catch {
    /* not remembered */
  }
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const keyOf = (name) => name.toLowerCase().normalize();
const byCount = (count) => (a, b) => (count.get(b) || 0) - (count.get(a) || 0) || collator.compare(a, b);
const inc = (map, k, n = 1) => map.set(k, (map.get(k) || 0) + n);

/** The tags of every book as paths: Map(tag → ["Fiction", "Fantasy"]). */
function pathsOf(metas) {
  const all = new Set(metas.flatMap((m) => m.tags || []));
  // (a dot is only a step down where Calibre is used that way: "ASP.NET" is one tag, "Art.Music" beside "Art.Dance" isn't)
  const under = new Map();
  const dotted = (t) => /^[^.]*[^\s.]{2}(?:\.[^\s.][^.]*)+$/.test(t);
  const keys = new Set([...all].map(keyOf));
  for (const t of all) if (dotted(t)) inc(under, keyOf(t.split('.')[0]));
  const out = new Map();
  for (const t of all) {
    const top = keyOf(t.split('.')[0]);
    const parts = (dotted(t) && (under.get(top) > 1 || keys.has(top)) ? t.split('.') : t.split(/\s+\/\s+/)).map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1 && /^general$/i.test(parts.at(-1))) parts.pop();
    if (parts.length) out.set(t, parts);
  }
  return out;
}

/**
 * Share the books out. `choice`: as loadTags has it. Returns
 *   rows  [{ key, label, metas }], by name, then "Other subjects" and "No tag"; sectionOf(meta): its section in its row, or ''
 *   tags  [{ key, label, count (books that have it), on (it has a bookcase) }], the most used first
 */
export function placeTags(metas, choice = {}) {
  const off = new Set(choice.off || []);
  const on = new Set(choice.on || []);
  const paths = pathsOf(metas);
  const tagged = metas.filter((m) => (m.tags || []).some((t) => paths.has(t)));
  const has = new Set(tagged);
  const topsOf = (m, of) => new Set(m.tags.filter((t) => of.has(t)).map((t) => keyOf(of.get(t)[0])));
  const tally = () => {
    const n = new Map();
    for (const m of tagged) for (const k of topsOf(m, paths)) inc(n, k);
    return n;
  };
  const broad = (n) => n > tagged.length / 2;
  // what lies under a tag for nearly everything comes one step up
  const first = tally();
  for (const [t, p] of paths) if (p.length > 1 && broad(first.get(keyOf(p[0])))) paths.set(t, p.slice(1));
  const count = tally();

  // each tag as it is written most
  const written = new Map();
  for (const m of tagged) for (const t of m.tags) if (paths.has(t)) inc(written, paths.get(t)[0]);
  const labels = new Map();
  for (const name of [...written.keys()].sort(byCount(written))) if (!labels.has(keyOf(name))) labels.set(keyOf(name), name);

  // a book by itself, or a series with the tags that at least half of its books have
  // (one of a series without a tag goes along with the others)
  const units = new Map();
  for (const m of metas) {
    const k = m.series ? `s:${keyOf(m.series.name)}` : `b:${m.id}`;
    if (!units.has(k)) units.set(k, { metas: [], tagged: 0, tags: new Map() });
    const u = units.get(k);
    u.metas.push(m);
    if (!has.has(m)) continue;
    u.tagged++;
    for (const t of topsOf(m, paths)) inc(u.tags, t);
  }
  const waiting = new Map(); // tag → the units that could stand under it
  const left = new Map(); // … and how many books that is
  for (const u of units.values()) {
    for (const [t, n] of u.tags)
      if (!off.has(t) && n * 2 >= u.tagged) {
        if (!waiting.has(t)) waiting.set(t, new Set());
        waiting.get(t).add(u);
        inc(left, t, u.metas.length);
      }
  }
  const cases = new Map();
  const take = (t) => {
    const its = [...waiting.get(t)];
    if (!its.length) return;
    for (const u of its)
      for (const o of u.tags.keys())
        if (waiting.has(o) && waiting.get(o).delete(u)) inc(left, o, -u.metas.length);
    cases.set(t, its);
  };
  // the ones you asked for go first, the most particular of them before the others
  for (const t of [...waiting.keys()].filter((k) => on.has(k)).sort(byCount(count)).reverse()) take(t);
  for (const some of [(t) => !broad(count.get(t)), () => true]) {
    for (;;) {
      let best = null;
      for (const t of waiting.keys()) if (some(t) && left.get(t) >= least(metas.length) && (!best || byCount(left)(t, best) < 0)) best = t;
      if (!best) break;
      take(best);
    }
  }

  const section = new Map();
  const placed = new Set();
  const rows = [...cases].map(([t, its]) => {
    for (const u of its) {
      const says = new Map();
      for (const m of u.metas) for (const tag of m.tags || []) if (paths.has(tag) && keyOf(paths.get(tag)[0]) === t && paths.get(tag).length > 1) inc(says, paths.get(tag).slice(1).join(' / '));
      const [name = ''] = [...says.keys()].sort(byCount(says));
      for (const m of u.metas) section.set(m, name), placed.add(m);
    }
    return { key: `tag:${t}`, label: labels.get(t) || t, metas: its.flatMap((u) => u.metas) };
  });
  rows.sort((a, b) => collator.compare(a.label, b.label));
  const rest = metas.filter((m) => !placed.has(m));
  const other = rest.filter((m) => has.has(m));
  const none = rest.filter((m) => !has.has(m));
  if (other.length) rows.push({ key: 'tag/other', label: rows.length ? 'Other subjects' : 'All books', metas: other });
  if (none.length || !rows.length) rows.push({ key: 'tag/none', label: rows.length ? 'No tag' : 'All books', metas: none });
  const tags = [...count.keys()].sort(byCount(count)).map((key) => ({ key, label: labels.get(key), count: count.get(key), on: cases.has(key) }));
  return { rows, tags, sectionOf: (m) => section.get(m) || '' };
}

/** Give a tag a bookcase, or take it away: what the choice becomes. */
export function toggleTag(metas, choice, key) {
  const without = (list) => list.filter((k) => k !== key);
  const has = (c) => placeTags(metas, c).tags.some((t) => t.key === key && t.on);
  const bare = { off: without(choice.off), on: without(choice.on) };
  if (has(choice)) return { ...bare, off: [...bare.off, key] };
  // (where it gets one by itself, nothing has to be said)
  return has(bare) ? bare : { ...bare, on: [...bare.on, key] };
}

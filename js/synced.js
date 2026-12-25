// What sync.js keeps on this device, in a store of its own beside the library:
//   items  { key: "<book>|<item>", book, item, rev, v }   as the server has them
//   seen   { key: "<id>|<item>", life, rev, v }           what of it is in this library, by the book's id here (life:
//                                                       which file it was then, and which entry)
//   about  { name: 'state', lib, rev }                    which server library, and how far it was read

const NAME = 'folio-sync';
let dbp = null;

function open() {
  return (dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('items', { keyPath: 'key' });
      req.result.createObjectStore('seen', { keyPath: 'key' });
      req.result.createObjectStore('about', { keyPath: 'name' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(req.error || new Error('blocked'));
  }).catch((err) => {
    dbp = null;
    throw err;
  }));
}
/** One transaction; resolves when it is written, with what `fn` returned (a request: its result). */
async function tx(names, mode, fn) {
  const t = (await open()).transaction(names, mode);
  return new Promise((resolve, reject) => {
    const out = fn(...names.map((n) => t.objectStore(n)));
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = t.onabort = () => reject(t.error || new Error('not kept'));
  });
}
const grouped = (keys) => {
  const out = new Map();
  for (const k of keys) {
    const at = k.lastIndexOf('|');
    const [a, b] = [k.slice(0, at), k.slice(at + 1)];
    if (!out.has(a)) out.set(a, []);
    out.get(a).push(b);
  }
  return out;
};

export const state = async () => {
  const s = await tx(['about'], 'readonly', (a) => a.get('state'));
  return s ? { lib: s.lib, rev: s.rev } : {};
};
/** What came from the server, up to `rev`. `other`: it is another library than before. */
export const take = (lib, rev, items, other) =>
  tx(['items', 'seen', 'about'], 'readwrite', (i, s, a) => {
    if (other) i.clear(), s.clear();
    for (const r of items) i.put({ ...r, key: `${r.book}|${r.item}` });
    a.put({ name: 'state', lib, rev });
  });
export const put = (items) =>
  tx(['items'], 'readwrite', (i) => {
    for (const r of items) i.put({ ...r, key: `${r.book}|${r.item}` });
  });
export const get = (book, item) => tx(['items'], 'readonly', (i) => i.get(`${book}|${item}`));
/** Map(book → its items) */
export const keys = async () => grouped(await tx(['items'], 'readonly', (i) => i.getAllKeys()));
export const seenKeys = async () => grouped(await tx(['seen'], 'readonly', (s) => s.getAllKeys()));

/** (What was seen of it when it was another file, or another entry, doesn't count.) */
export async function seen(id, life, item) {
  const s = await tx(['seen'], 'readonly', (x) => x.get(`${id}|${item}`));
  return s && s.life === life ? s : null;
}
export const saw = (id, life, { item, rev }, v) => tx(['seen'], 'readwrite', (s) => void s.put({ key: `${id}|${item}`, life, rev, v }));

/** These books go from here: not a sign that anything was taken out of them. Before they go. */
export const forget = (ids) =>
  tx(['seen'], 'readwrite', (s) => {
    for (const id of ids) s.delete(IDBKeyRange.bound(`${id}|`, `${id}|\uffff`));
  });

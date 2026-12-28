// A post-it, by itself: what is kept of one, and how it is written and drawn. (postits.js sticks them in the book.)
//
// It is kept among the marks of its page (store.js, ink.js), so that it goes wherever those go: to your other devices, into
// a backup, back with an undo.
//   { tool: 'note', id, at (when it was last changed), pts: [] (so that it is no stroke to anything that draws those),
//     u, v (its middle, on the page: across, and down from the top), c (its colour's id), text,
//     see (true: you see the page through it),
//     on: [[x0, y0, x1, y1], …] (the words it is about, as they stand on the page), t (those words) }
// Like a stroke it never changes: a changed one takes its place, under the same id.

export const NOTE_COLORS = [
  { id: 'yellow', name: 'Yellow', rgb: [255, 228, 106] },
  { id: 'pink', name: 'Pink', rgb: [255, 164, 196] },
  { id: 'green', name: 'Green', rgb: [190, 230, 128] },
  { id: 'blue', name: 'Blue', rgb: [150, 210, 242] },
  { id: 'orange', name: 'Orange', rgb: [255, 190, 112] },
];
export const noteColor = (id) => NOTE_COLORS.find((c) => c.id === id) || NOTE_COLORS[0];
export const isNote = (s) => s.tool === 'note';

const INK = [22, 18, 16];
export const PAD = 0.08; // room round it in its picture, for its shadow (of its size)
export const EYE = 0.27; // its upper right corner, this much of its size: there it is made see-through
const round4 = (x) => Math.round(x * 1e4) / 1e4;

export function newNote({ u, v, c, on = null, t = '' }) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return { tool: 'note', id, at: Date.now(), pts: [], u: round4(u), v: round4(v), c, text: '', ...(on && { on: on.map((b) => b.map(round4)), t }) };
}

/** The same one, changed. */
export function changed(note, patch) {
  const n = { ...note, ...patch, at: Math.max(Date.now(), (note.at || 0) + 1) };
  if ('u' in patch) n.u = round4(n.u);
  if ('v' in patch) n.v = round4(n.v);
  if (!n.see) delete n.see;
  return n;
}

/** How askew it was stuck down (radians): the same every time. */
export function askew(id) {
  let h = 7;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 0x9e3779b1);
  return (((h ^ (h >>> 15)) >>> 0) / 2 ** 32 - 0.5) * 0.07;
}

// ------------------------------------------------------------------ writing on it
/** Break a text into lines no wider than `w`. `wide(s)`: how wide it is. */
export function wrap(text, w, wide) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (wide(next) <= w) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      // (a word wider than the note is cut)
      while (wide(word) > w && word.length > 1) {
        let n = 1;
        while (n < word.length && wide(word.slice(0, n + 1)) <= w) n++;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    out.push(line);
  }
  return out;
}

/**
 * The text as large as it fits in w × h, between the sizes `big` and `small`; what doesn't fit even then ends in "…".
 * `measure(size)` → wide(s). → { size, lines }
 */
export function fit(text, w, h, { big, small, lead = 1.24, measure }) {
  let size = big;
  for (;;) {
    const wide = measure(size);
    const lines = wrap(text, w, wide);
    const room = Math.max(1, Math.floor(h / (size * lead)));
    if (lines.length <= room) return { size, lines };
    if (size <= small) {
      const cut = lines.slice(0, room);
      let last = cut[room - 1];
      while (last && wide(`${last}…`) > w) last = last.slice(0, -1);
      cut[room - 1] = `${last}…`;
      return { size, lines: cut };
    }
    size = Math.max(small, size * 0.93);
  }
}

const font = (size) => `italic ${size.toFixed(1)}px "Folio Serif", Georgia, serif`;

/** Draw one, S px large with its shadow round it (the canvas is S · (1 + 2 PAD) square). `note` null: a bare one. */
export function paint(ctx, S, color, note = null) {
  const o = S * PAD;
  const W = S + 2 * o;
  const see = !!(note && note.see);
  const [r, g, b] = noteColor(color).rgb;
  ctx.clearRect(0, 0, W, W);
  ctx.save();
  if (!see) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = o * 0.7;
    ctx.shadowOffsetY = o * 0.28;
  }
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${see ? 0.26 : 1})`;
  ctx.fillRect(o, o, S, S);
  ctx.restore();
  if (see) {
    ctx.strokeStyle = `rgba(${[r, g, b].map((x) => Math.round(x * 0.72)).join(',')}, 0.9)`;
    ctx.lineWidth = S * 0.007;
    ctx.strokeRect(o + ctx.lineWidth / 2, o + ctx.lineWidth / 2, S - ctx.lineWidth, S - ctx.lineWidth);
  } else {
    // a little darker along its head, where it is stuck down, and paler where it stands off the page
    const k = ctx.createLinearGradient(0, o, 0, o + S);
    k.addColorStop(0, 'rgba(90, 60, 0, 0.13)');
    k.addColorStop(0.2, 'rgba(90, 60, 0, 0.03)');
    k.addColorStop(0.75, 'rgba(255, 255, 255, 0)');
    k.addColorStop(1, 'rgba(255, 255, 255, 0.2)');
    ctx.fillStyle = k;
    ctx.fillRect(o, o, S, S);
  }
  if (!note) return;
  drawEye(ctx, o + S * (1 - EYE / 2), o + S * (EYE / 2), S * 0.062, see);
  if (!note.text) return;
  const edge = 0.085 * S;
  const top = 0.2 * S;
  const measure = (size) => {
    ctx.font = font(size);
    return (s) => ctx.measureText(s).width;
  };
  const { size, lines } = fit(note.text, S - 2 * edge, S - top - edge * 0.7, { big: 0.098 * S, small: 0.056 * S, measure });
  ctx.font = font(size);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = `rgba(${INK.join(',')}, ${see ? 0.3 : 0.94})`;
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = see ? 0 : size * 0.022; // (as a pen writes: firmer than print)
  lines.forEach((l, i) => {
    const y = o + top + size * (0.92 + 1.24 * i);
    ctx.fillText(l, o + edge, y);
    if (!see) ctx.strokeText(l, o + edge, y);
  });
}

/** An eye: tapped, you see the page through the note; struck through while you do. */
function drawEye(ctx, x, y, r, see) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = ctx.fillStyle = `rgba(${INK.join(',')}, ${see ? 0.85 : 0.6})`;
  ctx.lineWidth = r * 0.22;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-r * 1.3, 0);
  ctx.quadraticCurveTo(0, -r * 1.55, r * 1.3, 0);
  ctx.quadraticCurveTo(0, r * 1.55, -r * 1.3, 0);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.36, 0, Math.PI * 2);
  ctx.fill();
  if (see) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, r * 0.95);
    ctx.lineTo(r * 0.95, -r * 0.95);
    ctx.stroke();
  }
  ctx.restore();
}

/** The words a note is about, washed in its colour (into the page's layer of marks). */
export function paintOn(ctx, note, W, H) {
  if (!note.on) return;
  ctx.save();
  ctx.fillStyle = `rgba(${noteColor(note.c).rgb.join(',')}, 0.5)`;
  ctx.beginPath();
  for (const [x0, y0, x1, y1] of note.on) {
    const h = (y1 - y0) * H;
    ctx.roundRect(x0 * W - 0.08 * h, y0 * H, (x1 - x0) * W + 0.16 * h, h, 0.12 * h);
  }
  ctx.fill();
  ctx.restore();
}

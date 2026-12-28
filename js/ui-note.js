// Writing on a post-it: it is held up a little larger, beside or over where it is stuck, and what you write is on it as
// you go. Closed, it lies on its page again.
import { clamp } from './anim.js';
import { NOTE_COLORS, noteColor } from './postit.js';
import { $, choose } from './ui-common.js';

const KEY = 'folio.note.color';
const WAIT = 500; // ms after the last letter it is kept

export class NoteUI {
  initNote() {
    this.note = null; // the one being written on: { page, id, was (as it was before), fresh }
    const text = $('note-text');
    $('note-colours').innerHTML = NOTE_COLORS.map((c) => `<button type="button" class="dot" role="radio" data-colour="${c.id}" aria-label="${c.name}" title="${c.name}" style="background:rgb(${c.rgb.join(',')})"></button>`).join('');
    text.addEventListener('input', () => {
      clearTimeout(this.noteT);
      this.noteT = setTimeout(() => this.keepNote(), WAIT);
    });
    // (keys typed here are the note's own)
    text.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) this.shut('note-pop');
    });
    $('note-colours').addEventListener('click', (e) => {
      const b = e.target.closest('[data-colour]');
      if (!b || !this.note) return;
      try {
        localStorage.setItem(KEY, b.dataset.colour);
      } catch {}
      this.changeNote({ c: b.dataset.colour });
    });
    $('note-see').addEventListener('click', () => {
      const n = this.noteNow();
      if (n) this.changeNote({ see: !n.see });
    });
    $('note-bin').addEventListener('click', () => {
      const { page, id } = this.note;
      this.keepNote();
      this.note = null;
      this.shut('note-pop');
      this.app.reader.ink.removeNote(page, id);
      this.app.reader.updateBar();
    });
    $('note-ok').addEventListener('click', () => this.shut('note-pop'));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.note && this.placeNote());
  }

  /** The colour a new one has: the last one chosen. */
  noteColour() {
    let id = null;
    try {
      id = localStorage.getItem(KEY);
    } catch {}
    return noteColor(id).id;
  }

  noteNow() {
    const { ink } = this.app.reader;
    return this.note && ink ? ink.noteOn(this.note.page, this.note.id) : null;
  }

  openNote(page, id, fresh = false) {
    const n = this.app.reader.ink.noteOn(page, id);
    if (!n) return;
    this.pop('note-pop', true);
    this.note = { page, id, was: n, fresh };
    $('note-text').value = n.text;
    $('note-on').textContent = n.t ? `“${n.t}”` : '';
    $('note-on').hidden = !n.t;
    this.syncNote();
    this.placeNote();
    const f = $('note-text');
    f.focus({ preventScroll: true });
    f.setSelectionRange(f.value.length, f.value.length);
  }

  syncNote() {
    const n = this.noteNow();
    if (!n) return;
    $('note-pop').style.setProperty('--c', `rgb(${noteColor(n.c).rgb.join(',')})`);
    choose($('note-colours'), 'colour', noteColor(n.c).id);
    $('note-see').setAttribute('aria-pressed', String(!!n.see));
  }

  changeNote(patch) {
    this.app.reader.ink.changeNote(this.note.page, this.note.id, patch, false);
    this.syncNote();
  }

  /** What has been written so far goes onto it. */
  keepNote() {
    clearTimeout(this.noteT);
    const n = this.noteNow();
    const text = $('note-text').value.replace(/\s+$/, '');
    if (n && n.text !== text) this.changeNote({ text });
  }

  /** It is put down (shut calls this). All that was done to it is one thing to undo; a new one left empty goes again. */
  noteDone() {
    if (!this.note) return;
    this.keepNote();
    const { page, id, was, fresh } = this.note;
    const { ink } = this.app.reader;
    const n = this.noteNow();
    this.note = null;
    $('note-text').blur();
    if (!n || !ink) return;
    if (fresh && !n.text && !n.t) ink.dropNew(page, id);
    else if (!fresh && (n.text !== was.text || n.c !== was.c)) ink.did({ type: 'change', page, was, now: n });
    this.app.reader.updateBar();
  }

  /** Over the note, inside what the keyboard leaves of the screen. */
  placeNote() {
    const el = $('note-pop');
    if (el.hidden || !this.note) return;
    const box = this.app.reader.noteBox(this.note.id);
    const view = window.visualViewport;
    const W = window.innerWidth;
    const top = view ? view.offsetTop : 0;
    const H = view ? view.height : window.innerHeight;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    this.note.placed = !!box; // (a new one lies there from the next frame on)
    const [x, y] = box ? [(box.l + box.r) / 2, (box.t + box.b) / 2] : [W / 2, H / 2];
    el.style.left = `${Math.round(clamp(x - w / 2, 8, Math.max(8, W - w - 8)))}px`;
    el.style.top = `${Math.round(top + clamp(y - top - h / 2, 8, Math.max(8, H - h - 8)))}px`;
  }
}

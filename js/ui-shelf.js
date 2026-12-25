// Adding books, and how they stand: grouped, in which order, on which of your own shelves.
import { ICON, nameIt } from './icons.js';
import { GROUPS, ORDERS } from './arrange.js';
import { placeTags } from './tags.js';
import { $, choose, esc, typing } from './ui-common.js';
import { collectionTree, loadLink, readLibrary } from './zotero.js';

export class ShelfUI {
  initShelf() {
    const app = this.app;
    const files = () => (this.toggleAddMenu(false), app.pickFiles());
    const folder = () => (this.toggleAddMenu(false), app.pickFolder());
    $('add-btn').addEventListener('click', () => this.toggleAddMenu());
    $('add-files').addEventListener('click', files);
    $('add-folder-btn').addEventListener('click', folder);
    $('empty-add').addEventListener('click', files);
    $('empty-folder').addEventListener('click', folder);
    for (const id of ['add-zotero', 'empty-zotero']) $(id).addEventListener('click', () => (this.toggleAddMenu(false), this.openZotero()));

    for (const id of ['add-nas', 'empty-nas']) $(id).addEventListener('click', () => (this.toggleAddMenu(false), app.refreshNas()));
    $('hall-btn').addEventListener('click', () => (this.closePanel(), app.enterHall()));
    $('cases').addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (b) app.hall.goTo(this.caseSpots[+b.dataset.k]);
    });

    $('sort-btn').addEventListener('click', () => this.toggleArrangePop());
    const menu = (box, list, attr) =>
      box.insertAdjacentHTML('beforeend', list.map((o) => `<button type="button" role="radio" data-${attr}="${o.key}">${ICON.check}<span>${esc(o.label)}</span></button>`).join(''));
    menu($('ap-group'), GROUPS, 'group');
    menu($('ap-order'), ORDERS, 'order');
    $('ap-group').addEventListener('click', (e) => {
      const b = e.target.closest('[data-group]');
      if (!b) return;
      app.setArrangement({ group: b.dataset.group });
      this.syncArrangePop();
    });
    // the order: tap it once more to turn it round
    $('ap-order').addEventListener('click', (e) => {
      const b = e.target.closest('[data-order]');
      if (!b) return;
      app.setArrangement(b.dataset.order === app.sort ? { reverse: !app.reverse } : { order: b.dataset.order, reverse: false });
      this.syncArrangePop();
    });
  }

  toggleAddMenu(force) {
    if (this.pop('add-menu', force)) this.placePop();
  }

  /** There is a Zotero library to choose from. */
  showZotero() {
    $('add-zotero').hidden = $('empty-zotero').hidden = false;
  }

  /** There is a folder with books on the NAS. */
  showNas() {
    $('add-nas').hidden = $('empty-nas').hidden = false;
  }

  // ------------------------------------------------------------------ the whole library
  setHall(on) {
    this.body.dataset.mode = on ? 'hall' : 'shelf';
    this.closePopovers();
    this.syncName();
  }

  /** The bookcases by name, to go to; null: you don't stand before them. */
  setCases(spots) {
    const box = $('cases');
    this.caseSpots = spots || [];
    box.hidden = !this.caseSpots.length;
    box.innerHTML = this.caseSpots.map((s, i) => `<button type="button" data-k="${i}">${esc(s.label)}</button>`).join('');
  }

  /** The book the mouse is on, its name over it. */
  nameBook(meta, x = 0, y = 0) {
    const t = $('book-name');
    t.hidden = !meta;
    if (!meta) return;
    t.innerHTML = `<b>${esc(meta.title)}</b>${meta.author ? `<small>${esc(meta.author)}</small>` : ''}`;
    const w = t.offsetWidth;
    const h = t.offsetHeight;
    const over = y - h - 10 > 60;
    t.style.transform = `translate(${Math.round(Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2)))}px, ${Math.round(over ? y - h - 10 : y + 130)}px)`;
  }

  /** Which of its collections stand here, a shelf each. */
  async openZotero() {
    const body = this.openPanel('zotero', 'Zotero', '<p class="quiet">Looking …</p>');
    let lib = null;
    let wrong = 'There is no Zotero library here.';
    try {
      lib = await readLibrary();
    } catch (err) {
      wrong = err.message || String(err);
    }
    if (this.panelMode !== 'zotero') return;
    if (!lib) {
      body.querySelector('p').textContent = wrong;
      return;
    }
    const tree = collectionTree(lib);
    const { follow } = loadLink();
    body.innerHTML = `<section><ul class="rows checks">${tree
      .map((c) => `<li><label class="d${Math.min(3, c.depth)}"><input type="checkbox" value="${esc(c.key)}"${follow.includes(c.key) ? ' checked' : ''}><span class="tick" aria-hidden="true">${ICON.check}</span><span class="w">${esc(c.name)}</span><span class="n">${c.books}</span></label></li>`)
      .join('')}</ul></section>
      <section class="line"><button type="button" class="btn" data-act="all">All</button><button type="button" class="btn main" data-act="bring">Bring them in</button></section>
      <p class="quiet">A shelf for each, with what is under it as sections. What you add to them in Zotero comes in by itself.${lib.linked ? ` ${lib.linked} linked file${lib.linked === 1 ? ' is' : 's are'} not in Zotero’s storage and can’t come along.` : ''}</p>`;
    const boxes = [...body.querySelectorAll('[type="checkbox"]')];
    // everything: a shelf for each collection at the top
    body.querySelector('[data-act="all"]').addEventListener('click', () => boxes.forEach((b, i) => (b.checked = tree[i].depth === 0)));
    body.querySelector('[data-act="bring"]').addEventListener('click', () => {
      this.closePanel();
      this.app.followZotero(lib, boxes.filter((b) => b.checked).map((b) => b.value));
    });
  }

  setSortLabel(label) {
    nameIt($('sort-btn'), `Arrange the shelf: ${label.toLowerCase()}`);
  }

  toggleArrangePop(force) {
    if (this.reading && force !== false) return;
    if (!this.pop('arrange-pop', force)) return;
    this.syncArrangePop();
  }

  syncArrangePop() {
    const app = this.app;
    choose($('ap-group'), 'group', app.group);
    choose($('ap-order'), 'order', app.sort);
    for (const b of $('ap-order').querySelectorAll('[data-order]')) {
      const on = b.dataset.order === app.sort;
      b.querySelector('svg').outerHTML = on && app.sort !== 'manual' ? ICON[app.reverse ? 'up' : 'down'] : ICON.check;
      nameIt(b, on && app.sort !== 'manual' ? `${b.textContent}${app.reverse ? ', reversed' : ''}: tap to turn round` : b.textContent);
    }
    const box = $('ap-shelves');
    box.hidden = app.group !== 'shelves';
    if (!box.hidden) {
      box.innerHTML = `<ul class="rows" style="margin:0">${app.shelves
        .map(
          (s, i) => `<li class="line" style="gap:0"><button type="button" data-shelf="${esc(s.id)}"><span>${esc(s.name)}</span><span class="n">${app.metas.filter((m) => m.shelf === s.id).length}</span></button>
            <button type="button" class="ib" style="width:42px" data-up="${esc(s.id)}" aria-label="${esc(s.name)}: up"${i ? '' : ' disabled'}>${ICON.up}</button><button type="button" class="ib" style="width:42px" data-down="${esc(s.id)}" aria-label="${esc(s.name)}: down"${i < app.shelves.length - 1 ? '' : ' disabled'}>${ICON.down}</button></li>`,
        )
        .join('')}</ul><div class="card with"><input id="ap-new-shelf" placeholder="New shelf" aria-label="Name of a new shelf" autocomplete="off" enterkeyhint="done"><button type="button" class="ib" data-add aria-label="Make the shelf">${ICON.plus}</button></div>`;
      const add = () => {
        const f = $('ap-new-shelf');
        const name = f.value.trim();
        if (!name) return f.focus();
        app.createShelf(name);
        this.syncArrangePop();
      };
      typing($('ap-new-shelf'), add);
      box.querySelector('[data-add]').addEventListener('click', add);
      box.querySelector('ul').addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const { shelf, up, down } = b.dataset;
        if (up || down) {
          app.moveShelf(up || down, up ? -1 : 1);
          this.syncArrangePop();
          return;
        }
        const s = app.shelves.find((x) => x.id === shelf);
        const ri = app.shelf.rows.findIndex((r) => r.shelfId === shelf);
        this.closePopovers();
        if (ri >= 0) app.shelf.goToRow(ri);
        if (ri >= 0 && app.hall.on) app.hall.standBefore(ri);
        this.openShelfPanel(app.shelf.rows[ri] || { shelfId: s.id, label: s.name });
      });
    }
    this.syncTags();
    this.placePop();
  }

  /** Which tags have a bookcase. */
  syncTags() {
    const { app } = this;
    const box = $('ap-tags');
    const was = box.scrollTop;
    box.hidden = app.group !== 'tags';
    if (box.hidden) return void (box.innerHTML = '');
    const { tags } = placeTags(app.metas, app.tags);
    const own = app.tags.off.length + app.tags.on.length > 0;
    // (what only one book has stays out of the list, unless it has a bookcase)
    const list = tags.filter((t) => t.on || t.count > 1);
    box.innerHTML = tags.length
      ? `<ul class="rows checks">${list.map((t) => `<li><label><input type="checkbox" data-tag="${esc(t.key)}"${t.on ? ' checked' : ''}><span class="tick" aria-hidden="true">${ICON.check}</span><span class="w">${esc(t.label)}</span><span class="n">${t.count}</span></label></li>`).join('')}</ul>${own ? '<button type="button" class="btn" data-act="auto">Choose for me</button>' : ''}`
      : '<p class="quiet">None of your books has a tag</p>';
    box.scrollTop = was;
    const set = (key) => {
      app.setTag(key);
      this.syncArrangePop();
      if (key != null) box.querySelector(`[data-tag="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    };
    for (const c of box.querySelectorAll('[data-tag]')) c.addEventListener('change', () => set(c.dataset.tag));
    box.querySelector('[data-act="auto"]')?.addEventListener('click', () => set(null));
  }
}

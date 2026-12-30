// Runs inside the page, in the Mac app only: the menus come in through here, and what they need to know goes out.
// It works Folio the way a person does, by its buttons and its keys, so it also fits a server with an older or newer Folio.
(() => {
  if (window.folioMac) return;
  const $ = (id) => document.getElementById(id);
  const say = (body) => window.webkit.messageHandlers.folio.postMessage(body);

  const BUTTONS = {
    zotero: 'add-zotero', nas: 'add-nas', settings: 'settings-btn', hall: 'hall-btn', index: 'now-btn', light: 'light-btn',
    details: 'details-btn', arrange: 'sort-btn', shelf: 'rb-close', next: 'rb-next', prev: 'rb-prev', goto: 'rb-pages',
    bookmark: 'rb-bookmark', postit: 'rb-note', glass: 'rb-mag', undo: 'rb-undo', redo: 'rb-redo',
  };
  const KEYS = {
    open: { key: 'Enter' }, find: { key: '/' }, findNext: { key: 'g', ctrlKey: true }, findPrev: { key: 'g', ctrlKey: true, shiftKey: true },
    bigger: { key: '+' }, smaller: { key: '-' }, fit: { key: '0' },
    pen: { key: 'p' }, pencil: { key: 'g' }, marker: { key: 'h' }, eraser: { key: 'e' },
  };
  // in a field these are about the text in it
  const TEXT = new Set(['undo', 'redo', 'copy', 'next', 'prev']);

  const inField = () => {
    const el = document.activeElement;
    return !!el && (el.matches('textarea, input:not([type=range]):not([type=file])') || el.isContentEditable);
  };
  const press = (sel) => {
    const b = document.querySelector(sel);
    if (!b || b.disabled) return false;
    b.click();
    return true;
  };

  /** One command of the menus. False: not something for Folio just now. */
  function run(name) {
    if (!window.folio || (TEXT.has(name) && inField())) return false;
    if (name === 'copy' || name === 'cite') return !$('picked').hidden && press(`#picked [data-act="${name}"]`);
    if (name === 'addFolder') return window.folio.pickFolder(), true;
    if (name === 'addFiles') return window.folio.pickFiles(), true;
    if (BUTTONS[name]) return press('#' + BUTTONS[name]);
    if (!KEYS[name]) return false;
    window.dispatchEvent(new KeyboardEvent('keydown', { ...KEYS[name], bubbles: true, cancelable: true }));
    return true;
  }

  /**
   * Books opened from Finder: the page asks for files, and the app answers with those instead of showing a panel.
   * `name`: there is just this one, so it is opened to read once it stands on the shelf.
   */
  function take(name) {
    const { folio } = window;
    const input = $('file-input');
    if (name) {
      const taken = () =>
        setTimeout(async () => {
          await folio.imports;
          const same = folio.metas.filter((m) => m.fileName === name).sort((a, b) => b.addedAt - a.addedAt)[0];
          if (same) folio.openBookById(same.id);
        });
      input.addEventListener('change', taken, { once: true });
      setTimeout(() => input.removeEventListener('change', taken), 5000);
    }
    folio.pickFiles();
  }

  /** Before the app closes: what was just written is kept, and goes to the server if that is quick. */
  async function rest() {
    const { folio } = window;
    if (!folio || !folio.reader) return;
    folio.saveNow();
    await new Promise((r) => setTimeout(r, 200));
    if (folio.sync) await Promise.race([folio.sync.now(false), new Promise((r) => setTimeout(r, 2000))]);
  }

  // ------------------------------------------------------------------ two fingers on the trackpad
  // Other browsers send a pinch as a wheel with Ctrl, and that is what Folio listens to; WebKit has gestures of its own.
  let scale = 1;
  window.addEventListener('gesturestart', (e) => ((scale = e.scale || 1), e.preventDefault()), { capture: true, passive: false });
  window.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    const by = e.scale / scale;
    if (!(by > 0) || e.target !== $('stage')) return;
    scale = e.scale;
    e.target.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 * Math.log(by), ctrlKey: true, clientX: e.clientX, clientY: e.clientY, bubbles: true, cancelable: true }));
  }, { capture: true, passive: false });

  // ------------------------------------------------------------------ what the menus have to know
  let told = '';
  let timer = 0;
  function tell() {
    timer = 0;
    const { folio } = window;
    const reading = document.body.dataset.mode === 'reading';
    const lit = (id) => $(id)?.getAttribute('aria-pressed') === 'true';
    const off = Object.keys(BUTTONS).filter((k) => {
      const b = $(BUTTONS[k]);
      return !b || b.disabled || (b.hidden && (k === 'zotero' || k === 'nas'));
    });
    const on = Object.keys(BUTTONS).filter((k) => lit(BUTTONS[k]));
    const tool = document.body.dataset.tool;
    if (tool) on.push(tool === 'yellow' ? 'marker' : tool);
    if ($('picked') && !$('picked').hidden) on.push('picked');
    const state = { mode: document.body.dataset.mode || '', title: (reading && folio.reader?.meta?.title) || '', on, off };
    const now = JSON.stringify(state);
    if (now === told) return;
    told = now;
    say(state);
  }
  const soon = () => (timer ||= setTimeout(tell, 40));

  window.folioMac = { run, take, rest };
  // (the first frame is drawn once the library stands there)
  const wait = setInterval(() => {
    if (!(window.folio && window.folio.clock > 0)) return;
    clearInterval(wait);
    new MutationObserver(soon).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled', 'hidden', 'data-mode', 'data-tool'] });
    tell();
  }, 100);
})();

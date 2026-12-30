// @ts-nocheck
/**
 * The panels around the viewport: which are open, how big they are, and the ways to change that.
 *
 * Every panel can be closed with its ×, brought back from the tool rail or the menus, and
 * resized by dragging the edge it shares with its neighbour. The layout is remembered in this
 * browser.
 */

type Region = 'left' | 'right' | 'dock';
interface Panel { id: string; title: string; region: Region; icon: string; key?: string; }

export const PANELS: Panel[] = [
  { id: 'outliner', title: 'Outliner', region: 'left', key: 'Ctrl 1', icon: '<path d="M3 3h10M6 6.5h7M6 10h7M3 13.5h10M3 3v7"/>' },
  { id: 'runtime', title: 'Runtime', region: 'left', icon: '<path d="M2 11a6 6 0 0 1 12 0M8 11l3-4"/><circle cx="8" cy="11" r="1"/>' },
  { id: 'inspector', title: 'Inspector', region: 'right', key: 'Ctrl 2', icon: '<path d="M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6"/><circle cx="10" cy="4.5" r="1.7"/><circle cx="6" cy="11.5" r="1.7"/>' },
  { id: 'scene', title: 'Scene', region: 'right', icon: '<path d="M2 14V6l6-4 6 4v8M6 14V9h4v5"/>' },
  { id: 'console', title: 'Chat', region: 'dock', key: 'Ctrl J', icon: '<path d="M2 3h12v8H7l-3 2.5V11H2z"/>' },
  { id: 'timeline', title: 'Activity timeline', region: 'dock', icon: '<path d="M2 4h6M5 8h7M3 12h5M13.5 2v12"/>' },
  { id: 'output', title: 'Output', region: 'dock', icon: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>' },
  { id: 'memory', title: 'Memory', region: 'dock', icon: '<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>' },
  { id: 'agents', title: 'Agents', region: 'dock', icon: '<circle cx="8" cy="4" r="2"/><path d="M8 6v5M5 8h6M8 11l-2.5 3.5M8 11l2.5 3.5"/>' },
  { id: 'store', title: 'Store', region: 'dock', icon: '<path d="M3 6h10l-.8 8H3.8zM5.5 6a2.5 2.5 0 0 1 5 0"/>' },
];
const TABS = ['console', 'output', 'memory', 'agents', 'store'], SIDES = ['inspector', 'scene'];
const KEY = 'ws:layout';

export interface Sizes { left: number; right: number; dock: number | null; timeline: number; runtime: number | null; }
export interface Layout { closed: string[]; hidden: Region[]; tab: string; side: string; sizes: Sizes; }
export const DEFAULT_SIZES: Sizes = { left: 208, right: 264, dock: null, timeline: 0.48, runtime: null };
const RAIL = 36, NARROW = 900, MIN_VIEW = { width: 320, height: 160 };
const LIMITS = { left: [160, 560], right: [210, 640], dock: [110, 2000], runtime: [60, 900] };
const clamp = (v: number, low: number, high: number) => Math.min(Math.max(low, high), Math.max(low, v));

/** What fits: panels give way before the viewport disappears. Pure, so that it can be tested. */
export function fit(sizes: Sizes, view: { width: number; height: number }, open: { left: boolean; right: boolean }): { left: number; right: number; dockMax: number } {
  let left = open.left ? clamp(sizes.left, ...LIMITS.left) : 0, right = open.right ? clamp(sizes.right, ...LIMITS.right) : 0;
  const over = left + right - Math.max(0, view.width - RAIL - MIN_VIEW.width);
  if (over > 0) {
    const give = { left: Math.max(0, left - LIMITS.left[0]), right: Math.max(0, right - LIMITS.right[0]) }, sum = give.left + give.right || 1;
    left -= Math.min(give.left, (over * give.left) / sum); right -= Math.min(give.right, (over * give.right) / sum);
  }
  return { left: Math.round(left), right: Math.round(right), dockMax: Math.max(LIMITS.dock[0], view.height - MIN_VIEW.height) };
}

/** A layout read back from storage, whatever is in there. */
export function readLayout(text: string | null): Layout {
  let raw: any = {};
  try { raw = JSON.parse(text ?? '{}') ?? {}; } catch { /* start fresh */ }
  const size = (k: keyof Sizes, low: number, high: number) => (Number.isFinite(raw.sizes?.[k]) ? clamp(raw.sizes[k], low, high) : DEFAULT_SIZES[k]);
  const closed = Array.isArray(raw.closed) ? raw.closed.filter((id: string) => PANELS.some((p) => p.id === id)) : [];
  return {
    closed, hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((r: string) => ['left', 'right', 'dock'].includes(r)) : [],
    tab: TABS.includes(raw.tab) ? raw.tab : 'console', side: SIDES.includes(raw.side) ? raw.side : 'inspector',
    sizes: { left: size('left', ...LIMITS.left), right: size('right', ...LIMITS.right), dock: size('dock', ...LIMITS.dock), timeline: size('timeline', 0.15, 0.85), runtime: size('runtime', ...LIMITS.runtime) } as Sizes,
  };
}

export function createPanels(hooks: { tabShown: (tab: string) => void }) {
  const $ = (q: string) => document.querySelector<HTMLElement>(q)!;
  const body = document.body, center = $('.ws-center'), dock = $('#ws-dock'), runtime = $('.ws-runtime');
  const splitLeft = $('.ws-split-left'), splitRight = $('.ws-split-right');
  let layout = readLayout(load()), shownTab = '';
  function load() { try { return localStorage.getItem(KEY); } catch { return null; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(layout)); } catch { /* private mode: lasts until the page closes */ } }

  const isOpen = (id: string) => !layout.closed.includes(id);
  const region = (id: string) => PANELS.find((p) => p.id === id)!.region;
  const anyOpen = (r: Region) => PANELS.some((p) => p.region === r && isOpen(p.id));
  /** In a narrow window the side panels lie over the viewport, one at a time, and only when asked for. */
  let peek: Region | null = null;
  const overlaid = (r: Region) => r !== 'dock' && innerWidth <= NARROW;
  const regionShown = (r: Region) => anyOpen(r) && (overlaid(r) ? peek === r : !layout.hidden.includes(r));
  /** The console and the timeline share a tab. */
  const tabOpen = (tab: string) => isOpen(tab) || (tab === 'console' && isOpen('timeline'));
  function showing(id: string): boolean {
    if (!isOpen(id) || !regionShown(region(id))) return false;
    if (region(id) === 'dock') return layout.tab === (id === 'timeline' ? 'console' : id);
    return region(id) === 'left' || layout.side === id;
  }

  function show(id: string) {
    layout.closed = layout.closed.filter((c) => c !== id);
    if (overlaid(region(id))) peek = region(id);
    else layout.hidden = layout.hidden.filter((r) => r !== region(id));
    if (region(id) === 'dock') layout.tab = id === 'timeline' ? 'console' : id;
    if (region(id) === 'right') layout.side = id;
    render(); save();
  }
  function close(id: string) {
    if (!isOpen(id)) return;
    layout.closed.push(id);
    if (!tabOpen(layout.tab)) layout.tab = next(TABS, layout.tab, tabOpen);
    if (!isOpen(layout.side)) layout.side = next(SIDES, layout.side, isOpen);
    render(); save();
  }
  function next(list: string[], from: string, open: (id: string) => boolean): string {
    const at = list.indexOf(from);
    return list.slice(at + 1).find(open) ?? list.slice(0, at).reverse().find(open) ?? from;
  }
  function setRegion(r: Region, on: boolean) {
    if (overlaid(r)) peek = on ? r : null;
    else {
      layout.hidden = layout.hidden.filter((h) => h !== r);
      if (!on) layout.hidden.push(r);
    }
    // Asked back with nothing left in it: bring its first panel.
    if (on && !anyOpen(r)) return show(PANELS.find((p) => p.region === r)!.id);
    render(); save();
  }
  /** Follow a selection, without opening what was closed. */
  function follow(id: string) { if (isOpen(id)) { layout.side = id; render(); save(); } }
  /** From the rail: what is in front goes away, anything else comes to the front. */
  function toggle(id: string) {
    if (!showing(id)) show(id);
    else if (id === 'outliner' || id === 'runtime' || id === 'timeline') close(id);
    else setRegion(region(id), false);
  }

  function render() {
    const left = regionShown('left'), right = regionShown('right'), bottom = regionShown('dock');
    body.classList.toggle('left-hidden', !left);
    body.classList.toggle('right-hidden', !right);
    dock.style.display = bottom ? '' : 'none';
    const size = fit(layout.sizes, { width: innerWidth, height: center.clientHeight || innerHeight }, { left, right });
    body.style.setProperty('--ws-left-w', `${size.left || layout.sizes.left}px`);
    body.style.setProperty('--ws-right-w', `${size.right || layout.sizes.right}px`);
    const wide = layout.tab === 'agents' || layout.tab === 'store';
    dock.style.height = `${Math.min(layout.sizes.dock ?? (wide ? 318 : 236), size.dockMax)}px`;

    const outliner = isOpen('outliner'), rt = isOpen('runtime');
    $('#ws-outliner').hidden = !outliner;
    runtime.hidden = !rt;
    runtime.classList.toggle('fill', !outliner);
    runtime.style.height = outliner && layout.sizes.runtime ? `min(${layout.sizes.runtime}px, 80%)` : '';

    const chat = isOpen('console'), time = isOpen('timeline');
    splitLeft.hidden = !chat; splitRight.hidden = !time;
    splitLeft.style.flex = chat && time ? `${1 - layout.sizes.timeline} 1 0` : '1 1 0';
    splitRight.style.flex = chat && time ? `${layout.sizes.timeline} 1 0` : '1 1 0';
    splitEdge.hidden = !(chat && time);

    for (const t of document.querySelectorAll<HTMLElement>('#ws-dock-tabs .ws-tab')) {
      const id = t.dataset.tab!;
      t.hidden = !tabOpen(id); t.classList.toggle('on', id === layout.tab); t.setAttribute('aria-selected', String(id === layout.tab));
    }
    for (const p of document.querySelectorAll<HTMLElement>('.ws-dock-body .ws-pane')) p.classList.toggle('on', p.dataset.pane === layout.tab);
    for (const t of document.querySelectorAll<HTMLElement>('#ws-insp-tabs .ws-tab')) { t.hidden = !isOpen(t.dataset.itab!); t.classList.toggle('on', t.dataset.itab === layout.side); }
    for (const p of document.querySelectorAll<HTMLElement>('.ws-insp-pane')) p.classList.toggle('on', p.dataset.ipane === layout.side);
    for (const b of document.querySelectorAll<HTMLElement>('[data-panel]')) { const on = showing(b.dataset.panel!); b.classList.toggle('open', on); b.setAttribute('aria-pressed', String(on)); }
    if (bottom && shownTab !== layout.tab) { shownTab = layout.tab; hooks.tabShown(shownTab); }
    if (!bottom) shownTab = '';
  }

  // ── Edges ────────────────────────────────────────────────────────────────
  /** A border that can be dragged, moved with the arrow keys, and double-clicked back to normal. */
  function edge(host: HTMLElement, cls: string, label: string, axis: 'x' | 'y', o: { get: () => number; set: (v: number) => void; reset: () => void; sign: number; closeBelow?: number; close?: () => void }) {
    const el = document.createElement('div');
    el.className = `ws-edge ${cls} ${axis}`;
    el.tabIndex = 0;
    el.setAttribute('role', 'separator');
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-orientation', axis === 'x' ? 'vertical' : 'horizontal');
    el.title = 'Drag to resize, double-click to reset';
    host.append(el);
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const from = axis === 'x' ? e.clientX : e.clientY, start = o.get(), before = JSON.stringify(layout);
      let wanted = start, moved = false;
      el.classList.add('dragging'); body.classList.add('ws-resizing', `ws-resizing-${axis}`);
      const move = (ev: PointerEvent) => {
        const by = ((axis === 'x' ? ev.clientX : ev.clientY) - from) * o.sign;
        if (!moved && Math.abs(by) < 2) return;
        moved = true; wanted = start + by;
        // Pulled in all the way: it closes on release, and looks like it will.
        el.classList.toggle('closing', Boolean(o.close) && wanted < (o.closeBelow ?? 0));
        o.set(wanted); render();
      };
      const done = () => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', done); el.removeEventListener('pointercancel', done);
        el.classList.remove('dragging', 'closing'); body.classList.remove('ws-resizing', `ws-resizing-${axis}`);
        if (!moved) return;
        if (o.close && wanted < (o.closeBelow ?? 0)) { layout = JSON.parse(before); o.close(); } // comes back at the size it had
        else save();
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', done); el.addEventListener('pointercancel', done);
    });
    el.addEventListener('dblclick', () => { o.reset(); render(); save(); });
    el.addEventListener('keydown', (e) => {
      const way = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (!way || (axis === 'x') !== /Left|Right/.test(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      o.set(o.get() + way * o.sign * (e.shiftKey ? 48 : 12)); render(); save();
    });
    return el;
  }
  const s = () => layout.sizes;
  const setSize = (k: 'left' | 'right' | 'dock' | 'runtime', v: number) => { s()[k] = Math.round(clamp(v, ...LIMITS[k])); };
  edge(body, 'at-left', 'Resize the left panels', 'x', { sign: 1, get: () => $('.ws-left').offsetWidth, set: (v) => setSize('left', v), reset: () => { s().left = DEFAULT_SIZES.left; }, closeBelow: 90, close: () => setRegion('left', false) });
  edge(body, 'at-right', 'Resize the right panels', 'x', { sign: -1, get: () => $('.ws-right').offsetWidth, set: (v) => setSize('right', v), reset: () => { s().right = DEFAULT_SIZES.right; }, closeBelow: 110, close: () => setRegion('right', false) });
  edge(dock, 'at-top', 'Resize the bottom panels', 'y', { sign: -1, get: () => dock.offsetHeight, set: (v) => setSize('dock', Math.min(v, center.clientHeight - MIN_VIEW.height)), reset: () => { s().dock = null; }, closeBelow: 60, close: () => setRegion('dock', false) });
  edge(runtime, 'at-top', 'Resize the runtime panel', 'y', { sign: -1, get: () => runtime.offsetHeight, set: (v) => setSize('runtime', v), reset: () => { s().runtime = null; }, closeBelow: 30, close: () => close('runtime') });
  const splitEdge = edge(splitRight, 'at-start', 'Resize the timeline', 'x', {
    sign: -1, get: () => splitRight.offsetWidth, reset: () => { s().timeline = DEFAULT_SIZES.timeline; },
    set: (v) => { s().timeline = clamp(v / Math.max(1, splitRight.parentElement!.offsetWidth), 0.15, 0.85); },
    closeBelow: 70, close: () => close('timeline'),
  });

  // ── Closing and the rail ─────────────────────────────────────────────────
  const CROSS = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2 2 8"/></svg>';
  function closer(title: string, run: () => void) {
    const b = document.createElement('button');
    b.className = 'ws-close'; b.type = 'button'; b.innerHTML = CROSS; b.title = `Close ${title}`; b.setAttribute('aria-label', `Close ${title}`);
    b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
    return b;
  }
  $('#ws-outliner .ws-dock-head').append(closer('Outliner', () => close('outliner')));
  $('.ws-runtime-head').append(closer('Runtime', () => close('runtime')));
  $('.ws-split-right .ws-dock-head').append(closer('Activity timeline', () => close('timeline')));
  $('#ws-dock-tabs .ws-tabbar-right').append(closer('the bottom panels', () => setRegion('dock', false)));
  const sideEnd = document.createElement('div'); sideEnd.className = 'ws-tabbar-right';
  sideEnd.append(closer('the right panels', () => setRegion('right', false))); $('#ws-insp-tabs').append(sideEnd);
  for (const tab of document.querySelectorAll<HTMLElement>('#ws-dock-tabs .ws-tab, #ws-insp-tabs .ws-tab')) {
    const id = (tab.dataset.tab ?? tab.dataset.itab)!, title = PANELS.find((p) => p.id === id)!.title;
    // A button cannot hold a button, so this one is drawn by a span. The keyboard way is Delete.
    const x = document.createElement('span');
    x.className = 'ws-tab-x'; x.innerHTML = CROSS; x.title = `Close ${title}`;
    // Closing the console tab takes the timeline in it along.
    const shut = () => { if (id === 'console') { layout.closed = [...new Set([...layout.closed, 'timeline'])]; if (!isOpen('console')) { layout.tab = next(TABS, 'console', tabOpen); render(); save(); } } close(id); };
    x.addEventListener('click', (e) => { e.stopPropagation(); shut(); });
    tab.append(x);
    tab.addEventListener('click', () => show(id === 'console' && !isOpen('console') ? 'timeline' : id));
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); shut(); } });
    tab.addEventListener('keydown', (e) => { if (e.key === 'Delete') shut(); });
  }
  const rail = $('#ws-rail-panels');
  for (const p of PANELS) {
    const b = document.createElement('button');
    b.className = 'ws-icon-btn'; b.dataset.panel = p.id; b.setAttribute('aria-label', p.title); b.title = p.key ? `${p.title} (${p.key})` : p.title;
    b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${p.icon}</svg>`;
    b.addEventListener('click', () => toggle(p.id));
    rail.append(b);
  }
  addEventListener('resize', render);

  return {
    render, show, follow, close, toggle, showing,
    toggleRegion: (r: Region) => setRegion(r, !regionShown(r)),
    setRegion,
    tab: () => layout.tab,
    has: (id: string) => PANELS.some((p) => p.id === id),
    reset() { layout = readLayout(null); render(); save(); },
    /** Sizes in pixels, for the command line. */
    resize(id: string, v: number) {
      const r = id === 'left' || id === 'right' || id === 'dock' ? id : region(id);
      if (id === 'timeline') s().timeline = clamp(v / Math.max(1, splitRight.parentElement!.offsetWidth), 0.15, 0.85);
      else setSize(id === 'runtime' ? 'runtime' : r, v);
      render(); save();
    },
    state: () => ({ showing: PANELS.filter((p) => showing(p.id)).map((p) => p.id), closed: PANELS.filter((p) => !isOpen(p.id)).map((p) => p.id), left: $('.ws-left').offsetWidth, right: $('.ws-right').offsetWidth, dock: dock.offsetHeight }),
  };
}

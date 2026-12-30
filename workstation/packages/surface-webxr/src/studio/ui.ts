/** The pieces the agent editor's pages are made of. */
import type { Path } from './doc.js';

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, any>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value; // only ever our own icons
    else if (key === 'data') Object.assign(el.dataset, value);
    else if (key in el && key !== 'list' && !key.includes('-')) (el as any)[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  const add = (c: Child): void => { if (Array.isArray(c)) c.forEach(add); else if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c)); };
  children.forEach(add);
  return el;
}

const PATHS: Record<string, string> = {
  profile: '<circle cx="8" cy="5.2" r="2.7"/><path d="M2.8 14c.5-2.9 2.5-4.4 5.2-4.4s4.7 1.5 5.2 4.4"/>',
  personality: '<path d="M2 4.5h12M2 11.5h12"/><circle cx="6" cy="4.5" r="1.7"/><circle cx="10.5" cy="11.5" r="1.7"/>',
  story: '<path d="M3 2.5h7.5a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2zM5.7 5.7h4.2M5.7 8.3h4.2"/>',
  brain: '<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 1.8V4M9.5 1.8V4M6.5 12v2.2M9.5 12v2.2M1.8 6.5H4M1.8 9.5H4M12 6.5h2.2M12 9.5h2.2"/>',
  own: '<path d="M13.5 8A5.5 5.5 0 1 1 11 3.4M13.5 2v3h-3M8 5v3.2l2 1.3"/>',
  body: '<circle cx="8" cy="3.4" r="1.7"/><path d="M8 5.1v5M4 7h8M8 10.1l-2.5 4M8 10.1l2.5 4"/>',
  files: '<path d="M4 1.8h5l3.2 3.2v9.2H4zM9 1.8V5h3.2"/>',
  close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  grip: '<g fill="currentColor" stroke="none"><circle cx="6" cy="4" r="1"/><circle cx="10" cy="4" r="1"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="10" cy="12" r="1"/></g>',
  undo: '<path d="M3 6.5h7a3.2 3.2 0 0 1 0 6.5H7M3 6.5 5.8 3.7M3 6.5l2.8 2.8"/>',
  redo: '<path d="M13 6.5H6A3.2 3.2 0 0 0 6 13h3M13 6.5l-2.8-2.8M13 6.5l-2.8 2.8"/>',
  search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 14 14"/>',
  history: '<path d="M2.5 8A5.5 5.5 0 1 0 5 3.4M2.5 2v3h3M8 5v3.2l2 1.3"/>',
  wrap: '<path d="M2 4h12M2 8h9.5a2 2 0 0 1 0 4H8M8 12l1.8-1.8M8 12l1.8 1.8M2 12h3"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.3"/><path d="M3.8 10.5H3.3a.8.8 0 0 1-.8-.8V3.3c0-.4.4-.8.8-.8h6.4c.4 0 .8.4.8.8v.5"/>',
  download: '<path d="M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10"/>',
  upload: '<path d="M8 10.7v-8M4.8 5.7 8 2.5l3.2 3.2M3 13.5h10"/>',
  trash: '<path d="M2.5 4.2h11M6 4V2.5h4V4M4 4.2l.6 9.3h6.8l.6-9.3"/>',
  warn: '<path d="M8 2.2 14.5 13.5h-13zM8 6.5v3.2M8 11.4v.3"/>',
  chevron: '<path d="M4.5 6.3 8 9.8l3.5-3.5"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5"/>',
};
export const icon = (name: string): HTMLSpanElement => h('span', { class: 'st-ico', 'aria-hidden': 'true', html: `<svg viewBox="0 0 16 16">${PATHS[name] ?? ''}</svg>` });

export function button(label: string, onClick: () => void, o: { icon?: string; kind?: 'primary' | 'quiet' | 'danger'; title?: string; disabled?: boolean } = {}): HTMLButtonElement {
  return h('button', { type: 'button', class: `st-btn ${o.kind ?? ''}`, title: o.title, disabled: o.disabled, onclick: onClick }, o.icon && icon(o.icon), label);
}
export function iconButton(name: string, label: string, onClick: () => void): HTMLButtonElement {
  return h('button', { type: 'button', class: 'st-icon-btn', title: label, 'aria-label': label, onclick: onClick }, icon(name));
}

export function section(title: string, about: Child, ...children: Child[]): HTMLElement {
  return h('section', { class: 'st-sec' }, h('header', {}, h('h2', {}, title), about && h('p', {}, about)), ...children);
}

let ids = 0;
/** One setting: its name and what it does on the left, the control on the right (or below, when wide). */
export function row(label: string, about: Child, control: HTMLElement, o: { file?: string; at?: Path; wide?: boolean; tag?: Child } = {}): HTMLElement {
  const id = `st-${++ids}`, target = control.matches('input,select,textarea,button') ? control : control.querySelector<HTMLElement>('input,select,textarea,button');
  if (target && !target.id) target.id = id;
  const help = about ? h('div', { class: 'st-help', id: `${id}-help` }, about) : null;
  if (help) target?.setAttribute('aria-describedby', help.id);
  return h('div', { class: `st-row${o.wide ? ' wide' : ''}`, data: o.at ? { file: o.file, at: JSON.stringify(o.at) } : {} },
    h('div', { class: 'st-row-text' }, h('label', { for: target?.id }, label), o.tag, help),
    h('div', { class: 'st-row-control' }, control, h('div', { class: 'st-err', role: 'alert' })));
}

export function textInput(value: string, onInput: (v: string) => void, o: { placeholder?: string; max?: number; disabled?: boolean; options?: string[]; mono?: boolean } = {}): HTMLElement {
  const listId = o.options?.length ? `st-list-${++ids}` : undefined;
  const input = h('input', { type: 'text', class: `st-input${o.mono ? ' mono' : ''}`, value, placeholder: o.placeholder, maxLength: o.max ?? 400, disabled: o.disabled, autocomplete: 'off', oninput: () => onInput(input.value) });
  if (!listId) return input;
  input.setAttribute('list', listId);
  return h('div', {}, input, h('datalist', { id: listId }, o.options!.map((v) => h('option', { value: v }))));
}

/** Text that grows with what is in it. */
export function textArea(value: string, onInput: (v: string) => void, o: { rows?: number; placeholder?: string; count?: { max: number; over: string } } = {}): HTMLElement {
  const area = h('textarea', { class: 'st-input st-area', value, rows: o.rows ?? 3, placeholder: o.placeholder, oninput: () => { onInput(area.value); fit(); tell(); } });
  const note = o.count ? h('div', { class: 'st-count' }) : null;
  const tell = () => {
    if (!note) return;
    const n = area.value.trim().length, over = n > o.count!.max;
    note.textContent = over ? `${n.toLocaleString()} characters. ${o.count!.over}` : `${n.toLocaleString()} of ${o.count!.max.toLocaleString()} characters`;
    note.classList.toggle('over', over);
  };
  const fit = () => grow(area);
  queueMicrotask(tell);
  requestAnimationFrame(fit);
  return note ? h('div', {}, area, note) : area;
}
export function grow(area: HTMLTextAreaElement): void {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
}

export function toggle(on: boolean, onChange: (on: boolean) => void, label: string, disabled = false): HTMLButtonElement {
  const el = h('button', { type: 'button', class: 'st-toggle', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled, onclick: () => {
    const next = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(next));
    onChange(next);
  } }, h('i'));
  return el;
}

export function select(value: string, options: Array<{ value: string; label: string; disabled?: boolean }>, onChange: (v: string) => void): HTMLElement {
  const el = h('select', { onchange: () => onChange(el.value) }, options.map((o) => h('option', { value: o.value, disabled: o.disabled }, o.label)));
  el.value = value;
  return h('div', { class: 'st-select' }, el, icon('chevron'));
}

export function segmented(value: string, options: Array<{ value: string; label: string; dot?: boolean }>, onChange: (v: string) => void, label: string): HTMLElement {
  const host = h('div', { class: 'st-seg', role: 'tablist', 'aria-label': label });
  for (const o of options) host.append(h('button', { type: 'button', role: 'tab', 'aria-selected': String(o.value === value), onclick: () => onChange(o.value) }, o.dot && h('i', { class: 'st-dot', title: 'In use now' }), o.label));
  host.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    const all = [...host.querySelectorAll('button')], next = all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length];
    next.focus(); e.preventDefault();
  });
  return host;
}

export interface SliderOptions {
  min: number; max: number; step: number; low?: string; high?: string;
  /** What to show for a value, and how a typed number becomes one. */
  show?: (v: number) => string; read?: (typed: number) => number; unit?: string;
  /** Where the agent has got to by itself. */
  live?: number | null;
}
export function slider(value: number, onInput: (v: number) => void, o: SliderOptions): HTMLElement & { set: (v: number) => void } {
  const show = o.show ?? ((v: number) => String(v)), read = o.read ?? ((v: number) => v);
  const at = (v: number) => `${((Math.min(o.max, Math.max(o.min, v)) - o.min) / (o.max - o.min)) * 100}%`;
  const range = h('input', { type: 'range', min: o.min, max: o.max, step: o.step });
  const number = h('input', { type: 'text', inputMode: 'decimal', class: 'st-num', 'aria-label': 'Exact value' });
  const paint = (v: number) => { range.value = String(v); range.style.setProperty('--at', at(v)); if (document.activeElement !== number) number.value = show(v); };
  // Attributes go in before the value, or the browser rounds it to the default range.
  paint(value);
  range.addEventListener('input', () => { const v = Number(range.value); paint(v); onInput(v); });
  const take = () => {
    const typed = parseFloat(number.value.replace(',', '.'));
    if (Number.isFinite(typed)) { const v = Math.min(o.max, Math.max(o.min, read(typed))); if (v !== Number(range.value)) { paint(v); onInput(v); } }
    number.value = show(Number(range.value));
  };
  number.addEventListener('blur', take);
  number.addEventListener('keydown', (e) => { if (e.key === 'Enter') { take(); number.select(); } });
  number.addEventListener('focus', () => number.select());
  const track = h('div', { class: 'st-track' }, range, o.live != null && h('i', { class: 'st-live', style: `left:calc(7px + (100% - 14px) * ${parseFloat(at(o.live)) / 100})`, title: `Now ${show(o.live)}` }));
  const el = h('div', { class: 'st-slider' }, track, h('div', { class: 'st-num-box' }, number, o.unit && h('span', {}, o.unit)),
    (o.low || o.high) && h('div', { class: 'st-ends' }, h('span', {}, o.low), h('span', {}, o.high)));
  return Object.assign(el, { set: paint });
}

export function numberInput(value: number | undefined, onInput: (v: number) => void, o: { min: number; max: number; unit?: string; placeholder?: string; whole?: boolean }): HTMLElement {
  const input = h('input', { type: 'text', inputMode: 'numeric', class: 'st-num', value: value == null ? '' : String(value), placeholder: o.placeholder });
  const take = () => {
    const typed = parseFloat(input.value.replace(/[\s,](?=\d{3})/g, '').replace(',', '.'));
    if (!Number.isFinite(typed)) { input.value = value == null ? '' : String(value); return; }
    const next = Math.min(o.max, Math.max(o.min, o.whole === false ? typed : Math.round(typed)));
    input.value = String(next);
    if (next !== value) { value = next; onInput(next); }
  };
  input.addEventListener('change', take);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { take(); input.select(); }
    const by = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (by) { e.preventDefault(); input.value = String((parseFloat(input.value) || 0) + by * (e.shiftKey ? 10 : 1)); take(); }
  });
  return h('div', { class: 'st-num-box' }, input, o.unit && h('span', {}, o.unit));
}

/** Lines of text: Enter adds one, Backspace in an empty one removes it, Alt with an arrow moves it. */
export function listEditor(items: string[], onChange: (items: string[]) => void, o: { add: string; placeholder?: string; label: string; used?: number }): HTMLElement {
  const host = h('div', { class: 'st-list', role: 'list', 'aria-label': o.label });
  let lines = [...items];
  const tell = () => onChange(lines.map((l) => l.trim()).filter(Boolean));
  const focus = (i: number, end = true) => { const a = host.querySelectorAll('textarea')[i]; if (a) { a.focus(); const p = end ? a.value.length : 0; a.setSelectionRange(p, p); } };
  const move = (from: number, to: number) => { if (to < 0 || to >= lines.length || from === to) return; lines.splice(to, 0, lines.splice(from, 1)[0]); draw(); tell(); };
  let dragging = -1;
  function line(text: string, i: number): HTMLElement {
    const area = h('textarea', { class: 'st-line', rows: 1, value: text, placeholder: o.placeholder, 'aria-label': `${o.label}, line ${i + 1}`, oninput: () => {
      if (area.value.includes('\n')) { // pasted: one line each
        const [first, ...rest] = area.value.split(/\r?\n/).map((l) => l.replace(/^\s*[-•*]\s+/, '').trim()).filter(Boolean);
        lines.splice(i, 1, first ?? '', ...rest); draw(); focus(i + rest.length);
      } else { lines[i] = area.value; grow(area); }
      tell();
    }, onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault(); lines.splice(i + 1, 0, ''); draw(); focus(i + 1); }
      else if (e.key === 'Backspace' && !area.value) { e.preventDefault(); lines.splice(i, 1); draw(); tell(); if (lines.length) focus(Math.max(0, i - 1)); }
      else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); focus(Math.max(0, i - 1)); }
      else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); focus(Math.min(lines.length - 1, i + 1)); }
    } });
    requestAnimationFrame(() => grow(area));
    const el = h('div', { class: `st-item${o.used != null && i >= o.used ? ' unused' : ''}`, role: 'listitem', data: { index: String(i) } },
      h('span', { class: 'st-grip', draggable: true, title: 'Drag to move, or Alt with the arrow keys', ondragstart: (e: DragEvent) => { dragging = i; e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', ''); el.classList.add('dragging'); }, ondragend: () => { dragging = -1; draw(); } }, icon('grip')),
      area, iconButton('close', 'Remove this line', () => { lines.splice(i, 1); draw(); tell(); }));
    el.addEventListener('dragover', (e) => { if (dragging < 0) return; e.preventDefault(); el.classList.toggle('drop', dragging !== i); });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => { if (dragging < 0) return; e.preventDefault(); const from = dragging; dragging = -1; move(from, i); });
    return el;
  }
  function draw() {
    host.replaceChildren(...lines.map(line), h('button', { type: 'button', class: 'st-add', onclick: () => { lines.push(''); draw(); focus(lines.length - 1); } }, icon('plus'), o.add));
  }
  draw();
  return host;
}

/** A question in the middle of the editor. Resolves with the button's value, or null when dismissed. */
export function ask(host: HTMLElement, title: string, text: Child, buttons: Array<{ label: string; value: string; kind?: 'primary' | 'danger' | 'quiet' }>): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.activeElement as HTMLElement | null;
    const done = (value: string | null) => { veil.remove(); back?.focus?.(); resolve(value); };
    const box = h('div', { class: 'st-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title }, h('h3', {}, title), h('div', { class: 'st-dialog-text' }, text),
      h('div', { class: 'st-dialog-foot' }, buttons.map((b) => button(b.label, () => done(b.value), { kind: b.kind }))));
    const veil = h('div', { class: 'st-veil', onpointerdown: (e: Event) => { if (e.target === veil) done(null); } }, box);
    veil.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
      if (e.key !== 'Tab') return;
      const all = [...box.querySelectorAll('button')], i = all.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    });
    host.append(veil);
    (box.querySelector<HTMLElement>('.st-btn.primary') ?? box.querySelector('button'))?.focus();
  });
}

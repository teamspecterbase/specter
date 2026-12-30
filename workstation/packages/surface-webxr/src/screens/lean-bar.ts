import type { ScreenInfo } from './link.js';

/** The strip above a screen someone has stepped up to. */
export class LeanBar {
  private root = document.createElement('div');
  private title = document.createElement('span');
  private address = document.createElement('input');
  private page: HTMLButtonElement[];
  private info: ScreenInfo | null = null;

  constructor(private on: { go: (url: string) => void; step: (step: string) => void; close: () => void; back: () => void }) {
    const button = (label: string, path: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
      b.addEventListener('click', () => { b.blur(); run(); });
      return b;
    };
    this.root.className = 'ws-lean';
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', 'This screen');
    this.root.hidden = true;
    this.title.className = 'ws-lean-title';
    this.address.className = 'ws-lean-address';
    this.address.spellcheck = false;
    this.address.setAttribute('aria-label', 'Address');
    this.address.addEventListener('focus', () => this.address.select());
    this.address.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && this.address.value.trim()) { on.go(this.address.value.trim()); this.address.blur(); }
      if (e.key === 'Escape') { this.address.value = this.info?.url ?? ''; this.address.blur(); }
    });
    this.page = [button('Back', 'M9.5 3.5 5 8l4.5 4.5', () => on.step('back')), button('Forward', 'M6.5 3.5 11 8l-4.5 4.5', () => on.step('forward')), button('Reload', 'M13 8a5 5 0 1 1-1.5-3.5M13 2v3h-3', () => on.step('reload'))];
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'ws-lean-done';
    done.innerHTML = 'Step back <kbd>Esc</kbd>';
    done.addEventListener('click', () => on.back());
    this.root.append(...this.page, this.title, this.address, button('Close this screen', 'M4 4l8 8M12 4l-8 8', () => on.close()), done);
    (document.querySelector('.viewport-container') ?? document.body).append(this.root);
    for (const kind of ['pointerdown', 'pointerup', 'mousedown', 'dblclick', 'wheel']) this.root.addEventListener(kind, (e) => e.stopPropagation());
  }

  sync(info: ScreenInfo | null): void {
    this.info = info;
    this.root.hidden = !info;
    if (!info) return;
    const page = info.kind === 'page';
    for (const b of this.page) b.hidden = !page;
    this.address.hidden = !page;
    this.title.hidden = page;
    this.title.textContent = info.title;
    this.root.classList.toggle('loading', Boolean(info.loading));
    if (document.activeElement !== this.address) this.address.value = info.url || info.source;
  }
}

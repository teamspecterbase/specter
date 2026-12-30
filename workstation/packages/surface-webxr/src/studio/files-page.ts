/** Every file of the agent as text: a tree on the left, the code on the right, and all its versions. */
import { CodeEditor } from './code-editor.js';
import { type FileDoc, changedLines } from './doc.js';
import type { Studio } from './index.js';
import { BODY, CHARACTER } from './schema.js';
import { ask, button, h, icon, iconButton } from './ui.js';

interface Version { id: string; at: number; size: number }

export class FilesPage {
  readonly el: HTMLElement;
  private tree = h('nav', { class: 'st-tree', 'aria-label': 'Files' });
  private title = h('div', { class: 'st-file-title' });
  private bar = h('div', { class: 'st-file-tools' });
  private notice = h('div', { class: 'st-file-notice', hidden: true });
  private host = h('div', { class: 'st-code' });
  private foot = h('div', { class: 'st-file-foot' });
  private where = h('span', {}, '');
  private state = h('button', { type: 'button', class: 'st-link', onclick: () => { const t = this.trouble(); if (t?.line) this.code?.goto(t.line); } });
  private code: CodeEditor | null = null;
  private shown: string | null = null;
  private comparing = false;
  private wrapOn = true;
  private menu: HTMLElement | null = null;
  current = 'character';

  constructor(private s: Studio) {
    try { this.wrapOn = localStorage.getItem('ws:studio-wrap') !== 'off'; } catch { /* private window */ }
    this.foot.append(this.state, h('span', { class: 'st-grow' }), this.where);
    this.el = h('div', { class: 'st-files' }, this.tree, h('div', { class: 'st-file' }, h('div', { class: 'st-file-head' }, this.title, this.bar), this.notice, this.host, this.foot));
    document.addEventListener('pointerdown', this.outside);
  }
  private outside = (e: Event) => { if (this.menu && !this.menu.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.st-history-btn')) this.closeMenu(); };
  closeMenu(): boolean { const open = Boolean(this.menu); this.menu?.remove(); this.menu = null; return open; }

  get doc(): FileDoc | undefined { return this.s.file(this.current); }

  async open(id = this.current, line?: number): Promise<void> {
    if (!this.s.file(id)) id = this.s.file('character') ? 'character' : 'body';
    this.current = id;
    this.closeMenu();
    this.drawTree();
    const doc = this.doc!;
    if (!doc.loaded) {
      this.unmount();
      this.title.replaceChildren(h('b', {}, doc.info.label));
      this.host.replaceChildren(h('div', { class: 'st-empty' }, 'Opening…'));
      try { await this.s.load(id); } catch (e: any) { if (this.current === id) this.host.replaceChildren(h('div', { class: 'st-empty' }, e.message)); return; }
      if (this.current !== id) return;
    }
    if (this.shown !== id || this.comparing || !this.code) this.mount();
    else this.sync();
    if (line) this.code?.goto(line);
  }

  private mount(): void {
    const doc = this.doc!;
    this.unmount();
    this.shown = doc.info.id;
    this.code = new CodeEditor({
      parent: this.host, text: doc.text, language: doc.info.language, editable: doc.info.editable, wrap: this.wrapOn,
      schema: doc.info.id === 'character' ? CHARACTER : doc.info.id === 'body' ? BODY : null,
      onChange: (text) => this.s.edit(doc, () => { doc.text = text; }),
      onSave: () => void this.s.save(),
      onCursor: (line, column) => { this.where.textContent = `Line ${line}, column ${column}`; },
    });
    this.drawHead();
    this.marks();
  }
  private unmount(): void {
    this.code?.destroy();
    this.code = null; this.shown = null; this.comparing = false;
    this.notice.hidden = true;
    this.host.replaceChildren();
  }

  /** The text changed somewhere else: a form, a save, or the agent itself. */
  sync(): void {
    if (this.comparing || !this.code || !this.doc) return;
    this.code.setText(this.doc.text);
    this.marks();
    this.drawTree();
    this.drawHead();
  }

  trouble() { const d = this.doc; return d ? d.syntax() ?? d.trouble : null; }
  marks(): void {
    const doc = this.doc;
    if (!doc || !this.code || this.comparing) return;
    const wrong = this.trouble(), line = wrong ? wrong.line ?? (wrong.at ? doc.lineOf(wrong.at) : 1) : 0;
    const odd = wrong ? [] : doc.notes.map((message) => {
      const name = /"([^"]+)"/.exec(message)?.[1], at = name ? doc.text.split('\n').findIndex((l) => l.includes(name)) : -1;
      return { line: at + 1 || 1, message, severity: 'warning' as const };
    });
    this.code.mark(wrong ? [{ line, message: wrong.message, severity: 'error' }] : odd);
    if (wrong) wrong.line = line;
    this.state.className = `st-link st-check ${wrong ? 'bad' : odd.length ? 'odd' : 'ok'}`;
    this.state.replaceChildren(icon(wrong || odd.length ? 'warn' : doc.info.editable ? 'check' : 'lock'),
      wrong ? `Line ${line}: ${wrong.message}` : odd.length ? odd[0].message : !doc.info.editable ? 'Only to read: the agent writes this one from its memory' : doc.info.language === 'yaml' ? 'No problems' : 'Plain text, anything goes');
  }

  private drawTree(): void {
    const groups = new Map<string, FileDoc[]>();
    for (const f of this.s.files.values()) groups.set(f.info.group, [...(groups.get(f.info.group) ?? []), f]);
    const keep = this.tree.scrollTop;
    this.tree.replaceChildren(...[...groups].map(([name, files]) => h('div', { class: 'st-tree-group' }, h('span', { class: 'ws-lbl' }, name), files.map((f) =>
      h('button', { type: 'button', class: `st-tree-file${f.info.id === this.current ? ' on' : ''}`, 'aria-current': f.info.id === this.current ? 'true' : undefined, title: f.info.about, onclick: () => void this.open(f.info.id) },
        icon(f.info.editable ? 'files' : 'lock'), h('span', {}, f.info.label), f.dirty ? h('i', { class: 'st-dot', title: 'Not saved yet' }) : f.info.edited && h('small', {}, 'edited'))))));
    if (this.s.offline) this.tree.append(h('div', { class: 'st-tree-note' }, 'Character and memory show up here once the agent’s service runs.'));
    this.tree.scrollTop = keep;
  }

  private drawHead(): void {
    const doc = this.doc!, can = doc.info.editable;
    this.title.replaceChildren(h('b', {}, doc.info.label), h('span', { title: doc.info.about }, doc.info.about));
    const wrap = iconButton('wrap', this.wrapOn ? 'Do not wrap long lines' : 'Wrap long lines', () => { this.wrapOn = !this.wrapOn; try { localStorage.setItem('ws:studio-wrap', this.wrapOn ? 'on' : 'off'); } catch { /* private window */ } this.code?.wrap(this.wrapOn); this.drawHead(); });
    wrap.classList.toggle('on', this.wrapOn);
    const versions = button('Versions', () => void this.showVersions(versions), { icon: 'history', kind: 'quiet' });
    versions.classList.add('st-history-btn');
    this.bar.replaceChildren(...[
      can && iconButton('undo', 'Undo (Ctrl Z)', () => this.code?.undo()), can && iconButton('redo', 'Redo (Ctrl Y)', () => this.code?.redo()),
      iconButton('search', 'Find and replace (Ctrl F)', () => this.code?.find()), wrap,
      iconButton('copy', 'Copy everything', () => { void navigator.clipboard.writeText(doc.text).then(() => this.s.say('Copied.'), () => this.s.say('The browser did not allow copying.', true)); }),
      iconButton('download', 'Save a copy', () => download(`${this.s.slug}-${doc.info.id.split('/').at(-1)!.replace(/\.md$/, '')}${{ yaml: '.yaml', markdown: '.md', json: '.json' }[doc.info.language]}`, doc.text)),
      can && versions,
    ].filter(Boolean) as Node[]);
  }

  // ── Versions ──────────────────────────────────────────────────────────────
  private async showVersions(anchor: HTMLElement): Promise<void> {
    if (this.closeMenu()) return;
    const doc = this.doc!, menu = this.menu = h('div', { class: 'st-menu', role: 'menu' }, h('div', { class: 'st-menu-note' }, 'Looking…'));
    anchor.parentElement!.append(menu);
    let versions: Version[] = [];
    try { versions = (await this.s.ask('history', { file: doc.info.id })).versions; } catch (e: any) { menu.replaceChildren(h('div', { class: 'st-menu-note' }, e.message)); return; }
    if (this.menu !== menu) return;
    const item = (label: string, sub: string, run: () => void) => h('button', { type: 'button', role: 'menuitem', onclick: () => { this.closeMenu(); run(); } }, h('b', {}, label), h('span', {}, sub));
    menu.replaceChildren(...[
      doc.dirty && item('Since the last save', 'See what you changed', () => this.compare(doc.saved, doc.text, 'What you changed since the last save.', null)),
      ...versions.map((v) => item(when(v.at), `${(v.size / 1024).toFixed(1)} KB`, () => void this.fromPast(v))),
      doc.info.hasOriginal && item('The original', doc.info.edited ? 'As it came with the app' : 'You have not changed it', () => void this.fromOriginal()),
      !versions.length && !doc.info.hasOriginal && !doc.dirty && h('div', { class: 'st-menu-note' }, 'Every time you save, the version before it is kept here.'),
    ].filter(Boolean) as Node[]);
    menu.querySelector('button')?.focus();
  }
  private async fromPast(v: Version): Promise<void> {
    const doc = this.doc!;
    try { const { text } = await this.s.ask('past', { file: doc.info.id, which: v.id }); this.compare(doc.text, text, `The version before the save of ${when(v.at).replace(/^[TY]/, (c) => c.toLowerCase())}.`, () => this.put(doc, text)); }
    catch (e: any) { this.s.say(e.message, true); }
  }
  private async fromOriginal(): Promise<void> {
    const doc = this.doc!;
    try {
      const { text } = await this.s.ask('original', { file: doc.info.id });
      this.compare(doc.text, text, 'The original.', doc.info.edited ? async () => {
        const sure = await ask(this.s.root, 'Go back to the original?', 'Your version stays in Versions, so you can get it back.', [{ label: 'Go back', value: 'yes', kind: 'primary' }, { label: 'Cancel', value: 'no', kind: 'quiet' }]);
        if (sure === 'yes') { await this.s.reset(doc); this.mount(); this.drawTree(); }
      } : doc.dirty ? () => this.put(doc, text) : null);
    } catch (e: any) { this.s.say(e.message, true); }
  }
  private put(doc: FileDoc, text: string): void {
    this.s.edit(doc, () => { doc.text = text; });
    this.mount();
    this.s.say('It is back in the editor. Save to keep it.');
  }

  /** Show `text` with what sets it apart from `base`. */
  compare(base: string, text: string, about: string, put: (() => void | Promise<void>) | null, extra: Node[] = []): void {
    const doc = this.doc!, n = changedLines(base, text);
    this.unmount();
    this.comparing = true;
    this.notice.hidden = false;
    this.notice.replaceChildren(h('span', {}, `${about} `, n ? h('em', {}, `${n} ${n === 1 ? 'line' : 'lines'} different: green comes in, red goes.`) : h('em', {}, 'Nothing is different.')), h('span', { class: 'st-grow' }),
      ...(extra.length ? extra : [put && n ? button('Put this back', () => void put(), { kind: 'primary' }) : '', button('Close', () => this.mount(), { kind: 'quiet' })]));
    this.code = new CodeEditor({ parent: this.host, text, compare: base, language: doc.info.language, editable: false, wrap: this.wrapOn, onSave: () => void this.s.save() });
    this.bar.replaceChildren();
  }
  back(): boolean { if (this.closeMenu()) return true; if (this.comparing) { this.mount(); return true; } return false; }
  destroy(): void { this.unmount(); this.closeMenu(); document.removeEventListener('pointerdown', this.outside); }
}

export function when(at: number): string {
  const d = new Date(at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return days === 0 ? `Today, ${time}` : days === 1 ? `Yesterday, ${time}` : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(days > 300 ? { year: 'numeric' } : {}) })}, ${time}`;
}
export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

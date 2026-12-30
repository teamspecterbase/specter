/**
 * The agent editor: everything that makes an agent who it is, on one surface.
 *
 * Its body file belongs to the workstation, its character and memory to its own service; both come
 * through `/api/shells/:slug/files`. Forms and code edit the same text, nothing counts until it is
 * saved, and every save keeps the version before it.
 */
import type * as THREE from 'three';
import { FileDoc, type FileInfo, type Path, type Trouble, changedLines, samePath } from './doc.js';
import { FilesPage, download } from './files-page.js';
import { PAGES, type PageId, listOf, pageOf, renderPage } from './pages.js';
import { Portrait } from './portrait.js';
import { ask as question, button, h, icon, iconButton } from './ui.js';

export interface StudioDeps {
  avatar: any;
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  notify: (text: string) => void;
  openSettings: () => void;
  /** Bring another agent into the scene. */
  select: (slug: string) => void;
  /** The list of agents changed: one was added, renamed or removed. */
  listChanged: () => void;
  shells: () => Array<{ slug: string; name: string; binding: string }>;
}
interface AgentState {
  name: string; brain: 'api' | 'local' | 'private'; provider: string; model: string; takesTemperature: boolean;
  traits: Record<string, number>; patterns: Record<string, string>; topics: string[]; restart: string[]; container: boolean;
}
interface Info {
  files: FileInfo[]; body: any; models: Array<{ path: string; name: string; own: boolean; size: number }>; behaviors: string[];
  shipped: boolean; mind: 'entity' | 'openai'; state: AgentState | null; offline: string;
}
const RESTART: Record<string, string> = { presence: 'where it can be reached', automations: 'routines', tools: 'tools', mcp_servers: 'tool servers', firecrawl: 'web reading', continuity: 'memory storage' };
const PROVIDERS: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google', openrouter: 'OpenRouter', xai: 'xAI', groq: 'Groq', together: 'Together', fireworks: 'Fireworks', mistral: 'Mistral', custom: 'your own endpoint', local: 'Ollama on this computer', remote_gateway: 'your private GPU' };

let open: Studio | null = null;
export const studio = (): Studio | null => open;
export async function openStudio(deps: StudioDeps, slug: string, page: PageId = 'profile', file?: string): Promise<void> {
  if (open) {
    if (open.slug === slug) { open.show(page, file); return; }
    if (!(await open.close())) return;
  }
  open = new Studio(deps, slug, page, file);
}

export class Studio {
  readonly root: HTMLElement;
  readonly files = new Map<string, FileDoc>();
  info: Info | null = null;
  brainTab = 'all';
  localModels: string[] = [];
  private page: PageId;
  private filesPage: FilesPage;
  private portrait: Portrait;
  private nav = h('nav', { class: 'st-nav', 'aria-label': 'Parts of the agent' });
  private main = h('main', { class: 'st-main' });
  private bar = h('div', { class: 'st-bar', role: 'status' });
  private nameEl = h('b', {});
  private sub = h('span', {});
  private brainChip = h('button', { type: 'button', class: 'st-brain-chip', title: 'The brain it thinks with', onclick: () => this.show('brain') });
  private portraitSlot = h('div', { class: 'st-nav-portrait' });
  private saving = false;
  private looking = false;
  private closed = false;
  private checks = new Map<string, ReturnType<typeof setTimeout>>();
  private steps: Array<{ file: FileDoc; text: string }> = [];
  private lastEdit = { file: '', at: 0 };
  private retry: ReturnType<typeof setInterval> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private voiceHome: { parent: Node; next: Node | null } | null = null;
  private returnTo = document.activeElement as HTMLElement | null;

  constructor(private deps: StudioDeps, public slug: string, page: PageId, file?: string) {
    this.page = page;
    this.filesPage = new FilesPage(this);
    if (file) this.filesPage.current = file;
    this.portrait = new Portrait({ renderer: deps.renderer, scene: deps.scene, group: () => deps.avatar.getGroup(), head: (out) => deps.avatar.getHeadPosition(out) });
    const back = h('button', { type: 'button', class: 'st-back', title: 'Back to the scene (Esc)', onclick: () => void this.close() }, icon('close'));
    this.root = h('div', { class: 'studio', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Agent editor', tabIndex: -1 },
      h('header', { class: 'st-top' }, h('div', { class: 'st-who' }, this.nameEl, this.sub), this.brainChip, back),
      h('div', { class: 'st-body' }, h('aside', { class: 'st-side' }, this.portraitSlot, this.nav), this.main), this.bar);
    // The scene listens for keys on the document. While this is open they are ours.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) this.root.addEventListener(type, (e) => { this.keys(e as KeyboardEvent); e.stopPropagation(); });
    for (const type of ['keydown', 'keyup'] as const) addEventListener(type, this.stray, true);
    document.body.append(this.root);
    document.body.classList.add('studio-open');
    addEventListener('beforeunload', this.leaving);
    document.addEventListener('brain-changed', this.refreshSoon);
    document.addEventListener('ws:entity', this.refreshSoon);
    this.portraitSlot.append(this.portrait.face);
    this.portrait.start();
    this.drawNav();
    this.main.replaceChildren(h('div', { class: 'st-empty' }, 'Opening…'));
    this.root.focus();
    void this.start();
  }

  // ── Talking to the workstation ────────────────────────────────────────────
  async ask(op: string, body: Record<string, unknown> = {}): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try { res = await fetch(`/api/shells/${encodeURIComponent(this.slug)}/files`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, ...body }) }); }
      catch { throw new Error('The workstation is not answering. Is it still running?'); }
      const answer = await res.json().catch(() => ({}));
      if (res.ok) return answer;
      const message = String(answer.error ?? `That did not work (${res.status}).`);
      // Right after a change to the body the page connects anew, which takes a moment.
      if (attempt < 4 && /not connected yet/i.test(message)) { await new Promise((r) => setTimeout(r, 500)); continue; }
      throw Object.assign(new Error(message), { at: answer.at ?? null, line: answer.line ?? null, code: answer.code ?? null });
    }
  }

  private async start(): Promise<void> {
    try {
      await this.list();
      // Another agent was just brought into the scene, and its connection takes a moment.
      for (let i = 0; i < 16 && !this.closed && /not connected yet/i.test(this.offline); i++) { await new Promise((r) => setTimeout(r, 400)); await this.list(); }
      if (this.closed) return;
      await Promise.all(['body', 'character'].filter((id) => this.files.has(id)).map((id) => this.load(id)));
    } catch (e: any) {
      this.main.replaceChildren(h('div', { class: 'st-empty' }, h('p', {}, e.message), button('Try again', () => void this.start())));
      return;
    }
    if (this.closed) return;
    this.render();
    if (this.state?.brain === 'local') this.ask('models').then((r) => { this.localModels = r.models ?? []; }, () => { });
  }

  private async list(): Promise<void> {
    const info: Info = await this.ask('list');
    this.info = info;
    const ids = new Set(info.files.map((f) => f.id));
    for (const f of info.files) { const doc = this.files.get(f.id); if (doc) doc.info = f; else this.files.set(f.id, new FileDoc(f)); }
    for (const [id, doc] of this.files) if (!ids.has(id) && !doc.dirty) this.files.delete(id);
    const sorted = info.files.map((f) => [f.id, this.files.get(f.id)!] as const), rest = [...this.files].filter(([id]) => !ids.has(id));
    this.files.clear();
    for (const [id, doc] of [...sorted, ...rest]) this.files.set(id, doc);
    if (info.offline && !this.retry) this.retry = setInterval(() => void this.refresh(), 5000);
    if (!info.offline && this.retry) { clearInterval(this.retry); this.retry = null; }
  }

  async load(id: string): Promise<void> {
    const doc = this.files.get(id);
    if (!doc) throw new Error('That file is not there any more.');
    const { text, version } = await this.ask('read', { file: id });
    if (!doc.dirty) doc.load(text, version);
  }

  private refreshSoon = (): void => { setTimeout(() => void this.refresh(), 300); };
  /** Look again at what is in effect, without disturbing what is being edited. */
  async refresh(): Promise<void> {
    if (this.closed || this.saving || this.looking) return;
    this.looking = true;
    const was = JSON.stringify([this.info?.state, this.info?.offline]);
    try {
      await this.list();
      if (this.files.has('character') && !this.files.get('character')!.loaded) await this.load('character');
    } catch { return; } finally { this.looking = false; }
    if (this.closed || JSON.stringify([this.info?.state, this.info?.offline]) === was) return;
    // Do not pull the page away under someone's cursor.
    if (this.main.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement!.tagName) || this.page === 'files') { this.drawNav(); this.drawTop(); if (this.page === 'files') this.filesPage.sync(); }
    else this.render();
  }

  // ── What is known ─────────────────────────────────────────────────────────
  file(id: string): FileDoc | undefined { return this.files.get(id); }
  get state(): AgentState | null { return this.info?.state ?? null; }
  get mind(): 'entity' | 'openai' { return this.info?.mind ?? 'entity'; }
  get offline(): string { return this.mind === 'entity' ? this.info?.offline ?? '' : ''; }
  get shipped(): boolean { return this.info?.shipped ?? true; }
  get height(): number { return this.portrait.tall; }
  /** Names of the bodies that share this mind. */
  get shared(): string[] { return this.deps.shells().filter((s) => s.binding === 'entity').map((s) => s.name); }
  get dirty(): FileDoc[] { return [...this.files.values()].filter((f) => f.dirty); }
  brainModel(): string { return this.state?.model ?? ''; }
  brainProvider(): string { return PROVIDERS[this.state?.provider ?? ''] ?? this.state?.provider ?? ''; }
  brainWhere(): string {
    if (this.offline) return 'The agent’s service is not running.';
    return this.state ? `${{ api: 'Through the API of', local: 'With', private: 'On' }[this.state.brain]} ${this.brainProvider()}` : '';
  }
  currentModel(): string {
    const f = this.file('body')!, named = String(f.get(['model']) ?? 'default'), own = this.info!.models.filter((m) => m.own);
    if (f.get(['usePrivateModel']) === false || !own.length) return named;
    return own.some((m) => m.path === named) ? named : (own.find((m) => /\.glb$/i.test(m.path)) ?? own[0]).path;
  }
  chooseModel(path: string): void {
    const f = this.file('body')!;
    this.edit(f, () => {
      f.set(['model'], path);
      f.set(['usePrivateModel'], path.startsWith('models/private/') || !this.info!.models.some((m) => m.own) ? undefined : false);
    });
    this.render();
    this.say('Save to see it in the scene.');
  }

  // ── Editing ───────────────────────────────────────────────────────────────
  /** Every change to a file goes through here. */
  edit(file: FileDoc, change: () => void): void {
    const before = file.text, now = performance.now();
    change();
    if (file.text === before) return;
    const fromCode = this.page === 'files';
    if (!fromCode && (this.lastEdit.file !== file.info.id || now - this.lastEdit.at > 700)) { this.steps.push({ file, text: before }); if (this.steps.length > 200) this.steps.shift(); }
    this.lastEdit = { file: file.info.id, at: now };
    file.trouble = null;
    this.mark();
    this.drawBar();
    this.drawNav();
    if (fromCode) this.filesPage.marks();
    if (['character', 'body'].includes(file.info.id)) {
      clearTimeout(this.checks.get(file.info.id));
      this.checks.set(file.info.id, setTimeout(() => void this.check(file), 450));
    }
  }
  undo(): void {
    const step = this.steps.pop();
    if (!step) return;
    step.file.text = step.text;
    step.file.trouble = null;
    this.lastEdit.at = 0;
    this.render();
    this.preview();
  }
  renamed(): void { this.drawTop(); }

  /** Ask what would be wrong with it, while it is still being written. */
  private async check(file: FileDoc): Promise<void> {
    if (this.closed || !file.dirty || file.syntax()) return;
    const text = file.text;
    try { const { notes } = await this.ask('check', { file: file.info.id, text }); if (file.text !== text) return; file.trouble = null; file.notes = notes ?? []; }
    catch (e: any) { if (file.text !== text || (!e.at && !e.line)) return; file.trouble = { message: e.message, at: e.at, line: e.line }; }
    this.mark();
    this.drawBar();
    if (this.page === 'files') this.filesPage.marks();
  }
  /** Put what is wrong next to the setting it is about. */
  private mark(): void {
    for (const el of this.main.querySelectorAll<HTMLElement>('[data-at]')) {
      const wrong = this.file(el.dataset.file ?? '')?.trouble, at: Path = JSON.parse(el.dataset.at!);
      const mine = Boolean(wrong?.at && (samePath(wrong.at, at) || (el.querySelector('.st-list') && wrong.at.length > at.length && samePath(wrong.at.slice(0, at.length), at))));
      el.classList.toggle('bad', mine);
      const note = el.querySelector('.st-err');
      if (note) note.textContent = mine ? wrong!.message : '';
    }
  }
  private lead(file: FileDoc, wrong: Trouble): void {
    const page = wrong.at && this.page !== 'files' ? pageOf(file.info.id, wrong.at) : 'files';
    if (page === 'brain' && wrong.at?.[1] === 'by_brain') this.brainTab = String(wrong.at[2]);
    this.show(page, file.info.id, wrong.line ?? (wrong.at ? file.lineOf(wrong.at) : undefined));
    this.mark();
    const el = this.main.querySelector<HTMLElement>('.bad');
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.querySelector<HTMLElement>('input,textarea,select')?.focus({ preventScroll: true });
    if (page !== 'files' && !el) this.show('files', file.info.id, wrong.at ? file.lineOf(wrong.at) : 1);
  }

  async save(): Promise<boolean> {
    if (this.saving) return false;
    (document.activeElement as HTMLElement)?.matches?.('.st-num') && (document.activeElement as HTMLElement).blur(); // a typed number counts too
    // The body last: a new body can make the page connect anew.
    const files = this.dirty.sort((a, b) => Number(a.info.id === 'body') - Number(b.info.id === 'body'));
    if (!files.length) { this.say('Everything is saved.'); return true; }
    this.saving = true;
    this.drawBar();
    let later = false, named = false;
    const done: string[] = [];
    try {
      for (const file of files) {
        const syntax = file.syntax();
        if (syntax) { this.lead(file, syntax); this.say(`${file.info.label}, line ${syntax.line}: ${syntax.message}.`, true); return false; }
        const text = file.text;
        try {
          const answer = await this.ask('write', { file: file.info.id, text, version: file.version });
          named ||= answer.changed === 'session';
          file.saved = text;
          file.version = answer.version;
          file.notes = answer.notes ?? [];
          file.trouble = null;
          later ||= Boolean(answer.later);
          done.push(file.info.label);
        } catch (e: any) {
          if (e.code === 'conflict') { await this.conflict(file); return false; }
          if (e.at || e.line) { file.trouble = { message: e.message, at: e.at, line: e.line }; this.lead(file, file.trouble); }
          this.say(e.message, true);
          return false;
        }
      }
    } finally {
      this.saving = false;
      if (named) this.deps.listChanged();
      this.drawBar();
      this.drawNav();
    }
    await this.list().catch(() => { });
    const restart = this.state?.restart ?? [];
    this.say(later ? 'Saved. It takes this on as soon as it has finished what it is doing.' : restart.length ? `Saved. For ${listOf(restart.map((r) => RESTART[r] ?? r))} it needs a restart.` : done.includes('Character') || done.includes('Body') ? 'Saved. This is how it is from now on.' : 'Saved.');
    if (this.page === 'files') this.filesPage.sync();
    else if (!this.main.contains(document.activeElement)) this.render();
    else { this.drawTop(); this.drawNav(); }
    return true;
  }

  /** Someone else, often the agent itself, wrote the same file in the meantime. */
  private async conflict(file: FileDoc): Promise<void> {
    const { text, version } = await this.ask('read', { file: file.info.id });
    const finish = () => { this.show('files', file.info.id); this.drawBar(); };
    this.page = 'files';
    this.filesPage.current = file.info.id;
    this.main.replaceChildren(this.filesPage.el);
    this.drawNav();
    this.filesPage.compare(text, file.text, `${file.info.label} was changed while you were editing it. This is yours against what is there now.`, null, [
      button('Keep mine', () => { file.version = version; file.saved = text; finish(); void this.save(); }, { kind: 'primary' }),
      button('Take what is there', () => { file.load(text, version); finish(); }, {}),
    ]);
  }

  async reset(file: FileDoc): Promise<void> {
    try {
      const answer = await this.ask('reset', { file: file.info.id });
      file.load(answer.text, answer.version);
      if (answer.changed === 'session') this.deps.listChanged();
      await this.list();
      this.say('Back to the original.');
    } catch (e: any) { this.say(e.message, true); }
    this.drawTop(); this.drawNav(); this.drawBar();
  }
  discard(): void {
    for (const f of this.dirty) { f.text = f.saved; f.trouble = null; }
    this.steps = [];
    this.render();
    this.preview();
  }
  async forgetGrowth(): Promise<void> {
    const sure = await question(this.root, 'Go back to how it was written?', 'Traits, reactions and interests return to what is in the Character file. What it lived through stays in its memory.', [{ label: 'Go back', value: 'yes', kind: 'primary' }, { label: 'Cancel', value: 'no', kind: 'quiet' }]);
    if (sure !== 'yes') return;
    try { const { state, later } = await this.ask('forget-growth'); if (this.info) this.info.state = state; this.say(later ? 'It does this as soon as it has finished what it is doing.' : 'It is as it was written.'); } catch (e: any) { this.say(e.message, true); }
    this.render();
  }

  // ── The body ──────────────────────────────────────────────────────────────
  /** Show size and color on the body right away. They are only kept once saved. */
  preview(): void {
    const f = this.file('body'), was = this.info?.body;
    if (!f?.loaded || !was || f.syntax()) return;
    const num = (v: unknown, or: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : or);
    const base = /private\/.*\.fbx$/i.test(was.model) ? 0.01 : 1;
    this.deps.avatar.previewLook?.({ size: (num(f.get(['scale']), 1) * base) / num(was.scale, 1), color: f.get(['look', 'color']) ?? null, roughness: f.get(['look', 'roughness']) ?? null });
  }
  async addModel(file: File): Promise<void> {
    if (!/\.(glb|fbx)$/i.test(file.name)) { this.say('Pick a .glb or .fbx file.', true); return; }
    this.say(`Adding ${file.name}…`, false, true);
    try {
      const res = await fetch(`/api/shells/${encodeURIComponent(this.slug)}/models?name=${encodeURIComponent(file.name)}`, { method: 'PUT', body: file });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error ?? 'The file could not be added.');
      await this.list();
      this.chooseModel(answer.path);
      this.say(`${answer.name} is added. Save to put it on.`);
    } catch (e: any) { this.say(e.message, true); }
  }
  /** The voice picker lives in the inspector. While its page is open it stands here. */
  voiceSlot(): HTMLElement {
    const picker = document.getElementById('ws-voice');
    if (picker && !this.voiceHome) this.voiceHome = { parent: picker.parentNode!, next: picker.nextSibling };
    return h('div', { class: 'st-voice' }, picker);
  }
  private returnVoice(): void {
    const picker = document.getElementById('ws-voice');
    if (picker && this.voiceHome) this.voiceHome.parent.insertBefore(picker, this.voiceHome.next);
    this.voiceHome = null;
  }

  // ── The agent as a whole ──────────────────────────────────────────────────
  async duplicate(): Promise<void> {
    if (this.dirty.length && !(await this.save())) return;
    const input = h('input', { type: 'text', class: 'st-input', value: `${this.displayName()} 2`, maxLength: 80, 'aria-label': 'Name of the copy' });
    setTimeout(() => { input.focus(); input.select(); }, 0);
    const answer = await question(this.root, 'Duplicate', h('div', {}, h('p', {}, this.mind === 'entity' ? 'The copy gets the same body, look and voice, and shares this mind and its memory.' : 'The copy gets the same body, voice and instructions.'), input), [{ label: 'Duplicate', value: 'yes', kind: 'primary' }, { label: 'Cancel', value: 'no', kind: 'quiet' }]);
    if (answer !== 'yes' || !input.value.trim()) return;
    try {
      const res = await fetch('/api/shells', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: input.value.trim(), from: this.slug }) });
      const made = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(made.error ?? 'It could not be duplicated.');
      this.deps.listChanged();
      this.say(`${made.name} is in your agents.`);
    } catch (e: any) { this.say(e.message, true); }
  }
  async exportFiles(): Promise<void> {
    for (const id of ['character', 'body']) {
      const f = this.file(id);
      if (f?.loaded) { download(`${this.slug}-${id}.yaml`, f.text); await new Promise((r) => setTimeout(r, 250)); }
    }
  }
  async remove(): Promise<void> {
    const name = this.displayName();
    const sure = await question(this.root, `Remove ${name}?`, 'Its body and conversations leave the app and move to the folder workstation/.runtime/removed, so nothing is lost. The mind behind it stays.', [{ label: 'Remove', value: 'yes', kind: 'danger' }, { label: 'Cancel', value: 'no', kind: 'quiet' }]);
    if (sure !== 'yes') return;
    try {
      const res = await fetch(`/api/shells/${encodeURIComponent(this.slug)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'It could not be removed.');
    } catch (e: any) { this.say(e.message, true); return; }
    this.discard();
    const other = this.deps.shells().find((s) => s.slug !== this.slug);
    if (other) this.deps.select(other.slug);
    this.deps.listChanged();
    this.deps.notify(`${name} is removed.`);
    void this.close();
  }
  openBrainSettings(): void { this.deps.openSettings(); }

  // ── Drawing ───────────────────────────────────────────────────────────────
  private displayName(): string { return String(this.file('body')?.get(['name']) || this.info?.body?.name || this.slug); }
  show(page: PageId, file?: string, line?: number): void {
    this.page = page;
    if (file && page === 'files') this.filesPage.current = file;
    this.render(line);
    this.main.scrollTop = 0;
  }
  render(line?: number): void {
    if (this.closed) return;
    this.drawTop(); this.drawNav(); this.drawBar();
    if (!this.info) return;
    const keep = this.main.scrollTop, same = this.main.dataset.page === this.page;
    if (this.page !== 'body') this.returnVoice();
    this.main.dataset.page = this.page;
    if (this.page === 'files') {
      if (this.filesPage.el.parentNode !== this.main) this.main.replaceChildren(this.filesPage.el);
      void this.filesPage.open(undefined, line);
      return;
    }
    const about = PAGES.find((p) => p.id === this.page)!, wrong = ['character', 'body'].map((id) => this.file(id)).find((f) => f?.loaded && f.syntax());
    const needsMind = about.mind && !this.file('character')?.loaded;
    let content: Node[];
    if (wrong) content = [this.brokenNote(wrong)];
    else if (needsMind) content = [this.mind === 'entity' ? this.offlineNote() : h('div', { class: 'st-empty' }, h('p', {}, 'This agent is a body with a bare model behind it, so it has no character to edit.'), button('Open its instructions', () => this.show('body')))];
    else content = renderPage(this, this.page);
    const page = h('div', { class: 'st-page' }, h('header', { class: 'st-page-head' }, h('h1', {}, about.label), h('p', {}, about.about)), content);
    if (this.page === 'body') this.main.replaceChildren(h('div', { class: 'st-split' }, page, h('div', { class: 'st-stage' }, this.portrait.full, h('span', {}, 'Live. Drag to turn.'))));
    else this.main.replaceChildren(page);
    if (same) this.main.scrollTop = keep;
    this.mark();
  }
  offlineNote(): HTMLElement {
    return h('div', { class: 'st-empty' }, icon('warn'), h('p', {}, h('b', {}, 'Its mind is not running'), h('br'), 'Character, memory and brain live with the agent’s own service. Start everything with specter and this fills in by itself. The body can be edited now.'),
      this.offline && h('small', {}, this.offline), button('Try again', () => void this.refresh()));
  }
  private brokenNote(file: FileDoc): HTMLElement {
    const t = file.syntax()!;
    return h('div', { class: 'st-empty' }, icon('warn'), h('p', {}, h('b', {}, `${file.info.label} has a mistake on line ${t.line}`), h('br'), `${t.message}. These pages come back once it is fixed.`), button('Show me', () => this.show('files', file.info.id, t.line ?? 1), { kind: 'primary' }));
  }
  sharedNote(): Node[] {
    return this.shared.length > 1 ? [h('p', { class: 'st-note' }, `This is one mind with ${this.shared.length} bodies: ${listOf(this.shared)}. What you change here counts for all of them.`)] : [];
  }
  private drawTop(): void {
    this.nameEl.textContent = this.displayName();
    this.sub.textContent = PAGES.find((p) => p.id === this.page)?.label ?? '';
    const st = this.state;
    this.brainChip.replaceChildren(h('i', { class: `st-dot ${this.offline ? 'warn' : st ? 'on' : ''}` }), this.offline ? 'Mind offline' : st ? h('span', {}, h('b', {}, { api: 'API', local: 'Local model', private: 'Private GPU' }[st.brain]), ` ${st.model || 'no model'}`) : 'Bare model');
  }
  private drawNav(): void {
    const dirty = (id: PageId) => this.dirty.some((f) => id === 'files' ? !['character', 'body'].includes(f.info.id) : f.info.id === 'body' ? id === 'body' || id === 'profile' : false);
    const st = this.state;
    const items = PAGES.map((p) => h('button', { type: 'button', class: p.id === this.page ? 'on' : '', 'aria-current': p.id === this.page ? 'page' : undefined, onclick: () => { this.show(p.id); } }, icon(p.id), h('span', {}, p.label), dirty(p.id) && h('i', { class: 'st-dot', title: 'Not saved yet' })));
    const had = this.nav.contains(document.activeElement);
    this.nav.replaceChildren(...items, ...(st?.restart.length ? [h('div', { class: 'st-restart' }, icon('warn'), h('span', {}, `Changes to ${listOf(st.restart.map((r) => RESTART[r] ?? r))} count after a restart: close the app and run `, h('code', {}, 'specter'), ' again.'))] : []));
    if (had) this.nav.querySelector<HTMLElement>('.on')?.focus();
  }
  private drawBar(): void {
    const files = this.dirty, wrong = files.map((f) => ({ f, t: f.syntax() ?? f.trouble })).find((x) => x.t);
    this.bar.classList.toggle('open', files.length > 0);
    if (!files.length) { this.bar.inert = true; return; }
    this.bar.inert = false;
    const n = files.reduce((sum, f) => sum + changedLines(f.saved, f.text), 0);
    this.bar.replaceChildren(
      h('span', { class: wrong ? 'st-bar-bad' : '' }, wrong ? h('button', { type: 'button', class: 'st-link', onclick: () => this.lead(wrong.f, wrong.t!) }, icon('warn'), wrong.t!.message) : `Not saved: ${listOf(files.map((f) => f.info.label))}${n ? `, ${n} ${n === 1 ? 'line' : 'lines'}` : ''}`),
      h('span', { class: 'st-grow' }),
      ...[this.steps.length > 0 && this.page !== 'files' && iconButton('undo', 'Undo (Ctrl Z)', () => this.undo()),
        button('Discard', () => void this.confirmDiscard(), { kind: 'quiet' }),
        button(this.saving ? 'Saving…' : 'Save', () => void this.save(), { kind: 'primary', disabled: this.saving, title: 'Ctrl S' })].filter(Boolean) as Node[]);
  }
  private async confirmDiscard(): Promise<void> {
    const sure = await question(this.root, 'Discard your changes?', 'Everything goes back to the last save.', [{ label: 'Discard', value: 'yes', kind: 'danger' }, { label: 'Keep editing', value: 'no', kind: 'quiet' }]);
    if (sure === 'yes') this.discard();
  }
  say(text: string, bad = false, stay = false): void {
    this.root.querySelector('.st-toast')?.remove();
    clearTimeout(this.toastTimer!);
    const toast = h('div', { class: `st-toast${bad ? ' bad' : ''}`, role: bad ? 'alert' : 'status' }, icon(bad ? 'warn' : 'check'), h('span', {}, text));
    this.root.append(toast);
    if (!stay) this.toastTimer = setTimeout(() => toast.remove(), bad ? 9000 : 4500);
  }

  /** A button that went away leaves the focus nowhere. Its keys must not end up walking the agent around. */
  private stray = (e: KeyboardEvent): void => {
    const target = e.target as Node;
    if (target !== document.body && target !== document.documentElement || document.querySelector('.modal-backdrop.open')) return;
    e.stopImmediatePropagation();
    this.root.focus();
    this.keys(e);
  };
  private keys(e: KeyboardEvent): void {
    if (e.type !== 'keydown') return;
    const cmd = (e.ctrlKey || e.metaKey) && !e.altKey, key = e.key.toLowerCase(), target = e.target as HTMLElement;
    if (cmd && key === 's') { if (!e.defaultPrevented) void this.save(); e.preventDefault(); return; }
    if (cmd && key === 'z' && !e.shiftKey && this.page !== 'files' && !target.matches('input:not([type=range]),textarea')) { e.preventDefault(); this.undo(); return; }
    if (cmd && ['1', '2', 'j', ','].includes(key)) { e.preventDefault(); if (key === ',') this.openBrainSettings(); return; }
    if (e.key === 'Escape' && !e.defaultPrevented) {
      if (this.page === 'files' && (this.filesPage.back() || target.closest('.cm-editor'))) { if (target.closest('.cm-editor') || !this.root.contains(document.activeElement)) this.root.focus(); return; }
      if (target.matches('input:not([type=range]),textarea')) { target.blur(); this.root.focus(); return; }
      void this.close();
    }
    if (e.key === 'Tab') this.trap(e);
  }
  private trap(e: KeyboardEvent): void {
    if (e.defaultPrevented || (e.target as HTMLElement).closest('.cm-editor')) return;
    const all = [...this.root.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex="0"],.cm-content')].filter((x) => !(x as HTMLButtonElement).disabled && x.offsetParent && !x.closest('[inert]'));
    const first = all[0], last = all.at(-1), on = document.activeElement;
    if (e.shiftKey && (on === first || on === this.root)) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && on === last) { e.preventDefault(); first?.focus(); }
  }
  private leaving = (e: BeforeUnloadEvent): void => { if (this.dirty.length) { e.preventDefault(); e.returnValue = ''; } };

  /** Back to the scene. False when there was something to finish first. */
  async close(): Promise<boolean> {
    if (this.closed) return true;
    if (this.dirty.length) {
      const answer = await question(this.root, 'Save your changes?', `${listOf(this.dirty.map((f) => f.info.label))} ${this.dirty.length > 1 ? 'have' : 'has'} changes that are not saved.`, [{ label: 'Save', value: 'save', kind: 'primary' }, { label: 'Discard', value: 'discard', kind: 'danger' }, { label: 'Keep editing', value: 'stay', kind: 'quiet' }]);
      if (answer === 'save') { if (!(await this.save())) return false; }
      else if (answer === 'discard') this.discard();
      else return false;
    }
    this.closed = true;
    open = null;
    this.returnVoice();
    this.portrait.stop();
    this.filesPage.destroy();
    for (const t of this.checks.values()) clearTimeout(t);
    if (this.retry) clearInterval(this.retry);
    for (const type of ['keydown', 'keyup'] as const) removeEventListener(type, this.stray, true);
    removeEventListener('beforeunload', this.leaving);
    document.removeEventListener('brain-changed', this.refreshSoon);
    document.removeEventListener('ws:entity', this.refreshSoon);
    document.body.classList.remove('studio-open');
    this.root.remove();
    this.returnTo?.focus?.();
    return true;
  }
}

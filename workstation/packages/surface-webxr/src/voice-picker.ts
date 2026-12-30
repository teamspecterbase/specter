/**
 * Choosing the voice an agent speaks with: a dropdown with a search box in the inspector,
 * and the Cartesia key in Settings.
 */
interface Voice { id: string; name: string; detail: string; language?: string; }
interface Chosen { provider: string; voice: string; name: string; }

const PROVIDER_NAMES: Record<string, string> = { cartesia: 'Cartesia', edge: 'free', openai: 'OpenAI', browser: 'browser' };

export function initVoicePicker(options: { notify: (text: string) => void; openSettings: () => void; onChange: () => void }) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = $<HTMLButtonElement>('ws-voice-current'), label = $('ws-voice-name'), pop = $('ws-voice-pop');
  const search = $<HTMLInputElement>('ws-voice-search'), tabs = $('ws-voice-tabs'), list = $('ws-voice-list');
  const keyInput = $<HTMLInputElement>('voice-key'), keySave = $<HTMLButtonElement>('voice-key-save'), keyRemove = $<HTMLButtonElement>('voice-key-remove'), keyFeedback = $('voice-key-feedback');
  let agent = '', chosen: Chosen | null = null, provider = 'cartesia', hasKey = false, request = 0;
  let playing: HTMLAudioElement | null = null;

  async function api(path: string, init?: RequestInit): Promise<any> {
    const res = await fetch(path, { cache: 'no-store', ...init });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The workstation answered with an error (${res.status}).`);
    return body;
  }
  const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function showChosen() {
    label.textContent = chosen ? `${chosen.name} · ${PROVIDER_NAMES[chosen.provider] ?? chosen.provider}` : 'Choose a voice';
    button.title = label.textContent;
  }
  async function setAgent(slug: string) {
    agent = slug;
    if (!slug) return;
    try { const voice = await api(`/api/shells/${encodeURIComponent(slug)}/voice`); if (agent === slug) chosen = voice; } catch { chosen = null; }
    showChosen();
  }

  // ── The list ──────────────────────────────────────────────────────────────
  function note(text: string, action?: { label: string; run: () => void }) {
    const el = document.createElement('div');
    el.className = 'ws-voice-note';
    el.textContent = text;
    if (action) { const b = document.createElement('button'); b.textContent = action.label; b.addEventListener('click', action.run); el.append(' ', b); }
    return el;
  }
  function row(voice: Voice) {
    const el = document.createElement('div');
    const on = chosen?.provider === provider && chosen.voice === voice.id;
    el.className = `ws-voice-item${on ? ' on' : ''}`;
    el.tabIndex = -1;
    el.setAttribute('role', 'option');
    el.setAttribute('aria-selected', String(on));
    const text = document.createElement('div'), name = document.createElement('b'), detail = document.createElement('small');
    name.textContent = voice.name;
    detail.textContent = voice.detail;
    detail.title = voice.detail;
    text.append(name, detail);
    const hear = document.createElement('button');
    hear.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z"/></svg>';
    hear.title = 'Hear this voice';
    hear.setAttribute('aria-label', `Hear ${voice.name}`);
    hear.tabIndex = -1;
    hear.addEventListener('click', (e) => { e.stopPropagation(); void listen(voice); });
    el.append(text, hear);
    el.addEventListener('click', () => void choose(voice));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void choose(voice); }
      if (e.key === ' ') { e.preventDefault(); void listen(voice); }
    });
    return el;
  }
  async function listen(voice: Voice) {
    playing?.pause();
    try {
      const res = await fetch(`/api/voices/preview?provider=${provider}&id=${encodeURIComponent(voice.id)}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'That voice could not be played.');
      const url = URL.createObjectURL(await res.blob());
      const audio = playing = new Audio(url);
      audio.addEventListener('ended', () => URL.revokeObjectURL(url));
      await audio.play();
    } catch (e: any) { if (e?.name !== 'AbortError') options.notify(String(e?.message ?? e)); }
  }
  async function choose(voice: Voice) {
    try {
      chosen = await api(`/api/shells/${encodeURIComponent(agent)}/voice`, send('PUT', { provider, voice: voice.id, name: voice.name, language: voice.language }));
      showChosen();
      open(false);
      button.focus();
      options.onChange();
    } catch (e: any) { options.notify(String(e?.message ?? e)); }
  }
  async function load(after = '') {
    const mine = ++request;
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.provider === provider));
    if (provider === 'cartesia' && !hasKey) {
      list.replaceChildren(note('Cartesia needs an API key.', { label: 'Add it in Settings', run: () => { open(false); options.openSettings(); } }));
      return;
    }
    if (!after) list.replaceChildren(note('Loading voices…'));
    try {
      const { voices, next } = await api(`/api/voices?${new URLSearchParams({ provider, q: search.value.trim(), after })}`);
      if (mine !== request) return;
      const rows = (voices as Voice[]).map(row);
      if (after) { list.querySelector('.ws-voice-note:last-child')?.remove(); list.append(...rows); }
      else list.replaceChildren(...(rows.length ? rows : [note(`No voices match "${search.value.trim()}".`)]));
      if (next) list.append(note('', { label: 'Show more', run: () => void load(next) }));
    } catch (e: any) { if (mine === request) list.replaceChildren(note(String(e?.message ?? e))); }
  }
  function open(on: boolean) {
    pop.hidden = !on;
    button.setAttribute('aria-expanded', String(on));
    if (!on) { playing?.pause(); return; }
    provider = chosen?.provider === 'edge' && !hasKey ? 'edge' : hasKey || chosen?.provider === 'cartesia' ? 'cartesia' : 'edge';
    search.value = '';
    void load();
    search.focus();
    pop.scrollIntoView?.({ block: 'nearest' });
  }
  button.addEventListener('click', () => open(pop.hidden));
  let typing: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => void load(), 250); });
  tabs.addEventListener('click', (e) => {
    const next = (e.target as HTMLElement).closest('button')?.dataset.provider;
    if (next && next !== provider) { provider = next; void load(); }
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); open(false); button.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const rows = [...list.querySelectorAll<HTMLElement>('.ws-voice-item')], i = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowUp' && i <= 0) search.focus();
    else rows[Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))]?.focus();
  });
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !(e.target as HTMLElement).closest('#ws-voice')) open(false); });

  // ── The key, in Settings ──────────────────────────────────────────────────
  function showKey(status: any) {
    hasKey = Boolean(status?.cartesia?.configured);
    const saved = status?.cartesia?.source === 'settings';
    keyInput.value = '';
    keyInput.placeholder = hasKey ? (saved ? 'Saved. Paste a new key to replace it' : 'Using CARTESIA_API_KEY from .env') : 'sk_car_…';
    keyRemove.hidden = !saved;
  }
  async function changeKey(init: RequestInit, done: string) {
    keySave.disabled = keyRemove.disabled = true;
    keyFeedback.classList.remove('error');
    keyFeedback.textContent = 'Checking…';
    try { showKey(await api('/api/voices/key', init)); keyFeedback.textContent = done; void setAgent(agent); }
    catch (e: any) { keyFeedback.classList.add('error'); keyFeedback.textContent = String(e?.message ?? e); }
    keySave.disabled = keyRemove.disabled = false;
  }
  keySave.addEventListener('click', () => void changeKey(send('PUT', { key: keyInput.value }), 'Saved on this computer. Pick a voice in the inspector, under Voice.'));
  keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') keySave.click(); });
  keyRemove.addEventListener('click', () => void changeKey({ method: 'DELETE' }, 'Key removed.'));
  void api('/api/voices/key').then(showKey).catch(() => { });

  return { setAgent };
}

/** The first run: connect a model, then learn the three things everything else builds on. */

import { fetchAgentSettings } from './agent-settings.js';

type Provider = { id: string; name: string; defaultModel?: string; models?: string[] };
const KEY_PAGES: Record<string, string> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  openrouter: 'https://openrouter.ai/keys',
};
const TOUR_DONE = 'ws:tour-done';

const remember = (key: string) => { try { localStorage.setItem(key, '1'); } catch { /* private window */ } };
const remembered = (key: string) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };

export interface WelcomeOptions {
  agentName: () => string;
  /** Which of the tour's three steps the person just did on their own. */
  onProgress: (listener: (step: 'select' | 'walk' | 'talk') => void) => void;
  focusChat: () => void;
}

export function initWelcome(options: WelcomeOptions): { showTour: () => void } {
  const dialog = document.getElementById('welcome')!;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const choices = el('welcome-providers');
  const key = el<HTMLInputElement>('welcome-key');
  const model = el<HTMLSelectElement>('welcome-model');
  const connect = el<HTMLButtonElement>('welcome-connect');
  const feedback = el('welcome-feedback');
  let providers: Provider[] = [];
  let chosen = 'anthropic';

  const say = (text: string, error = false) => {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  };

  function choose(id: string): void {
    chosen = id;
    connect.disabled = false;
    say('');
    for (const button of choices.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.id === id));
    const local = id === 'local';
    el('welcome-key-row').hidden = local;
    el('welcome-local').hidden = !local;
    const provider = providers.find((p) => p.id === id);
    const page = el<HTMLAnchorElement>('welcome-key-page');
    page.hidden = !KEY_PAGES[id];
    page.href = KEY_PAGES[id] ?? '#';
    model.replaceChildren(...(provider?.models ?? [provider?.defaultModel ?? '']).filter(Boolean).map((name) => new Option(name, name)));
    key.value = '';
    if (local) void listLocalModels(); else key.focus();
  }

  async function listLocalModels(): Promise<void> {
    connect.disabled = true;
    try {
      const { localModel } = await (await fetch('/api/compute', { cache: 'no-store' })).json();
      if (chosen !== 'local') return;
      const names = localModel.installed.filter((m: any) => !m.embedder).map((m: any) => m.name);
      model.replaceChildren(...names.map((name: string) => new Option(name, name)));
      if (!localModel.running) say('Ollama is not running. Install it from ollama.com or start it, then choose this again.', true);
      else if (!names.length) say('Ollama has no model yet. Download one with "ollama pull", then choose this again.', true);
      connect.disabled = names.length === 0;
    } catch { say('Could not look for Ollama.', true); }
  }

  async function open(problem: string): Promise<void> {
    dialog.hidden = false;
    say(problem);
    const names: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', local: 'On this PC' };
    choices.replaceChildren(...Object.entries(names).map(([id, name]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.id = id;
      button.textContent = name;
      button.addEventListener('click', () => choose(id));
      return button;
    }));
    choose(chosen);
    say(problem);
  }

  async function connectBrain(): Promise<void> {
    const local = chosen === 'local';
    if (!local && !key.value.trim()) { say('Paste your API key first.', true); key.focus(); return; }
    connect.disabled = true;
    say(local ? 'Looking for Ollama…' : 'Checking the key with one short question…');
    try {
      const response = await fetch('/api/brain', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(local ? { mode: 'local', model: model.value } : { mode: 'frontier', provider: chosen, model: model.value, apiKey: key.value.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'That did not work.');
      if (!payload.synced) throw new Error('Saved, but the agent is still starting. Try again in a few seconds.');
      key.value = '';
      dialog.hidden = true;
      document.dispatchEvent(new CustomEvent('brain-changed'));
      if (!remembered(TOUR_DONE)) showTour();
    } catch (error) {
      say(error instanceof Error ? error.message : 'That did not work.', true);
    } finally {
      connect.disabled = false;
    }
  }

  connect.addEventListener('click', () => void connectBrain());
  key.addEventListener('keydown', (event) => { if (event.key === 'Enter') void connectBrain(); });
  el('welcome-later').addEventListener('click', () => { dialog.hidden = true; if (!remembered(TOUR_DONE)) showTour(); });
  el('welcome-more').addEventListener('click', () => { dialog.hidden = true; document.getElementById('settings-btn')?.click(); });

  // ── The tour: it moves on when the person does the thing, not when they press Next ──────
  const card = el('tour');
  const steps = [
    { id: 'select', title: () => `Double-click ${options.agentName()}`, text: () => `The ring on the floor means ${options.agentName()} is selected.` },
    { id: 'walk', title: () => 'Double-click the floor', text: () => `${options.agentName()} walks there. Right-click anything for more to do with it.` },
    { id: 'talk', title: () => 'Say hello', text: () => `Type in Chat. ${options.agentName()} sees the room, and asks before doing anything on your computer.` },
  ] as const;
  let at = -1;

  function step(next: number): void {
    at = next;
    if (at >= steps.length) { card.hidden = true; remember(TOUR_DONE); at = -1; return; }
    const { title, text, id } = steps[at];
    card.hidden = false;
    el('tour-title').textContent = title();
    el('tour-text').textContent = text();
    el('tour-count').textContent = `${at + 1} of ${steps.length}`;
    if (id === 'talk') options.focusChat();
  }
  function showTour(): void { step(0); }
  options.onProgress((done) => { if (at >= 0 && steps[at].id === done) setTimeout(() => { if (at >= 0 && steps[at].id === done) step(at + 1); }, 900); });
  el('tour-skip').addEventListener('click', () => step(steps.length));

  // ── When to show the first screen: no model chosen yet, or the chosen one cannot be used ──
  async function look(tries = 0): Promise<void> {
    try {
      const payload = await (await fetch('/api/brain', { cache: 'no-store' })).json();
      providers = payload.providers ?? [];
      if (providers.some((p) => p.id === payload.config?.provider)) chosen = payload.config.provider;
      if (!payload.config?.configured) return void open('');
      const { problem } = await fetchAgentSettings();
      if (problem) return void open(problem);
      if (!remembered(TOUR_DONE)) showTour();
    } catch {
      if (tries < 15) setTimeout(() => void look(tries + 1), 2000); // the agent is still starting
    }
  }
  setTimeout(() => void look(), 1500);
  return { showTour };
}

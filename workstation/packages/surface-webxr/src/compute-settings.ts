/**
 * The top of Settings: one switch for each thing that can think or move here
 * (API brain, local model, ARDY), with what it is using right now.
 */

type LocalModel = { name: string; size: number; vram: number; embedder: boolean };
type Compute = {
  brain: { configured: boolean; mode: string; provider: string; model: string; hasApiKey: boolean; savedFrontierProfiles?: Record<string, { hasApiKey: boolean }> };
  localModel: { running: boolean; loaded: LocalModel[]; installed: LocalModel[] };
  gpu: { name: string; usedMb: number; totalMb: number } | null;
  motion: { managed: boolean; choice: string; active: string; ardy: { state: string; message: string } };
};

export interface ComputeSettingsOptions {
  /** Turns a brain on; resolves to '' or to what is missing. */
  switchBrain: (mode: 'frontier' | 'local') => Promise<string>;
  providerName: (id: string) => string;
  onLocalModels: (names: string[]) => void;
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export function initComputeSettings(options: ComputeSettingsOptions): { open: () => void; close: () => void } {
  const el = (id: string) => document.getElementById(id) as HTMLElement;
  const apiSwitch = el('compute-api-switch') as HTMLButtonElement;
  const localSwitch = el('compute-local-switch') as HTMLButtonElement;
  const ardySwitch = el('compute-ardy-switch') as HTMLButtonElement;
  const feedback = el('compute-feedback');
  if (!apiSwitch) return { open: () => { }, close: () => { } };

  let state: Compute | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let visible = false;

  const say = (text: string, error = false) => {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  };
  const setSwitch = (button: HTMLButtonElement, on: boolean, enabled = true) => {
    button.setAttribute('aria-checked', String(on));
    button.disabled = busy || !enabled;
  };

  function render(): void {
    if (!state) return;
    const { brain, localModel, gpu, motion } = state;
    const apiOn = brain.configured && brain.mode === 'frontier';
    const localOn = brain.configured && brain.mode === 'local';
    const hasKey = Object.values(brain.savedFrontierProfiles ?? {}).some((p) => p.hasApiKey);

    el('compute-gpu').hidden = !gpu;
    if (gpu) {
      el('compute-gpu-name').textContent = gpu.name.replace(/^NVIDIA\s+(GeForce\s+)?/i, '');
      el('compute-gpu-memory').textContent = `${(gpu.usedMb / 1024).toFixed(1)} of ${(gpu.totalMb / 1024).toFixed(0)} GB in use`;
      el('compute-gpu-bar').style.width = `${Math.min(100, (gpu.usedMb / gpu.totalMb) * 100)}%`;
    }

    setSwitch(apiSwitch, apiOn);
    el('compute-api-detail').textContent = apiOn
      ? `${options.providerName(brain.provider)} · ${brain.model}. Uses none of this PC's GPU.`
      : hasKey ? 'Off. Turning it on switches the agent over and unloads the local model.' : 'Off. Needs an API key.';

    const chat = localModel.loaded.filter((m) => !m.embedder);
    setSwitch(localSwitch, localOn);
    el('compute-local-detail').textContent = localOn
      ? `${brain.model || chat[0]?.name || 'The default model'}, in Ollama. ${chat.length ? '' : 'Loads with the next message.'}`.trim()
      : chat.length ? 'Off, but Ollama still has a model in memory:' : localModel.running ? 'Off. Nothing is loaded.' : 'Off. Ollama is not running.';
    el('compute-local').classList.toggle('warn', !localOn && chat.length > 0);
    const rows = localModel.loaded.map((model) => {
      const row = document.createElement('div');
      row.className = 'compute-model';
      const name = document.createElement('span');
      name.textContent = `${model.name} · ${model.vram ? `${gb(model.vram)} on the GPU` : `${gb(model.size)} in RAM`}`;
      const unload = document.createElement('button');
      unload.className = 'settings-btn-sm';
      unload.textContent = 'Unload';
      unload.disabled = busy;
      unload.addEventListener('click', () => void act(`Unloading ${model.name}…`, async () => {
        await send('/api/compute/unload', 'POST', { model: model.name });
        return `${model.name} is out of memory.${localOn && !model.embedder ? ' It loads again with the next message; turn on the API brain to keep it off.' : ''}`;
      }));
      row.append(name, unload);
      return row;
    });
    el('compute-loaded').replaceChildren(...rows);
    options.onLocalModels(localModel.installed.filter((m) => !m.embedder).map((m) => m.name));

    const ardy = motion.ardy;
    const working = ['checking', 'loading', 'ready', 'paused'].includes(ardy.state);
    setSwitch(ardySwitch, working, motion.managed);
    const crowded = working && localOn && ardy.state !== 'paused';
    el('compute-ardy').classList.toggle('warn', ardy.state === 'failed' || crowded);
    el('compute-ardy-detail').textContent = !motion.managed ? 'Run by another program on this PC.'
      : crowded ? `${ardy.message} It shares the GPU with the local model, which can be slow and loud.`
        : ardy.message || 'Off. The simpler built-in motion is moving the body.';
  }

  async function send(path: string, method: string, body: unknown): Promise<void> {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'That did not work.');
    state = payload;
  }

  async function refresh(): Promise<void> {
    try {
      const response = await fetch('/api/compute', { cache: 'no-store' });
      if (response.ok) state = await response.json();
    } catch { /* keep the last known state */ }
    render();
  }

  async function act(progress: string, work: () => Promise<string>): Promise<void> {
    if (busy) return;
    busy = true;
    say(progress);
    render();
    let message = '';
    let failed = false;
    try { message = await work(); } catch (error) { failed = true; message = error instanceof Error ? error.message : 'That did not work.'; }
    busy = false;
    say(message, failed);
    await refresh();
  }

  const useBrain = (mode: 'frontier' | 'local') => act(mode === 'frontier' ? 'Switching to the API…' : 'Switching to the local model…', async () => {
    const missing = await options.switchBrain(mode);
    if (missing) throw new Error(missing);
    return mode === 'frontier' ? 'The API brain is on and the local model is unloaded.' : 'The local model is on.';
  });

  // One brain is always on, so each brain switch hands over to the other.
  apiSwitch.addEventListener('click', () => void useBrain(apiSwitch.getAttribute('aria-checked') === 'true' ? 'local' : 'frontier'));
  localSwitch.addEventListener('click', () => void useBrain(localSwitch.getAttribute('aria-checked') === 'true' ? 'frontier' : 'local'));
  ardySwitch.addEventListener('click', () => {
    const on = ardySwitch.getAttribute('aria-checked') !== 'true';
    void act(on ? 'Turning ARDY on…' : 'Turning ARDY off…', async () => {
      await send('/api/compute/motion', 'PUT', { engine: on ? 'ardy' : 'builtin' });
      return '';
    });
  });
  document.addEventListener('brain-changed', () => { if (visible && !busy) { say(''); void refresh(); } });

  const poll = async () => {
    if (!visible) return;
    if (!busy) await refresh();
    timer = setTimeout(poll, 2000);
  };
  return {
    open: () => { visible = true; say(''); if (timer) clearTimeout(timer); void poll(); },
    close: () => { visible = false; if (timer) clearTimeout(timer); timer = null; },
  };
}

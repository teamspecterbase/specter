/** Settings: what the agent may do on this computer, and what it may spend. */

export type AgentSettings = {
  approval: 'ask' | 'allow' | 'never';
  remembered: Array<{ tool: string; detail: string }>;
  backgroundThoughts: 'active' | 'always' | 'off';
  dailyTokens: number;
  hosted: boolean;
  problem: string;
  model: string;
  folder: string;
  /** How much text it works with. ``chosen`` is 0 for automatic, ``window`` is 0 when the model's limit is not known. */
  context?: { brain: 'api' | 'local' | 'private'; chosen: number; automatic: number; inUse: number; window: number };
  usage: null | Record<'today' | 'own' | 'last30Days', { calls: number; tokens: number; repeated?: number; cost: number; partial: boolean }>;
};

export const count = (tokens: number): string => tokens >= 1e6 ? `${(tokens / 1e6).toFixed(tokens >= 1e7 ? 0 : 1)}M`
  : tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);

/** "$0.42", or "" when nothing is known about this model's price. */
export function money(part: { cost: number; partial: boolean }): string {
  if (part.partial && part.cost === 0) return '';
  const amount = part.cost > 0 && part.cost < 0.01 ? 'under $0.01' : `about $${part.cost.toFixed(2)}`;
  return part.partial ? `at least $${part.cost.toFixed(2)}` : amount;
}

export async function fetchAgentSettings(changes?: Record<string, unknown>): Promise<AgentSettings> {
  const response = await fetch('/api/agent/settings', changes
    ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) }
    : { cache: 'no-store' });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'The agent did not answer.');
  return payload;
}

const SIZES = [16_384, 32_768, 65_536, 128_000, 200_000, 256_000, 400_000, 600_000, 1_000_000];

/** The sizes to choose from: none the model cannot take, and always the one in use. */
export function contextSizes({ chosen, window }: { chosen: number; window: number }): number[] {
  const fit = SIZES.filter((n) => !window || n < window);
  return [...new Set([...fit, ...(window ? [window] : []), ...(chosen ? [chosen] : [])])].sort((a, b) => a - b);
}

export function initAgentSettings(): { open: () => void } {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const approval = el<HTMLSelectElement>('agent-approval');
  const thoughts = el<HTMLSelectElement>('agent-thoughts');
  const limit = el<HTMLSelectElement>('agent-limit');
  const context = el<HTMLSelectElement>('agent-context');
  const feedback = el('agent-feedback');
  if (!approval) return { open: () => { } };

  const explain = {
    ask: 'You see every command, program and message before it happens.',
    allow: 'Commands and programs run on this computer without asking you. Only choose this on a computer you could reinstall.',
    never: 'No commands, programs or messages to others. Talking, looking things up and its own files still work.',
  };

  function render(s: AgentSettings): void {
    approval.value = s.approval;
    el('agent-approval-detail').textContent = explain[s.approval];
    el('agent-approval-detail').classList.toggle('warn', s.approval === 'allow');
    el('agent-folder').textContent = s.folder;
    el('agent-remembered').replaceChildren(...s.remembered.map((row) => {
      const line = document.createElement('div');
      line.className = 'compute-model';
      const text = document.createElement('code');
      text.textContent = row.detail;
      text.title = row.detail;
      const remove = document.createElement('button');
      remove.className = 'settings-btn-sm';
      remove.textContent = 'Ask again';
      remove.addEventListener('click', () => void save({ forget: row }));
      line.append(text, remove);
      return line;
    }));

    thoughts.value = s.backgroundThoughts;
    showContext(s.context);
    el('agent-usage').hidden = !s.usage;
    el('agent-usage-local').hidden = Boolean(s.usage);
    if (!s.usage) return;
    const { today, own, last30Days } = s.usage;
    const line = (part: typeof today) => [`${count(part.tokens)} tokens`, money(part)].filter(Boolean).join(', ');
    const parts = [own.tokens ? `${count(own.tokens)} on its own` : '', today.repeated ? `${count(today.repeated)} repeated, which costs far less` : ''].filter(Boolean);
    el('agent-today').textContent = line(today) + (parts.length ? ` (${parts.join('; ')})` : '');
    el('agent-month').textContent = line(last30Days);
    const known = [...limit.options].some((o) => Number(o.value) === s.dailyTokens);
    if (!known) limit.add(new Option(`${count(s.dailyTokens)} tokens`, String(s.dailyTokens)));
    limit.value = String(s.dailyTokens);
  }

  let brain = 'api';
  function showContext(c: AgentSettings['context']): void {
    context.closest<HTMLElement>('.settings-row')!.hidden = el('agent-context-detail').hidden = !c;
    if (!c) return;
    brain = c.brain;
    context.replaceChildren(new Option(`Automatic (${count(c.automatic)} tokens)`, '0'),
      ...contextSizes(c).map((n) => new Option(`${count(n)} tokens${n === c.window ? ', all this model takes' : ''}`, String(n))));
    context.value = String(c.chosen);
    el('agent-context-detail').textContent = c.brain === 'api'
      ? `Older turns are summarized past this. More makes long conversations cost more per message${c.window > 272_000 ? ', and some providers charge double above 272k' : ''}.`
      : 'Older turns are summarized past this. More takes more graphics memory: go down if the model gets slow.';
  }

  let asked = 0;
  async function save(changes?: Record<string, unknown>): Promise<void> {
    const turn = ++asked;
    try {
      const settings = await fetchAgentSettings(changes);
      if (turn !== asked) return; // something was changed again since
      render(settings);
      feedback.textContent = '';
      feedback.classList.remove('error');
      if (changes) document.dispatchEvent(new CustomEvent('agent-settings-changed'));
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : 'That did not work.';
      feedback.classList.add('error');
    }
  }

  approval.addEventListener('change', () => void save({ approval: approval.value }));
  thoughts.addEventListener('change', () => void save({ backgroundThoughts: thoughts.value }));
  context.addEventListener('change', () => void save({ contextTokens: { [brain]: Number(context.value) } }));
  limit.addEventListener('change', () => void save({ dailyTokens: Number(limit.value) }));
  return { open: () => void save() };
}

/** The status bar shows what today has cost so far; a click opens Settings. */
export function initUsageStatus(): void {
  const spot = document.getElementById('ws-sb-usage');
  if (!spot) return;
  spot.addEventListener('click', () => {
    document.getElementById('settings-btn')?.click();
    setTimeout(() => document.getElementById('usage-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200);
  });
  const refresh = async () => {
    if (document.hidden) return;
    try {
      const { usage } = await fetchAgentSettings();
      spot.hidden = !usage;
      if (usage) spot.textContent = `today ${[count(usage.today.tokens), money(usage.today)].filter(Boolean).join(' · ')}`;
    } catch { spot.hidden = true; }
  };
  setTimeout(refresh, 4000);
  setInterval(refresh, 30_000);
  for (const name of ['brain-changed', 'agent-settings-changed']) document.addEventListener(name, () => void refresh());
}

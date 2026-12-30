/** Base: the wallet every agent on this computer can use, and the services that come with it. */

export interface BaseStatus {
  on: boolean; offered: boolean;
  wallet: { connected: boolean; since: number | null; waiting: boolean; problem: string };
  services: Array<{ name: string; title: string; tools: number; problem: string }>;
  /** Added to transactions on Base, or empty. */
  builderCode?: string;
  open?: string;
}

const TERMS = 'https://wallet.coinbase.com/terms-of-service';

/** The wallet's own pages, and nothing else, whatever a message says. */
export function walletLink(address: unknown): string {
  try {
    const url = new URL(String(address)), host = url.hostname;
    const own = ['coinbase.com', 'base.org'].some((d) => host === d || host.endsWith(`.${d}`));
    return url.protocol === 'https:' && own && !url.username && !url.port ? url.href : '';
  } catch { return ''; }
}

export async function askBase(what = ''): Promise<BaseStatus> {
  const response = await fetch('/api/agent/base', what
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ do: what }) } : { cache: 'no-store' });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error || 'The agent did not answer.');
  return answer;
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
};

/** Opens the wallet's sign-in in a tab. The tab has to open with the click itself, or the browser blocks it. */
async function connect(): Promise<{ status: BaseStatus; blocked: string }> {
  const tab = window.open('', '_blank');
  if (tab) tab.opener = null;
  try {
    const status = await askBase('connect'), link = walletLink(status.open);
    if (!link) throw new Error('The wallet service gave an address that is not its own, so nothing was opened.');
    if (tab) tab.location.href = link;
    return { status, blocked: tab ? '' : link };
  } catch (error) { tab?.close(); throw error; }
}

/** Resolves when the user has answered in their wallet, or given up. */
async function answered(show?: (s: BaseStatus) => void): Promise<BaseStatus> {
  for (;;) {
    await new Promise((r) => setTimeout(r, 1500));
    const status = await askBase();
    show?.(status);
    if (!status.wallet.waiting) return status;
  }
}

export function initBaseSettings(): { open: () => void } {
  const section = document.getElementById('base-section');
  if (!section) return { open: () => { } };
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const on = el<HTMLSelectElement>('base-on'), wallet = el('base-wallet'), button = el<HTMLButtonElement>('base-connect'), feedback = el('base-feedback');
  let connected = false, watching = false;

  const say = (text: string, bad = false) => { feedback.textContent = text; feedback.classList.toggle('error', bad); };
  function render(s: BaseStatus): void {
    on.value = s.on ? 'on' : 'off';
    el('base-more').hidden = !s.on;
    connected = s.wallet.connected;
    wallet.textContent = connected ? 'Connected' : s.wallet.waiting ? 'Waiting for you in your wallet…' : 'Not connected';
    button.textContent = connected ? 'Disconnect' : s.wallet.waiting ? 'Start again' : 'Connect';
    if (s.wallet.problem) say(s.wallet.problem, true);
    el('base-services').textContent = s.services.filter((x) => x.name !== 'wallet')
      .map((x) => `${x.title}: ${x.tools ? 'ready' : x.problem ? 'could not be reached' : 'connects when it is needed'}`).join(' · ');
    el('base-builder').hidden = !s.builderCode;
    el('base-builder').textContent = s.builderCode ? `Contract calls on Base carry the code ${s.builderCode}, which tells Base they were made with this app.` : '';
  }
  async function run(work: () => Promise<BaseStatus>): Promise<void> {
    button.disabled = true;
    try { say(''); render(await work()); } catch (error) { say(error instanceof Error ? error.message : 'That did not work.', true); } finally { button.disabled = false; }
  }
  async function watch(): Promise<void> {
    if (watching) return;
    watching = true;
    try { await answered(render); } catch { /* it shows again when Settings opens */ } finally { watching = false; }
  }

  on.addEventListener('change', () => void run(() => askBase(on.value)));
  button.addEventListener('click', () => void run(async () => {
    if (connected) return askBase('disconnect');
    const { status, blocked } = await connect();
    if (blocked) {
      const link = make('a', '', 'Open your wallet');
      Object.assign(link, { href: blocked, target: '_blank', rel: 'noopener noreferrer' });
      queueMicrotask(() => feedback.replaceChildren('Your browser stopped the new tab. ', link));
    }
    void watch();
    return status;
  }));
  return { open: () => void run(async () => { const s = await askBase(); if (s.wallet.waiting) void watch(); return s; }) };
}

/** Cards for the moments the wallet itself needs the user. They go where the permission cards go. */
export function initWalletCards(options: { agentName: () => string; announce: (text: string) => void; note: (text: string) => void }): (message: any) => void {
  const open = new Map<string, HTMLElement>();
  const close = (id: string) => { open.get(id)?.remove(); open.delete(id); };

  function card(id: string, title: string, text: string): { actions: HTMLElement; say: (text: string) => void } | null {
    const stack = document.querySelector('.ws-approvals');
    if (!stack || open.has(id)) return null;
    const box = make('div', 'ws-approval'), line = make('div', 'ws-approval-text', text), actions = make('div', 'ws-approval-actions');
    box.setAttribute('role', 'alertdialog');
    const later = make('button', 'ws-btn', 'Close');
    later.type = 'button';
    later.addEventListener('click', () => close(id));
    actions.append(make('span', 'ws-approval-left'), later);
    box.append(make('div', 'ws-approval-title', title), line, actions);
    stack.append(box);
    open.set(id, box);
    return { actions, say: (t) => { line.textContent = t; } };
  }

  return (message) => {
    if (message?.type === 'action:wallet_closed') close(String(message.requestId));
    if (message?.type === 'action:wallet_approve') {
      const link = walletLink(message.url), id = String(message.requestId);
      if (!link) return;
      const c = card(id, `Approve it in your wallet: ${message.what}`, 'Check the amount and who gets it there. Nothing happens until you approve.');
      if (!c) return;
      const go = make('a', 'ws-btn primary', 'Open wallet');
      Object.assign(go, { href: link, target: '_blank', rel: 'noopener noreferrer' });
      c.actions.append(go);
      options.announce('Your wallet is waiting for you to approve something. The link is on your screen.');
    }
    if (message?.type === 'action:wallet_wanted') {
      const c = card('connect', `${options.agentName()} needs a wallet for that`, 'Connect your Coinbase Wallet. You approve what it does there, and you can disconnect it in Settings.');
      if (!c) return;
      const terms = make('a', 'ws-approval-terms', 'Terms');
      Object.assign(terms, { href: TERMS, target: '_blank', rel: 'noopener noreferrer' });
      const go = make('button', 'ws-btn primary', 'Connect wallet');
      go.type = 'button';
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          const { blocked } = await connect();
          c.say(blocked ? 'Your browser stopped the new tab. Allow pop-ups for this page, then try again.' : 'Waiting for you in your wallet…');
          if (blocked) { go.disabled = false; return; }
          const s = await answered();
          if (s.wallet.connected) { close('connect'); options.note('Your wallet is connected.'); } else { c.say(s.wallet.problem || 'It was not connected.'); go.disabled = false; }
        } catch (error) { c.say(error instanceof Error ? error.message : 'That did not work.'); go.disabled = false; }
      });
      c.actions.prepend(terms);
      c.actions.append(go);
    }
  };
}

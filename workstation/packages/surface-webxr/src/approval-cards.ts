/**
 * The agent wants to do something on this computer: show exactly what, and wait for an answer.
 * Answers only count when a person gives them; a script's click or key press is ignored.
 */

type Request = {
  type: string; requestId: string; tool: string; agent: string; what: string; detail: string; hidden: number;
  canRemember: boolean; expiresAt: number;
};

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
};

export function initApprovalCards(options: {
  send: (message: Record<string, unknown>) => void;
  /** Tell someone who cannot see the page (in a headset). */
  announce: (text: string) => void;
  /** A line for the chat history. */
  note: (text: string) => void;
}): { handle: (message: any) => boolean } {
  const stack = make('div', 'ws-approvals');
  stack.setAttribute('role', 'region');
  stack.setAttribute('aria-label', 'Waiting for your permission');
  document.body.append(stack);
  const open = new Map<string, { card: HTMLElement; stop: () => void }>();

  function close(id: string): void {
    const entry = open.get(id);
    if (!entry) return;
    entry.stop();
    entry.card.remove();
    open.delete(id);
  }

  function show(request: Request): void {
    if (open.has(request.requestId)) return;
    const card = make('div', 'ws-approval');
    card.setAttribute('role', 'alertdialog');
    card.append(make('div', 'ws-approval-title', `${request.agent} wants to ${request.what}`));
    const detail = make('pre', 'ws-approval-detail', request.detail);
    detail.tabIndex = 0;
    if (request.detail) card.append(detail);
    if (request.hidden > 0) card.append(make('div', 'ws-approval-warn', `This is not all of it: ${request.hidden.toLocaleString()} more characters are not shown.`));

    const actions = make('div', 'ws-approval-actions');
    const left = make('span', 'ws-approval-left');
    const button = (label: string, decision: string, className = 'ws-btn') => {
      const b = make('button', className, label);
      b.type = 'button';
      b.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        options.send({ type: 'event:approval_response', requestId: request.requestId, decision });
        options.note(`${decision === 'no' ? 'You said no' : 'You allowed'}: ${request.what}${request.detail ? ` (${request.detail.split('\n')[0].slice(0, 80)})` : ''}`);
        close(request.requestId);
      });
      return b;
    };
    actions.append(left, button("Don't allow", 'no'));
    if (request.canRemember) actions.append(button(request.tool === 'open_screen' ? 'Always allow this app' : 'Always allow this command', 'always'));
    actions.append(button('Allow once', 'once', 'ws-btn primary'));
    card.append(actions);
    stack.append(card);

    // Count from when it arrived, so a clock that is off on one side does not matter.
    const total = Math.min(120, Math.max(5, Math.round((request.expiresAt - Date.now()) / 1000)));
    const until = performance.now() + total * 1000;
    const tick = () => { left.textContent = `${Math.max(0, Math.ceil((until - performance.now()) / 1000))} s to answer`; };
    tick();
    const timer = setInterval(tick, 1000);
    open.set(request.requestId, { card, stop: () => clearInterval(timer) });
    options.announce(`I need your permission to ${request.what}. The question is on your screen.`);
  }

  return {
    handle(message) {
      if (message?.type === 'action:approval_request') { show(message); return true; }
      if (message?.type === 'action:approval_closed') { close(message.requestId); return true; }
      return false;
    },
  };
}

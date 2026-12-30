/** "What should the new screen show?" */

export interface NewScreen { files: (files: Array<{ path: string; at: number }>) => void; problem: (m: { text: string; ask?: number }) => boolean; opened: (m: { ask?: number }) => void; close: () => void; }

export function askForScreen(o: {
  agent: string; folder: () => string; online: () => boolean;
  /** Returns the number of the request, or -1 when nobody is there. */
  open: (source: string) => number; files: () => void; share: () => void; closed: () => void;
}): NewScreen {
  const back = document.createElement('div');
  back.className = 'modal-backdrop open';
  back.innerHTML = `<form class="modal ws-newscreen" role="dialog" aria-modal="true" aria-labelledby="ws-ns-title">
    <div class="modal-header"><div><div class="modal-title" id="ws-ns-title">New screen</div></div>
      <button type="button" class="modal-close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg></button></div>
    <div class="modal-body">
      <div class="modal-field"><label class="modal-label" for="ws-ns-source">Address or file</label>
        <div class="ws-ns-row"><input class="modal-input" id="ws-ns-source" autocomplete="off" spellcheck="false" placeholder="localhost:5173, example.com or notes.md"><button class="ws-btn primary" type="submit">Open</button></div>
        <div class="ws-ns-problem" role="alert" hidden></div></div>
      <div class="ws-ns-choices"><button type="button" class="ws-btn" data-work></button><button type="button" class="ws-btn" data-share>One of your windows…</button></div>
      <p class="ws-ns-note">Anything on a screen can be seen by ${'<span></span>'}, and by the model they think with, when they look at it.</p>
      <div class="ws-ns-files" hidden><span class="modal-label"></span><div role="list"></div></div>
    </div></form>`;
  const $ = <T extends HTMLElement>(q: string) => back.querySelector<T>(q)!;
  const field = $<HTMLInputElement>('#ws-ns-source'), problem = $('.ws-ns-problem'), submit = $<HTMLButtonElement>('[type=submit]');
  $('[data-work]').textContent = `What ${o.agent} is working on`;
  $('.ws-ns-note span').textContent = o.agent;
  $('.ws-ns-files .modal-label').textContent = `In ${o.agent}'s folder`;
  const focused = document.activeElement as HTMLElement | null;
  let waiting = 0;
  const say = (text: string) => { problem.textContent = text; problem.hidden = !text; };
  const close = () => { back.remove(); focused?.focus?.(); o.closed(); };
  const go = (source: string) => {
    if (!source.trim()) { field.focus(); return; }
    say('');
    waiting = o.open(source.trim());
    if (waiting < 0) { say(`${o.agent} is not connected right now.`); return; }
    submit.disabled = true;
    submit.textContent = 'Opening…';
  };
  // Its keys are its own; none of them should move the camera behind it.
  back.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
  back.querySelector('form')!.addEventListener('submit', (e) => { e.preventDefault(); go(field.value); });
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  $('.modal-close').addEventListener('click', close);
  $('[data-work]').addEventListener('click', () => go('work'));
  $('[data-share]').addEventListener('click', () => { close(); o.share(); });
  document.body.append(back);
  field.focus();
  if (o.online()) o.files(); else say(`${o.agent} is not connected right now. You can still show one of your own windows.`);
  return {
    files(files) {
      const list = $('.ws-ns-files [role=list]');
      $('.ws-ns-files').hidden = !files.length;
      list.replaceChildren(...files.map((f) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = f.path;
        b.addEventListener('click', () => go(f.path));
        return b;
      }));
    },
    problem(m) {
      if (m.ask !== waiting) return false;
      submit.disabled = false;
      submit.textContent = 'Open';
      say(m.text);
      return true;
    },
    opened(m) { if (m.ask === waiting) close(); },
    close,
  };
}

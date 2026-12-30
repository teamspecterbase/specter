/** "Open on a headset": the address to type there, and the code that lets it in. Comes up by itself when a device asks. */

export interface PairDialog { asked: (headset: boolean) => void; done: (headset: boolean) => void; show: () => void; }

interface Info { addresses: string[]; code: string | null; seconds: number; open: boolean; }

/** As it is typed: the scheme is left out, plain HTTP is sent on to HTTPS. */
export const typed = (address: string): string => address.replace(/^https?:\/\//, '').replace(/\/$/, '');
export const spaced = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

export function createPairDialog(): PairDialog {
  let back: HTMLElement | null = null, timer = 0, asking: 'headset' | 'device' | null = null, focused: HTMLElement | null = null, serial = 0;
  const $ = <T extends HTMLElement>(q: string) => back!.querySelector<T>(q)!;

  function close(): void {
    if (!back) return;
    clearTimeout(timer);
    serial += 1;
    back.remove();
    back = null;
    asking = null;
    focused?.focus?.();
  }

  function build(): void {
    focused = document.activeElement as HTMLElement | null;
    back = document.createElement('div');
    back.className = 'modal-backdrop open';
    back.innerHTML = `<div class="modal ws-pair" role="dialog" aria-modal="true" aria-labelledby="ws-pair-title" tabindex="-1">
      <div class="modal-header"><div><div class="modal-title" id="ws-pair-title"></div></div>
        <button type="button" class="modal-close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg></button></div>
      <div class="modal-body">
        <div data-address><span class="modal-label">Open this in the headset's browser</span><div class="ws-pair-address"></div><p class="ws-ns-note" data-others hidden></p></div>
        <div data-code><span class="modal-label">Code</span><div class="ws-pair-code" role="status"></div></div>
        <p class="ws-ns-note" data-note></p>
        <div class="ws-ns-choices"><button type="button" class="ws-btn" data-new>New code</button></div>
      </div></div>`;
    back.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    $('.modal-close').addEventListener('click', close);
    $('[data-new]').addEventListener('click', () => void load(true));
    document.body.append(back);
    $('.modal').focus();
  }

  async function load(renew = false): Promise<void> {
    clearTimeout(timer);
    const mine = ++serial;
    let info: Info | null = null, problem = '';
    try {
      const res = await fetch('/api/pair', { method: renew ? 'POST' : 'GET', cache: 'no-store' });
      if (res.ok) info = await res.json();
      else problem = (await res.json())?.problem;
    } catch { problem = 'The app did not answer. Is it still running?'; }
    if (!back || mine !== serial) return;
    const address = info?.addresses[0];
    $('#ws-pair-title').textContent = asking ? `A ${asking} wants to connect` : 'Open on a headset';
    $('[data-address]').hidden = !address || Boolean(asking);
    $('.ws-pair-address').textContent = address ? typed(address) : '';
    const others = info?.addresses.slice(1, 3).map(typed) ?? [];
    $('[data-others]').hidden = !others.length;
    $('[data-others]').textContent = `If that does not open: ${others.join(' or ')}`;
    const code = $('.ws-pair-code'), next = info?.code ? spaced(info.code) : '';
    $('[data-code]').hidden = !next;
    if (code.textContent !== next) code.textContent = next;
    $('[data-new]').hidden = !info || info.open || !address;
    $('[data-note]').textContent = !info ? problem || 'The code could not be shown.'
      : !address ? 'This computer has no network address for a headset to use. Connect it to your network, or see the headset section of the README.'
        : info.open ? 'No code is needed.'
          : !next ? 'Too many wrong codes were entered. If that was you, press New code.'
            : asking ? `Enter this code on the ${asking}. If you did not open the address yourself, close this and do not share the code.`
              : 'The headset has to be on the same network. It warns about the certificate the first time, because this computer made it: choose Advanced, then Proceed. Then enter the code. You only do this once.';
    // The next code comes up before this one runs out.
    if (next) timer = window.setTimeout(() => void load(), Math.max(5, info!.seconds - 55) * 1000);
  }

  return {
    show() { if (!back) build(); asking = null; void load(); },
    asked(headset) { if (!back) build(); asking = headset ? 'headset' : 'device'; void load(); },
    done(headset) {
      if (!back) return;
      clearTimeout(timer);
      serial += 1;
      $('#ws-pair-title').textContent = `The ${headset ? 'headset' : 'device'} is connected`;
      $('[data-address]').hidden = $('[data-code]').hidden = $('[data-new]').hidden = true;
      $('[data-note]').textContent = headset ? 'Choose VR or Passthrough at the top right in the headset.' : 'It stays connected from now on.';
      timer = window.setTimeout(close, 4000);
    },
  };
}

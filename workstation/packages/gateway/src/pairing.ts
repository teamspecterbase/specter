import { randomInt, timingSafeEqual } from 'node:crypto';

/**
 * The code that lets another device in, such as a headset. It shows on this computer and is typed
 * there once; after that the device stays in.
 *
 * Six digits are few, so what protects them is the count of wrong ones: after five there is no code
 * until someone at the computer asks for a new one. The count goes on from one code to the next.
 */

export const LASTS = 10 * 60_000;
export const TRIES = 5;

export type Answer = 'in' | 'wrong' | 'expired' | 'closed';

export class Pairing {
  private code = '';
  private until = 0;
  private wrong = 0;
  /** A device stands at the door and nobody has let it in yet. */
  private asking: { headset: boolean; until: number } | null = null;

  constructor(private now: () => number = Date.now) {}

  get closed(): boolean { return this.wrong >= TRIES; }
  get left(): number { return Math.max(0, TRIES - this.wrong); }

  /** What the computer shows. A code that is about to end is not worth walking over with. */
  shown(): { code: string | null; seconds: number } {
    if (this.closed) return { code: null, seconds: 0 };
    if (this.until - this.now() < 60_000) this.make();
    return { code: this.code, seconds: Math.round((this.until - this.now()) / 1000) };
  }

  /** Someone at the computer wants another one. */
  renew(): void { this.wrong = 0; this.make(); }

  ask(headset: boolean): void { this.asking = { headset, until: this.now() + LASTS }; }
  get waiting(): { headset: boolean } | null { return this.asking && this.asking.until > this.now() ? { headset: this.asking.headset } : null; }

  enter(given: unknown): Answer {
    if (this.closed) return 'closed';
    const digits = String(given ?? '').replace(/\D/g, '');
    if (!this.code || this.until <= this.now()) return 'expired';
    if (digits.length !== 6 || !timingSafeEqual(Buffer.from(digits), Buffer.from(this.code))) {
      this.wrong += 1;
      if (this.closed) this.code = '';
      return this.closed ? 'closed' : 'wrong';
    }
    this.code = ''; // each lets one device in
    this.until = this.wrong = 0;
    this.asking = null;
    return 'in';
  }

  private make(): void {
    this.code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.until = this.now() + LASTS;
  }
}

/** `482 915`: easier to carry across the room. */
export const spaced = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

/** What a device sees before it is let in. Big keys, because a headset points at them from a distance. */
export function codePage(port: number): string {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Enter the code</title><link rel="icon" href="data:,"><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#0c0d0f;color:#f2f3f5;font:400 17px/1.5 Inter,system-ui,sans-serif;-webkit-user-select:none;user-select:none}
main{width:min(360px,100%);text-align:center}h1{margin:0 0 6px;font-size:24px;line-height:1.3;font-weight:600}p{margin:0;color:#a4a8b0}
#code{display:flex;justify-content:center;gap:8px;margin:28px 0 12px}#code i{width:44px;height:58px;display:grid;place-items:center;border:1px solid #33363c;border-radius:10px;background:#15171a;font:600 28px/1 ui-monospace,Menlo,Consolas,monospace}#code i:nth-child(4){margin-left:14px}#code i.next{border-color:#f2f3f5}
#say{min-height:52px;font-size:15px}#say.bad{color:#ffb4a8}
#keys{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:8px 0 24px}#keys button{height:68px;border:1px solid #2a2d32;border-radius:14px;background:#1a1c20;color:inherit;font-family:inherit;font-size:28px;font-weight:500;cursor:pointer}#keys button:hover{background:#25282d}#keys button:active{background:#33373d}#keys button:focus-visible{outline:2px solid #fff;outline-offset:2px}#keys svg{width:26px;vertical-align:middle}
.busy #keys{opacity:.5;pointer-events:none}small{color:#8b9099;font-size:14px}</style></head><body><main>
<h1>Enter the code</h1><p>It is on your computer's screen. You only do this once.</p>
<div id="code" aria-hidden="true">${'<i></i>'.repeat(6)}</div><p id="say" role="status"></p>
<div id="keys">${keys.map((k) => !k ? '<span></span>' : k === 'back' ? '<button type="button" data-k="back" aria-label="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7zM12 9.5l5 5M17 9.5l-5 5"/></svg></button>' : `<button type="button" data-k="${k}">${k}</button>`).join('')}</div>
<small>No code there? Open localhost:${port} on the computer.</small></main><script>
const cells=[...document.querySelectorAll('#code i')],say=document.getElementById('say');let typed='',busy=false;
function draw(){cells.forEach((c,i)=>{c.textContent=typed[i]||'';c.className=i===typed.length?'next':''})}
function tell(text,bad){say.textContent=text;say.className=bad?'bad':''}
async function send(){busy=true;document.body.className='busy';tell('Checking…');let left=true;
try{const r=await fetch('/api/pair/enter',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:typed})}),a=await r.json();
if(a.in){left=false;tell('Connected. Opening…');location.reload();return}tell(a.problem,true)}
catch{tell('Your computer did not answer. Check that it is still on, then try again.',true)}
finally{if(left){typed='';busy=false;document.body.className='';draw()}}}
function press(k){if(busy)return;if(k==='back')typed=typed.slice(0,-1);else if(typed.length<6)typed+=k;tell('');draw();if(typed.length===6)send()}
document.getElementById('keys').addEventListener('click',e=>{const b=e.target.closest('button');if(b)press(b.dataset.k)});
addEventListener('keydown',e=>{if(e.ctrlKey||e.metaKey||e.altKey)return;if(/^[0-9]$/.test(e.key))press(e.key);else if(e.key==='Backspace')press('back')});draw();
</script></body></html>`;
}

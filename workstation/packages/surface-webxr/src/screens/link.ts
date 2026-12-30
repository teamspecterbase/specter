/** The connection the screens are watched through, kept up for as long as the page is open. */

export interface ScreenInfo {
  id: string; kind: 'page' | 'file' | 'terminal' | 'work' | 'window'; source: string; title: string; beside: string; by: string;
  place: import('./places.js').Place | null; problem: string; url?: string; loading?: boolean; pageTitle?: string;
}

export interface LinkEvents {
  message: (message: any) => void;
  picture: (id: string, jpeg: Blob) => void;
  online: (on: boolean) => void;
}

export class ScreenLink {
  online = false;
  private ws: WebSocket | null = null;
  private agent = '';
  private wait = 1000;
  private timer = 0;

  constructor(private on: LinkEvents) { }

  /** Watch through this agent's service. */
  follow(agent: string): void {
    if (agent === this.agent && this.ws) return;
    this.agent = agent;
    this.wait = 1000;
    this.connect();
  }

  send(message: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  private connect(): void {
    clearTimeout(this.timer);
    const old = this.ws;
    this.ws = null;
    old?.close();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/screens?shell=${encodeURIComponent(this.agent)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      if (typeof event.data === 'string') {
        let message: any;
        try { message = JSON.parse(event.data); } catch { return; }
        // Only now is the agent's service there, not just ours.
        if (!this.online) { this.online = true; this.wait = 1000; this.on.online(true); }
        this.on.message(message);
        return;
      }
      const bytes = new Uint8Array(event.data as ArrayBuffer), length = bytes[1];
      if (bytes[0] === 1) this.on.picture(new TextDecoder().decode(bytes.subarray(2, 2 + length)), new Blob([bytes.subarray(2 + length)], { type: 'image/jpeg' }));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.online) { this.online = false; this.on.online(false); }
      this.timer = window.setTimeout(() => this.connect(), this.wait);
      this.wait = Math.min(this.wait * 1.6, 10_000);
    };
  }
}

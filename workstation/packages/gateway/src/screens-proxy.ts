import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * Relays the live screens in the scene between a window and the agent's service. Each window has
 * a connection of its own there, since each looks at different screens.
 */

export class ScreensProxy {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  private open = new Set<WebSocket>();

  /** `where` finds the agent's service; it throws when the agent has none. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, where: () => Promise<{ bridgeUrl: string; token?: string }>): void {
    this.wss.handleUpgrade(req, socket, head, (client) => {
      this.open.add(client);
      const early: string[] = [];
      let service: WebSocket | null = null;
      client.on('message', (data, binary) => {
        if (binary) return;
        const text = String(data);
        if (service?.readyState === WebSocket.OPEN) service.send(text);
        else if (early.length < 50) early.push(text);
      });
      const end = () => { this.open.delete(client); service?.close(); };
      client.on('close', end);
      client.on('error', end);
      where().then(({ bridgeUrl, token }) => {
        if (client.readyState !== WebSocket.OPEN) return;
        const url = new URL(bridgeUrl);
        url.pathname = '/screens';
        service = new WebSocket(url, { handshakeTimeout: 5000, maxPayload: 16 * 1024 * 1024, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) });
        service.on('open', () => { for (const text of early.splice(0)) service?.send(text); });
        service.on('message', (data: Buffer, binary) => {
          if (client.readyState !== WebSocket.OPEN) return;
          client.send(binary ? data : String(data), { binary });
        });
        service.on('close', () => client.close(1013, 'The agent is offline'));
        service.on('error', () => client.close(1013, 'The agent is offline'));
      }).catch(() => client.close(1013, 'The agent is offline'));
    });
  }

  stop(): void {
    for (const client of this.open) client.close(1001, 'Server stopping');
    this.wss.close();
  }
}

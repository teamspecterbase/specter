// @ts-nocheck
import { WebSocketServer, WebSocket } from "ws";

/**
 * Relays a live motion stream (the Python motion service: ARDY on a local GPU,
 * a recorded replay, or the mock engine) to browser surfaces on the gateway's
 * own origin.
 *
 * Browsers cannot reach the motion service directly when the page is served
 * over HTTPS (mixed content) or when the page runs on a headset (127.0.0.1 is
 * the headset itself), so every surface connects to `/motion` here instead.
 * One upstream connection is shared by all surfaces; frames fan out, intents
 * from any surface are forwarded upstream.
 */
export class MotionStreamProxy {
    url;
    wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    upstream = null;
    hello = null;
    clients = new Set();
    retryTimer = null;
    retryDelay = 1000;
    stopped = false;
    lastStatus = "offline";
    lastIntent = null;
    holder = null;
    holdUntil = 0;

    constructor(url) {
        this.url = String(url ?? "").trim();
        this.wss.on("connection", (ws) => this.addClient(ws));
    }

    static fromEnvironment() {
        const raw = process.env["WORKSTATION_MOTION_STREAM_URL"];
        // Default to the local motion service; set the variable to "off" to disable.
        if (raw && /^(off|none|false|0)$/i.test(raw.trim())) return new MotionStreamProxy("");
        return new MotionStreamProxy(raw?.trim() || "ws://127.0.0.1:7880/");
    }

    get configured() {
        return Boolean(this.url);
    }

    /** Point every surface at another motion service (built-in body <-> ARDY) without dropping them. */
    setUrl(url) {
        const next = String(url ?? "").trim();
        if (next === this.url) return;
        this.url = next;
        const old = this.upstream;
        this.upstream = null;
        this.hello = null;
        if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
        this.retryDelay = 1000;
        try { old?.close(); } catch { /* ignore */ }
        if (this.clients.size > 0) this.ensureUpstream();
    }

    status() {
        return {
            configured: this.configured,
            connected: this.upstream?.readyState === WebSocket.OPEN && Boolean(this.hello),
            url: this.configured ? this.url.replace(/\/\/[^@/]*@/, "//") : null,
            engine: this.hello?.engine ?? null,
            skeleton: this.hello?.skeleton ?? null,
            joints: Array.isArray(this.hello?.joints) ? this.hello.joints.length : 0,
            fps: this.hello?.fps ?? null,
            intent: this.hello?.intent ?? null,
            clients: this.clients.size,
        };
    }

    /** Returns true when the request was for the motion endpoint and has been taken. */
    handleUpgrade(req, socket, head) {
        this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
    }

    addClient(ws) {
        this.clients.add(ws);
        this.ensureUpstream();
        if (this.hello) this.safeSend(ws, JSON.stringify(this.hello));
        else this.safeSend(ws, JSON.stringify({ type: "motion_status", status: this.lastStatus }));
        ws.on("message", (data) => {
            let msg;
            try { msg = JSON.parse(String(data)); } catch { return; }
            if (msg?.type === "intent") this.arbitrate(ws, msg);
        });
        ws.on("close", () => this.clients.delete(ws));
        ws.on("error", () => this.clients.delete(ws));
    }

    /** With several screens open, one screen's idle must not cut off an action started on another. */
    arbitrate(ws, msg) {
        const now = Date.now();
        const hold = Math.max(0, Math.min(30, Number(msg.hold) || 0));
        if (!hold && ws !== this.holder && now < this.holdUntil) return;
        this.holder = ws;
        this.holdUntil = hold ? now + hold * 1000 + 500 : 0;
        this.sendIntent(msg);
    }

    sendIntent(intent) {
        const payload = {
            type: "intent",
            prompt: String(intent.prompt ?? "").slice(0, 300),
        };
        if (Array.isArray(intent.target)) payload.target = intent.target.slice(0, 3).map(Number);
        if (Array.isArray(intent.look_at)) payload.look_at = intent.look_at.slice(0, 3).map(Number);
        this.lastIntent = payload;
        if (this.upstream?.readyState === WebSocket.OPEN) {
            this.upstream.send(JSON.stringify(payload));
            return true;
        }
        return false;
    }

    ensureUpstream() {
        if (!this.configured || this.stopped) return;
        if (this.upstream && (this.upstream.readyState === WebSocket.OPEN || this.upstream.readyState === WebSocket.CONNECTING)) return;
        if (this.retryTimer) return;
        let ws;
        try {
            ws = new WebSocket(this.url, { handshakeTimeout: 4000 });
        }
        catch {
            this.scheduleRetry();
            return;
        }
        this.upstream = ws;
        ws.on("open", () => {
            if (this.upstream !== ws) { ws.close(); return; }
            this.retryDelay = 1000;
            this.broadcastStatus("connected");
            // A freshly started engine picks up what the body was already doing.
            if (this.lastIntent) ws.send(JSON.stringify(this.lastIntent));
        });
        ws.on("message", (data, isBinary) => {
            if (isBinary || this.upstream !== ws) return;
            const text = String(data);
            if (text.startsWith('{"type":"hello"') || text.startsWith('{"type": "hello"')) {
                try { this.hello = JSON.parse(text); } catch { /* keep previous */ }
            }
            else if (text.includes('"type": "intent"') || text.includes('"type":"intent"')) {
                try {
                    const intent = JSON.parse(text);
                    if (this.hello) this.hello.intent = { prompt: intent.prompt, target: intent.target, look_at: intent.look_at };
                } catch { /* ignore */ }
            }
            for (const client of this.clients) this.safeSend(client, text);
        });
        const drop = () => {
            if (this.upstream !== ws) return;
            this.upstream = null;
            this.hello = null;
            this.broadcastStatus("offline");
            if (this.clients.size > 0) this.scheduleRetry();
        };
        ws.on("close", drop);
        ws.on("error", drop);
    }

    scheduleRetry() {
        if (this.retryTimer || this.stopped) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.ensureUpstream();
        }, this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, 10_000);
    }

    broadcastStatus(status) {
        this.lastStatus = status;
        const text = JSON.stringify({ type: "motion_status", status });
        for (const client of this.clients) this.safeSend(client, text);
    }

    safeSend(ws, text) {
        if (ws.readyState !== WebSocket.OPEN) return;
        // Drop frames for a client that cannot keep up instead of buffering seconds of motion.
        if (ws.bufferedAmount > 512 * 1024) return;
        ws.send(text);
    }

    stop() {
        this.stopped = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        try { this.upstream?.close(); } catch { /* ignore */ }
        for (const client of this.clients) {
            try { client.close(1001, "Server stopping"); } catch { /* ignore */ }
        }
        this.wss.close();
    }
}

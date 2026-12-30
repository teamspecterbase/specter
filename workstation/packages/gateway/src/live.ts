// @ts-nocheck
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

/**
 * Lets command-line tools (`specter live`) work in an editor that is open right now: a command
 * comes in over HTTP, goes to the open page, and the page's answer goes back.
 *
 * Commands can run code in the page, so they need the token in `.runtime/live/token`, which only
 * programs that can read files on this PC have, and only come from this PC.
 */
const TYPES = { ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".fbx": "application/octet-stream", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".hdr": "application/octet-stream" };
const MAX_BODY = 8 * 1024 * 1024, MAX_ASSET = 512 * 1024 * 1024;
const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 60);

export class LiveBridge {
  dir; token; send;
  /** Open pages: socket → { id, env, visible, headset, since, lastUsed } */
  pages = new Map();
  waiting = new Map();
  closedAt = 0;
  events = []; nextEvent = 1; watchers = new Set();

  /** Which build of the page this gateway started with. A page that sees it change reloads itself. */
  build = null;

  constructor(shellsDir, send, staticDir) {
    if (staticDir) {
      const h = createHash("sha1");
      for (const f of ["index.html", "app.js", "css/base.css", "css/workstation.css"]) try { h.update(readFileSync(join(resolve(staticDir), f))); } catch { /* not built */ }
      this.build = h.digest("hex");
    }
    this.dir = join(resolve(shellsDir), "..", ".runtime", "live");
    this.send = send;
    for (const d of ["edits", "mods", "assets"]) mkdirSync(join(this.dir, d), { recursive: true });
    const file = join(this.dir, "token");
    this.token = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    if (this.token.length < 32) { this.token = randomBytes(24).toString("hex"); writeFileSync(file, this.token, { mode: 0o600 }); }
  }

  // ── The page's side ───────────────────────────────────────────────────────
  /** Returns true when the message was for here and must not go on to the agent. */
  fromPage(ws, msg) {
    if (!String(msg?.type ?? "").startsWith("live:")) return false;
    const page = this.pages.get(ws);
    switch (msg.type) {
      case "live:hello":
        this.pages.set(ws, { id: page?.id ?? randomUUID().slice(0, 4), env: msg.env, visible: msg.visible, headset: Boolean(msg.headset), since: page?.since ?? Date.now() });
        if (this.build) this.send(ws, { type: "live:build", build: this.build });
        this.send(ws, { type: "live:mods", mods: this.mods() });
        this.push("page", { state: "open", scene: msg.env });
        break;
      case "live:load": {
        if (page) page.env = msg.env;
        this.send(ws, { type: "live:doc", env: msg.env, doc: this.read(`edits/${slug(msg.env)}.json`), css: this.readText("ui.css") });
        break;
      }
      case "live:save": {
        this.write(`edits/${slug(msg.env)}.json`, JSON.stringify(msg.doc, null, 1));
        this.write("ui.css", String(msg.css ?? ""));
        for (const other of this.pages.keys()) if (other !== ws) this.send(other, { type: "live:doc", env: msg.env, doc: msg.doc, css: msg.css ?? "" });
        break;
      }
      case "live:mod": {
        const file = join(this.dir, "mods", `${slug(msg.name)}.js`);
        if (msg.code == null) rmSync(file, { force: true }); else writeFileSync(file, String(msg.code));
        break;
      }
      case "live:event": { const { type, kind, ...data } = msg; this.push(String(kind ?? "event"), data); break; }
      case "live:result": {
        const w = this.waiting.get(msg.requestId);
        if (w && w.ws === ws) { this.waiting.delete(msg.requestId); clearTimeout(w.timer); w.done(msg.result); }
        break;
      }
    }
    return true;
  }
  /** What the agent does and says is worth watching too. */
  toPage(action) {
    if (action.type === "action:speak" && action.text) this.push("said", { text: action.text });
    else if (action.type === "event:error" || action.type === "action:error") this.push("error", { text: action.message });
    else if (/^action:(walk_to|sit_on|stand|interact|generate_motion|gesture|spawn|set_environment)/.test(action.type)) this.push("did", { action: action.type.slice(7), target: action.target ?? action.prompt ?? action.gesture ?? undefined });
  }
  closed(ws) {
    if (!this.pages.delete(ws)) return;
    this.closedAt = Date.now();
    for (const [id, w] of this.waiting) if (w.ws === ws) { this.waiting.delete(id); clearTimeout(w.timer); w.done({ ok: false, error: "The editor closed or reloaded before it could answer.", closed: true }); }
    this.push("page", { state: "closed" });
  }

  mods() { return readdirSync(join(this.dir, "mods")).filter((f) => f.endsWith(".js")).map((f) => ({ name: f.slice(0, -3), code: readFileSync(join(this.dir, "mods", f), "utf8") })); }
  read(name) { try { return JSON.parse(readFileSync(join(this.dir, name), "utf8")); } catch { return null; } }
  readText(name) { try { return readFileSync(join(this.dir, name), "utf8"); } catch { return ""; } }
  write(name, text) { writeFileSync(join(this.dir, name), text); }

  push(kind, data) {
    this.events.push({ n: this.nextEvent++, at: new Date().toISOString(), kind, ...data });
    if (this.events.length > 500) this.events.shift();
    for (const w of [...this.watchers]) w();
  }

  // ── The command line's side ───────────────────────────────────────────────
  allowed(req) {
    const from = req.socket.remoteAddress ?? "";
    if (!/^(::1|127\.|::ffff:127\.)/.test(from)) return false;
    const given = Buffer.from(String(req.headers["x-live-token"] ?? "")), own = Buffer.from(this.token);
    return given.length === own.length && timingSafeEqual(given, own);
  }
  /** Which page to talk to: the one asked for, or the newest one on a desktop. */
  pick(id) {
    const all = [...this.pages].filter(([ws]) => ws.readyState === 1);
    if (id) return all.find(([, p]) => p.id === id)?.[0];
    return all.sort(([, a], [, b]) => Number(a.headset) - Number(b.headset) || (b.lastUsed ?? b.since) - (a.lastUsed ?? a.since))[0]?.[0];
  }
  ask(ws, command, seconds) {
    return new Promise((done) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => { this.waiting.delete(requestId); done({ ok: false, error: `The editor did not answer within ${seconds} seconds.`, hint: "It may still be doing it. Check with: specter live state" }); }, seconds * 1000);
      this.waiting.set(requestId, { ws, done, timer });
      this.pages.get(ws).lastUsed = Date.now();
      this.send(ws, { ...command, type: "live:request", requestId });
    });
  }

  async handle(req, res, url) {
    const reply = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
    if (!this.allowed(req)) return reply(403, { ok: false, error: "Not allowed. Commands come from this PC, with the token in workstation/.runtime/live/token." });
    try {
      if (url.pathname === "/api/live" && req.method === "POST") {
        const command = JSON.parse((await body(req, MAX_BODY)).toString("utf8"));
        if (command.op === "pages") return reply(200, { ok: true, pages: [...this.pages.values()].map(({ id, env, headset, since }) => ({ id, scene: env, headset, openFor: `${Math.round((Date.now() - since) / 60000)} min` })) });
        // A page that is just reloading comes back in a moment.
        const until = this.closedAt && Date.now() - this.closedAt < 10000 ? Date.now() + 20000 : 0;
        while (!this.pick(command.page) && Date.now() < until) await new Promise((ok) => setTimeout(ok, 250));
        const ws = this.pick(command.page);
        if (!ws) return reply(503, { ok: false, error: command.page ? `No open page has the id ${command.page}.` : "The editor is not open in a browser.", hint: `Run: specter (or open ${url.origin})`, closed: true });
        const { page, seconds, ...rest } = command;
        return reply(200, await this.ask(ws, rest, Math.min(600, Math.max(1, Number(seconds) || 60))));
      }
      if (url.pathname === "/api/live/events" && req.method === "GET") {
        const after = Number(url.searchParams.get("after") ?? this.nextEvent - 1), wait = Math.min(55, Number(url.searchParams.get("wait") ?? 0));
        const ready = () => this.events.filter((e) => e.n > after);
        if (!ready().length && wait) await new Promise((ok) => { const end = () => { clearTimeout(t); this.watchers.delete(end); ok(); }; const t = setTimeout(end, wait * 1000); this.watchers.add(end); req.on("close", end); });
        return reply(200, { ok: true, events: ready(), next: this.nextEvent - 1 });
      }
      if (url.pathname === "/api/live/assets" && req.method === "PUT") {
        const name = basename(url.searchParams.get("name") ?? ""), ext = extname(name).toLowerCase();
        if (!TYPES[ext]) return reply(400, { ok: false, error: `Files of type "${ext}" cannot be used.`, hint: `Use one of: ${Object.keys(TYPES).join(" ")}` });
        const data = await body(req, MAX_ASSET), { createHash } = await import("node:crypto");
        const file = `${slug(basename(name, extname(name)))}-${createHash("sha256").update(data).digest("hex").slice(0, 10)}${ext}`;
        writeFileSync(join(this.dir, "assets", file), data);
        return reply(200, { ok: true, url: `/live-assets/${file}`, bytes: data.length });
      }
      reply(404, { ok: false, error: "Unknown request." });
    } catch (e) { reply(400, { ok: false, error: String(e?.message ?? e).slice(0, 300) }); }
  }
  serveAsset(res, name) {
    const file = join(this.dir, "assets", basename(name)), type = TYPES[extname(file).toLowerCase()];
    if (!type || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    // An SVG opened on its own must not run scripts here.
    res.writeHead(200, { "Content-Type": type, "Content-Length": statSync(file).size, "Cache-Control": "public, max-age=31536000, immutable", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "X-Content-Type-Options": "nosniff" });
    createReadStream(file).pipe(res);
  }
}

function body(req, limit) {
  return new Promise((ok, no) => {
    const parts = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { no(new Error("That is too large.")); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", no);
  });
}

// @ts-nocheck
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { readFile, stat, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { basename, join, extname, resolve, relative as relativePath, isAbsolute } from "node:path";
import { tmpdir, networkInterfaces } from "node:os";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execSync } from "node:child_process";
import { WebSocketServer, WebSocket } from "ws";
import { MotionStreamProxy } from "./motion-stream-proxy.js";
import { MotionServiceManager } from "./motion-service.js";
import { gpuStatus, localModelStatus, unloadLocalModel } from "./local-runtime.js";
import { ResilientBinding } from "./resilient-binding.js";
import { createAction } from "@workstation/core";
import { LiveBridge } from "./live.js";
import { VoiceStore, describeVoice } from "./voices.js";
import { BodyFiles, FileProblem, SHIPPED, whatChanged } from "./agent-files.js";
import { loadShellDefinition, shellFile, createVoiceEngine, MemoryManager, loadBehaviors, parseInlineBehaviors, BehaviorRuntime } from "@workstation/runtime";
import { createBinding, EntityBridgeBinding } from "@workstation/bindings";
import { resolveentityBinding } from "./resolve-entity-binding.js";
import { isEntityBinding, resolveEntityBridgeConfig } from "./resolve-entity-bridge.js";
import { buildArCognitionContextMarkdown } from "./ar-cognition-context.js";
import { MotionProviderClient } from "./motion-provider.js";
import { ScreensProxy } from "./screens-proxy.js";
import { Pairing, codePage, spaced } from "./pairing.js";
import {
    BRAIN_PROVIDERS,
    brainFromEntityEnv, loadBrainConfig,
    normalizeBrainConfig,
    publicBrainConfig,
    runtimeBrainConfig,
    saveBrainConfig,
} from "./brain-config.js";
const CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".ttf": "font/ttf",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".fbx": "application/octet-stream",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
};
function log(...args) {
    console.log("[workstation]", ...args);
}
function logError(...args) {
    console.error("[workstation]", ...args);
}
/** The address typed without https:// arrives as plain HTTP. It is sent on to the same place over HTTPS. */
function frontDoor(secure, port) {
    return createNetServer((socket) => {
        socket.once("data", (buf) => {
            // TLS ClientHello starts with 0x16
            if (buf[0] === 0x16) {
                secure.emit("connection", socket);
                // Push the already-read bytes back so TLS can process them
                socket.unshift(buf);
                return;
            }
            const asked = buf.toString("latin1").match(/^[ \t]*Host:[ \t]*([\w.:[\]-]+)[ \t]*\r?$/im)?.[1];
            const to = `https://${asked || `localhost:${port}`}/`;
            const body = `<html><body>Redirecting to <a href="${to}">${to}</a></body></html>`;
            // Not a permanent one: a browser would keep it even after the address went to something else.
            socket.end(`HTTP/1.1 307 Temporary Redirect\r\nLocation: ${to}\r\nContent-Type: text/html\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        });
        socket.on("error", () => { });
    });
}
export class WorkstationServer {
    options;
    httpServer;
    netServer = null;
    wss;
    clients = new Map();
    sessions = new Map();
    sessionCleanupInterval = null;
    isHttps = false;
    defaultShellSlug = null;
    motionProvider;
    motionStream;
    screens = new ScreensProxy();
    motionService;
    headsetServer = null;
    headsetDoor = null;
    pairing = new Pairing();
    brainConfig = null;
    surfaceToken = "";
    constructor(options) {
        this.options = options;
        this.surfaceToken = String(options.surfaceToken ?? process.env["WORKSTATION_SURFACE_TOKEN"] ?? "").trim();
        this.motionProvider = MotionProviderClient.fromEnvironment();
        this.defaultShellSlug = this.detectDefaultShell();
        const handler = (req, res) => {
            if (this.isFromAScreen(req)) {
                res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("The workstation cannot be shown on one of its own screens.");
                return;
            }
            this.handleHttpRequest(req, res);
        };
        if (options.https !== false) {
            try {
                const { key, cert } = generateSelfSignedCert(options.host);
                this.httpServer = createHttpsServer({ key, cert }, handler);
                this.isHttps = true;
                log("HTTPS enabled (self-signed certificate)");
            }
            catch (e) {
                logError("Failed to generate self-signed cert, falling back to HTTP:", e);
                this.httpServer = createHttpServer(handler);
            }
        }
        else {
            this.httpServer = createHttpServer(handler);
        }
        this.wss = new WebSocketServer({ noServer: true });
        this.motionStream = MotionStreamProxy.fromEnvironment();
        this.live = new LiveBridge(options.shellsDir, (ws, msg) => this.send(ws, msg), options.staticDir);
        this.bodies = new BodyFiles(options.shellsDir);
        this.voices = new VoiceStore(options.shellsDir, process.env["CARTESIA_BASE_URL"] ? { baseUrl: process.env["CARTESIA_BASE_URL"] } : {});
        this.motionService = new MotionServiceManager({
            shellsDir: options.shellsDir,
            proxy: this.motionStream,
            brainMode: () => this.brainConfig?.mode ?? "",
            log,
        });
        // Optional second listener for headsets: HTTPS on the LAN (WebXR needs a
        // secure origin off-device) while the desktop keeps plain http://localhost.
        if (options.headsetPort) {
            try {
                const { key, cert } = generateSelfSignedCert("0.0.0.0", join(resolve(options.shellsDir), "..", ".runtime", "tls"));
                this.headsetServer = createHttpsServer({ key, cert }, handler);
                this.headsetServer.on("upgrade", (req, socket, head) => this.routeUpgrade(req, socket, head));
                this.headsetServer.on("error", (err) => logError("Headset server error:", err));
            }
            catch (e) {
                logError("Headset HTTPS unavailable (OpenSSL not found?):", e?.message ?? e);
                this.headsetServer = null;
            }
        }
        this.httpServer.on("upgrade", (req, socket, head) => this.routeUpgrade(req, socket, head));
        this.wss.on("connection", (ws, req) => {
            this.handleConnection(ws, req).catch((e) => {
                logError("Unhandled error in WebSocket connection:", e);
                if (ws.readyState === WebSocket.OPEN)
                    ws.close(4500, "Internal error");
            });
        });
        this.wss.on("error", (err) => {
            logError("WebSocket server error:", err);
        });
        this.httpServer.on("error", (err) => {
            logError("HTTP server error:", err);
        });
    }
    /**
     * A page of another website, open in the same browser. Browsers let it reach localhost, so it is turned
     * away here: it could talk to the agent. Programs on this computer send neither header.
     * Following a link to the app is fine, and so is typing its address.
     */
    isFromAnotherSite(req) {
        if (!this.isSameOriginControlRequest(req))
            return true;
        return /^(cross|same)-site$/.test(String(req.headers["sec-fetch-site"] ?? "")) && /^\/+(api|live-assets)(\/|$|\?)/i.test(decodePath(req.url));
    }
    routeUpgrade(req, socket, head) {
        const url = new URL(req.url ?? "/", "http://localhost"), path = url.pathname;
        // A browser lets any web page open a connection to localhost. Only our own page may.
        if (this.isFromAnotherSite(req) || this.isFromAScreen(req)) {
            socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
            socket.destroy();
        }
        else if (path === "/screens" && this.requestHasSurfaceAccess(req)) {
            this.screens.handleUpgrade(req, socket, head, async () => {
                const slug = url.searchParams.get("shell") || this.defaultShellSlug;
                if (!slug || !/^[\w-]+$/.test(slug))
                    throw new Error("No such agent");
                return resolveEntityBridgeConfig((await loadShellDefinition(join(this.options.shellsDir, slug))).binding);
            });
        }
        else if (path === "/ws") {
            this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
        }
        else if (path === "/motion" && this.requestHasSurfaceAccess(req)) {
            this.motionStream.handleUpgrade(req, socket, head);
        }
        else {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
        }
    }
    /** An agent's own browser. It never gets to see the workstation, where it could press Allow. */
    isFromAScreen(req) {
        return /SpecterScreen\//.test(String(req.headers["user-agent"] ?? ""));
    }
    detectDefaultShell() {
        const { shellsDir, defaultShell } = this.options;
        if (!existsSync(shellsDir))
            return null;
        if (defaultShell) {
            if (shellFile(join(shellsDir, defaultShell)))
                return defaultShell;
            logError(`Default shell "${defaultShell}" not found, auto-detecting...`);
        }
        try {
            const entries = readdirSync(shellsDir, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
                if (shellFile(join(shellsDir, entry.name)))
                    return entry.name;
            }
        }
        catch { /* empty */ }
        return null;
    }
    async start() {
        this.brainConfig = await loadBrainConfig(this.options.shellsDir) ?? brainFromEntityEnv(this.options.shellsDir);
        if (this.options.manageMotion)
            await this.motionService.start();
        this.sessionCleanupInterval = setInterval(() => this.cleanupSessions(), 60_000);
        const { port, host } = this.options;
        const protocol = this.isHttps ? "https" : "http";
        if (this.headsetServer) {
            await new Promise((resolveListen) => {
                this.headsetDoor = frontDoor(this.headsetServer, this.options.headsetPort);
                this.headsetDoor.once("error", (err) => {
                    logError(`Headset port ${this.options.headsetPort} unavailable:`, err?.message ?? err);
                    this.headsetServer = this.headsetDoor = null;
                    resolveListen();
                });
                this.headsetDoor.listen(this.options.headsetPort, "0.0.0.0", () => {
                    log(`Headset listener on https://0.0.0.0:${this.options.headsetPort}`);
                    resolveListen();
                });
            });
        }
        if (this.isHttps) {
            // Listen on an ephemeral port so the net server can forward TLS connections
            this.httpServer.listen(0);
            this.netServer = frontDoor(this.httpServer, port);
            return new Promise((resolve) => {
                this.netServer.listen(port, host, () => {
                    log(`Server listening on ${protocol}://${host}:${port}`);
                    resolve();
                });
            });
        }
        return new Promise((resolve) => {
            this.httpServer.listen(port, host, () => {
                log(`Server listening on ${protocol}://${host}:${port}`);
                resolve();
            });
        });
    }
    async stop() {
        if (this.sessionCleanupInterval) {
            clearInterval(this.sessionCleanupInterval);
            this.sessionCleanupInterval = null;
        }
        for (const [, session] of this.sessions) {
            try {
                await session.binding.stop();
            }
            catch { /* best effort */ }
        }
        this.sessions.clear();
        for (const [ws, client] of this.clients) {
            try {
                await client.binding.stop();
            }
            catch (e) {
                logError("Error stopping binding:", e);
            }
            ws.close();
        }
        this.clients.clear();
        this.wss.close();
        this.motionStream?.stop();
        this.screens.stop();
        await this.motionService?.stop();
        if (this.headsetServer) {
            const shut = new Promise((res) => this.headsetDoor.close(() => res()));
            this.headsetServer.closeAllConnections();
            this.headsetServer.close(() => { });
            await shut;
        }
        const closePromises = [];
        closePromises.push(new Promise((res, rej) => {
            this.httpServer.close((err) => err ? rej(err) : res());
        }));
        if (this.netServer) {
            closePromises.push(new Promise((res, rej) => {
                this.netServer.close((err) => err ? rej(err) : res());
            }));
        }
        await Promise.all(closePromises);
        log("Server stopped");
    }
    // ─── HTTP Request Routing ───────────────────────────────────────────────────
    async handleHttpRequest(req, res) {
        // Nobody else shows the app inside their page, where a click could land on Allow.
        res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
        const path = (req.url ?? "/").split("?")[0];
        if (this.isFromAnotherSite(req)) {
            res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: "Only the workstation's own page can do that." }));
            return;
        }
        if (path === "/api/pair" || path === "/api/pair/enter")
            return this.handlePairing(req, res, path);
        if (!this.authorizeSurfaceRequest(req, res))
            return;
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === "/api/live" || pathname.startsWith("/api/live/"))
            return this.live.handle(req, res, url);
        if (pathname.startsWith("/live-assets/") && req.method === "GET")
            return this.live.serveAsset(res, pathname.slice(13));
        if (pathname === "/api/openapi.json" && req.method === "GET") {
            return this.handleOpenApiSpec(res);
        }
        if (pathname === "/api/transcribe" && req.method === "POST") {
            return this.handleTranscribe(req, res);
        }
        if (pathname === "/api/shells" && req.method === "POST") {
            return this.handleCreateShell(req, res);
        }
        if (pathname === "/api/shells" && req.method === "GET") {
            return this.handleListShells(req, res);
        }
        const msgMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/message$/);
        if (msgMatch && req.method === "POST") {
            return this.handleShellMessage(req, res, msgMatch[1]);
        }
        const slugMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)$/);
        if (slugMatch) {
            if (req.method === "GET")
                return this.handleGetShell(res, slugMatch[1]);
            if (req.method === "PUT")
                return this.handleUpdateShell(req, res, slugMatch[1]);
            if (req.method === "DELETE")
                return this.handleDeleteShell(req, res, slugMatch[1]);
        }
        // Chat history endpoints
        const chatsMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/chats$/);
        if (chatsMatch) {
            if (req.method === "GET")
                return this.handleListChats(res, chatsMatch[1]);
            if (req.method === "POST")
                return this.handleSaveChat(req, res, chatsMatch[1]);
        }
        const chatMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/chats\/([a-z0-9-]+)$/);
        if (chatMatch) {
            if (req.method === "GET")
                return this.handleGetChat(res, chatMatch[1], chatMatch[2]);
            if (req.method === "DELETE")
                return this.handleDeleteChat(res, chatMatch[1], chatMatch[2]);
        }
        if (pathname === "/api/shell-config" && req.method === "GET") {
            return this.handleShellConfig(req, res);
        }
        if (pathname === "/api/info" && req.method === "GET") {
            const { lan, urls } = this.networkAddresses();
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({
                version: "0.1.0",
                https: this.isHttps,
                lan: lan || Boolean(this.headsetServer),
                networkUrls: urls,
                motion: this.motionStream.status(),
            }));
            return;
        }
        if (pathname === "/api/motion" && req.method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify(this.motionStream.status()));
            return;
        }
        if (pathname === "/api/compute" && req.method === "GET") {
            return this.handleGetCompute(res);
        }
        if (pathname === "/api/compute/motion" && req.method === "PUT") {
            return this.handleComputeControl(req, res, (input) => this.motionService.setChoice(input.engine));
        }
        if (pathname === "/api/compute/unload" && req.method === "POST") {
            return this.handleComputeControl(req, res, (input) => unloadLocalModel(String(input.model ?? "").slice(0, 256)));
        }
        if (pathname === "/api/voices" && req.method === "GET") {
            return this.handleVoices(res, () => this.voices.search(url.searchParams.get("provider") ?? "cartesia", { q: url.searchParams.get("q") ?? "", after: url.searchParams.get("after") ?? "" }));
        }
        if (pathname === "/api/voices/preview" && req.method === "GET") {
            // Hearing a voice can cost credits, so other websites may not ask for it.
            if (req.headers["sec-fetch-site"] === "cross-site") {
                res.writeHead(403);
                res.end();
                return;
            }
            return this.handleVoicePreview(res, url.searchParams.get("provider") ?? "", url.searchParams.get("id") ?? "");
        }
        if (pathname === "/api/voices/key") {
            if (req.method === "GET")
                return this.handleVoices(res, () => this.voices.status());
            if (req.method === "PUT")
                return this.handleVoices(res, async () => { await this.voices.setKey(JSON.parse((await this.readBody(req)).slice(0, 4000) || "{}").key); return this.voices.status(); }, req);
            if (req.method === "DELETE")
                return this.handleVoices(res, async () => { await this.voices.removeKey(); await this.refreshVoices(); return this.voices.status(); }, req);
        }
        const filesMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/files$/);
        if (filesMatch && req.method === "POST") {
            return this.handleAgentFiles(req, res, filesMatch[1]);
        }
        const modelMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/models$/);
        if (modelMatch && req.method === "PUT") {
            return this.change(req, res, () => this.bodies.addModel(modelMatch[1], url.searchParams.get("name") ?? "", req));
        }
        const voiceMatch = pathname.match(/^\/api\/shells\/([a-z0-9-]+)\/voice$/);
        if (voiceMatch && req.method === "GET") {
            return this.handleVoices(res, () => this.voiceOf(voiceMatch[1]));
        }
        if (voiceMatch && req.method === "PUT") {
            return this.handleVoices(res, async () => {
                await this.voiceOf(voiceMatch[1]); // the agent has to exist
                await this.voices.choose(voiceMatch[1], JSON.parse((await this.readBody(req)).slice(0, 4000) || "{}"));
                await this.refreshVoices(voiceMatch[1]);
                return this.voiceOf(voiceMatch[1]);
            }, req);
        }
        if (pathname === "/api/brain" && req.method === "GET") {
            return this.handleGetBrain(res);
        }
        if (pathname === "/api/brain" && req.method === "PUT") {
            return this.handleUpdateBrain(req, res);
        }
        if (pathname === "/api/brain/test" && req.method === "POST") {
            return this.handleUpdateBrain(req, res, true);
        }
        if (pathname === "/api/agent/settings" && (req.method === "GET" || req.method === "PUT")) {
            return this.handleAgentSettings(req, res);
        }
        if (pathname === "/api/agent/base" && (req.method === "GET" || req.method === "POST")) {
            return this.handleBase(req, res);
        }
        if (pathname.startsWith("/shells/")) {
            return this.serveShellAsset(pathname, res);
        }
        if (pathname === "/api/environments" && req.method === "GET") {
            return this.handleListEnvironments(res);
        }
        if (pathname.startsWith("/environments/")) {
            return this.serveFromDir(this.workspaceDir("environments"), pathname.slice("/environments/".length), res);
        }
        if (pathname === "/api/store" && req.method === "GET") {
            return this.handleStoreCatalog(res);
        }
        if (pathname.startsWith("/models/")) {
            return this.serveShellAsset(pathname, res);
        }
        return this.handleStaticFile(pathname, res);
    }
    /** Where other devices find this computer, the home network first. */
    networkAddresses() {
        const host = String(this.options.host ?? "127.0.0.1");
        const lan = host === "0.0.0.0" || host === "::";
        const port = this.headsetServer ? this.options.headsetPort : this.options.port;
        const protocol = this.headsetServer || this.isHttps ? "https" : "http";
        const ranked = [];
        if (lan || this.headsetServer) {
            for (const [name, list] of Object.entries(networkInterfaces())) {
                for (const net of list || []) {
                    if (net.family !== "IPv4" || net.internal)
                        continue;
                    const virtual = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|zerotier|tailscale/i.test(name);
                    const rank = virtual ? 3 : net.address.startsWith("192.168.") ? 0 : net.address.startsWith("10.") ? 1 : 2;
                    ranked.push({ rank, url: `${protocol}://${net.address}:${port}` });
                }
            }
            ranked.sort((a, b) => a.rank - b.rank);
        }
        return { lan, urls: ranked.map((r) => r.url) };
    }
    // ─── Letting another device in ────────────────────────────────────────────
    /** GET and POST /api/pair are for the page on this computer; /api/pair/enter is where the other device types the code. */
    async handlePairing(req, res, path) {
        const reply = (status, body, headers = {}) => {
            res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
            res.end(JSON.stringify(body));
        };
        if (!this.isSameOriginControlRequest(req))
            return reply(403, { problem: "Only the app itself can do that." });
        if (path === "/api/pair") {
            // Never to another website open in this browser, nor to one that points its own name at this computer.
            if (!this.isThisComputer(req) || !["same-origin", undefined].includes(req.headers["sec-fetch-site"]))
                return reply(403, { problem: "The code only shows on the computer itself." });
            if (req.method === "POST")
                this.pairing.renew();
            else if (req.method !== "GET")
                return reply(405, { problem: "Use GET or POST." });
            const { urls } = this.networkAddresses();
            const open = !this.surfaceToken;
            return reply(200, { addresses: urls, ...(open || !urls.length ? { code: null, seconds: 0 } : this.pairing.shown()), open, waiting: this.pairing.waiting });
        }
        if (req.method !== "POST" || !this.surfaceToken)
            return reply(405, { problem: "There is no code to enter here." });
        let given = "";
        try {
            given = JSON.parse(await this.readBody(req, 1000)).code;
        }
        catch {
            return reply(400, { problem: "That did not arrive. Try again." });
        }
        const headset = isHeadset(req), answer = this.pairing.enter(given);
        if (answer === "in") {
            log(`${headset ? "A headset" : "A device"} was let in with the code`);
            this.tellThisComputer({ type: "pair:done", headset });
            return reply(200, { in: true }, { "Set-Cookie": this.accessCookie(req) });
        }
        if (answer !== "wrong")
            this.askForCode(headset);
        const left = this.pairing.left;
        return reply(answer === "closed" ? 423 : 403, {
            in: false,
            problem: answer === "wrong" ? `That is not the code. ${left} ${left === 1 ? "try" : "tries"} left.`
                : answer === "expired" ? "That code has run out. There is a new one on your computer."
                    : "Too many wrong codes. Press New code on your computer, then enter that one.",
        });
    }
    /** Somebody is at the door: the code comes up on this computer by itself. */
    askForCode(headset) {
        this.pairing.ask(headset);
        const { code } = this.pairing.shown();
        this.tellThisComputer({ type: "pair:asked", headset });
        // With nobody's page to show it on, or no screen at all, the console is where to look.
        const loopback = ["127.0.0.1", "localhost", "::1"].includes(String(this.options.host ?? "127.0.0.1"));
        if (code && (process.stdout.isTTY || !loopback))
            console.log(`\n  \x1b[32mCode:\x1b[0m    \x1b[1m${spaced(code)}\x1b[0m  (${headset ? "a headset" : "a device"} is asking to connect)\n`);
    }
    tellThisComputer(msg) {
        for (const [ws, client] of this.clients) {
            if (client.here)
                this.send(ws, msg);
        }
    }
    /** From this machine, and by its own name: a website can make its name point here, but not call itself localhost. */
    isThisComputer(req) {
        return isLoopback(req) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(req.headers.host ?? ""));
    }
    /** Kept for as long as browsers allow, so a device types a code once. */
    accessCookie(req) {
        const secure = this.isHttps || req.socket?.encrypted ? "; Secure" : "";
        return `ws_access=${encodeURIComponent(this.surfaceToken)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000${secure}`;
    }
    secretMatches(candidate) {
        if (!this.surfaceToken || typeof candidate !== "string")
            return false;
        const expected = Buffer.from(this.surfaceToken);
        const received = Buffer.from(candidate);
        return expected.length === received.length && timingSafeEqual(expected, received);
    }
    requestHasSurfaceAccess(req) {
        // This machine's own browser is trusted; the token guards LAN access (headsets). Its own name counts
        // too: a website can make its address point at this computer, and would then look like our own page.
        if (this.isThisComputer(req))
            return true;
        if (!this.surfaceToken)
            return !isLoopback(req);
        const authorization = String(req.headers.authorization ?? "");
        if (authorization.startsWith("Bearer ") && this.secretMatches(authorization.slice(7).trim()))
            return true;
        const cookies = String(req.headers.cookie ?? "").split(";");
        for (const raw of cookies) {
            const [name, ...rest] = raw.trim().split("=");
            if (name !== "ws_access")
                continue;
            try {
                if (this.secretMatches(decodeURIComponent(rest.join("="))))
                    return true;
            }
            catch { /* malformed cookie */ }
        }
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        return this.secretMatches(url.searchParams.get("access") ?? "");
    }
    authorizeSurfaceRequest(req, res) {
        if (!this.surfaceToken) {
            if (this.requestHasSurfaceAccess(req))
                return true;
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
            res.end("Open this at localhost.");
            return false;
        }
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const bootstrapToken = url.searchParams.get("access") ?? "";
        if (this.secretMatches(bootstrapToken)) {
            url.searchParams.delete("access");
            const location = `${url.pathname}${url.search}` || "/";
            res.writeHead(303, {
                "Location": location,
                "Set-Cookie": this.accessCookie(req),
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
            });
            res.end();
            return false;
        }
        if (this.requestHasSurfaceAccess(req))
            return true;
        const page = req.method === "GET" && /text\/html/.test(String(req.headers.accept ?? ""));
        res.writeHead(401, {
            "Content-Type": `text/${page ? "html" : "plain"}; charset=utf-8`,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            ...(page ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'" } : {}),
        });
        if (page)
            this.askForCode(isHeadset(req));
        res.end(page ? codePage(this.options.port) : "This device has not been let in yet. Open the address in a browser and enter the code.");
        return false;
    }
    // ─── Whisper Transcription ────────────────────────────────────────────────
    async handleTranscribe(req, res) {
        const apiKey = process.env["WORKSTATION_OPENAI_API_KEY"]?.trim() ||
            process.env["OPENAI_API_KEY"]?.trim() ||
            "";
        if (!apiKey) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                error: "OpenAI Whisper transcription requires WORKSTATION_OPENAI_API_KEY (or OPENAI_API_KEY). LLM traffic uses the entity inference gateway separately.",
            }));
            return;
        }
        try {
            const chunks = [];
            for await (const chunk of req) {
                chunks.push(chunk);
            }
            const body = Buffer.concat(chunks);
            const boundary = this.extractBoundary(req.headers["content-type"] ?? "");
            const audioData = this.extractFileFromMultipart(body, boundary);
            if (!audioData) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "No audio data received" }));
                return;
            }
            const whisperForm = new FormData();
            const arrayBuf = audioData.buffer.buffer.slice(audioData.buffer.byteOffset, audioData.buffer.byteOffset + audioData.buffer.byteLength);
            whisperForm.append("file", new Blob([arrayBuf], { type: "audio/webm" }), audioData.filename);
            whisperForm.append("model", "whisper-1");
            whisperForm.append("language", "en");
            const whisperRes = await fetch("https://api.openai.com/v1/audio/transcriptions", {
                method: "POST",
                headers: { Authorization: `Bearer ${apiKey}` },
                body: whisperForm,
            });
            if (!whisperRes.ok) {
                const errBody = await whisperRes.text();
                logError("Whisper API error:", whisperRes.status, errBody);
                res.writeHead(502, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Transcription failed" }));
                return;
            }
            const result = await whisperRes.json();
            log(`Transcribed: "${result.text}"`);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ text: result.text }));
        }
        catch (e) {
            logError("Transcription error:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Internal error" }));
        }
    }
    extractBoundary(contentType) {
        const match = contentType.match(/boundary=(.+)/);
        return match ? match[1].trim() : "";
    }
    extractFileFromMultipart(body, boundary) {
        const str = body.toString("latin1");
        const parts = str.split(`--${boundary}`);
        for (const part of parts) {
            const headerEnd = part.indexOf("\r\n\r\n");
            if (headerEnd === -1)
                continue;
            const headers = part.slice(0, headerEnd);
            if (!headers.includes("name=\"audio\""))
                continue;
            const filenameMatch = headers.match(/filename="([^"]+)"/);
            const filename = filenameMatch ? filenameMatch[1] : "recording.webm";
            const dataStart = headerEnd + 4;
            let dataEnd = part.length;
            if (part.endsWith("\r\n"))
                dataEnd -= 2;
            const audioSlice = body.subarray(str.indexOf(part) + dataStart, str.indexOf(part) + dataEnd);
            return { buffer: audioSlice, filename };
        }
        return null;
    }
    // ─── Shell Creation ───────────────────────────────────────────────────────
    /** Answer a change to an agent: refused from other sites, with the reason when it does not work. */
    async change(req, res, run) {
        const reply = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
        if (!this.isSameOriginControlRequest(req))
            return reply(403, { error: "Agents can only be changed from the workstation itself." });
        try {
            reply(200, (await run()) ?? {});
        }
        catch (e) {
            const code = e?.code;
            const known = e instanceof FileProblem || e?.at || e?.line || ["invalid", "conflict", "missing", "large"].includes(code);
            if (!known && !(e instanceof SyntaxError))
                logError("Changing an agent failed:", e);
            reply(code === "missing" ? 404 : ["conflict", "exists"].includes(code) ? 409 : 400, {
                error: String(e?.message ?? e).slice(0, 400), at: e?.at ?? null, line: e?.line ?? null, code: typeof code === "string" ? code : null,
            });
        }
    }
    async handleCreateShell(req, res) {
        return this.change(req, res, async () => {
            const body = JSON.parse((await this.readBody(req)).slice(0, 20_000) || "{}");
            // Without a wish it gets the body of the agent that comes with the app.
            const from = body.from === undefined ? [...SHIPPED].find((s) => shellFile(join(resolve(this.options.shellsDir), s))) ?? null : body.from;
            const { slug, name } = await this.bodies.create(body.name, { from, voice: body.voice, description: body.description });
            const choice = !body.voice && from ? this.voices.state.choices[from] : null;
            if (choice)
                await this.voices.choose(slug, choice).catch(() => { });
            log(`Agent created: ${slug} (${name})`);
            const shell = await loadShellDefinition(join(resolve(this.options.shellsDir), slug));
            return { slug, name, description: shell.description ?? "", voice: shell.voice.voice, bindingType: shell.binding.type };
        });
    }
    async handleListShells(_req, res) {
        try {
            const shellsRoot = resolve(this.options.shellsDir);
            const entries = await readdir(shellsRoot, { withFileTypes: true });
            const shells = [];
            for (const entry of entries) {
                const dir = join(shellsRoot, entry.name);
                if (!entry.isDirectory() || !shellFile(dir))
                    continue;
                try {
                    const shell = await loadShellDefinition(dir);
                    shells.push({
                        slug: entry.name,
                        name: shell.name || entry.name,
                        description: shell.description ?? "",
                        binding: shell.binding.type,
                        voice: shell.voice.provider,
                        behaviors: shell.behaviorPack.length,
                        shipped: SHIPPED.has(entry.name),
                    });
                }
                catch (e) {
                    logError(`Agent "${entry.name}" cannot be read:`, e?.message ?? e);
                }
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ shells }));
        }
        catch (e) {
            logError("Error listing shells:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to list shells" }));
        }
    }
    // ─── Chat History ─────────────────────────────────────────────────────────
    chatDir(shellSlug) {
        return join(resolve(this.options.shellsDir), shellSlug, "chats");
    }
    async handleListChats(res, shellSlug) {
        try {
            const dir = this.chatDir(shellSlug);
            if (!existsSync(dir)) {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ chats: [] }));
                return;
            }
            const files = await readdir(dir);
            const chats = [];
            const shellName = await loadShellDefinition(join(resolve(this.options.shellsDir), shellSlug)).then((shell) => shell.name || shellSlug, () => shellSlug);
            for (const f of files) {
                if (!f.endsWith(".json"))
                    continue;
                try {
                    const raw = await readFile(join(dir, f), "utf-8");
                    const data = JSON.parse(raw);
                    const msgs = data.messages ?? [];
                    const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
                    const preview = lastMsg ? (lastMsg.text ?? "").slice(0, 80) : "";
                    chats.push({
                        id: f.replace(".json", ""),
                        title: data.title ?? "Untitled",
                        createdAt: data.createdAt ?? "",
                        messageCount: msgs.length,
                        lastMessage: preview,
                        shellSlug,
                        shellName,
                    });
                }
                catch { /* skip corrupt files */ }
            }
            chats.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ chats }));
        }
        catch (e) {
            logError("Error listing chats:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to list chats" }));
        }
    }
    async handleGetChat(res, shellSlug, chatId) {
        try {
            const filePath = join(this.chatDir(shellSlug), `${chatId}.json`);
            if (!existsSync(filePath)) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Chat not found" }));
                return;
            }
            const raw = await readFile(filePath, "utf-8");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(raw);
        }
        catch (e) {
            logError("Error reading chat:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to read chat" }));
        }
    }
    async handleSaveChat(req, res, shellSlug) {
        try {
            const chunks = [];
            for await (const chunk of req)
                chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
            const dir = this.chatDir(shellSlug);
            await mkdir(dir, { recursive: true });
            const id = body.id ?? randomBytes(8).toString("hex");
            const chat = {
                id,
                title: body.title ?? this.generateChatTitle(body.messages ?? []),
                createdAt: body.createdAt ?? new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                messages: body.messages ?? [],
            };
            await writeFile(join(dir, `${id}.json`), JSON.stringify(chat, null, 2), "utf-8");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id, title: chat.title }));
        }
        catch (e) {
            logError("Error saving chat:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to save chat" }));
        }
    }
    async handleDeleteChat(res, shellSlug, chatId) {
        try {
            const filePath = join(this.chatDir(shellSlug), `${chatId}.json`);
            if (!existsSync(filePath)) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Chat not found" }));
                return;
            }
            await rm(filePath);
            res.writeHead(204);
            res.end();
        }
        catch (e) {
            logError("Error deleting chat:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to delete chat" }));
        }
    }
    generateChatTitle(messages) {
        const firstUser = messages.find((m) => m.role === "user");
        if (firstUser?.text) {
            const trimmed = firstUser.text.slice(0, 50);
            return trimmed.length < firstUser.text.length ? trimmed + "…" : trimmed;
        }
        return new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    }
    async handleShellConfig(req, res) {
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const slug = url.searchParams.get("shell") ?? this.defaultShellSlug;
        if (!slug) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "No shell specified and no default available" }));
            return;
        }
        try {
            const content = await readFile(shellFile(join(resolve(this.options.shellsDir), basename(slug))), "utf-8");
            res.writeHead(200, { "Content-Type": "text/yaml; charset=utf-8" });
            res.end(content);
        }
        catch {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "shell.yaml not found" }));
        }
    }
    // ─── Shell CRUD ─────────────────────────────────────────────────────────────
    async handleGetShell(res, slug) {
        const shellDir = join(resolve(this.options.shellsDir), slug);
        try {
            const shell = await loadShellDefinition(shellDir);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ slug, ...shell }));
        }
        catch {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: `Shell "${slug}" not found` }));
        }
    }
    async handleUpdateShell(req, res, slug) {
        return this.change(req, res, async () => {
            const text = await this.readBody(req);
            const saved = await this.bodies.write(slug, text, null, { force: true });
            await this.showBody(slug, saved);
            return { slug, name: saved.after.name };
        });
    }
    async handleDeleteShell(req, res, slug) {
        return this.change(req, res, async () => {
            await this.bodies.remove(slug);
            if (this.defaultShellSlug === slug)
                this.defaultShellSlug = this.detectDefaultShell();
            log(`Agent removed: ${slug}`);
            return { removed: slug };
        });
    }
    // ─── The Agent Editor ───────────────────────────────────────────────────────
    /** Every file of an agent through one door: its body from here, its mind from its own service. */
    async handleAgentFiles(req, res, slug) {
        return this.change(req, res, async () => {
            const raw = await this.readBody(req);
            if (raw.length > 4_000_000)
                throw new FileProblem("This is too long to keep. The limit is 1 MB.");
            const ask = JSON.parse(raw || "{}");
            if (ask.op === "list") {
                const definition = await loadShellDefinition(join(resolve(this.options.shellsDir), slug));
                const body = {
                    files: [await this.bodies.describe(slug)],
                    body: { ...definition, voice: await this.voiceOf(slug) }, models: await this.bodies.models(slug), behaviors: await this.bodies.behaviors(),
                    shipped: SHIPPED.has(slug), mind: definition.binding.type, state: null, offline: "",
                };
                if (body.mind !== "entity")
                    return body;
                try {
                    const mind = await this.agentService(slug).agentFiles(ask);
                    return { ...body, files: [...mind.files, ...body.files], state: mind.state };
                }
                catch (e) {
                    return { ...body, offline: String(e?.message ?? e).slice(0, 300) };
                }
            }
            if (ask.file !== "body")
                return this.agentService(slug).agentFiles(ask);
            switch (ask.op) {
                case "read": return this.bodies.read(slug);
                case "original": return this.bodies.original(slug);
                case "history": return { versions: await this.bodies.history(slug) };
                case "past": return this.bodies.past(slug, String(ask.which ?? ""));
                case "check": return { notes: (await this.bodies.check(slug, String(ask.text ?? ""))).notes };
                case "write":
                case "reset": {
                    if (ask.op === "write" && typeof ask.text !== "string")
                        throw new FileProblem("There is nothing to save.");
                    const saved = ask.op === "write"
                        ? await this.bodies.write(slug, ask.text, String(ask.version ?? ""), { force: ask.force === true })
                        : await this.bodies.reset(slug);
                    const changed = await this.showBody(slug, saved);
                    const { before: _b, after: _a, ...answer } = saved;
                    return { ...answer, changed, restart: [], later: false };
                }
            }
            throw new FileProblem("Unknown request.");
        });
    }
    /** The connection to the service behind an agent, through any open session of its. */
    agentService(slug) {
        const open = [...this.clients.values(), ...this.sessions.values()].filter((c) => typeof c.binding?.agentFiles === "function");
        const client = open.find((c) => c.shellSlug === slug) ?? open[0];
        if (!client)
            throw new Error("The agent is not connected yet.");
        return client.binding;
    }
    /** Show an edited body to everyone looking at it, without ending their conversation if it can stay. */
    async showBody(slug, { before, after }) {
        const changed = whatChanged(before, after);
        if (JSON.stringify(before?.voice) !== JSON.stringify(after?.voice) && this.voices.state.choices[slug]) {
            delete this.voices.state.choices[slug]; // written into the file after it was picked in the list
            await this.voices.save();
        }
        await this.refreshVoices(slug);
        for (const [ws, client] of this.clients) {
            if (client.shellSlug !== slug || !after)
                continue;
            if (changed === "body")
                this.send(ws, { type: "shell:config", shell: { ...this.shellForPage(slug, after), behaviors: client.behaviors } });
            else if (changed === "session")
                this.send(ws, { type: "shell:changed", slug });
        }
        return changed;
    }
    shellForPage(slug, shell) {
        return {
            slug, name: shell.name, model: shell.model, scale: shell.scale, animationPack: shell.animationPack,
            motion: shell.motion ?? null, look: shell.look ?? null, behaviorPack: shell.behaviorPack,
        };
    }
    // ─── Agent Messaging ────────────────────────────────────────────────────────
    createShellBinding(shell, sessionId, shellSlug, arBridge) {
        if (isEntityBinding(shell.binding)) {
            return new ResilientBinding(() => this.createEntityBinding(shell, sessionId, shellSlug, arBridge), sessionId);
        }
        return createBinding(resolveentityBinding(shell.binding));
    }
    createEntityBinding(shell, sessionId, shellSlug, arBridge) {
        {
            const cfg = resolveEntityBridgeConfig(shell.binding);
            const arMd = arBridge != null
                ? buildArCognitionContextMarkdown({
                    shellSlug,
                    shell,
                    resolvedBehaviors: arBridge.resolvedBehaviors,
                    bindingSystemPrompt: arBridge.bindingSystemPrompt,
                })
                : "";
            return new EntityBridgeBinding({
                ...cfg,
                arCognitionContextMarkdown: arMd || undefined,
                brainConfig: runtimeBrainConfig(this.brainConfig) || undefined,
            }, {
                sessionId,
                shellName: shell.name,
                shellSlug,
            });
        }
    }
    async handleShellMessage(req, res, slug) {
        const shellDir = join(resolve(this.options.shellsDir), slug);
        if (!shellFile(shellDir)) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: `Shell "${slug}" not found` }));
            return;
        }
        try {
            const body = JSON.parse(await this.readBody(req));
            const text = body.text?.trim();
            if (!text) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "\"text\" is required" }));
                return;
            }
            let sessionId = typeof body.session === "string" ? body.session.trim() : undefined;
            let session = sessionId ? this.sessions.get(sessionId) : undefined;
            if (!session || session.shellSlug !== slug) {
                const shell = await loadShellDefinition(shellDir);
                if (!sessionId)
                    sessionId = randomBytes(16).toString("hex");
                let voice;
                try {
                    voice = this.voices.engine(this.voices.profileFor(slug, shell.voice));
                }
                catch {
                    voice = { synthesize: async () => ({ audioBase64: "" }) };
                }
                const memory = shell.memory ? new MemoryManager(join(shellDir, shell.memory.path)) : null;
                const behaviorsDir = join(resolve(this.options.shellsDir), "..", "behaviors");
                let resolvedBehaviors = [];
                try {
                    const inlineBehaviors = parseInlineBehaviors(shell["behaviors"]);
                    resolvedBehaviors = await loadBehaviors(shell.behaviorPack, inlineBehaviors, behaviorsDir);
                }
                catch (e) {
                    logError(`API: failed to load behaviors for "${slug}":`, e);
                }
                let systemPrompt = shell.binding.system ?? "";
                if (memory) {
                    const memoryContext = await memory.loadContext();
                    if (memoryContext)
                        systemPrompt += `\n\n## Memory\n${memoryContext}`;
                }
                const binding = this.createShellBinding(shell, sessionId, slug, isEntityBinding(shell.binding)
                    ? { resolvedBehaviors, bindingSystemPrompt: systemPrompt }
                    : undefined);
                await binding.start(systemPrompt);
                session = { binding, voice, memory, shellSlug: slug, lastActivity: Date.now() };
                this.sessions.set(sessionId, session);
                log(`API session created: ${sessionId} (shell "${slug}")`);
            }
            session.lastActivity = Date.now();
            const event = {
                type: "event:user_speech",
                text,
                isFinal: true,
                timestamp: Date.now(),
                sessionId: sessionId,
            };
            const actions = await session.binding.handleEvent(event);
            const cleanActions = actions.map((a) => {
                if (a.type === "action:speak") {
                    const { audioData, visemes, ...rest } = a;
                    return rest;
                }
                return a;
            });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ session: sessionId, actions: cleanActions }));
        }
        catch (e) {
            logError("Error in shell message:", e);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Failed to process message" }));
        }
    }
    cleanupSessions() {
        const maxAge = 5 * 60 * 1000;
        const now = Date.now();
        for (const [id, session] of this.sessions) {
            if (now - session.lastActivity > maxAge) {
                session.binding.stop().catch(() => { });
                this.sessions.delete(id);
                log(`API session expired: ${id}`);
            }
        }
    }
    async readBody(req, most = Infinity) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > most)
                throw new Error("Too much");
            chunks.push(chunk);
        }
        return Buffer.concat(chunks).toString("utf-8");
    }
    handleGetBrain(res) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            config: publicBrainConfig(this.brainConfig),
            providers: BRAIN_PROVIDERS,
        }));
    }
    isSameOriginControlRequest(req) {
        const origin = req.headers.origin;
        if (!origin)
            return true;
        try {
            return new URL(origin).host === req.headers.host;
        }
        catch {
            return false;
        }
    }
    /** Permissions, spending and quiet hours live with the agent; this only passes them on. */
    async handleAgentSettings(req, res) {
        const reply = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
        if (req.method === "PUT" && !this.isSameOriginControlRequest(req))
            return reply(403, { error: "These settings are same-origin only." });
        try {
            const changes = req.method === "PUT" ? JSON.parse((await this.readBody(req)).slice(0, 20_000) || "{}") : null;
            const binding = [...this.clients.values(), ...this.sessions.values()]
                .map((client) => client.binding).find((b) => typeof b?.agentSettings === "function");
            if (!binding)
                return reply(503, { error: "The agent is not connected yet." });
            reply(200, await binding.agentSettings(changes));
        }
        catch (error) {
            reply(400, { error: String(error?.message ?? error).slice(0, 300) });
        }
    }
    /** The wallet and the services on Base. The sign-in comes back to this computer, so it can only start here. */
    async handleBase(req, res) {
        const reply = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
        if (!this.isSameOriginControlRequest(req))
            return reply(403, { error: "These settings are same-origin only." });
        try {
            const what = req.method === "POST" ? String(JSON.parse(await this.readBody(req, 1000)).do ?? "") : "";
            if (what === "connect" && !this.isThisComputer(req))
                return reply(403, { error: "Connect the wallet on the computer itself, at localhost." });
            reply(200, await this.agentService(this.defaultShellSlug).agentBase(what));
        }
        catch (error) {
            reply(400, { error: String(error?.message ?? error).slice(0, 300) });
        }
    }
    async applyBrainConfig(config, { check = false, tryOnly = false } = {}) {
        const runtimeConfig = runtimeBrainConfig(config);
        const bindings = [];
        for (const [, client] of this.clients) {
            if (typeof client.binding.configureInference === "function")
                bindings.push(client.binding);
        }
        for (const [, session] of this.sessions) {
            if (typeof session.binding.configureInference === "function" && !bindings.includes(session.binding))
                bindings.push(session.binding);
        }
        if (bindings.length === 0)
            return { synced: false, status: null };
        let lastError = null;
        for (const binding of bindings) {
            try {
                if (tryOnly)
                    return { synced: false, status: await binding.tryInference(runtimeConfig) };
                const status = await binding.configureInference(runtimeConfig, check);
                for (const other of bindings)
                    other.brainConfig = runtimeConfig;
                return { synced: true, status };
            }
            catch (error) {
                lastError = error;
            }
        }
        throw lastError ?? new Error("No Entity bridge accepted the brain configuration.");
    }
    /** Everything that competes for this PC: the brain in use, loaded local models, the body engine, the GPU. */
    async handleGetCompute(res) {
        const [localModel, gpu] = await Promise.all([localModelStatus(), gpuStatus(), this.motionService.measure()]);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({
            brain: publicBrainConfig(this.brainConfig),
            localModel,
            gpu,
            motion: this.motionService.status(),
        }));
    }
    async handleComputeControl(req, res, action) {
        if (!this.isSameOriginControlRequest(req)) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "These controls are same-origin only." }));
            return;
        }
        try {
            const raw = await this.readBody(req);
            await action(JSON.parse(raw.slice(0, 4000) || "{}"));
        }
        catch (error) {
            res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: String(error?.message ?? error).slice(0, 300) }));
            return;
        }
        return this.handleGetCompute(res);
    }
    // ─── Voices ────────────────────────────────────────────────────────────────
    async handleVoices(res, action, changes) {
        const reply = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
        if (changes && !this.isSameOriginControlRequest(changes))
            return reply(403, { error: "Voice settings are same-origin only." });
        try {
            reply(200, await action());
        }
        catch (error) {
            reply(400, { error: String(error?.message ?? error).slice(0, 300) });
        }
    }
    async handleVoicePreview(res, provider, id) {
        try {
            const { type, bytes } = await this.voices.preview(provider, id);
            res.writeHead(200, { "Content-Type": type, "Content-Length": bytes.length, "Cache-Control": "private, max-age=3600" });
            res.end(bytes);
        }
        catch (error) {
            res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: String(error?.message ?? error).slice(0, 300) }));
        }
    }
    async voiceOf(slug) {
        const shell = await loadShellDefinition(join(resolve(this.options.shellsDir), slug));
        return describeVoice(this.voices.profileFor(slug, shell.voice));
    }
    /** Conversations already open switch to the new voice for their next sentence. */
    async refreshVoices(slug) {
        for (const client of [...this.clients.values(), ...this.sessions.values()]) {
            if (!client.shellSlug || (slug && client.shellSlug !== slug))
                continue;
            try {
                const shell = await loadShellDefinition(join(resolve(this.options.shellsDir), client.shellSlug));
                client.voice = this.voices.engine(this.voices.profileFor(client.shellSlug, shell.voice));
            }
            catch (e) {
                logError(`Could not switch the voice of "${client.shellSlug}":`, e);
            }
        }
    }
    async handleUpdateBrain(req, res, tryOnly = false) {
        if (!this.isSameOriginControlRequest(req)) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Brain settings are same-origin only." }));
            return;
        }
        try {
            const raw = await this.readBody(req);
            if (Buffer.byteLength(raw, "utf8") > 24_000)
                throw new Error("Brain settings payload is too large.");
            const input = JSON.parse(raw || "{}");
            const { installed } = await localModelStatus();
            const config = normalizeBrainConfig(input, this.brainConfig, {
                localEmbedding: installed.some((m) => /^nomic-embed-text(:|$)/.test(m.name)),
            });
            const applied = await this.applyBrainConfig(config, { check: true, tryOnly });
            if (tryOnly) {
                res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
                res.end(JSON.stringify({ ok: true, ...applied }));
                return;
            }
            await saveBrainConfig(this.options.shellsDir, config);
            this.brainConfig = config;
            this.motionService.brainChanged();
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ config: publicBrainConfig(config), ...applied }));
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "Could not update the brain.";
            res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: message.slice(0, 400) }));
        }
    }
    // ─── OpenAPI Spec ──────────────────────────────────────────────────────────
    handleOpenApiSpec(res) {
        const spec = {
            openapi: "3.0.3",
            info: {
                title: "Workstation API",
                version: "1.0.0",
                description: "Spatial AI shells — create, manage, and message shells programmatically.",
            },
            paths: {
                "/api/shells": {
                    get: {
                        summary: "List all shells",
                        operationId: "listShells",
                        responses: {
                            "200": {
                                description: "Array of shell summaries",
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                shells: { type: "array", items: { $ref: "#/components/schemas/ShellSummary" } },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    post: {
                        summary: "Create a new shell",
                        operationId: "createShell",
                        requestBody: {
                            required: true,
                            content: { "application/json": { schema: { $ref: "#/components/schemas/CreateShellRequest" } } },
                        },
                        responses: {
                            "201": {
                                description: "Shell created",
                                content: { "application/json": { schema: { $ref: "#/components/schemas/ShellCreated" } } },
                            },
                            "400": { description: "Invalid input" },
                            "409": { description: "Shell already exists" },
                        },
                    },
                },
                "/api/shells/{slug}": {
                    get: {
                        summary: "Get shell configuration",
                        operationId: "getShell",
                        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
                        responses: {
                            "200": {
                                description: "Full shell definition as JSON",
                                content: { "application/json": { schema: { $ref: "#/components/schemas/ShellDefinition" } } },
                            },
                            "404": { description: "Shell not found" },
                        },
                    },
                    put: {
                        summary: "Replace shell configuration (YAML body)",
                        operationId: "updateShell",
                        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
                        requestBody: {
                            required: true,
                            description: "Full shell.yaml content",
                            content: { "text/yaml": { schema: { type: "string" } } },
                        },
                        responses: {
                            "200": {
                                description: "Shell updated",
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: { slug: { type: "string" }, name: { type: "string" } },
                                        },
                                    },
                                },
                            },
                            "404": { description: "Shell not found" },
                        },
                    },
                    delete: {
                        summary: "Delete a shell",
                        operationId: "deleteShell",
                        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
                        responses: {
                            "204": { description: "Shell deleted" },
                            "404": { description: "Shell not found" },
                        },
                    },
                },
                "/api/shells/{slug}/message": {
                    post: {
                        summary: "Send a message to a shell agent",
                        operationId: "sendMessage",
                        description: "Stateless HTTP messaging. Send text, receive spatial actions. " +
                            "Include a session ID for multi-turn conversation; omit to start fresh. " +
                            "Sessions expire after 5 minutes of inactivity.",
                        parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
                        requestBody: {
                            required: true,
                            content: {
                                "application/json": {
                                    schema: {
                                        type: "object",
                                        required: ["text"],
                                        properties: {
                                            text: { type: "string", description: "The message to send" },
                                            session: {
                                                type: "string",
                                                description: "Session ID for multi-turn conversation. Omit to start a new session.",
                                            },
                                        },
                                    },
                                },
                            },
                        },
                        responses: {
                            "200": {
                                description: "Agent response",
                                content: {
                                    "application/json": {
                                        schema: {
                                            type: "object",
                                            properties: {
                                                session: { type: "string", description: "Session ID — reuse in subsequent requests" },
                                                actions: {
                                                    type: "array",
                                                    items: { $ref: "#/components/schemas/SpatialAction" },
                                                    description: "Spatial actions produced by the agent (text-only, no audio binary)",
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                            "400": { description: "Missing text field" },
                            "404": { description: "Shell not found" },
                        },
                    },
                },
                "/api/transcribe": {
                    post: {
                        summary: "Transcribe audio via Whisper",
                        operationId: "transcribe",
                        requestBody: {
                            required: true,
                            content: { "multipart/form-data": { schema: { type: "object", properties: { audio: { type: "string", format: "binary" } } } } },
                        },
                        responses: {
                            "200": {
                                description: "Transcription result",
                                content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" } } } } },
                            },
                        },
                    },
                },
                "/api/openapi.json": {
                    get: {
                        summary: "OpenAPI specification",
                        operationId: "getOpenApiSpec",
                        responses: { "200": { description: "This specification" } },
                    },
                },
            },
            components: {
                schemas: {
                    ShellSummary: {
                        type: "object",
                        properties: {
                            slug: { type: "string" },
                            name: { type: "string" },
                            model: { type: "string" },
                        },
                    },
                    CreateShellRequest: {
                        type: "object",
                        required: ["name"],
                        properties: {
                            name: { type: "string" },
                            model: { type: "string", description: "LLM model identifier (default: gpt-4o)" },
                            voice: { type: "string", description: "TTS voice ID (default: echo)" },
                            personality: { type: "string", description: "Custom personality description" },
                        },
                    },
                    ShellCreated: {
                        type: "object",
                        properties: {
                            slug: { type: "string" },
                            name: { type: "string" },
                            model: { type: "string" },
                            voice: { type: "string" },
                            bindingType: { type: "string" },
                            path: { type: "string" },
                        },
                    },
                    ShellDefinition: {
                        type: "object",
                        description: "Full shell configuration (parsed from shell.yaml)",
                        properties: {
                            slug: { type: "string" },
                            name: { type: "string" },
                            description: { type: "string" },
                            model: { type: "string" },
                            scale: { type: "number" },
                            animationPack: { type: "string" },
                            behaviorPack: { type: "array", items: { type: "string" } },
                            voice: { type: "object" },
                            binding: { type: "object" },
                            memory: { type: "object" },
                        },
                    },
                    SpatialAction: {
                        type: "object",
                        description: "An action produced by the shell agent",
                        properties: {
                            type: {
                                type: "string",
                                enum: [
                                    "action:speak",
                                    "action:emote",
                                    "action:gesture",
                                    "action:move_to",
                                    "action:look_at",
                                    "action:show_panel",
                                    "action:hide_panel",
                                    "action:set_mode",
                                    "action:go_idle",
                                ],
                            },
                            text: { type: "string", description: "Speech text (action:speak)" },
                            emotion: { type: "string", description: "Emotion name (action:emote)" },
                            gesture: { type: "string", description: "Gesture name (action:gesture)" },
                        },
                    },
                },
            },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(spec, null, 2));
    }
    // ─── Workspace content: environments and the store catalog ────────────────
    workspaceDir(name) {
        return resolve(this.options.shellsDir, "..", name);
    }
    async serveFromDir(dir, relative, res) {
        const root = resolve(dir);
        const filePath = resolve(root, relative);
        const rel = relativePath(root, filePath);
        if (rel.startsWith("..") || isAbsolute(rel)) {
            res.writeHead(403, { "Content-Type": "text/plain" });
            res.end("Forbidden");
            return;
        }
        await this.serveFile(filePath, extname(filePath), res);
    }
    async handleListEnvironments(res) {
        const dir = this.workspaceDir("environments");
        const environments = [];
        try {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                if (!entry.isDirectory())
                    continue;
                const file = join(dir, entry.name, "environment.json");
                if (!existsSync(file))
                    continue;
                try {
                    const env = JSON.parse(readFileSync(file, "utf-8"));
                    environments.push({
                        slug: entry.name,
                        name: String(env.name ?? entry.name),
                        description: String(env.description ?? ""),
                        hasModel: Boolean(env.model),
                        anchors: Array.isArray(env.anchors) ? env.anchors.length : 0,
                    });
                }
                catch (e) {
                    logError(`Bad environment.json in ${entry.name}:`, e);
                }
            }
        }
        catch { /* no environments directory */ }
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ environments }));
    }
    async handleStoreCatalog(res) {
        const file = join(this.workspaceDir("store"), "catalog.json");
        let catalog = { items: [] };
        try {
            catalog = JSON.parse(readFileSync(file, "utf-8"));
        }
        catch { /* empty store */ }
        // Mark what is already installed locally.
        const installed = new Set();
        for (const kind of ["environments", "shells"]) {
            try {
                for (const entry of readdirSync(this.workspaceDir(kind), { withFileTypes: true })) {
                    if (entry.isDirectory())
                        installed.add(`${kind}/${entry.name}`);
                }
            }
            catch { /* none */ }
        }
        const items = (catalog.items ?? []).map((item) => ({
            ...item,
            installed: item.installPath ? installed.has(item.installPath) : Boolean(item.builtin),
        }));
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ...catalog, items }));
    }
    // ─── Shell Asset Serving (models, textures, etc.) ─────────────────────────
    async serveShellAsset(pathname, res) {
        const resolvedShellsDir = resolve(this.options.shellsDir);
        let filePath;
        if (pathname.startsWith("/shells/")) {
            filePath = join(resolvedShellsDir, pathname.slice("/shells/".length));
        }
        else if (pathname.startsWith("/models/") && this.defaultShellSlug) {
            filePath = join(resolvedShellsDir, this.defaultShellSlug, pathname.slice(1));
        }
        else {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Not Found");
            return;
        }
        if (!filePath.startsWith(resolvedShellsDir)) {
            res.writeHead(403, { "Content-Type": "text/plain" });
            res.end("Forbidden");
            return;
        }
        const ext = extname(filePath);
        await this.serveFile(filePath, ext, res);
    }
    // ─── Static File Serving ──────────────────────────────────────────────────
    async handleStaticFile(pathname, res) {
        const { staticDir } = this.options;
        if (!staticDir) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Not Found");
            return;
        }
        try {
            const ext = extname(pathname);
            const resolvedDir = resolve(staticDir);
            if (pathname === "/" || ext === "") {
                const filePath = join(resolvedDir, "index.html");
                await this.serveFile(filePath, ".html", res);
                return;
            }
            const filePath = join(resolvedDir, pathname);
            if (!filePath.startsWith(resolvedDir)) {
                res.writeHead(403, { "Content-Type": "text/plain" });
                res.end("Forbidden");
                return;
            }
            try {
                const fileStat = await stat(filePath);
                if (!fileStat.isFile()) {
                    const fallback = join(resolvedDir, "index.html");
                    await this.serveFile(fallback, ".html", res);
                    return;
                }
            }
            catch {
                const fallback = join(resolvedDir, "index.html");
                await this.serveFile(fallback, ".html", res);
                return;
            }
            await this.serveFile(filePath, ext, res);
        }
        catch (e) {
            logError("HTTP request error:", e);
            res.writeHead(500, { "Content-Type": "text/plain" });
            res.end("Internal Server Error");
        }
    }
    async serveFile(filePath, ext, res) {
        try {
            const data = await readFile(filePath);
            const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
            // An update must show at the next load, not when a cache feels like it.
            const cache = [".html", ".js", ".css"].includes(ext) ? { "Cache-Control": "no-cache" } : {};
            res.writeHead(200, { "Content-Type": contentType, ...cache });
            res.end(data);
        }
        catch {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Not Found");
        }
    }
    // ─── WebSocket Connection Handling ──────────────────────────────────────────
    async handleConnection(ws, req) {
        if (!this.requestHasSurfaceAccess(req)) {
            ws.close(4401, "Surface authentication required");
            return;
        }
        const { shellsDir } = this.options;
        const sessionId = randomBytes(16).toString("hex");
        const reqUrl = new URL(req.url ?? "/ws", "http://localhost");
        const shellSlug = reqUrl.searchParams.get("shell") ?? this.defaultShellSlug;
        if (!shellSlug) {
            logError(`No shell available for session ${sessionId}`);
            ws.close(4000, "No shells available");
            return;
        }
        const shellDir = join(shellsDir, shellSlug);
        let shell;
        try {
            shell = await loadShellDefinition(shellDir);
        }
        catch (e) {
            logError(`Failed to load shell "${shellSlug}" for session ${sessionId}:`, e);
            ws.close(4001, `Shell "${shellSlug}" not found`);
            return;
        }
        let voice;
        try {
            voice = this.voices.engine(this.voices.profileFor(shellSlug, shell.voice));
        }
        catch (e) {
            logError(`Voice engine failed for "${shellSlug}", speech will be text-only:`, e);
            voice = { synthesize: async () => ({ audioBase64: "" }) };
        }
        const memory = shell.memory ? new MemoryManager(join(shellDir, shell.memory.path)) : null;
        const behaviorsDir = join(resolve(this.options.shellsDir), "..", "behaviors");
        let resolvedBehaviors = [];
        let behaviorRuntime = null;
        try {
            const inlineBehaviors = parseInlineBehaviors(shell["behaviors"]);
            resolvedBehaviors = await loadBehaviors(shell.behaviorPack, inlineBehaviors, behaviorsDir);
            if (resolvedBehaviors.length > 0) {
                behaviorRuntime = new BehaviorRuntime(resolvedBehaviors);
                log(`Loaded ${resolvedBehaviors.length} behaviors for "${shellSlug}"`);
            }
        }
        catch (e) {
            logError(`Failed to load behaviors for "${shellSlug}":`, e);
        }
        let systemPrompt = shell.binding.system ?? "";
        if (memory) {
            try {
                const memoryContext = await memory.loadContext();
                if (memoryContext) {
                    systemPrompt += `\n\n## Memory\n${memoryContext}`;
                }
            }
            catch (e) {
                logError(`Failed to load shell memory for "${shellSlug}":`, e);
            }
        }
        const binding = this.createShellBinding(shell, sessionId, shellSlug, isEntityBinding(shell.binding)
            ? { resolvedBehaviors, bindingSystemPrompt: systemPrompt }
            : undefined);
        const bindingReady = binding.start(systemPrompt);
        const client = { ws, binding, bindingReady, voice, memory, sessionId, behaviorRuntime, shellSlug, behaviors: resolvedBehaviors, here: this.isThisComputer(req) };
        this.clients.set(ws, client);
        if (binding instanceof ResilientBinding) {
            binding.onStatus = (connected, error) => this.send(ws, { type: "shell:entity", connected, error: error || undefined, bridge: process.env["WORKSTATION_ENTITY_BRIDGE_URL"] || null });
            bindingReady.then(() => binding.onStatus?.(binding.connected, binding.lastError)).catch(() => { });
        }
        log(`Client connected — session ${sessionId}, shell "${shellSlug}"`);
        const configMsg = {
            type: "shell:config",
            shell: { ...this.shellForPage(shellSlug, shell), behaviors: resolvedBehaviors },
        };
        log(`→ shell:config (session ${sessionId})`);
        this.send(ws, configMsg);
        if (client.here && this.pairing.waiting)
            this.send(ws, { type: "pair:asked", ...this.pairing.waiting });
        ws.on("message", (raw) => {
            this.handleMessage(client, raw).catch((e) => {
                logError(`Error handling message for session ${sessionId}:`, e);
            });
        });
        ws.on("close", () => {
            log(`Client disconnected — session ${sessionId}`);
            this.live?.closed(ws);
            binding.stop().catch((e) => {
                logError(`Error stopping binding for session ${sessionId}:`, e);
            });
            this.clients.delete(ws);
        });
        ws.on("error", (err) => {
            logError(`WebSocket error for session ${sessionId}:`, err);
        });
        // Wire proactive actions — autonomous agents can push spatial actions
        // without being prompted by a shell event.
        if (binding.onProactiveAction) {
            binding.onProactiveAction((actions) => {
                for (const action of actions) {
                    log(`→ ${action.type} [proactive] (session ${sessionId})`);
                    this.sendSpatialAction(client, action).catch((error) => {
                        this.sendError(ws, sessionId, error);
                    });
                }
            });
        }
        try {
            await bindingReady;
        }
        catch (e) {
            logError(`Failed to start binding for session ${sessionId}:`, e);
            ws.close();
            this.clients.delete(ws);
            return;
        }
    }
    async sendSpatialAction(client, action) {
        const { ws, sessionId } = client;
        // Only the command line may send these to the page.
        if (String(action?.type ?? "").startsWith("live:"))
            return;
        this.live?.toPage(action);
        if (action.type === "action:turn_cancelled") {
            client.deliveryEpoch = (client.deliveryEpoch ?? 0) + 1;
        }
        const deliveryEpoch = client.deliveryEpoch ?? 0;
        // Live tool actions and behavior results need the same server-side
        // adapters as buffered turn results before reaching the renderer.
        if (action.type === "action:generate_motion" && !this.motionProvider.configured) {
            // The usual case: the body is already moved by a live engine, which takes the words as they are.
            const seconds = Number(action.durationSeconds);
            const target = action.constraints?.rootTarget ?? "stationary";
            this.send(ws, createAction("action:body_motion", sessionId, {
                requestId: String(action.requestId ?? ""),
                prompt: String(action.prompt ?? "").slice(0, 300),
                durationSeconds: action.loop ? 30 : Math.max(0.5, Math.min(30, seconds > 0 ? seconds : 4)),
                travels: target !== "stationary",
            }));
            return;
        }
        if (action.type === "action:generate_motion") {
            this.send(ws, createAction("action:set_agent_state", sessionId, {
                state: "tool_running",
                message: "Generating motion on the spatial compute provider",
            }));
            try {
                const motionAction = await this.motionProvider.generate(action, sessionId);
                if (deliveryEpoch !== (client.deliveryEpoch ?? 0))
                    return;
                this.send(ws, motionAction);
            }
            catch (motionError) {
                if (deliveryEpoch === (client.deliveryEpoch ?? 0))
                    this.sendError(ws, sessionId, motionError);
            }
            finally {
                if (deliveryEpoch === (client.deliveryEpoch ?? 0))
                    this.send(ws, createAction("action:set_agent_state", sessionId, { state: "idle" }));
            }
            return;
        }
        if (action.type === "action:speak") {
            await this.synthesizeSpeech(action, client.voice, ws);
            if (deliveryEpoch !== (client.deliveryEpoch ?? 0))
                return;
        }
        this.send(ws, action);
    }
    // ─── Event Routing ──────────────────────────────────────────────────────────
    async handleMessage(client, raw) {
        const { ws, binding, sessionId, behaviorRuntime } = client;
        let event;
        try {
            event = JSON.parse(raw.toString());
            // Editing the scene does not involve the agent, or wait for it.
            if (this.live?.fromPage(ws, event))
                return;
            await client.bindingReady;
        }
        catch {
            logError(`Invalid JSON from session ${sessionId}`);
            return;
        }
        log(`← ${event.type} (session ${sessionId})`);
        if (event.type === "event:action_completed") {
            return;
        }
        if (event.type === "event:behavior_trigger" && behaviorRuntime) {
            await this.handleBehaviorTrigger(client, event);
            return;
        }
        try {
            const actions = await binding.handleEvent(event);
            for (const action of actions) {
                log(`→ ${action.type} (session ${sessionId})`);
                await this.sendSpatialAction(client, action);
            }
        }
        catch (e) {
            logError(`Error processing ${event.type} for session ${sessionId}:`, e);
            this.sendError(ws, sessionId, e);
        }
    }
    async handleBehaviorTrigger(client, event) {
        const { ws, binding, sessionId, behaviorRuntime } = client;
        if (!behaviorRuntime)
            return;
        const result = behaviorRuntime.handleTrigger(event, sessionId);
        if (!result)
            return;
        log(`⚡ behavior:${event.behaviorId} → ${result.type} (session ${sessionId})`);
        if (result.type === "action") {
            for (const action of result.actions) {
                log(`→ ${action.type} [behavior] (session ${sessionId})`);
                await this.sendSpatialAction(client, action);
            }
        }
        else if (result.type === "prompt") {
            if (binding.injectBehaviorPrompt) {
                try {
                    const actions = await binding.injectBehaviorPrompt(result.prompt, {
                        ...result.context,
                        sessionId,
                    });
                    for (const action of actions) {
                        log(`→ ${action.type} [deliberative] (session ${sessionId})`);
                        await this.sendSpatialAction(client, action);
                    }
                }
                catch (e) {
                    logError(`Deliberative behavior failed for session ${sessionId}:`, e);
                    this.sendError(ws, sessionId, e);
                }
            }
        }
    }
    async synthesizeSpeech(action, voice, ws) {
        try {
            // Never hold a reply back for long on the voice: send text if synthesis stalls.
            const result = await Promise.race([
                voice.synthesize(action.text),
                new Promise((_, reject) => setTimeout(() => reject(new Error("voice synthesis timed out")), 8000)),
            ]);
            action.audioData = result.audioBase64;
            action.visemes = result.visemes;
        }
        catch (e) {
            logError("Voice synthesis failed:", e);
            if (voice.provider !== "cartesia")
                return;
            // Say it in a free voice rather than not at all, and tell the user why it changed.
            if (ws)
                this.send(ws, { type: "shell:voice_problem", message: String(e?.message ?? e).slice(0, 200) });
            try {
                action.audioData = (await Promise.race([
                    createVoiceEngine({ provider: "edge", voice: "default" }).synthesize(action.text),
                    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), 6000)),
                ])).audioBase64;
            }
            catch { /* text only */ }
        }
    }
    sendError(ws, sessionId, e) {
        const msg = e instanceof Error ? e.message : String(e);
        let code = "internal_error";
        if (msg.includes("API error"))
            code = "api_error";
        else if (msg.includes("timeout") || msg.includes("ETIMEDOUT"))
            code = "api_timeout";
        else if (msg.includes("ECONNREFUSED") || msg.includes("offline"))
            code = "agent_offline";
        const errorAction = createAction("action:error", sessionId, {
            code,
            message: msg.slice(0, 200),
            retryAfterMs: code === "api_timeout" ? 5000 : undefined,
        });
        log(`→ action:error [${code}] (session ${sessionId})`);
        this.send(ws, errorAction);
    }
    send(ws, msg) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(msg));
        }
    }
}
/** What the routes will see. An address that cannot be read is treated as one that matters. */
function decodePath(url) {
    try {
        return decodeURIComponent(new URL(url ?? "/", "http://localhost").pathname);
    }
    catch {
        return "/api";
    }
}
function isLoopback(req) {
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(req.socket?.remoteAddress ?? ""));
}
function isHeadset(req) {
    return /OculusBrowser|Quest|Pico|Wolvic/i.test(String(req.headers["user-agent"] ?? ""));
}
function findOpenSSL() {
    const candidates = [
        "openssl",
        "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
        "C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe",
        "C:\\Windows\\System32\\openssl.exe",
    ];
    for (const cmd of candidates) {
        try {
            execSync(`"${cmd}" version`, { stdio: "pipe" });
            return cmd;
        }
        catch { /* not found */ }
    }
    return null;
}
function generateSelfSignedCert(host, cacheDir) {
    const tmpDir = join(tmpdir(), `workstation-cert-${randomBytes(4).toString("hex")}`);
    mkdirSync(tmpDir, { recursive: true });
    const keyPath = join(tmpDir, "key.pem");
    const certPath = join(tmpDir, "cert.pem");
    const subj = `/CN=workstation.local`;
    // SANs: localhost + bind host. When binding 0.0.0.0, include detected LAN IPv4s so
    // Quest/other LAN clients get a cert naming the address they actually typed.
    const ips = new Set(["127.0.0.1"]);
    if (host && host !== "0.0.0.0") {
        ips.add(host);
    }
    else {
        try {
            const nets = networkInterfaces();
            for (const list of Object.values(nets)) {
                for (const net of list || []) {
                    if (net.family === "IPv4" && !net.internal)
                        ips.add(net.address);
                }
            }
        }
        catch { /* best-effort */ }
    }
    const san = "subjectAltName=DNS:localhost,DNS:workstation.local," +
        [...ips].map((ip) => `IP:${ip}`).join(",");
    // Reuse the last certificate while the addresses are the same, so a headset
    // only has to accept the warning once.
    if (cacheDir) {
        try {
            if (readFileSync(join(cacheDir, "san.txt"), "utf-8") === san) {
                return { key: readFileSync(join(cacheDir, "key.pem"), "utf-8"), cert: readFileSync(join(cacheDir, "cert.pem"), "utf-8") };
            }
        }
        catch { /* first run */ }
    }
    const openssl = findOpenSSL();
    if (!openssl) {
        throw new Error("OpenSSL not found. Install openssl (Git for Windows includes it) and ensure it is on PATH.");
    }
    execSync(`"${openssl}" req -x509 -newkey rsa:2048 -keyout "${keyPath}" -out "${certPath}" ` +
        `-days 365 -nodes -sha256 -subj "${subj}" -addext "${san}"`, { stdio: "pipe" });
    const key = readFileSync(keyPath, "utf-8");
    const cert = readFileSync(certPath, "utf-8");
    if (cacheDir) {
        try {
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(join(cacheDir, "key.pem"), key, { mode: 0o600 });
            writeFileSync(join(cacheDir, "cert.pem"), cert);
            writeFileSync(join(cacheDir, "san.txt"), san);
        }
        catch { /* cache is optional */ }
    }
    try {
        rmSync(tmpDir, { recursive: true, force: true });
    }
    catch { /* cleanup best-effort */ }
    return { key, cert };
}
function formatSceneDescription(anchors) {
    if (anchors.length === 0)
        return "Empty scene with no detected anchors.";
    const parts = anchors.map((a) => {
        const pos = `(${a.transform.position.x.toFixed(1)}, ${a.transform.position.y.toFixed(1)}, ${a.transform.position.z.toFixed(1)})`;
        const type = a.semanticType ? ` [${a.semanticType}]` : "";
        const dims = a.dimensions
            ? ` ${a.dimensions.x.toFixed(1)}x${a.dimensions.y.toFixed(1)}x${a.dimensions.z.toFixed(1)}m`
            : "";
        return `${a.label}${type} at ${pos}${dims}`;
    });
    return `Scene contains: ${parts.join("; ")}.`;
}

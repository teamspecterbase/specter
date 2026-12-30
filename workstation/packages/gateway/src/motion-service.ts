// @ts-nocheck
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const BUILTIN_PORT = 7880;
const ARDY_PORT = 7881;
const INSTALLED_MARK = "specter-ardy-ok";
// No double quotes in these: they pass through wsl.exe's own command-line parsing.
const PROBE = `test -d ~/specter/ardy && test -x ~/specter/venv/bin/python && echo ${INSTALLED_MARK}`;
const LAUNCH = "~/specter/venv/bin/python -c 'import aiohttp' 2>/dev/null || ~/specter/venv/bin/python -m pip install -q aiohttp; "
    + `exec ~/specter/venv/bin/python -u -m specter_motion --engine ardy --port ${ARDY_PORT} --exit-with-stdin`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args, timeout = 20_000) {
    return new Promise((done) => {
        execFile(file, args, { timeout, windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } }, (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout), stderr: String(stderr) }));
    });
}

/** Turn the tail of ARDY's log into one sentence a person can act on. */
export function explainArdyFailure(log) {
    const text = String(log);
    if (/out of memory|OutOfMemoryError/i.test(text)) return "Not enough free GPU memory. Unload the local model, then turn this on again.";
    if (/gated repo|GatedRepoError|401 Client Error|403 Client Error/i.test(text)) return "Hugging Face refused the download. Check the saved token and the Llama 3 access (docs/motion.md).";
    if (/address already in use/i.test(text)) return `Port ${ARDY_PORT} is taken by another program.`;
    if (/No module named/i.test(text)) return `ARDY's Python setup is incomplete (${text.match(/No module named .*/i)[0].slice(0, 80)}).`;
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const last = lines.reverse().find((l) => /error|exception|not found|failed/i.test(l)) ?? lines[0];
    return last ? `ARDY stopped: ${last.slice(0, 160)}` : "ARDY stopped without saying why.";
}

/**
 * Runs the body's motion engines and lets Settings switch between them.
 *
 * The built-in engine is always up, so the body never freezes. ARDY loads next
 * to it, takes over once it answers, and hands back if it is turned off or fails.
 */
export class MotionServiceManager {
    choice = "auto";
    ardy = { state: "off", message: "" };
    managed = false;
    builtin = null;
    ardyChild = null;
    distro = null;
    generation = 0;
    stopping = false;

    constructor({ shellsDir, proxy, brainMode, log = () => { } }) {
        this.workstationDir = resolve(shellsDir, "..");
        this.motionDir = resolve(this.workstationDir, "..", "motion");
        this.stateFile = join(this.workstationDir, ".runtime", "motion.json");
        this.logDir = join(this.workstationDir, "..", ".runtime", "logs");
        this.proxy = proxy;
        this.brainMode = brainMode;
        this.log = log;
    }

    status() {
        return {
            managed: this.managed,
            choice: this.choice,
            active: this.managed ? (this.ardy.state === "ready" ? "ardy" : "builtin") : "external",
            ardy: { ...this.ardy },
        };
    }

    readChoice() {
        try {
            const saved = JSON.parse(readFileSync(this.stateFile, "utf8")).engine;
            if (saved === "ardy" || saved === "builtin") return saved;
        }
        catch { /* nothing saved yet */ }
        const env = String(process.env["WORKSTATION_MOTION_ENGINE"] ?? "").trim().toLowerCase();
        if (env === "ardy" || env === "ardy-wsl") return "ardy";
        if (env === "mock" || env === "builtin") return "builtin";
        return "auto";
    }

    async start() {
        const external = Boolean(process.env["WORKSTATION_MOTION_STREAM_URL"]?.trim());
        if (external || !existsSync(join(this.motionDir, "specter_motion"))) return;
        this.managed = true;
        this.choice = this.readChoice();
        this.startBuiltin();
        if (this.choice !== "builtin") void this.startArdy();
    }

    async setChoice(engine) {
        if (!this.managed) throw new Error("Body motion is run by another program, so it can't be switched here.");
        if (engine !== "ardy" && engine !== "builtin") throw new Error("Choose ARDY or the built-in body.");
        this.choice = engine;
        mkdirSync(join(this.workstationDir, ".runtime"), { recursive: true });
        writeFileSync(this.stateFile, `${JSON.stringify({ engine })}\n`);
        if (engine === "builtin") await this.stopArdy();
        else if (!["checking", "loading", "ready"].includes(this.ardy.state)) void this.startArdy();
    }

    /** With no explicit choice, ARDY makes room for a local brain and returns when it is gone. */
    brainChanged() {
        if (!this.managed || this.choice !== "auto") return;
        if (this.brainMode() === "local") {
            if (this.ardy.state !== "missing") void this.stopArdy().then(() => this.pauseForLocalBrain());
        }
        else if (["off", "paused"].includes(this.ardy.state)) void this.startArdy();
    }

    pauseForLocalBrain() {
        this.ardy = { state: "paused", message: "Waiting: the local model is using the GPU. Switch the brain to an API and ARDY loads by itself." };
    }

    async health(port) {
        try {
            const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
            return response.ok ? await response.json() : null;
        }
        catch { return null; }
    }

    /** How fast ARDY is working, in words, so a slow GPU is visible in Settings. */
    async measure() {
        if (this.ardy.state !== "ready") return;
        const ms = (await this.health(ARDY_PORT))?.window_ms_avg;
        if (this.ardy.state !== "ready" || !ms) return;
        const seconds = 2; // one window of the SOMA model
        this.ardy.message = ms < seconds * 700
            ? `Generating motion live on the GPU: ${Math.round(ms)} ms for each ${seconds} seconds of movement.`
            : `ARDY is too slow right now (${(ms / 1000).toFixed(1)} s for each ${seconds} seconds of movement), so the body will stutter. Free up the GPU.`;
    }

    launch(name, file, args) {
        mkdirSync(this.logDir, { recursive: true });
        const out = createWriteStream(join(this.logDir, `${name}.log`));
        out.on("error", () => { });
        const child = spawn(file, args, { cwd: this.motionDir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        child.tail = "";
        const take = (chunk) => { out.write(chunk); child.tail = (child.tail + chunk).slice(-6000); };
        child.stdout.on("data", take);
        child.stderr.on("data", take);
        child.stdin.on("error", () => { });
        child.on("error", (error) => { child.tail += `\nError: ${error.message}`; });
        child.on("close", () => out.end());
        return child;
    }

    async startBuiltin() {
        if (await this.health(BUILTIN_PORT)) return; // one is already running (started by hand)
        if (this.stopping) return;
        const child = this.launch("motion-builtin", "uv", ["run", "--project", this.motionDir, "python", "-m", "specter_motion", "--engine", "mock", "--port", String(BUILTIN_PORT), "--exit-with-stdin"]);
        this.builtin = child;
        child.on("close", () => {
            if (this.builtin !== child || this.stopping) return;
            this.builtin = null;
            this.log(`Built-in motion stopped: ${child.tail.trim().split("\n").pop() ?? ""}`);
            setTimeout(() => { if (!this.stopping && !this.builtin) void this.startBuiltin(); }, 5000).unref();
        });
    }

    async findArdy() {
        if (process.platform !== "win32") return (await run("bash", ["-lc", PROBE])).stdout.includes(INSTALLED_MARK);
        const preferred = String(process.env["WORKSTATION_ARDY_DISTRO"] ?? "").trim() || "Ubuntu-22.04";
        const listed = (await run("wsl.exe", ["-l", "-q"])).stdout.replace(/\0/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (const distro of [preferred, ...listed.filter((d) => d !== preferred && !/^docker-/i.test(d))]) {
            const probe = await run("wsl.exe", ["-d", distro, "-e", "bash", "-lc", PROBE], 45_000);
            if (probe.stdout.replace(/\0/g, "").includes(INSTALLED_MARK)) { this.distro = distro; return true; }
        }
        return false;
    }

    async startArdy() {
        const turn = ++this.generation;
        const stale = () => turn !== this.generation || this.stopping;
        this.ardy = { state: "checking", message: "Looking for ARDY…" };
        const found = await this.findArdy();
        if (stale()) return;
        if (!found) {
            this.ardy = { state: "missing", message: "The built-in body is running. To install ARDY: specter ardy" };
            return;
        }
        if (this.choice === "auto" && this.brainMode() === "local") return this.pauseForLocalBrain();
        this.ardy = { state: "loading", message: "Loading ARDY onto the GPU. This takes about a minute." };
        if (await this.health(ARDY_PORT)) {
            // Left over from a run that ended abruptly; it would hold the port and the GPU memory.
            const stop = ["pkill", "-f", `specter_motion.*--port ${ARDY_PORT}`];
            if (process.platform === "win32") await run("wsl.exe", ["-d", this.distro, "-e", ...stop]);
            else await run(stop[0], stop.slice(1));
            await wait(2000);
            if (stale()) return;
        }
        const child = process.platform === "win32"
            ? this.launch("motion-ardy", "wsl.exe", ["-d", this.distro, "-e", "bash", "-lc", LAUNCH])
            : this.launch("motion-ardy", "bash", ["-lc", LAUNCH]);
        this.ardyChild = child;
        let closed = false;
        child.on("close", () => {
            closed = true;
            if (this.ardyChild !== child) return;
            this.ardyChild = null;
            if (stale()) return;
            this.proxy.setUrl(`ws://127.0.0.1:${BUILTIN_PORT}/`);
            this.ardy = { state: "failed", message: explainArdyFailure(child.tail) };
            this.log(this.ardy.message);
        });
        const started = Date.now();
        while (!closed && !stale()) {
            const health = await this.health(ARDY_PORT);
            if (stale() || closed) return;
            if (health) {
                this.ardy = { state: "ready", message: "Generating motion live on the GPU." };
                this.proxy.setUrl(`ws://127.0.0.1:${ARDY_PORT}/`);
                this.log("ARDY is driving the body");
                return;
            }
            if (Date.now() - started > 150_000) this.ardy.message = "Still loading. A first run also downloads the models; see .runtime/logs/motion-ardy.log.";
            await wait(1500);
        }
    }

    async stopArdy() {
        this.generation++;
        this.proxy.setUrl(`ws://127.0.0.1:${BUILTIN_PORT}/`);
        this.ardy = { state: "off", message: "" };
        const child = this.ardyChild;
        this.ardyChild = null;
        if (child) await this.end(child);
    }

    /** Closing stdin asks the service to exit (this also reaches Linux through wsl.exe); then insist. */
    async end(child) {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const gone = new Promise((r) => child.once("close", r));
        try { child.stdin.end(); } catch { /* already closed */ }
        if (await Promise.race([gone.then(() => true), wait(6000).then(() => false)])) return;
        if (process.platform === "win32") await run("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]);
        else child.kill("SIGKILL");
    }

    async stop() {
        this.stopping = true;
        this.generation++;
        const children = [this.ardyChild, this.builtin].filter(Boolean);
        this.ardyChild = this.builtin = null;
        await Promise.all(children.map((child) => this.end(child)));
    }
}

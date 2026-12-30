/**
 * specter report: one text file with what is needed to understand a problem, and none of the keys.
 * The person reads it before sending it, so it stays plain text. Prints the path of the file.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, cpus, freemem, homedir, hostname, release, totalmem, userInfo, version } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|CREDENTIAL|DATABASE_URL|COOKIE/i;
const LINES = 1200;
const read = (path) => { try { return readFileSync(path, "utf8").replace(/^\ufeff/, ""); } catch { return ""; } };
const json = (path) => { try { return JSON.parse(read(path)); } catch { return null; } };

export function envPairs(text) {
    return text.split(/\r?\n/).map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)).filter(Boolean)
        .map(([, name, value]) => [name, value.replace(/^(["'])(.*)\1$/, "$2")]);
}

/** Every secret written in a settings file, however deep. */
export function secretsIn(value, name = "", found = new Set()) {
    if (typeof value === "string") { if (SECRET_NAME.test(name) && value.length >= 6) found.add(value); }
    else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) secretsIn(inner, key, found);
    return found;
}

/** Takes out known secrets, anything shaped like one, and who the person is on this computer. */
export function redact(text, { secrets = [], home = "", user = "", host = "" } = {}) {
    let out = text.replace(/\x1b\[[0-9;]*m/g, "");
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(secret).join("[removed]");
    out = out
        .replace(/\b(sk|pk|rk|xai|gsk|hf|ghp|gho|ghs|github_pat|xox[abprs]|AIza|r8|fw|tgp|vapi)[-_][A-Za-z0-9_-]{12,}/g, "[removed]")
        .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, "[removed]")
        .replace(/\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g, "[removed]") // Telegram bots
        .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, "[removed]")
        .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[removed]")
        .replace(/([?&](?:access|token|key|api_key|apikey|password)=)[^&\s"']+/gi, "$1[removed]")
        .replace(/(\/\/[^/\s:@]+:)[^@\s/]+@/g, "$1[removed]@")
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
    if (home.length > 3) for (const form of [home, home.replace(/\\/g, "\\\\"), home.replace(/\\/g, "/")]) out = out.split(form).join("~");
    for (const name of [user, host]) if (name.length > 2) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "gi"), "[me]");
    return out;
}

function ask(file, args) {
    try { return execFileSync(file, args, { encoding: "utf8", timeout: 15_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, WSL_UTF8: "1" } }).replace(/\0/g, "").trim(); }
    catch { return "not found"; }
}

export function build(root, given = {}) {
    const station = join(root, "workstation");
    const env = envPairs(read(join(root, ".env"))), wsEnv = envPairs(read(join(station, ".env")));
    const brain = json(join(station, ".runtime", "brain.json"));
    const secrets = new Set([...env, ...wsEnv].filter(([n, v]) => SECRET_NAME.test(n) && v.length >= 6).map(([, v]) => v));
    for (const [name, value] of Object.entries(process.env)) if (SECRET_NAME.test(name) && value?.length >= 8) secrets.add(value);
    for (const file of ["brain.json", "voices.json"]) secretsIn(json(join(station, ".runtime", file)), "", secrets);
    const entity = Object.fromEntries(env).SPECTER_ENTITY || "rook";
    const entityHome = [entity, entity[0].toUpperCase() + entity.slice(1)].map((n) => join(homedir(), ".specter", "entities", n)).find(existsSync) ?? "";
    const settings = json(join(entityHome, "settings.json")) ?? {}, usage = json(join(entityHome, "usage.json"))?.days ?? {};
    const names = (pairs) => pairs.map(([n, v]) => `${n}=${SECRET_NAME.test(n) ? (v ? "[set]" : "[empty]") : v}`).join("\n") || "(no file)";
    const gb = (bytes) => `${(bytes / 1073741824).toFixed(0)} GB`;

    const parts = [["Specter report", [
        `Made      ${new Date().toISOString()}`,
        `Version   ${given.version || ask("git", ["-C", root, "log", "-1", "--format=%h, %cd", "--date=short"])}`,
        `Updates   ${given.channel || "-"}`,
        `Running   ${given.running || "nothing"}`,
        `Changed   ${ask("git", ["-C", root, "status", "--porcelain", "--untracked-files=no"]).split("\n").filter(Boolean).length} file(s) changed by hand`,
    ].join("\n")], ["This computer", [
        `System    ${version()} (${release()}, ${arch()})`,
        `CPU       ${cpus()[0]?.model.trim()} x ${cpus().length}`,
        `Memory    ${gb(freemem())} free of ${gb(totalmem())}`,
        `GPU       ${ask("nvidia-smi", ["--query-gpu=name,driver_version,memory.used,memory.total", "--format=csv,noheader"])}`,
        `Node      ${process.version}`,
        `uv        ${ask("uv", ["--version"])}`,
        `Git       ${ask("git", ["--version"])}`,
        ...(process.platform === "win32" ? [`WSL       ${ask("wsl.exe", ["-l", "-v"]).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" | ")}`] : []),
    ].join("\n")], ["Settings (keys are never included)", [
        `Model     ${brain ? `${brain.mode} / ${brain.provider} / ${brain.model || "default"}, memory search: ${brain.embeddingMode}` : "not chosen in the app"}`,
        `Motion    ${read(join(station, ".runtime", "motion.json")).trim() || "automatic"}`,
        `Asks      ${settings.approval ?? "default"}, ${settings.remembered?.length ?? 0} command(s) always allowed`,
        `Thoughts  ${settings.backgroundThoughts ?? "default"}, daily limit ${settings.dailyTokens ?? "default"}`,
        `Use       ${Object.entries(usage).slice(-3).map(([day, rows]) => `${day}: ${Object.values(rows).reduce((n, r) => n + r.calls, 0)} calls`).join(", ") || "none counted"}`,
        "", ".env", names(env), "", "workstation/.env", names(wsEnv),
    ].join("\n")]];

    for (const [title, dir] of [["", join(root, ".runtime", "logs")], ["", join(station, ".runtime", "logs")]]) {
        for (const name of ["entity.log", "entity.err.log", "workstation.log", "workstation.err.log", "motion-builtin.log", "motion-ardy.log"]) {
            const path = join(dir, name);
            if (!existsSync(path) || !statSync(path).size) continue;
            const lines = read(path).trimEnd().split(/\r?\n/).filter((line) => !/aiohttp\.access| HTTP\/1\.1" 101 /.test(line));
            parts.push([`${title}${name}${lines.length > LINES ? ` (last ${LINES} of ${lines.length} lines)` : ""}`, lines.slice(-LINES).map((l) => l.slice(0, 1000)).join("\n")]);
        }
    }
    const text = parts.map(([title, body]) => `══ ${title} ${"═".repeat(Math.max(3, 74 - title.length))}\n${body}\n`).join("\n");
    let user = "";
    try { user = userInfo().username; } catch { /* no such account */ }
    return redact(text, { secrets, home: homedir(), user: /^(root|user|admin|administrator)$/i.test(user) ? "" : user, host: hostname() });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const given = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s).slice(0, 2)));
    const folder = join(root, ".runtime", "reports");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `specter-report-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}.txt`);
    writeFileSync(file, build(root, given));
    console.log(file);
}

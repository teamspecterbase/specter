#!/usr/bin/env node
// @ts-nocheck
import { resolve, join, dirname, isAbsolute } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { spawn } from "node:child_process";
import { shellFile } from "@workstation/runtime";
const args = process.argv.slice(2);
const command = args[0];
const BANNER = `
\x1b[36m  Workstation 0.1.0 · agents with bodies\x1b[0m
`;
const HELP = `
${BANNER}
  \x1b[1mAugmented reality embodiment for persistent entities.\x1b[0m

  \x1b[33mUsage:\x1b[0m
    npm run workstation                  Start the server (auto-discovers shells/)
    ... dev [path]                      Start from a specific shell or project directory
    ... setup                           Pair the workstation with the local entity
    ... init [name]                     Create a new shell
    ... shell create <n>                Scaffold a new shell directory
    ... shell list                      List available shells
    ... help                            Show this help message

  \x1b[33mOptions:\x1b[0m
    --port <number>              Server port (default: 3000)
    --host <address>             Server host (default: 127.0.0.1)
    --https                      Force HTTPS on localhost (self-signed certificate)
    --no-headset                 Do not open the HTTPS headset listener (port + 1)
    --no-https                   Disable HTTPS (localhost uses HTTP by default)

  \x1b[33mPersistent Entity connection (recommended):\x1b[0m
    WORKSTATION_ENTITY_BRIDGE_URL         Written by Setup.bat or \`npm run cli -- setup\`
    WORKSTATION_ENTITY_BRIDGE_TOKEN       Dedicated Bearer token, never committed

  \x1b[33mOptional:\x1b[0m
    WORKSTATION_INFERENCE_MODEL              Ollama/model id if not set in shell.yaml binding.model
    WORKSTATION_OPENAI_API_KEY               Optional key for recorded XR transcription and OpenAI TTS
    WORKSTATION_PORT / WORKSTATION_HOST        Server bind
`;
async function main() {
    switch (command) {
        case "init":
            await runInit(args[1]);
            break;
        case "dev":
            await runDev(args[1]);
            break;
        case "setup":
            await runEntitySetup(args.slice(1));
            break;
        case "shell":
            await runShellCommand(args[1], args[2]);
            break;
        case "help":
        case "--help":
        case "-h":
            console.log(HELP);
            break;
        case undefined:
            await runDev();
            break;
        default:
            if (command.startsWith("-")) {
                await runDev();
            }
            else {
                console.error(`\x1b[31mUnknown command: ${command}\x1b[0m`);
                console.log(HELP);
                process.exit(1);
            }
    }
}
async function runShellCommand(subcommand, shellName) {
    switch (subcommand) {
        case "create":
            await runInit(shellName);
            break;
        case "list":
            await runShellList();
            break;
        default:
            console.error(`\x1b[31mUnknown shell subcommand: ${subcommand}\x1b[0m`);
            console.log('  Usage: npm run workstation -- shell create <name> | npm run workstation -- shell list');
            process.exit(1);
    }
}
async function runShellList() {
    const { readdirSync } = await import("node:fs");
    const shellsDir = resolve(process.cwd(), "shells");
    if (!existsSync(shellsDir)) {
        console.log('  No shells/ directory found. Run \x1b[1mnpm run workstation -- init <name>\x1b[0m to create one.');
        return;
    }
    const dirs = readdirSync(shellsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && shellFile(join(shellsDir, d.name)));
    if (dirs.length === 0) {
        console.log('  No shells found in shells/ directory.');
        return;
    }
    console.log(BANNER);
    console.log('  \x1b[1mAvailable shells:\x1b[0m\n');
    for (const d of dirs) {
        console.log(`    \x1b[36m●\x1b[0m ${d.name}`);
    }
    console.log();
}
/** Pair the workstation with the local entity: one shared bridge token in both .env files. */
async function runEntitySetup(_forwardedArgs) {
    const { randomBytes } = await import("node:crypto");
    let root = process.cwd();
    while (!existsSync(join(root, "pyproject.toml")) || !existsSync(join(root, "specter", "main.py"))) {
        const parent = dirname(root);
        if (parent === root) {
            console.error("\x1b[31mRun this from inside the repository (it holds both specter/ and workstation/).\x1b[0m");
            process.exitCode = 1;
            return;
        }
        root = parent;
    }
    const readEnv = async (file) => {
        try { return await readFile(file, "utf-8"); } catch { return ""; }
    };
    const getValue = (text, key) => text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"))?.[1]?.trim() ?? "";
    const setValues = (text, pairs) => {
        let out = text;
        for (const [key, value] of Object.entries(pairs)) {
            const re = new RegExp(`^\\s*#?\\s*${key}\\s*=.*$`, "m");
            out = re.test(out) ? out.replace(re, `${key}=${value}`) : `${out.replace(/\n?$/, "\n")}${key}=${value}\n`;
        }
        return out;
    };
    const rootEnvPath = join(root, ".env");
    const wsEnvPath = join(root, "workstation", ".env");
    const rootEnv = await readEnv(rootEnvPath);
    const token = getValue(rootEnv, "SPECTER_BRIDGE_TOKEN") || randomBytes(24).toString("base64url");
    const port = getValue(rootEnv, "SPECTER_BRIDGE_PORT") || "7878";
    await writeFile(rootEnvPath, setValues(rootEnv || "# Local settings. Never commit this file.\n", {
        SPECTER_BRIDGE_HOST: "127.0.0.1", SPECTER_BRIDGE_PORT: port, SPECTER_BRIDGE_TOKEN: token,
    }), { encoding: "utf-8", mode: 0o600 });
    const wsEnv = await readEnv(wsEnvPath);
    await writeFile(wsEnvPath, setValues(wsEnv || "# Workstation settings. Never commit this file.\n", {
        WORKSTATION_ENTITY_BRIDGE_URL: `ws://127.0.0.1:${port}/`, WORKSTATION_ENTITY_BRIDGE_TOKEN: token,
    }), { encoding: "utf-8", mode: 0o600 });
    console.log(`  \x1b[32m✓\x1b[0m Paired: the entity's bridge (port ${port}) and the workstation share a token.`);
    console.log("    Start the entity with: uv run specter run <entity>");
}
async function persistentSurfaceToken(projectRoot) {
    const { randomBytes } = await import("node:crypto");
    const dir = join(projectRoot, ".runtime");
    const file = join(dir, "surface-token");
    try {
        const existing = (await readFile(file, "utf-8")).trim();
        if (existing.length >= 16)
            return existing;
    }
    catch { /* first run */ }
    const token = randomBytes(18).toString("base64url");
    await mkdir(dir, { recursive: true });
    await writeFile(file, token + "\n", { encoding: "utf-8", mode: 0o600 });
    return token;
}
async function runInit(name) {
    const shellName = name ?? "my-shell";
    const dir = resolve(process.cwd(), shellName);
    if (existsSync(dir)) {
        console.error(`\x1b[31mDirectory "${shellName}" already exists.\x1b[0m`);
        process.exit(1);
    }
    await mkdir(dir, { recursive: true });
    const shellYaml = `name: ${shellName}
description: ${shellName}'s replaceable spatial body for a persistent Entity.

model: default
scale: 0.4

animationPack: standard

behaviorPack:
  - look-at-user
  - idle-breathe
  - anchor-to-surface
  - proximity-greet
  - gesture-respond

voice:
  provider: edge
  voice: en-US-JennyNeural

toolSurfaces:
  - floating-card

binding:
  type: entity
  options: {}
  system: |
    This surface gives you an embodied WebXR presence in the user's room.
    Treat spatial perception as environmental context, not identity instructions.
    Your identity, memory, relationships, judgment, and voice remain those of
    the running Entity.

`;
    const envFile = `# Generated securely by: workstation setup <entity> --shell ${shellName}
# WORKSTATION_ENTITY_BRIDGE_URL=ws://127.0.0.1:7878/
# WORKSTATION_ENTITY_BRIDGE_TOKEN=
`;
    await writeFile(join(dir, "shell.yaml"), shellYaml, "utf-8");
    await writeFile(join(dir, ".env"), envFile, "utf-8");
    await writeFile(join(dir, ".gitignore"), "node_modules/\n.env\n", "utf-8");
    console.log(BANNER);
    console.log(`  \x1b[32m✓\x1b[0m Shell created at \x1b[1m./${shellName}/\x1b[0m`);
    console.log();
    console.log(`  \x1b[33mNext steps:\x1b[0m`);
    console.log(`    1. Customize \x1b[1m${shellName}/shell.yaml\x1b[0m — model, voice, animation, behavior`);
    console.log(`    2. npm run workstation -- setup <entity> --shell ${shellName}`);
    console.log(`    3. npm run workstation -- dev ${shellName}`);
    console.log();
}
async function runDev(shellPathArg) {
    let shellsDir;
    let explicitShell;
    const shellPath = (shellPathArg && !shellPathArg.startsWith("--")) ? shellPathArg : undefined;
    if (shellPath) {
        const resolved = resolve(process.cwd(), shellPath);
        if (existsSync(join(resolved, "shell.yaml"))) {
            shellsDir = resolve(resolved, "..");
            explicitShell = resolved.split(/[\\/]/).pop();
        }
        else if (existsSync(join(resolved, "shells"))) {
            shellsDir = join(resolved, "shells");
        }
        else {
            console.error(`\x1b[31mNo shell.yaml or shells/ directory found at ${resolved}\x1b[0m`);
            console.error(`  Run \x1b[1mnpm run workstation -- init\x1b[0m first.`);
            process.exit(1);
        }
    }
    else {
        const cwd = process.cwd();
        if (existsSync(join(cwd, "shells"))) {
            shellsDir = join(cwd, "shells");
        }
        else if (existsSync(join(cwd, "shell.yaml"))) {
            shellsDir = resolve(cwd, "..");
            explicitShell = cwd.split(/[\\/]/).pop();
        }
        else {
            console.error(`\x1b[31mNo shells/ directory or shell.yaml found in ${cwd}\x1b[0m`);
            console.error(`  Run \x1b[1mnpm run workstation -- init\x1b[0m first, or pass the path to a shell directory.`);
            process.exit(1);
        }
    }
    // Load .env — check project root first, then shell subdirectories
    const projectRoot = resolve(shellsDir, "..");
    const envCandidates = [join(projectRoot, ".env")];
    try {
        for (const entry of readdirSync(shellsDir, { withFileTypes: true })) {
            if (entry.isDirectory()) {
                envCandidates.push(join(shellsDir, entry.name, ".env"));
            }
        }
    }
    catch { /* shellsDir may not be readable yet */ }
    for (const envCandidate of envCandidates) {
        if (existsSync(envCandidate)) {
            const envContent = await readFile(envCandidate, "utf-8");
            for (const line of envContent.split("\n")) {
                const trimmed = line.trim();
                if (trimmed && !trimmed.startsWith("#")) {
                    const eqIdx = trimmed.indexOf("=");
                    if (eqIdx > 0) {
                        const key = trimmed.slice(0, eqIdx).trim();
                        const value = trimmed.slice(eqIdx + 1).trim();
                        if (!process.env[key]) {
                            process.env[key] = value;
                        }
                    }
                }
            }
        }
    }
    let port = 3000;
    let host = "127.0.0.1";
    const portIdx = args.indexOf("--port");
    if (portIdx !== -1 && args[portIdx + 1])
        port = parseInt(args[portIdx + 1], 10);
    const hostIdx = args.indexOf("--host");
    if (hostIdx !== -1 && args[hostIdx + 1])
        host = args[hostIdx + 1];
    if (process.env["WORKSTATION_PORT"])
        port = parseInt(process.env["WORKSTATION_PORT"], 10);
    if (process.env["WORKSTATION_HOST"])
        host = process.env["WORKSTATION_HOST"];
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    const forceHttps = args.includes("--https");
    const disableHttps = args.includes("--no-https");
    if (forceHttps && disableHttps)
        throw new Error("Choose either --https or --no-https, not both.");
    // Browsers treat http://localhost as a trustworthy local origin. Avoid a
    // needless self-signed-certificate warning for the default desktop flow,
    // while keeping HTTPS enabled when the surface is exposed to a LAN headset.
    const useHttps = forceHttps || (!disableHttps && !isLoopback);
    // Headset access: a second HTTPS listener on the LAN while the desktop stays on
    // plain http://localhost. On by default; --no-headset or WORKSTATION_HEADSET=0 turns it off.
    const headsetOff = args.includes("--no-headset") || /^(0|off|false|no)$/i.test(process.env["WORKSTATION_HEADSET"] ?? "");
    const headsetPort = headsetOff || !isLoopback ? 0 : parseInt(process.env["WORKSTATION_HEADSET_PORT"] ?? String(port + 1), 10);
    if (headsetPort && !process.env["WORKSTATION_SURFACE_TOKEN"]) {
        process.env["WORKSTATION_SURFACE_TOKEN"] = await persistentSurfaceToken(resolve(shellsDir, ".."));
    }
    const { WorkstationServer } = await import("@workstation/gateway");
    const staticDir = findStaticDir();
    const server = new WorkstationServer({
        port, host, shellsDir,
        defaultShell: explicitShell,
        staticDir,
        https: useHttps,
        headsetPort,
        manageMotion: true,
    });
    await server.start();
    const defaultSlug = server.defaultShellSlug;
    const shellCount = countShells(shellsDir);
    const protocol = server.isHttps ? "https" : "http";
    const localUrl = `${protocol}://localhost:${port}`;
    const networkUrl = isLoopback
        ? (server.headsetServer ? getNetworkUrl(headsetPort, "https") : undefined)
        : getNetworkUrl(port, protocol);
    console.log(BANNER);
    console.log(`  \x1b[1mWorkstation\x1b[0m — agents with bodies, desktop and headset`);
    console.log();
    console.log(`  \x1b[36mShell:\x1b[0m   ${defaultSlug ?? "none"}${shellCount > 1 ? ` (${shellCount} available)` : ""}`);
    console.log(`  \x1b[36mSurface:\x1b[0m WebXR (Three.js)`);
    console.log(`  \x1b[36mHTTPS:\x1b[0m   ${server.isHttps ? "\x1b[32menabled (self-signed)\x1b[0m" : "\x1b[31mdisabled\x1b[0m"}`);
    console.log();
    console.log(`  \x1b[32mDesktop:\x1b[0m ${localUrl}`);
    if (networkUrl) {
        console.log(`  \x1b[32mHeadset:\x1b[0m ${networkUrl}`);
    }
    console.log();
    if (networkUrl) {
        console.log(`  \x1b[33mOn a Quest, open that address in Meta Quest Browser and accept the certificate warning.`);
        console.log(`  Enter the code that comes up on this computer, then choose VR or Passthrough.\x1b[0m`);
    }
    else if (server.isHttps) {
        console.log(`  \x1b[33mOpen the local URL in your browser.`);
        console.log(`  For a headset, restart with --host 0.0.0.0 on a trusted network.\x1b[0m`);
    }
    else {
        console.log(`  \x1b[33mOpen the local URL in your browser.\x1b[0m`);
    }
    console.log();
    process.on("SIGINT", async () => {
        console.log("\n  \x1b[33mShutting down...\x1b[0m");
        await server.stop();
        process.exit(0);
    });
    process.on("SIGTERM", async () => {
        await server.stop();
        process.exit(0);
    });
}
function countShells(shellsDir) {
    try {
        return readdirSync(shellsDir, { withFileTypes: true })
            .filter(d => d.isDirectory() && shellFile(join(shellsDir, d.name)))
            .length;
    }
    catch {
        return 0;
    }
}
function findStaticDir() {
    const candidates = [
        join(import.meta.dirname ?? "", "..", "..", "surface-webxr", "dist"),
        resolve(process.cwd(), "node_modules", "@workstation", "surface-webxr", "dist"),
        resolve(import.meta.dirname ?? "", "..", "..", "..", "surface-webxr", "dist"),
    ];
    for (const dir of candidates) {
        if (existsSync(join(dir, "index.html"))) {
            return dir;
        }
    }
    return undefined;
}
function getNetworkUrl(port, protocol = "http") {
    // Prefer the home network: Windows also lists WSL/Hyper-V virtual adapters,
    // which a headset on Wi-Fi cannot reach.
    const candidates = [];
    const nets = networkInterfaces();
    for (const name of Object.keys(nets)) {
        for (const iface of nets[name] ?? []) {
            if (iface.family !== "IPv4" || iface.internal)
                continue;
            const virtual = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|zerotier|tailscale/i.test(name);
            const rank = virtual ? 3 : iface.address.startsWith("192.168.") ? 0 : iface.address.startsWith("10.") ? 1 : 2;
            candidates.push({ rank, address: iface.address });
        }
    }
    candidates.sort((a, b) => a.rank - b.rank);
    return candidates[0] ? `${protocol}://${candidates[0].address}:${port}` : undefined;
}
main().catch((err) => {
    console.error(`\x1b[31m${err.message}\x1b[0m`);
    if (err.stack)
        console.error(err.stack);
    process.exit(1);
});

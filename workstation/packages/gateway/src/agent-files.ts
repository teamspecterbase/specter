// @ts-nocheck
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { LineCounter, parseDocument, stringify } from "yaml";
import { shellFile, shellFromYaml } from "@workstation/runtime";

/**
 * The body file of an agent, for the editor: `shell.yaml` as it came with the app, and
 * `shell.local.yaml` with what someone made of it. The files of its mind live with the agent's
 * own service (specter/agent_files.py) and follow the same rules.
 */
export const SHIPPED = new Set(["rook"]);
export const BUILT_IN_BEHAVIORS = ["look-at-user", "idle-breathe", "anchor-to-surface", "proximity-greet", "gesture-respond"];
const KEEP_VERSIONS = 40;
const MAX_BYTES = 1_000_000;
const MAX_MODEL_BYTES = 400 * 1024 * 1024;

export class FileProblem extends Error {
    at; line; code;
    constructor(message, { at = null, line = null, code = "invalid" } = {}) {
        super(message);
        this.at = at;
        this.line = line;
        this.code = code;
    }
}

export const versionOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
export const slugOf = (name) => String(name).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

/** Read a body file, or say what is wrong with it and where. */
export function checkBody(text, { behaviors = null } = {}) {
    const lines = new LineCounter();
    const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false });
    if (doc.errors.length) {
        const e = doc.errors[0];
        throw new FileProblem(`This is not valid YAML: ${e.message.replace(/\.$/, "")}.`, { line: lines.linePos(e.pos[0]).line });
    }
    const raw = doc.toJS();
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new FileProblem("The file has to be a list of settings, such as name: Rook.");
    const need = (ok, message, ...at) => { if (!ok) throw new FileProblem(message, { at }); };
    const map = (v) => v == null || (typeof v === "object" && !Array.isArray(v));
    const text1 = (v) => v == null || typeof v === "string" || typeof v === "number";
    need(typeof raw.name === "string" && raw.name.trim(), "The agent needs a name.", "name");
    need(raw.name.length <= 80, "That name is too long. Keep it under 80 letters.", "name");
    need(text1(raw.description), "The description has to be text.", "description");
    need(raw.model == null || typeof raw.model === "string", "model has to be a file, such as models/rook.glb.", "model");
    if (raw.model && raw.model !== "default")
        need(!/\.\.|^[/\\]|^[a-z]+:/i.test(raw.model) && /\.(glb|gltf|fbx)$/i.test(raw.model), "model has to be a .glb or .fbx file in this agent's folder.", "model");
    need(raw.scale == null || (typeof raw.scale === "number" && raw.scale >= 0.01 && raw.scale <= 20), "scale has to be a number from 0.01 to 20.", "scale");
    for (const key of ["look", "motion", "voice", "binding", "memory"])
        need(map(raw[key]), `${key} has to hold settings, not a single value.`, key);
    need(raw.look?.color == null || /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(raw.look.color)), 'color has to look like "#8f7f75", with the quotes.', "look", "color");
    need(raw.look?.roughness == null || (typeof raw.look.roughness === "number" && raw.look.roughness >= 0 && raw.look.roughness <= 1), "roughness has to be a number from 0 to 1.", "look", "roughness");
    need(raw.motion?.source == null || ["stream", "clips"].includes(raw.motion.source), "motion source has to be stream or clips.", "motion", "source");
    need(raw.voice?.speed == null || (typeof raw.voice.speed === "number" && raw.voice.speed >= 0.5 && raw.voice.speed <= 2), "speed has to be a number from 0.5 to 2.", "voice", "speed");
    need(raw.binding?.type == null || ["entity", "openai"].includes(raw.binding.type), "binding type has to be entity or openai.", "binding", "type");
    need(raw.binding?.system == null || typeof raw.binding.system === "string", "system has to be text.", "binding", "system");
    for (const key of ["behaviorPack", "toolSurfaces", "behaviors"])
        need(raw[key] == null || Array.isArray(raw[key]), `${key} has to be a list, one line each with a dash.`, key);
    (raw.behaviorPack ?? []).forEach((b, i) => need(typeof b === "string", "Each behavior has to be a name.", "behaviorPack", i));
    if (raw.memory)
        need(typeof raw.memory.path === "string" && !/\.\.|^[/\\]/.test(raw.memory.path), "memory path has to be a folder of this agent.", "memory", "path");
    const notes = [];
    for (const b of raw.behaviorPack ?? [])
        if (behaviors && !behaviors.includes(b))
            notes.push(`There is no behavior called "${b}", so it does nothing.`);
    const known = ["name", "description", "model", "usePrivateModel", "scale", "look", "motion", "animationPack", "behaviorPack", "behaviors", "voice", "toolSurfaces", "binding", "memory"];
    for (const key of Object.keys(raw))
        if (!known.includes(key))
            notes.push(`Nothing reads "${key}".`);
    return { raw, notes };
}

export class BodyFiles {
    shellsDir; runtimeDir;
    constructor(shellsDir) {
        this.shellsDir = resolve(shellsDir);
        this.runtimeDir = join(this.shellsDir, "..", ".runtime");
    }
    dir(slug) {
        const dir = join(this.shellsDir, slug);
        if (!/^[a-z0-9-]+$/.test(slug) || !shellFile(dir))
            throw new FileProblem("That agent is not there any more.", { code: "missing" });
        return dir;
    }
    async behaviors() {
        const packs = await readdir(join(this.shellsDir, "..", "behaviors")).catch(() => []);
        return [...BUILT_IN_BEHAVIORS, ...packs.filter((f) => f.endsWith(".yaml")).map((f) => f.slice(0, -5))];
    }
    /** The models in an agent's folder. Private ones never leave this computer. */
    async models(slug) {
        const dir = join(this.dir(slug), "models"), found = [];
        for (const [folder, own] of [[dir, false], [join(dir, "private"), true]]) {
            for (const file of (await readdir(folder).catch(() => [])).sort())
                if (/\.(glb|gltf|fbx)$/i.test(file))
                    found.push({ path: `models/${own ? "private/" : ""}${file}`, name: file, own, size: (await stat(join(folder, file))).size });
        }
        return found;
    }
    async describe(slug) {
        const dir = this.dir(slug), own = join(dir, "shell.local.yaml"), shipped = join(dir, "shell.yaml");
        const info = await stat(shellFile(dir));
        return {
            id: "body", label: "Body", about: "Name in the scene, model, look, voice, behaviors and how it is told about its body",
            group: "How it appears", language: "yaml", editable: true, edited: existsSync(own) && existsSync(shipped), hasOriginal: existsSync(shipped),
            size: info.size, changedAt: Math.round(info.mtimeMs),
        };
    }
    async read(slug) {
        const dir = this.dir(slug), text = (await readFile(shellFile(dir), "utf8")).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
        const { id, edited, editable } = await this.describe(slug);
        return { id, text, version: versionOf(text), editable, edited };
    }
    async original(slug) {
        const file = join(this.dir(slug), "shell.yaml");
        if (!existsSync(file))
            throw new FileProblem("This file has no original to go back to.");
        const text = (await readFile(file, "utf8")).replace(/\r\n/g, "\n");
        return { id: "body", text, version: versionOf(text) };
    }
    async check(slug, text) {
        this.dir(slug);
        return checkBody(text, { behaviors: await this.behaviors() });
    }
    async write(slug, text, version, { force = false } = {}) {
        const dir = this.dir(slug), clean = String(text).replace(/\r\n/g, "\n");
        if (Buffer.byteLength(clean) > MAX_BYTES)
            throw new FileProblem("This is too long to keep. The limit is 1 MB.");
        const now = await this.read(slug);
        if (!force && now.version !== version)
            throw new FileProblem("This file has changed since you opened it.", { code: "conflict" });
        const { raw, notes } = await this.check(slug, clean);
        const before = await this.definition(slug, now.text);
        const after = await shellFromYaml(dir, raw);
        await this.remember(slug, now.text);
        const own = join(dir, "shell.local.yaml"), shipped = existsSync(join(dir, "shell.yaml"));
        // The same as it came with the app: follow the app again, updates included.
        const same = shipped && (await this.original(slug)).text === clean;
        if (same)
            await rm(own, { force: true });
        else
            await this.store(own, clean);
        return { id: "body", version: versionOf(clean), notes, edited: shipped && !same, before, after };
    }
    async definition(slug, text) {
        try { return await shellFromYaml(this.dir(slug), parseDocument(text).toJS() ?? {}); }
        catch { return null; }
    }
    async reset(slug) {
        const dir = this.dir(slug), own = join(dir, "shell.local.yaml");
        const original = await this.original(slug);
        const now = await this.read(slug), before = await this.definition(slug, now.text);
        if (existsSync(own)) {
            await this.remember(slug, now.text);
            await rm(own);
        }
        return { ...(await this.read(slug)), notes: [], before, after: await this.definition(slug, original.text) };
    }
    async store(path, text) {
        const tmp = `${path}.tmp`;
        await writeFile(tmp, text, "utf8");
        await rename(tmp, path);
    }
    // ── Versions ────────────────────────────────────────────────────────────
    versions(slug) { return join(this.runtimeDir, "versions", slug); }
    async remember(slug, text) {
        const dir = this.versions(slug);
        await mkdir(dir, { recursive: true });
        const kept = (await readdir(dir)).filter((f) => /^\d+\.yaml$/.test(f)).sort();
        if (kept.length && (await readFile(join(dir, kept.at(-1)), "utf8")) === text)
            return;
        const at = Math.max(Date.now(), kept.length ? parseInt(kept.at(-1)) + 1 : 0);
        await writeFile(join(dir, `${at}.yaml`), text, "utf8");
        for (const old of [...kept, `${at}.yaml`].slice(0, -KEEP_VERSIONS))
            await rm(join(dir, old));
    }
    async history(slug) {
        this.dir(slug);
        const dir = this.versions(slug), out = [];
        for (const f of (await readdir(dir).catch(() => [])).filter((f) => /^\d+\.yaml$/.test(f)).sort().reverse())
            out.push({ id: f.slice(0, -5), at: parseInt(f), size: (await stat(join(dir, f))).size });
        return out;
    }
    async past(slug, which) {
        const file = join(this.versions(slug), `${which}.yaml`);
        if (!/^\d{10,16}$/.test(which) || !existsSync(file))
            throw new FileProblem("That version is not there any more.", { code: "missing" });
        const text = await readFile(file, "utf8");
        return { id: "body", text, version: versionOf(text) };
    }
    // ── Agents ──────────────────────────────────────────────────────────────
    /** A new agent, with the body of another one. */
    async create(name, { from = null, voice = null, description = null } = {}) {
        const clean = String(name ?? "").trim().replace(/\s+/g, " ");
        if (!clean)
            throw new FileProblem("Name is required");
        const slug = slugOf(clean);
        if (!slug)
            throw new FileProblem("The name needs at least one letter or number.");
        const dir = join(this.shellsDir, slug);
        if (existsSync(dir))
            throw new FileProblem(`There is already an agent called "${clean}". Pick another name.`, { code: "exists" });
        let doc;
        if (from) {
            doc = parseDocument((await this.read(from)).text);
            doc.commentBefore = null;
            if (doc.contents)
                doc.contents.commentBefore = null;
        }
        else {
            doc = parseDocument(stringify({
                name: clean, description: "", model: "default", scale: 0.4, animationPack: "standard",
                behaviorPack: BUILT_IN_BEHAVIORS, voice: { provider: "edge", voice: "en-US-JennyNeural" },
                toolSurfaces: ["floating-card"], binding: { type: "entity", options: {}, system: "" },
            }));
        }
        doc.set("name", clean);
        if (description != null || !from)
            doc.set("description", String(description ?? "").slice(0, 400));
        if (voice)
            doc.set("voice", doc.createNode({ provider: "edge", voice: String(voice).slice(0, 120) }));
        const text = doc.toString({ lineWidth: 0 });
        checkBody(text);
        await mkdir(dir, { recursive: true });
        try {
            if (from) {
                const source = this.dir(from);
                for (const part of ["models", "thumbnail.jpg", "memory"])
                    if (existsSync(join(source, part)))
                        await cp(join(source, part), join(dir, part), { recursive: true });
            }
            await this.store(join(dir, "shell.local.yaml"), text);
            await writeFile(join(dir, ".gitignore"), "# Made in the app, on this computer.\n*\n", "utf8");
        }
        catch (e) {
            await rm(dir, { recursive: true, force: true });
            throw e;
        }
        return { slug, name: clean };
    }
    /** Out of the app, but kept on disk: the conversations in there cannot be made again. */
    async remove(slug) {
        const dir = this.dir(slug);
        if (SHIPPED.has(slug))
            throw new FileProblem("This agent comes with the app, so it cannot be removed. You can change everything about it.");
        const removed = join(this.runtimeDir, "removed");
        await mkdir(removed, { recursive: true });
        await rename(dir, join(removed, `${slug}-${Date.now()}`));
    }
    async addModel(slug, name, stream) {
        const dir = join(this.dir(slug), "models", "private");
        const file = basename(String(name)).replace(/[^\w.() -]+/g, "_").replace(/^\.+/, "").slice(-100);
        if (!/^.+\.(glb|fbx)$/i.test(file))
            throw new FileProblem("Pick a .glb or .fbx file.");
        await mkdir(dir, { recursive: true });
        const tmp = join(dir, `.${file}.part`);
        let size = 0, head = Buffer.alloc(0);
        const limit = new Transform({
            transform(chunk, _enc, done) {
                size += chunk.length;
                if (head.length < 20)
                    head = Buffer.concat([head, chunk]).subarray(0, 20);
                done(size > MAX_MODEL_BYTES ? new FileProblem("That file is larger than 400 MB.") : null, chunk);
            },
        });
        try {
            await pipeline(stream, limit, createWriteStream(tmp));
            const ok = /\.glb$/i.test(file) ? head.subarray(0, 4).toString() === "glTF" : /^Kaydara FBX|^; ?FBX/.test(head.toString("latin1"));
            if (!ok)
                throw new FileProblem(`This does not look like a ${/\.glb$/i.test(file) ? "GLB" : "FBX"} model.`);
            await rename(tmp, join(dir, file));
        }
        catch (e) {
            await rm(tmp, { force: true });
            throw e;
        }
        return { path: `models/private/${file}`, name: file, own: true, size };
    }
}

/** What the page has to do after an edit: nothing, take the new body, or start the session again. */
export function whatChanged(before, after) {
    if (!before || !after)
        return "session";
    const pick = (s, keys) => JSON.stringify(keys.map((k) => s[k] ?? null));
    const session = ["name", "description", "behaviorPack", "behaviors", "binding", "memory", "toolSurfaces"];
    const body = ["model", "scale", "look", "motion", "animationPack"];
    if (pick(before, session) !== pick(after, session))
        return "session";
    return pick(before, body) !== pick(after, body) ? "body" : "none";
}

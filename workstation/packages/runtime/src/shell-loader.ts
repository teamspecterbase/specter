// @ts-nocheck
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseYaml } from "./yaml.js";
// ─── Shell Loader ───────────────────────────────────────────────────────────
function parseAnimationPack(raw) {
    if (raw == null)
        return "standard";
    if (typeof raw === "string")
        return raw;
    if (typeof raw === "object" && !Array.isArray(raw)) {
        const map = {};
        for (const [k, v] of Object.entries(raw)) {
            map[k] = String(v);
        }
        return map;
    }
    return "standard";
}
/**
 * The file that describes a shell. `shell.yaml` comes with the app; what someone changes is kept
 * in `shell.local.yaml` next to it, which Git ignores, so updates and edits never collide.
 */
export function shellFile(shellDir) {
    const own = path.join(shellDir, "shell.local.yaml");
    if (existsSync(own))
        return own;
    const shipped = path.join(shellDir, "shell.yaml");
    return existsSync(shipped) ? shipped : null;
}
/**
 * A body you own but may not redistribute (a Mixamo character, a purchased
 * model) goes in `models/private/`, which Git ignores. When a model is there it
 * replaces the shell's own on this machine only. GLB wins over FBX.
 *
 * `raw` is the shell file: naming one of the private models there picks it, and
 * `usePrivateModel: false` keeps the shell's own.
 */
export async function findPrivateBody(shellDir, raw = {}) {
    if (raw["usePrivateModel"] === false)
        return null;
    let names;
    try {
        names = await readdir(path.join(shellDir, "models", "private"));
    }
    catch (e) {
        if (e?.code !== "ENOENT")
            throw e;
        return null;
    }
    const pick = (re) => names.filter((n) => re.test(n)).sort()[0];
    const named = String(raw["model"] ?? "").replace(/^models\/private\//, "");
    const file = (names.includes(named) && raw["model"] !== named ? named : null) ?? pick(/\.glb$/i) ?? pick(/\.fbx$/i);
    if (!file)
        return null;
    // Mixamo exports centimetres. The shell's own scale comes on top.
    const size = Number(raw["scale"] ?? 1);
    return { model: `models/private/${file}`, scale: (/\.fbx$/i.test(file) ? 0.01 : 1) * (Number.isFinite(size) && size > 0 ? size : 1) };
}
export async function loadShellDefinition(shellDir) {
    const file = shellFile(shellDir);
    if (!file)
        throw new Error(`There is no shell.yaml in ${shellDir}`);
    let raw;
    try {
        raw = parseYaml(await readFile(file, "utf-8"));
    }
    catch (e) {
        const shipped = path.join(shellDir, "shell.yaml");
        if (file === shipped || !existsSync(shipped))
            throw e;
        console.warn(`[shell-loader] ${file} cannot be read, using shell.yaml instead: ${e?.message ?? e}`);
        raw = parseYaml(await readFile(shipped, "utf-8"));
    }
    return shellFromYaml(shellDir, raw);
}
/** The shell a parsed file describes, before or after it is saved. */
export async function shellFromYaml(shellDir, raw) {
    const voice = raw["voice"];
    const binding = raw["binding"];
    const memory = raw["memory"];
    const voiceProfile = {
        provider: String(voice?.["provider"] ?? "browser"),
        voice: String(voice?.["voice"] ?? "default"),
        ...(voice?.["apiKey"] != null ? { apiKey: String(voice["apiKey"]) } : {}),
        ...(voice?.["speed"] != null ? { speed: Number(voice["speed"]) } : {}),
        ...(voice?.["model"] != null ? { model: String(voice["model"]) } : {}),
        ...(voice?.["emotion"] != null ? { emotion: String(voice["emotion"]) } : {}),
    };
    const yamlType = String(binding?.["type"] ?? "openai");
    const rawOptions = binding?.["options"];
    const options = rawOptions != null && typeof rawOptions === "object" && !Array.isArray(rawOptions)
        ? rawOptions
        : undefined;
    let bindingConfig;
    if (yamlType === "entity") {
        const bridgeUrl = (options?.["bridgeUrl"] != null ? String(options["bridgeUrl"]) : "") ||
            (binding?.["bridgeUrl"] != null ? String(binding["bridgeUrl"]) : "");
        bindingConfig = {
            type: "entity",
            ...(bridgeUrl ? { options: { ...options, bridgeUrl } } : options ? { options } : {}),
            ...(binding?.["system"] != null ? { system: String(binding["system"]) } : {}),
        };
    }
    else if (yamlType !== "openai") {
        console.warn(`[shell-loader] binding.type "${yamlType}" is not supported — use "openai" or "entity". Coercing to openai.`);
        bindingConfig = {
            type: "openai",
            ...(binding?.["model"] != null ? { model: String(binding["model"]) } : {}),
            ...(binding?.["system"] != null ? { system: String(binding["system"]) } : {}),
            ...(options ? { options } : {}),
        };
    }
    else {
        bindingConfig = {
            type: "openai",
            ...(binding?.["model"] != null ? { model: String(binding["model"]) } : {}),
            ...(binding?.["system"] != null ? { system: String(binding["system"]) } : {}),
            ...(options ? { options } : {}),
        };
    }
    const memoryConfig = memory
        ? { path: String(memory["path"] ?? "") }
        : undefined;
    const behaviorPack = Array.isArray(raw["behaviorPack"])
        ? raw["behaviorPack"].map(String)
        : [];
    const toolSurfaces = Array.isArray(raw["toolSurfaces"])
        ? raw["toolSurfaces"].map(String)
        : undefined;
    const privateBody = await findPrivateBody(shellDir, raw);
    return {
        name: String(raw["name"] ?? ""),
        ...(raw["description"] != null ? { description: String(raw["description"]) } : {}),
        model: privateBody?.model ?? String(raw["model"] ?? "default"),
        ...(privateBody ? { scale: privateBody.scale } : raw["scale"] != null ? { scale: Number(raw["scale"]) } : {}),
        animationPack: parseAnimationPack(raw["animationPack"]),
        ...(!privateBody && raw["look"] && typeof raw["look"] === "object" ? { look: {
            ...(raw["look"]["color"] != null ? { color: String(raw["look"]["color"]) } : {}),
            ...(raw["look"]["roughness"] != null ? { roughness: Number(raw["look"]["roughness"]) } : {}),
        } } : {}),
        ...(raw["motion"] && typeof raw["motion"] === "object" ? { motion: {
            source: String(raw["motion"]["source"] ?? "clips"),
            ...(raw["motion"]["pinRoot"] != null ? { pinRoot: Boolean(raw["motion"]["pinRoot"]) } : {}),
        } } : {}),
        behaviorPack,
        ...(Array.isArray(raw["behaviors"]) ? { behaviors: raw["behaviors"] } : {}),
        voice: voiceProfile,
        ...(toolSurfaces ? { toolSurfaces } : {}),
        binding: bindingConfig,
        ...(memoryConfig ? { memory: memoryConfig } : {}),
    };
}

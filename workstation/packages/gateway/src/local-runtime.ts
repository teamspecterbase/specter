// @ts-nocheck
import { execFile } from "node:child_process";

/** Status of the local model runtime (Ollama) and the graphics card on this machine. */

export function ollamaBaseUrl(env = process.env) {
    let raw = String(env["WORKSTATION_OLLAMA_URL"] ?? env["OLLAMA_HOST"] ?? "").trim() || "127.0.0.1:11434";
    if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
    try {
        const url = new URL(raw);
        // 0.0.0.0 is an address to listen on, not one to call.
        if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
        if (!url.port && url.protocol === "http:") url.port = "11434";
        return url.origin;
    }
    catch {
        return "http://127.0.0.1:11434";
    }
}

async function ollama(path, init = {}, timeoutMs = 2500) {
    const response = await fetch(`${ollamaBaseUrl()}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
    return response.json();
}

const isEmbedder = (model) => /embed|bge-|minilm/i.test(model.name ?? "")
    || (model.details?.families ?? []).some((family) => /bert/i.test(family));

export async function localModelStatus() {
    try {
        const [ps, tags] = await Promise.all([ollama("/api/ps"), ollama("/api/tags")]);
        return {
            running: true,
            loaded: (ps.models ?? []).map((m) => ({
                name: String(m.name),
                size: Number(m.size) || 0,
                vram: Number(m.size_vram) || 0,
                embedder: isEmbedder(m),
            })),
            installed: (tags.models ?? []).map((m) => ({
                name: String(m.name),
                size: Number(m.size) || 0,
                embedder: isEmbedder(m),
            })),
        };
    }
    catch {
        return { running: false, loaded: [], installed: [] };
    }
}

/** Drop a model from memory now. Ollama unloads when asked to keep it alive for zero seconds. */
export async function unloadLocalModel(name) {
    const status = await localModelStatus();
    const targets = status.loaded.filter((m) => !name || m.name === name);
    if (name && targets.length === 0) return [];
    for (const target of targets) {
        await ollama("/api/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: target.name, keep_alive: 0 }),
        }, 10_000);
    }
    // The runner takes a moment to exit; wait so the reported memory is true.
    const names = new Set(targets.map((t) => t.name));
    for (let i = 0; i < 20; i++) {
        const now = await localModelStatus();
        if (!now.loaded.some((m) => names.has(m.name))) break;
        await new Promise((r) => setTimeout(r, 250));
    }
    return [...names];
}

export function parseGpuQuery(text) {
    const cards = String(text).split(/\r?\n/).map((line) => {
        const [name, used, total, load] = line.split(",").map((part) => part.trim());
        return { name, usedMb: Number(used), totalMb: Number(total), load: Number(load) };
    }).filter((card) => card.name && card.totalMb > 0);
    return cards.sort((a, b) => b.totalMb - a.totalMb)[0] ?? null;
}

let gpuCache = { at: 0, value: null };
export async function gpuStatus() {
    if (Date.now() - gpuCache.at < 1500) return gpuCache.value;
    const value = await new Promise((done) => {
        execFile("nvidia-smi", ["--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"], { timeout: 4000, windowsHide: true }, (error, stdout) => done(error ? null : parseGpuQuery(stdout)));
    });
    gpuCache = { at: Date.now(), value };
    return value;
}

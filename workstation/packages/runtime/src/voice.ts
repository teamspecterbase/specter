// @ts-nocheck
import { HttpsProxyAgent } from "https-proxy-agent";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
// ─── Microsoft Edge online TTS (undocumented Read Aloud API; no API key) ────
const DEFAULT_EDGE_VOICE = "en-US-JennyNeural";
/** Map common OpenAI voice ids so existing shells can switch provider to `edge`. */
const OPENAI_VOICE_TO_EDGE = {
    alloy: "en-US-JennyNeural",
    ash: "en-US-AndrewNeural",
    ballad: "en-US-BrandonNeural",
    coral: "en-US-AvaNeural",
    echo: "en-US-GuyNeural",
    fable: "en-GB-SoniaNeural",
    nova: "en-US-AriaNeural",
    onyx: "en-US-EricNeural",
    sage: "en-US-JennyNeural",
    shimmer: "en-US-AriaNeural",
    verse: "en-US-ChristopherNeural",
    default: DEFAULT_EDGE_VOICE,
};
function speedToEdgeRate(speed) {
    const pct = Math.round((speed - 1) * 100);
    if (pct >= 0)
        return `+${pct}%`;
    return `${pct}%`;
}
function resolveEdgeVoiceName(profile) {
    const fromEnv = process.env["WORKSTATION_EDGE_TTS_VOICE"]?.trim();
    const raw = (profile.voice || "").trim();
    if (!raw || raw === "default") {
        return fromEnv || DEFAULT_EDGE_VOICE;
    }
    if (/^[a-z]{2}-[A-Z]{2}-.+Neural$/i.test(raw)) {
        return raw;
    }
    const mapped = OPENAI_VOICE_TO_EDGE[raw.toLowerCase()];
    if (mapped)
        return mapped;
    return raw;
}
class EdgeVoiceEngine {
    voice;
    rate;
    proxy;
    connectionTimeout;
    constructor(profile) {
        this.voice = resolveEdgeVoiceName(profile);
        this.rate = speedToEdgeRate(profile.speed ?? 1.0);
        this.proxy = process.env["WORKSTATION_EDGE_TTS_PROXY"]?.trim() || process.env["HTTPS_PROXY"]?.trim();
        const rawTimeout = process.env["WORKSTATION_EDGE_TTS_TIMEOUT_MS"]?.trim();
        this.connectionTimeout = rawTimeout ? parseInt(rawTimeout, 10) : undefined;
    }
    async synthesize(text) {
        const tts = new MsEdgeTTS({
            ...edgeRoute(this.proxy),
            ...(this.connectionTimeout > 0 ? { connectionTimeoutMs: this.connectionTimeout } : {}),
        });
        try {
            await tts.setMetadata(this.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
            // The text goes into an XML document, so what looks like markup must not be any.
            const plain = text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
            const chunks = [];
            for await (const chunk of tts.toStream(plain, { rate: this.rate }).audioStream) chunks.push(chunk);
            if (chunks.length === 0) throw new Error("Edge TTS returned no audio");
            return { audioBase64: Buffer.concat(chunks).toString("base64") };
        }
        finally { tts.close(); }
    }
}
function edgeRoute(proxy) {
    return proxy ? { agent: new HttpsProxyAgent(proxy) } : {};
}
// ─── OpenAI TTS ─────────────────────────────────────────────────────────────
class OpenAIVoiceEngine {
    apiKey;
    voice;
    speed;
    constructor(profile) {
        const key = profile.apiKey ??
            process.env["WORKSTATION_OPENAI_API_KEY"]?.trim() ??
            process.env["OPENAI_API_KEY"]?.trim() ??
            process.env["WORKSTATION_TTS_API_KEY"]?.trim() ??
            process.env["WORKSTATION_LLM_API_KEY"]?.trim() ??
            "";
        if (!key) {
            throw new Error("OpenAI TTS requires an API key via VoiceProfile.apiKey, WORKSTATION_OPENAI_API_KEY, or OPENAI_API_KEY");
        }
        this.apiKey = key;
        this.voice = profile.voice || "alloy";
        this.speed = profile.speed ?? 1.0;
    }
    async synthesize(text) {
        const response = await fetch("https://api.openai.com/v1/audio/speech", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model: "tts-1",
                input: text,
                voice: this.voice,
                speed: this.speed,
                response_format: "mp3",
            }),
        });
        if (!response.ok) {
            const body = await response.text().catch(() => "");
            throw new Error(`OpenAI TTS failed (${response.status}): ${body}`);
        }
        const buffer = await response.arrayBuffer();
        const audioBase64 = btoa(Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join(""));
        return { audioBase64 };
    }
}
// ─── Cartesia TTS ───────────────────────────────────────────────────────────
export const CARTESIA_API = "https://api.cartesia.ai";
export const CARTESIA_VERSION = "2026-08-14";
const CARTESIA_MODEL = "sonic-3.6";
const CARTESIA_VOICE = "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4";
class CartesiaVoiceEngine {
    provider = "cartesia";
    apiKey;
    profile;
    constructor(profile) {
        this.apiKey = profile.apiKey ??
            process.env["CARTESIA_API_KEY"]?.trim() ??
            process.env["WORKSTATION_TTS_API_KEY"]?.trim() ??
            "";
        if (!this.apiKey) {
            throw new Error("Cartesia needs an API key: add it in Settings, or set CARTESIA_API_KEY.");
        }
        this.profile = profile;
    }
    async synthesize(text) {
        const { voice, model, language, speed, emotion, baseUrl } = this.profile;
        // The API takes 0.6 to 1.5; leave the settings out entirely when nothing is changed.
        const generation = {
            ...(speed && speed !== 1 ? { speed: Math.max(0.6, Math.min(1.5, speed)) } : {}),
            ...(emotion ? { emotion } : {}),
        };
        const response = await fetch(`${baseUrl ?? CARTESIA_API}/tts/bytes`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                "Cartesia-Version": CARTESIA_VERSION,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model_id: model || CARTESIA_MODEL,
                transcript: text,
                voice: { id: voice && voice !== "default" ? voice : CARTESIA_VOICE },
                ...(language ? { language } : {}),
                output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
                ...(Object.keys(generation).length ? { generation_config: generation } : {}),
            }),
        });
        if (!response.ok) {
            const why = { 401: "the API key was not accepted", 402: "the account is out of credits", 403: "the API key was not accepted", 429: "too many requests at once" }[response.status];
            const body = await response.text().catch(() => "");
            throw new Error(`Cartesia: ${why ?? `error ${response.status} ${body.slice(0, 200)}`}`);
        }
        return { audioBase64: Buffer.from(await response.arrayBuffer()).toString("base64") };
    }
}
/** The free voices, in the same shape as every other voice list. */
let edgeVoices = null;
export function listEdgeVoices() {
    edgeVoices ??= new MsEdgeTTS(edgeRoute(process.env["WORKSTATION_EDGE_TTS_PROXY"]?.trim() || process.env["HTTPS_PROXY"]?.trim())).getVoices().then((all) => all.map((v) => {
        const [lang, region] = v.Locale.split("-");
        const name = v.ShortName.replace(/^[a-z]{2,3}-[A-Z][A-Za-z]+-/, "").replace(/(Multilingual)?Neural$/, "").replace(/^[a-z]+-/, "");
        let place = v.Locale;
        try { place = new Intl.DisplayNames(["en"], { type: "language" }).of(`${lang}-${region}`) ?? v.Locale; } catch { /* keep the code */ }
        return { id: v.ShortName, name, detail: [v.Gender, place, ...(v.VoiceTag?.VoicePersonalities ?? []).slice(0, 2)].filter(Boolean).join(" · "), locale: v.Locale };
    }).sort((a, b) => Number(b.locale.startsWith("en-")) - Number(a.locale.startsWith("en-")) || a.locale.localeCompare(b.locale))
        .map(({ locale, ...v }) => v)).catch((e) => { edgeVoices = null; throw new Error("Could not load the free voices. Check the internet connection.", { cause: e }); });
    return edgeVoices;
}
// ─── Browser TTS ────────────────────────────────────────────────────────────
// The actual speech synthesis happens on the shell surface (browser/WebXR).
// This engine returns an empty payload so the surface knows to use its own TTS.
class BrowserVoiceEngine {
    async synthesize(_text) {
        return { audioBase64: "" };
    }
}
// ─── Factory ────────────────────────────────────────────────────────────────
export function createVoiceEngine(profile) {
    switch (profile.provider) {
        case "edge":
            return new EdgeVoiceEngine(profile);
        case "openai":
            return new OpenAIVoiceEngine(profile);
        case "cartesia":
            return new CartesiaVoiceEngine(profile);
        case "browser":
            return new BrowserVoiceEngine();
        default:
            throw new Error(`Unsupported voice provider: ${profile.provider}`);
    }
}

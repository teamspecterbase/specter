// @ts-nocheck
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createVoiceEngine, listEdgeVoices, CARTESIA_API, CARTESIA_VERSION } from "@workstation/runtime";

/**
 * The voices agents can speak with: which one each agent uses, the Cartesia key, and search.
 * Kept in `.runtime/voices.json`, outside version control; the key never goes back to the browser.
 */
export const VOICE_PROVIDERS = ["cartesia", "edge"];
const PREVIEW_LINE = "Hi, this is how I sound. Shall we take a look around?";

const clean = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export class VoiceStore {
  path;
  baseUrl;
  state = { cartesiaKey: "", choices: {} };
  previews = new Map();

  constructor(shellsDir, { baseUrl = CARTESIA_API } = {}) {
    this.path = join(resolve(shellsDir, ".."), ".runtime", "voices.json");
    this.baseUrl = baseUrl;
    if (!existsSync(this.path)) return;
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      this.state = { cartesiaKey: clean(saved.cartesiaKey, 512), choices: saved.choices && typeof saved.choices === "object" ? saved.choices : {} };
    } catch { /* unreadable: start over */ }
  }

  get key() { return this.state.cartesiaKey || process.env["CARTESIA_API_KEY"]?.trim() || ""; }

  async save() {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(this.state, null, 2), { encoding: "utf8", mode: 0o600 });
    await chmod(this.path, 0o600).catch(() => { });
  }

  /** What the browser may know. */
  status() {
    return { cartesia: { configured: Boolean(this.key), source: this.state.cartesiaKey ? "settings" : this.key ? "env" : null } };
  }

  async setKey(raw) {
    const key = clean(raw, 512);
    if (!key) throw new Error("Paste a Cartesia API key first.");
    if (/\s/.test(key)) throw new Error("That key has spaces in it. Copy it again from Cartesia.");
    await this.cartesia("/voices?limit=1", { key }); // Refuse a key that does not work.
    this.state.cartesiaKey = key;
    await this.save();
  }

  async removeKey() {
    this.state.cartesiaKey = "";
    await this.save();
  }

  async cartesia(path, { key = this.key, ...init } = {}) {
    if (!key) throw new Error("Add a Cartesia API key in Settings first.");
    let res;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${key}`, "Cartesia-Version": CARTESIA_VERSION, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw new Error("Could not reach Cartesia. Check the internet connection."); }
    if (res.status === 401 || res.status === 403) throw new Error("Cartesia did not accept this API key.");
    if (res.status === 402) throw new Error("Your Cartesia account is out of credits.");
    if (res.status === 429) throw new Error("Cartesia is limiting requests right now. Try again in a moment.");
    if (!res.ok) throw new Error(`Cartesia answered with an error (${res.status}).`);
    return res;
  }

  async search(provider, { q = "", after = "" } = {}) {
    const query = clean(q, 80);
    if (provider === "edge") {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const all = (await listEdgeVoices()).filter((v) => { const text = `${v.name} ${v.detail} ${v.id}`.toLowerCase(); return words.every((w) => text.includes(w)); });
      return { voices: all.slice(0, 80), next: null };
    }
    if (provider !== "cartesia") throw new Error("Unknown voice provider.");
    const params = new URLSearchParams({ limit: "40", "expand[]": "preview_file_url" });
    if (query) params.set("q", query);
    if (after) params.set("starting_after", clean(after, 80));
    const page = await (await this.cartesia(`/voices?${params}`)).json();
    const voices = (page.data ?? []).filter((v) => v.status !== "archived").map((v) => {
      if (v.preview_file_url) this.previews.set(v.id, v.preview_file_url);
      const locale = v.accents?.find((a) => a.is_native)?.locale ?? v.accents?.[0]?.locale ?? v.language ?? "";
      const kind = { masculine: "Male", feminine: "Female", gender_neutral: "Neutral" }[v.gender] ?? "";
      return { id: v.id, name: v.name, detail: [v.is_owner ? "Yours" : "", kind, locale, v.tagline || v.description].filter(Boolean).join(" · ").slice(0, 160), language: locale || undefined };
    });
    return { voices, next: page.has_more ? page.next_page ?? voices.at(-1)?.id ?? null : null };
  }

  /** A few seconds of a voice, as audio bytes. */
  async preview(provider, id) {
    const voice = clean(id, 120);
    if (!voice || !VOICE_PROVIDERS.includes(provider)) throw new Error("Unknown voice.");
    const sample = provider === "cartesia" ? this.previews.get(voice) : null;
    if (sample) {
      try {
        const url = new URL(sample);
        // The sample needs the key, which only ever goes to Cartesia itself.
        const own = url.origin === new URL(this.baseUrl).origin || (url.protocol === "https:" && /(^|\.)cartesia\.ai$/.test(url.hostname));
        const res = await fetch(url, { headers: own ? { Authorization: `Bearer ${this.key}`, "Cartesia-Version": CARTESIA_VERSION } : {}, signal: AbortSignal.timeout(10000) });
        if (res.ok) return { type: res.headers.get("content-type") ?? "audio/mpeg", bytes: Buffer.from(await res.arrayBuffer()) };
      } catch { /* say a line instead */ }
    }
    const { audioBase64 } = await this.engine({ provider, voice }).synthesize(PREVIEW_LINE);
    return { type: "audio/mpeg", bytes: Buffer.from(audioBase64, "base64") };
  }

  engine(profile) {
    return createVoiceEngine(profile.provider === "cartesia" ? { apiKey: this.key || undefined, baseUrl: this.baseUrl, ...profile } : profile);
  }

  /** The voice an agent speaks with: the one picked in the app, or the one in its shell file. */
  profileFor(slug, shellVoice) {
    const choice = this.state.choices[slug];
    if (!choice || (choice.provider === "cartesia" && !this.key)) return shellVoice;
    return { provider: choice.provider, voice: choice.voice, name: choice.name, language: choice.language, speed: shellVoice?.speed };
  }

  async choose(slug, input) {
    const provider = clean(input?.provider, 20), voice = clean(input?.voice, 120);
    if (!VOICE_PROVIDERS.includes(provider) || !voice) throw new Error("Pick a voice from the list.");
    if (provider === "cartesia" && !this.key) throw new Error("Add a Cartesia API key in Settings first.");
    this.state.choices[slug] = { provider, voice, name: clean(input.name, 80) || voice, ...(clean(input.language, 12) ? { language: clean(input.language, 12) } : {}) };
    await this.save();
    return this.state.choices[slug];
  }
}

export function describeVoice(profile) {
  const provider = String(profile?.provider ?? "browser"), voice = String(profile?.voice ?? "");
  const name = profile?.name || voice.replace(/^[a-z]{2}-[A-Z]{2}-/, "").replace(/(Multilingual)?Neural$/, "") || "Default";
  return { provider, voice, name };
}

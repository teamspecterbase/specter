// @ts-nocheck
import { createAction } from "@workstation/core";

const OFFLINE_HINT = "I'm not connected to my entity yet, so I can't think or remember right now. " +
    "Start everything with Start.bat (or `npm run start` from the repository), or check the Output tab for the bridge address.";

/**
 * Keeps a surface session alive while the entity is offline. The body, scene
 * and tools stay usable; speech gets a short explanation instead of a closed
 * socket, and every new message tries the entity again.
 */
export class ResilientBinding {
    factory;
    real = null;
    offline = false;
    lastError = "";
    sessionId;
    proactive = null;
    systemPrompt = "";
    retrying = null;
    onStatus = null;

    constructor(factory, sessionId) {
        this.factory = factory;
        this.sessionId = sessionId;
    }

    get connected() {
        return Boolean(this.real) && !this.offline;
    }

    onProactiveAction(callback) {
        this.proactive = callback;
        this.real?.onProactiveAction?.(callback);
    }

    async tryStart(timeoutMs) {
        try {
            if (!this.real) {
                this.real = this.factory();
                if (this.proactive)
                    this.real.onProactiveAction?.(this.proactive);
            }
            await Promise.race([
                this.real.start(this.systemPrompt),
                new Promise((_, reject) => setTimeout(() => reject(new Error("entity did not answer")), timeoutMs)),
            ]);
            const was = this.offline;
            this.offline = false;
            if (was) this.onStatus?.(true, "");
            return true;
        }
        catch (e) {
            this.lastError = e?.message ?? String(e);
            const was = this.offline;
            this.offline = true;
            if (!was && this.real) this.onStatus?.(false, this.lastError);
            try { await this.real?.stop?.(); } catch { /* ignore */ }
            this.real = null;
            return false;
        }
    }

    async start(systemPrompt) {
        this.systemPrompt = systemPrompt;
        if (!(await this.tryStart(6000))) {
            console.warn(`[workstation] Entity offline (${this.lastError}); the scene stays live and messages will retry.`);
        }
    }

    async handleEvent(event) {
        if (this.offline || !this.real) {
            if (!this.retrying)
                this.retrying = this.tryStart(4000).finally(() => { this.retrying = null; });
            await this.retrying;
        }
        if (this.real && !this.offline) {
            try {
                return await this.real.handleEvent(event);
            }
            catch (e) {
                this.lastError = e?.message ?? String(e);
                this.offline = true;
                throw e;
            }
        }
        if (event?.type === "event:user_speech" && event.isFinal !== false) {
            return [createAction("action:speak", this.sessionId, { text: OFFLINE_HINT })];
        }
        return [];
    }

    async injectBehaviorPrompt(prompt, context) {
        if (!this.real || this.offline || !this.real.injectBehaviorPrompt)
            return [];
        return this.real.injectBehaviorPrompt(prompt, context);
    }

    async reach() {
        if (!this.real || this.offline)
            await this.tryStart(6000);
        if (!this.real || this.offline)
            throw new Error("The agent's service is not running. Close everything and run `specter` again.");
        return this.real;
    }

    async configureInference(config, check = false) {
        return (await this.reach()).configureInference(config, check);
    }

    async tryInference(config) {
        return (await this.reach()).tryInference(config);
    }

    async agentSettings(changes = null) {
        return (await this.reach()).agentSettings(changes);
    }

    async agentBase(what) {
        return (await this.reach()).agentBase(what);
    }

    async agentFiles(ask) {
        const real = await this.reach();
        // A service that just stopped is still being waited for. An editor should not be.
        let late;
        return Promise.race([
            real.agentFiles(ask),
            new Promise((_, reject) => { late = setTimeout(() => reject(new Error("The agent's service does not answer.")), ask?.op === "models" ? 30000 : 9000); }),
        ]).finally(() => clearTimeout(late));
    }

    async stop() {
        await this.real?.stop?.();
    }
}

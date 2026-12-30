// @ts-nocheck
import { OpenAIBinding } from "./openai-binding.js";
export function createBinding(config) {
    const t = String(config.type);
    if (t === "entity") {
        throw new Error('Binding type "entity" is constructed by the gateway (EntityBridgeBinding); use createBinding only for "openai".');
    }
    if (t !== "openai") {
        throw new Error(`Unsupported binding type "${String(config.type)}". Use "openai" or "entity".`);
    }
    return new OpenAIBinding(config);
}

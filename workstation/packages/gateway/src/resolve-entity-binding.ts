// @ts-nocheck
import { loadentityInferenceFromEnv } from "@workstation/core";
export { normalizeentityInferenceBaseUrl } from "@workstation/core";
/**
 * Build the OpenAI-compatible binding config used for all shells.
 * LLM traffic always uses `the entity inference gateway` (Bearer INFERENCE_GATEWAY_TOKEN).
 */
export function resolveentityBinding(binding) {
    const { baseUrlV1, token } = loadentityInferenceFromEnv();
    const model = binding.model?.trim() ||
        process.env["WORKSTATION_INFERENCE_MODEL"]?.trim() ||
        "llama3.2";
    return {
        type: "openai",
        baseUrl: baseUrlV1,
        apiKey: token,
        model,
        system: binding.system,
        options: binding.options,
    };
}

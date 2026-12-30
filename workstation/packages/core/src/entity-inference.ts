// @ts-nocheck
/**
 * the workstation talks only to `the entity inference gateway` — the same narrow HTTP
 * surface the Python harness uses (`/v1/chat/completions`, Bearer token).
 */
/** Normalize any gateway origin to OpenAI-style `.../v1` (for `POST .../chat/completions`). */
export function normalizeentityInferenceBaseUrl(raw) {
    const t = raw.trim().replace(/\/+$/, "");
    return t.endsWith("/v1") ? t : `${t}/v1`;
}
/**
 * Read `SPECTER_INFERENCE_BASE_URL` and `INFERENCE_GATEWAY_TOKEN` from the environment.
 * Same variables as `the entity inference gateway` and `RemoteGatewayProvider` in the harness.
 */
export function loadentityInferenceFromEnv() {
    const baseEnv = process.env["SPECTER_INFERENCE_BASE_URL"]?.trim() ?? "";
    const token = process.env["INFERENCE_GATEWAY_TOKEN"]?.trim() ?? "";
    if (!baseEnv || !token) {
        throw new Error("the workstation requires SPECTER_INFERENCE_BASE_URL and INFERENCE_GATEWAY_TOKEN " +
            "(same as the Python entity inference gateway / harness remote_gateway).");
    }
    return {
        baseUrlV1: normalizeentityInferenceBaseUrl(baseEnv),
        token,
    };
}

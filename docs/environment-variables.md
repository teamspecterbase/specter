# Environment variables

The variables Specter reads.

Set variables in `.env` at the repo root (gitignored, loaded automatically) or as system/Railway env vars.

## Platform tokens

| Variable | Purpose |
|---|---|
| `TELEGRAM_TOKEN` | Telegram bot token (must match `token_env` in entity YAML) |
| `SPECTER_TELEGRAM_ALLOWED_USER_IDS` | Comma-separated Telegram user allowlist. Merged with YAML `allowed_user_ids`; preferred for real IDs. |
| `SPECTER_TELEGRAM_OPERATOR_IDS` | Comma-separated Telegram user IDs for `/privacy` operators. Merged with YAML `operator_user_ids`. |

## Deployment

| Variable | Default | Purpose |
|---|---|---|
| `SPECTER_DEPLOYMENT_MODE` | `local` | `local` or `hybrid_railway` |
| `SPECTER_INFERENCE_PROVIDER` | derived | `local`, `remote_gateway` (home tunnel gateway), `custom`, or a hosted provider: `openai`, `anthropic`, `gemini`, `openrouter`, `xai`, `groq`, `together`, `fireworks`, `mistral`, `deepseek`, `venice`. See [Hosted inference](hosted-inference.md). |
| `SPECTER_INFERENCE_BASE_URL` | — | **Gateway:** tunnel root URL (no path). **Custom:** the whole API prefix, usually ending in `/v1`. **Hosted providers:** leave it empty; an override may include `/v1` or leave it out. |
| `SPECTER_INFERENCE_TIMEOUT` | `120` | Inference request timeout (seconds) |
| `SPECTER_INFERENCE_GATEWAY_TOKEN` | — | Bearer token for **`remote_gateway`** (home inference gateway) |
| `SPECTER_CF_ACCESS_CLIENT_ID` | — | Cloudflare Access service-token client ID for the home gateway |
| `SPECTER_CF_ACCESS_CLIENT_SECRET` | — | Cloudflare Access service-token secret for the home gateway |
| `SPECTER_INFERENCE_API_KEY_ENV` | — | Env var name for the Bearer token (gateway or hosted, depending on provider) |
| `SPECTER_INFERENCE_PASS_NUM_CTX` | — | `true` / `false`: send Ollama-style `options.num_ctx` on chat. Use **`false`** for strict OpenAI-compatible hosts (OpenRouter, Venice, etc.). |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `XAI_API_KEY`, `GROQ_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `VENICE_API_KEY` | — | The key of the provider you use, unless `SPECTER_INFERENCE_API_KEY_ENV` names another variable. With Anthropic, `OPENAI_API_KEY` also turns on memory search. |
| `SPECTER_TIMEZONE` | — | IANA timezone (e.g. `America/New_York`) |
| `SPECTER_INFERENCE_MODEL` | — | Runtime chat model override for both reflex and deliberate cognition. |
| `SPECTER_EMBEDDING_MODEL` | — | Runtime embedding model override. It must emit the configured memory width (768 by default). |
| `SPECTER_EMBEDDING_DIMENSIONS` | `768` | Memory width. Changing it makes stored memories incomparable with new ones. |

## Ollama

| Variable | Default | Purpose |
|---|---|---|
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Override Ollama URL |

## Database

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string. When set, all structured memory uses Postgres instead of SQLite. |

## Execution

| Variable | Default | Purpose |
|---|---|---|
| `SPECTER_EXECUTION_RPC_URL` | — | Remote execution host URL |
| `SPECTER_EXECUTION_RPC_TOKEN` | — | Bearer token for execution RPC |
| `SPECTER_EXECUTION_WORKSPACE_DIR` | — | Pin workspace root (e.g. `/app/data` on Railway). Also anchors the **persistent venv** (`$WORKSPACE/.venv`) and `HOME` for Railway entrypoint. |
| `SPECTER_SKIP_VOLUME_VENV` | `0` | Set to `1` to use the image Python instead of `$WORKSPACE/.venv` (debug only). |
| `SPECTER_VOLUME_HOME` | `$WORKSPACE/.home` | Override `HOME` on the volume (pip / Playwright caches). |
| `SPECTER_EXECUTION_REQUIRE_RAILWAY` | `false` | Block all local execution when not on Railway |

## Home gateway

| Variable | Default | Purpose |
|---|---|---|
| `SPECTER_PYTHON` | — | Optional full path to `python3` for `scripts/gateway.sh` when the interpreter on `PATH` is not the one with Specter installed (common on macOS with multiple Pythons). |
| `INFERENCE_GATEWAY_TOKEN` | — | Bearer token (must match worker's `SPECTER_INFERENCE_GATEWAY_TOKEN`) |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Upstream Ollama URL |
| `INFERENCE_GATEWAY_HOST` | `127.0.0.1` | Gateway listen address |
| `INFERENCE_GATEWAY_PORT` | `8010` | Gateway listen port |
| `INFERENCE_GATEWAY_BACKEND_TIMEOUT` | `120` | Timeout for Ollama requests |
| `INFERENCE_GATEWAY_MAX_BODY_BYTES` | `8000000` | Max request body size |
| `CF_ACCESS_TEAM_DOMAIN` | — | Cloudflare Access HTTPS team domain used as JWT issuer |
| `CF_ACCESS_AUD` | — | Cloudflare Access application audience tag |
| `INFERENCE_GATEWAY_REQUIRE_CF_ACCESS` | `false` | Validate Access JWTs on Cloudflare-originated requests; the tunnel launcher forces `true` |
| `INFERENCE_GATEWAY_RATE_LIMIT_WINDOW_SECONDS` | `60` | Origin rate-limit window |
| `INFERENCE_GATEWAY_RATE_LIMIT_UNAUTHENTICATED` | `10` | Unauthenticated requests per caller/window |
| `INFERENCE_GATEWAY_RATE_LIMIT_AUTHENTICATED` | `90` | Authenticated requests per caller/window |
| `INFERENCE_GATEWAY_RATE_LIMIT_GLOBAL` | `180` | Global authenticated requests/window |

## What the agent may do

| Variable | Purpose |
|---|---|
| `SPECTER_TOOL_APPROVAL` | `ask`, `allow` or `never`: overrides the choice in Settings. See [safety and cost](safety-and-cost.md) |
| `SPECTER_BASE` | `0` switches off the wallet and the services on Base for every agent. See [Wallet and services on Base](base.md) |
| `SPECTER_BUILDER_CODE` | Another [Builder Code](base.md#builder-code) for contract calls on Base, or `off` |
| `SPECTER_WEB_ALLOW_PRIVATE` | `1` lets web tools open addresses on this computer and the local network |
| `SPECTER_BROWSER` | Path to the browser its screens use, instead of the Edge, Chrome or Chromium found by itself |

## Workstation

These go in `workstation/.env`.

| Variable | Default | Purpose |
|---|---|---|
| `WORKSTATION_ENTITY_BRIDGE_URL` | — | The entity to talk to. Setup writes `ws://127.0.0.1:7878/` |
| `WORKSTATION_ENTITY_BRIDGE_TOKEN` | — | The same value as `SPECTER_BRIDGE_TOKEN` |
| `WORKSTATION_PORT` | `3000` | Desktop address |
| `WORKSTATION_HEADSET` | on | `0` closes the headset address |
| `WORKSTATION_HEADSET_PORT` | port + 1 | Headset address (HTTPS) |
| `WORKSTATION_MOTION_ENGINE` | `auto` | `auto`, `ardy` or `builtin`, until you choose in Settings |
| `WORKSTATION_ARDY_DISTRO` | — | WSL distribution that has ARDY |
| `WORKSTATION_MOTION_STREAM_URL` | — | Read motion from a service you run; `off` disables it |
| `WORKSTATION_OPENAI_API_KEY` | — | Voice transcription in the headset, and OpenAI voices |
| `CARTESIA_API_KEY` | — | Cartesia voices, if you do not paste the key in Settings |

## World bridge

| Variable | Purpose |
|---|---|
| `SPECTER_BRIDGE_PORT` | Starts the world bridge on this port (default suggestion `7878`). Unset = no bridge. |
| `SPECTER_BRIDGE_HOST` | Bind address (default `127.0.0.1`). Expose beyond loopback only on a trusted network or behind TLS. |
| `SPECTER_BRIDGE_TOKEN` | Bearer credential the world client must send. Required for any non-loopback bridge. |
| `SPECTER_BRIDGE_PERSON_ID` | Person key the world uses, so the relationship is the same one built on Telegram (`/whoami`). |
| `SPECTER_BRIDGE_PERSON_NAME` | Display name for that person in the world (default `You`). |

## Object storage

| Variable | Purpose |
|---|---|
| `SPECTER_ATTACHMENTS_BACKEND` | `local_disk` or `object_s3_compat` |
| `SPECTER_S3_ENDPOINT_URL` | S3-compatible endpoint |
| `SPECTER_S3_BUCKET` | Bucket name |
| `SPECTER_S3_ACCESS_KEY` | Access key |
| `SPECTER_S3_SECRET_KEY` | Secret key |

## Optional tools

| Variable | Purpose |
|---|---|
| `FIRECRAWL_API_KEY` | Firecrawl key for enhanced web search/scrape |
| `FAL_API_KEY` | Fal key for image generation |
| `HOME_ASSISTANT_URL` | Home Assistant API URL for IoT tools |
| `HOME_ASSISTANT_TOKEN` | Home Assistant Long-Lived Access Token |
| `MASTODON_URL` | Mastodon instance URL for social broadcast tools |
| `MASTODON_ACCESS_TOKEN` | Mastodon access token |
| `X_API_KEY` | X (Twitter) API Key |
| `X_API_SECRET` | X (Twitter) API Secret |
| `X_ACCESS_TOKEN` | X (Twitter) Access Token |
| `X_ACCESS_SECRET` | X (Twitter) Access Secret |

## Railway

| Variable | Purpose |
|---|---|
| `SPECTER_ENTITY` | Entity name to run (e.g. `rook`) |
| `SPECTER_RAILWAY_ROLE` | `worker`, `api` or `hands` |
| `PORT` | API listen port (default `8080`) |

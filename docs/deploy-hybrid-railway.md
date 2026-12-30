# Hybrid Railway

Run inference at home, entity on Railway with Postgres.

The hybrid deployment splits the stack: inference stays on your home GPU (Ollama + gateway + Cloudflare Tunnel), while the entity worker runs on Railway with Postgres for durable memory.

## Architecture

The hybrid stack splits across two hosts:

| Home PC | Railway |
|---|---|
| Ollama (Gemma 4) | Specter worker |
| Inference Gateway | Telegram |
| Cloudflare Tunnel | Postgres (memory) |
| | Volume (`/app/data`) |

The Railway worker sends inference requests to your home GPU through the Cloudflare Tunnel. Everything else — platforms, memory, tools — runs in the cloud container.

A hosted API works in place of the home gateway: set `SPECTER_INFERENCE_PROVIDER` and that provider's key on the worker. See [Hosted inference](hosted-inference.md).

## Setup wizard

```bash
specter setup --profile hybrid
```

The wizard walks through `.env`, gateway token, optional automated Cloudflare Tunnel + DNS, optional home stack start, health checks, entity selection, and Railway variables / volume / deploy.

For the **gateway piece only**:

```bash
specter gateway setup
```

## Manual setup

### Home side

1. Set the gateway token in `.env`:

```env
INFERENCE_GATEWAY_TOKEN=your_secret_here
CF_ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
CF_ACCESS_AUD=your_application_audience
SPECTER_CF_ACCESS_CLIENT_ID=your_service_token_id
SPECTER_CF_ACCESS_CLIENT_SECRET=your_service_token_secret
```

2. Configure and start the Cloudflare Tunnel pointing at your gateway (default `127.0.0.1:8010`).

3. Start the home stack:

```bash
specter gateway on
```

On **Windows** this runs `scripts/gateway.ps1`; on **macOS and Linux** it runs `scripts/gateway.sh`. See [Gateway](inference-gateway.md) for dependencies (`curl`, `cloudflared`, Ollama, correct Python).

### Railway side

1. Link the repo:

```bash
railway link
```

2. Set environment variables on the worker service.

**Default hybrid (home GPU + tunnel):**

```env
SPECTER_DEPLOYMENT_MODE=hybrid_railway
SPECTER_INFERENCE_PROVIDER=remote_gateway
SPECTER_INFERENCE_BASE_URL=https://your-tunnel.example.com
SPECTER_INFERENCE_GATEWAY_TOKEN=your_secret_here
SPECTER_CF_ACCESS_CLIENT_ID=your_service_token_id
SPECTER_CF_ACCESS_CLIENT_SECRET=your_service_token_secret
SPECTER_ENTITY=rook
DATABASE_URL=postgresql://...
TELEGRAM_TOKEN=your_telegram_token
```

**With a hosted API instead** (no tunnel): for example `SPECTER_INFERENCE_PROVIDER=openrouter`, `OPENROUTER_API_KEY=...`, `SPECTER_INFERENCE_MODEL=...` and `SPECTER_INFERENCE_PASS_NUM_CTX=false`. See [Hosted inference](hosted-inference.md).

3. Deploy:

```bash
railway up
```

## Execution

Shell, filesystem, and code tools execute in the Railway container by default (when `RAILWAY_ENVIRONMENT` is set).

| Scenario | Where tools run |
|---|---|
| On Railway, no RPC URL | In the container |
| On Railway, with RPC URL | RPC host (falls back to container if unreachable) |
| On your laptop, hybrid mode | Blocked unless `tools.execution.allow_local: true` |

To hard-block local execution:

```env
SPECTER_EXECUTION_REQUIRE_RAILWAY=true
```

## Docker

The image contains every file in `configs/entities/`, so `SPECTER_ENTITY=rook` works as it is. The `railway.json` start command auto-selects worker or API role based on `SPECTER_RAILWAY_ROLE`.

### Persistent Python environment on the volume

The worker and API processes **do not** rely only on packages baked into the image layer. At startup, `docker/entrypoint-railway.sh`:

1. Uses **`SPECTER_EXECUTION_WORKSPACE_DIR`** (default **`/app/data`** if unset) as the mount where the “canonical machine” lives.
2. Creates **`$WORKSPACE/.venv`** and installs **`/app[railway,api,full]`** into that venv when `pyproject.toml` changes (SHA stamp in `.venv/.pyproject_sha`).
3. Sets **`HOME`** to **`$WORKSPACE/.home`**, **`PIP_CACHE_DIR`**, **`XDG_CACHE_HOME`**, and **`PLAYWRIGHT_BROWSERS_PATH`** under the volume so optional extras and browser binaries **survive redeploys** as long as the volume is attached.

Set **`SPECTER_EXECUTION_WORKSPACE_DIR=/app/data`** on the service (see setup wizard). The image still contains a bootstrap install for debugging; set **`SPECTER_SKIP_VOLUME_VENV=1`** to run with the image Python only.

Install-time extras in `pyproject.toml` (`full` = voice, PDF, YouTube, Playwright, fal, plus `railway` and `api`) are therefore **available and persistent** on the volume-backed venv, not only in the ephemeral container root.

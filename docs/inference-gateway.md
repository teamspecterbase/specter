# Gateway

The home inference gateway for hybrid deployments.

The inference gateway is a lightweight FastAPI proxy that sits between Cloudflare Tunnel and your local Ollama instance. It handles bearer auth, Cloudflare Access JWT verification, origin-side rate limiting, request forwarding, and timeout management.

Hosted APIs do not use this gateway; Specter calls them directly. See [Hosted inference](hosted-inference.md).

## Setup

```bash
specter gateway setup
```

Interactive walkthrough: tunnel configuration, gateway env vars, and `.env` setup. When the platform helper script is present (see below), the wizard can start the stack immediately after.

## Install

The gateway requires the `gateway` extra:

```bash
pip install 'specter[gateway]'
```

## Controls

```bash
specter gateway on          # start Ollama + gateway + cloudflared
specter gateway off         # stop everything
specter gateway status      # check what's running
specter gateway restart     # off then on (2s pause)
```

Add `--leave-ollama-running` to `off` or `restart` if you only want to bounce the tunnel and gateway.

`specter gateway on | off | status | restart` invoke a **platform helper script** from the repo: `scripts/gateway.ps1` on Windows, or `scripts/gateway.sh` on macOS and Linux (bash). `gateway setup` works on any OS for tunnel/token/`.env` configuration even if you start processes manually.

## Configuration

Environment variables (set in `.env` or system env):

| Variable | Default | Purpose |
|---|---|---|
| `INFERENCE_GATEWAY_TOKEN` | — | Bearer token for auth (must match worker's `SPECTER_INFERENCE_GATEWAY_TOKEN`) |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Upstream Ollama URL |
| `INFERENCE_GATEWAY_HOST` | `127.0.0.1` | Gateway listen address |
| `INFERENCE_GATEWAY_PORT` | `8010` | Gateway listen port |
| `INFERENCE_GATEWAY_BACKEND_TIMEOUT` | `120` | Timeout for Ollama requests (seconds) |
| `INFERENCE_GATEWAY_MAX_BODY_BYTES` | `8000000` | Max request body size |
| `CF_ACCESS_TEAM_DOMAIN` | — | Access issuer, such as `https://team.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | — | Access application audience tag validated at the origin |
| `SPECTER_CF_ACCESS_CLIENT_ID` | — | Service-token client ID used by probes and remote callers |
| `SPECTER_CF_ACCESS_CLIENT_SECRET` | — | Service-token secret used by probes and remote callers |
| `INFERENCE_GATEWAY_REQUIRE_CF_ACCESS` | `false` | Require a valid `Cf-Access-Jwt-Assertion` on Cloudflare-originated requests; the launcher sets this to `true` |
| `INFERENCE_GATEWAY_RATE_LIMIT_WINDOW_SECONDS` | `60` | Sliding-window duration |
| `INFERENCE_GATEWAY_RATE_LIMIT_UNAUTHENTICATED` | `10` | Requests per caller/window before bearer authentication |
| `INFERENCE_GATEWAY_RATE_LIMIT_AUTHENTICATED` | `90` | Requests per caller/window with a valid bearer |
| `INFERENCE_GATEWAY_RATE_LIMIT_GLOBAL` | `180` | Global authenticated requests/window |

## Security

- Bind to `127.0.0.1` only — the tunnel handles external access
- Terminate the tunnel at the gateway, not a broad reverse proxy
- Use a strong, random bearer token
- The token lookup order: `INFERENCE_GATEWAY_TOKEN` → `SPECTER_INFERENCE_GATEWAY_TOKEN` → `.env` keys

Create a Cloudflare Access self-hosted application for the tunnel hostname and add a `Service Auth` policy. Give Railway the same `SPECTER_CF_ACCESS_CLIENT_ID` and `SPECTER_CF_ACCESS_CLIENT_SECRET`. Keep Cloudflare WAF rate limiting enabled as a second layer; the origin independently rate limits requests.

`specter gateway on` fails closed unless the Access issuer, audience, and service-token settings are all present. Public requests must pass Access at the edge, present a cryptographically valid Access JWT at the origin, and then pass the separate inference bearer check. Direct loopback health checks still work with the inference bearer alone.

## Helper scripts and OS notes

The home stack needs **Ollama**, **cloudflared**, **`curl`**, and a Python interpreter where **`python -m specter.inference_gateway`** resolves (e.g. your `uv`/`venv` environment). If the wrong interpreter is picked up, set **`SPECTER_PYTHON`** to the full path to `python3`.

On **macOS**, install **Ollama** and **cloudflared** (e.g. [Homebrew](https://brew.sh/) — `cloudflared` is often under `/opt/homebrew/bin` or `/usr/local/bin`). The CLI and scripts look there when `cloudflared` is not on `PATH`.

### Windows

Batch shortcuts (optional):

```
scripts/windows/gateway-on.cmd
scripts/windows/gateway-off.cmd
scripts/windows/gateway-status.cmd
scripts/windows/gateway-restart.cmd
```

Direct PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\gateway.ps1 on
```

### macOS and Linux

The same operations use bash (the `specter gateway` CLI calls this for you):

```bash
bash scripts/gateway.sh on
```

Run from the **repository root** so `.env` and imports resolve the same way as the CLI.

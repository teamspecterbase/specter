# Local deployment

Run everything on one machine with Ollama.

Ollama handles inference and Specter handles everything else, all on your machine. To set it up, run `specter setup --profile local`.

## Prerequisites

Ollama installed and in your PATH
Models pulled: `gemma4:26b` and `nomic-embed-text`
GPU with 16 GB+ VRAM (see [Hardware](hardware.md))

## Running

  #### CLI only
    ```bash
    specter talk rook --ollama
    ```
    Direct conversation, no daemon. Good for testing and development.
  
  #### Full daemon
    ```bash
    specter run rook --ollama
    ```
    Heartbeat, soma, memory consolidation, initiative, and every platform in entity YAML.
  
  #### Fresh machine
    ```bash
    specter run rook --ollama --pull-models
    ```
    Also downloads chat + embedding models from the Ollama library.
  

The `--ollama` flag probes the configured URL (default `http://localhost:11434`) and runs `ollama serve` in the background if the endpoint is unreachable. It does not re-download models unless `--pull-models` is added.

## What runs

| Component | Details |
|---|---|
| **Ollama** | Chat models (reflex + deliberate) and embedding model, loaded on demand |
| **Daemon** | Heartbeat, soma ticks, memory consolidation, drive checks, wake cycles |
| **Platforms** | Every platform in entity YAML (CLI, Telegram) |
| **Tools** | Shell, filesystem, code execution — all on local machine |

## Stopping

```bash
specter stop
```

| Flag | Effect |
|---|---|
| `--dry-run` | Show what would be stopped |
| `--skip-gateway` | Don't run gateway shutdown |
| `--leave-ollama-running` | Keep Ollama alive |

## Ollama troubleshooting

If Ollama falls back to CPU unexpectedly on Windows, run `scripts/ollama-reset.ps1`. It stops everything, clears stale processes, sets safe defaults (`OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_KEEP_ALIVE=60s`) and starts the stack again.

## Configuration

```yaml
deployment:
  mode: local

ollama:
  base_url: "http://localhost:11434"
  timeout: 120
  retry_attempts: 3

models:
  reflex: "gemma4:26b"
  deliberate: "gemma4:26b"
  embedding: "nomic-embed-text"
```

Override models per entity under `cognition.reflex_model` / `cognition.deliberate_model`.

To use a hosted API on this machine instead, see [Hosted inference](hosted-inference.md).


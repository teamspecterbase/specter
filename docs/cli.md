# CLI reference

Every Specter command and its flags.

On Windows, Setup puts a `specter` command on your PATH that controls the whole app:
`specter`, `stop`, `restart`, `status`, `logs`, `update`, `rollback`, `channel`, `rebuild`, `live`, `ardy`, `report`,
`setup`, `brain` and `path` (see the [README](../README.md)). It passes everything else to the commands below. The words both
know belong to the app on their own and to the agent when something follows: `specter status`
is the app, `specter status rook` is Rook. `specter agent <command>` always means the
commands below. Elsewhere, run them with `uv run specter`.

## Entity commands

### `specter create`

Interactive genesis wizard. Creates a new entity YAML file in `configs/entities/`.

### `specter talk <entity>`

CLI conversation with no daemon. Direct 1:1 chat in the terminal.

```bash
specter talk rook
specter talk rook --ollama              # start Ollama if needed
specter talk rook --ollama --pull-models # also download models
```

### `specter ask <entity> <message>`

One message, one reply, then it exits. Takes `--ollama` and `--pull-models` too.

### `specter run <entity>`

Daemon mode. Starts the heartbeat, soma, memory consolidation, initiative, and every platform in entity YAML.

```bash
specter run rook
specter run rook --ollama
specter run rook --ollama --pull-models
```

### `specter worker <entity>`

Daemon + platforms without CLI REPL. Intended for Railway worker containers.

### `specter status <entity>`

Show emotional state, drives, paths, and runtime info.

### `specter evolve <entity>`

Force one trait evolution cycle. For debugging and development.

### `specter knowledge <entity>`

Create or open `knowledge.md` in `$EDITOR`.

### `specter journal <entity>`

Create or open `journal.md` in `$EDITOR`.

### `specter recall <entity> "<query>"`

Semantic search over episodic memory. `--database-url` searches a Postgres memory.

### `specter seeds <entity>` and `specter trace <entity>`

Recent outside seeds for [GEN](gen.md), and which fragments came of them. `--last N` sets how many.

### `specter soma-reset <entity> [--yes]`

Put the body back to its starting values: bars, affects and inner voice. Restart the entity afterwards.

### `specter wipe <entity> [--yes]`

Clear rolling chat history and wipe SQLite/Postgres memory. Destructive — prompts for confirmation unless `--yes` is passed.

## Portable entities

An entity can be moved as one file or folder that holds everything it is. Exports are checked for damage, but not
encrypted: treat one like the memories in it.

| Command | What it does |
|---|---|
| `specter export <entity> <destination>` | Write the whole entity to a `.specter` archive |
| `specter import <archive>` | Restore an archive, or an older YAML + `memory.db` bundle. `--activate-hybrid` restores into Postgres, with `--database-url`, `--state-root` and `--lease-holder` |
| `specter init <entity> [destination]` | Turn a runtime entity into an open, portable folder |
| `specter open <archive> [destination]` | Unpack an archive into a verified folder |
| `specter verify <archive or folder>` | Check structure and integrity |
| `specter manifest <archive or folder>` | Print the manifest |
| `specter recover <folder>` | Repair the working copy after a session that was cut off |

## Proposed changes

`specter change` proposes lasting changes to an entity and records what it says about them, without loading a model:
`propose <entity> <changes.json>`, `list <entity>`, `show <entity> <proposal>`, `respond <entity> <proposal> <response>`,
`withdraw <entity> <proposal> <reason>` and `verify <entity>`.

## Setup commands

### `specter setup`

Guided local-first setup for inference, `.env`, and Entity creation. Cloudflare
and Railway are entered only through the explicit advanced hybrid profile.

```bash
specter setup                         # interactive; hosted is the fastest default
specter setup --profile hosted        # provider API, local Entity runtime
specter setup --profile local         # Ollama, local Entity runtime
specter setup --profile hybrid        # advanced protected gateway + Railway
```

Hosted setup knows the providers in [Hosted inference](hosted-inference.md) and any other OpenAI-compatible
endpoint. The gateway has a wizard of its own: `specter gateway setup`.

### `specter stop`

Stop local Specter processes, gateway, and Ollama.

| Flag | Effect |
|---|---|
| `--dry-run` | Show what would be stopped |
| `--skip-gateway` | Don't run gateway shutdown |
| `--leave-ollama-running` | Keep Ollama alive |
| `--tunnel-name NAME` | Tunnel name for gateway off |

### `specter update`

Update this install from the repository it was cloned from. `--dry-run` shows what would run, `--no-pip` skips the
install step. On Windows, `specter update` updates the whole app instead.

### `specter version`

Print the version, as `specter --version` does.

### `specter hands`

Run the remote execution host that `SPECTER_EXECUTION_RPC_URL` points to (`--host`, default `127.0.0.1`; `--port`, default `8020`).

### `specter api`

Start the HTTP health API.

```bash
specter api --host 0.0.0.0 --port 8080
```

Requires: `pip install 'specter[api]'`

## Gateway commands

### `specter gateway setup`

Interactive gateway configuration: tunnel, token, `.env`, optional stack start.

Flags: `--tunnel-name`, `--cloudflared-config`, `--gateway-host`, `--gateway-port`, `--skip-tunnel-bootstrap`

### `specter gateway on | off | status | restart`

Control the home inference stack (Ollama + gateway + cloudflared).

| Command | What it does |
|---|---|
| `on` | Start all three services |
| `off` | Stop all three |
| `status` | Check what's running |
| `restart` | Off then on (2s pause) |

Flags for `on`/`status`/`restart`: `--tunnel-name`, `--cloudflared-config`, `--tunnel-url`, `--gateway-host`, `--gateway-port`

Flags for `off`/`restart`: `--tunnel-name`, `--leave-ollama-running`

`gateway on | off | status | restart` run **`scripts/gateway.ps1`** on Windows and **`scripts/gateway.sh`** on macOS and Linux. `gateway setup` works on any OS.


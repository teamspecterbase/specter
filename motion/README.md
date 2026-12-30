# Specter motion service

Streams a being's body to world clients at the motion model's frame rate.

```text
being (intent: "crosses his arms, guarded")  ─▶  motion service  ─▶  30 poses/sec  ─▶  gateway /motion  ─▶  browser
```

The workstation starts this for you ([docs/motion.md](../docs/motion.md)). Run it by hand to work on the motion itself.

## Run

From the repository:

```bash
uv sync --project motion
uv run --project motion python -m specter_motion --engine mock     # the built-in body, no GPU
python -m specter_motion --engine ardy                             # NVIDIA ARDY (inside ARDY's environment)
python -m specter_motion --engine ardy --no-text-encoder           # cached prompts only
```

Start it before the workstation and the app uses it.

Change what the body is doing:

```bash
curl -X POST localhost:7880/intent -d '{"prompt": "waves at someone"}'
curl -X POST localhost:7880/intent -d '{"prompt": "walks over", "target": [0, 2]}'
curl localhost:7880/health
```

## Protocol (WebSocket `/`)

| Server → client | |
|---|---|
| `hello` | `fps`, `skeleton`, `joints`, `parents`, `offsets` (rest offset from parent, meters, Y up, facing +Z), current `intent` |
| `frame` | `i`, `root` [x, y, z], `rot`: one local quaternion [x, y, z, w] per joint |
| `intent` | the body's current `prompt`, `target`, `look_at` |

| Client → server | |
|---|---|
| `intent` | `prompt`, optional `target` [x, z], optional `look_at` [x, y, z] |
| `ping` | keepalive |

Controllers that only send intents connect with `?frames=0`. Every client has its own
send queue, so a slow client drops its own frames and never stalls the stream.

## Engines

- **mock**: the built-in body. It walks, runs, turns, sits, crouches and jumps, keeps its feet planted, and knows
  about 25 gestures, chosen by keywords in the prompt.
- **ardy**: ARDY SOMA 30 fps, one autoregressive window at a time. New intents discard
  buffered frames beyond a small margin so changes land quickly. Prompt embeddings are
  cached on disk, so the 8B text encoder is only needed the first time a prompt is used.
  Root targets are accepted but not yet passed to ARDY as constraints.
- **replay**: plays recorded ARDY clips (`.npz`), given with `--clips`.

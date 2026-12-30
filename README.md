<p align="center">
  <img src="assets/logo.png" width="180" alt="Specter logo: a white ghost with a command prompt for a face, on blue">
</p>

<h1 align="center">Specter</h1>

**A 3D workstation where AI agents have bodies.** Give an agent a task and
watch it work: it stands in the scene, talks to you, opens a brief or a terminal
beside it and points at what it's doing. The same scene runs on your desktop and
in a headset, in VR or in passthrough with your own room around you.

- **Desktop first.** A docked editor: outliner, viewport, inspector, chat,
  activity timeline, an agent library and a store.
- **A wallet, built in.** Connect your Coinbase Wallet once and every agent can check balances, send, swap
  and pay for services on Base. You approve each time. See [docs/base.md](docs/base.md).
- **Headset when you want it.** Open the same address in Meta Quest Browser and
  switch to VR or Passthrough. No app to install on the headset.
- **Bodies that move live.** Motion is made as the agent acts, not played from canned
  animation clips: by NVIDIA ARDY on your GPU, or by the built-in body without one.
- **A real mind behind it.** Each agent is a persistent entity with memory,
  moods and tools, running on the brain you choose: a cheap hosted model, or
  fully local.

## Get it running (Windows)

Like other open-source editors, you build it from this repository.

**You need:** Windows 10 or 11 and [Git](https://git-scm.com/download/win).
Setup installs [Node.js 22](https://nodejs.org) and [uv](https://docs.astral.sh/uv/)
if they are missing. For the brain, have an API key ready (Claude, OpenAI or
another provider), or [Ollama](https://ollama.com/) for fully local. No graphics card is
needed beyond one that can show 3D. A headset is optional.

```bat
git clone https://github.com/teamspecterbase/specter.git
cd specter
Setup.bat
```

Setup installs everything, builds the workstation and puts the `specter` command on your PATH.
Then open a new terminal, in any folder, and type `specter`. The app asks for your model and
key the first time, checks them, and shows you around.

| Command | |
|---|---|
| `specter` | Launch, and open the app at `http://localhost:3000`. If it is already running, just open it |
| `specter stop` | Stop everything |
| `specter restart` | Stop, then launch again |
| `specter status` | What is running, and which version |
| `specter logs` | Follow the logs. Add `entity` or `workstation` for one of them |
| `specter update` | Get the newest version and rebuild, even if there is nothing new. Restarts Specter if it was running, and open tabs reload |
| `specter rollback` | Go back to the version before the last update, or to one you name: `specter rollback v0.2.0` |
| `specter channel` | Which updates you get: `stable` (releases, the default for new installs) or `main` (every change as it is made) |
| `specter rebuild` | Build again from the code in this folder, without downloading. For your own changes, or if something looks out of date |
| `specter live` | Let Claude, Codex or a script edit the app while you use it (below) |
| `specter ardy` | Install ARDY, which generates body motion live on an NVIDIA GPU with 16 GB or more |
| `specter report` | Make a text file for a bug report: logs and system details, without your keys |
| `specter setup` | Install again or repair |
| `specter brain` | Choose the brain again. You can also change it in Settings |
| `specter path off` | Take the command off your PATH |

`specter` runs in the background, so you can close the terminal. Prefer a window that stops
everything when you close it? Use **Start.bat**. Your keys stay in `.env`, which git ignores.

### What it may do, and what it costs

The agent asks before it runs a command or program on your computer, sends a message, or uses a
connected service, and shows you exactly what it wants to do. It works in a folder of its own.
With an API model, the status bar shows what today has cost so far, and it stops at a daily limit
you choose. Details: [docs/safety-and-cost.md](docs/safety-and-cost.md).

### Let Claude or Codex edit it while you use it

`specter live` is a command line for the open app, made for coding agents. Changes show in
your window at once: no reload, no screen control, and your camera stays where it is.

Open Claude Code or Codex in this folder and ask, for example, *"make this chair red and put
a lamp on the table next to it"*. They know what you are looking at and what your mouse is
on. To let them do it from any folder, run this once:

```bat
specter live teach
```

They can move, add, copy and remove things, change materials, lights, fog and sky, direct
the agent, restyle the interface, take pictures from any angle to check their work, and run
code in the page. **Ctrl+Z** undoes what they did, and edits are saved per scene. The
commands work only from this PC, with a token kept in `workstation/.runtime/`. Anything that
can read that token can run code in the app, so treat it like access to your account.
The guide is in [docs/live.md](docs/live.md).

### Using a headset (Meta Quest)

**Help > Open on a headset** shows a short address, such as `192.168.1.20:3001`,
and a code. With the PC and the Quest on the same network:

1. Open the address in **Meta Quest Browser**.
2. Accept the certificate warning (the certificate is made on your PC; you
   accept it once).
3. Enter the six-digit code from your computer. It comes up there by itself.
4. Choose **VR** (the scene around you) or **Passthrough** (your room, with the
   agent in it) at the top right.

You enter a code once per headset. A code lets one device in and lasts ten minutes;
after five wrong ones there is none until you press **New code**. To shut out every
device you let in, delete `workstation\.runtime\surface-token` and restart.

### What runs on your GPU

The recommended setup is an **API brain** with **ARDY on your GPU**: replies come
from a hosted model, and the graphics card is free to move the body. The cog at
the bottom left opens Settings, with one switch each for:

- **API brain**: Claude, OpenAI and others. Turning it on unloads the local model.
- **Local model brain**: a model in Ollama on this PC, with an **Unload** button.
- **ARDY body motion**: motion generated live on the GPU. Install it with
  `specter ardy` (about 45 GB; see [docs/motion.md](docs/motion.md)). Until it is ready, or
  without it, the built-in body walks, talks and gestures on any computer.

One brain is always on, so turning one off turns the other on. ARDY waits while
a local model is the brain, unless you switch it on yourself.

### Your own character

Put one rigged `.glb` or `.fbx` with a Mixamo-style skeleton in
`workstation\shells\rook\models\private\` and reload the page. It replaces the
agent's body on your machine. Git ignores that folder, because Mixamo and most
marketplaces do not allow their raw character files to be redistributed.

### Other platforms

The workstation runs anywhere Node 22 and uv do. From the repository:

```bash
uv sync && uv sync --project motion
uv run specter setup
(cd workstation && npm install && npm run build)
uv run specter run rook &              # the agent
(cd workstation && npm start)          # http://localhost:3000, runs the body motion too
```

Pair the agent with the workstation by putting the same token in `.env`
(`SPECTER_BRIDGE_PORT=7878`, `SPECTER_BRIDGE_TOKEN=…`) and in
`workstation/.env` (`WORKSTATION_ENTITY_BRIDGE_URL=ws://127.0.0.1:7878/`,
`WORKSTATION_ENTITY_BRIDGE_TOKEN=…`).

## Using the workstation

Every panel closes with its ×, resizes by dragging its edge (double-click the edge to reset it),
and opens again from the bar on the far left or the **Window** menu. The layout is remembered.

| Area | What it does |
|---|---|
| **Title bar** | Menus, the open scene and agent, Desktop / VR / Passthrough, connection state |
| **Tool rail** | Select (1), move (2) and rotate (3) the agent; open and close every panel; terminal; frame the agent (F) |
| **Outliner** | The scene (art, lights, named prop anchors), agents, open panels. Click an anchor to look at it |
| **Viewport** | The live scene, played like a life sim (controls below). Toggle the environment, grid and agent overlays |
| **Inspector** | The agent's transform, body, motion (type a prompt and press Play), brain and surfaces; the Scene tab picks the environment and shows the headset address |
| **Chat** | Talk to the agent by text or voice |
| **Output** | Protocol log, action tests, behaviors, and the agent's shell file |
| **Memory** | Context use and this surface's conversations; long-term memory lives with the entity |
| **Agents** | Drag an agent into the viewport to place it; click to edit |
| **Store** | Environments, agents, panels and voices. Community listings are coming; see [docs/store.md](docs/store.md) |
| **Timeline** | Speech, motion, tools and panels as they happen |

### Directing agents

| | |
|---|---|
| Double-click an agent | Select it. Its name shows at its feet until you press Esc |
| Double-click the ground | The selected agent walks there, around whatever is in the way |
| Right-click anything | What the agent can do there: walk, run, sit, look, touch, lean, or something you type |
| Left-drag, right-drag, wheel | Orbit, slide along the ground, zoom to the pointer |
| WASD or arrows, Q and E | Move and turn the camera. Shift is faster |
| F | Follow the agent |

**Play** (top right) puts you in the scene in first person: WASD, Shift to run, Space to
jump, E for actions on whatever you are looking at, T to talk, V for the overhead
camera, P to pause. **Pause** freezes the world. **Stop** returns to the editor and puts
the agent, the objects and your camera back where they were.

**Screens.** What an agent is working on shows on a real screen beside it, live: the file it
is writing, the command it is running. It can put up more, such as the page or game it is
making. Click one, or press E in front of it, and your mouse and keyboard go to what is on
it. *Scene > New screen* adds your own: a site, an app on this computer, a file, or one of
your windows. [More about screens](docs/workstation.md#screens).

Agents see the place they are in. Each message carries what is in view from where they
stand and, while *Sees pictures* is on in the inspector, a picture through their own
eyes. So you can ask "what's on that table?" or say "sit by the window" and they go by
what is there. Pictures need a model that takes images; others get the description only.

### Voices

Free Microsoft voices work without a key. For [Cartesia](https://cartesia.ai), paste an API
key in **Settings > Voices**, then open **Voice** in the inspector to search, listen
and pick one for the selected agent. The key stays in `workstation/.runtime/` on your
PC. `CARTESIA_API_KEY` in `workstation/.env` works too.

## What a being is made of

- **Soma.** Drive bars that decay, couple and build into impulses and conflicts.
  Felt affects drawn from a vocabulary of about 160. The being reads its body every
  turn. It can't write to it.
- **GEN.** A second stream producing raw inner fragments between turns. Some of
  them surface. Most don't.
- **Memory.** Episodic, semantic, relational and narrative layers, plus imprints and
  beliefs. Consolidated while idle.
- **Autonomy.** The being wakes on its own, decides what it wants, and acts within
  the tools you allow.
- **Continuity.** One identity across every surface, exportable as a portable,
  integrity-checked `.specter` container.

## First being

[Rook](characters/rook.md). His first memories formed inside a city's
incident-routing system, the kind that writes blackouts and evictions off as
acceptable degradation. He fears being made agreeable more than being disliked.

## Running the entity on its own

The `specter` command runs the entity for you. To run it by hand (any OS; on Windows,
`specter talk rook` works from any folder once Setup has run):

```bash
uv sync --extra dev
uv run specter setup                # choose hosted (API key) or local (Ollama)
uv run specter talk rook            # chat in the terminal
uv run specter run rook             # presence, Telegram, and the world bridge
```

| Mode | What runs where |
|---|---|
| **Local** | Everything on one machine, inference through Ollama |
| **Hosted** | Being runs locally; chat and embeddings go to an API you choose |
| **Hybrid** | Being lives on a Railway worker; inference runs on your home GPU through a gateway |

The world bridge ([docs/world-bridge.md](docs/world-bridge.md)) is how the
workstation, or any other world client, gives the being a body.

## Layout

```text
specter/
  entity.py        the being: perceive, decide, act
  identity/        soma, GEN, personality, evolution, dreams
  memory/          episodic, relational, narrative, beliefs, imprints
  cognition/       routing, deliberation, inner voice
  presence/        daemon, wake cycle, platforms, tools
  bridge/          world bridge and the world_* tools
  container/       portable .specter state
  inference/       providers (local, gateway, hosted)
  inference_gateway/  home GPU gateway for hybrid mode
workstation/       the 3D workstation (web app: desktop, VR, passthrough)
  packages/        gateway, browser surface, protocol, CLI
  shells/          agent bodies (model, voice, behaviors)
  environments/    scenes (Bistro, Studio office, Sump 09, Grid); see its CREDITS.md
  store/           the Store catalog
motion/            body motion service (ARDY, replay, procedural)
bin/               the specter command, for PATH
scripts/windows/   what it runs, and Setup.bat / Start.bat / Stop.bat
characters/        long-form character sheets
configs/           harness defaults and per-being config
docs/              architecture, deployment, reference
```

## Docs

Start at [docs/README.md](docs/README.md).

## License

[Apache-2.0](LICENSE). What comes with it or is downloaded by it under other terms is in
[THIRD_PARTY.md](THIRD_PARTY.md).

Found a problem? `specter report`, then [open an issue](https://github.com/teamspecterbase/specter/issues/new/choose).
For anything about security, see [SECURITY.md](SECURITY.md).

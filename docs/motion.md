# Body motion

Bodies in the workstation are not animated from clips. The **motion service**
(`motion/`) streams a skeleton 30 times a second, and the workstation retargets
it onto the agent's rig in the browser.

```text
agent state / gesture ──▶ prompt ──▶ motion service ──▶ 30 poses/s ──▶ gateway /motion ──▶ browser: retarget onto the rig
"waving"                 "A person waves with their right hand."
```

The gateway relays the stream on its own address (`/motion`), so a headset on
your network gets the same body as the desktop.

## Engines

| Engine | Needs | How it starts |
|---|---|---|
| **built-in** (`mock`) | nothing | always running |
| **ARDY** | NVIDIA GPU with 16 GB or more, `specter ardy` | by itself with an API brain, or its switch in Settings |
| **replay** | recorded ARDY clips (`.npz`) | run by hand, below |

The workstation runs these for you. ARDY loads beside the built-in engine, takes
over once it answers, and hands back if it is switched off or fails, so the body
never freezes. The choice is saved in `workstation/.runtime/motion.json`; before
one is made, `WORKSTATION_MOTION_ENGINE` (`auto`, `ardy` or `builtin`) decides.

The built-in body (`motion/specter_motion/builtin.py`) needs no GPU. It works from where the feet
and hands should be: planted feet stay put while the hips move over them, and hands go to places in
front of the chest. It walks, runs, turns, sits, crouches and jumps, and knows about 25 gestures. It
reads the same prompts ARDY does, by keyword, so an unusual request ("juggles three oranges") only
gets a standing body; ARDY is what makes up motion it has not seen described before.

## Installing ARDY

[ARDY](https://github.com/nv-tlabs/ardy) generates motion from text on your GPU (about 0.08 s per
2-second window on an RTX 5090). It runs inside WSL, the Linux that comes with Windows:

```bat
specter ardy
```

That checks the GPU (NVIDIA, 16 GB or more; 24 GB is comfortable), sets up Ubuntu in WSL if you have no
Linux yet, installs ARDY, and downloads its models. It needs about 45 GB of disk space, and it asks you for
two things: your Linux password, and once a [Hugging Face](https://huggingface.co) token, because ARDY
reads prompts with Meta's Llama 3 and Meta wants you to accept its terms on
[the model's page](https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct) first. The token stays in
Linux, with Hugging Face's own tool. Run the command again if anything stops halfway; it carries on. The
licenses are in [THIRD_PARTY.md](../THIRD_PARTY.md).

On Linux, run `scripts/wsl/install-ardy.sh`. To do it by hand, the workstation expects ARDY in
`~/specter/ardy` and a virtual environment with it in `~/specter/venv`. `WORKSTATION_ARDY_DISTRO` chooses the WSL
distribution (`Ubuntu-22.04` is tried first, then your others). To remove it, delete `~/specter` and
`~/.cache/huggingface` in Linux.

The first start loads the models and takes about a minute. ARDY's text encoder
is an 8-billion-parameter model, so expect well over half of a 32 GB card to be
in use; a large local brain will not fit beside it.

The live ARDY engine is new. If it fails, Settings says why, and the full log is
`.runtime\logs\motion-ardy.log`.

Each new window is generated from the shortest history ARDY accepts, as in NVIDIA's
real-time demo, so prompts take effect quickly. `--history-frames` feeds back more:
smoother transitions, slower and smaller gestures. While idle, the service mixes in
small movements, because "stands idle" alone is nearly still. Settings shows how long
each two seconds of motion takes to generate.

ARDY makes each moment from the last one and knows nothing about the furniture, so a long rest can
drift into another pose. Two things prevent that. The service watches resting prompts (idle, sitting)
and starts over from the idle stance, eased, when the pose has been off for three seconds. And in the
app a seat decides where the hips and legs go; ARDY's movement plays within what a sitting person can do.

ARDY moves 30 joints and does not generate finger motion; the fingers hold its
relaxed pose.

### What ARDY does well

Short, single, upper-body actions: waving, pointing, crossing arms briefly,
looking around, leaning. Compound prompts ("X then Y") and pace or posture
words (pacing, shrugging, slumping) are unreliable. Locomotion comes from root
targets, not text. The workstation's prompts follow these rules.

## Replay

For recorded clips, stop the workstation, run the service by hand and point it at `.npz` files that
ARDY's `generate.py` wrote:

```bash
uv run --project motion python -m specter_motion --engine replay --clips clips/*.npz --port 7880
```

Started before the workstation, it takes the built-in engine's place. Switch ARDY
off in Settings to keep it there.

## Changing what the body does

From the Inspector: type a prompt under **Motion** and press **Play**. From a
shell: `curl -X POST localhost:7880/intent -d '{"prompt": "A person waves."}'`.

Every engine shares one resting stance, taken from ARDY itself
(`motion/specter_motion/data/idle_pose.json`, with a copy in the browser app). The
body shows it while loading, the built-in engine moves around it, ARDY starts from
it, and switching engines blends over half a second.

One director (`surface-webxr/src/body-director.ts`) decides what the body does.
Requested actions play through, in order; a new request replaces an old one;
talking, thinking and idling only show when nothing was asked for. The agent
describes any other movement in words with `world_generate_motion`, and when the
movement travels ("A person walks backward.") it carries the agent with it.

## Rigs

Any rig with Mixamo bone names works (`mixamorig:Hips`, `mixamorigHips` or
`Hips`). The retarget aims each bone along the source bone's direction, so the
rig's rest pose (A-pose or T-pose) does not matter, and scales the hips to the
rig's height.

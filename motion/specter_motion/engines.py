"""Motion engines: something that produces the next stretch of a body's motion.

An engine produces frames in windows. Each frame is a root position plus one
local rotation (quaternion, x y z w) per joint, relative to the rest pose the
engine describes in ``skeleton``. The server owns playback and asks for more
frames before it runs out.

``MockEngine`` is the built-in body, which needs no GPU. ``ArdyEngine`` wraps NVIDIA ARDY.
"""

from __future__ import annotations

import hashlib
import logging
import math
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import quat
from .builtin import Body, Mover, State, as_arrays
from .skeleton import Skeleton, load_idle_pose

log = logging.getLogger("specter_motion.engines")


@dataclass
class Window:
    roots: np.ndarray  # [N, 3]
    rotations: np.ndarray  # [N, J, 4]
    labels: list[str] | None = None  # what each frame is actually showing, when the engine knows


@dataclass
class Intent:
    """What the body is being asked to do right now."""

    prompt: str = "stands idle"
    target: tuple[float, float] | None = None  # (x, z) the body should move toward
    look_at: tuple[float, float, float] | None = None


class Engine:
    kind = "engine"  # shown to clients and in Settings
    skeleton: Skeleton
    fps: int

    def prepare(self, prompt: str) -> None:
        """Do any slow work a prompt needs, ahead of set_intent."""

    def set_intent(self, intent: Intent) -> None:
        raise NotImplementedError

    def next_window(self) -> Window:
        raise NotImplementedError

    def drop_tail(self, frames: int) -> int:
        """Forget the last ``frames`` generated (not yet played) frames so a new intent lands
        sooner. Returns how many were actually dropped; the server discards that many."""
        return 0


# ---------------------------------------------------------------------------
# Built-in engine
# ---------------------------------------------------------------------------


class MockEngine(Engine):
    """The built-in body: no GPU, nothing to download. How it moves is in ``builtin.py``."""

    kind = "builtin"

    def __init__(self, fps: int = 30, window: int = 15) -> None:
        self.body = Body()
        self.skeleton = self.body.skeleton
        self.fps = fps
        self.window = window
        self.intent = Intent()
        self._state = State()
        self._history: list[State] = []

    def set_intent(self, intent: Intent) -> None:
        self.intent = intent

    def drop_tail(self, frames: int) -> int:
        frames = min(frames, len(self._history))
        if frames <= 0:
            return 0
        self._state = self._history[-frames]
        del self._history[-frames:]
        return frames

    def next_window(self) -> Window:
        roots, rotations = [], []
        for _ in range(self.window):
            self._history.append(self._state.copy())
            Mover.advance(self._state, self.intent.prompt, self.intent.target, 1.0 / self.fps)
            root, pose = as_arrays(*self.body.pose(self._state))
            roots.append(root)
            rotations.append(pose)
        del self._history[:-300]
        return Window(np.stack(roots), np.stack(rotations))


# ---------------------------------------------------------------------------
# ARDY engine
# ---------------------------------------------------------------------------


class EmbeddingCache:
    """Prompt embeddings on disk, so the 8B text encoder is only needed once per prompt."""

    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)

    def _path(self, text: str) -> Path:
        return self.folder / (hashlib.sha1(text.strip().encode()).hexdigest()[:20] + ".npz")

    def get(self, text: str) -> np.ndarray | None:
        p = self._path(text)
        if not p.exists():
            return None
        with np.load(p, allow_pickle=False) as d:
            return d["feat"].astype(np.float32)

    def put(self, text: str, feat: np.ndarray) -> None:
        np.savez_compressed(self._path(text), feat=feat.astype(np.float16), text=np.asarray(text))


# "Stands idle" on its own is close to a statue, so an idle body does small things now and then.
IDLE_PROMPT = "A person stands idle, shifting their weight."
IDLE_VARIATIONS = (
    "A person shifts their weight from one leg to the other.",
    "A person looks around.",
    "A person scratches their head.",
    "A person adjusts their clothes.",
    "A person stretches their arms.",
)


class PoseWatch:
    """Notices when a resting body has drifted into something else.

    Each window is made from the end of the last one, and nothing ties a long rest to its start:
    over minutes "sits on a chair" can turn into kneeling, standing or lying down. Only resting
    prompts are watched. Anything else is allowed to look however it likes.
    """

    PATIENCE = 3.0  # seconds a pose may be off, so that sitting down or getting up can finish
    COOLDOWN = 20.0  # and no more than one restart in this time

    def __init__(self, fps: int, standing_height: float) -> None:
        self.fps = fps
        self.standing = standing_height
        self.off = 0.0
        self.since_restart = self.COOLDOWN

    @staticmethod
    def resting(prompt: str) -> str | None:
        p = prompt.lower()
        if "stands idle" in p:
            return "stand"
        if re.search(r"\bsits on a chair\b", p):
            return "sit"
        return None

    def reset(self) -> None:
        self.off = 0.0

    def drifted(self, prompt: str, roots: np.ndarray, hips: np.ndarray) -> bool:
        """`hips` are the hips' global rotations (xyzw), one per frame. True: start over."""
        seconds = len(roots) / self.fps
        self.since_restart += seconds
        kind = self.resting(prompt)
        if kind is None:
            self.off = 0.0
            return False
        # How upright the hips are: the up axis' own vertical part.
        upright = 1.0 - 2.0 * (hips[:, 0] ** 2 + hips[:, 2] ** 2)
        height = roots[:, 1] / self.standing
        low, high = (0.8, 1.2) if kind == "stand" else (0.3, 0.8)
        bad = (upright < math.cos(math.radians(40))) | (height < low) | (height > high) | ~np.isfinite(height + upright)
        self.off = self.off + seconds if bad.mean() > 0.5 else 0.0
        if self.off < self.PATIENCE or self.since_restart < self.COOLDOWN:
            return False
        self.off = 0.0
        self.since_restart = 0.0
        return True


def ease_from(last: tuple[np.ndarray, np.ndarray], roots: np.ndarray, rots: np.ndarray, frames: int) -> None:
    """Cross-fade the start of a window (in place) from the last frame shown before it."""
    for i in range(min(frames, len(roots))):
        t = (i + 1) / (frames + 1)
        t = t * t * (3 - 2 * t)
        roots[i] = last[0] + (roots[i] - last[0]) * t
        rots[i] = np.stack([quat.slerp(a, b, t) for a, b in zip(last[1], rots[i])])


class ArdyEngine(Engine):
    """Streams NVIDIA ARDY (SOMA, 30 fps) one autoregressive window at a time.

    Text prompts come from the embedding cache first, then from the text
    encoder if one is loaded. With no encoder and no cached embedding the
    model runs unconditioned (empty prompt), which ARDY supports.

    Root targets are accepted but not yet turned into ARDY constraints.
    """

    kind = "ardy"

    def __init__(
        self,
        model: str = "soma",
        device: str = "cuda:0",
        text_encoder: bool = True,
        cache_dir: str | Path = "embedding-cache",
        history_frames: int | None = None,
        diffusion_steps: int | None = None,
        cfg_weight: float = 2.0,
    ) -> None:
        import torch  # noqa: F401  (heavy imports stay inside the engine)
        from ardy.model import load_model

        self._torch = __import__("torch")
        self.device = device
        self.model = load_model(model, device=device, text_encoder=None if text_encoder else False)
        self.motion_rep = self.model.motion_rep
        self.fps = int(round(self.motion_rep.fps))
        # The model moves 30 joints (no fingers). Stream the full 77-joint skeleton instead,
        # with ARDY's own relaxed-hand pose on the fingers, as its generate.py does.
        sk = self.model.skeleton
        self._expand = getattr(sk, "to_SOMASkeleton77", None)
        out = sk.somaskel77 if self._expand else sk
        names = list(out.bone_order_names)
        parents = [int(p) for p in out.joint_parents.tolist()]
        rest = out.neutral_joints.detach().cpu().numpy()
        from .skeleton import skeleton_from_rest_positions

        self.skeleton = skeleton_from_rest_positions(str(out.name), names, parents, rest)
        self.has_encoder = bool(text_encoder)
        self.cache = EmbeddingCache(Path(cache_dir))
        self.patch = int(self.model.num_frames_per_token)
        self.horizon = int(self.model.gen_horizon_len)
        # NVIDIA's real-time demo feeds back the shortest history the model takes. A long one
        # makes a standing body keep standing: gestures come out late, small and slow.
        self.history = max(self.patch, int(history_frames or 0) // self.patch * self.patch)
        self.steps = int(diffusion_steps or self.model.diffusion.num_base_steps)
        self.cfg = cfg_weight
        self.intent = Intent()
        self._text_key: str | None = None
        self._text_feat = None
        self._text_mask = None
        self._motion = None  # normalized motion tensor [1, T, F]
        self._watch = PoseWatch(self.fps, load_idle_pose().standing_height)
        self._last: tuple[np.ndarray, np.ndarray] | None = None
        self._start_from_idle()
        self._rng = np.random.default_rng()
        self._idle_windows = 0
        for text in (IDLE_PROMPT, *IDLE_VARIATIONS):  # encode now, so no idle moment waits for it
            self._embedding(text)
        log.info("ARDY ready: fps=%s horizon=%s history=%s steps=%s", self.fps, self.horizon, self.history, self.steps)

    def _start_from_idle(self, at: np.ndarray | None = None, yaw: float = 0.0) -> None:
        """Begin from the shared idle stance, so taking over from the built-in body is seamless.

        `at` and `yaw` keep a body that starts over where it was, facing the same way."""
        torch = self._torch
        try:
            idle = load_idle_pose()
            index = {n: i for i, n in enumerate(idle.skeleton.joints)}
            picked = idle.rotations[[index[n] for n in self.model.skeleton.bone_order_names]]
            if yaw:
                picked[0] = quat.mul(quat.euler(y=yaw), picked[0])
            x, z = (0.0, 0.0) if at is None else (float(at[0]), float(at[2]))
            rots = torch.from_numpy(quat.to_matrix(picked)).float().to(self.device)
            roots = torch.tensor([[x, idle.root_height, z]], device=self.device)
            with torch.no_grad():
                motion = self.motion_rep(
                    rots[None].repeat(self.patch, 1, 1, 1), roots.repeat(self.patch, 1), to_normalize=True
                )
            self._motion = motion if motion.ndim == 3 else motion[None]
        except Exception as exc:  # a nicety: the model can also start by itself
            log.warning("starting without the idle stance: %s", exc)
            self._motion = None

    # -- text -----------------------------------------------------------------
    def _embedding(self, text: str):
        torch = self._torch
        feat = self.cache.get(text) if text.strip() else None
        if feat is None and text.strip() and self.has_encoder:
            with torch.no_grad():
                f, mask = self.model._encode_text([text])
            n = int(mask[0].sum())
            feat = f[0, :n].float().cpu().numpy()
            self.cache.put(text, feat)
        if feat is None:
            if text.strip():
                log.warning("no embedding for %r (no encoder, not cached); running unconditioned", text)
            f = torch.zeros(1, 1, 4096, device=self.device)
            return f, torch.zeros(1, 1, dtype=torch.bool, device=self.device)
        f = torch.from_numpy(feat).to(self.device).unsqueeze(0)
        return f, torch.ones(1, f.shape[1], dtype=torch.bool, device=self.device)

    def set_intent(self, intent: Intent) -> None:
        self.intent = intent
        self._watch.reset()
        self._idle_windows = 0
        self._use_text(intent.prompt)

    def prepare(self, prompt: str) -> None:
        if self.has_encoder and prompt.strip() and self.cache.get(prompt) is None:
            self._embedding(prompt)

    def _use_text(self, text: str) -> None:
        if text != self._text_key:
            self._text_feat, self._text_mask = self._embedding(text)
            self._text_key = text

    def _vary_idle(self) -> None:
        """While idling, follow about two quiet windows with one small movement."""
        if "stands idle" not in self.intent.prompt.lower():
            return
        self._idle_windows += 1
        if self._idle_windows % 3 == 0:
            self._use_text(str(self._rng.choice(IDLE_VARIATIONS)))
        else:
            self._use_text(self.intent.prompt)

    def drop_tail(self, frames: int) -> int:
        if self._motion is None or frames <= 0:
            return 0
        total = self._motion.shape[1]
        keep = max(self.patch, (total - frames) // self.patch * self.patch)
        if keep >= total:
            return 0
        self._motion = self._motion[:, :keep]
        return total - keep

    # -- generation -------------------------------------------------------------
    def next_window(self) -> Window:
        torch = self._torch
        if self._text_feat is None:
            self.set_intent(self.intent)
        self._vary_idle()
        history = None
        h = 0
        if self._motion is not None:
            h = min(self.history, self._motion.shape[1] // self.patch * self.patch)
            history = self._motion[:, -h:] if h else None
        kwargs = {}
        if history is None:
            kwargs["init_global_translation"] = torch.zeros(1, 3, device=self.device)
            kwargs["init_first_heading_angle"] = torch.zeros(1, device=self.device)
        with torch.no_grad():
            samples = self.model.autoregressive_step(
                num_frames=h + self.horizon,
                num_denoising_steps=self.steps,
                motion_mask=None,
                observed_motion=None,
                cfg_weight=(self.cfg, self.cfg),
                text_feat=self._text_feat,
                text_pad_mask=self._text_mask,
                init_history_sequence=history,
                **kwargs,
            )
            out = self.motion_rep.inverse(self.motion_rep.unnormalize(samples), is_normalized=False)
        new = samples[:, h:]
        self._motion = new if self._motion is None else torch.cat([self._motion, new], dim=1)
        cap = (self.history + 3 * self.horizon) // self.patch * self.patch
        if self._motion.shape[1] > cap:
            self._motion = self._motion[:, -cap:]
        local = out["local_rot_mats"][0, h:].float()  # [N, 30, 3, 3]
        rots = (self._expand(local) if self._expand else local).cpu().numpy()
        roots = out["root_positions"][0, h:].float().cpu().numpy()  # [N, 3]
        roots, rots = roots.astype(np.float32), quat.from_matrix(rots)
        if self._last is not None:  # the first window after starting over
            ease_from(self._last, roots, rots, self.fps // 2)
            self._last = None
        if self._watch.drifted(self.intent.prompt, roots, rots[:, 0]):
            log.info("the resting pose drifted; starting over from the idle stance")
            x, y, z, w = (float(v) for v in rots[-1, 0])
            if np.isfinite(roots[-1]).all() and np.isfinite(rots[-1]).all():
                self._last = (roots[-1].copy(), rots[-1].copy())
                self._start_from_idle(roots[-1], math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)))
            else:
                self._start_from_idle()
        return Window(roots, rots)


# ---------------------------------------------------------------------------
# Replay engine (clips generated offline by ARDY)
# ---------------------------------------------------------------------------


class ReplayEngine(Engine):
    """Plays ARDY clips (``.npz`` from ``scripts/generate.py``) through the live pipeline.

    Clips are cross-faded and chained so the body never pops. An intent whose
    prompt matches a clip's text (or file name) switches to that clip; otherwise
    the playlist cycles.
    """

    kind = "replay"

    def __init__(self, paths: list[str | Path], window: int = 15, crossfade: float = 0.5) -> None:
        import json

        from .skeleton import skeleton_from_rest_positions

        spec = json.loads((Path(__file__).parent / "data" / "somaskel77.json").read_text())
        self.clips = []
        for p in paths:
            with np.load(p, allow_pickle=False) as d:
                self.fps = int(d["fps"])
                rots = quat.from_matrix(d["local_rot_mats"])
                self.clips.append(
                    {
                        "name": Path(p).stem,
                        "text": str(d["text"]),
                        "roots": d["root_positions"].astype(np.float32),
                        "rots": rots,
                        "global": d["global_rot_mats"][0],
                        "posed": d["posed_joints"][0],
                    }
                )
        if not self.clips:
            raise ValueError("ReplayEngine needs at least one clip")
        first = self.clips[0]
        parents = spec["parents"]
        offsets = np.zeros((len(parents), 3), dtype=np.float32)
        for j, par in enumerate(parents):
            if par >= 0:
                offsets[j] = first["global"][par].T @ (first["posed"][j] - first["posed"][par])
        rest = np.zeros_like(offsets)
        for j, par in enumerate(parents):  # rebuild global rest positions from offsets
            rest[j] = offsets[j] if par < 0 else rest[par] + offsets[j]
        self.skeleton = skeleton_from_rest_positions("somaskel77", spec["joints"], parents, rest)
        self.window = window
        self.fade = max(1, int(crossfade * self.fps))
        self.intent = Intent()
        self._clip = 0
        self._f = 0
        self._origin = np.zeros(3, dtype=np.float32)  # where the current clip's root is anchored
        self._pending: int | None = None
        self._fade_from: tuple[np.ndarray, np.ndarray] | None = None
        self._fade_t = 0

    def _match(self, prompt: str) -> int | None:
        p = prompt.lower().strip()
        for i, c in enumerate(self.clips):
            if p and (p == c["name"].lower() or p in c["text"].lower() or c["text"].lower() in p):
                return i
        return None

    def set_intent(self, intent: Intent) -> None:
        self.intent = intent
        i = self._match(intent.prompt)
        if i is not None and i != self._clip:
            self._pending = i

    def _frame(self, clip: int, f: int) -> tuple[np.ndarray, np.ndarray]:
        c = self.clips[clip]
        root = c["roots"][f].copy()
        root[[0, 2]] += self._origin[[0, 2]] - c["roots"][0][[0, 2]]
        return root, c["rots"][f]

    def _switch(self, to: int, last: tuple[np.ndarray, np.ndarray]) -> None:
        self._fade_from = last
        self._fade_t = 0
        self._origin = last[0].copy()
        self._clip, self._f = to, 0

    def next_window(self) -> Window:
        roots, rots, labels = [], [], []
        for _ in range(self.window):
            c = self.clips[self._clip]
            if self._f >= len(c["roots"]) - 1 or self._pending is not None:
                last = self._frame(self._clip, min(self._f, len(c["roots"]) - 1))
                nxt = self._pending if self._pending is not None else (self._clip + 1) % len(self.clips)
                self._pending = None
                self._switch(nxt, last)
            root, rot = self._frame(self._clip, self._f)
            if self._fade_from is not None and self._fade_t < self.fade:
                t = (self._fade_t + 1) / self.fade
                t = t * t * (3 - 2 * t)
                froot, frot = self._fade_from
                root = froot + (root - froot) * t
                rot = np.stack([quat.slerp(a, b, t) for a, b in zip(frot, rot)])
                self._fade_t += 1
            roots.append(root)
            rots.append(rot)
            labels.append(self.clips[self._clip]["text"])
            self._f += 1
        return Window(np.asarray(roots, dtype=np.float32), np.asarray(rots, dtype=np.float32), labels)

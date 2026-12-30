"""The body without a GPU: people see this one first, so it has to stand, walk and gesture well.

Everything is worked out from where the feet and hands should be, not from joint angles. Feet
stay where they are put down, whatever the hips do above them; hands go to places in front of
the chest. The stance is ARDY's own, so switching to ARDY does not change how the body stands.

Prompts are read by keyword. ``next_window`` is a pure function of a small state, which is what
lets the server take back frames that have not been shown yet when the prompt changes.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field, replace

import numpy as np

from .skeleton import load_idle_pose

# ── Small vector and quaternion helpers (tuples; x y z w) ────────────────────

V = tuple[float, float, float]
Q = tuple[float, float, float, float]
ID: Q = (0.0, 0.0, 0.0, 1.0)
TAU = 2 * math.pi


def add(a: V, b: V) -> V:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def sub(a: V, b: V) -> V:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def scale(a: V, k: float) -> V:
    return (a[0] * k, a[1] * k, a[2] * k)


def dot(a: V, b: V) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a: V, b: V) -> V:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def unit(a: V) -> V:
    n = math.sqrt(dot(a, a)) or 1.0
    return (a[0] / n, a[1] / n, a[2] / n)


def mix(a, b, t: float):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def qmul(a: Q, b: Q) -> Q:
    x1, y1, z1, w1 = a
    x2, y2, z2, w2 = b
    return (
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    )


def qinv(q: Q) -> Q:
    return (-q[0], -q[1], -q[2], q[3])


def turn(q: Q, v: V) -> V:
    """Rotate a vector."""
    x, y, z, w = q
    tx, ty, tz = 2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])
    return (
        v[0] + w * tx + y * tz - z * ty,
        v[1] + w * ty + z * tx - x * tz,
        v[2] + w * tz + x * ty - y * tx,
    )


def rx(a: float) -> Q:
    return (math.sin(a / 2), 0.0, 0.0, math.cos(a / 2))


def ry(a: float) -> Q:
    return (0.0, math.sin(a / 2), 0.0, math.cos(a / 2))


def rz(a: float) -> Q:
    return (0.0, 0.0, math.sin(a / 2), math.cos(a / 2))


def blend(a: Q, b: Q, t: float) -> Q:
    """Shortest way from one rotation to another (normalized lerp: plenty at these angles)."""
    if t <= 0.0:
        return a
    if t >= 1.0:
        return b
    s = 1.0 if a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] >= 0 else -1.0
    q = tuple(x + (s * y - x) * t for x, y in zip(a, b))
    n = math.sqrt(sum(x * x for x in q)) or 1.0
    return tuple(x / n for x in q)  # type: ignore[return-value]


def frame(along: V, hinge: V) -> Q:
    """The rotation whose axes are a bone's direction and its (squared-up) hinge."""
    a = unit(along)
    h = unit(sub(hinge, scale(a, dot(hinge, a))))
    c = cross(a, h)
    m00, m10, m20 = a
    m01, m11, m21 = h
    m02, m12, m22 = c
    tr = m00 + m11 + m22
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        return ((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s)
    if m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2
        return (0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s)
    if m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2
        return ((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s)
    s = math.sqrt(1.0 + m22 - m00 - m11) * 2
    return ((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s)


def clamp(v: float, low: float = 0.0, high: float = 1.0) -> float:
    return low if v < low else high if v > high else v


def smooth(t: float) -> float:
    t = clamp(t)
    return t * t * (3 - 2 * t)


def bump(t: float, rise: float, end: float) -> float:
    """Up within ``rise`` seconds, back down by ``end``."""
    return smooth(t / rise) * (1 - smooth((t - (end - rise)) / rise))


def rand(i: int, seed: float) -> float:
    """The same "random" number from -1 to 1 every time it is asked for."""
    x = math.sin(i * 12.9898 + seed * 78.233) * 43758.5453
    return (x - math.floor(x)) * 2 - 1


def wander(t: float, seed: float, period: float, move: float) -> float:
    """Stays at a value, then moves on to another one: how people shift and look, unlike a wave."""
    i = math.floor(t / period)
    late = 0.35 * (rand(i, seed + 7.7) + 1) * (period - move)  # not on the clock
    return rand(i - 1, seed) + (rand(i, seed) - rand(i - 1, seed)) * smooth((t - i * period - late) / move)


# ── Reading a prompt ─────────────────────────────────────────────────────────

# Regex fragments that match at the start of a word, so "across" is not "cross".
KEYWORDS: dict[str, tuple[str, ...]] = {
    "run": (r"runs?\b", "running", "jog", "sprint"),
    "walk": ("walk", "pace", "pacing", "step", "approach", "stroll", "march"),
    "sit": (r"sits?\b", "sitting", "seated"),
    "crouch": ("crouch", "squat", "kneel", "ducks"),
    "jump": ("jump", "hop", "leap"),
    "dance": ("danc", "groov", "salsa", "samba", "twerk", "hiphop", "macarena"),
    "wave": ("wave", "waving", "greet", "hello", r"hi\b"),
    "point": ("point",),
    "raise": ("raises their right", "raises their hand", "raises a hand", "raise your hand", "raises his", "raises her"),
    "cheer": ("cheer", "raises both", "celebrat", "both arms up", "arms in the air"),
    "clap": ("clap", "applau"),
    "type": ("typ", "keyboard", "coding"),
    "phone": ("phone", "texting", "reads", "reading"),
    "cross": ("cross", "folds his arms", "folds their arms", "arms folded", "guarded", "defensive"),
    "shrug": ("shrug",),
    "nod": ("nod",),
    "shake": ("shakes their head", "shakes his head", "shakes her head", "shaking their head", "head no"),
    "think": ("think", "ponder", "chin"),
    "scratch": ("scratch",),
    "stretch": ("stretch", "yawn"),
    "reach": ("reach", "touch", "press", "push", "grab", "pick", "takes something", "hands over", "offers"),
    "hips": ("hands on their hips", "hands on his hips", "hands on her hips", "hands on hips"),
    "salute": ("salut",),
    "bow": ("bow",),
    "lean": ("lean",),
    "open": ("open arms", "opens their arms", "hug", "welcom"),
    "fix": ("adjusts",),
    "talk": ("talk", "explain", "speak", "gestur", "tells", "describ", "present"),
    "look": ("look", "glanc", "scan", "watch"),
    "restless": ("restless", "fidget", "agitated", "anxious", "nervous", "impatient"),
    "slump": ("tired", "slump", "defeated", "sad", "exhausted"),
}
_PATTERNS = {name: re.compile("|".join(r"\b" + k for k in keys)) for name, keys in KEYWORDS.items()}


def actions_in(prompt: str) -> set[str]:
    found = {name for name, pattern in _PATTERNS.items() if pattern.search(prompt.lower())}
    if "phone" in found:
        found.discard("look")
    if "stretch" in found:
        found.discard("raise")
    return found


WALK_SPEED, RUN_SPEED = 1.2, 2.9
FADE_SECONDS = 0.4  # how long a gesture takes to appear or go


@dataclass
class State:
    t: float = 0.0
    x: float = 0.0
    z: float = 0.0
    heading: float = 0.0
    speed: float = 0.0
    phase: float = 0.0  # of the step cycle, 0..1
    stepping: float = 0.0  # feet are moving, even without going anywhere
    to_turn: float = 0.0  # radians still to turn on the spot
    prompt: str = ""
    layers: dict[str, tuple[float, float]] = field(default_factory=dict)  # name -> (strength, seconds)

    def copy(self) -> State:
        return replace(self, layers=dict(self.layers))


class Body:
    """Turns a State into one pose of the skeleton."""

    def __init__(self) -> None:
        idle = load_idle_pose()
        self.skeleton = idle.skeleton
        self.idle = [tuple(float(v) for v in q) for q in idle.rotations]
        self.root_height, self.standing = float(idle.root_height), float(idle.standing_height)
        self.j = {n: i for i, n in enumerate(idle.skeleton.joints)}
        self.off = [tuple(float(v) for v in o) for o in idle.skeleton.offsets]
        parents = idle.skeleton.parents
        glob, pos = [], []
        for i, q in enumerate(self.idle):
            if parents[i] < 0:
                glob.append(q)
                pos.append((0.0, self.root_height, 0.0))
            else:
                glob.append(qmul(glob[parents[i]], q))
                pos.append(add(pos[parents[i]], turn(glob[parents[i]], self.off[i])))
        j = self.j
        self.stance = {}
        for side in ("Left", "Right"):
            hip, knee, ankle = (pos[j[side + part]] for part in ("Leg", "Shin", "Foot"))
            straight = unit(sub(ankle, hip))
            out = sub(knee, hip)
            self.stance[side] = (ankle, glob[j[side + "Foot"]], unit(sub(out, scale(straight, dot(out, straight)))))
        self.bones = {}
        for side, s in (("Left", 1.0), ("Right", -1.0)):
            for upper, lower, end, hinge in (
                ("Leg", "Shin", "Foot", (-1.0, 0.0, 0.0)),
                ("Arm", "ForeArm", "Hand", (0.0, s, 0.0)),
            ):
                a, b = self.off[j[side + lower]], self.off[j[side + end]]
                self.bones[side + upper] = (
                    math.sqrt(dot(a, a)), math.sqrt(dot(b, b)), qinv(frame(a, hinge)), qinv(frame(b, hinge)),
                )
        self.fingers = {
            side: [i for n, i in j.items() if re.match(rf"{side}Hand(Index|Middle|Ring|Pinky)[1-4]$", n)]
            for side in ("Left", "Right")
        }

    def limb(self, bone: str, start: V, target: V, pole: V) -> tuple[Q, Q]:
        """Two bones that reach for a point, the joint between them toward ``pole``. Global."""
        a, b, rest_a, rest_b = self.bones[bone]
        d = sub(target, start)
        length, soft = math.sqrt(dot(d, d)), (a + b) * 0.03
        over = length - (a + b - soft)
        if over > 0:  # ease into a straight limb: snapping straight is what makes knees twitch
            length = a + b - soft * math.exp(-over / soft)
        length = clamp(length, abs(a - b) + 1e-3, (a + b) * 0.9995)
        along = unit(d)
        side = unit(sub(pole, scale(along, dot(pole, along))))
        cos = clamp((a * a + length * length - b * b) / (2 * a * length), -1.0, 1.0)
        middle = add(scale(along, a * cos), scale(side, a * math.sqrt(1 - cos * cos)))
        hinge = cross(along, side)
        lower = sub(scale(along, length), middle)
        return qmul(frame(middle, hinge), rest_a), qmul(frame(lower, hinge), rest_b)

    # ── One pose ─────────────────────────────────────────────────────────────
    def pose(self, s: State) -> tuple[V, list[Q]]:
        j, t = self.j, s.t
        r = list(self.idle)
        strength = {name: smooth(w) for name, (w, _) in s.layers.items()}
        clock = {name: c for name, (_, c) in s.layers.items()}

        def W(name: str) -> float:
            return strength.get(name, 0.0)

        def T(name: str) -> float:
            return clock.get(name, 0.0)

        go = smooth(abs(s.speed) / 0.7)
        run = smooth((abs(s.speed) - 1.6) / 1.0)
        feet_busy = max(go, s.stepping)
        still = (1 - feet_busy) * (1 - W("sit"))
        fidget = 1 + 0.8 * W("restless")

        # ── Hips ────────────────────────────────────────────────────────────
        cycle = TAU * s.phase
        shift = wander(t * fidget, 1.0, 6.5, 1.3) * 0.042 * still
        hx = shift + 0.022 * math.sin(cycle) * go * (1 - run)
        hy = self.root_height + (self.standing - 0.03 - 0.025 * run - self.root_height) * go
        hy += (-0.016 * (1 - run) + 0.034 * run) * math.cos(2 * cycle - 0.5) * go
        hy -= abs(shift) * 0.12 + 0.02 * W("slump")
        hz = 0.0
        yaw = 0.10 * math.sin(cycle + math.pi / 2) * go + 0.05 * wander(t, 2.0, 9.0, 1.6) * still
        roll = -shift * 0.9 + 0.035 * math.sin(cycle) * go
        pitch = 0.03 * go + 0.10 * run
        lift = 0.0

        beat = T("dance") * 112 / 60
        dance = W("dance")
        hx += 0.075 * math.sin(math.pi * beat) * dance
        hy -= (0.03 + 0.03 * math.cos(TAU * beat)) * dance
        yaw += 0.22 * math.sin(math.pi * beat / 2) * dance
        roll += 0.07 * math.sin(math.pi * beat) * dance

        cheer = W("cheer")
        hy -= 0.03 * (0.5 + 0.5 * math.cos(TAU * 1.8 * T("cheer"))) * cheer

        jump = T("jump")
        if W("jump") > 0:
            hy -= (0.17 * bump(jump, 0.3, 0.62) + 0.12 * bump(jump - 0.98, 0.16, 0.5)) * W("jump")
            air = clamp((jump - 0.52) / 0.48)
            lift = 0.30 * 4 * air * (1 - air) * W("jump")
        crouch = W("crouch")
        hy -= 0.40 * crouch
        hz -= 0.08 * crouch
        bow = W("bow") * bump(T("bow"), 0.6, 2.2)
        lean = W("lean")
        hz -= 0.10 * bow + 0.05 * lean
        sit = W("sit")
        hy += (0.535 - hy) * sit
        getting = math.sin(math.pi * sit)  # on the way down or up, the weight comes forward
        hx *= 1 - sit

        hips = qmul(ry(yaw), qmul(rx(pitch), rz(roll)))
        hips = qmul(hips, blend(self.idle[0], ID, max(go, sit)))
        root = (hx, hy + lift, hz)

        # ── Legs: decide where each foot is, then reach for it ──────────────
        frequency = 0.62 + 0.3 * abs(s.speed)
        stride = s.speed / frequency
        for side, sign, offset in (("Left", 1.0, 0.0), ("Right", -1.0, 0.5)):
            ankle, foot, knee = self.stance[side]
            toe = 0.0
            if feet_busy > 0.001:
                at, tilt, toe = self.step((s.phase + offset) % 1.0, stride, run, go, s.stepping, sign)
                ankle = mix(ankle, at, feet_busy)
                foot = blend(foot, rx(tilt), feet_busy)
                knee = unit(mix(knee, (0.06 * sign, 0.0, 1.0), feet_busy))
            if dance > 0:  # taps the free foot on the beat
                up = max(0.0, -sign * math.sin(math.pi * beat)) * dance
                ankle = add(ankle, (0.03 * sign * dance, 0.045 * up, 0.0))
                foot = qmul(rx(0.35 * up), foot)
            if sit > 0:
                ankle = mix(ankle, (0.12 * sign, 0.06, 0.40), sit)
                foot = blend(foot, ry(0.12 * sign), sit)
                knee = unit(mix(knee, (0.12 * sign, 0.6, 1.0), sit))
            if lift > 0:
                ankle = add(ankle, (0.0, lift + 0.05 * lift / 0.3, -0.05 * lift / 0.3))
                foot = qmul(rx(0.6 * lift / 0.3), foot)
            start = add(root, turn(hips, self.off[j[side + "Leg"]]))
            upper, lower = self.limb(side + "Leg", start, ankle, knee)
            r[j[side + "Leg"]] = qmul(qinv(hips), upper)
            r[j[side + "Shin"]] = qmul(qinv(upper), lower)
            r[j[side + "Foot"]] = qmul(qinv(lower), foot)
            r[j[side + "ToeBase"]] = qmul(r[j[side + "ToeBase"]], rx(-toe * feet_busy))

        # ── Spine and head ──────────────────────────────────────────────────
        breath = math.sin(TAU * t / 3.9)
        level = -roll
        torso_yaw = -1.7 * yaw * go - 0.5 * yaw * (1 - go)
        torso_x = 0.012 * breath + 0.22 * W("slump") + 0.75 * bow + 0.36 * lean * (1 if "back" not in s.prompt else -0.5)
        torso_x += 0.42 * getting + 0.05 * sit - 0.10 * W("stretch") - 0.06 * cheer + 0.30 * crouch
        torso_x += 0.10 * W("type") + 0.08 * W("phone") + 0.05 * W("reach")
        talk = W("talk")
        torso_yaw += 0.07 * wander(t, 3.0, 2.6, 0.7) * talk
        for name, share in (("Spine1", 0.35), ("Spine2", 0.35), ("Chest", 0.30)):
            bend = qmul(ry(torso_yaw * share), qmul(rx(torso_x * share), rz(level * 0.8 * share)))
            r[j[name]] = qmul(r[j[name]], bend)
        r[j["Chest"]] = qmul(r[j["Chest"]], rx(0.012 * breath))

        looking = max(W("look"), 0.75 * W("restless"))
        gaze_yaw = wander(t * (1 + 0.5 * looking), 4.0, 3.1, 0.45) * (0.16 + 0.55 * looking) * (1 - 0.7 * go)
        gaze_x = wander(t, 5.0, 4.3, 0.5) * (0.05 + 0.08 * looking)
        nod = W("nod") * bump(T("nod"), 0.2, 1.7)
        shake = W("shake") * bump(T("shake"), 0.2, 1.9)
        gaze_x += 0.16 * math.sin(TAU * 1.6 * T("nod")) * nod + 0.05 * nod
        gaze_yaw = gaze_yaw * (1 - shake) + 0.36 * math.sin(TAU * 1.5 * T("shake")) * shake
        gaze_x += 0.16 * W("slump") + 0.36 * W("type") + 0.48 * W("phone") - 0.25 * bow - 0.30 * getting
        gaze_x += 0.05 * math.sin(TAU * 0.9 * t) * talk - 0.22 * W("stretch") - 0.15 * cheer
        shrug = W("shrug") * bump(T("shrug"), 0.28, 1.5)
        tilt_z = 0.05 * wander(t, 6.0, 5.2, 0.8) + 0.12 * shrug + 0.08 * W("think")
        gaze_yaw -= torso_yaw * 0.8 + yaw * (1 - 0.3 * still)
        for name, share in (("Neck1", 0.25), ("Neck2", 0.30), ("Head", 0.45)):
            r[j[name]] = qmul(r[j[name]], qmul(ry(gaze_yaw * share), qmul(rx((gaze_x - pitch * 0.8) * share), rz(tilt_z * share))))

        # ── Arms ────────────────────────────────────────────────────────────
        chest = hips
        at = root
        for name in ("Spine1", "Spine2", "Chest"):
            at = add(at, turn(chest, self.off[j[name]]))
            chest = qmul(chest, r[j[name]])
        swing = math.sin(cycle + math.pi / 2)
        for side, sign in (("Left", 1.0), ("Right", -1.0)):
            self.arm(r, side, sign, s, strength, clock, chest, at, root, hips, swing, go, run, shrug, breath, t)
        root = (s.x + math.cos(s.heading) * root[0] + math.sin(s.heading) * root[2], root[1],
                s.z - math.sin(s.heading) * root[0] + math.cos(s.heading) * root[2])
        r[0] = qmul(ry(s.heading), hips)
        return root, r

    @staticmethod
    def step(phase: float, stride: float, run: float, go: float, marking: float, sign: float) -> tuple[V, float, float]:
        """Where one foot is in its cycle: ankle (body space), foot tilt, toe bend.

        On the ground it travels back exactly as fast as the body travels forward, so it does
        not slide. The tilt turns around the heel when landing and around the ball when leaving.
        """
        duty = 0.62 - 0.26 * run
        travel = duty * stride
        front = travel * (0.44 + 0.02 * run)
        effort = go * (1.0 if stride >= 0 else 0.25)
        strike, leave = 0.30 * effort * (1 - 0.7 * run), 0.80 * effort

        def down(u: float) -> tuple[float, float, float, float]:
            z = front - travel * u
            if u < 0.18:
                a = strike * (1 - u / 0.18)  # toes up, pivot on the heel
                return z - 0.05 + 0.05 * math.cos(a) - 0.058 * math.sin(a), 0.058 * math.cos(a) + 0.05 * math.sin(a), -a, 0.0
            a = leave * smooth((u - 0.52) / 0.48)  # heel up, pivot on the ball
            ball = z + 0.132
            return ball - 0.132 * math.cos(a) + 0.051 * math.sin(a), 0.007 + 0.051 * math.cos(a) + 0.132 * math.sin(a), a, a * 0.85

        if phase < duty:
            z, y, tilt, toe = down(phase / duty)
        else:
            u = (phase - duty) / (1 - duty)
            z0, y0, a0, b0 = down(1.0)
            z1, y1, a1, _ = down(0.0)
            k = smooth(u)
            z, y = z0 + (z1 - z0) * k, y0 + (y1 - y0) * k
            y += (0.055 * go * (1 - run) + 0.22 * run + 0.05 * marking * (1 - go)) * math.sin(math.pi * u)
            tilt, toe = a0 + (a1 - a0) * smooth(u * 1.25), b0 * (1 - smooth(u * 3))
            tilt += 0.25 * run * math.sin(math.pi * u)
        return (sign * (0.10 - 0.025 * go - 0.02 * run), y, z), tilt, toe

    def arm(self, r, side, sign, s, strength, clock, chest, chest_at, root, hips, swing, go, run, shrug, breath, t) -> None:
        j = self.j
        shoulder_i, arm_i, fore_i, hand_i = (j[side + p] for p in ("Shoulder", "Arm", "ForeArm", "Hand"))

        # Hanging: the idle stance, or swinging against the legs while walking.
        forward = -sign * swing  # the left arm goes with the right leg
        if go > 0:
            reach = 0.30 + 0.45 * run
            bend = 0.28 + 0.18 * max(0.0, forward) + 1.25 * run
            upper = qmul(rx(-reach * forward + 0.10 - 0.05 * run), rz(-sign * (1.36 - 0.10 * run)))
            r[shoulder_i] = blend(r[shoulder_i], ry(-sign * 0.10 * forward), go)
            r[arm_i] = blend(r[arm_i], upper, go)
            r[fore_i] = blend(r[fore_i], ry(-sign * bend), go)
            self.curl(r, side, sign, "fist", 0.75 * run)
        else:
            r[arm_i] = qmul(r[arm_i], rx(0.012 * breath))
        fidget = strength.get("restless", 0.0)
        if fidget > 0:
            r[hand_i] = qmul(r[hand_i], rx(0.22 * math.sin(t * (4.7 + 0.6 * sign)) * fidget))

        for name, w in strength.items():
            goal = self.hand_goal(name, side, clock[name], s.prompt)
            if goal is None or w <= 0:
                continue
            spot, pole, roll, curl, much = goal
            w *= much
            if w <= 0:
                continue
            raised = clamp((spot[1] - 0.15) / 0.5) + (1.1 * shrug if name == "shrug" else 0.0)
            shoulder = qmul(rz(sign * 0.30 * raised), ry(-sign * 0.25 * clamp((spot[2] - 0.3) / 0.25)))
            r[shoulder_i] = blend(r[shoulder_i], shoulder, w * clamp(raised + 0.4))
            clav = qmul(chest, r[shoulder_i])
            start = add(add(chest_at, turn(chest, self.off[shoulder_i])), turn(clav, self.off[arm_i]))
            if name == "sit":  # a hand on each thigh, wherever the thighs are
                target = add(root, turn(hips, (sign * 0.13, 0.03, 0.33)))
                bend_to = (sign * 0.7, -0.3, -0.7)
            else:
                target = add(chest_at, turn(chest, (sign * spot[0], spot[1], spot[2])))
                bend_to = turn(chest, (sign * pole[0], pole[1], pole[2]))
            upper, lower = self.limb(side + "Arm", start, target, bend_to)
            twist = rx(-roll)  # the same way round on both sides: palms turn up together
            lower = qmul(lower, blend(ID, twist, 0.5) if roll else ID)
            r[arm_i] = blend(r[arm_i], qmul(qinv(clav), upper), w)
            r[fore_i] = blend(r[fore_i], qmul(qinv(upper), lower), w)
            r[hand_i] = blend(r[hand_i], blend(ID, twist, 0.5) if roll else ID, w)
            self.curl(r, side, sign, curl, w)

    def curl(self, r, side: str, sign: float, how: str, w: float) -> None:
        if how == "soft":
            return
        for i in self.fingers[side]:
            name = self.skeleton.joints[i]
            straight = how == "open" or (how == "point" and "Index" in name)
            closed = 0.0 if name.endswith("1") else 1.15
            r[i] = blend(r[i], ID if straight else rz(-sign * closed), w)

    @staticmethod
    def hand_goal(name: str, side: str, c: float, prompt: str):
        """Where a gesture wants this hand, seen from the chest: (out, up, forward), elbow
        direction, how far the palm turns up, fingers, and how much of the arm it takes."""
        right = side == "Right"
        if name == "sit":
            return (0.13, -0.2, 0.3), (0.7, -0.3, -0.7), 0.0, "soft", 1.0
        if name == "wave" and right:
            sway = 0.10 * math.sin(TAU * 1.5 * c)
            return (0.33 + sway, 0.45 - 0.4 * abs(sway) * 0.5, 0.17), (0.75, -0.65, -0.1), 0.0, "open", 1.0
        if name == "point" and right:
            spot = (0.10, 0.17, 0.52)
            if re.search(r"\bup\b|sky|above", prompt):
                spot = (0.16, 0.62, 0.30)
            elif re.search(r"to (the|their) left", prompt):
                spot = (-0.30, 0.17, 0.42)
            elif re.search(r"to (the|their) right", prompt):
                spot = (0.55, 0.17, 0.30)
            elif re.search(r"\bdown\b|floor|ground", prompt):
                spot = (0.14, -0.22, 0.42)
            return spot, (0.5, -0.85, -0.1), 0.0, "point", 1.0
        if name == "raise" and right:
            return (0.20, 0.72, 0.07), (0.9, 0.0, 0.3), 0.0, "open", 1.0
        if name == "cheer":
            return (0.34, 0.66 + 0.05 * math.sin(TAU * 1.8 * c), 0.08), (0.9, 0.0, 0.2), 0.0, "fist", 1.0
        if name == "clap":
            gap = 0.03 + 0.12 * abs(math.cos(math.pi * 2.1 * c))
            return (gap, 0.03, 0.34), (0.8, -0.6, -0.1), 0.35, "open", 1.0
        if name == "type":
            tap = 0.008 * math.sin(TAU * (3.1 + right * 0.7) * c)
            return (0.12, -0.17 + tap, 0.33), (0.55, -0.7, -0.45), -0.9, "soft", 1.0
        if name == "phone":
            return (0.05 if right else 0.03, -0.01, 0.29), (0.6, -0.8, 0.0), 0.8, "soft", 1.0
        if name == "cross":
            return ((-0.17, 0.02, 0.17) if right else (-0.13, -0.05, 0.21)), (0.65, -0.7, 0.35), 0.0, "soft", 1.0
        if name == "shrug":
            return (0.37, -0.08, 0.22), (0.4, -0.7, -0.6), 1.2, "open", bump(c, 0.28, 1.5)
        if name == "think":
            return ((0.03, 0.25, 0.17) if right else (-0.10, -0.03, 0.19)), (0.5, -0.85, 0.2), 0.3, "soft" if not right else "fist", 1.0
        if name == "scratch" and right:
            return (0.11, 0.50 + 0.012 * math.sin(TAU * 3.2 * c), 0.0), (1.0, 0.1, 0.3), 0.0, "soft", 1.0
        if name == "stretch":
            return (0.10, 0.30 + 0.48 * smooth(c / 1.2), 0.10 - 0.08 * smooth(c / 1.2)), (1.0, 0.1, 0.2), 0.0, "open", 1.0
        if name == "reach" and right:
            return (0.10, 0.02, 0.30 + 0.21 * smooth((c - 0.15) / 0.6)), (0.6, -0.8, -0.1), -0.3, "open", 1.0
        if name == "hips":
            return (0.20, -0.17, 0.0), (1.0, 0.1, -0.35), -0.6, "soft", 1.0
        if name == "salute" and right:
            return (0.09, 0.45, 0.13), (1.0, -0.05, 0.25), -0.6, "open", 1.0
        if name == "open":
            return (0.52, 0.10, 0.33), (0.3, -0.8, -0.5), 0.5, "open", 1.0
        if name == "fix":
            tug = 0.02 * math.sin(TAU * 1.1 * c)
            return (0.07, -0.04 + tug, 0.19), (0.8, -0.55, -0.1), 0.0, "soft", 1.0
        if name == "dance":
            pump = math.sin(TAU * c * 112 / 60 / 2 + (0 if right else math.pi))
            return (0.24, -0.02 + 0.10 * pump, 0.27 - 0.03 * pump), (0.7, -0.6, -0.4), 0.0, "fist", 0.9
        if name == "jump":
            return (0.24, -0.15 + 0.5 * bump(c - 0.35, 0.2, 0.8), 0.2), (0.6, -0.5, -0.6), 0.0, "fist", bump(c, 0.3, 1.5)
        if name == "talk":
            return Body.talking(right, c, "both" in prompt)
        return None

    @staticmethod
    def talking(right: bool, c: float, both: bool):
        """Hands that go with speech: they take a place, mark a point there, and move on."""
        places = ((0.20, -0.22, 0.25), (0.27, -0.10, 0.34), (0.36, -0.08, 0.27), (0.11, -0.09, 0.32), (0.24, 0.0, 0.33))
        period = 1.05
        seed = 11.0 if right else 23.0
        i = math.floor(c / period)

        def place(k: int):
            busy = both or k % 7 in ((0, 1, 2, 4, 6) if right else (2, 3, 4))
            pick = places[int((rand(k, seed) + 1) * 2.499)]
            return pick, (1.0 if busy else 0.0), 0.5 + 0.45 * rand(k, seed + 3)

        (a, wa, ra), (b, wb, rb) = place(i - 1), place(i)
        u = c / period - i
        k = smooth(u / 0.55)
        spot = mix(a, b, k)
        accent = 0.03 * math.sin(math.pi * clamp((u - 0.5) / 0.3)) * wb
        return (spot[0], spot[1] - accent, spot[2] + accent * 0.5), (0.55, -0.75, -0.35), ra + (rb - ra) * k, "open" if both else "soft", wa + (wb - wa) * k


class Mover:
    """Advances a State by one frame, given what is being asked for."""

    @staticmethod
    def advance(s: State, prompt: str, target: tuple[float, float] | None, dt: float) -> None:
        p = prompt.lower()
        wanted = actions_in(p)
        if p != s.prompt:
            s.prompt = p
            for name in wanted:
                strength, _ = s.layers.get(name, (0.0, 0.0))
                s.layers[name] = (strength, 0.0)
            around = re.search(r"\bturns? (around|left|right|to (?:the|their) (?:left|right))", p)
            if around and "walk" not in wanted:
                s.to_turn = math.pi if "around" in around[1] else (math.pi / 2 if "left" in around[1] else -math.pi / 2)
        for name in set(s.layers) | wanted:
            strength, seconds = s.layers.get(name, (0.0, 0.0))
            pace = dt / (1.1 if name in ("sit", "crouch") else FADE_SECONDS)
            strength = clamp(strength + (pace if name in wanted else -pace))
            if strength <= 0 and name not in wanted:
                s.layers.pop(name, None)
            else:
                s.layers[name] = (strength, seconds + dt)

        # ── Going somewhere ─────────────────────────────────────────────────
        moving = target is not None or (wanted & {"walk", "run"} and not wanted & {"sit"})
        goal = 0.0
        if moving:
            goal = RUN_SPEED if "run" in wanted else WALK_SPEED
            if re.search(r"\b(back|backward|backwards)\b", p) and target is None:
                goal = -0.75
            if re.search(r"\bslow", p):
                goal *= 0.6
            if "step" in p and "walk" not in p and s.layers.get("walk", (0, 0))[1] > 0.9:
                goal = 0.0  # "takes a step": one or two, not a walk
        if target is not None:
            dx, dz = target[0] - s.x, target[1] - s.z
            left = math.hypot(dx, dz)
            goal = min(goal, max(0.0, left - 0.12) * 1.8)
            if left > 0.25:
                off = (math.atan2(dx, dz) - s.heading + math.pi) % TAU - math.pi
                s.heading += clamp(off * 4.0, -2.6, 2.6) * dt
        change = 3.4 if abs(goal) > abs(s.speed) else 4.2
        s.speed += clamp(goal - s.speed, -change * dt, change * dt)

        # ── Turning on the spot ─────────────────────────────────────────────
        turning = abs(s.to_turn) > 1e-3
        if turning:
            step = clamp(s.to_turn * 3.2, -2.4, 2.4) * dt
            step = s.to_turn if abs(s.to_turn) < 0.01 else step
            s.heading += step
            s.to_turn -= step
        s.stepping = clamp(s.stepping + (4.0 if abs(s.to_turn) > 0.12 else -2.5) * dt)

        s.x += math.sin(s.heading) * s.speed * dt
        s.z += math.cos(s.heading) * s.speed * dt
        if abs(s.speed) > 0.02 or s.stepping > 0:
            s.phase = (s.phase + dt * (0.62 + 0.3 * abs(s.speed)) * (1.0 if abs(s.speed) > 0.02 else 1.6)) % 1.0
        s.t += dt


def as_arrays(root: V, rotations: list[Q]) -> tuple[np.ndarray, np.ndarray]:
    q = np.asarray(rotations, dtype=np.float32)
    return np.asarray(root, dtype=np.float32), q / np.linalg.norm(q, axis=-1, keepdims=True)

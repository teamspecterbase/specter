"""Skeleton description shared by the motion service and world clients.

Every engine streams ARDY's 77-joint SOMA skeleton (meters, Y up, character
facing +Z, rest pose with the arms out), so clients can switch between them.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

@dataclass(frozen=True)
class Skeleton:
    name: str
    joints: list[str]
    parents: list[int]
    offsets: np.ndarray  # [J, 3] offset from parent (root: rest height)

    def index(self, joint: str) -> int:
        return self.joints.index(joint)

    def describe(self) -> dict:
        return {
            "skeleton": self.name,
            "joints": self.joints,
            "parents": self.parents,
            "offsets": np.round(self.offsets, 5).tolist(),
        }


@dataclass(frozen=True)
class IdlePose:
    """ARDY's own idle stance: where the body starts and what it settles back to."""

    skeleton: Skeleton
    rotations: np.ndarray  # [J, 4] local, xyzw
    root_height: float  # hips above the ground in the stance
    standing_height: float  # hips above the ground with straight legs


def load_idle_pose() -> IdlePose:
    d = json.loads((Path(__file__).parent / "data" / "idle_pose.json").read_text())
    skeleton = Skeleton("somaskel77", d["joints"], d["parents"], np.array(d["offsets"], dtype=np.float32))
    rotations = np.array(d["rotations"], dtype=np.float64)
    rotations /= np.linalg.norm(rotations, axis=-1, keepdims=True)
    return IdlePose(skeleton, rotations, d["root_height"], d["standing_height"])


def skeleton_from_rest_positions(name: str, joints: list[str], parents: list[int], rest: np.ndarray) -> Skeleton:
    """Build a Skeleton from global rest positions (as ARDY stores them)."""
    rest = np.asarray(rest, dtype=np.float32)
    offsets = np.zeros_like(rest)
    for j, p in enumerate(parents):
        offsets[j] = rest[j] if p < 0 else rest[j] - rest[p]
    return Skeleton(name, list(joints), list(parents), offsets)

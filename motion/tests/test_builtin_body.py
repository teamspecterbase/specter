"""The built-in body has to hold up to being looked at: feet that stick, nothing that snaps."""

import numpy as np
import pytest
from test_motion import fk

from specter_motion.engines import Intent, MockEngine

EVERYDAY = [
    "A person stands idle, shifting their weight.",
    "A person walks forward.",
    "A person runs forward.",
    "A person walks backward.",
    "A person talks, gesturing naturally with their hands.",
    "A person waves with their right hand.",
    "A person points forward with their right hand.",
    "A person raises both arms and cheers.",
    "A person claps their hands.",
    "A person dances.",
    "A person jumps.",
    "A person shrugs.",
    "A person types on a keyboard.",
    "A person looks down at a phone in their hands.",
    "A person stretches their arms.",
    "A person sits on a chair, relaxed.",
    "A person turns around.",
]


def _play(prompt, seconds=5):
    engine = MockEngine()
    engine.next_window()
    engine.set_intent(Intent(prompt=prompt))
    windows = [engine.next_window() for _ in range(seconds * 2)]
    roots = np.concatenate([w.roots for w in windows])
    rotations = np.concatenate([w.rotations for w in windows])
    positions = np.array([fk(engine.skeleton, r, q) for r, q in zip(roots, rotations)])
    return engine.skeleton, roots, rotations, positions


@pytest.mark.parametrize("prompt", EVERYDAY)
def test_nothing_snaps_or_sinks(prompt):
    skeleton, _, rotations, positions = _play(prompt)
    turned = np.abs((rotations[1:] * rotations[:-1]).sum(-1)).clip(0, 1)
    assert np.degrees(2 * np.arccos(turned)).max() < 36  # degrees in a thirtieth of a second
    feet = [skeleton.index(side + part) for side in ("Left", "Right") for part in ("Foot", "ToeBase")]
    assert positions[:, feet, 1].min() > -0.04
    assert np.isfinite(positions).all()


@pytest.mark.parametrize(("prompt", "speed"), [("A person walks forward.", 1.2), ("A person runs forward.", 2.9)])
def test_a_foot_on_the_ground_stays_put(prompt, speed):
    skeleton, roots, _, positions = _play(prompt)
    assert abs((roots[-1, 2] - roots[-31, 2]) - speed) < 0.1
    for side in ("Left", "Right"):
        toe = positions[60:, skeleton.index(side + "ToeBase")]
        planted = (toe[1:, 1] < 0.02) & (toe[:-1, 1] < 0.02)
        assert planted.any()
        slide = np.linalg.norm(np.diff(toe[:, [0, 2]], axis=0), axis=1)[planted] * 30
        assert np.median(slide) < 0.1 * speed


def test_it_stops_when_told_to():
    engine = MockEngine()
    engine.set_intent(Intent(prompt="A person walks forward."))
    for _ in range(6):
        engine.next_window()
    engine.set_intent(Intent(prompt="A person stands idle, shifting their weight."))
    first = engine.next_window()
    second = engine.next_window()
    assert np.linalg.norm(second.roots[-1] - second.roots[-5]) < 0.02
    assert second.roots[-1][2] - first.roots[0][2] < 0.6


def test_sitting_brings_the_hips_to_a_chair():
    _, roots, _, _ = _play("A person sits on a chair, relaxed.")
    assert 0.45 < roots[-1][1] < 0.6


def test_idle_is_alive_but_does_not_wander_off():
    _, roots, rotations, _ = _play("A person stands idle, shifting their weight.", 20)
    assert np.abs(roots[:, [0, 2]]).max() < 0.08
    assert np.ptp(roots[:, 0]) > 0.02

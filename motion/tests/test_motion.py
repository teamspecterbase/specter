import asyncio
import json
import math

import numpy as np
import pytest

from specter_motion import quat
from specter_motion.engines import Intent, MockEngine
from specter_motion.server import MotionService


def _rotate(q, v):
    x, y, z, w = q
    u = np.array([x, y, z])
    return 2 * np.dot(u, v) * u + (w * w - np.dot(u, u)) * v + 2 * w * np.cross(u, v)


def fk(skeleton, root, rots):
    J = len(skeleton.joints)
    gpos = np.zeros((J, 3))
    grot = [None] * J
    for j in range(J):
        p = skeleton.parents[j]
        if p < 0:
            gpos[j] = root
            grot[j] = rots[j]
        else:
            grot[j] = quat.mul(grot[p], rots[j])
            gpos[j] = gpos[p] + _rotate(grot[p], skeleton.offsets[j])
    return gpos


def test_mock_idle_pose_is_plausible():
    eng = MockEngine()
    w = eng.next_window()
    assert w.roots.shape == (15, 3) and w.rotations.shape == (15, 77, 4)
    assert np.allclose(np.linalg.norm(w.rotations, axis=-1), 1.0, atol=1e-4)
    sk = eng.skeleton
    pos = fk(sk, w.roots[-1], w.rotations[-1])
    ix = sk.index
    assert abs(pos[ix("LeftToeBase")][1]) < 0.08  # feet on the ground
    assert pos[ix("Head")][1] > pos[ix("Chest")][1] > pos[ix("Hips")][1]
    assert pos[ix("LeftHand")][1] < pos[ix("LeftArm")][1] - 0.3  # arms hang down


def test_mock_wave_raises_right_hand():
    eng = MockEngine()
    eng.set_intent(Intent(prompt="waves at someone"))
    for _ in range(6):
        w = eng.next_window()
    pos = fk(eng.skeleton, w.roots[-1], w.rotations[-1])
    ix = eng.skeleton.index
    assert pos[ix("RightHand")][1] > pos[ix("Head")][1] - 0.1


def test_mock_walks_to_target():
    eng = MockEngine()
    eng.set_intent(Intent(prompt="walks", target=(0.0, 2.0)))
    for _ in range(20):
        w = eng.next_window()
    assert w.roots[-1][2] > 1.5


def test_drop_tail_rewinds():
    eng = MockEngine()
    eng.next_window()
    w2 = eng.next_window()
    assert eng.drop_tail(15) == 15
    w2b = eng.next_window()
    assert np.allclose(w2.roots, w2b.roots, atol=1e-5)


async def test_service_streams_and_takes_intent(aiohttp_client):
    svc = MotionService(MockEngine())
    client = await aiohttp_client(svc.app())
    ws = await client.ws_connect("/")
    hello = json.loads((await ws.receive()).data)
    assert hello["type"] == "hello" and len(hello["joints"]) == 77 and hello["fps"] == 30
    frames = []
    while len(frames) < 5:
        m = json.loads((await ws.receive(timeout=2)).data)
        if m["type"] == "frame":
            frames.append(m)
    assert len(frames[0]["rot"]) == 77
    await ws.send_str(json.dumps({"type": "intent", "prompt": "crosses his arms"}))
    seen = False
    for _ in range(40):
        m = json.loads((await ws.receive(timeout=2)).data)
        if m["type"] == "intent":
            seen = m["prompt"] == "crosses his arms"
            break
    assert seen
    health = await (await client.get("/health")).json()
    assert health["clients"] == 1 and health["intent"]["prompt"] == "crosses his arms"
    await ws.close()


def test_mock_crossed_arms_fold_in_front_of_chest():
    eng = MockEngine()
    eng.set_intent(Intent(prompt="crosses his arms"))
    for _ in range(6):
        w = eng.next_window()
    pos = fk(eng.skeleton, w.roots[-1], w.rotations[-1])
    ix = eng.skeleton.index
    chest = pos[ix("Chest")]
    for hand, side in (("LeftHand", -1), ("RightHand", 1)):
        h = pos[ix(hand)]
        assert h[2] > chest[2] + 0.1  # in front of the body
        assert h[1] < pos[ix("Head")][1] - 0.2  # below the head
        assert side * (h[0] - chest[0]) > -0.05  # reaching across toward the other side


def test_keywords_match_whole_words():
    from specter_motion.builtin import actions_in

    assert actions_in("waves at someone across the street") == {"wave"}
    assert actions_in("crosses his arms") == {"cross"}
    assert actions_in("A person talks, gesturing naturally with their hands.") == {"talk"}
    assert actions_in("A person stands idle, shifting their weight.") == set()


async def test_stalled_client_does_not_hold_up_others(aiohttp_client):
    svc = MotionService(MockEngine())
    client = await aiohttp_client(svc.app())
    stalled = await client.ws_connect("/")  # never reads
    live = await client.ws_connect("/")
    await live.receive()  # hello
    got, t0 = 0, asyncio.get_event_loop().time()
    while got < 60:
        m = json.loads((await live.receive(timeout=2)).data)
        got += m["type"] == "frame"
    elapsed = asyncio.get_event_loop().time() - t0
    assert elapsed < 2.6  # 60 frames at 30 fps ~ 2 s, even with a stalled client attached
    await stalled.close()
    await live.close()


def test_playback_never_runs_dry_while_prompts_change():
    """A slow generator plus frequent prompts used to leave the body frozen for a few frames."""
    import asyncio
    import time

    class Slow(MockEngine):
        def next_window(self):
            time.sleep(0.15)
            return super().next_window()

        def prepare(self, prompt):
            time.sleep(0.1)

    async def run():
        service = MotionService(Slow(window=60))
        tasks = [asyncio.create_task(service._producer())]
        while len(service.queue) < 15:
            await asyncio.sleep(0.02)
        tasks.append(asyncio.create_task(service._player()))
        for i in range(8):
            await asyncio.sleep(0.45)
            await service.set_intent({"prompt": f"A person waves {i}"})
        await asyncio.sleep(0.3)
        for task in tasks:
            task.cancel()
        return service

    service = asyncio.run(run())
    assert service.frame_index > 90
    assert service.underruns == 0


def test_idle_is_ardys_stance_with_only_small_movement():
    from specter_motion.skeleton import load_idle_pose

    idle = load_idle_pose()
    eng = MockEngine()
    rest = fk(idle.skeleton, np.array([0, idle.root_height, 0]), idle.rotations)
    for _ in range(20):
        w = eng.next_window()
        for root, rot in zip(w.roots, w.rotations):
            pos = np.asarray(fk(eng.skeleton, np.array([0, root[1], 0]), rot))
            assert np.abs(pos - np.asarray(rest)).max() < 0.12
    assert np.abs(w.rotations - idle.rotations)[:, idle.skeleton.index("LeftHandIndex2")].max() < 1e-4


# -- a resting ARDY body that drifts --------------------------------------------


class _T(np.ndarray):
    """Just enough of a torch tensor for ArdyEngine's bookkeeping, without torch."""

    def float(self):
        return self.astype(np.float32).view(_T)

    def to(self, *_a, **_k):
        return self

    detach = cpu = lambda self: self

    def numpy(self):
        return np.asarray(self)

    def repeat(self, *n):
        return np.tile(np.asarray(self), n).view(_T)


def _fake_ardy(monkeypatch, make_frame):
    """An ArdyEngine around a stand-in model whose features are [root xyz, hips quaternion]."""
    import contextlib
    import types

    from specter_motion import engines

    t = lambda a: np.asarray(a, dtype=np.float32).view(_T)  # noqa: E731
    torch = types.SimpleNamespace(
        no_grad=contextlib.nullcontext, from_numpy=t, tensor=lambda a, **_: t(a),
        zeros=lambda *s, **_: t(np.zeros(s)), cat=lambda xs, dim: np.concatenate(xs, axis=dim).view(_T), bool=bool,
    )
    idle = engines.load_idle_pose()

    class Rep:
        def __call__(self, rots, roots, to_normalize):
            hips = quat.from_matrix(np.asarray(rots)[:, 0])
            return t(np.concatenate([np.asarray(roots), hips], axis=-1))

        unnormalize = staticmethod(lambda s: s)

        @staticmethod
        def inverse(s, is_normalized):
            s = np.asarray(s)[0]
            rots = np.tile(np.eye(3), (len(s), len(idle.skeleton.joints), 1, 1))
            rots[:, 0] = quat.to_matrix(s[:, 3:7])
            return {"local_rot_mats": t(rots[None]), "root_positions": t(s[None, :, :3])}

    calls = []

    def step(num_frames, init_history_sequence, **_):
        prev = np.asarray(init_history_sequence)[0]
        out = [make_frame(prev[-1], len(calls))] * (num_frames - len(prev))
        calls.append(prev[-1].copy())
        return t(np.concatenate([prev, np.stack(out)])[None])

    eng = engines.ArdyEngine.__new__(engines.ArdyEngine)
    eng.__dict__.update(
        _torch=torch, device="cpu", fps=30, patch=4, horizon=16, history=4, steps=1, cfg=2.0, motion_rep=Rep(), _expand=None,
        model=types.SimpleNamespace(autoregressive_step=step, skeleton=types.SimpleNamespace(bone_order_names=idle.skeleton.joints)),
        has_encoder=False, _text_key=None, _text_feat=object(), _text_mask=None, _idle_windows=0, _last=None, _motion=None,
        _rng=np.random.default_rng(0), _watch=engines.PoseWatch(30, idle.standing_height),
    )
    monkeypatch.setattr(eng, "_embedding", lambda text: (object(), None))
    eng._start_from_idle()
    eng.set_intent(Intent(prompt="A person sits on a chair, relaxed."))
    return eng, calls


def test_drifted_rest_starts_over_in_place_without_a_jump(monkeypatch):
    yaw = 1.2
    lying = quat.mul(quat.euler(y=yaw), quat.euler(x=-1.2))

    def frame(prev, n):  # sits well for a while, ends up on its back, half a metre away
        if n < 12 or n > 20:
            return np.concatenate([[prev[0], 0.5, prev[2]], quat.euler(y=yaw)])
        return np.concatenate([[0.5, 0.3, 0.2], lying])

    eng, calls = _fake_ardy(monkeypatch, frame)
    windows = [eng.next_window() for _ in range(40)]
    restarts = [i for i, p in enumerate(calls) if i and p[1] > 0.9]
    assert len(restarts) == 1, "one new start, once it had been wrong for a few seconds"
    assert 12 + 5 <= restarts[0] <= 21
    start = calls[restarts[0]]
    assert np.allclose(start[[0, 2]], [0.5, 0.2], atol=1e-3), "where it was"
    x, y, z, w = start[3:7]
    assert abs(math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) - yaw) < 0.25, "and facing the same way"
    i = restarts[0]
    seam = np.concatenate([windows[i - 1].rotations[-1:, 0], windows[i].rotations[:, 0]])
    turn = 2 * np.arccos(np.clip(np.abs((seam[1:] * seam[:-1]).sum(-1)), 0, 1))
    assert turn.max() < 0.25, "eased, not cut"


def test_only_resting_prompts_are_watched():
    from specter_motion.engines import PoseWatch

    flat = np.tile(quat.euler(x=-1.4), (30, 1))
    low = np.tile([0.0, 0.2, 0.0], (30, 1))
    for prompt, expected in (
        ("A person stands idle, shifting their weight.", True),
        ("A person sits on a chair, relaxed.", True),
        ("A person lies down on the floor.", False),
        ("A person kneels.", False),
        ("A person sits down on a chair.", False),
    ):
        w = PoseWatch(30, 1.0)
        assert any(w.drifted(prompt, low, flat) for _ in range(10)) is expected, prompt
    w = PoseWatch(30, 1.0)
    assert sum(w.drifted("A person stands idle.", low, flat) for _ in range(19)) == 1, "never over and over"


async def test_a_web_page_cannot_move_the_body(aiohttp_client):
    client = await aiohttp_client(MotionService(MockEngine()).app())
    page = {"Origin": "https://evil.example"}
    assert (await client.get("/", headers=page)).status == 403
    assert (await client.post("/intent", json={"prompt": "waves"}, headers=page)).status == 403
    assert (await client.post("/intent", json={"prompt": "waves"})).status == 200

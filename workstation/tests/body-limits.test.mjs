import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

const out = await build({
  stdin: { contents: "export * from './motion-stream.ts'; export * from './body-limits.ts'; export * from './body-director.ts'; export * as THREE from 'three';", resolveDir: fileURLToPath(new URL('../packages/surface-webxr/src', import.meta.url)), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
});
const { MotionStreamDriver, GazeKeeper, BodyDirector, THREE } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const idle = JSON.parse(await readFile(new URL('../packages/surface-webxr/src/idle-pose.json', import.meta.url), 'utf8'));
const e = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ')).toArray();

/** The source skeleton itself as the rig, so positions can be read straight off it. */
function rig() {
  const names = { Spine1: 'Spine', Spine2: 'Spine1', Chest: 'Spine2', Neck1: 'Neck', LeftLeg: 'LeftUpLeg', LeftShin: 'LeftLeg', RightLeg: 'RightUpLeg', RightShin: 'RightLeg' };
  const body = new THREE.Group(), bones = [];
  idle.joints.forEach((n, i) => {
    const b = new THREE.Bone(); b.name = names[n] ?? n;
    b.position.fromArray(idle.offsets[i]); if (!i) b.position.y = idle.standing_height;
    (i ? bones[idle.parents[i]] : body).add(b); bones.push(b);
  });
  const driver = new MotionStreamDriver(body, body, { connect: false, blendSeconds: 0 });
  driver.receive({ type: 'hello', fps: 30, engine: 'ardy', skeleton: 'somaskel77', joints: idle.joints, parents: idle.parents, offsets: idle.offsets });
  const at = (n) => { body.updateWorldMatrix(true, true); return new THREE.Vector3().setFromMatrixPosition(bones[idle.joints.indexOf(n)].matrixWorld); };
  const play = (count, changes = {}, root = [0, idle.root_height, 0]) => {
    const rot = idle.rotations.map((q, i) => changes[idle.joints[i]] ?? q);
    for (let i = 0; i < count; i++) { driver.receive({ type: 'frame', i, root, rot }); driver.update(1 / 30); }
  };
  const headYaw = () => { body.updateWorldMatrix(true, true); const f = new THREE.Vector3(0, 0, 1).applyQuaternion(bones[idle.joints.indexOf('Head')].getWorldQuaternion(new THREE.Quaternion())); return Math.atan2(f.x, f.z); };
  return { driver, at, play, headYaw, body };
}

const WRONG = {
  kneeling: [{ Hips: e(0.35, 0.5), LeftLeg: e(-0.3), RightLeg: e(-0.3), LeftShin: e(1.9), RightShin: e(1.9), Chest: e(0.5), Head: e(0.6, 0.9) }, 0.5],
  'lying back': [{ Hips: e(-0.8), Spine1: e(-0.4, 0, 0.4), Chest: e(0, 0.9), Neck1: e(0, 1.2), Head: e(0, 1.2), LeftLeg: e(-0.6), RightLeg: e(-0.6) }, 0.7],
  standing: [{ Hips: e(0, -0.6), Chest: e(-0.5), Head: e(0.7) }, 0.99],
  'upside down': [{ Hips: e(3, 0, 0.3) }, 0.2],
};

for (const [seat, height] of [['chair', 0.47], ['bar stool', 0.78]]) {
  for (const [what, [pose, root]] of Object.entries(WRONG)) {
    test(`on a ${seat}, a motion model that drifts into ${what} still leaves a sitting body`, () => {
      const { driver, at, play } = rig();
      driver.seatHeight = height; driver.pinRoot = true;
      play(120, pose, [0, root, 0]);
      const hips = at('Hips'), head = at('Head');
      assert.ok(Math.abs(hips.y - (height + 0.09)) < 0.03, `hips at ${hips.y}`);
      assert.ok(head.y - hips.y > 0.5, 'upright');
      assert.ok(Math.hypot(head.x - hips.x, head.z - hips.z) < 0.35, 'over the seat');
      for (const side of ['Left', 'Right']) {
        const hip = at(`${side}Leg`), knee = at(`${side}Shin`), foot = at(`${side}Foot`);
        assert.ok(knee.z - hip.z > 0.33, 'thighs along the seat');
        assert.ok(knee.y - foot.y > 0.33, 'shins down');
        assert.ok(foot.y > 0.02 && at(`${side}ToeEnd`).y > -0.03, `feet not in the floor: ${foot.y}`);
        assert.ok(at(`${side}Hand`).y > hip.y - 0.12, 'hands not through the seat');
      }
      if (seat === 'chair') assert.ok(at('LeftFoot').y < 0.16, 'feet on the floor');
    });
  }
}

test('a seated body still moves the way the model moves it', () => {
  const { driver, at, play } = rig();
  driver.seatHeight = 0.47; driver.pinRoot = true;
  play(90);
  const still = at('Head');
  play(60, { Chest: e(0.45) });
  assert.ok(at('Head').z - still.z > 0.05, `leans in: ${at('Head').z - still.z}`);
  play(60, { RightArm: e(0, 0, -0.9), RightForeArm: e(0, 0, -0.9) });
  assert.ok(at('RightHand').y > at('Chest').y + 0.2, 'raises a hand');
});

test('standing motion passes through untouched, even a bow', () => {
  const { driver, at, play } = rig();
  play(60, { Hips: e(0.9), Head: e(0.2) });
  const head = at('Head'), hips = at('Hips');
  assert.ok(head.z - hips.z > 0.4, `bows: ${head.z - hips.z}`);
  assert.equal(driver.seatHeight, null);
});

test('the head follows a person only as far as a neck goes, and lets go behind the shoulder', () => {
  const { driver, play, headYaw } = rig();
  const keeper = new GazeKeeper();
  const look = (yaw, frames) => { let most = 0, before = headYaw(); for (let i = 0; i < frames; i++) { driver.gaze = keeper.update(1 / 30, { yaw: typeof yaw === 'function' ? yaw(i / frames) : yaw, pitch: 0 }); play(1); most = Math.max(most, Math.abs(headYaw() - before)); before = headYaw(); } return most; };
  play(5);
  look(0.8, 90); assert.ok(headYaw() > 0.4, 'looks');
  const turning = look((t) => 0.8 + t * 5.5, 20); // the mouse swings the camera all the way round in under a second
  assert.ok(turning < 0.15, `no snap: ${turning} rad in a frame`);
  look(Math.PI, 90); assert.ok(Math.abs(headYaw()) < 0.15, 'faces ahead when they are behind');
});

test('coming back to the page eases in, on the same spot', () => {
  const { driver, at, play, body } = rig();
  play(30);
  const before = at('Hips');
  // Ten minutes in a hidden tab: the service walked off and turned round.
  const rot = idle.rotations.map((q, i) => (i ? q : e(0, 2.5)));
  for (let i = 0; i < 300; i++) driver.receive({ type: 'frame', i, root: [3 * (i / 300), idle.root_height, -2], rot });
  driver.resume();
  let step = 0, last = at('LeftArm');
  for (let i = 0; i < 60; i++) { driver.receive({ type: 'frame', i, root: [3, idle.root_height, -2], rot }); driver.update(1 / 30); const now = at('LeftArm'); step = Math.max(step, now.distanceTo(last)); last = now; }
  assert.ok(step < 0.03, `largest step ${step}`);
  assert.ok(at('Hips').distanceTo(before) < 0.06);
  assert.ok(at('LeftArm').x > 0.1, 'still faces the same way');
  assert.ok(body);
});

test('a new connection is told what the body is doing, so nobody stands on a chair', () => {
  const real = globalThis.WebSocket, sockets = [];
  class Fake { static OPEN = 1; readyState = 1; sent = []; constructor() { sockets.push(this); } send(m) { this.sent.push(JSON.parse(m)); } close() {} }
  globalThis.WebSocket = Fake; globalThis.location = { protocol: 'http:', host: 'x', search: '' };
  try {
    const { driver } = rig();
    driver.connect();
    const hello = (prompt) => sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'hello', fps: 30, engine: 'ardy', skeleton: 'somaskel77', joints: idle.joints, parents: idle.parents, offsets: idle.offsets, intent: { prompt } }) });
    hello('stands idle');
    const director = new BodyDirector((p, h) => driver.sendIntent(p, h));
    director.setSitting(true, 0); director.update(10); director.update(5000);
    assert.equal(sockets[0].sent.at(-1).prompt, 'A person sits on a chair, relaxed.');
    driver.connect(); hello('stands idle');
    assert.equal(sockets[1].sent.at(-1).prompt, 'A person sits on a chair, relaxed.');
    director.describe('waves', 3, 6000); director.update(6010);
    director.rest();
    assert.equal(sockets[1].sent.at(-1).prompt, 'A person sits on a chair, relaxed.', 'a hidden page does not leave him waving');
  } finally { globalThis.WebSocket = real; delete globalThis.location; }
});

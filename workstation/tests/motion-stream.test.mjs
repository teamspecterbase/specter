import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

// Bundle the driver for Node so it runs without a browser.
async function load() {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('../packages/surface-webxr/src/motion-stream.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64');
  return import(url);
}

test('Mixamo bone names normalize with or without the prefix', async () => {
  const { boneKey } = await load();
  assert.equal(boneKey('mixamorig:LeftForeArm'), 'leftforearm');
  assert.equal(boneKey('mixamorigLeftForeArm'), 'leftforearm');
  assert.equal(boneKey('LeftForeArm'), 'leftforearm');
});

test('avatar states become short motion prompts', async () => {
  const { promptForState } = await load();
  assert.equal(promptForState('waving'), 'A person waves with their right hand.');
  assert.equal(promptForState('idle'), 'A person stands idle, shifting their weight.');
  assert.equal(promptForState('walking forward'), 'A person walks forward.');
  assert.equal(promptForState('backflip'), 'A person backflip.');
});

test('a T-pose source puts an A-pose rig into a T-pose, then follows the source', async () => {
  const mod = await load();
  const THREE = await import('three');
  const { MotionStreamDriver } = mod;
  // Minimal Mixamo-style rig in an A-pose: arms angled 45 degrees down.
  const body = new THREE.Group();
  const bone = (name, parent, x, y, z) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); (parent ?? body).add(b); return b; };
  const hips = bone('mixamorig:Hips', null, 0, 1, 0);
  const spine = bone('mixamorig:Spine', hips, 0, 0.1, 0);
  const spine1 = bone('mixamorig:Spine1', spine, 0, 0.1, 0);
  const spine2 = bone('mixamorig:Spine2', spine1, 0, 0.1, 0);
  const neck = bone('mixamorig:Neck', spine2, 0, 0.15, 0);
  bone('mixamorig:Head', neck, 0, 0.1, 0);
  const lsh = bone('mixamorig:LeftShoulder', spine2, 0.05, 0.1, 0);
  const s45 = Math.SQRT1_2;
  const larm = bone('mixamorig:LeftArm', lsh, 0.1, 0, 0);
  const lfore = bone('mixamorig:LeftForeArm', larm, 0.28 * s45, -0.28 * s45, 0);
  bone('mixamorig:LeftHand', lfore, 0.25 * s45, -0.25 * s45, 0);
  body.updateWorldMatrix(true, true);

  // Source: a few SOMA joints in a T-pose (arms along +x), identity rest rotations.
  const joints = ['Hips', 'Spine1', 'Spine2', 'Chest', 'Neck1', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand'];
  const parents = [-1, 0, 1, 2, 3, 4, 3, 6, 7, 8];
  const offsets = [[0, 0, 0], [0, 0.1, 0], [0, 0.1, 0], [0, 0.1, 0], [0, 0.15, 0], [0, 0.1, 0], [0.05, 0.1, 0], [0.1, 0, 0], [0.28, 0, 0], [0.25, 0, 0]];
  const d = new MotionStreamDriver(body, body, { connect: false, blendSeconds: 0 });
  d.receive({ type: 'hello', fps: 30, skeleton: 'test', joints, parents, offsets });
  const ident = joints.map(() => [0, 0, 0, 1]);
  for (let i = 0; i < 4; i++) d.receive({ type: 'frame', i, root: [0, 0.95, 0], rot: ident });
  assert.ok(d.update(1 / 30));
  body.updateWorldMatrix(true, true);
  const dir = (a, b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(a.matrixWorld)).normalize();
  const forearm = dir(lfore, lfore.children[0]);
  assert.ok(forearm.distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-3, `forearm should point along +x, got ${forearm.toArray()}`);

  // Rotate the source's left arm 90 degrees down about +z: the rig's arm must point down.
  const down = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
  const rot = ident.map((q, i) => (joints[i] === 'LeftArm' ? down.toArray() : q));
  for (let i = 0; i < 40; i++) d.receive({ type: 'frame', i, root: [0, 0.95, 0], rot });
  for (let i = 0; i < 40; i++) d.update(1 / 30);
  body.updateWorldMatrix(true, true);
  const upper = dir(larm, lfore);
  assert.ok(upper.distanceTo(new THREE.Vector3(0, -1, 0)) < 1e-2, `upper arm should point down, got ${upper.toArray()}`);
});

test('a second engine taking over mid-motion measures the rig at rest, not as it is posed', async () => {
  const { MotionStreamDriver } = await load();
  const THREE = await import('three');
  const body = new THREE.Group();
  const bone = (name, parent, x, y, z) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); parent.add(b); return b; };
  const hips = bone('mixamorig:Hips', body, 0, 1, 0);
  const spine = bone('mixamorig:Spine', hips, 0, 0.1, 0);
  const spine1 = bone('mixamorig:Spine1', spine, 0, 0.1, 0);
  const spine2 = bone('mixamorig:Spine2', spine1, 0, 0.1, 0);
  const shoulder = bone('mixamorig:LeftShoulder', spine2, 0.05, 0.1, 0);
  const arm = bone('mixamorig:LeftArm', shoulder, 0.1, 0, 0);
  const fore = bone('mixamorig:LeftForeArm', arm, 0.2, -0.2, 0);
  bone('mixamorig:LeftHand', fore, 0.18, -0.18, 0);

  const joints = ['Hips', 'Spine1', 'Spine2', 'Chest', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand'];
  const parents = [-1, 0, 1, 2, 3, 4, 5, 6];
  const offsets = [[0, 0, 0], [0, 0.1, 0], [0, 0.1, 0], [0, 0.1, 0], [0.05, 0.1, 0], [0.1, 0, 0], [0.28, 0, 0], [0.25, 0, 0]];
  const hello = { type: 'hello', fps: 30, skeleton: 'test', joints, parents, offsets };
  const lean = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0.8, 0.4)).toArray();
  const twisted = joints.map(() => lean);
  const pose = (driver, rot) => {
    for (let i = 0; i < 6; i++) driver.receive({ type: 'frame', i, root: [0, 0.95, 0], rot });
    for (let i = 0; i < 6; i++) driver.update(1 / 30);
    body.updateWorldMatrix(true, true);
    const bones = [];
    body.traverse((o) => { if (o.isBone) bones.push(...o.matrixWorld.elements); });
    return bones;
  };

  const driver = new MotionStreamDriver(body, body, { connect: false, blendSeconds: 0 });
  driver.receive(hello);
  const upright = joints.map(() => [0, 0, 0, 1]);
  const first = pose(driver, upright);
  pose(driver, twisted); // the first engine leaves the body bent
  driver.receive(hello); // the second engine arrives
  const second = pose(driver, upright);
  const worst = Math.max(...first.map((v, i) => Math.abs(v - second[i])));
  assert.ok(worst < 1e-6, `the same frame must give the same pose after a handover (off by ${worst.toFixed(3)})`);
});

test('after walking a path the body stays on the agent\'s spot and faces its way', async () => {
  const { MotionStreamDriver } = await load();
  const THREE = await import('three');
  const body = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = 'mixamorig:Hips'; hips.position.set(0, 1, 0); body.add(hips);
  const spine = new THREE.Bone(); spine.name = 'mixamorig:Spine'; spine.position.set(0, 0.1, 0); hips.add(spine);
  const driver = new MotionStreamDriver(body, body, { connect: false, blendSeconds: 0 });
  driver.receive({ type: 'hello', fps: 30, skeleton: 'test', joints: ['Hips', 'Spine1'], parents: [-1, 0], offsets: [[0, 0, 0], [0, 0.1, 0]] });
  const run = (count, place) => {
    for (let i = 0; i < count; i++) {
      const { x = 0, z = 0, yaw = 0 } = place(i / count);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).toArray();
      driver.receive({ type: 'frame', i, root: [x, 1, z], rot: [q, [0, 0, 0, 1]] });
      driver.update(1 / 30);
    }
  };
  run(10, () => ({}));
  driver.pinRoot = true; // the scene moves the agent; the model walks 3 m and turns in its own space
  run(90, (t) => ({ z: 3 * t, yaw: 1.5 * t }));
  run(60, () => ({ z: 3, yaw: 1.5 }));
  driver.pinRoot = false;
  run(30, () => ({ z: 3, yaw: 1.5 }));
  assert.ok(Math.hypot(hips.position.x, hips.position.z) < 0.05, `body jumped to ${hips.position.toArray()}`);
  const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(hips.quaternion);
  assert.ok(Math.abs(Math.atan2(facing.x, facing.z)) < 0.15, 'the body still faces the way the agent does');

  run(300, (t) => ({ x: 2 * t, z: 3, yaw: 1.5 })); // idle drift is held near the spot
  run(150, () => ({ x: 2, z: 3, yaw: 1.5 }));
  assert.ok(Math.hypot(hips.position.x, hips.position.z) < 0.5, 'idle drift is eased back');
});

test('the body waits in the idle stance, and eases into live motion', async () => {
  const { MotionStreamDriver } = await load();
  const THREE = await import('three');
  const { readFile } = await import('node:fs/promises');
  const ours = await readFile(new URL('../packages/surface-webxr/src/idle-pose.json', import.meta.url), 'utf8');
  assert.equal(ours, await readFile(new URL('../../motion/specter_motion/data/idle_pose.json', import.meta.url), 'utf8'), 'both copies of the stance match');
  const idle = JSON.parse(ours);

  const body = new THREE.Group();
  const bone = (name, parent, x, y, z) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); parent.add(b); return b; };
  const hips = bone('Hips', body, 0, 1, 0);
  const spine2 = bone('Spine2', bone('Spine1', bone('Spine', hips, 0, 0.1, 0), 0, 0.1, 0), 0, 0.1, 0);
  const arm = bone('LeftArm', bone('LeftShoulder', spine2, 0.05, 0.1, 0), 0.1, 0, 0); // arms straight out in the file
  const hand = bone('LeftHand', bone('LeftForeArm', arm, 0.28, 0, 0), 0.25, 0, 0);
  const drop = () => { body.updateWorldMatrix(true, true); return new THREE.Vector3().setFromMatrixPosition(arm.matrixWorld).y - new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld).y; };
  assert.ok(Math.abs(drop()) < 1e-6);
  const driver = new MotionStreamDriver(body, body, { connect: false });
  assert.ok(drop() > 0.4, 'arms hang before any motion arrives');
  assert.equal(driver.status, 'offline');

  driver.receive({ type: 'hello', fps: 30, engine: 'ardy', skeleton: 'somaskel77', joints: idle.joints, parents: idle.parents, offsets: idle.offsets });
  const out = idle.joints.map(() => [0, 0, 0, 1]);
  const heights = [];
  for (let i = 0; i < 40; i++) { driver.receive({ type: 'frame', i, root: [0, idle.root_height, 0], rot: out }); driver.update(1 / 30); heights.push(drop()); }
  const jumps = heights.slice(1).map((h, i) => Math.abs(h - heights[i]));
  assert.ok(Math.max(...jumps) < 0.08, `largest step ${Math.max(...jumps)}`);
  assert.ok(Math.abs(heights.at(-1)) < 0.02, 'it does arrive');
});

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

import { LiveBridge } from '../packages/gateway/dist/live.js';

// One bundle, so the module and the test share a single copy of three.js.
const bundled = await build({
  stdin: { contents: "export * from './live-edits.ts'; export * as THREE from 'three';", resolveDir: join(import.meta.dirname, '../packages/surface-webxr/src'), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'browser', write: false,
});
const { LiveEdits, emptyDoc, THREE } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

/** Two chairs that share one instanced mesh, a cup on the second, and a rug that is part of the floor's mesh. */
function room() {
  const root = new THREE.Group(), group = new THREE.Group(), scene = new THREE.Scene();
  const wood = new THREE.MeshStandardMaterial({ name: 'wood', color: '#804020' });
  const chairs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 1, 0.5).translate(0, 0.5, 0), wood, 2);
  chairs.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-2, 0, 0));
  chairs.setMatrixAt(1, new THREE.Matrix4().makeRotationY(0.0).setPosition(2, 0, 0));
  const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.1).translate(0, 0.05, 0), new THREE.MeshStandardMaterial({ name: 'china' }));
  cup.position.set(2, 1, 0);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 8, 8).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ name: 'floor' }));
  root.add(chairs, cup, floor);
  group.add(root);
  const lamp = new THREE.PointLight('#ffffff', 5, 10); lamp.name = 'env-light:Lamp'; group.add(lamp);
  scene.add(group);
  const env = { modelRoot: root, group, info: { things: [
    { id: 'chair-1', name: 'chair', kind: 'seat', position: [-2, 0, 0], size: [0.5, 1, 0.5], seat: { height: 0.47, yaw: 0 } },
    { id: 'chair-2', name: 'chair', kind: 'seat', position: [2, 0, 0], size: [0.5, 1, 0.5], seat: { height: 0.47, yaw: 0 } },
    { id: 'rug', name: 'rug', kind: 'decor', position: [0, 0, 0], size: [2, 0.02, 2] },
  ] } };
  const edits = new LiveEdits(scene, { toneMappingExposure: 1 }, env);
  edits.attach();
  const where = (i) => { const m = new THREE.Matrix4(); chairs.getMatrixAt(i, m); return new THREE.Vector3().setFromMatrixPosition(m).toArray(); };
  return { edits, env, chairs, cup, floor, lamp, wood, where, things: () => edits.things(env.info.things) };
}

test('one chair of many moves by itself, takes along what stands on it, and goes back exactly', async () => {
  const { edits, chairs, cup, floor, where, things } = room();
  const matrices = chairs.instanceMatrix.array.slice(), index = floor.geometry.index.array.slice();
  await edits.apply({ ...emptyDoc(), items: { 'chair-2': { from: 'thing', position: [2, 0, 3], rotation: [0, 90, 0], material: { color: 'red' } } } });
  assert.deepEqual(where(0), [-2, 0, 0], 'the other chair stays');
  assert.notDeepEqual(where(1), [2, 0, 0], 'the shared copy is out of the way');
  assert.equal(cup.visible, false, 'the cup went with it');
  assert.equal(edits.group('chair-2').children.length, 2);
  const moved = things().find((t) => t.id === 'chair-2');
  assert.deepEqual(moved.position, [2, 0, 3]);
  assert.ok(Math.abs(moved.seat.yaw - Math.PI / 2) < 1e-6, 'and can still be sat on, facing the new way');
  assert.equal(edits.group('chair-2').children[0].material.color.getHexString(), 'ff0000');
  assert.equal(chairs.material.color.getHexString(), '804020', 'the shared material is untouched');

  await edits.apply(emptyDoc());
  assert.deepEqual(chairs.instanceMatrix.array, matrices);
  assert.deepEqual(floor.geometry.index.array, index);
  assert.equal(cup.visible, true);
  assert.equal(edits.group('chair-2'), null);
});

test('copies, removals and things built into a bigger mesh', async () => {
  const { edits, floor, where, things } = room();
  const index = floor.geometry.index.array.slice();
  await edits.apply({ ...emptyDoc(), items: {
    'chair-3': { from: 'thing', spec: { copyOf: 'chair-1' }, position: [0, 0, 3] },
    'chair-1': { from: 'thing', deleted: true },
    rug: { from: 'thing', position: [0, 0.5, 0] },
    crate: { from: 'add', spec: { kind: 'box', size: [1, 0.5, 1] }, name: 'crate', position: [3, 0, 3], seat: 0.5 },
  } });
  const now = things();
  assert.deepEqual(now.map((t) => t.id).sort(), ['chair-2', 'chair-3', 'crate', 'rug']);
  assert.ok(now.find((t) => t.id === 'chair-3').seat);
  const crate = now.find((t) => t.id === 'crate');
  assert.deepEqual([crate.position, crate.size, crate.seat.height], [[3, 0, 3], [1, 0.5, 1], 0.5], 'added things stand on their position');
  assert.ok(edits.group('rug').children[0].geometry.index.count >= 6, 'cut out of the floor');
  assert.notDeepEqual(floor.geometry.index.array, index);
  await edits.apply(emptyDoc());
  assert.deepEqual(floor.geometry.index.array, index);
  assert.deepEqual(where(0), [-2, 0, 0]);
});

test('something put on a table stands on the tabletop, beside the bottle', async () => {
  const { edits, env, things } = room();
  await edits.apply({ ...emptyDoc(), items: {
    top: { from: 'add', spec: { kind: 'box', size: [1, 0.04, 1] }, position: [0, 0.71, 0] },
    bottle: { from: 'add', spec: { kind: 'cylinder', size: [0.1, 0.4, 0.1] }, position: [0, 0.75, 0] },
  } });
  const table = { id: 'table', position: [0, 0, 0], size: [1, 1.15, 1] };
  const p = edits.restingPlace(table, 0.1);
  assert.ok(Math.abs(p.y - 0.75) < 1e-3, `on the top, not the bottle: ${p.y}`);
  assert.ok(Math.hypot(p.x, p.z) > 0.12 && Math.hypot(p.x, p.z) < 0.4, 'beside the bottle and still on the table');
  assert.deepEqual(edits.restingPlace(things().find((t) => t.id === 'bottle'), 0.02).toArray().map((v) => Math.round(v * 100) / 100), [0, 1.15, 0]);
  assert.ok(env);
});

test('a turned copy whose bounds are looser than the scene says is still its own thing', async () => {
  const { env, chairs, edits, where } = room();
  chairs.setMatrixAt(1, new THREE.Matrix4().makeRotationY(Math.PI / 4).setPosition(2, 0, 0)); // 0.71 m across, listed as 0.5
  edits.attach();
  await edits.apply({ ...emptyDoc(), items: { 'chair-2': { from: 'thing', position: [2, 0, 3] } } });
  assert.deepEqual(where(0), [-2, 0, 0]);
  assert.equal(edits.group('chair-2').children.length, 2, 'the chair and the cup on it');
  assert.ok(env);
});

test('materials, lights and the look of the scene change in place and come back', async () => {
  const { edits, wood, lamp } = room();
  await edits.apply({ ...emptyDoc(), materials: { wood: { color: 'blue', roughness: 0.1 } }, lights: { Lamp: { intensity: 9, color: 'red' } }, env: { exposure: 2, fog: '#808080' } });
  assert.deepEqual([wood.color.getHexString(), wood.roughness, lamp.intensity, edits.renderer.toneMappingExposure], ['0000ff', 0.1, 9, 2]);
  await edits.apply(emptyDoc());
  assert.deepEqual([wood.color.getHexString(), wood.roughness, lamp.intensity, edits.renderer.toneMappingExposure, edits.scene.fog], ['804020', 1, 5, 1, null]);
});

test('the bridge only answers programs with the token, and passes commands to the open page', async (t) => {
  const shells = join(await mkdtemp(join(tmpdir(), 'live-')), 'shells');
  await mkdir(shells);
  const sent = [], page = { readyState: 1 };
  const bridge = new LiveBridge(shells, (_ws, msg) => { sent.push(msg); if (msg.type === 'live:request') setImmediate(() => bridge.fromPage(page, { type: 'live:result', requestId: msg.requestId, result: { ok: true, got: msg.op } })); });
  const server = createServer((req, res) => void bridge.handle(req, res, new URL(req.url, 'http://localhost')));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const post = async (body, token) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/live`, { method: 'POST', headers: token ? { 'x-live-token': token } : {}, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const token = (await readFile(join(shells, '..', '.runtime', 'live', 'token'), 'utf8')).trim();

  assert.equal((await post({ op: 'state' })).status, 403);
  assert.equal((await post({ op: 'state' }, 'x'.repeat(token.length))).status, 403);
  assert.equal((await post({ op: 'state' }, token)).closed, true, 'nobody has the editor open');
  assert.equal(bridge.fromPage(page, { type: 'live:hello', env: 'bistro' }), true);
  assert.equal((await post({ op: 'state' }, token)).got, 'state');
  assert.equal(bridge.fromPage(page, { type: 'event:user_speech' }), false, 'everything else still reaches the agent');

  // A page learns which build is running, so that it can reload itself after an update.
  const dist = join(shells, '..', 'dist'), builds = [];
  await mkdir(dist);
  for (const code of ['one', 'one', 'two']) {
    await writeFile(join(dist, 'app.js'), code);
    new LiveBridge(shells, (_ws, m) => { if (m.type === 'live:build') builds.push(m.build); }, dist).fromPage({}, { type: 'live:hello', env: 'bistro' });
  }
  assert.ok(builds[0] === builds[1] && builds[1] !== builds[2]);

  bridge.fromPage(page, { type: 'live:save', env: '../../evil', doc: { items: {} }, css: '' });
  bridge.fromPage(page, { type: 'live:save', env: 'bistro', doc: { items: { a: 1 } }, css: 'b{}' });
  bridge.fromPage(page, { type: 'live:load', env: 'bistro' });
  assert.deepEqual(sent.at(-1), { type: 'live:doc', env: 'bistro', doc: { items: { a: 1 } }, css: 'b{}' });
  await assert.rejects(readFile(join(shells, '..', '..', 'evil.json')));
});

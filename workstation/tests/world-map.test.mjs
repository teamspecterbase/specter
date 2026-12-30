import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import * as THREE from 'three';

async function load(name) {
  const out = await build({
    entryPoints: [fileURLToPath(new URL(`../packages/surface-webxr/src/${name}.ts`, import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

/** A 12 x 12 m yard cut in two by a wall with one doorway, a table, a window and a raised platform. */
function yard() {
  const root = new THREE.Group();
  const box = (w, h, d, x, y, z, material = new THREE.MeshBasicMaterial()) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    m.position.set(x, y + h / 2, z);
    root.add(m);
  };
  box(12, 0.1, 12, 0, -0.1, 0);
  box(5, 3, 0.2, -3.5, 0, 0); // wall x -6..-1
  box(5, 3, 0.2, 3.5, 0, 0); // wall x 1..6, doorway -1..1
  box(1.2, 0.75, 1.2, 0, 0, 3);
  box(2, 0.2, 2, -4, 0, 4); // a step up
  box(2, 1.2, 2, 4, 0, 4); // too high to climb
  return root;
}

test('finds a way through the door, around the table, and refuses the impossible', async () => {
  const { WorldMap } = await load('world-map');
  const map = await WorldMap.build(yard(), { center: new THREE.Vector3(0, 0, -3), radius: 8 });
  const from = new THREE.Vector3(-4, 0, -4), to = new THREE.Vector3(-4, 0, 1.5);
  const path = map.path(from, to);
  assert.ok(path.some((p) => Math.abs(p.x) < 1 && Math.abs(p.z) < 0.6) || path.some((p, i) => {
    const a = i ? path[i - 1] : from; const t = -a.z / (p.z - a.z); return t >= 0 && t <= 1 && Math.abs(a.x + (p.x - a.x) * t) < 1;
  }), 'goes through the doorway');
  let previous = from;
  for (const p of path) { assert.ok(map.walkable(previous, p, 0.1), 'every leg is walkable'); previous = p; }
  assert.ok(previous.distanceTo(to) < 0.3);

  assert.equal(map.groundAt(0, 3), null, 'not on the table');
  assert.ok(Math.abs(map.groundAt(-4, 4) - 0.2) < 0.02, 'up on the low step');
  assert.equal(map.groundAt(4, 4), null, 'not on the tall block');
  const beside = map.path(from, new THREE.Vector3(0, 0, 3)).at(-1);
  assert.ok(beside.distanceTo(new THREE.Vector3(0, 0, 3)) < 1.6, 'stops next to the table');
  assert.equal(map.path(from, new THREE.Vector3(40, 0, 0)), null);
});

test('walls block sight, doorways do not, and a walker slides along walls', async () => {
  const { WorldMap } = await load('world-map');
  const map = await WorldMap.build(yard(), { center: new THREE.Vector3(0, 0, -3), radius: 8 });
  assert.equal(map.sees(new THREE.Vector3(-4, 1.6, -3), new THREE.Vector3(-4, 1.6, 3)), false);
  assert.equal(map.sees(new THREE.Vector3(0, 1.6, -3), new THREE.Vector3(0, 1.6, 5)), true);
  const walker = new THREE.Vector3(-4, 0, -2);
  for (let i = 0; i < 200; i++) map.slide(walker, 0.02, 0.05);
  assert.ok(walker.z < 0 || Math.abs(walker.x) < 1.2, 'never through the wall');
  assert.ok(walker.x > -1.3, 'slid along it');
});

test('an agent sees what is in front of it, not behind walls or behind its back', async () => {
  const { WorldMap } = await load('world-map');
  const { AgentSight } = await load('agent-sight');
  const map = await WorldMap.build(yard(), { center: new THREE.Vector3(0, 0, -3), radius: 8 });
  const thing = (id, name, x, z, extra = {}) => ({ id, name, kind: 'furniture', position: [x, 0, z], size: [0.6, 0.8, 0.6], ...extra });
  const things = [
    thing('table-1', 'round table', 0, 3, { on: ['a cup'], size: [1.2, 0.75, 1.2] }),
    thing('chair-1', 'red chair', -4, 2, { seat: { yaw: 0, height: 0.47 } }), // behind the wall
    thing('crate-1', 'wooden crate', 0, -5.5), // behind the agent
  ];
  let yaw = 0;
  const sight = new AgentSight({
    things: () => things, areas: () => [{ name: 'in the yard', polygon: [[-9, -9], [9, -9], [9, 9], [-9, 9]] }], setting: () => 'A test yard.',
    map: () => map, body: () => ({ position: new THREE.Vector3(0, 0, -3), yaw, seat: null }),
    user: () => ({ position: new THREE.Vector3(2, 1.6, -1), present: true }),
  });
  const view = sight.look();
  assert.deepEqual(view.inView.map((t) => t.id), ['table-1']);
  assert.deepEqual(view.inView[0].on, ['a cup']);
  assert.equal(view.inView[0].side, 'straight ahead');
  assert.equal(view.you.place, 'in the yard');
  assert.equal(view.user.side, 'ahead left');
  yaw = Math.PI;
  assert.deepEqual(sight.look().inView.map((t) => t.id), ['crate-1']);

  assert.equal(sight.find('the red chair').id, 'chair-1');
  assert.equal(sight.find('table-1').id, 'table-1');
  assert.equal(sight.find('a spaceship'), null);
  assert.equal(sight.thingAt(new THREE.Vector3(0.2, 0.7, 3)).id, 'table-1');
});

test('orders walk the route, sit on seats, and report what happened', async () => {
  const { WorldMap } = await load('world-map');
  const { AgentSight } = await load('agent-sight');
  const { AgentOrders } = await load('agent-orders');
  const map = await WorldMap.build(yard(), { center: new THREE.Vector3(0, 0, -3), radius: 8 });
  const group = new THREE.Group(); group.position.set(-4, 0, -4);
  let arrive = null, seated = null;
  const body = {
    getGroup: () => group, isWalking: () => Boolean(arrive), isSitting: () => Boolean(seated), stopMotion() {}, setGazeTarget() {}, faceToward() {},
    performMotion: () => true, sit(s) { seated = s; }, moveTo(p) { group.position.copy(p); arrive = null; },
    walkAlong(route, _speed, done) { arrive = () => { group.position.copy(route.at(-1)); arrive = null; done(); }; },
  };
  const chair = { id: 'chair-1', name: 'red chair', kind: 'seat', position: [-4, 0, 2.5], size: [0.5, 0.9, 0.5], seat: { yaw: Math.PI, height: 0.47 } };
  const sight = new AgentSight({ things: () => [chair], areas: () => [], setting: () => '', map: () => map, body: () => null, user: () => ({ position: new THREE.Vector3(), present: false }) });
  const orders = new AgentOrders(body, sight, () => map);
  const sitting = orders.directed('sit on the red chair', orders.sitOn(chair));
  orders.update();
  arrive();
  assert.deepEqual(await sitting, { ok: true, detail: 'sitting on the red chair' });
  assert.equal(seated.height, 0.47);
  assert.equal(orders.seatName, 'the red chair');
  assert.equal(orders.recentDirections()[0].result, 'done');

  seated = null;
  const walk = orders.walkTo(new THREE.Vector3(-4, 0, -4));
  orders.update();
  orders.stop();
  assert.equal((await walk).ok, false);
  assert.equal((await orders.walkTo(new THREE.Vector3(60, 0, 0))).ok, false);
});

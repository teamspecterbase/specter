import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import * as THREE from 'three';
import { WebSocket, WebSocketServer } from 'ws';

async function load(name) {
  const out = await build({
    entryPoints: [fileURLToPath(new URL(`../packages/surface-webxr/src/${name}.ts`, import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

/** A 10 x 10 m room with a wall 1.2 m behind where the agent stands. */
async function room() {
  const { WorldMap } = await load('world-map');
  const root = new THREE.Group();
  const box = (w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial()); m.position.set(x, y + h / 2, z); root.add(m); };
  box(10, 0.1, 10, 0, -0.1, 0);
  box(10, 3, 0.2, 0, 0, -1.2);
  return WorldMap.build(root, { center: new THREE.Vector3(0, 0, 0.5), radius: 7 });
}
const facing = (place, p) => Math.cos(place.yaw - Math.atan2(p.x - place.position[0], p.z - place.position[2]));

test('a new screen stands on free floor, faces both of them, and does not hide the agent', async () => {
  const { findPlace } = await load('screens/places'), map = await room();
  const agent = { position: new THREE.Vector3(0, 0, 0), yaw: 0, seated: false }, eye = new THREE.Vector3(0.5, 1.7, 4);
  const taken = [];
  for (let i = 0; i < 4; i++) {
    const place = findPlace({ map, agent, eye, target: agent.position, things: [], taken, scene: 'room' });
    const [x, , z] = place.position, across = [Math.cos(place.yaw) * place.width / 2, -Math.sin(place.yaw) * place.width / 2];
    assert.ok(z - Math.abs(across[1]) > -1.1, 'not in the wall');
    assert.ok(facing(place, agent.position) > 0.3 && facing(place, eye) > 0, `seen from both sides (${i})`);
    assert.ok(Math.hypot(x, z) > 1, 'not on top of the agent');
    for (const other of taken) assert.ok(Math.hypot(x - other.position[0], z - other.position[2]) > (place.width + other.width) / 2, 'not into another screen');
    taken.push(place);
  }
});

test('someone sitting at a table gets it on the table, facing them', async () => {
  const { findPlace } = await load('screens/places');
  const table = { id: 't', name: 'dining table', kind: 'table', position: [0, 0, 0.9], size: [1.4, 0.75, 0.9] };
  const place = findPlace({ map: null, agent: { position: new THREE.Vector3(0, 0, 0), yaw: 0, seated: true }, eye: new THREE.Vector3(0, 2, 5), target: new THREE.Vector3(), things: [table], taken: [], scene: '' });
  assert.equal(place.desk, true);
  assert.equal(place.position[1], 0.75);
  assert.ok(facing(place, { x: 0, z: 0 }) > 0.99);
});

test('someone sitting at a desk with a monitor gets it on that monitor, one screen each', async () => {
  const { findPlace, centreHeight } = await load('screens/places');
  const desk = { id: 'd', name: 'desk', kind: 'table', position: [0, 0, 0.9], size: [1.4, 0.75, 0.9] };
  const monitor = (id, z, yaw) => ({ id, name: 'monitor', kind: 'appliance', position: [0, 0.75, z], size: [0.7, 0.5, 0.2], screen: { position: [0, 1.1, z], width: 0.67, yaw } });
  const ask = (things, taken = [], seated = true) => findPlace({ map: null, agent: { position: new THREE.Vector3(0, 0, 0), yaw: 0, seated }, eye: new THREE.Vector3(0, 2, 5), target: new THREE.Vector3(), things, taken, scene: 'office' });
  const mine = monitor('m', 0.9, Math.PI), first = ask([desk, mine]);
  assert.deepEqual(first, { position: [0, 1.1, 0.9], yaw: Math.PI, width: 0.67, scene: 'office', desk: true, mount: true, tilt: 0, height: 0, on: 'monitor' });
  assert.equal(centreHeight(first), 0);
  assert.ok(!ask([desk, mine], [first]).mount, 'the monitor is taken');
  assert.ok(!ask([desk, monitor('m', 0.9, 0)]).mount, 'the back of a monitor');
  assert.ok(!ask([desk, monitor('m', 2.5, Math.PI)]).mount, 'someone else\'s desk');
  assert.ok(!ask([desk, mine], [], false).mount, 'not sitting');
});

test('a display is found by what people call it', async () => {
  const { findDisplay } = await load('screens/places');
  const at = (id, name, x) => ({ id, name, kind: 'appliance', position: [x, 0.76, 0], size: [0.4, 0.3, 0.4], screen: { position: [x, 0.9, 0], width: 0.4, yaw: 0 } });
  const things = [at('laptop', 'laptop', 0), at('tablet-light', 'white tablet', 1), at('tablet-dark', 'black tablet', 2), at('big-monitor', 'big curved monitor', 3), { id: 'desk', name: 'desk with the laptop', kind: 'table', position: [0, 0, 0], size: [1, 0.76, 2] }];
  const near = { x: 2.1, z: 0 }, find = (text) => findDisplay(things, text, near)?.id ?? null;
  assert.equal(find("the laptop's display"), 'laptop');
  assert.equal(find('Laptop screen'), 'laptop');
  assert.equal(find('tablet-light'), 'tablet-light');
  assert.equal(find('the tablet'), 'tablet-dark', 'the nearest of two');
  assert.equal(find('curved monitor'), 'big-monitor');
  assert.equal(find('the screen in front of you'), 'tablet-dark');
  assert.equal(find('television'), null);
});

test('nobody walks through a screen, and the floor is free again once it is gone', async () => {
  const map = await room(), from = new THREE.Vector3(0, 0, 0.3), to = new THREE.Vector3(0, 0, 4);
  const crosses = () => { const p = [from, ...map.path(from, to)]; return p.slice(1).some((b, i) => { const a = p[i]; if ((a.z - 2) * (b.z - 2) > 0) return false; const x = a.x + (b.x - a.x) * ((2 - a.z) / (b.z - a.z)); return Math.abs(x) < 0.9; }); };
  assert.equal(crosses(), true);
  map.setObstacles([[-1, 2, 1, 2]]);
  assert.equal(crosses(), false);
  map.setObstacles([]);
  assert.equal(crosses(), true);
});

test('code is colored without losing a character', async () => {
  const { colors } = await load('screens/monitor');
  for (const [line, lang] of [['const a = "x // y"; // note', 'js'], ["def f(x): return 'a#b' # c", 'py'], ['<p class="a">1 < 2</p>', 'html'], ['`open', 'ts'], ['', 'js']]) {
    assert.equal(colors(line, lang, false).map(([t]) => t).join(''), line);
  }
  assert.equal(colors('x = 1 // 2', 'py', false).at(-1)[1], colors('x', 'py', false)[0][1]);
});

test('only the workstation itself can watch and use the screens', async (t) => {
  const service = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(service, 'listening');
  const asked = [];
  service.on('connection', (ws, req) => { asked.push([req.url, req.headers.authorization]); ws.send('{"type":"screens","screens":[]}'); ws.on('message', (m) => { ws.send(Buffer.from([1, 1, 97, 255])); asked.push(String(m)); }); });
  const dir = mkdtempSync(join(tmpdir(), 'screens-'));
  cpSync(fileURLToPath(new URL('../shells', import.meta.url)), join(dir, 'shells'), { recursive: true, filter: (p) => !/\.(glb|vrm)$/.test(p) });
  const was = { ...process.env };
  Object.assign(process.env, { WORKSTATION_ENTITY_BRIDGE_URL: `ws://127.0.0.1:${service.address().port}/`, WORKSTATION_ENTITY_BRIDGE_TOKEN: 'tok', WORKSTATION_MOTION_STREAM_URL: 'off' });
  const { WorkstationServer } = await import('../packages/gateway/dist/server.js');
  const gateway = new WorkstationServer({ port: 0, host: '127.0.0.1', https: false, shellsDir: join(dir, 'shells'), defaultShell: 'rook', manageMotion: false });
  await gateway.start();
  const port = gateway.httpServer.address().port;
  t.after(async () => { process.env = was; service.close(); for (const c of service.clients) c.terminate(); await gateway.stop(); rmSync(dir, { recursive: true, force: true }); });

  const connect = (path, headers) => new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    ws.on('open', () => done(ws));
    ws.on('unexpected-response', (_q, r) => { done(r.statusCode); ws.terminate(); });
    ws.on('error', () => { });
  });
  for (const path of ['/ws?shell=rook', '/screens?shell=rook', '/motion']) {
    assert.equal(await connect(path, { Origin: 'https://evil.example' }), 403, path);
    assert.equal(await connect(path, { 'User-Agent': 'Mozilla/5.0 SpecterScreen/1' }), 403, path);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/`, { headers: { 'User-Agent': 'Mozilla/5.0 SpecterScreen/1' } })).status, 403);

  const ws = await connect('/screens?shell=rook', { Origin: `http://127.0.0.1:${port}` });
  const got = [];
  ws.on('message', (m, binary) => got.push(binary ? [...m] : String(m)));
  ws.send('{"type":"files"}');
  while (got.length < 2) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(got, ['{"type":"screens","screens":[]}', [1, 1, 97, 255]]);
  assert.deepEqual(asked, [['/screens', 'Bearer tok'], '{"type":"files"}']);
  for (const c of service.clients) c.terminate();
  const [code] = await once(ws, 'close');
  assert.equal(code, 1013);
});

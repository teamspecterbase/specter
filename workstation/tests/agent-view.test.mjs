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

const close = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);
const rad = THREE.MathUtils.degToRad;
const EYE = new THREE.Vector3(0, 1.6, 0);

async function agent() {
  const { AgentView, ...rest } = await load('agent-view');
  const body = { position: new THREE.Vector3(), yaw: 0 }, time = { now: 0 };
  return { view: new AgentView(() => body, () => EYE.clone().add(body.position), () => time.now), body, time, ...rest };
}

test('an agent turns its view by degrees, and it stays there until it walks', async () => {
  const { view, body, adjusted } = await agent();
  view.hold(adjusted(view.current, { turn: 30, tilt: 10, zoom: 3 }, true));
  close(view.current.yaw, -rad(30));
  close(view.current.pitch, -0.12 + rad(10));
  view.hold(adjusted(view.current, { turn: -30 }, true));
  close(view.current.yaw, 0);
  assert.equal(view.current.zoom, 3, 'the zoom stays while it adjusts');
  body.position.x = 1;
  assert.equal(view.chosen, false);
  assert.equal(view.current.zoom, 1);
  assert.equal(view.point, null);
});

test('it keeps its eyes on something that moves, a little beside it when asked', async () => {
  const { view, toward, adjusted } = await agent(), laptop = new THREE.Vector3(0, 0.9, 2);
  view.hold(adjusted({ ...toward(EYE, laptop), zoom: 1 }, { turn: 5 }, false), 'laptop', () => laptop);
  close(view.current.yaw, -rad(5));
  laptop.set(2, 0.9, 0);
  close(view.current.yaw, Math.PI / 2 - rad(5));
  assert.equal(view.describe().at, 'laptop');
});

test('nobody looks through the top of their head or zooms without end', async () => {
  const { adjusted, halfWide } = await agent(), v = adjusted({ yaw: 0, pitch: 0, zoom: 1 }, { tilt: 170, zoom: 50 }, true);
  assert.ok(v.pitch < Math.PI / 2 && v.zoom === 8);
  assert.ok(halfWide(8) < halfWide(1) / 5);
  assert.deepEqual(adjusted({ yaw: 0, pitch: 0, zoom: 2 }, { turn: 'x', zoom: null }, true), { yaw: 0, pitch: 0, zoom: 2 });
});

test('a view is let go of after a while', async () => {
  const { view, time } = await agent();
  view.hold({ yaw: 1, pitch: 0, zoom: 2 });
  time.now = 60_000;
  assert.equal(view.chosen, true);
  time.now = 600_000;
  assert.equal(view.chosen, false);
});

test('a screen is moved in meters and degrees, as seen by whoever moves it', async () => {
  const { shifted } = await load('screens/places');
  const stand = { position: [0, 0, 2], yaw: Math.PI, width: 1.4, scene: 's' }, me = { x: 0, z: 0 };
  // Looking along +z, right is -x.
  const side = shifted(stand, { right: 0.5, away: 1 }, me);
  close(side.position[0], -0.5); close(side.position[2], 3); assert.ok(!side.mount, 'it still stands on the floor');
  const up = shifted(stand, { up: 0.2, width: 0.6 }, me);
  assert.ok(up.mount); close(up.position[1], 1.35 + 0.2); assert.equal(up.width, 0.6);
  const again = shifted(up, { up: -0.1, tilt: 15 }, me);
  close(again.position[1], 1.45); close(again.tilt, rad(15));
  // Its front goes to the right, which is -x here.
  assert.ok(Math.sin(shifted(stand, { turn: 90 }, me).yaw) < -0.99);
  const laptop = { position: [0, 0.9, 1], yaw: Math.PI, width: 0.4, scene: 's', desk: true, mount: true, tilt: 0.2, height: 0.28, on: 'laptop' };
  assert.equal(shifted(laptop, { up: 0.05 }, me).on, undefined, 'off the laptop once it moves');
});

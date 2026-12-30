import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const load = async (entry) => {
  const out = await build({ entryPoints: [fileURLToPath(new URL(`../packages/surface-webxr/src/${entry}`, import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const { WalkStop } = await load('walk-stop.ts');
const { BodyDirector } = await load('body-director.ts');

/** Legs that keep going for `lag` seconds after being told to stop, then slow down over `slow` seconds. */
function walk(planner, { pace = 'walk', speed = 1.3, lag = 0.4, slow = 0.6, distance = 5, fps = 60 }) {
  const dt = 1 / fps;
  let left = distance, legs = 0, told = null, t = 0, back = 0, arrived = null, past = 0;
  for (; t < 30 && (arrived == null || planner.stopping); t += dt) {
    const since = told == null ? -1 : t - told - lag;
    const want = since < 0 ? speed * (1 + 0.12 * Math.sin(t * 11)) : speed * Math.max(0, 1 - since / slow);
    legs += (want - legs) * (1 - Math.exp(-dt * 12));
    if (planner.due(pace, legs, left)) { planner.begin(pace, legs); told = t; }
    const step = arrived != null ? 0 : told == null ? Math.min(legs * dt, left) : planner.step(dt, legs, left);
    if (step < 0) back++;
    left -= step;
    if (arrived == null && left <= 0.015) arrived = t;
    if (arrived != null) past += legs * dt; // steps still made after getting there
    planner.track(dt, legs);
  }
  return { left, arrived, told, past, back };
}

for (const [name, body] of Object.entries({
  'a quick model': { lag: 0.15, slow: 0.35 }, 'a normal one': {}, 'a slow one': { lag: 0.7, slow: 0.9 },
  running: { pace: 'run', speed: 3.4, distance: 9 }, 'running on a slow one': { pace: 'run', speed: 3.4, lag: 0.7, slow: 0.8, distance: 9 },
  'twenty frames a second': { fps: 20 },
})) {
  test(`stops on the spot, never past it: ${name}`, () => {
    const planner = new WalkStop();
    let r;
    for (let i = 0; i < 6; i++) {
      r = walk(planner, body);
      assert.ok(r.left >= 0 && r.left <= 0.02 && r.back === 0, `${r.left} m left`);
    }
    assert.ok(r.past < 0.2, `once it knows itself, its legs stop there too: ${r.past.toFixed(2)} m of steps to spare`);
    assert.ok(r.arrived - r.told < (body.lag ?? 0.4) + (body.slow ?? 0.6) + 0.9, 'and it does not dawdle');
  });
}

test('the body is told to stop before it arrives, and told to go again by a new walk', () => {
  const sent = [], d = new BodyDirector((p) => sent.push(p));
  d.setPace('run'); d.setWalking(true, 0); d.update(10);
  assert.equal(sent.at(-1), 'A person runs forward.');
  d.slowDown(); d.update(20);
  assert.match(sent.at(-1), /stands idle/);
  assert.equal(d.state, 'walking');
  d.setPace('walk'); d.setWalking(true, 30); d.update(40);
  assert.equal(sent.at(-1), 'A person walks forward.');
});

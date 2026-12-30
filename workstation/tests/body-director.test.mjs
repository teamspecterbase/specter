import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function load(name) {
  const out = await build({
    entryPoints: [fileURLToPath(new URL(`../packages/surface-webxr/src/${name}.ts`, import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

/** Runs a script of [ms, fn] against a director at 60 fps; returns what reached the motion model. */
async function play(script, until) {
  const { BodyDirector } = await load('body-director');
  const sent = [];
  let now = 0;
  const director = new BodyDirector((prompt) => { sent.push([now, prompt.replace(/^A person /, '')]); return true; });
  const steps = [...script];
  for (; now <= until; now += 16) {
    while (steps.length && steps[0][0] <= now) steps.shift()[1](director, now);
    director.update(now);
  }
  return sent;
}

test('"wave at me" is one uninterrupted wave, whatever else happens around it', async () => {
  const sent = await play([
    [100, (d, t) => d.gesture('waving', t)], // local reflex
    [150, (d) => d.setMood('thinking')],
    [900, (d) => d.setMood('texting')],
    [1000, (d, t) => d.gesture('waving', t)], // the agent asks for the same thing
    [1200, (d) => d.setMood('explaining')], // and starts talking
    [2600, (d) => d.setMood('idle')],
  ], 9000);
  assert.deepEqual(sent.map(([, p]) => p), ['stands idle, shifting their weight.', 'waves with their right hand.', 'stands idle, shifting their weight.']);
  const waved = sent[2][0] - sent[1][0];
  assert.ok(waved >= 3500 && waved < 4500, `waved for ${waved} ms`);
});

test('actions asked for together play in order; a later request takes over at once', async () => {
  const together = await play([
    [100, (d, t) => { d.gesture('waving', t); d.gesture('nodding', t); d.describe('jump once', 1.6, t); }],
  ], 12000);
  assert.deepEqual(together.slice(1, 4).map(([, p]) => p), ['waves with their right hand.', 'nods their head.', 'jumps once.']);

  const changed = await play([
    [100, (d, t) => d.gesture('dancing', t)],
    [4000, (d, t) => d.describe('A person jumps.', 1.6, t)],
  ], 8000);
  assert.equal(changed[2][1], 'jumps.');
  assert.ok(changed[2][0] - 4000 < 40, 'the jump does not wait for the dance to end');
  assert.match(changed[3][1], /stands idle/);
});

test('a wave cut off by a walk resumes on arrival; stop clears everything', async () => {
  const sent = await play([
    [100, (d, t) => d.gesture('waving', t)],
    [200, (d, t) => d.setWalking(true, t)],
    [2000, (d, t) => d.setWalking(false, t)],
    [2600, (d, t) => { d.gesture('nodding', t); d.stop(); }],
  ], 9000);
  assert.deepEqual(sent.map(([, p]) => p).slice(1), ['waves with their right hand.', 'walks forward.', 'waves with their right hand.', 'stands idle, shifting their weight.']);
});

test('moods do not flicker', async () => {
  const script = Array.from({ length: 100 }, (_, i) => [i * 100, (d) => d.setMood(i % 2 ? 'talking' : 'thinking')]);
  assert.ok((await play(script, 10000)).length <= 5);
});

test('free wording becomes a prompt the motion model knows', async () => {
  const { promptForMotion } = await load('motion-stream');
  assert.equal(promptForMotion('take a careful step back'), 'A person takes a careful step back.');
  assert.equal(promptForMotion('A person walks backward.'), 'A person walks backward.');
  assert.equal(promptForMotion('stretch your arms!'), 'A person stretches their arms.');
  assert.equal(promptForMotion('jumping'), 'A person is jumping.');
});

test('a motion that travels moves the agent instead of being pulled back', async () => {
  const { MotionStreamDriver } = await load('motion-stream');
  const THREE = await import('three');
  const body = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = 'mixamorig:Hips'; hips.position.set(0, 1, 0); body.add(hips);
  const driver = new MotionStreamDriver(body, body, { connect: false, blendSeconds: 0 });
  driver.receive({ type: 'hello', fps: 30, skeleton: 'test', joints: ['Hips'], parents: [-1], offsets: [[0, 0, 0]] });
  const at = (z) => { driver.receive({ type: 'frame', i: 0, root: [0, 1, z], rot: [[0, 0, 0, 1]] }); driver.update(1 / 30); };
  for (let i = 0; i < 10; i++) at(0);
  let moved = 0;
  driver.onTravel = (_x, z) => { moved += z; };
  for (let i = 0; i <= 60; i++) at(-i / 60);
  for (let i = 0; i < 10; i++) at(-1);
  driver.onTravel = null;
  at(-1);
  assert.ok(Math.abs(moved + 1) < 0.05, `moved ${moved}`);
  assert.ok(Math.abs(hips.position.z) < 0.05);
});

import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const out = await build({ entryPoints: [fileURLToPath(new URL('../packages/surface-webxr/src/panels.ts', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
const { fit, readLayout, DEFAULT_SIZES } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

test('panels keep their size while there is room, and give way before the viewport does', () => {
  const sizes = { ...DEFAULT_SIZES, left: 500, right: 600 }, both = { left: true, right: true };
  assert.deepEqual(fit(sizes, { width: 2000, height: 1000 }, both), { left: 500, right: 600, dockMax: 840 });
  const small = fit(sizes, { width: 1200, height: 700 }, both);
  assert.ok(1200 - 36 - small.left - small.right >= 319, JSON.stringify(small));
  assert.ok(small.left >= 160 && small.right >= 210);
  assert.equal(fit(sizes, { width: 1200, height: 700 }, { left: true, right: false }).left, 500);
});

test('a saved layout is read back, and nonsense in storage is not', () => {
  const saved = { closed: ['memory'], hidden: ['left'], tab: 'store', side: 'scene', sizes: { left: 300, right: 400, dock: 350, timeline: 0.3, runtime: 200 } };
  assert.deepEqual(readLayout(JSON.stringify(saved)), saved);
  const fresh = readLayout(null);
  assert.deepEqual([fresh.closed, fresh.hidden, fresh.tab, fresh.sizes.left], [[], [], 'console', 208]);
  for (const bad of ['{', 'null', '7', '{"closed":3,"tab":"x","sizes":{"left":"wide","dock":1e9}}']) {
    const l = readLayout(bad);
    assert.equal(l.tab, 'console'); assert.equal(l.sizes.left, 208); assert.ok((l.sizes.dock ?? 0) <= 2000); assert.deepEqual(l.closed, []);
  }
});

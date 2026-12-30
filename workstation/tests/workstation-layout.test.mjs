import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../packages/surface-webxr/', import.meta.url);
// Built at runtime by their own components, not part of the page.
const DYNAMIC = /^(tv-|yt-)|^new-chat-btn$/;

test('the workstation page keeps every element the surface code looks up', async () => {
  const html = await readFile(new URL('public/index.html', root), 'utf8');
  const files = (await readdir(new URL('src/', root))).filter((f) => /\.(ts|js)$/.test(f));
  const missing = [];
  for (const f of files) {
    const src = await readFile(new URL(`src/${f}`, root), 'utf8');
    for (const [, id] of src.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) {
      if (DYNAMIC.test(id)) continue;
      if (!html.includes(`id="${id}"`)) missing.push(`${id} (${f})`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('the page carries the logo, top left, and no product name', async () => {
  const html = await readFile(new URL('public/index.html', root), 'utf8');
  assert.doesNotMatch(html, /specter/i);
  assert.match(html, /<header class="ws-title">\s*<span class="ws-logo">/);
});

test('the docked layout replaces the floating one', async () => {
  const css = await readFile(new URL('public/css/workstation.css', root), 'utf8');
  for (const area of ['title', 'rail', 'left', 'center', 'right', 'status']) {
    assert.match(css, new RegExp(`grid-area:\\s*${area}`));
  }
  assert.match(css, /\.viewport-container\s*\{[^}]*position:\s*relative/);
});

test('tool shortcuts never use a movement key', async () => {
  const src = await readFile(new URL('src/workstation.ts', root), 'utf8');
  const keys = [...src.match(/TOOL_KEYS[^{]*\{([^}]*)\}/)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
  assert.equal(keys.length, 3);
  const nav = await readFile(new URL('src/desktop-navigation.js', root), 'utf8');
  for (const k of keys) assert.ok(!nav.includes(`'${k}'`), `${k} also moves the camera`);
  assert.doesNotMatch(src, /setTool\([^)]*\);?\s*\/\/.*[wW]/);
  assert.doesNotMatch(src, /k === '[wasd]'/);
});

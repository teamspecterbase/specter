import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => JSON.parse(readFileSync(root + path, 'utf8'));

test('every scene in the Store is there, with its files', () => {
  for (const item of read('store/catalog.json').items.filter((i) => i.kind === 'environment' && i.installPath)) {
    const scene = read(`${item.installPath}/environment.json`);
    assert.equal(scene.name, item.name);
    if (scene.model) assert.ok(existsSync(`${root}${item.installPath}/${scene.model}`), `${item.slug}: ${scene.model}`);
    if (item.thumbnail) assert.ok(existsSync(root + item.thumbnail), `${item.slug}: ${item.thumbnail}`);
  }
});

test('things in a scene have their own id, a place and a size', () => {
  const finite = (list, n) => Array.isArray(list) && list.length === n && list.every(Number.isFinite);
  for (const slug of readdirSync(root + 'environments', { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const { things = [] } = read(`environments/${slug}/environment.json`);
    assert.equal(new Set(things.map((t) => t.id)).size, things.length, slug);
    for (const t of things) {
      assert.ok(t.name && t.kind && finite(t.position, 3) && finite(t.size, 3), `${slug}: ${t.id}`);
      if (t.seat) assert.ok(finite([t.seat.height, t.seat.yaw], 2), `${slug}: ${t.id}`);
      if (t.screen) assert.ok(finite(t.screen.position, 3) && finite([t.screen.width, t.screen.yaw], 2), `${slug}: ${t.id}`);
    }
  }
});

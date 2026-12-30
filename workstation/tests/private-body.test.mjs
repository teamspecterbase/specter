import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadShellDefinition } from '../packages/runtime/dist/index.js';

test('a character in models/private replaces the shell body on this machine', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ws-shell-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'shell.yaml'), 'name: A\nmodel: models/a.glb\nscale: 2\nlook:\n  color: "#ff0000"\n');

  let shell = await loadShellDefinition(dir);
  assert.equal(shell.model, 'models/a.glb');
  assert.equal(shell.scale, 2);
  assert.equal(shell.look.color, '#ff0000');

  await mkdir(join(dir, 'models', 'private'), { recursive: true });
  await writeFile(join(dir, 'models', 'private', 'README.md'), 'note');
  assert.equal((await loadShellDefinition(dir)).model, 'models/a.glb');

  await writeFile(join(dir, 'models', 'private', 'Ch06.fbx'), 'x');
  shell = await loadShellDefinition(dir);
  assert.equal(shell.model, 'models/private/Ch06.fbx');
  assert.equal(shell.scale, 0.02); // FBX files are in centimetres; the shell asks for twice the size
  assert.equal(shell.look, undefined); // keep the character's own materials

  await writeFile(join(dir, 'models', 'private', 'character.glb'), 'x');
  shell = await loadShellDefinition(dir);
  assert.equal(shell.model, 'models/private/character.glb');
  assert.equal(shell.scale, 2);

  // The file can pick one of them, or keep its own.
  await writeFile(join(dir, 'shell.local.yaml'), 'name: A\nmodel: models/private/Ch06.fbx\n');
  assert.equal((await loadShellDefinition(dir)).model, 'models/private/Ch06.fbx');
  await writeFile(join(dir, 'shell.local.yaml'), 'name: B\nmodel: models/a.glb\nusePrivateModel: false\n');
  shell = await loadShellDefinition(dir);
  assert.deepEqual([shell.name, shell.model, shell.scale], ['B', 'models/a.glb', undefined]);

  // An edit that cannot be read must not take the agent away.
  await writeFile(join(dir, 'shell.local.yaml'), 'name: [');
  assert.equal((await loadShellDefinition(dir)).name, 'A');
});

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { BodyFiles, checkBody, whatChanged } from '../packages/gateway/dist/agent-files.js';
import { WorkstationServer } from '../packages/gateway/dist/server.js';
import { loadShellDefinition } from '../packages/runtime/dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOK = await readFile(join(here, '../shells/rook/shell.yaml'), 'utf8');

async function space(t) {
  const root = await mkdtemp(join(tmpdir(), 'ws-agents-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'shells/rook/models'), { recursive: true });
  await cp(join(here, '../behaviors'), join(root, 'behaviors'), { recursive: true });
  await writeFile(join(root, 'shells/rook/shell.yaml'), ROOK);
  await writeFile(join(root, 'shells/rook/models/rook.glb'), 'glTFxxxx');
  return { root, shells: join(root, 'shells'), files: new BodyFiles(join(root, 'shells')) };
}
const problem = (at, line) => (e) => { if (at) assert.deepEqual(e.at, at); if (line) assert.equal(e.line, line); return true; };

test('a changed body is kept beside the shipped one, with every version before it', async (t) => {
  const { shells, files } = await space(t);
  const first = await files.read('rook');
  assert.equal(first.edited, false);
  const saved = await files.write('rook', first.text.replace('scale: 1', 'scale: 1.2'), first.version);
  assert.equal(whatChanged(saved.before, saved.after), 'body');
  assert.equal(await readFile(join(shells, 'rook/shell.yaml'), 'utf8'), ROOK);
  assert.equal((await loadShellDefinition(join(shells, 'rook'))).scale, 1.2);
  await assert.rejects(files.write('rook', first.text, first.version), { code: 'conflict' });
  const second = await files.write('rook', first.text.replace('name: Rook', 'name: Ada'), saved.version);
  assert.equal(whatChanged(second.before, second.after), 'session');
  const versions = await files.history('rook');
  assert.equal(versions.length, 2);
  assert.equal((await files.past('rook', versions[1].id)).text, first.text);
  await assert.rejects(files.past('rook', '../../x'), { code: 'missing' });
  const back = await files.reset('rook');
  assert.equal(back.text, first.text);
  assert.equal(back.edited, false);
  assert.equal((await files.history('rook')).length, 3);
  const other = await files.write('rook', first.text.replace('scale: 1', 'scale: 2'), back.version);
  assert.equal((await files.write('rook', first.text, other.version)).edited, false);
  assert.equal(existsSync(join(shells, 'rook/shell.local.yaml')), false);
});

test('mistakes are refused with their place', () => {
  assert.throws(() => checkBody('name: A\nlook:\n  color: "red"\n'), problem(['look', 'color']));
  assert.throws(() => checkBody('name: A\nscale: big\n'), problem(['scale']));
  assert.throws(() => checkBody('name: A\nmodel: ../../secret.glb\n'), problem(['model']));
  assert.throws(() => checkBody('name: A\nmemory:\n  path: ../..\n'), problem(['memory', 'path']));
  assert.throws(() => checkBody('name: A\nvoice: loud\n'), problem(['voice']));
  assert.throws(() => checkBody('name: "A\nscale: 1\n'), (e) => e.line >= 1);
  assert.throws(() => checkBody('name: A\nname: B\n'), problem(null, 2));
  assert.throws(() => checkBody(''), /list of settings/);
  assert.deepEqual(checkBody(ROOK, { behaviors: ['look-at-user', 'anchor-to-surface', 'proximity-greet', 'gesture-respond', 'spatial-awareness', 'social-presence'] }).notes, []);
  assert.match(checkBody('name: A\nbehaviorPak: []\n').notes[0], /behaviorPak/);
});

test('agents are made from another one, and removed without losing them', async (t) => {
  const { root, shells, files } = await space(t);
  const made = await files.create('Ada: the "second"', { from: 'rook', voice: 'en-GB-SoniaNeural', description: 'Tall' });
  assert.equal(made.slug, 'ada-the-second');
  const shell = await loadShellDefinition(join(shells, made.slug));
  assert.deepEqual([shell.name, shell.description, shell.voice.voice, shell.model], ['Ada: the "second"', 'Tall', 'en-GB-SoniaNeural', 'models/rook.glb']);
  assert.equal(shell.binding.system, (await loadShellDefinition(join(shells, 'rook'))).binding.system);
  assert.ok(existsSync(join(shells, made.slug, 'models/rook.glb')));
  assert.equal((await files.describe(made.slug)).hasOriginal, false);
  await assert.rejects(files.create('ada the second'), { code: 'exists' });
  await assert.rejects(files.create('!!!'));
  await files.remove(made.slug);
  assert.equal((await readdir(join(root, '.runtime/removed'))).length, 1);
  await assert.rejects(files.remove('rook'), /comes with the app/);
});

test('only real models are taken in', async (t) => {
  const { shells, files } = await space(t);
  await assert.rejects(files.addModel('rook', 'x.exe', Readable.from([Buffer.from('MZ')])));
  await assert.rejects(files.addModel('rook', 'x.glb', Readable.from([Buffer.from('not a model at all, no')])), /GLB/);
  const added = await files.addModel('rook', '../../My body.glb', Readable.from([Buffer.from('glTF'), Buffer.alloc(40)]));
  assert.equal(added.path, 'models/private/My body.glb');
  assert.equal((await loadShellDefinition(join(shells, 'rook'))).model, added.path);
  assert.deepEqual((await readdir(join(shells, 'rook/models/private'))), ['My body.glb']);
});

test('the editor reaches the body here and the mind at its service', async (t) => {
  const { root, shells } = await space(t);
  const mind = new WebSocketServer({ port: 0 });
  t.after(() => mind.close());
  const asked = [];
  let told = '';
  mind.on('connection', (ws) => ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'session.start') told = m.worldContextMarkdown;
    if (m.type === 'session.start') ws.send(JSON.stringify({ type: 'session.ready', sessionId: m.sessionId }));
    if (m.type !== 'agent.files') return;
    asked.push(m.ask);
    ws.send(JSON.stringify(m.ask.op === 'write'
      ? { type: 'agent.files', replyTo: m.id, ok: false, error: 'warmth has to be a number', at: ['personality', 'core_traits', 'warmth'], code: 'invalid' }
      : { type: 'agent.files', replyTo: m.id, ok: true, result: { files: [{ id: 'character' }], state: { brain: 'local' } } }));
  }));
  process.env.WORKSTATION_ENTITY_BRIDGE_URL = `ws://127.0.0.1:${mind.address().port}/`;
  t.after(() => { delete process.env.WORKSTATION_ENTITY_BRIDGE_URL; });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = new WorkstationServer({ port, host: '127.0.0.1', shellsDir: shells, staticDir: root, manageMotion: false, https: false });
  await server.start();
  t.after(() => server.stop());
  const base = `http://127.0.0.1:${port}`;
  const files = (body, headers = {}) => fetch(`${base}/api/shells/rook/files`, { method: 'POST', headers, body: JSON.stringify(body) });

  let answer = await (await files({ op: 'list' })).json();
  assert.deepEqual(answer.files.map((f) => f.id), ['body']);
  assert.match(answer.offline, /not connected/);

  const page = new WebSocket(`ws://127.0.0.1:${port}/ws?shell=rook`), seen = [];
  t.after(() => page.close());
  page.onmessage = (e) => seen.push(JSON.parse(e.data));
  await new Promise((r) => { page.onopen = r; });
  for (let i = 0; i < 50 && !answer.state; i++) { await new Promise((r) => setTimeout(r, 40)); answer = await (await files({ op: 'list' })).json(); }
  assert.deepEqual(answer.files.map((f) => f.id), ['character', 'body']);

  // What is written about its body reaches the agent.
  assert.match(told, /Called\*\*: Rook/);
  assert.match(told, /Do not narrate body actions/);

  const refused = await files({ op: 'write', file: 'character', text: 'x', version: 'y' });
  assert.equal(refused.status, 400);
  assert.deepEqual((await refused.json()).at, ['personality', 'core_traits', 'warmth']);
  assert.equal((await files({ op: 'list' }, { Origin: 'https://elsewhere.example' })).status, 403);
  for (const [method, path] of [['DELETE', '/api/shells/rook'], ['PUT', '/api/shells/rook'], ['POST', '/api/shells']])
    assert.equal((await fetch(base + path, { method, headers: { Origin: 'https://elsewhere.example' }, body: method === 'DELETE' ? undefined : 'name: X' })).status, 403);

  const body = await (await files({ op: 'read', file: 'body' })).json();
  const saved = await (await files({ op: 'write', file: 'body', text: body.text.replace('scale: 1', 'scale: 1.1'), version: body.version })).json();
  assert.equal(saved.changed, 'body');
  assert.equal(saved.before, undefined);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.filter((m) => m.type === 'shell:config').at(-1).shell.scale, 1.1);
  await files({ op: 'write', file: 'body', text: body.text.replace('name: Rook', 'name: Ada'), version: saved.version });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.at(-1).type, 'shell:changed');
  assert.equal((await (await fetch(`${base}/api/shells`)).json()).shells[0].name, 'Ada');
});

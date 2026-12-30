import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

async function load(file) {
  const out = await build({ entryPoints: [fileURLToPath(new URL(`../packages/surface-webxr/src/studio/${file}`, import.meta.url))], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { FileDoc, changedLines } = await load('doc.ts');
const { CHARACTER, BODY, keyAt, keysAt, pathAt } = await load('schema.ts');
const ROOK = await readFile(new URL('../../configs/entities/rook.yaml', import.meta.url), 'utf8');
const doc = (text) => { const d = new FileDoc({ id: 'character', language: 'yaml' }); d.load(text, 'v'); return d; };

test('a form changes its one setting and nothing else in the file', () => {
  const d = doc(ROOK);
  d.set(['personality', 'core_traits', 'warmth'], 0.5);
  assert.equal(d.text, ROOK.replace('warmth: 0.34', 'warmth: 0.5'));
  d.set(['personality', 'core_traits', 'warmth'], 0.34);
  assert.equal(d.dirty, false);
  d.set(['autonomy', 'enabled'], false);
  d.set(['values', 1], 'say who pays');
  assert.equal(changedLines(ROOK, d.text), 2);
  assert.match(d.text, /# Ceilings, not quotas/);
});

test('words that YAML would read as something else stay words', () => {
  const d = doc('name: Rook\nmood: calm\n');
  for (const word of ['no', 'on', '1:30', '', '# not a comment', 'a: b', '- x']) {
    d.set(['mood'], word);
    assert.equal(d.get(['mood']), word);
    assert.match(d.text, /mood: "/);
  }
  d.set(['story'], 'One.\n\nTwo: with a colon.\n');
  assert.match(d.text, /story: \|\n {2}One\.\n\n {2}Two: with a colon\.\n/);
  assert.equal(d.get(['story']), 'One.\n\nTwo: with a colon.\n');
});

test('settings come and go with the headings around them', () => {
  const d = doc('name: Rook\n');
  d.set(['cognition', 'by_brain', 'api', 'temperature'], 0.2);
  assert.equal(d.get(['cognition', 'by_brain', 'api', 'temperature']), 0.2);
  d.set(['cognition', 'by_brain', 'api', 'temperature'], undefined);
  assert.equal(d.text, 'name: Rook\n');
  const empty = doc('');
  empty.set(['name'], 'New');
  assert.equal(empty.get(['name']), 'New');
});

test('lists keep the comments on the lines that stay', () => {
  const d = doc('values:\n  - "a" # why a\n  - "b"\n  - "c" # why c\n  - "e"\n');
  d.setList(['values'], ['a', 'c', 'e', 'd']);
  assert.equal(d.text, 'values:\n  - "a" # why a\n  - "c" # why c\n  - "e"\n  - "d"\n');
  d.setList(['values'], ['c', 'a']);
  assert.deepEqual(d.get(['values']), ['c', 'a']);
  d.setList(['values'], []);
  assert.deepEqual(d.get(['values']), []);
});

test('mistakes are found with their line', () => {
  const d = doc('name: "Rook\nvalues: []\n');
  assert.match(d.syntax().message, /quote/);
  const before = d.text;
  d.set(['name'], 'x');
  assert.equal(d.text, before); // a form must not write over a file it cannot read
  assert.equal(doc('name: A\nname: B\n').syntax().line, 2);
  assert.equal(doc('just words').syntax().line, 1);
  const good = doc(ROOK);
  assert.equal(good.lineOf(['personality', 'core_traits', 'warmth']), ROOK.split('\n').findIndex((l) => l.includes('warmth:')) + 1);
  assert.equal(good.lineOf(['values', 2]), ROOK.split('\n').findIndex((l) => l.includes('earned loyalty demonstrated')) + 1);
});

test('the code editor knows where it is in the file', () => {
  const lines = ROOK.split('\n'), at = (text) => lines.findIndex((l) => l.includes(text));
  assert.deepEqual(pathAt(lines, at('warmth: 0.34')), ['personality', 'core_traits']);
  assert.deepEqual(pathAt(lines, at('drives:')), []);
  assert.ok(keyAt(CHARACTER, ['cognition', 'by_brain', 'local', 'temperature']).about);
  assert.ok(keysAt(BODY, ['look']).color);
  assert.equal(keysAt(CHARACTER, ['nope']), null);
});

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { VoiceStore, describeVoice } from '../packages/gateway/dist/voices.js';

async function cartesia(t) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ url: req.url, version: req.headers['cartesia-version'], body: body && JSON.parse(body) });
    if (req.headers.authorization !== 'Bearer sk_car_good') { res.writeHead(401); return res.end('{}'); }
    if (req.url.startsWith('/tts/bytes')) { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); return res.end('sound'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'abc', name: 'Skylar', gender: 'feminine', tagline: 'Friendly guide', status: 'active', accents: [{ locale: 'en-US', is_native: true }] }], has_more: true, next_page: 'abc' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const shells = join(await mkdtemp(join(tmpdir(), 'voices-')), 'shells');
  await mkdir(shells);
  return { calls, shells, options: { baseUrl: `http://127.0.0.1:${server.address().port}` } };
}

test('a Cartesia key is checked before it is kept, and never handed back', async (t) => {
  const { shells, options } = await cartesia(t);
  const store = new VoiceStore(shells, options);
  await assert.rejects(() => store.setKey('wrong'), /did not accept/);
  assert.equal(store.status().cartesia.configured, false);
  await store.setKey(' sk_car_good ');
  assert.ok(!JSON.stringify(store.status()).includes('sk_car_good'));
  assert.equal(new VoiceStore(shells, options).key, 'sk_car_good', 'kept across restarts');
  assert.match(await readFile(join(shells, '..', '.runtime', 'voices.json'), 'utf8'), /sk_car_good/);
});

test('voices can be searched, picked per agent and spoken with', async (t) => {
  const { calls, shells, options } = await cartesia(t);
  const store = new VoiceStore(shells, options);
  const own = { provider: 'edge', voice: 'en-US-GuyNeural' };
  await assert.rejects(() => store.choose('rook', { provider: 'cartesia', voice: 'abc' }), /API key/);
  await store.setKey('sk_car_good');
  const page = await store.search('cartesia', { q: 'friendly guide' });
  assert.deepEqual(page, { voices: [{ id: 'abc', name: 'Skylar', detail: 'Female · en-US · Friendly guide', language: 'en-US' }], next: 'abc' });
  assert.match(calls.at(-1).url, /q=friendly\+guide/);

  await store.choose('rook', { provider: 'cartesia', voice: 'abc', name: 'Skylar', language: 'en-US' });
  assert.equal(describeVoice(store.profileFor('rook', own)).name, 'Skylar');
  assert.equal(store.profileFor('someone-else', own), own);
  const { audioBase64 } = await store.engine(store.profileFor('rook', own)).synthesize('Hello there');
  assert.equal(Buffer.from(audioBase64, 'base64').toString(), 'sound');
  const sent = calls.at(-1);
  assert.equal(sent.version, '2026-08-14');
  assert.deepEqual(sent.body.voice, { id: 'abc' });
  assert.equal(sent.body.transcript, 'Hello there');

  await store.removeKey();
  assert.equal(store.profileFor('rook', own), own, 'without a key the agent goes back to its own voice');
});

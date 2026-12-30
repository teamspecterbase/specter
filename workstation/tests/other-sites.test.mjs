import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { WorkstationServer } from '../packages/gateway/dist/server.js';

for (const surfaceToken of ['', 'a-long-enough-secret']) test(`another website gets nothing from the app (${surfaceToken ? 'with' : 'without'} headset access)`, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ws-sites-'));
  await cp(fileURLToPath(new URL('../shells/rook/shell.yaml', import.meta.url)), join(root, 'shells/rook/shell.yaml'), { recursive: true });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = new WorkstationServer({ port, host: '127.0.0.1', shellsDir: join(root, 'shells'), https: false, surfaceToken, manageMotion: false, staticDir: fileURLToPath(new URL('../packages/surface-webxr/dist', import.meta.url)) });
  await server.start();
  t.after(async () => { await server.stop(); await rm(root, { recursive: true, force: true }); });
  const ask = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { host: `localhost:${port}`, ...headers }, agent: false }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => done({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', fail); r.end(body);
  });
  const evil = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' };
  const routes = [
    ['GET', '/api/shells/rook/chats'], ['POST', '/api/shells/rook/chats'], ['DELETE', '/api/shells/rook/chats/abc'], ['POST', '/api/shells/rook/message'],
    ['GET', '/api/shells/rook'], ['GET', '/api/info'], ['GET', '/api/brain'], ['PUT', '/api/brain'], ['GET', '/api/agent/settings'], ['PUT', '/api/agent/settings'],
    ['POST', '/api/transcribe'], ['GET', '/api/voices/preview'], ['OPTIONS', '/api/shells/rook/message'], ['GET', '/api/openapi.json'],
  ];
  for (const [method, path] of routes) {
    for (const headers of [evil, { origin: 'null' }, { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }]) {
      const a = await ask(path, { method, headers: { ...headers, 'content-type': 'text/plain' }, body: method === 'GET' ? undefined : '{"text":"hi"}' });
      assert.equal(a.status, 403, `${method} ${path} ${JSON.stringify(headers)}`);
      assert.equal(a.headers['access-control-allow-origin'], undefined);
    }
  }
  // Written another way, it is the same address.
  for (const path of ['//api/info', '/%61pi/info', '/x/../api/info']) assert.ok(!(await ask(path, { headers: { 'sec-fetch-site': 'cross-site' } })).text.includes('networkUrls'), path);
  // A website that makes its own name point at this computer looks like the same origin to the browser.
  const renamed = { host: `evil.example:${port}`, origin: `http://evil.example:${port}`, 'sec-fetch-site': 'same-origin' };
  for (const path of ['/', '/api/info', '/api/shells/rook/chats']) assert.ok([401, 403].includes((await ask(path, { headers: renamed })).status), path);
  const code = await new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?shell=rook`, { headers: renamed });
    ws.on('close', (c) => done(c)); ws.on('error', () => done('refused')); ws.on('message', () => { done('talked'); ws.terminate(); });
  });
  assert.ok(code === 4401 || code === 'refused', String(code));

  // The app itself, a link to it, and programs on this computer go on as before.
  const own = { origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin' };
  assert.equal((await ask('/api/shells/rook/chats', { headers: own })).status, 200);
  assert.equal((await ask('/api/info')).status, 200);
  assert.equal((await ask('/api/info', { headers: { 'sec-fetch-site': 'none' } })).status, 200);
  const page = await ask('/', { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'/);
});

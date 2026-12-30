import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { LASTS, Pairing, TRIES } from '../packages/gateway/dist/pairing.js';
import { WorkstationServer } from '../packages/gateway/dist/server.js';

const here = dirname(fileURLToPath(import.meta.url));
const other = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

test('a code lets one device in, once', () => {
  const p = new Pairing();
  assert.equal(p.enter('123456'), 'expired');
  const { code, seconds } = p.shown();
  assert.match(code, /^\d{6}$/);
  assert.ok(seconds > 500);
  assert.equal(p.shown().code, code);
  p.ask(true);
  assert.deepEqual(p.waiting, { headset: true });
  assert.equal(p.enter(`${code.slice(0, 3)} ${code.slice(3)}`), 'in');
  assert.equal(p.waiting, null);
  assert.equal(p.enter(code), 'expired');
});

test('a code runs out, and a new one shows before it does', () => {
  let now = 1000;
  const p = new Pairing(() => now), { code } = p.shown();
  now += LASTS - 30_000;
  assert.equal(p.enter(code), 'in', 'still good');
  const next = p.shown().code;
  now += LASTS;
  assert.equal(p.enter(next), 'expired');
});

test('guessing stops after five, also across codes, until the computer asks for a new one', () => {
  let now = 1000;
  const p = new Pairing(() => now);
  for (let i = 1; i < TRIES; i++) { assert.equal(p.enter(other(p.shown().code)), 'wrong'); now += LASTS; }
  assert.equal(p.enter(other(p.shown().code)), 'closed');
  assert.equal(p.shown().code, null);
  p.renew();
  assert.equal(p.enter(p.shown().code), 'in');
});

const lan = Object.values(networkInterfaces()).flat().find((n) => n.family === 'IPv4' && !n.internal)?.address;

test('a device on the network is asked for the code and then stays in', { skip: !lan && 'no network here' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ws-pair-'));
  await cp(join(here, '../shells/rook/shell.yaml'), join(root, 'shells/rook/shell.yaml'), { recursive: true });
  const port = 20000 + Math.floor(Math.random() * 20000), door = port + 1;
  const server = new WorkstationServer({ port, host: '127.0.0.1', shellsDir: join(root, 'shells'), https: false, headsetPort: door, surfaceToken: 'a-long-enough-secret', staticDir: join(here, '../packages/surface-webxr/dist') });
  t.after(async () => { await server.stop(); await rm(root, { recursive: true, force: true }); });
  await server.start();
  if (!server.headsetServer) return t.skip('no OpenSSL here');
  const ask = (send, host, at, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
    const r = send({ host, port: at, path, method, headers, rejectUnauthorized: false, agent: false }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => done({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', fail); r.end(body);
  });
  const quest = (path, o = {}) => ask(https, lan, door, path, { ...o, headers: { accept: 'text/html', 'user-agent': 'OculusBrowser/40 Quest 3', ...o.headers } });
  const desk = (path, o) => ask(http, '127.0.0.1', port, path, o);
  const enter = (code, headers = {}) => quest('/api/pair/enter', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ code }) });

  // Typed without https://
  const plain = await ask(http, lan, door, '/');
  assert.equal(plain.status, 307);
  assert.equal(plain.headers.location, `https://${lan}:${door}/`);

  const page = await quest('/');
  assert.equal(page.status, 401);
  assert.match(page.text, /Enter the code/);
  assert.equal(page.headers['set-cookie'], undefined);
  assert.equal((await quest('/api/shells')).status, 401);

  // The code is for the computer alone.
  assert.equal((await quest('/api/pair')).status, 403);
  assert.equal((await desk('/api/pair', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await desk('/api/pair', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await desk('/api/pair', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const shown = await desk('/api/pair'), info = JSON.parse(shown.text);
  assert.equal(shown.headers['access-control-allow-origin'], undefined);
  assert.deepEqual(info.waiting, { headset: true });
  assert.ok(info.addresses.includes(`https://${lan}:${door}`));
  assert.ok(!(await desk('/api/info')).text.includes('secret'), 'the secret stays out of the address');

  assert.match(JSON.parse((await enter(other(info.code))).text).problem, /4 tries left/);
  assert.equal((await enter(info.code, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await quest('/api/pair/enter', { method: 'POST', body: `{"code":"${'1'.repeat(5000)}"}` }).catch(() => ({ status: 400 }))).status, 400);
  const good = await enter(info.code);
  assert.equal(good.status, 200);
  const cookie = good.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
  assert.equal((await quest('/', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await quest('/')).status, 401, 'another device needs its own');
  assert.equal((await enter(info.code)).status, 403, 'a code works once');

  // The old kind of link still works.
  assert.equal((await quest('/?access=a-long-enough-secret')).status, 303);
});

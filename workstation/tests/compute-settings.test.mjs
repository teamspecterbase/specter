import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { brainFromEntityEnv, normalizeBrainConfig, publicBrainConfig, runtimeBrainConfig } from '../packages/gateway/dist/brain-config.js';
import { localModelStatus, ollamaBaseUrl, parseGpuQuery, unloadLocalModel } from '../packages/gateway/dist/local-runtime.js';
import { explainArdyFailure, MotionServiceManager } from '../packages/gateway/dist/motion-service.js';

const claude = { mode: 'frontier', provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'claude-key' };
const openai = { mode: 'frontier', provider: 'openai', model: 'gpt-6-luna', apiKey: 'openai-key' };

test('Claude connects with only its key, and picks a memory route by itself', () => {
  assert.equal(normalizeBrainConfig(claude).embeddingMode, 'none');
  assert.equal(normalizeBrainConfig(claude, null, { localEmbedding: true }).embeddingMode, 'local');

  const linked = normalizeBrainConfig(claude, normalizeBrainConfig(openai));
  assert.equal(linked.embeddingMode, 'linked');
  assert.deepEqual(runtimeBrainConfig(linked).embeddingLink, {
    provider: 'openai', apiKey: 'openai-key', baseUrl: '', model: 'text-embedding-3-small',
  });
  assert.doesNotMatch(JSON.stringify(publicBrainConfig(linked)), /claude-key|openai-key/);
});

test('a brain set up in .env is shown, and can be left and returned to', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brain-env-'));
  const shells = join(root, 'workstation', 'shells');
  await mkdir(shells, { recursive: true });
  assert.equal(brainFromEntityEnv(shells), null);

  await writeFile(join(root, '.env'), 'SPECTER_INFERENCE_PROVIDER=local\r\n');
  assert.equal(brainFromEntityEnv(shells).mode, 'local');

  await writeFile(join(root, '.env'), 'SPECTER_INFERENCE_PROVIDER=openai\nSPECTER_INFERENCE_MODEL=gpt-6-luna\nOPENAI_API_KEY="openai-key"\n');
  const fromEnv = brainFromEntityEnv(shells);
  assert.equal(runtimeBrainConfig(fromEnv), null, 'the entity already runs it');
  const local = normalizeBrainConfig({ mode: 'local' }, fromEnv);
  assert.equal(normalizeBrainConfig({ mode: 'frontier', provider: 'openai', model: 'gpt-6-luna' }, local).apiKey, 'openai-key');
});

test('unload asks Ollama to drop just the named model', async () => {
  const loaded = new Set(['gemma4:26b', 'nomic-embed-text:latest']);
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/api/generate') { asked.push(JSON.parse(body)); loaded.delete(JSON.parse(body).model); }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ models: [...loaded].map((name) => ({ name, size: 10, size_vram: 10 })) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.WORKSTATION_OLLAMA_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await unloadLocalModel('gemma4:26b'), ['gemma4:26b']);
    assert.deepEqual(asked, [{ model: 'gemma4:26b', keep_alive: 0 }]);
    const now = await localModelStatus();
    assert.deepEqual(now.loaded.map((m) => [m.name, m.embedder]), [['nomic-embed-text:latest', true]]);
  } finally {
    server.close();
    delete process.env.WORKSTATION_OLLAMA_URL;
  }
});

test('reads Ollama addresses and nvidia-smi output', () => {
  assert.equal(ollamaBaseUrl({ OLLAMA_HOST: '0.0.0.0' }), 'http://127.0.0.1:11434');
  assert.equal(ollamaBaseUrl({}), 'http://127.0.0.1:11434');
  assert.deepEqual(parseGpuQuery('Tiny, 1, 2048, 0\r\nNVIDIA GeForce RTX 5090, 18200, 32607, 40\r\n'), { name: 'NVIDIA GeForce RTX 5090', usedMb: 18200, totalMb: 32607, load: 40 });
  assert.equal(parseGpuQuery(''), null);
});

test('ARDY waits for a local brain, loads for an API brain, and explains failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'motion-'));
  await mkdir(join(root, 'motion', 'specter_motion'), { recursive: true });
  const shellsDir = join(root, 'workstation', 'shells');
  await mkdir(shellsDir, { recursive: true });
  let mode = 'local';
  const urls = [];
  const manager = new MotionServiceManager({ shellsDir, proxy: { setUrl: (u) => urls.push(u) }, brainMode: () => mode });
  manager.managed = true;
  manager.findArdy = async () => true;
  await manager.startArdy();
  assert.equal(manager.status().ardy.state, 'paused');
  manager.launch = () => assert.fail('nothing may load while the local brain has the GPU');
  assert.equal(manager.status().active, 'builtin');

  manager.findArdy = async () => false;
  mode = 'frontier';
  manager.brainChanged();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(manager.status().ardy.state, 'missing');

  await manager.setChoice('builtin');
  assert.match(await readFile(join(root, 'workstation', '.runtime', 'motion.json'), 'utf8'), /builtin/);
  assert.match(explainArdyFailure('x\ntorch.cuda.OutOfMemoryError: CUDA out of memory'), /Unload the local model/);
  assert.match(explainArdyFailure('Cannot access gated repo for url'), /Llama 3 access/);
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build, redact, secretsIn } from '../../scripts/report.mjs';

test('a report has the logs and settings, and none of the secrets', () => {
  const root = mkdtempSync(join(tmpdir(), 'report-'));
  mkdirSync(join(root, '.runtime', 'logs'), { recursive: true });
  mkdirSync(join(root, 'workstation', '.runtime'), { recursive: true });
  writeFileSync(join(root, '.env'), 'OPENAI_API_KEY="odd-shaped key"\nSPECTER_BRIDGE_TOKEN=tok-123456\nSPECTER_ENTITY=nobody-here\n');
  writeFileSync(join(root, 'workstation', '.runtime', 'brain.json'), JSON.stringify({
    mode: 'frontier', provider: 'custom', model: 'm-1', apiKey: 'plainsecretvalue', frontierProfiles: { openai: { apiKey: 'anothersecretone' } },
  }));
  writeFileSync(join(root, '.runtime', 'logs', 'entity.log'),
    'started\nsent odd-shaped key and tok-123456\nplainsecretvalue anothersecretone\nAuthorization: Bearer abcdefghijkl\nopen https://10.0.0.2:3001/?access=zzz999\nmail me@example.com\n');
  const text = build(root, { version: '1.2.3', channel: 'stable' });
  for (const secret of ['odd-shaped key', 'tok-123456', 'plainsecretvalue', 'anothersecretone', 'abcdefghijkl', 'zzz999', 'me@example.com']) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.match(text, /Version {3}1\.2\.3/);
  assert.match(text, /frontier \/ custom \/ m-1/);
  assert.match(text, /OPENAI_API_KEY=\[set\]/);
  assert.match(text, /started/);
});

test('things that look like keys go too, and so does the name of the account', () => {
  // Put together here, so that scanners looking for real keys have nothing to find.
  const key = (start) => start + 'a1B2c3D4'.repeat(4), bot = `123456789:${'AbC_'.repeat(9)}`;
  const hidden = redact(`${key('sk-ant-')} ${key('hf_')} ${bot} C:\\Users\\Jane\\x by jane, https://u:pw12345@host/x`,
    { home: 'C:\\Users\\Jane', user: 'jane' });
  assert.equal(hidden, '[removed] [removed] [removed] ~\\x by [me], https://u:[removed]@host/x');
  assert.equal(redact('the ghost skipped a task: sk-short'), 'the ghost skipped a task: sk-short');
  assert.deepEqual([...secretsIn({ a: { apiKey: '123456' }, name: 'abcdefgh' })], ['123456']);
});

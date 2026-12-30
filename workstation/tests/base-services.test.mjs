import assert from 'node:assert/strict';
import test from 'node:test';
import { walletLink } from '../packages/surface-webxr/src/base-services.ts';

test("only the wallet's own pages open as the wallet", () => {
  for (const good of ['https://wallet-mcp.coinbase.com/approve/1', 'https://mcp.base.org/authorize?x=1', 'https://coinbase.com/']) assert.equal(walletLink(good), good);
  for (const bad of ['http://coinbase.com/', 'https://coinbase.com.evil.example/', 'https://notbase.org/', 'https://a@coinbase.com/', 'https://coinbase.com:444/', 'javascript:alert(1)', '', null, undefined]) assert.equal(walletLink(bad), '');
});

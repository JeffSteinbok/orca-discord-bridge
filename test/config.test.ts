/** Configuration upgrade tests with a fixture from before the macOS Keychain reader migration. */
import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';

test('legacy example config defaults to the macOS account and preserves the signing pin', () => {
  const previous = process.env.ORCA_DISCORD_CONFIG;
  process.env.ORCA_DISCORD_CONFIG = fileURLToPath(new URL('./legacy-config.json', import.meta.url));
  try {
    const config = loadConfig();
    assert.equal(config.keychainAccount, userInfo().username);
    assert.equal(config.signingKeyItem, 'Orca Discord bridge signing key');
    assert.equal(config.publicKeyPath, '/Users/you/.orca/discord-bridge/public.pem');
    assert.equal(config.audit, true);
  } finally {
    if (previous === undefined) delete process.env.ORCA_DISCORD_CONFIG;
    else process.env.ORCA_DISCORD_CONFIG = previous;
  }
});

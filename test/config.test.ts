/** Configuration upgrade tests with a fixture from before the macOS Keychain reader migration. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';

test('legacy example config defaults to the macOS account and preserves the signing pin', () => {
  const previous = process.env.ORCA_DISCORD_CONFIG;
  process.env.ORCA_DISCORD_CONFIG = fileURLToPath(new URL('./legacy-config.json', import.meta.url));
  try {
    const config = loadConfig();
    for (const [source, item] of [
      [config.tokenSource, 'Orca Discord bridge token'],
      [config.signingKeySource, 'Orca Discord bridge signing key'],
    ]) {
      assert.deepEqual(source, { type: 'command', argv: [
        '/usr/bin/security', 'find-generic-password', '-w', '-a', userInfo().username,
        '-s', item, join(homedir(), 'Library', 'Keychains', 'login.keychain-db'),
      ] });
    }
    assert.equal(config.publicKeyPath, '/Users/you/.orca/discord-bridge/public.pem');
    assert.equal(config.audit, true);
    assert.equal(config.cardLifetimeHours, 0.5);
    assert.equal(config.receiptRetentionDays, 90);
    assert.equal(config.delivery, 'channel');
    assert.equal(config.requireMention, true);
    assert.equal(config.ackEmoji, '👀');
    assert.equal(config.typingTimeoutSeconds, 180);
  } finally {
    if (previous === undefined) delete process.env.ORCA_DISCORD_CONFIG;
    else process.env.ORCA_DISCORD_CONFIG = previous;
  }
});

test('explicit sources override legacy settings independently', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  const previous = process.env.ORCA_DISCORD_CONFIG;
  process.env.ORCA_DISCORD_CONFIG = path;
  t.after(() => {
    if (previous === undefined) delete process.env.ORCA_DISCORD_CONFIG;
    else process.env.ORCA_DISCORD_CONFIG = previous;
  });

  const legacy = JSON.parse(readFileSync(new URL('./legacy-config.json', import.meta.url), 'utf8'));
  const settings = {
    ...legacy,
    keychainAccount: 'bridge-account',
    tokenSource: { type: 'env', name: 'ORCA_DISCORD_TOKEN' },
  };
  writeFileSync(path, JSON.stringify(settings));
  const config = loadConfig();
  assert.deepEqual(config.tokenSource, settings.tokenSource);
  assert.equal(config.signingKeySource.type, 'command');
  assert.equal(config.signingKeySource.argv[4], 'bridge-account');

  writeFileSync(path, JSON.stringify({ ...settings, signingKeySource: { type: 'file', path: 'relative' } }));
  assert.throws(() => loadConfig(), /Invalid signingKeySource/);

  const example = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  writeFileSync(path, JSON.stringify(example));
  assert.deepEqual(loadConfig().signingKeySource, example.signingKeySource);

  const socketLimit = process.platform === 'darwin' ? 103 : 107;
  const socketPath = '/' + 'x'.repeat(socketLimit - 3) + 'é';
  writeFileSync(path, JSON.stringify({ ...example, socketPath }));
  assert.equal(loadConfig().socketPath, socketPath);
  writeFileSync(path, JSON.stringify({ ...example, socketPath: socketPath + 'x' }));
  assert.throws(loadConfig, /Invalid bridge config/);

  writeFileSync(path, JSON.stringify({ ...example, receiptRetentionDays: 30 }));
  assert.equal(loadConfig().receiptRetentionDays, 30);
  for (const receiptRetentionDays of [0, -1, 1.5, '90', null]) {
    writeFileSync(path, JSON.stringify({ ...example, receiptRetentionDays }));
    assert.throws(loadConfig, /Invalid receiptRetentionDays/);
  }

  for (const cardLifetimeHours of [2.5, 336]) {
    writeFileSync(path, JSON.stringify({ ...example, cardLifetimeHours }));
    assert.equal(loadConfig().cardLifetimeHours, cardLifetimeHours);
  }
  for (const cardLifetimeHours of [0, -1, 336.01, '2', null]) {
    writeFileSync(path, JSON.stringify({ ...example, cardLifetimeHours }));
    assert.throws(loadConfig, /Invalid cardLifetimeHours: expected a number greater than 0 and at most 336/);
  }

  const inbound = { requireMention: false, ackEmoji: '📬', typingTimeoutSeconds: 42 };
  writeFileSync(path, JSON.stringify({ ...example, ...inbound }));
  for (const key of ['requireMention', 'ackEmoji', 'typingTimeoutSeconds'] as const) {
    assert.equal(loadConfig()[key], inbound[key]);
  }
  for (const [field, value] of [
    ['requireMention', 'false'], ['ackEmoji', ' '], ['typingTimeoutSeconds', 0],
    ['typingTimeoutSeconds', 1.5], ['typingTimeoutSeconds', 2_147_484],
  ] as const) {
    writeFileSync(path, JSON.stringify({ ...example, [field]: value }));
    assert.throws(loadConfig, new RegExp(`Invalid ${field}`));
  }

  const { channelId, ...withoutChannel } = example;
  writeFileSync(path, JSON.stringify({ ...withoutChannel, delivery: 'dm' }));
  assert.equal(loadConfig().delivery, 'dm');
  writeFileSync(path, JSON.stringify({ ...withoutChannel, delivery: 'channel' }));
  assert.throws(loadConfig, /Invalid bridge config/);
  writeFileSync(path, JSON.stringify({ ...example, delivery: null }));
  assert.throws(loadConfig, /Invalid bridge config/);
});

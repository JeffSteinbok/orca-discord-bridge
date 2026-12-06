import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MessageFlags, type InteractionEditReplyOptions, type MessageEditOptions } from 'discord.js';
import { approvalPrefix, buttons, deliverVerificationFeedback, handleApproval } from '../src/approval-feedback.ts';
import { askHash, openStore, requestId, type Card } from '../src/core.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'approval-'));
  const db = openStore(':memory:');
  const verifier = openStore(join(dir, 'verified.sqlite'));
  t.after(() => {
    db.close();
    verifier.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const policy = {
    ownerId: '100000000000000001', channelId: '100000000000000002',
    delivery: 'channel' as const, audit: false, botAddress: 'bot:example',
  };
  const botId = '100000000000000003';
  const card: Card = {
    request: requestId(), item: '42', server: '00000000-0000-4000-8000-000000000001',
    askEventId: 'e2580', askHash: askHash('Restart?'), title: 'Restart?', description: 'Approval request',
    channel: '100000000000000004', parentChannel: policy.channelId, message: '100000000000000005',
    app: botId, guild: '100000000000000006', otherUrl: 'https://example.com/', audit: false,
    expires: Date.now() + 60_000,
  };
  const key = generateKeyPairSync('ed25519');
  const actions: (string | MessageEditOptions | InteractionEditReplyOptions)[] = [];
  const editing = new Set<string>();
  const insert = () => db.prepare('INSERT OR REPLACE INTO cards (request, card) VALUES (?, ?)')
    .run(card.request, JSON.stringify(card));
  insert();
  const tap = (choice = 'hold', user = policy.ownerId, current = () => card) => {
    const interaction = {
      id: '100000000000000007', user: { id: user }, applicationId: botId, guildId: card.guild,
      channelId: card.channel, customId: approvalPrefix + card.request + ':' + choice,
      deferReply: async ({ flags }: { flags: number }) => {
        assert.equal(flags, MessageFlags.Ephemeral);
        actions.push('acknowledged');
      },
      editReply: async (options: InteractionEditReplyOptions) => { actions.push(options); },
      message: {
        id: card.message, author: { id: botId }, embeds: [{ title: card.title, description: card.description }],
        components: buttons(card.request, card.otherUrl, card.options).map(row => ({
          ...row.toJSON(), components: row.toJSON().components.map(component => ({
            ...component, customId: 'custom_id' in component ? component.custom_id : null,
            url: 'url' in component ? component.url : null,
          })),
        })),
        edit: async (options: MessageEditOptions) => { actions.push(options); },
      },
    };
    return handleApproval(interaction as unknown as Parameters<typeof handleApproval>[0], {
      db, policy, key: key.privateKey, botId, currentAsk: current, editing,
    });
  };

  function verify(askEventId = card.askEventId) {
    const cli = new URL('../src/cli.ts', import.meta.url);
    const publicKeyPath = join(dir, 'public.pem');
    const orcaPath = join(dir, 'orca');
    const configPath = join(dir, 'config.json');
    const path = join(dir, 'receipt.json');
    const secret = { type: 'env', name: 'UNUSED_IN_VERIFY' };
    writeFileSync(publicKeyPath, key.publicKey.export({ type: 'spki', format: 'pem' }));
    const response = { ok: true, _meta: { runtimeId: card.server }, result: {
      item: { number: 42, status: 'needs_you', question: { eventId: askEventId, text: 'Restart?' } },
    } };
    writeFileSync(orcaPath, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(response)}\nEOF\n`, { mode: 0o700 });
    writeFileSync(configPath, JSON.stringify({
      ...policy, publicKeyPath, orcaPath, socketPath: join(dir, 'bridge.sock'),
      tokenSource: secret, signingKeySource: secret,
    }));
    writeFileSync(path, String(db.prepare('SELECT receipt FROM cards').get()?.receipt));
    return spawnSync(process.execPath, [fileURLToPath(cli), 'verify', path], {
      env: { ...process.env, ORCA_DISCORD_CONFIG: configPath }, encoding: 'utf8',
    });
  }
  return { tap, actions, verify, db, verifier, editing, botId, card, insert };
}

test('an owner tap is acknowledged privately, edits the card once and rejects a double tap', async t => {
  const f = fixture(t);
  await Promise.all([f.tap(), f.tap()]);
  assert.deepEqual(f.actions.slice(0, 2), ['acknowledged', 'acknowledged']);
  const messages = f.actions.filter(action => typeof action !== 'string');
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[0].components, []);
  assert.match(String(messages[0].content), /⏸ Hold recorded by <@100000000000000001> at <t:\d+:f>\nWaiting for verification/);
  assert.match(String(messages[1].content), /Hold recorded/);
  assert.match(String(messages[2].content), /already been recorded/);
  assert.ok(f.db.prepare('SELECT receipt FROM cards').get()?.receipt);
});

test('invalid taps receive a private explanation and never edit the card or sign a receipt', async t => {
  const f = fixture(t);
  await f.tap('approve', '100000000000000008');
  await f.tap('approve', undefined, () => ({ ...f.card, askEventId: 'e2581' }));
  f.card.expires = Date.now();
  f.insert();
  await f.tap();
  assert.deepEqual(f.actions.filter(action => typeof action === 'string'), Array(3).fill('acknowledged'));
  const replies = f.actions.filter(action => typeof action !== 'string');
  assert.equal(replies.length, 3);
  assert.match(String(replies[0].content), /Only the configured owner/);
  assert.match(String(replies[1].content), /ask has changed/);
  assert.match(String(replies[2].content), /has expired/);
  assert.equal(f.db.prepare('SELECT receipt FROM cards').get()?.receipt, null);
});

test('CLI verification edits the original thread card and a replay leaves confirmation intact', async t => {
  const f = fixture(t);
  f.card.options = ['Restart nightly', 'Decide tomorrow'];
  f.insert();
  await f.tap('0');
  const first = f.verify('e2581');
  assert.equal(first.status, 1);
  assert.match(first.stderr, /current pending Orca ask/);

  const updates: string[] = [];
  const deliver = () => deliverVerificationFeedback(f.verifier, f.editing, f.botId, async (channel, message, feedback) => {
    assert.equal(channel, f.card.channel);
    assert.equal(message, f.card.message);
    assert.deepEqual(feedback.components, []);
    updates.push(feedback.content);
  });
  await deliver();
  assert.match(updates[0], /Rejected: Receipt does not match the current pending Orca ask/);

  const verified = f.verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).optionLabel, 'Restart nightly');
  await deliver();
  assert.match(updates[1], /Restart nightly recorded.*\nVerified by bot:example\./);
  const replay = f.verify();
  assert.equal(replay.status, 1);
  assert.match(replay.stderr, /already used/);
  await deliver();
  assert.equal(updates.length, 2);
});

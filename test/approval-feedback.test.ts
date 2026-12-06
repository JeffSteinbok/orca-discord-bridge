import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MessageFlags, type InteractionEditReplyOptions, type MessageEditOptions } from 'discord.js';
import { approvalPrefix, buttons, deliverVerificationFeedback, handleApproval, recoverVerificationFeedback } from '../src/approval-feedback.ts';
import { askHash, openStore, requestId, type Card } from '../src/core.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'approval-'));
  const cardsPath = join(dir, 'cards.sqlite');
  const db = openStore(cardsPath);
  const verifier = openStore(join(dir, 'verified.sqlite'));
  verifier.prepare('ATTACH DATABASE ? AS bridge').run(cardsPath);
  t.after(() => {
    db.close();
    verifier.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const policy = {
    ownerId: '100000000000000001', channelId: '100000000000000002',
    delivery: 'channel' as const, cardLifetimeHours: 0.5, audit: false, botAddress: 'bot:example',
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
  const tap = (choice = 'hold', user = policy.ownerId, current = async () => card) => {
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

  function verify(askEventId = card.askEventId, transform = (receipt: string) => receipt) {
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
    writeFileSync(path, transform(String(db.prepare('SELECT receipt FROM cards').get()?.receipt)));
    return spawnSync(process.execPath, [fileURLToPath(cli), 'verify', path], {
      env: { ...process.env, ORCA_DISCORD_CONFIG: configPath }, encoding: 'utf8',
    });
  }
  return { tap, actions, verify, db, verifier, editing, botId, card, insert };
}

test('an owner tap is acknowledged privately, edits the card once and rejects a double tap', async t => {
  const f = fixture(t);
  const lookup = Promise.withResolvers<Card>();
  const first = f.tap('hold', undefined, () => lookup.promise);
  await Promise.resolve();
  const second = f.tap('hold', undefined, () => lookup.promise);
  assert.deepEqual(f.actions.slice(), ['acknowledged', 'acknowledged']);
  lookup.resolve(f.card);
  await Promise.all([first, second]);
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
  await f.tap('approve', undefined, async () => ({ ...f.card, askEventId: 'e2581' }));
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

test('a failed outbox insert leaves CLI verification intact and the bridge recovers the committed receipt', async t => {
  const f = fixture(t);
  await f.tap();
  f.verifier.exec(`
    CREATE TRIGGER fail_queue BEFORE INSERT ON verification_feedback
    BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END;
  `);
  const stale = f.verify('e2581');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /current pending Orca ask/);
  assert.doesNotMatch(stale.stderr, /outbox unavailable/);
  const verified = f.verify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).choice, 'hold');
  assert.match(verified.stderr, /Could not queue Discord verification feedback/);
  assert.equal(f.verifier.prepare('SELECT request FROM consumed').get()?.request, f.card.request);
  assert.equal(f.verifier.prepare('SELECT request FROM verification_feedback').get(), undefined);
  assert.match(f.verify().stderr, /already used/);

  f.verifier.exec('DROP TRIGGER fail_queue');
  recoverVerificationFeedback(f.verifier, 'bot:example', false);
  const delivered: string[] = [];
  await deliverVerificationFeedback(f.verifier, f.editing, f.botId, async (_channel, _message, feedback) => {
    delivered.push(feedback.content);
  });
  assert.match(delivered[0], /Verified by bot:example/);
});

test('verification feedback retries a failed Discord edit and stops after delivery', async t => {
  const f = fixture(t);
  await f.tap();
  assert.equal(f.verify().status, 0);
  const attempts: string[] = [];
  const deliver = () => deliverVerificationFeedback(f.verifier, f.editing, f.botId, async (_channel, _message, feedback) => {
    attempts.push(feedback.content);
    if (attempts.length === 1) throw new Error('Discord unavailable');
  });
  await deliver();
  assert.equal(f.verifier.prepare('SELECT delivered FROM verification_feedback').get()?.delivered, 0);
  await deliver();
  await deliver();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.match(attempts[1], /Verified by bot:example/);
  assert.equal(f.verifier.prepare('SELECT delivered FROM verification_feedback').get()?.delivered, 1);
});

test('the feedback-enabled CLI rejects a tampered receipt without queuing a Discord update', async t => {
  const f = fixture(t);
  await f.tap();
  const result = f.verify(undefined, receipt => {
    const envelope = JSON.parse(receipt);
    const payload = JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8'));
    payload.choice = 'approve';
    envelope.payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return JSON.stringify(envelope);
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Invalid signature/);
  assert.equal(f.verifier.prepare('SELECT request FROM consumed').get(), undefined);
  recoverVerificationFeedback(f.verifier, 'bot:example', false);
  await deliverVerificationFeedback(f.verifier, f.editing, f.botId, async () => {
    assert.fail('A tampered receipt must not update Discord');
  });
  assert.equal(f.verifier.prepare('SELECT request FROM verification_feedback').get(), undefined);
});

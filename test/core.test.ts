/** Unit tests for card binding and receipt verification with in-memory state and ephemeral signing keys. */
import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dayMs, pruneExpiredState } from '../src/retention.ts';
import { askHash, lifetimeMs, openStore, recordClick, requestId, verifyReceipt, type Card, type Click } from '../src/core.ts';

function fixture(thread?: string, options?: string[], dm?: string, cardLifetimeHours = 0.5) {
  const db = openStore(':memory:');
  const verifier = openStore(':memory:');
  const key = generateKeyPairSync('ed25519');
  const policy = { cardLifetimeHours, ownerId: '100000000000000001', channelId: '100000000000000002', delivery: dm ? 'dm' as const : 'channel' as const };
  const time = Date.now();
  const card: Card = {
    ...(thread ? { channel: thread, parentChannel: policy.channelId } : {}),
    ...(dm ? { channel: dm } : {}),
    options, request: requestId(), item: '42', server: '00000000-0000-4000-8000-000000000001', askEventId: 'e2580', askHash: askHash('Restart?'), title: 'Restart?',
    description: 'Approval request', otherUrl: 'https://example.com/items/42',
    expires: time + lifetimeMs(cardLifetimeHours), audit: true, app: '100000000000000003',
    guild: dm ? null : '100000000000000004', message: '100000000000000005',
  };
  db.prepare('INSERT INTO cards (request, card) VALUES (?, ?)').run(card.request, JSON.stringify(card));
  const click: Click = {
    ...card, choice: 'hold', user: policy.ownerId, channel: dm ?? thread ?? policy.channelId,
    interaction: '100000000000000006',
  };
  const record = (overrides = {}, now = time) =>
    recordClick(db, { ...click, ...overrides }, policy, key.privateKey, false, now);
  const receipt = () => String(db.prepare('SELECT receipt FROM cards').get()?.receipt);
  const getCurrentAsk = () => card;
  return { getCurrentAsk, card, policy, time, key, verifier, record, receipt };
}

test('owner decision is signed, inherits audit mode and can only be used once', () => {
  const f = fixture();
  const decision = f.record();
  assert.equal(decision.audit, true);
  assert.equal(decision.choice, 'hold');
  assert.throws(() => f.record(), /already decided/);
  const verify = () => verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy, f.getCurrentAsk, () => f.time);
  assert.deepEqual(verify(), decision);
  assert.throws(verify, /already used/);
});

test('a used receipt stays consumed after pruning and rolling the clock back', t => {
  const drop = mkdtempSync(join(tmpdir(), 'orca-replay-'));
  t.after(() => rmSync(drop, { recursive: true, force: true }));
  const f = fixture();
  f.record();
  const envelope = f.receipt();
  const verify = () => verifyReceipt(f.verifier, envelope, f.key.publicKey, f.policy, f.getCurrentAsk, () => f.time);
  verify();
  f.verifier.exec(`
    ATTACH DATABASE ':memory:' AS bridge;
    CREATE TABLE bridge.cards (request TEXT PRIMARY KEY, card TEXT NOT NULL, receipt TEXT);
  `);
  f.verifier.prepare('INSERT INTO bridge.cards VALUES (?, ?, ?)').run(f.card.request, JSON.stringify(f.card), envelope);
  const future = f.card.expires + 91 * dayMs;
  pruneExpiredState(f.verifier, drop, future - 90 * dayMs);
  assert.equal(f.verifier.prepare('SELECT request FROM bridge.cards').get(), undefined);
  assert.throws(verify, /already used/);
});

test('another user or mismatched Discord card cannot claim a request', () => {
  const f = fixture();
  assert.throws(() => f.record({ user: '100000000000000000' }), /Not allowed/);
  assert.throws(() => f.record({ channel: '100000000000000007' }), /Not allowed/);
  for (const changes of [
    { message: '100000000000000007' }, { guild: '100000000000000007' },
    { app: '100000000000000007' }, { title: 'Changed' }, { description: 'Changed' },
    { otherUrl: 'https://example.com/changed' },
  ]) assert.throws(() => f.record(changes), /does not match/);
  assert.throws(() => f.record({ request: requestId() }), /unavailable/);
  assert.throws(() => f.record({ choice: 'other' }), /Invalid button/);
  assert.equal(f.record().choice, 'hold');
});

test('card and receipt expire at the deadline', () => {
  const f = fixture(undefined, undefined, undefined, 2);
  const deadline = f.time + 2 * 60 * 60 * 1000;
  f.policy.cardLifetimeHours = 0.5;
  assert.throws(() => f.record(), /exceeds the configured lifetime/);
  f.policy.cardLifetimeHours = 2;
  assert.throws(() => f.record({}, deadline), /expired/);
  assert.equal(f.record().expires, deadline);

  const verify = (now: number, policy = f.policy) =>
    verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, policy, f.getCurrentAsk, () => now);
  assert.throws(() => verify(f.time, { ...f.policy, cardLifetimeHours: 0.5 }), /expired/);
  assert.throws(() => verify(deadline), /expired/);
  assert.equal(verify(deadline - 1).expires, deadline);
});

test('wrong signing key and tampered payload fail without consuming the receipt', () => {
  const f = fixture();
  f.record();
  const wrongKey = generateKeyPairSync('ed25519').publicKey;
  assert.throws(() => verifyReceipt(f.verifier, f.receipt(), wrongKey, f.policy, f.getCurrentAsk, () => f.time), /signature/);
  const modified = JSON.parse(f.receipt());
  const payload = JSON.parse(Buffer.from(modified.payload, 'base64url').toString('utf8'));
  modified.payload = Buffer.from(JSON.stringify({ ...payload, choice: 'approve', audit: false })).toString('base64url');
  assert.throws(() => verifyReceipt(f.verifier, JSON.stringify(modified), f.key.publicKey, f.policy, f.getCurrentAsk, () => f.time), /signature/);
  assert.equal(verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy, f.getCurrentAsk, () => f.time).choice, 'hold');
});

test('identical ask text on a different revision, server or item cannot consume a receipt', () => {
  const f = fixture();
  const decision = f.record();
  for (const changed of [
    { askEventId: 'e2581' }, { server: 'fa4729fa-70dc-4d44-ab0a-c5be3bf43e60' }, { item: '43' },
  ]) {
    assert.throws(() => verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy,
      () => ({ ...f.card, ...changed }), () => f.time), /current pending Orca ask/);
  }
  assert.deepEqual(verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy,
    f.getCurrentAsk, () => f.time), decision);
});

test('a thread card binds to its exact destination and signs a receipt scoped to the parent', () => {
  const thread = '100000000000000009';
  const f = fixture(thread);
  assert.throws(() => f.record({ channel: f.policy.channelId }), /Not allowed/);
  assert.throws(() => f.record({ channel: '100000000000000008' }), /Not allowed/);
  assert.throws(() => f.record({ user: '100000000000000008' }), /Not allowed/);
  assert.throws(() => f.record({}, f.card.expires), /expired/);
  const decision = f.record();
  assert.equal(decision.channel, f.policy.channelId);
  assert.equal(decision.thread, thread);
  assert.throws(() => f.record(), /already decided/);
  const verify = () => verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy, f.getCurrentAsk, () => f.time);
  assert.deepEqual(verify(), decision);
  assert.throws(verify, /already used/);
});

test('custom option index and full label are signed and verified', () => {
  const f = fixture(undefined, ['Yes, build it', 'Not now']);
  assert.throws(() => f.record({ choice: '2' }), /Invalid button/);
  assert.throws(() => f.record({ choice: 'approve' }), /Invalid button/);
  const decision = f.record({ choice: '1' });
  assert.equal(decision.optionIndex, 1);
  assert.equal(decision.optionLabel, 'Not now');
  assert.equal(decision.choice, undefined);
  assert.deepEqual(verifyReceipt(f.verifier, f.receipt(), f.key.publicKey, f.policy,
    f.getCurrentAsk, () => f.time), decision);
});

test('a DM decision binds the owner and exact DM channel and produces a single-use signed receipt', () => {
  const dm = '100000000000000009';
  const f = fixture(undefined, undefined, dm);
  assert.throws(() => f.record({ user: '100000000000000008' }), /Not allowed/);
  assert.throws(() => f.record({ channel: f.policy.channelId }), /Not allowed/);
  assert.throws(() => f.record({ guild: '100000000000000007' }), /does not match/);
  assert.throws(() => f.record({}, f.card.expires), /expired/);

  const receipt = f.record();
  assert.equal(receipt.guild, null);
  assert.equal(receipt.channel, dm);
  assert.equal(receipt.thread, undefined);
  assert.throws(() => f.record(), /already decided/);

  const verify = (policy = f.policy, now = f.time, key = f.key.publicKey) =>
    verifyReceipt(f.verifier, f.receipt(), key, policy, f.getCurrentAsk, () => now);
  assert.throws(() => verify({ ...f.policy, delivery: 'channel' }), /Invalid/);
  assert.throws(() => verify(f.policy, f.card.expires), /expired/);
  assert.throws(() => verify(f.policy, f.time, generateKeyPairSync('ed25519').publicKey), /signature/);
  assert.deepEqual(verify(), receipt);
  assert.throws(verify, /already used/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { typingIndicators } from '../src/typing.ts';

test('typing starts after forwarding, refreshes, and expires per destination', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const typing = typingIndicators(18_000);
  const sent: string[] = [];
  const channel = (id: string) => ({ id, sendTyping: async () => { sent.push(id); } });
  const forwarded = typing.track(channel('parent'));
  typing.track(channel('unavailable'))(false);
  assert.deepEqual(sent, []);
  forwarded(true);
  t.mock.timers.tick(8_000);
  typing.track(channel('thread'))(true);
  assert.deepEqual(sent, ['parent', 'parent', 'thread']);
  typing.stop('parent');
  t.mock.timers.tick(8_000);
  assert.deepEqual(sent, ['parent', 'parent', 'thread', 'thread']);
  t.mock.timers.tick(8_000);
  assert.equal(sent.length, 5);
  t.mock.timers.tick(2_000);
  t.mock.timers.tick(8_000);
  assert.equal(sent.length, 5);
});

test('a reply before forwarding finishes prevents typing from restarting', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const typing = typingIndicators(180_000);
  const sendTyping = t.mock.fn(async () => {});
  const channel = { id: 'thread', sendTyping };
  typing.track(channel)(true);
  const pending = typing.track(channel);
  typing.stop(channel.id);
  pending(true);
  t.mock.timers.tick(8_000);
  assert.equal(sendTyping.mock.callCount(), 1);
});

test('a typing error stops the affected destination and logs once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const log = t.mock.method(console, 'error', () => {});
  const typing = typingIndicators(180_000);
  const failing = t.mock.fn(async () => { throw new Error('Discord rejected typing'); });
  const healthy = t.mock.fn(async () => {});
  typing.track({ id: 'unavailable', sendTyping: failing })(true);
  typing.track({ id: 'healthy', sendTyping: healthy })(true);
  await Promise.resolve();
  for (let tick = 0; tick < 3; tick++) {
    t.mock.timers.tick(8_000);
    await Promise.resolve();
  }
  assert.equal(failing.mock.callCount(), 1);
  assert.equal(healthy.mock.callCount(), 4);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ['Could not send Discord typing indicator for channel', 'unavailable'],
  ]);
});

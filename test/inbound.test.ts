import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { forwardDm } from '../src/inbound.ts';

const cfg = { ownerId: '100000000000000001', orcaPath: '/test/orca', botAddress: 'bot:example' };

test('only a new owner DM is forwarded, with its exact text, before acknowledgement', async () => {
  const calls: unknown[] = [];
  const message = {
    channel: { type: ChannelType.DM },
    author: { id: cfg.ownerId, bot: false },
    editedTimestamp: null,
    content: 'Line one\nLine two',
    react: async (emoji: string) => { calls.push(emoji); },
  };
  const run = async (file: string, args: string[]) => { calls.push([file, args]); };
  for (const override of [
    { author: { id: '100000000000000007', bot: false } },
    { author: { id: cfg.ownerId, bot: true } },
    { channel: { type: ChannelType.GuildText } },
    { editedTimestamp: 42 },
    { content: ' ' },
  ]) await forwardDm({ ...message, ...override }, cfg, run);
  assert.deepEqual(calls, []);
  await assert.rejects(forwardDm(message, cfg, async () => { throw new Error('Orca unavailable'); }), /unavailable/);
  assert.deepEqual(calls, []);
  await forwardDm(message, cfg, run);
  assert.deepEqual(calls, [[cfg.orcaPath, [
    'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge',
    '--to', cfg.botAddress, '--type', 'question', '--subject', 'Discord DM', '--body', message.content,
  ]], '✅']);
});

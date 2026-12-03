import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, type DMChannel, type TextChannel } from 'discord.js';
import { destinations } from '../src/delivery.ts';

test('DM delivery routes posts, thread updates and card destinations to the owner', async () => {
  const content: string[] = [];
  const dm = {
    type: ChannelType.DM,
    send: async (message: { content: string }) => {
      content.push(message.content);
      return { id: 'dm-message' };
    },
  } as unknown as DMChannel;
  const unexpected = async () => { throw new Error('A guild channel was requested'); };
  const route = destinations({ delivery: 'dm' }, unexpected, async () => dm, unexpected);

  await route.post({ command: 'post', text: 'Notice' });
  assert.equal(await route.post({ command: 'thread', name: 'octo#563', text: 'Start' }), 'dm-message');
  await route.post({ command: 'post', thread: 'octo#563', text: 'Update' });
  await route.post({ command: 'post', thread: '100000000000000003', text: 'By ID' });
  const { parent, channel } = await route.cardDestination('100000000000000003', undefined, 'Cards');
  assert.equal(parent, dm);
  assert.equal(channel, dm);
  assert.equal((await route.cardDestination(undefined, 'New', 'Cards')).channel, dm);
  assert.deepEqual(content, ['Notice', '[octo#563] Start', '[octo#563] Update', '[100000000000000003] By ID']);
});

test('channel delivery preserves guild destinations and supports explicit DM replies', async () => {
  const channelId = '100000000000000002';
  const sent: string[] = [];
  const guild = {
    id: channelId, type: ChannelType.GuildText,
    send: async () => ({ id: 'guild-message' }),
  } as unknown as TextChannel;
  const dm = {
    send: async (message: { content: string }) => {
      sent.push(message.content);
      return { id: 'dm-message' };
    },
  } as unknown as DMChannel;
  const route = destinations({ delivery: 'channel', channelId }, async id => {
    assert.equal(id, channelId);
    return guild;
  }, async () => dm, async () => { throw new Error('Unexpected thread fetch'); });

  assert.equal(await route.post({ command: 'post', text: 'Notice' }), 'guild-message');
  assert.equal((await route.cardDestination(undefined, undefined, 'Cards')).channel, guild);
  await assert.rejects(route.post({ command: 'post', thread: 'octo#563', text: 'Update' }), /Invalid thread ID/);
  assert.equal(await route.post({ command: 'dm', text: 'Reply' }), 'dm-message');
  assert.deepEqual(sent, ['Reply']);
});

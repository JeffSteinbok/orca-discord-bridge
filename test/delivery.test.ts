import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, type AnyThreadChannel, type DMChannel, type TextChannel } from 'discord.js';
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

test('replies reference a message in its configured channel or thread and can post to a thread by ID', async () => {
  const channelId = '100000000000000002';
  const threadId = '100000000000000003';
  const messageId = '100000000000000004';
  const otherId = '100000000000000005';
  const sent: unknown[] = [];
  const send = (id: string) => async (message: unknown) => {
    sent.push({ id, message });
    return { id: 'reply' };
  };
  const guild = { id: channelId, type: ChannelType.GuildText, send: send(channelId) } as unknown as TextChannel;
  const thread = {
    id: threadId, type: ChannelType.PrivateThread, parentId: channelId, send: send(threadId),
  } as unknown as AnyThreadChannel;
  const route = destinations({ delivery: 'dm', channelId }, async () => guild,
    async () => { throw new Error('Unexpected DM'); },
    async id => id === threadId ? thread : id === otherId ? ({ ...thread, parentId: otherId } as AnyThreadChannel) : null);

  await assert.rejects(route.reply({ to: messageId, in: otherId, text: 'Answer' }), /configured channel/);
  assert.deepEqual(sent, []);
  assert.equal(await route.reply({ to: messageId, text: 'Answer' }), 'reply');
  await route.reply({ to: messageId, in: threadId, text: 'Answer' });
  await route.reply({ to: threadId, text: 'Answer' });
  const message = { content: 'Answer', allowedMentions: { parse: [], repliedUser: false } };
  const reply = { ...message, reply: { messageReference: messageId } };
  assert.deepEqual(sent, [
    { id: channelId, message: reply }, { id: threadId, message: reply }, { id: threadId, message },
  ]);
});

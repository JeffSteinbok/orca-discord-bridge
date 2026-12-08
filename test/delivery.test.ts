import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, type AnyThreadChannel, type DMChannel, type TextChannel } from 'discord.js';
import { destinations, notifyReceipt } from '../src/delivery.ts';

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

test('only a successful outbound post or reply stops typing in its actual destination', async () => {
  const channelId = '100000000000000002';
  const threadId = '100000000000000003';
  const dmId = '100000000000000004';
  const messageId = '100000000000000005';
  const events: string[] = [];
  const send = (id: string) => async ({ content }: { content: string }) => {
    if (content === 'Fail') throw new Error('Send failed');
    events.push(`sent ${id}`);
    return { id: messageId };
  };
  const guild = { id: channelId, type: ChannelType.GuildText, send: send(channelId) } as unknown as TextChannel;
  const thread = {
    id: threadId, type: ChannelType.PublicThread, parentId: channelId, send: send(threadId),
  } as unknown as AnyThreadChannel;
  const dm = { id: dmId, type: ChannelType.DM, send: send(dmId) } as unknown as DMChannel;
  const route = destinations({ delivery: 'channel', channelId }, async () => guild,
    async () => dm, async () => thread, id => events.push(`stopped ${id}`));

  await assert.rejects(route.post({ command: 'post', thread: threadId, text: 'Fail' }), /Send failed/);
  await assert.rejects(route.reply({ to: messageId, in: channelId, text: 'Fail' }), /Send failed/);
  assert.deepEqual(events, []);
  await route.post({ command: 'post', text: 'Channel post' });
  await route.post({ command: 'post', thread: threadId, text: 'Thread post' });
  await route.reply({ to: messageId, in: threadId, text: 'Thread reply' });
  await route.reply({ to: messageId, in: channelId, text: 'Channel reply' });
  await route.post({ command: 'dm', text: 'DM reply' });
  assert.deepEqual(events, [channelId, threadId, threadId, channelId, dmId]
    .flatMap(id => [`sent ${id}`, `stopped ${id}`]));
});


test('expiry reports unconfirmed delivery when Orca accepted the receipt but its response was lost', async () => {
  const expires = 1000;
  let accepted = 0;
  const send = async () => {
    accepted++;
    throw new Error('Timed out waiting for Orca');
  };
  const updates: string[] = [];
  const reportExpiry = async (notice: string) => {
    updates.push(notice);
    return true;
  };
  await assert.rejects(notifyReceipt(expires, send, reportExpiry, expires - 1), /Timed out/);
  assert.deepEqual(updates, []);
  assert.equal(await notifyReceipt(expires, send, reportExpiry, expires), true);
  assert.equal(accepted, 1);
  assert.deepEqual(updates, [
    'This decision has expired. The bridge could not confirm delivery. Check the Orca app for its status.',
  ]);
});

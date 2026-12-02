import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ChannelType, Client, Routes } from 'discord.js';
import { publishThread, ThreadMessageError } from '../src/threads.ts';

const channelId = '100000000000000001';
const threadId = '100000000000000002';
const messageId = '100000000000000003';
const guildId = '100000000000000004';
const threadData = {
  id: threadId, type: ChannelType.PublicThread, parent_id: channelId, guild_id: guildId,
  owner_id: '100000000000000005',
  thread_metadata: { archived: true, locked: false },
};

async function setup(t: TestContext) {
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  const fetch = t.mock.method(client.rest, 'get', async (route: string) => {
    if (route === Routes.guild(guildId)) return { id: guildId };
    if (route === Routes.channel(channelId)) return { id: channelId, type: ChannelType.GuildText, guild_id: guildId };
    return threadData;
  });
  await client.guilds.fetch({ guild: guildId, withCounts: false });
  const channel = await client.channels.fetch(channelId);
  assert.equal(channel?.type, ChannelType.GuildText);
  fetch.mock.resetCalls();
  const request = t.mock.method(client.rest, 'post', async (route: string) =>
    route === Routes.threads(channelId, messageId) ? { ...threadData, thread_metadata: { archived: false, locked: false } } : { id: messageId });
  return {
    fetch, request,
    publish: (input: Record<string, unknown>) =>
      publishThread(input, channelId, async () => channel, id => client.channels.fetch(id)),
  };
}

test('creates a public thread and sends the first message into it', async t => {
  const { publish, request } = await setup(t);
  assert.equal(await publish({ command: 'thread', name: 'Issue', text: '@everyone hello' }), threadId);
  assert.equal(request.mock.calls[0].arguments[0], Routes.channelMessages(channelId));
  assert.partialDeepStrictEqual(request.mock.calls[0].arguments[1], {
    body: { content: 'Issue', allowed_mentions: { parse: [] } },
  });
  assert.equal(request.mock.calls[1].arguments[0], Routes.threads(channelId, messageId));
  assert.partialDeepStrictEqual(request.mock.calls[1].arguments[1], {
    body: { name: 'Issue' },
  });
  assert.equal(request.mock.calls[2].arguments[0], Routes.channelMessages(threadId));
  assert.partialDeepStrictEqual(request.mock.calls[2].arguments[1], {
    body: { content: '@everyone hello', allowed_mentions: { parse: [] } },
  });
});

test('fetches and posts to an archived public thread owned by another account', async t => {
  const { publish, fetch, request } = await setup(t);
  assert.equal(await publish({ command: 'post', thread: threadId, text: 'Update' }), messageId);
  assert.equal(fetch.mock.calls[0].arguments[0], Routes.channel(threadId));
  assert.equal(request.mock.calls[0].arguments[0], Routes.channelMessages(threadId));
  assert.partialDeepStrictEqual(request.mock.calls[0].arguments[1], { body: { content: 'Update' } });
});

test('rejects invalid input and threads outside the configured channel before sending', async t => {
  const { publish, fetch, request } = await setup(t);
  await assert.rejects(publish({ command: 'thread', name: 'Issue', text: '' }), /Thread message/);
  await assert.rejects(publish({ command: 'thread', name: 'x'.repeat(101), text: 'Update' }), /Thread name/);
  await assert.rejects(publish({ command: 'post', thread: 'bad', text: 'Update' }), /Invalid thread ID/);
  fetch.mock.mockImplementationOnce(async () => ({ ...threadData, parent_id: '100000000000000006' }));
  await assert.rejects(publish({ command: 'post', thread: threadId, text: 'Update' }), /configured channel/);
  assert.equal(request.mock.callCount(), 0);
});

test('reports the created thread ID if its first message fails', async t => {
  const { publish, request } = await setup(t);
  request.mock.mockImplementationOnce(async () => { throw new Error('Discord unavailable'); }, 2);
  await assert.rejects(publish({ command: 'thread', name: 'Issue', text: 'Update' }), error =>
    error instanceof ThreadMessageError && error.threadId === threadId);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, GatewayIntentBits } from 'discord.js';
import { forwardDm, forwardGuild, gatewayIntents } from '../src/inbound.ts';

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
  ]], '👀']);
});

test('guild forwarding requires an explicit bot mention from the owner in the configured channel or its threads', async () => {
  const botId = '100000000000000004';
  const channelId = '100000000000000002';
  const threadId = '100000000000000003';
  const messageId = '100000000000000005';
  const calls: unknown[] = [];
  const message = {
    id: messageId,
    url: 'https://discord.com/channels/guild/' + channelId + '/' + messageId,
    channel: { type: ChannelType.GuildText, id: channelId },
    author: { id: cfg.ownerId, bot: false },
    editedTimestamp: null,
    mentions: { users: new Set([botId]) },
    content: `<@${botId}> Line one\nLine two <@!${botId}>`,
    react: async (emoji: string) => { calls.push(emoji); },
  };
  const config = { ...cfg, channelId };
  const run = async (file: string, args: string[]) => { calls.push([file, args]); };
  for (const override of [
    { author: { id: '100000000000000007', bot: false } },
    { author: { id: cfg.ownerId, bot: true } },
    { mentions: { users: new Set<string>() } },
    { content: 'Reply ping without explicit mention' },
    { content: `<@${botId}>` },
    { editedTimestamp: 42 },
    { channel: { type: ChannelType.GuildText, id: threadId } },
    { channel: { type: ChannelType.PublicThread, id: threadId, parentId: 'other', name: 'Other' } },
  ]) await forwardGuild({ ...message, ...override }, config, botId, run);
  await forwardGuild(message, cfg, botId, run);
  await assert.rejects(forwardGuild(message, config, botId, async () => { throw new Error('Orca unavailable'); }), /unavailable/);
  assert.deepEqual(calls, []);

  const expected = (url: string, thread = '') => [[cfg.orcaPath, [
    'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge',
    '--to', cfg.botAddress, '--type', 'question', '--subject', 'Discord channel message', '--body',
    `Discord message: ${url}\nMessage ID: ${messageId}\n${thread}\nLine one\nLine two`,
  ]], '👀'];
  await forwardGuild(message, config, botId, run);
  assert.deepEqual(calls, expected(message.url));

  for (const type of [ChannelType.PublicThread, ChannelType.PrivateThread]) {
    calls.length = 0;
    const url = message.url.replace(channelId, threadId);
    await forwardGuild({
      ...message, url, channel: { type, id: threadId, parentId: channelId, name: 'Debugging' },
    }, config, botId, run);
    assert.deepEqual(calls, expected(url, `Thread: Debugging (ID: ${threadId})\n`));
  }
});


test('dedicated channel forwards owner messages once, with or without a mention', async () => {
  const botId = '100000000000000004';
  const channelId = '100000000000000002';
  const config = { ...cfg, channelId, requireMention: false, ackEmoji: '📬' };
  const bodies: string[] = [];
  const events: (string | boolean)[] = [];
  const run = async (_file: string, args: string[]) => { bodies.push(args.at(-1)!); };
  const track = () => (forwarded: boolean) => { events.push(forwarded); };
  const message = {
    id: '100000000000000005',
    url: 'https://discord.com/channels/guild/channel/message',
    channel: { type: ChannelType.GuildText, id: channelId },
    author: { id: cfg.ownerId, bot: false },
    editedTimestamp: null,
    mentions: { users: new Set<string>() },
    content: 'Question',
    react: async (emoji: string) => { events.push(emoji); },
  };
  for (const override of [
    { author: { id: botId, bot: false } },
    { author: { id: cfg.ownerId, bot: true } },
    { editedTimestamp: 42 },
    { channel: { type: ChannelType.GuildText, id: botId } },
  ]) await forwardGuild({ ...message, ...override }, config, botId, run, track);
  assert.deepEqual(bodies, []);
  assert.deepEqual(events, []);

  await forwardGuild(message, config, botId, run, track);
  await forwardGuild({
    ...message, content: `<@${botId}> Question`, mentions: { users: new Set([botId]) },
  }, config, botId, run, track);
  await forwardGuild({
    ...message, content: '', channel: { type: ChannelType.PublicThread, id: botId, parentId: channelId, name: 'Thread' },
  }, config, botId, run, track);
  const header = `Discord message: ${message.url}\nMessage ID: ${message.id}`;
  assert.deepEqual(bodies, [
    header + '\n\nQuestion', header + '\n\nQuestion', header + `\nThread: Thread (ID: ${botId})\n\n`,
  ]);
  assert.deepEqual(events, [true, '📬', true, '📬', true, '📬']);
  await assert.rejects(forwardGuild(message, config, botId, async () => { throw new Error('offline'); }, track), /offline/);
  assert.equal(events.at(-1), false);
});

test('Message Content is requested only when mentions are optional', () => {
  assert.deepEqual(gatewayIntents(true), [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages,
  ]);
  assert.deepEqual(gatewayIntents(false), [...gatewayIntents(true), GatewayIntentBits.MessageContent]);
});

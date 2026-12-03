import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ChannelType } from 'discord.js';
import type { Config } from './config.ts';

type Incoming = {
  channel: { type: ChannelType };
  author: { id: string; bot: boolean };
  editedTimestamp: number | null;
  content: string;
  react: (emoji: string) => Promise<unknown>;
};

type GuildIncoming = Incoming & {
  id: string;
  url: string;
  channel: Incoming['channel'] & { id: string; parentId?: string | null; name?: string };
  mentions: { users: { has: (id: string) => boolean } };
};

type OrcaDestination = Pick<Config, 'ownerId' | 'orcaPath' | 'botAddress'>;
type Run = (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;

function fromOwner(message: Incoming, cfg: OrcaDestination) {
  return message.author.id === cfg.ownerId && !message.author.bot && message.editedTimestamp === null;
}

export async function forwardDm(
  message: Incoming,
  cfg: OrcaDestination,
  run: Run = promisify(execFile),
) {
  if (message.channel.type !== ChannelType.DM || !fromOwner(message, cfg) || !message.content.trim()) return;
  await forward(message, cfg, 'Discord DM', message.content, run);
}

export async function forwardGuild(
  message: GuildIncoming,
  cfg: OrcaDestination & { channelId?: string },
  botId: string,
  run: Run = promisify(execFile),
) {
  if (!cfg.channelId || !fromOwner(message, cfg) || !message.mentions.users.has(botId)) return;
  const { channel } = message;
  const inThread = (channel.type === ChannelType.PublicThread || channel.type === ChannelType.PrivateThread) &&
    channel.parentId === cfg.channelId;
  if (!inThread && (channel.type !== ChannelType.GuildText || channel.id !== cfg.channelId)) return;

  const mention = new RegExp(`<@!?${botId}>`, 'g');
  if (!message.content.match(mention)) return;
  const content = message.content.replace(mention, '').trim();
  if (!content) return;

  const body = [
    `Discord message: ${message.url}`,
    `Message ID: ${message.id}`,
    ...(inThread ? [`Thread: ${channel.name} (ID: ${channel.id})`] : []),
    '',
    content,
  ].join('\n');
  await forward(message, cfg, 'Discord #coding', body, run);
}

async function forward(message: Incoming, cfg: OrcaDestination, subject: string, body: string, run: Run) {
  await run(cfg.orcaPath, [
    'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge',
    '--to', cfg.botAddress, '--type', 'question', '--subject', subject, '--body', body,
  ], { timeout: 10_000 });
  await message.react('✅');
}

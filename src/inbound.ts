import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ChannelType, GatewayIntentBits } from 'discord.js';
import { defaultAckEmoji, type Config } from './config.ts';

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

type OrcaDestination = Pick<Config, 'ownerId' | 'orcaPath' | 'botAddress'> & Partial<Pick<Config, 'ackEmoji'>>;
type TrackForward = () => (forwarded: boolean) => void;
type Run = (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;

export function gatewayIntents(requireMention: boolean) {
  return [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages,
    ...(!requireMention ? [GatewayIntentBits.MessageContent] : []),
  ];
}

function fromOwner(message: Incoming, cfg: OrcaDestination) {
  return message.author.id === cfg.ownerId && !message.author.bot && message.editedTimestamp === null;
}

export async function forwardDm(
  message: Incoming,
  cfg: OrcaDestination,
  run: Run = promisify(execFile),
  trackForward?: TrackForward,
) {
  if (message.channel.type !== ChannelType.DM || !fromOwner(message, cfg) || !message.content.trim()) return;
  await forward(message, cfg, 'Discord DM', message.content, run, trackForward);
}

export async function forwardGuild(
  message: GuildIncoming,
  cfg: OrcaDestination & { channelId?: string; requireMention?: boolean },
  botId: string,
  run: Run = promisify(execFile),
  trackForward?: TrackForward,
) {
  if (!cfg.channelId || !fromOwner(message, cfg)) return;
  const { channel } = message;
  const inThread = (channel.type === ChannelType.PublicThread || channel.type === ChannelType.PrivateThread) &&
    channel.parentId === cfg.channelId;
  if (!inThread && (channel.type !== ChannelType.GuildText || channel.id !== cfg.channelId)) return;

  const mention = new RegExp(`<@!?${botId}>`, 'g');
  if (cfg.requireMention !== false && (!message.mentions.users.has(botId) || !mention.test(message.content))) return;
  const content = message.content.replace(mention, '').trim();
  if (!content && cfg.requireMention !== false) return;

  const body = [
    `Discord message: ${message.url}`,
    `Message ID: ${message.id}`,
    ...(inThread ? [`Thread: ${channel.name} (ID: ${channel.id})`] : []),
    '',
    content,
  ].join('\n');
  await forward(message, cfg, 'Discord channel message', body, run, trackForward);
}

async function forward(message: Incoming, cfg: OrcaDestination, subject: string, body: string, run: Run, trackForward?: TrackForward) {
  const finish = trackForward?.();
  try {
    await run(cfg.orcaPath, [
      'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge',
      '--to', cfg.botAddress, '--type', 'question', '--subject', subject, '--body', body,
    ], { timeout: 10_000 });
  } catch (error) {
    finish?.(false);
    throw error;
  }
  finish?.(true);
  await message.react(cfg.ackEmoji ?? defaultAckEmoji);
}

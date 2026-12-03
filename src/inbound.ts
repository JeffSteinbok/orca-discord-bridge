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

export async function forwardDm(
  message: Incoming,
  cfg: Pick<Config, 'ownerId' | 'orcaPath' | 'botAddress'>,
  run: (file: string, args: string[], options: { timeout: number }) => Promise<unknown> = promisify(execFile),
) {
  if (message.channel.type !== ChannelType.DM || message.author.id !== cfg.ownerId ||
      message.author.bot || message.editedTimestamp !== null || !message.content.trim()) return;
  await run(cfg.orcaPath, [
    'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge',
    '--to', cfg.botAddress, '--type', 'question', '--subject', 'Discord DM', '--body', message.content,
  ], { timeout: 10_000 });
  await message.react('✅');
}

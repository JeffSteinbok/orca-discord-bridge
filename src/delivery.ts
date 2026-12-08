import { ChannelType, DiscordAPIError, RESTJSONErrorCodes, type Channel, type DMChannel, type TextChannel } from 'discord.js';
import type { Delivery } from './config.ts';
import { publicThread, publishThread, startThread } from './threads.ts';

export const allowedMentions = { parse: [] as [] };
export const threadKey = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 100 && !/[\r\n]/.test(value);

/** Send while the receipt is valid, or report unconfirmed delivery after expiry. */
export async function notifyReceipt(expires: number, send: () => Promise<unknown>,
  reportExpiry: (notice: string) => Promise<boolean>, now = Date.now()) {
  if (now >= expires) {
    return reportExpiry('This decision has expired. The bridge could not confirm delivery. Check the Orca app for its status.');
  }
  await send();
  return true;
}

export function destinations(
  cfg: Delivery,
  guildChannel: (id: string) => Promise<TextChannel>,
  dmChannel: () => Promise<DMChannel>,
  fetchChannel: (id: string) => Promise<Channel | null>,
  onPosted?: (channelId: string) => void,
) {
  const primary = () => cfg.delivery === 'dm' ? dmChannel() : guildChannel(cfg.channelId);

  async function post(input: Record<string, unknown>) {
    const threaded = input.command === 'thread' || input.thread !== undefined;
    if (threaded && input.command !== 'dm' && cfg.delivery === 'channel') {
      return publishThread(input, cfg.channelId, () => guildChannel(cfg.channelId), fetchChannel, onPosted);
    }

    const key = input.command === 'dm' ? undefined : input.command === 'thread' ? input.name : input.thread;
    if (threaded && !threadKey(key)) throw new Error('Invalid thread key');
    const limit = threaded || input.command === 'dm' ? 2000 : 500;
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > limit) {
      throw new Error(`Message must contain 1–${limit} characters`);
    }
    const content = key === undefined ? input.text : `[${key}] ${input.text}`;
    if (content.length > 2000) throw new Error('Message and thread prefix exceed 2000 characters');
    const channel = await (input.command === 'dm' ? dmChannel() : primary());
    const message = await channel.send({ content, allowedMentions });
    if (input.command === 'post' || input.command === 'dm') onPosted?.(channel.id);
    return message.id;
  }

  async function reply(input: Record<string, unknown>) {
    const { to, in: channelId, text } = input;
    const isId = (value: unknown): value is string => typeof value === 'string' && /^\d{17,20}$/.test(value);
    if (!cfg.channelId || !isId(to) || (channelId !== undefined && !isId(channelId)) ||
        typeof text !== 'string' || !text.trim() || text.length > 2000) {
      throw new Error('Invalid reply target or text');
    }

    const channel = channelId === cfg.channelId ? await guildChannel(cfg.channelId)
      : await fetchChannel(channelId ?? to).catch(error => {
        if (channelId === undefined && error instanceof DiscordAPIError &&
            error.code === RESTJSONErrorCodes.UnknownChannel) return null;
        throw error;
      });
    const message = { content: text, allowedMentions: { ...allowedMentions, repliedUser: false } };
    if (channel && (channel.type === ChannelType.PublicThread || channel.type === ChannelType.PrivateThread) &&
        channel.parentId === cfg.channelId) {
      const sent = await channel.send(channelId === undefined ? message : { ...message, reply: { messageReference: to } });
      onPosted?.(channel.id);
      return sent.id;
    }
    if (channelId !== undefined && channelId !== cfg.channelId) {
      throw new Error('Expected the configured channel or one of its threads');
    }
    const parent = channel?.type === ChannelType.GuildText && channel.id === cfg.channelId
      ? channel : await guildChannel(cfg.channelId);
    const sent = await parent.send({ ...message, reply: { messageReference: to } });
    onPosted?.(parent.id);
    return sent.id;
  }

  async function cardDestination(thread: unknown, threadName: unknown, notice: string) {
    const parent = await primary();
    const channel = parent.type === ChannelType.DM ? parent : typeof threadName === 'string'
      ? await startThread(parent, threadName, notice)
      : thread === undefined ? parent : await publicThread(thread, parent.id, fetchChannel);
    return { parent, channel };
  }

  return { cardDestination, post, reply };
}

import { ChannelType, type Channel, type TextChannel } from 'discord.js';

export class ThreadMessageError extends Error {
  readonly threadId: string;

  constructor(threadId: string, cause: unknown) {
    super(`Thread ${threadId} was created but its first message could not be confirmed`, { cause });
    this.threadId = threadId;
  }
}

export async function startThread(channel: Pick<TextChannel, 'send' | 'threads'>, name: string, content: string) {
  const starter = await channel.send({ content, allowedMentions: { parse: [] } });
  try {
    return await channel.threads.create({ name, startMessage: starter.id });
  } catch (error) {
    await starter.delete().catch(() => {});
    throw error;
  }
}

export async function publishThread(
  input: Record<string, unknown>,
  channelId: string,
  configuredChannel: () => Promise<Pick<TextChannel, 'send' | 'threads'>>,
  fetchChannel: (id: string) => Promise<Channel | null>,
  onPosted?: (channelId: string) => void,
) {
  const { text, name, thread: threadId } = input;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
    throw new Error('Thread message must contain 1–2000 characters');
  }
  const message = { content: text, allowedMentions: { parse: [] as [] } };
  if (input.command === 'thread') {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) {
      throw new Error('Thread name must contain 1–100 characters');
    }
    const channel = await configuredChannel();
    const thread = await startThread(channel, name, name);
    try {
      await thread.send(message);
    } catch (error) {
      throw new ThreadMessageError(thread.id, error);
    }
    return thread.id;
  }

  const thread = await publicThread(threadId, channelId, fetchChannel);
  const sent = await thread.send(message);
  onPosted?.(thread.id);
  return sent.id;
}

export async function publicThread(
  threadId: unknown,
  channelId: string,
  fetchChannel: (id: string) => Promise<Channel | null>,
  onPosted?: (channelId: string) => void,
) {
  if (typeof threadId !== 'string' || !/^\d{17,20}$/.test(threadId)) throw new Error('Invalid thread ID');
  const thread = await fetchChannel(threadId);
  if (thread?.type !== ChannelType.PublicThread || thread.parentId !== channelId) {
    throw new Error('Expected a public thread in the configured channel');
  }
  return thread;
}

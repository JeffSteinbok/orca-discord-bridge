/** Discord Gateway and owner-only socket service. Trusts the configured secrets and local Orca, and validates Discord interactions before signing. */
import { execFile } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ChannelType, Client,
  Events, GatewayCloseCodes, Partials, Routes,
} from 'discord.js';
import { fallbackOptions, renderCardBody } from './card-body.ts';
import { loadConfig, privateDirectory, storePath } from './config.ts';
import { ThreadMessageError } from './threads.ts';
import { allowedMentions, destinations, notifyReceipt } from './delivery.ts';
import { forwardDm, forwardGuild, gatewayIntents } from './inbound.ts';
import { typingIndicators } from './typing.ts';
import { readSecret } from './secrets.ts';
import { approvalPrefix, buttons, clip, deliverVerificationFeedback, handleApproval, recoverVerificationFeedback } from './approval-feedback.ts';
import { dayMs, pruneExpiredState } from './retention.ts';
import { pendingAskAsync } from './orca.ts';
import { askHash, isEvent, itemNumber, lifetimeMs, openStore, requestId, type Card } from './core.ts';

const cfg = loadConfig();
process.umask(0o077);
const db = openStore(storePath(cfg, 'cards.sqlite'));
const verifier = openStore(storePath(cfg, 'verified.sqlite'));
verifier.prepare('ATTACH DATABASE ? AS bridge').run(storePath(cfg, 'cards.sqlite'));
const drop = privateDirectory(storePath(cfg, 'receipts'));
const key = createPrivateKey({ key: Buffer.from(readSecret(cfg.signingKeySource, 'signing key'), 'base64'), format: 'der', type: 'pkcs8' });
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 signing key');
if (!createPublicKey(key).equals(createPublicKey(readFileSync(cfg.publicKeyPath)))) {
  throw new Error('Signing key does not match the configured public key');
}
const client = new Client({
  intents: gatewayIntents(cfg.requireMention),
  partials: [Partials.Channel],
});
const typing = typingIndicators(cfg.typingTimeoutSeconds * 1000);
function messageContentRejected() {
  console.error('Discord rejected the Message Content intent (4014). Enable Message Content Intent in the Developer Portal on the Bot tab, or set requireMention to true.');
  process.exit(1);
}
client.on(Events.ShardDisconnect, ({ code }) => {
  if (!cfg.requireMention && code === GatewayCloseCodes.DisallowedIntents) messageContentRejected();
});
client.on(Events.MessageCreate, message => {
  const botId = client.user?.id;
  const channel = message.channel;
  const trackForward = 'sendTyping' in channel ? () => typing.track(channel) : undefined;
  const forwarding = message.channel.type === ChannelType.DM
    ? forwardDm(message, cfg, undefined, trackForward)
    : botId && forwardGuild(message, cfg, botId, undefined, trackForward);
  if (forwarding) void forwarding.catch(() => console.error('Could not forward or acknowledge Discord message', message.id));
});
client.once(Events.ClientReady, ready => console.info('Discord connected as', ready.user.id));
const editing = new Set<string>();

async function guildChannel(id: string) {
  const channel = await client.channels.fetch(id);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Expected a guild text channel');
  return channel;
}

const delivery = destinations(cfg, guildChannel, () => client.users.createDM(cfg.ownerId),
  id => client.channels.fetch(id), typing.stop);

async function publish(input: Record<string, unknown>) {
  if (input.command === 'reply') return delivery.reply(input);
  if (input.command === 'post' || input.command === 'thread' || input.command === 'dm') {
    return delivery.post(input);
  }
  const { item, askEventId, ask, why, itemUrl, links = [], thread, threadName } = input;
  const validText = (v: unknown, max: number): v is string =>
    typeof v === 'string' && !!v.trim() && v.length <= max;
  const validUrl = (v: unknown): v is string =>
    typeof v === 'string' && /^https:\/\/[^\s<>]+$/i.test(v) && v.length <= 512 && URL.canParse(v);
  if (input.command !== 'card' || typeof item !== 'string' || !itemNumber(item) ||
      !isEvent(askEventId) || !validText(ask, 6000) || (why !== undefined && !validText(why, 750)) ||
      (itemUrl !== undefined && !validUrl(itemUrl)) || !Array.isArray(links) || links.length > 3 || !links.every(validUrl)) {
    throw new Error('Invalid card input');
  }
  if (threadName !== undefined && (thread !== undefined || !validText(threadName, 100))) {
    throw new Error('New thread name must contain 1–100 characters');
  }
  const { revision, structured, options: askOptions } = await pendingAskAsync(cfg.orcaPath, item);
  if (revision.askEventId !== askEventId || revision.askHash !== askHash(ask)) {
    throw new Error('Card does not match the current pending Orca ask');
  }
  const { question, description } = renderCardBody(ask, structured, why, links);
  if (!question || description.length > 4096) throw new Error('Invalid card embed');
  const heading = clip(question, 256);
  const notice = `🔔 Needs you · Item #${item}: ${clip(question.replace(/\s+/g, ' '), 400)}`;
  const { parent, channel } = await delivery.cardDestination(thread, threadName, notice);
  const inThread = channel.id !== parent.id;
  const request = requestId();
  const otherUrl = itemUrl ?? '';
  const fallback = askOptions.length === 0;
  const options = fallback ? fallbackOptions : askOptions.slice(0, 5);
  const duration = cfg.cardLifetimeHours === 0.5 ? '30 min' : `${cfg.cardLifetimeHours} h`;
  const message = await channel.send({
    embeds: [{ title: heading, description: description || undefined, footer: { text: `Orca item #${item} · Expires in ${duration}` } }],
    components: buttons(request, otherUrl, options), allowedMentions,
  }).catch(error => {
    if (inThread && threadName !== undefined) throw new ThreadMessageError(channel.id, error);
    throw error;
  });
  const card: Card = {
    ...revision, request, channel: channel.id, parentChannel: inThread ? parent.id : undefined,
    title: heading, description, otherUrl, options, fallback,
    app: client.application!.id, guild: channel.type === ChannelType.DM ? null : channel.guildId, message: message.id, expires: Date.now() + lifetimeMs(cfg.cardLifetimeHours), audit: cfg.audit,
  };
  db.prepare('INSERT INTO cards (request, card) VALUES (?, ?)').run(request, JSON.stringify(card));
  let notified: boolean | undefined;
  const pointer = !inThread || thread === undefined ? undefined : `${notice} → <#${channel.id}>`;
  if (pointer) {
    try {
      await parent.send({ content: pointer, allowedMentions });
      notified = true;
    } catch {
      console.error('Card posted but notification could not be confirmed', request);
      notified = false;
    }
  }
  return { notified, ...(notified === false ? { pointer } : {}), url: message.url, ...(inThread ? { thread: channel.id } : {}), request, server: card.server, item, askEventId, message: message.id, expires: card.expires };
}

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isButton() || !interaction.customId.startsWith(approvalPrefix)) return;
  try {
    await handleApproval(interaction, {
      db, policy: cfg, key, botId: client.user?.id, editing,
      currentAsk: async item => (await pendingAskAsync(cfg.orcaPath, item)).revision,
    });
  } catch {
    console.error('Could not handle Discord approval interaction', interaction.id);
    if (interaction.deferred) {
      await interaction.editReply('The bridge could not process this approval card.').catch(() => {});
    }
  }
  void deliver();
  void reportVerification();
});

let reporting = false;
async function reportVerification() {
  if (reporting || !client.isReady()) return;
  reporting = true;
  try {
    recoverVerificationFeedback(verifier, cfg.botAddress, cfg.audit);
    await deliverVerificationFeedback(verifier, editing, client.application.id,
      (channel, message, { allowedMentions: mentions, ...feedback }) =>
        client.rest.patch(Routes.channelMessage(channel, message), {
          body: { ...feedback, allowed_mentions: mentions },
        }));
  } catch {
    console.error('Could not process verification feedback');
  } finally {
    reporting = false;
  }
}
client.once(Events.ClientReady, () => void reportVerification());
setInterval(() => void reportVerification(), 2_000).unref();

let delivering = false;
let nextPrune = 0;
async function deliver() {
  if (delivering) return;
  delivering = true;
  try {
    const rows = db.prepare('SELECT request, card, receipt FROM cards WHERE receipt IS NOT NULL AND delivered = 0').all();
    for (const row of rows) {
      const card: Card = JSON.parse(String(row.card));
      const path = join(drop, card.request + '.json');
      try {
        writeFileSync(path + '.tmp', String(row.receipt) + '\n', { mode: 0o600 });
        renameSync(path + '.tmp', path);
        const handled = await notifyReceipt(card.expires, async () => {
          // Reuse one Orca mutation UUID if delivery succeeds but its response is lost.
          const mailRequest = card.request.replace(
            /^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-8$4-$5',
          );
          await promisify(execFile)(cfg.orcaPath, [
            'orchestration', 'send', '--environment', 'local', '--from', 'discord-bridge', '--to', cfg.botAddress,
            '--type', 'status', '--item', card.item, '--subject', 'Discord decision receipt',
            '--retry-request', mailRequest,
            '--body', `Verify the local receipt before use: ${path}`,
          ], { timeout: 10_000 });
        }, async notice => {
          if (!client.isReady() || editing.has(card.request)) return false;
          const consumed = verifier.prepare('SELECT 1 FROM consumed WHERE request = ?').get(card.request);
          const channel = card.channel ?? cfg.channelId;
          if (!consumed && channel && card.app === client.application.id) {
            await client.rest.patch(Routes.channelMessage(channel, card.message), {
              body: {
                content: notice,
                components: [],
                allowed_mentions: allowedMentions,
              },
            });
          }
          return true;
        });
        if (!handled) continue;
        db.prepare('UPDATE cards SET delivered = 1 WHERE request = ?').run(card.request);
      } catch {
        console.error('Receipt delivery will retry', card.request);
      }
    }
    const now = Date.now();
    if (client.isReady() && now >= nextPrune) {
      nextPrune = now + dayMs;
      try {
        pruneExpiredState(verifier, drop, now - cfg.receiptRetentionDays * dayMs);
      } catch {
        console.error('Could not prune expired Discord approval state');
      }
    }
  } finally {
    delivering = false;
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/') throw new Error('Invalid request');
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk;
      if (Buffer.byteLength(body) > 8192) throw new Error('Request too large');
    }
    if (!client.isReady()) throw new Error('Discord not ready');
    res.end(JSON.stringify({ result: await publish(JSON.parse(body)) }));
  } catch (error) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: error instanceof ThreadMessageError ? error.message : 'Request rejected or Discord unavailable' }));
  }
});
server.requestTimeout = 10_000;

const socketAlreadyListening = await new Promise<boolean>((resolve, reject) => {
  const socket = createConnection(cfg.socketPath);
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') resolve(false);
    else if (error.code === 'ECONNREFUSED' && lstatSync(cfg.socketPath, { throwIfNoEntry: false })?.isSocket()) {
      try { unlinkSync(cfg.socketPath); resolve(false); } catch (cause) { reject(cause); }
    } else reject(error);
  });
});
if (socketAlreadyListening) throw new Error('Bridge already running');
server.listen(cfg.socketPath, () => chmodSync(cfg.socketPath, 0o600));
client.once(Events.ClientReady, () => void deliver());
setInterval(() => void deliver(), 15_000).unref();
try {
  await client.login(readSecret(cfg.tokenSource, 'Discord token'));
} catch (error) {
  if (!cfg.requireMention && error instanceof Error && error.message === 'Used disallowed intents') messageContentRejected();
  console.error('Discord login failed');
  process.exit(1);
}

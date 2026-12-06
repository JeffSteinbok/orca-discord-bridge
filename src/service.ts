/** Discord Gateway and owner-only socket service. Trusts the configured secrets and local Orca, and validates Discord interactions before signing. */
import { execFile } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, ComponentType,
  Events, GatewayIntentBits, MessageFlags, Partials,
} from 'discord.js';
import { fallbackOptions, renderCardBody } from './card-body.ts';
import { loadConfig, privateDirectory, storePath } from './config.ts';
import { ThreadMessageError } from './threads.ts';
import { allowedMentions, destinations } from './delivery.ts';
import { forwardDm, forwardGuild } from './inbound.ts';
import { readSecret } from './secrets.ts';
import { pendingAsk } from './orca.ts';
import { askHash, isEvent, itemNumber, lifetimeMs, openStore, recordClick, requestId, type Card } from './core.ts';

const cfg = loadConfig();
process.umask(0o077);
const db = openStore(storePath(cfg, 'cards.sqlite'));
const drop = privateDirectory(storePath(cfg, 'receipts'));
const key = createPrivateKey({ key: Buffer.from(readSecret(cfg.signingKeySource, 'signing key'), 'base64'), format: 'der', type: 'pkcs8' });
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 signing key');
if (!createPublicKey(key).equals(createPublicKey(readFileSync(cfg.publicKeyPath)))) {
  throw new Error('Signing key does not match the configured public key');
}
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
});
client.on(Events.MessageCreate, message => {
  const botId = client.user?.id;
  const forwarding = message.channel.type === ChannelType.DM
    ? forwardDm(message, cfg)
    : botId && forwardGuild(message, cfg, botId);
  if (forwarding) void forwarding.catch(() => console.error('Could not forward or acknowledge Discord message', message.id));
});
client.once(Events.ClientReady, ready => console.info('Discord connected as', ready.user.id));
const prefix = 'orca:v1:';

function buttons(request: string, url: string, options?: string[], decided = false) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    (options ?? fallbackOptions).map((label, index) =>
      new ButtonBuilder()
        .setCustomId(prefix + request + ':' + (options ? index : label.toLowerCase()))
        .setLabel(clip(label, 80))
        .setStyle(index === 0 ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(decided)),
  );
  if (!url) return [row];
  const other = new ButtonBuilder().setURL(url).setLabel(options ? 'Other: open in Orca' : 'Other').setStyle(ButtonStyle.Link);
  return row.components.length < 5
    ? [row.addComponents(other)]
    : [row, new ActionRowBuilder<ButtonBuilder>().addComponents(other)];
}

function clip(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

async function guildChannel(id: string) {
  const channel = await client.channels.fetch(id);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Expected a guild text channel');
  return channel;
}

const delivery = destinations(cfg, guildChannel, () => client.users.createDM(cfg.ownerId),
  id => client.channels.fetch(id));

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
  const { revision, structured, options: askOptions } = pendingAsk(cfg.orcaPath, item);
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
  if (!interaction.isButton() || !interaction.customId.startsWith(prefix)) return;
  const reject = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
  if (interaction.user.id !== cfg.ownerId) return reject('Not allowed');
  const [, , request, choice, extra] = interaction.customId.split(':');
  if (extra !== undefined || interaction.message.author.id !== client.user?.id) {
    return reject('Invalid card');
  }
  const embed = interaction.message.embeds[0];
  const stored = db.prepare('SELECT card FROM cards WHERE request = ?').get(request ?? '');
  if (!stored) return reject('Card unavailable');
  const card: Card = JSON.parse(String(stored.card));
  const expected = buttons(request, card.otherUrl, card.options);
  const rows = interaction.message.components;
  if (rows.length !== expected.length || !rows.every((row, i) => {
    const specs = expected[i].toJSON().components;
    return row.type === ComponentType.ActionRow && row.components.length === specs.length &&
      row.components.every((button, j) => {
        const spec = specs[j];
        return button.type === ComponentType.Button && button.style === spec.style &&
          button.label === ('label' in spec ? spec.label : null) && !button.disabled &&
          button.customId === ('custom_id' in spec ? spec.custom_id : null) &&
          button.url === ('url' in spec ? spec.url : null);
      });
  })) return reject('Invalid card');
  const { otherUrl } = card;
  let decision;
  try {
    decision = recordClick(db, {
      request, choice, app: interaction.applicationId, guild: interaction.guildId,
      channel: interaction.channelId, message: interaction.message.id, user: interaction.user.id,
      interaction: interaction.id, title: embed?.title ?? '', description: embed?.description ?? '',
      otherUrl,
    }, cfg, key, cfg.audit, Date.now());
  } catch {
    return reject('Card unavailable, changed, expired, or already decided');
  }
  await interaction.update({
    components: buttons(request, otherUrl, card.options, true),
    embeds: [{ title: card.title, description: card.description || undefined,
      footer: { text: `Orca item #${card.item} · ${decision.audit ? 'Audit · ' : ''}${clip(decision.optionLabel ?? (decision.choice === 'approve' ? 'Approved' : 'Held'), 80)}` } }],

  }).catch(() => reject('Decision recorded. The card could not be updated.'));
  void deliver();
});

let delivering = false;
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
        if (Date.now() < card.expires) {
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
        }
        db.prepare('UPDATE cards SET delivered = 1 WHERE request = ?').run(card.request);
      } catch {
        console.error('Receipt delivery will retry', card.request);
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
void deliver();
setInterval(() => void deliver(), 15_000).unref();
try {
  await client.login(readSecret(cfg.tokenSource, 'Discord token'));
} catch {
  console.error('Discord login failed');
  process.exit(1);
}

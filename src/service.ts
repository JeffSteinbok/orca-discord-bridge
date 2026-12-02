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
  Events, GatewayIntentBits, MessageFlags,
} from 'discord.js';
import { renderCardBody } from './card-body.ts';
import { loadConfig, privateDirectory, storePath } from './config.ts';
import { publicThread, publishThread, ThreadMessageError } from './threads.ts';
import { readSecret } from './secrets.ts';
import { currentAsk } from './orca.ts';
import { askHash, isEvent, itemNumber, lifetime, openStore, recordClick, requestId, type Card } from './core.ts';

const cfg = loadConfig();
process.umask(0o077);
const db = openStore(storePath(cfg, 'cards.sqlite'));
const drop = privateDirectory(storePath(cfg, 'receipts'));
const key = createPrivateKey({ key: Buffer.from(readSecret(cfg.signingKeySource, 'signing key'), 'base64'), format: 'der', type: 'pkcs8' });
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 signing key');
if (!createPublicKey(key).equals(createPublicKey(readFileSync(cfg.publicKeyPath)))) {
  throw new Error('Signing key does not match the configured public key');
}
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once(Events.ClientReady, ready => console.info('Discord connected as', ready.user.id));
const prefix = 'orca:v1:';
const allowedMentions = { parse: [] as [] };

function buttons(request: string, url: string, decided = false) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(prefix + request + ':approve').setLabel('Approve').setStyle(ButtonStyle.Success).setDisabled(decided),
    new ButtonBuilder().setCustomId(prefix + request + ':hold').setLabel('Hold').setStyle(ButtonStyle.Secondary).setDisabled(decided),
  );
  if (url) row.addComponents(new ButtonBuilder().setURL(url).setLabel('Other').setStyle(ButtonStyle.Link));
  return row;
}

async function codingChannel() {
  const channel = await client.channels.fetch(cfg.channelId);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Expected a guild text channel');
  return channel;
}

async function publish(input: Record<string, unknown>) {
  if (input.command === 'thread' || (input.command === 'post' && input.thread !== undefined)) {
    return publishThread(input, cfg.channelId, codingChannel, id => client.channels.fetch(id));
  }
  if (input.command === 'post') {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500) {
      throw new Error('Post must contain 1–500 characters');
    }
    return (await (await codingChannel()).send({ content: input.text, allowedMentions })).id;
  }
  const { item, askEventId, title, ask, why, itemUrl, links = [], thread, notifyText } = input;
  const validText = (v: unknown, max: number): v is string =>
    typeof v === 'string' && !!v.trim() && v.length <= max;
  const validUrl = (v: unknown): v is string =>
    typeof v === 'string' && /^https:\/\/[^\s<>]+$/i.test(v) && v.length <= 512 && URL.canParse(v);
  if (input.command !== 'card' || typeof item !== 'string' || !itemNumber(item) ||
      !isEvent(askEventId) || !validText(title, 220) || !validText(ask, 1500) || !validText(why, 750) ||
      (itemUrl !== undefined && !validUrl(itemUrl)) || !Array.isArray(links) || links.length > 3 || !links.every(validUrl)) {
    throw new Error('Invalid card input');
  }
  if (notifyText !== undefined &&
      (thread === undefined || !validText(notifyText, 500) || /[\r\n\u2028\u2029]/.test(notifyText))) {
    throw new Error('Notification must be one line of 1–500 characters for a thread card');
  }
  const revision = currentAsk(cfg.orcaPath, item);
  if (revision.askEventId !== askEventId || revision.askHash !== askHash(ask)) {
    throw new Error('Card does not match the current pending Orca ask');
  }
  const parent = await codingChannel();
  const channel = thread === undefined ? parent : await publicThread(thread, parent.id, id => client.channels.fetch(id));
  const request = requestId();
  const heading = `Item #${item} · ${title}`;
  const otherUrl = itemUrl ?? '';
  const description = renderCardBody(item, ask, why, otherUrl, links);
  if (description.length > 4096) throw new Error('Card description too long');
  const message = await channel.send({
    embeds: [{ title: heading, description, footer: { text: cfg.audit ? 'Audit · 30 minutes' : 'Expires in 30 minutes' } }],
    components: [buttons(request, otherUrl)], allowedMentions,
  });
  const card: Card = {
    ...revision, request, channel: channel.id, parentChannel: thread === undefined ? undefined : parent.id,
    title: heading, description, otherUrl,
    app: client.application!.id, guild: channel.guildId, message: message.id, expires: Date.now() + lifetime, audit: cfg.audit,
  };
  db.prepare('INSERT INTO cards (request, card) VALUES (?, ?)').run(request, JSON.stringify(card));
  let notified: boolean | undefined;
  if (typeof notifyText === 'string') {
    try {
      await parent.send({ content: `${notifyText} <${message.url}>`, allowedMentions });
      notified = true;
    } catch {
      console.error('Card posted but notification could not be confirmed', request);
      notified = false;
    }
  }
  return { notified, ...(thread === undefined ? {} : { url: message.url }), request, server: card.server, item, askEventId, message: message.id, expires: card.expires };
}

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isButton() || !interaction.customId.startsWith(prefix)) return;
  const reject = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
  if (interaction.user.id !== cfg.ownerId) return reject('Not allowed');
  const [, , request, choice, extra] = interaction.customId.split(':');
  if (extra !== undefined || !interaction.guildId || interaction.message.author.id !== client.user?.id) {
    return reject('Invalid card');
  }
  const embed = interaction.message.embeds[0];
  const [row] = interaction.message.components;
  const components = row?.type === ComponentType.ActionRow ? row.components : [];
  if (interaction.message.components.length !== 1) return reject('Invalid card');
  const other = components[2];
  const otherUrl = other?.type === ComponentType.Button ? other.url ?? '' : '';
  const expected = buttons(request, otherUrl).toJSON().components;
  if (components.length !== expected.length || !components.every((button, i) => {
    const spec = expected[i];
    return button.type === ComponentType.Button && button.style === spec.style &&
      button.label === ('label' in spec ? spec.label : null) && !button.disabled &&
      button.customId === ('custom_id' in spec ? spec.custom_id : null) &&
      button.url === ('url' in spec ? spec.url : null);
  })) return reject('Invalid card');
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
    components: [buttons(request, otherUrl, true)],
    embeds: [{ title: embed.title!, description: embed.description!,
      footer: { text: `${decision.audit ? 'Audit · ' : ''}${decision.choice === 'approve' ? 'Approved' : 'Held'}` } }],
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

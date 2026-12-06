#!/usr/bin/env node
/** Local CLI for card submission and receipt verification. Trusts the configured local Orca runtime and pinned signing key. */
import { createPublicKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { loadConfig, storePath } from './config.ts';
import { currentAsk, pendingAsk } from './orca.ts';
import { itemNumber, openStore, verifyReceipt } from './core.ts';

try {
  const [command, ...args] = process.argv.slice(2);
  const post = command === 'post' &&
    ((args.length === 1 && args[0] !== '--text') || (args.length === 2 && args[0] === '--text'));
  const dm = command === 'dm' && args.length === 2 && args[0] === '--text';
  const threadPost = command === 'post' && args.length === 4 && args[0] === '--thread' &&
    args[2] === '--text';
  const reply = command === 'reply' && args[0] === '--to' && args.at(-2) === '--text' &&
    (args.length === 4 || (args.length === 6 && args[2] === '--in'));
  const threadCreate = command === 'thread' && args.length === 4 && args[0] === '--name' && args[2] === '--text';
  const cardFile = command === 'card' && args.length === 1 && args[0] !== '--item';
  const [,, ...cardOptions] = args;
  const thread = cardOptions[0] === '--thread' ? cardOptions[1] : undefined;
  const notification = cardOptions.slice(2);
  const threadName = cardOptions[0] === '--thread-name' && cardOptions.length === 2 ? cardOptions[1] : undefined;
  const cardItem = command === 'card' && args[0] === '--item' && itemNumber(args[1]) &&
    (cardOptions.length === 0 || threadName || (thread && /^\d{17,20}$/.test(thread) &&
      (notification.length === 0 || (notification.length === 2 && notification[0] === '--notify-text'))));
  const verify = command === 'verify' && args.length === 1;
  if (!post && !dm && !threadPost && !threadCreate && !reply && !cardFile && !cardItem && !verify) {
    throw new Error('Usage: orca-discord post [--thread <key-or-id>] --text <text> | reply --to <messageId|threadId> [--in <channelId|threadId>] --text <text> | dm --text <text> | thread --name <name> --text <text> | card --item <number> [--thread <id> | --thread-name <name>] | card <card.json> | verify <receipt.json>');
  }
  const cfg = loadConfig();
  if (command === 'verify') {
    if (!statSync(args[0]).isFile() || statSync(args[0]).size > 8192) throw new Error('Invalid receipt file');
    process.umask(0o077);
    const key = createPublicKey(readFileSync(cfg.publicKeyPath));
    const db = openStore(storePath(cfg, 'verified.sqlite'));
    try {
      const receipt = verifyReceipt(db, readFileSync(args[0], 'utf8'), key, cfg, item => currentAsk(cfg.orcaPath, item), Date.now, cfg.botAddress);
      console.log(JSON.stringify({ ...receipt, audit: cfg.audit || receipt.audit }));
    } finally {
      db.close();
    }
  } else {
    let payload;
    if (post || dm) {
      payload = { command, text: args.at(-1) };
    } else if (reply) {
      payload = { command, to: args[1], in: args.length === 6 ? args[3] : undefined, text: args.at(-1) };
    } else if (threadPost) {
      payload = { command, thread: args[1], text: args[3] };
    } else if (threadCreate) {
      payload = { command, name: args[1], text: args[3] };
    } else if (cardItem) {
      const { revision, text } = pendingAsk(cfg.orcaPath, args[1]);
      payload = { command, item: revision.item, askEventId: revision.askEventId, ask: text, thread, threadName };
    } else {
      payload = { ...JSON.parse(readFileSync(args[0], 'utf8')), command };
    }
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > 8192) throw new Error('Request too large');
    const result = await new Promise((resolve, reject) => {
      const req = request({ socketPath: cfg.socketPath, method: 'POST', path: '/',
        headers: { 'Content-Length': Buffer.byteLength(body) } }, async res => {
        try {
          let response = '';
          for await (const chunk of res.setEncoding('utf8')) response += chunk;
          const data = JSON.parse(response);
          if (res.statusCode !== 200) throw new Error(data.error);
          resolve(data.result);
        } catch (error) {
          reject(error);
        }
      });
      req.setTimeout(20_000, () => req.destroy(new Error('Bridge timed out')));
      req.on('error', reject);
      req.end(body);
    });
    console.log(threadCreate ? result : JSON.stringify(result));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Bridge command failed');
  process.exitCode = 1;
}

#!/usr/bin/env node
import { createPublicKey } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { loadConfig, storePath } from './config.ts';
import { currentAsk } from './orca.ts';
import { openStore, verifyReceipt } from './core.ts';

try {
  const [command, ...args] = process.argv.slice(2);
  if (!['post', 'card', 'verify'].includes(command) || args.length !== 1) {
    throw new Error('Usage: orca-discord post <text> | card <card.json> | verify <receipt.json>');
  }
  const cfg = loadConfig();
  if (command === 'verify') {
    if (!statSync(args[0]).isFile() || statSync(args[0]).size > 8192) throw new Error('Invalid receipt file');
    process.umask(0o077);
    const key = createPublicKey(readFileSync(cfg.publicKeyPath));
    const db = openStore(storePath(cfg, 'verified.sqlite'));
    try {
      const receipt = verifyReceipt(db, readFileSync(args[0], 'utf8'), key, cfg, item => currentAsk(cfg.orcaPath, item));
      console.log(JSON.stringify({ ...receipt, audit: cfg.audit || receipt.audit }));
    } finally {
      db.close();
    }
  } else {
    const body = JSON.stringify(command === 'post'
      ? { command, text: args[0] }
      : { ...JSON.parse(readFileSync(args[0], 'utf8')), command });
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
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Bridge command failed');
  process.exitCode = 1;
}

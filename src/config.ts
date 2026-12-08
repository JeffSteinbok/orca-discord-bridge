/** Configuration and private state paths. The bridge user owns the configuration and bridge state. */
import { readFileSync, mkdirSync, lstatSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { SecretSource } from './secrets.ts';

export type Delivery = { delivery: 'channel'; channelId: string } |
  { delivery: 'dm'; channelId?: string };

export const defaultAckEmoji = '👀';

export type Config = Delivery & {
  ownerId: string; botAddress: string; socketPath: string;
  tokenSource: SecretSource; signingKeySource: SecretSource; publicKeyPath: string;
  ackEmoji: string; requireMention: boolean; typingTimeoutSeconds: number;
  orcaPath: string; audit: boolean; cardLifetimeHours: number; receiptRetentionDays: number;
};

function secretSource(cfg: Record<string, unknown>, field: string, legacyItem: string): SecretSource {
  if (!Object.hasOwn(cfg, field)) {
    const item = cfg[legacyItem];
    const account = Object.hasOwn(cfg, 'keychainAccount') ? cfg.keychainAccount : userInfo().username;
    if (typeof item === 'string' && item && typeof account === 'string' && account) {
      return { type: 'command', argv: [
        '/usr/bin/security', 'find-generic-password', '-w', '-a', account, '-s', item,
        join(homedir(), 'Library', 'Keychains', 'login.keychain-db'),
      ] };
    }
    throw new Error(`Missing or invalid ${field} or legacy Keychain settings`);
  }
  const source = cfg[field];
  if (source && typeof source === 'object' && 'type' in source) {
    if (source.type === 'env' && 'name' in source && typeof source.name === 'string' &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(source.name)) return { type: 'env', name: source.name };
    if (source.type === 'file' && 'path' in source && typeof source.path === 'string' &&
        !source.path.includes('\0') && isAbsolute(source.path)) return { type: 'file', path: source.path };
    if (source.type === 'command' && 'argv' in source && Array.isArray(source.argv) && source.argv[0] &&
        source.argv.every(arg => typeof arg === 'string' && !arg.includes('\0'))) {
      return { type: 'command', argv: source.argv as [string, ...string[]] };
    }
  }
  throw new Error(`Invalid ${field}`);
}

/** Read the bridge configuration and validate paths and identifiers. */
export function loadConfig(): Config {
  const path = process.env.ORCA_DISCORD_CONFIG ?? join(homedir(), '.orca', 'discord-bridge', 'config.json');
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('Invalid bridge config');
  for (const key of ['socketPath', 'publicKeyPath', 'orcaPath'] as const) {
    if (typeof cfg[key] !== 'string' || !isAbsolute(cfg[key])) throw new Error(`Invalid ${key}`);
  }
  const delivery = Object.hasOwn(cfg, 'delivery') ? cfg.delivery : 'channel';
  const validId = (value: unknown) => typeof value === 'string' && /^\d{17,20}$/.test(value);
  const socketLimit = process.platform === 'linux' ? 107 : 103;
  if (Buffer.byteLength(cfg.socketPath) > socketLimit || (delivery !== 'channel' && delivery !== 'dm') ||
      ((delivery === 'channel' || cfg.channelId !== undefined) && !validId(cfg.channelId)) ||
      !validId(cfg.ownerId) || !/^bot:[\w-]+$/.test(cfg.botAddress) ||
      typeof cfg.audit !== 'boolean') throw new Error('Invalid bridge config');
  const cardLifetimeHours = Object.hasOwn(cfg, 'cardLifetimeHours') ? cfg.cardLifetimeHours : 0.5;
  if (typeof cardLifetimeHours !== 'number' || !Number.isFinite(cardLifetimeHours) ||
      cardLifetimeHours <= 0 || cardLifetimeHours > 336) {
    throw new Error('Invalid cardLifetimeHours: expected a number greater than 0 and at most 336');
  }
  const { receiptRetentionDays = 90 } = cfg;
  if (!Number.isSafeInteger(receiptRetentionDays) || receiptRetentionDays < 1) {
    throw new Error('Invalid receiptRetentionDays: expected a positive whole number');
  }
  const { ackEmoji = defaultAckEmoji, requireMention = true, typingTimeoutSeconds = 180 } = cfg;
  if (typeof ackEmoji !== 'string' || !ackEmoji.trim()) throw new Error('Invalid ackEmoji: expected a nonempty emoji string');
  if (typeof requireMention !== 'boolean') throw new Error('Invalid requireMention: expected a boolean');
  if (!Number.isInteger(typingTimeoutSeconds) || typingTimeoutSeconds < 1 || typingTimeoutSeconds > 2_147_483) {
    throw new Error('Invalid typingTimeoutSeconds: expected a whole number of seconds from 1 to 2147483');
  }
  return {
    ...cfg, delivery, cardLifetimeHours, receiptRetentionDays, ackEmoji, requireMention, typingTimeoutSeconds,
    tokenSource: secretSource(cfg, 'tokenSource', 'tokenItem'),
    signingKeySource: secretSource(cfg, 'signingKeySource', 'signingKeyItem'),
  };
}

/** Create or validate an owner-only directory without accepting symlinks. */
export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) {
    throw new Error(`Expected an owner-only directory at ${path}`);
  }
  return path;
}

/** Resolve a state file inside the private socket directory. */
export function storePath(cfg: Config, file: string) {
  return join(privateDirectory(dirname(cfg.socketPath)), file);
}

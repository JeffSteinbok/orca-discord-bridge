/** Configuration and private state paths. The macOS account owns the configuration and bridge state. */
import { readFileSync, mkdirSync, lstatSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

export type Config = {
  channelId: string; ownerId: string; botAddress: string; socketPath: string;
  tokenItem: string; signingKeyItem: string; publicKeyPath: string; keychainAccount: string;
  orcaPath: string; audit: boolean;
};

/** Read the bridge configuration and validate paths and identifiers. */
export function loadConfig(): Config {
  const path = process.env.ORCA_DISCORD_CONFIG ?? join(homedir(), '.orca', 'discord-bridge', 'config.json');
  const cfg: Config = JSON.parse(readFileSync(path, 'utf8'));
  if (!Object.hasOwn(cfg, 'keychainAccount')) cfg.keychainAccount = userInfo().username;
  for (const key of ['socketPath', 'publicKeyPath', 'orcaPath'] as const) {
    if (typeof cfg[key] !== 'string' || !isAbsolute(cfg[key])) throw new Error(`Invalid ${key}`);
  }
  if (Buffer.byteLength(cfg.socketPath) > 103 || !/^\d{17,20}$/.test(cfg.channelId) ||
      !/^\d{17,20}$/.test(cfg.ownerId) || !/^bot:[\w-]+$/.test(cfg.botAddress) ||
      ![cfg.tokenItem, cfg.signingKeyItem, cfg.keychainAccount].every(x => typeof x === 'string' && x.length > 0) ||
      typeof cfg.audit !== 'boolean') throw new Error('Invalid bridge config');
  return cfg;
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

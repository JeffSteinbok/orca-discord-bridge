import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export type SecretSource =
  | { type: 'env'; name: string }
  | { type: 'file'; path: string }
  | { type: 'command'; argv: [string, ...string[]] };

function readSecretFile(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600) {
      throw new Error('Expected a regular file owned by the bridge user with mode 0600');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function readSecret(source: SecretSource, label: string): string {
  let value: string | undefined;
  switch (source.type) {
    case 'env':
      value = process.env[source.name];
      break;
    case 'file':
      try {
        value = readSecretFile(source.path);
      } catch {
        throw new Error(`Cannot read ${label} from file (expected a regular 0600 file owned by the bridge user)`);
      }
      break;
    case 'command': {
      const [command, ...args] = source.argv;
      const result = spawnSync(command, args, {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL',
      });
      if (result.status === 0) value = result.stdout;
      break;
    }
  }
  if (!value?.trim()) throw new Error(`Cannot read ${label} from ${source.type} source`);
  return value.trim();
}

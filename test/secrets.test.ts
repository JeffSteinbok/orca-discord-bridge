import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSecret } from '../src/secrets.ts';

test('environment source trims the value and requires a nonblank variable', (t) => {
  const source = { type: 'env', name: 'ORCA_DISCORD_TEST_SECRET' } as const;
  const previous = process.env[source.name];
  t.after(() => {
    if (previous === undefined) delete process.env[source.name];
    else process.env[source.name] = previous;
  });
  process.env[source.name] = ' test-value\n';
  assert.equal(readSecret(source, 'token'), 'test-value');
  process.env[source.name] = '  ';
  assert.throws(() => readSecret(source, 'token'), /env source/);
  delete process.env[source.name];
  assert.throws(() => readSecret(source, 'token'), /env source/);
});

test('file source requires a private regular file and rejects symlinks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-secret-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'secret');
  const link = join(dir, 'link');
  writeFileSync(path, 'test-value\n', { mode: 0o600 });
  assert.equal(readSecret({ type: 'file', path }, 'signing key'), 'test-value');
  symlinkSync(path, link);
  assert.throws(() => readSecret({ type: 'file', path: link }, 'signing key'), /regular 0600 file/);
  chmodSync(path, 0o644);
  assert.throws(() => readSecret({ type: 'file', path }, 'signing key'), /regular 0600 file/);
});

test('command source captures stdout without shell interpretation', () => {
  assert.equal(readSecret({ type: 'command', argv: [
    process.execPath, '-e', 'console.log(process.argv[1])', 'value with spaces; $HOME',
  ] }, 'token'), 'value with spaces; $HOME');

  assert.throws(() => readSecret({ type: 'command', argv: [
    process.execPath, '-e', 'console.log("private stdout"); console.error("private stderr"); process.exit(1)',
  ] }, 'token'), { message: 'Cannot read token from command source' });
});

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/core.ts';
import { dayMs, pruneExpiredState } from '../src/retention.ts';

test('prunes expired state and files while preserving current receipts and pending feedback', t => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-retention-'));
  const drop = join(dir, 'receipts');
  mkdirSync(drop);
  const cardsPath = join(dir, 'cards.sqlite');
  const cards = openStore(cardsPath);
  const verifier = openStore(join(dir, 'verified.sqlite'));
  t.after(() => {
    verifier.close();
    cards.close();
    rmSync(dir, { recursive: true, force: true });
  });
  verifier.prepare('ATTACH DATABASE ? AS bridge').run(cardsPath);

  const now = 100 * dayMs;
  const cutoff = now - 90 * dayMs;
  const old = 'a'.repeat(32);
  const recent = 'b'.repeat(32);
  const active = 'c'.repeat(32);
  const unmatched = 'd'.repeat(32);
  const pending = 'e'.repeat(32);
  const insertCard = cards.prepare('INSERT INTO cards (request, card, receipt) VALUES (?, ?, ?)');
  const insertConsumed = verifier.prepare('INSERT INTO consumed VALUES (?, ?)');
  const insertFeedback = verifier.prepare('INSERT INTO verification_feedback VALUES (?, ?, ?, ?)');
  for (const [request, expires] of [[old, cutoff - 1], [recent, cutoff], [active, now + 1]] as const) {
    const payload = JSON.stringify({ expires });
    insertCard.run(request, payload, 'signed receipt fixture');
    insertConsumed.run(request, request);
    insertFeedback.run(request, payload, 'Verified', 1);
    writeFileSync(join(drop, request + '.json'), 'receipt fixture');
  }
  insertConsumed.run(unmatched, unmatched);
  insertFeedback.run(pending, JSON.stringify({ expires: cutoff - 1 }), 'Verified', 0);
  writeFileSync(join(drop, old + '.json.tmp'), 'temporary receipt fixture');

  pruneExpiredState(verifier, drop, cutoff);
  pruneExpiredState(verifier, drop, cutoff);
  assert.deepEqual(cards.prepare('SELECT request FROM cards ORDER BY request').all().map(row => row.request), [recent, active]);
  assert.deepEqual(verifier.prepare('SELECT request FROM consumed ORDER BY request').all().map(row => row.request), [old, recent, active, unmatched]);
  assert.deepEqual(verifier.prepare('SELECT request FROM verification_feedback ORDER BY request').all().map(row => row.request), [recent, active, pending]);
  assert.equal(existsSync(join(drop, old + '.json')), false);
  assert.equal(existsSync(join(drop, old + '.json.tmp')), false);
  assert.equal(existsSync(join(drop, recent + '.json')), true);
  assert.equal(existsSync(join(drop, active + '.json')), true);
});

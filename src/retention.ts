import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isRequest } from './core.ts';

export const dayMs = 24 * 60 * 60 * 1000;

/** Prune across the verifier and its attached bridge database in one transaction. */
export function pruneExpiredState(db: DatabaseSync, drop: string, cutoff: number) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const cards = db.prepare(`
      SELECT request FROM bridge.cards
      WHERE json_type(card, '$.expires') = 'integer' AND json_extract(card, '$.expires') < ?
    `).all(cutoff);
    const deleteCard = db.prepare('DELETE FROM bridge.cards WHERE request = ?');
    // Preserve legacy replay markers when no stored receipt establishes their expiry.
    const deleteConsumed = db.prepare(`
      DELETE FROM consumed WHERE request = ? AND EXISTS (
        SELECT 1 FROM bridge.cards WHERE request = consumed.request AND receipt IS NOT NULL
      )
    `);
    for (const { request } of cards) {
      if (typeof request !== 'string' || !isRequest(request)) continue;
      for (const suffix of ['.json', '.json.tmp']) {
        try {
          unlinkSync(join(drop, request + suffix));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      deleteConsumed.run(request);
      deleteCard.run(request);
    }
    db.prepare(`
      DELETE FROM verification_feedback WHERE delivered = 1
        AND json_type(receipt, '$.expires') = 'integer' AND json_extract(receipt, '$.expires') < ?
    `).run(cutoff);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Card binding, Ed25519 receipts and SQLite replay protection. Validates untrusted input against local policy, state and the pinned key. */
import { createHash, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** Convert configured hours to a positive integer for receipt timestamps. */
export const lifetimeMs = (hours: number) => Math.ceil(hours * 60 * 60 * 1000);
const domain = 'orca-discord-approval/v2\n';
/** Generate a cryptographically random ID for a new card. */
export const requestId = () => randomBytes(16).toString('hex');
/** Hash the exact Orca question text, including its rendered choices. */
export const askHash = (ask: string) => createHash('sha256').update(ask).digest('hex');

export type Choice = 'approve' | 'hold';
export type AskRevision = { server: string; item: string; askEventId: string; askHash: string };
export type Card = AskRevision & {
  request: string; channel?: string; parentChannel?: string; title: string; description: string;
  options?: string[]; fallback?: boolean;
  otherUrl: string; app: string; guild: string | null; message: string; expires: number; audit: boolean;
};
export type Click = {
  request: string; choice: string; app: string; guild: string | null; channel: string;
  message: string; user: string; interaction: string; title: string; description: string;
  otherUrl: string;
};
export type Policy = { audit?: boolean; delivery?: 'channel' | 'dm'; channelId?: string; ownerId: string; cardLifetimeHours: number };
export type Receipt = AskRevision & {
  v: 2; request: string; choice?: Choice; optionIndex?: number; optionLabel?: string;
  app: string; guild: string | null; channel: string; message: string; user: string;
  interaction: string; thread?: string; time: number; expires: number; audit: boolean;
};

export function sameAsk(a: AskRevision, b: AskRevision) {
  return a.server === b.server && a.item === b.item && a.askEventId === b.askEventId && a.askHash === b.askHash;
}

// Fixed field order, UTF-8, compact JSON and integer millisecond timestamps.
function canonical(p: Receipt) {
  return JSON.stringify({
    v: p.v, request: p.request, server: p.server, item: p.item, askEventId: p.askEventId,
    askHash: p.askHash, choice: p.choice, optionIndex: p.optionIndex, optionLabel: p.optionLabel,
    app: p.app, guild: p.guild, channel: p.channel, message: p.message, user: p.user,
    interaction: p.interaction, thread: p.thread, time: p.time, expires: p.expires, audit: p.audit,
  });
}
const snowflake = (value: string) => typeof value === 'string' && /^\d{17,20}$/.test(value);
/** Recognize a positive Orca item number supported by the bridge. */
export const itemNumber = (value: string) => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value);
/** Recognize the lowercase hexadecimal card ID format. */
export const isRequest = (value: string) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
/** Recognize an Orca runtime UUID. */
export const isServer = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
/** Recognize an Orca item event identifier. */
export const isEvent = (value: unknown): value is string => typeof value === 'string' && /^e[1-9]\d*$/.test(value);
const isChoice = (value: unknown): value is Choice => value === 'approve' || value === 'hold';

/** Open SQLite and initialize the card outbox and receipt replay tables. */
export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS cards (
      request TEXT PRIMARY KEY, card TEXT NOT NULL, receipt TEXT, delivered INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS consumed (
      request TEXT PRIMARY KEY, interaction TEXT UNIQUE NOT NULL
    );
    CREATE TABLE IF NOT EXISTS verification_feedback (
      request TEXT PRIMARY KEY, receipt TEXT NOT NULL, status TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS cards_pending_receipts ON cards(request)
      WHERE receipt IS NOT NULL AND delivered = 0;
    CREATE INDEX IF NOT EXISTS feedback_pending ON verification_feedback(request) WHERE delivered = 0;
  `);
  return db;
}

/** Bind an owner click to its stored card and atomically save the signed receipt. */
export function recordClick(db: DatabaseSync, click: Click, policy: Policy, key: KeyObject, audit: boolean, now: number) {
  if (click.user !== policy.ownerId) throw new Error('Not allowed');
  if (!isRequest(click.request)) throw new Error('Invalid button');
  const row = db.prepare('SELECT card, receipt FROM cards WHERE request = ?').get(click.request);
  if (!row || row.receipt) throw new Error('Card unavailable or already decided');
  const card: Card = JSON.parse(String(row.card));
  const parent = card.guild === null ? card.channel : policy.channelId;
  if (!parent || click.channel !== (card.channel ?? parent) ||
      (card.guild === null
        ? policy.delivery !== 'dm' || card.parentChannel !== undefined
        : (card.parentChannel ?? click.channel) !== parent)) throw new Error('Not allowed');
  if (!isServer(card.server) || !isEvent(card.askEventId)) throw new Error('Card has no Orca ask revision');
  if (now >= card.expires) throw new Error('Card expired');
  if (card.expires - now > lifetimeMs(policy.cardLifetimeHours)) {
    throw new Error('Card exceeds the configured lifetime');
  }
  if (card.app !== click.app || card.guild !== click.guild || card.message !== click.message ||
      card.title !== click.title || card.description !== click.description || card.otherUrl !== click.otherUrl) {
    throw new Error('Card does not match');
  }
  const optionIndex = card.options && /^[0-4]$/.test(click.choice) ? Number(click.choice) : undefined;
  const optionLabel = optionIndex === undefined ? undefined : card.options?.[optionIndex];
  const choice = card.options
    ? card.fallback && optionLabel ? (optionIndex === 0 ? 'approve' : 'hold') : undefined
    : isChoice(click.choice) ? click.choice : undefined;
  if (optionLabel === undefined && choice === undefined) throw new Error('Invalid button');
  const receipt: Receipt = {
    v: 2, request: card.request, server: card.server, item: card.item, askEventId: card.askEventId,
    askHash: card.askHash,
    ...(choice === undefined ? {} : { choice }),
    ...(optionLabel === undefined ? {} : { optionIndex, optionLabel }),
    app: card.app, guild: card.guild, channel: parent, message: card.message,
    user: click.user, interaction: click.interaction,
    ...(card.parentChannel === undefined ? {} : { thread: click.channel }), time: now, expires: card.expires, audit: audit || card.audit,
  };
  const payload = canonical(receipt);
  const sig = sign(null, Buffer.from(domain + payload), key).toString('base64url');
  const envelope = JSON.stringify({ payload: Buffer.from(payload).toString('base64url'), sig });
  const result = db.prepare('UPDATE cards SET receipt = ? WHERE request = ? AND receipt IS NULL')
    .run(envelope, card.request);
  if (result.changes !== 1) throw new Error('Card already decided');
  return receipt;
}

/** Verify a signed receipt against the current ask and consume it exactly once. */
export function verifyReceipt(db: DatabaseSync, envelope: string, key: KeyObject, policy: Policy,
  getCurrentAsk: (item: string) => AskRevision, clock = Date.now, botAddress?: string): Receipt {
  if (envelope.length > 8192 || key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid receipt');
  const { payload, sig } = JSON.parse(envelope);
  if (typeof payload !== 'string' || !/^[\w-]+$/.test(payload) ||
      typeof sig !== 'string' || !/^[\w-]{86}$/.test(sig)) throw new Error('Invalid envelope');
  const raw = Buffer.from(payload, 'base64url').toString('utf8');
  if (!verify(null, Buffer.from(domain + raw), key, Buffer.from(sig, 'base64url'))) {
    throw new Error('Invalid signature');
  }
  const p: Receipt = JSON.parse(raw);
  const now = clock();
  if (raw !== canonical(p) || p.v !== 2 || !isRequest(p.request) || !itemNumber(p.item) ||
      !isServer(p.server) || !isEvent(p.askEventId) ||
      !/^[a-f0-9]{64}$/.test(p.askHash) || (p.choice !== undefined && !isChoice(p.choice)) ||
      (p.optionIndex === undefined
        ? p.optionLabel !== undefined || p.choice === undefined
        : !Number.isInteger(p.optionIndex) || p.optionIndex < 0 || p.optionIndex > 4 ||
          typeof p.optionLabel !== 'string' || !p.optionLabel.trim()) ||
      typeof p.audit !== 'boolean' ||
      ![p.app, p.channel, p.message, p.user, p.interaction].every(snowflake) ||
      (p.guild === null ? policy.delivery !== 'dm' || p.thread !== undefined
        : !snowflake(p.guild) || p.channel !== policy.channelId) ||
      (p.thread !== undefined && (!snowflake(p.thread) || p.thread === p.channel)) ||
      p.user !== policy.ownerId ||
      !Number.isSafeInteger(p.time) || !Number.isSafeInteger(p.expires) || p.time > now ||
      p.expires <= p.time || p.expires - p.time > lifetimeMs(policy.cardLifetimeHours)) {
    throw new Error('Invalid or expired receipt');
  }
  const reject = (reason: string) => {
    if (botAddress) queueVerificationFeedback(db, p, `Rejected: ${reason}`, policy.audit, false);
    throw new Error(reason);
  };
  if (now >= p.expires) return reject('Invalid or expired receipt');
  let current;
  try {
    current = getCurrentAsk(p.item);
  } catch (error) {
    return reject(error instanceof Error ? error.message : 'Could not read the current Orca ask');
  }
  if (!sameAsk(current, p)) return reject('Receipt does not match the current pending Orca ask');

  if (clock() >= p.expires) return reject('Receipt expired');
  // The single SQLite statement commits consumption before feedback is attempted.
  if (db.prepare('INSERT OR IGNORE INTO consumed VALUES (?, ?)').run(p.request, p.interaction).changes !== 1) {
    throw new Error('Receipt already used');
  }
  if (botAddress) queueVerificationFeedback(db, p, `Verified by ${botAddress}.`, policy.audit, true);
  return p;
}

export function queueVerificationFeedback(db: DatabaseSync, receipt: Receipt, status: string,
  audit: boolean | undefined, verified: boolean) {
  try {
    db.prepare(`
      INSERT INTO verification_feedback (request, receipt, status)
      SELECT ?, ?, ?
      WHERE ? OR NOT EXISTS (SELECT 1 FROM consumed WHERE request = ? OR interaction = ?)
      ON CONFLICT(request) DO UPDATE SET receipt = excluded.receipt, status = excluded.status, delivered = 0
      WHERE verification_feedback.status <> excluded.status
    `).run(receipt.request, JSON.stringify({ ...receipt, audit: receipt.audit || audit === true }), status,
      Number(verified), receipt.request, receipt.interaction);
  } catch {
    console.error('Could not queue Discord verification feedback', receipt.request);
  }
}

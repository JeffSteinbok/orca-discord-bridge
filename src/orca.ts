/** Read-only adapter for the trusted local Orca CLI. Extracts a snapshot of the current ask revision. */
import { execFileSync } from 'node:child_process';
import { askHash, isEvent, isServer, type AskRevision } from './core.ts';

/** Read the current pending question, including choices in Orca’s canonical text. */
export function pendingAsk(orcaPath: string, item: string) {
  let response;
  try {
    response = JSON.parse(execFileSync(orcaPath, [
      'bot', 'item', 'show', item, '--environment', 'local', '--json',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500, maxBuffer: 8 * 1024 * 1024 }));
  } catch {
    throw new Error('Could not read the current Orca ask');
  }
  const current = response?.result?.item;
  const question = current?.question;
  const server = response?._meta?.runtimeId;
  if (response?.ok !== true || !isServer(server) || String(current?.number) !== item ||
      current?.status !== 'needs_you' || !isEvent(question?.eventId) || typeof question.text !== 'string') {
    throw new Error('Item has no verifiable pending Orca ask');
  }
  const revision: AskRevision = { server, item, askEventId: question.eventId, askHash: askHash(question.text) };
  const title = typeof current.title === 'string' && current.title.trim() ? current.title.trim() : 'Pending approval';
  return { revision, title: title.slice(0, 220), text: question.text as string };
}

/** Return the binding used to match cards and receipts to a pending ask. */
export function currentAsk(orcaPath: string, item: string): AskRevision {
  return pendingAsk(orcaPath, item).revision;
}

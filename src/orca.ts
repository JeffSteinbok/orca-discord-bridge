/** Read-only adapter for the trusted local Orca CLI. Extracts a snapshot of the current ask revision. */
import { execFileSync } from 'node:child_process';
import { splitAsk } from './card-body.ts';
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
  const event = Array.isArray(response.result.events)
    ? response.result.events.find((entry: { id?: string }) => entry.id === question.eventId)
    : undefined;
  const questions = event?.data?.ask?.questions;
  const rendered = splitAsk(question.text);
  const selected = Array.isArray(questions)
    ? questions.find(entry => typeof entry?.prompt === 'string' && entry.prompt.trim() === rendered.question)
    : undefined;
  const context = event?.data?.ask?.context;
  const structured = selected ? { prompt: selected.prompt as string, context: typeof context === 'string' ? context : undefined } : undefined;
  const options: string[] = Array.isArray(selected?.options)
    ? selected.options.map((option: { label?: unknown }) => option?.label).filter((label: unknown): label is string => typeof label === 'string' && !!label.trim())
    : rendered.options;
  return { revision, text: question.text as string, structured, options };
}

/** Return the binding used to match cards and receipts to a pending ask. */
export function currentAsk(orcaPath: string, item: string): AskRevision {
  return pendingAsk(orcaPath, item).revision;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderCardBody } from '../src/card-body.ts';

test('renders the prompt and context without custom option bullets', () => {
  const question = 'Build it?';
  const context = 'Review the changes.\n- Read the diff';
  const ask = `${context}\n\n${question}\n   - Yes, build it\n   - Not now`;
  const expected = { question, description: context };
  assert.deepEqual(renderCardBody(ask, { prompt: question, context }), expected);
  assert.deepEqual(renderCardBody(ask), expected);
});

test('suppresses repeated context and generic filler and retains supplied references', () => {
  assert.deepEqual(
    renderCardBody('Restart?', { prompt: 'Restart?', context: 'Restart?' },
      'A decision is pending in Orca.', ['https://example.com/pr']),
    { question: 'Restart?', description: '<https://example.com/pr>' },
  );
  assert.deepEqual(renderCardBody('Restart?'), { question: 'Restart?', description: '' });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderCardBody } from '../src/card-body.ts';

test('card body preserves context, question, and links while removing button choices', () => {
  for (const choices of ['   - Approve\n   - Hold', '• Hold\r\n• Approve']) {
    const ask = `Review the changes.\n- Read the diff\n\nReady to deploy?\n\n${choices}\n\n`;
    assert.equal(
      renderCardBody('42', ask, '\nA reviewed change.\n\n', 'https://example.com/item', ['https://example.com/pr']),
      'Review the changes.\n- Read the diff\n\nReady to deploy?\n\n**Why:** A reviewed change.\n\n' +
        '<https://example.com/item>\n<https://example.com/pr>',
    );
  }
});

test('card body keeps other lists and includes a reference when there is no item URL', () => {
  const ask = 'What should we do?\n- Approve\n- Hold for review';
  assert.equal(
    renderCardBody('42', ask, 'A decision is pending.', '', []),
    `${ask}\n\n**Why:** A decision is pending.\n\nOpen item #42 in Orca`,
  );
});

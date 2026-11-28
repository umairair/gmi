import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedbackText, parseFeedback } from './feedback.ts';

test('feedback: the framed text round-trips, and ordinary steering is not feedback', () => {
  const t = feedbackText('playtest', 'It froze at night.\n\nThen it hid in a hole.', 'after the playtest of 360fe29 started 2026-11-28 04:40 UTC');
  assert.match(t, /^Founder feedback \[playtest · after the playtest of 360fe29/);
  assert.match(t, /playtest-feedback\/SKILL\.md/);
  assert.deepEqual(parseFeedback(t), { kind: 'playtest', context: 'after the playtest of 360fe29 started 2026-11-28 04:40 UTC', text: 'It froze at night.\n\nThen it hid in a hole.' });
  assert.deepEqual(parseFeedback(feedbackText('idea', 'build a farm', null)), { kind: 'idea', context: null, text: 'build a farm' });
  assert.equal(parseFeedback('Founder steering: go faster'), null);
  assert.equal(parseFeedback('Founder feedback [weird]:\nx\n\n— How to handle it: y'), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitWait, parseFounderItems } from './runner-lib.ts';

test('founder items come only from the "Founder input wanted" section', () => {
  const s = '## Next\n- [decision] not this one\n## Founder input wanted\n- [playtest] Swim build ready: npm run bot\n- [Decision] pick a provider\nplain text\n## Open branches\n- [blocked] not this either\n';
  assert.deepEqual(parseFounderItems(s), [{ kind: 'playtest', text: 'Swim build ready: npm run bot' }, { kind: 'decision', text: 'pick a provider' }]);
  assert.deepEqual(parseFounderItems('## Founder input wanted\nNone pending.\n'), []);
});

test('usage-limit waits: epoch, clock time, backoff, and ordinary errors', () => {
  const now = new Date('2026-11-26T14:00:00');
  assert.equal(limitWait('Claude AI usage limit reached|' + Math.floor(now.getTime() / 1000 + 3600), 0, now), 3600_000 + 120_000);
  assert.equal(limitWait("You've hit your limit · resets 3pm", 0, now), 3600_000 + 120_000);
  assert.equal(limitWait('5-hour limit reached, resets 1pm', 0, now), 23 * 3600_000 + 120_000); // tomorrow
  assert.equal(limitWait('rate limit exceeded', 1, now), 60 * 60_000);
  assert.equal(limitWait('TypeError: x is undefined', 0, now), null);
});

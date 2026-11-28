import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criteriaDelta, emptyCriteriaState, limitWait, parseCriteria, parseFounderItems, recordMission, reviewDue, streamEvent, stuckNote } from './runner-lib.ts';

const roadmap = (a: string, b: string) => `### A8 — Initiative\n- **Acceptance criteria:**\n  - [${a}] Dragon Run on 5 seeds. (auto) [P1] ${b}\n  - [ ] Feels shared. (founder) [P1]\n### A11 — Control\n  - [ ] Untagged line (auto)\n`;

test('criteria: keyed by milestone and wording, founder and untagged lines left out', () => {
  assert.deepEqual(parseCriteria(roadmap(' ', 'Progress: 2/7.')).map((c) => [c.key, c.ticked]), [['A8: Dragon Run on 5 seeds.', false]]);
  assert.deepEqual(criteriaDelta(roadmap(' ', 'Progress: 2/7.'), roadmap(' ', 'Progress: 3/7.')), { ticked: [], workedUnmet: ['A8: Dragon Run on 5 seeds.'] });
  assert.deepEqual(criteriaDelta(roadmap(' ', 'Progress: 3/7.'), roadmap('x', 'Met: 5/5.')), { ticked: ['A8: Dragon Run on 5 seeds.'], workedUnmet: [] });
  assert.deepEqual(criteriaDelta(roadmap(' ', 'same'), roadmap(' ', 'same')), { ticked: [], workedUnmet: [] });
});

test('three unmet attempts give a stuck note; a tick clears it and feeds the review', () => {
  let s = emptyCriteriaState();
  for (let i = 1; i <= 3; i++) s = recordMission(s, roadmap(' ', `try ${i}`), roadmap(' ', `try ${i + 1}`), `c${i}`);
  assert.equal(s.attempts['A8: Dragon Run on 5 seeds.'], 3);
  assert.match(stuckNote(s) ?? '', /Dragon Run on 5 seeds\." \(3 sessions\)/);
  assert.equal(reviewDue(s, 3), false); // nothing ticked yet
  s = recordMission(s, roadmap(' ', 'try 4'), roadmap('x', 'met'), 'c4');
  assert.deepEqual(s.attempts, {});
  assert.equal(stuckNote(s), null);
  assert.deepEqual([s.tickedSinceReview, s.missionsSinceReview, s.reviewBase], [['A8: Dragon Run on 5 seeds.'], 4, 'c1']);
  assert.equal(reviewDue(s, 5), false);
  assert.equal(reviewDue(s, 4), true);
  assert.equal(reviewDue(s, 0), false);
});

test('stream-json lines: the result, the last tool used, and junk', () => {
  assert.deepEqual(streamEvent('{"type":"result","num_turns":3}').result, { type: 'result', num_turns: 3 });
  assert.equal(streamEvent('{"type":"assistant","message":{"content":[{"type":"text"},{"type":"tool_use","name":"Bash"}]}}').what, 'tool Bash');
  assert.equal(streamEvent('{"type":"user","message":{"content":[]}}').what, 'user');
  assert.deepEqual(streamEvent('not json'), {});
});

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

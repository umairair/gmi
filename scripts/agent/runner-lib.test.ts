import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  criteriaDelta, dayUse, emptyCriteriaState, INPUT_GRACE_MS, scheduleGate, inputEcho, inputResult, inputSent, inputShouldClose, isLimitResult, limitWait, liveInput,
  parseCriteria, parseFounderItems, recordMission, reviewDue, stampLine, streamEvent, stuckNote,
} from './runner-lib.ts';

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
  assert.equal(streamEvent('{"type":"user","message":{"content":[]}}').userText, undefined); // a tool result, not an echo
  assert.equal(streamEvent('{"type":"user","message":{"role":"user","content":"steer me"}}').userText, 'steer me');
  const a = streamEvent('{"type":"assistant","message":{"id":"msg_1","usage":{"output_tokens":42},"content":[{"type":"text"}]}}');
  assert.deepEqual([a.what, a.msgId, a.outputTokens], ['assistant', 'msg_1', 42]);
  assert.deepEqual(streamEvent('not json'), {});
  assert.deepEqual(streamEvent('null'), {});
});

test('transcript lines get the runner time stamped in, and stay valid JSON', () => {
  const at = '2026-11-27T10:00:00.000Z';
  assert.deepEqual(JSON.parse(stampLine('{"type":"system","subtype":"init"}', at)), { _at: at, type: 'system', subtype: 'init' });
  assert.deepEqual(JSON.parse(stampLine('{}', at)), { _at: at });
  assert.deepEqual(JSON.parse(stampLine('{ }', at)), { _at: at });
  assert.equal(stampLine('plain text', at), 'plain text');
});

test('live input: stdin closes on a result unless a steering message is unconfirmed, then after its echo and the next result', () => {
  // Nothing sent: the first result closes stdin.
  assert.equal(inputShouldClose(inputResult(liveInput(), 0), 0), true);
  // Sent and echoed during the turn: the result closes stdin.
  let s = inputSent(liveInput(), 'a', 'msg A');
  let e = inputEcho(s, 'msg A'); s = e.s;
  assert.equal(e.key, 'a');
  assert.equal(inputShouldClose(inputResult(s, 10), 10), true);
  // Sent just before the result: stay open; the echo starts a new turn, so wait for the next result.
  s = inputResult(inputSent(liveInput(), 'b', 'msg B'), 100);
  assert.equal(inputShouldClose(s, 100), false);
  assert.equal(inputEcho(s, 'unrelated (the prompt echo)').key, null);
  e = inputEcho(s, 'msg B'); s = e.s;
  assert.equal(e.key, 'b');
  assert.equal(inputShouldClose(s, 100 + INPUT_GRACE_MS * 2), false); // the new turn is running
  assert.equal(inputShouldClose(inputResult(s, 500), 500), true);
  // Never echoed: close after the grace period; the message stays outstanding (undelivered).
  s = inputResult(inputSent(liveInput(), 'c', 'msg C'), 1000);
  assert.equal(inputShouldClose(s, 1000 + INPUT_GRACE_MS - 1), false);
  assert.equal(inputShouldClose(s, 1000 + INPUT_GRACE_MS), true);
  assert.deepEqual(s.outstanding.map((o) => o.key), ['c']);
  assert.equal(inputShouldClose({ ...s, closed: true }, 1000 + INPUT_GRACE_MS), false);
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

test('usage-limit results: only error results whose text names a limit', () => {
  assert.equal(isLimitResult({ type: 'result', is_error: true, subtype: 'success', result: 'Claude AI usage limit reached|1764000000' }), true);
  assert.equal(isLimitResult({ type: 'result', is_error: false, result: 'Fixed the rate limit handling in the bot' }), false);
  assert.equal(isLimitResult({ type: 'result', is_error: true, subtype: 'error_max_turns' }), false);
});

test('schedule gate: quiet hours (incl. across midnight), daily budget and session cap', () => {
  const off = { quietFrom: 0, quietTo: 0, dailyBudgetUsd: 0, maxSessionsPerDay: 0 };
  const t = (h: number) => new Date(2026, 10, 28, h, 30);
  assert.equal(scheduleGate(off, { costUsd: 999, sessions: 99 }, t(3)), null);
  const night = { ...off, quietFrom: 23, quietTo: 7 };
  assert.equal(scheduleGate(night, { costUsd: 0, sessions: 0 }, t(12)), null);
  assert.equal(scheduleGate(night, { costUsd: 0, sessions: 0 }, t(3))?.until.getHours(), 7);
  const late = scheduleGate(night, { costUsd: 0, sessions: 0 }, t(23));
  assert.deepEqual([late?.until.getDate(), late?.until.getHours()], [29, 7]);
  assert.match(scheduleGate({ ...off, dailyBudgetUsd: 50 }, { costUsd: 51, sessions: 3 }, t(12))?.reason ?? '', /budget/);
  assert.equal(scheduleGate({ ...off, dailyBudgetUsd: 50 }, { costUsd: 49, sessions: 3 }, t(12)), null);
  assert.match(scheduleGate({ ...off, maxSessionsPerDay: 3 }, { costUsd: 0, sessions: 3 }, t(12))?.reason ?? '', /session cap/);
  const use = dayUse([{ startedAt: t(1).toISOString(), costUsd: 2 }, { startedAt: t(9).toISOString() }, { startedAt: new Date(2026, 10, 27, 23).toISOString(), costUsd: 5 }], t(12));
  assert.deepEqual(use, { sessions: 2, costUsd: 2 });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, activeCriteria, computeStats, matchFiles, mergeSessions, parseStatusDoc, parseStatusLog, withLiveSession } from './data.ts';
import type { LiveSession, SessionRecord } from '../runner-control.ts';

// status.log stamps are local time; files and records are UTC ISO. Build both from local dates so this passes in any TZ.
const local = (d: number, h: number, m: number, s = 0, ms = 0) => new Date(2026, 10, d, h, m, s, ms);
const iso = (d: number, h: number, m: number) => local(d, h, m).toISOString();
const fileName = (at: Date, n: number, ext = 'json') => `${at.toISOString().replace(/[:.]/g, '-')}-s${n}.${ext}`;

const LOG = `2026-11-26 16:01  runner started (pid 32824, handoff verification: 2 sessions, HEAD 708f6f6)
2026-11-26 16:01  ALERT [playtest ready] Swimming: playtest B (\`--arena pool\`).
2026-11-26 16:01  session 1 start (handoff check) at 708f6f6
2026-11-26 16:02  runner stopped (SIGINT)
2026-11-26 16:04  runner started (pid 34721, until stopped, HEAD f58dff4)
2026-11-26 16:04  session 1 start at f58dff4
2026-11-26 17:41  session 1 end: 97 min, 2 turns, 10 commit(s), handoff ok: Done: main matches origin: fine
2026-11-26 17:41  session 2 start at 5c27e45
2026-11-26 18:16  session 2 end: 35 min, ? turns, 2 commit(s), handoff ok, session error:
2026-11-26 18:16  session 3 start (recovery) at f80ef1c
2026-11-26 18:19  session hit a usage limit after 3 min: waiting 120 min (You've hit your limit · resets 8pm)
2026-11-26 20:21  session 3 start (recovery) at f80ef1c
2026-11-26 20:40  session 1: silent for 21 min after tool Monitor; stopping it as hung
2026-11-26 20:41  session 3 end: 20 min, ? turns, $1.50 API-equivalent, 0 commit(s), handoff NOT ok, HUNG (silent for 21 min after tool Monitor), session error: no result
2026-11-27 13:59  runner started (pid 2888, until stopped, claude-opus-5-5 effort high, HEAD 2bd16f3)
2026-11-27 13:59  session 1 start (review (founder request, 3 ticked criteria), stuck-criteria note, recovery, 2 steering message(s)) at 2bd16f3
2026-11-27 14:56  session 1 end: 57 min, 142 turns, $4.20 API-equivalent, 14 commit(s), handoff ok, ABORTED: stopped from the dashboard
2026-11-27 14:57  session 2 start at 863bac5
2026-11-27 15:00  session 2 end: 3 min, 5 turns, 0 commit(s), handoff ok: nothing to do
2026-11-27 15:01  session 3 start at 863bac5
`;

test('status.log: sessions per runner run, outcomes, usage limits, alerts, and the live one', () => {
  const { sessions, alerts } = parseStatusLog(LOG, { pid: 2888, alive: true });
  const brief = sessions.map((s) => [s.runnerPid, s.n, s.kind?.join('+'), s.outcome, s.durationMin, s.commits, s.turns, s.costUsd]);
  assert.deepEqual(brief, [
    [32824, 1, 'handoff check', 'aborted', 1, undefined, undefined, undefined],
    [34721, 1, 'mission', 'ok', 97, 10, 2, undefined],
    [34721, 2, 'mission', 'failed', 35, 2, undefined, undefined],
    [34721, 3, 'mission+recovery', 'usage-limit', 3, undefined, undefined, undefined],
    [34721, 3, 'mission+recovery', 'hung', 20, 0, undefined, 1.5],
    [2888, 1, 'review+founder request+stuck-criteria note+recovery+steered', 'aborted', 57, 14, 142, 4.2],
    [2888, 2, 'mission', 'no-progress', 3, 0, 5, undefined],
    [2888, 3, 'mission', 'running', undefined, undefined, undefined, undefined],
  ]);
  assert.equal(sessions[1]!.summary, 'Done: main matches origin: fine');
  assert.equal(sessions[1]!.startedAt, iso(26, 16, 4));
  assert.equal(sessions[1]!.endedAt, iso(26, 17, 41));
  assert.equal(sessions[4]!.handoffOk, false);
  assert.match(sessions[3]!.summary, /^Usage limit: waiting 120 min/);
  assert.deepEqual([sessions[5]!.model, sessions[5]!.effort, sessions[5]!.headBefore], ['claude-opus-5-5', 'high', '2bd16f3']);
  assert.equal(new Set(sessions.map((s) => s.id)).size, sessions.length);
  assert.deepEqual(alerts, [{ at: iso(26, 16, 1), kind: 'playtest ready', text: 'Swimming: playtest B (`--arena pool`).' }]);
  // The same log with that runner gone: its open session is unknown, not running.
  assert.equal(parseStatusLog(LOG, { pid: 2888, alive: false }).sessions.at(-1)!.outcome, 'unknown');
});

test('session files pair with log sessions by number and start time (UTC names, local log times)', () => {
  const { sessions } = parseStatusLog(LOG);
  const files = [
    fileName(local(26, 16, 4, 8, 6), 1),            // run 34721 session 1
    fileName(local(26, 20, 21, 30, 0), 3),          // the retried session 3, not the usage-limited one
    fileName(local(27, 13, 59, 28, 799), 1, 'jsonl'),
    fileName(local(26, 17, 41, 33, 0), 3),          // right time, wrong session number
    fileName(local(27, 15, 5, 0, 0), 3),            // right number, 4 minutes late
    'notes.json',
  ];
  const m = matchFiles(sessions, files);
  const byFile = new Map([...m].map(([s, f]) => [f, `${s.runnerPid}/${s.n}/${s.outcome}`]));
  assert.deepEqual([...byFile].sort(), [
    [files[0], '34721/1/ok'], [files[1], '34721/3/hung'], [files[2], '2888/1/aborted'],
  ].sort());
});

test('records replace the log sessions they cover; the rest of the history stays, oldest first', () => {
  const { sessions } = parseStatusLog(LOG);
  const rec = (n: number, at: Date, outcome: SessionRecord['outcome']): SessionRecord => ({
    id: at.toISOString(), n, runnerPid: 2888, kind: ['mission'], startedAt: at.toISOString(), endedAt: at.toISOString(), durationMin: 3, model: 'm', effort: 'e',
    headBefore: 'a', headAfter: 'b', commits: 1, outcome, handoffOk: true, summary: 'from the record', transcript: '.local/runner/sessions/x.jsonl', ticked: [], workedUnmet: [], steered: [],
  });
  const merged = mergeSessions([rec(2, local(27, 14, 57, 40), 'ok'), rec(9, local(28, 9, 0), 'failed')], sessions);
  assert.equal(merged.length, sessions.length + 1);
  const s2 = merged.filter((s) => s.startedAt.startsWith(local(27, 14, 57).toISOString().slice(0, 16)));
  assert.deepEqual(s2.map((s) => [s.source, s.outcome, s.summary]), [['record', 'ok', 'from the record']]);
  assert.equal(merged.at(-1)!.n, 9);
  assert.ok(merged.every((s, i) => i === 0 || Date.parse(merged[i - 1]!.startedAt) <= Date.parse(s.startedAt)));
});

test('the live session from state.json takes over its log entry, once', () => {
  const live: LiveSession = {
    n: 3, id: local(27, 15, 1, 20).toISOString(), kind: ['mission', 'steered'], startedAt: local(27, 15, 1, 20).toISOString(), head: '863bac5',
    transcript: '.local/runner/sessions/x-s3.jsonl', model: 'claude-opus-5-5', effort: 'high', lastEvent: 'tool Bash', lastEventAt: '', turns: 12, outputTokens: 900, liveSteerable: true, wrapUpSent: false,
  };
  const { sessions } = parseStatusLog(LOG, { pid: 2888, alive: true });
  const merged = withLiveSession(sessions, live, local(27, 15, 11, 20));
  assert.equal(merged.length, sessions.length);
  assert.deepEqual(merged.filter((s) => s.outcome === 'running').map((s) => [s.id, s.kind?.join('+'), s.turns, s.durationMin, s.transcriptFile]),
    [[live.id, 'mission+steered', 12, 10, 'x-s3.jsonl']]);
  // Its record already written (the runner appends it just before leaving the 'session' phase): no second copy.
  const withRecord = [{ id: live.id, startedAt: live.startedAt, outcome: 'ok' as const, summary: '', source: 'record' as const }];
  assert.equal(withLiveSession(withRecord, live, new Date()).length, 1);
  // No log line (a fresh log): it is added.
  assert.deepEqual(withLiveSession([], live, new Date()).map((s) => [s.id, s.outcome]), [[live.id, 'running']]);
});

test('stats: today, the last 7 days and 14 per-day buckets, in local dates', () => {
  const now = local(27, 20, 0);
  const s = (d: number, outcome: SessionView['outcome'], costUsd: number, commits: number, durationMin: number): SessionView =>
    ({ id: `${d}${outcome}`, startedAt: local(d, 23, 30).toISOString(), outcome, costUsd, commits, durationMin, summary: '', source: 'log' });
  type SessionView = import('./api.ts').SessionView;
  const stats = computeStats([s(27, 'ok', 1.25, 2, 30), s(27, 'running', 0.5, 0, 10), s(26, 'failed', 2, 1, 20), s(26, 'usage-limit', 0, 0, 3), s(19, 'ok', 9, 9, 9)], now);
  assert.deepEqual(stats.today, { sessions: 2, commits: 2, costUsd: 1.75, minutes: 40 });
  assert.deepEqual(stats.week, { sessions: 4, commits: 3, costUsd: 3.75, minutes: 63, okRate: 0.5 }); // running and usage-limit don't count for okRate
  assert.equal(stats.perDay.length, 14);
  assert.deepEqual([stats.perDay[0]!.day, stats.perDay[13]!.day], ['2026-11-14', '2026-11-27']);
  assert.deepEqual(stats.perDay.find((d) => d.day === '2026-11-19'), { day: '2026-11-19', sessions: 1, commits: 9, costUsd: 9, minutes: 9 });
  assert.deepEqual(stats.outcomes, { ok: 2, running: 1, failed: 1, 'usage-limit': 1 });
});

const ROADMAP = `Active milestone: A8
### A8 — Independent initiative
- **Status:** In progress
- **Acceptance criteria:**
  - [x] Its own goals. (auto) [P0] Met 2026-11-27.
  - [ ] Dragon Run on 5 seeds. (auto) [P1] Progress: 2/7.
  - [ ] Feels shared. (founder) [P1]
- **Verification:** long run.
  - [ ] not a criterion (auto) [P0]
### A9 — Persistence
- **Acceptance criteria:**
  - [ ] Remembers. (auto) [P0]
`;

test('active criteria: only the Active milestone, with tags, notes and the runner\'s attempt keys', () => {
  const c = activeCriteria(ROADMAP, 'A8', { 'A8: Dragon Run on 5 seeds.': 2, 'A9: Remembers.': 5 });
  assert.deepEqual(c.map((x) => [x.text, x.ticked, x.priority, x.tag, x.attempts, x.note]), [
    ['Its own goals.', true, 'P0', 'auto', 0, 'Met 2026-11-27.'],
    ['Dragon Run on 5 seeds.', false, 'P1', 'auto', 2, 'Progress: 2/7.'],
    ['Feels shared.', false, 'P1', 'founder', 0, undefined],
  ]);
});

test('STATUS sections: next action, the charter and headings', () => {
  const doc = '# State\nintro\n## A8 charter (5 missions)\n- **Outcome:** goals\n## Next action\n1. Fix food.\n2. Re-run.\n## Founder input wanted\n- [decision] x\n';
  assert.deepEqual(parseStatusDoc(doc), {
    nextAction: '1. Fix food.\n2. Re-run.', charter: '- **Outcome:** goals', charterTitle: 'A8 charter (5 missions)',
    sections: ['A8 charter (5 missions)', 'Next action', 'Founder input wanted'],
  });
});

test('snapshot from a runner directory: costs and summaries from old result files, records, steering and flags', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dash-data-'));
  try {
    const dir = join(root, '.local/runner'), sessions = join(dir, 'sessions');
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(dir, 'status.log'), LOG);
    writeFileSync(join(sessions, fileName(local(26, 16, 4, 8, 6), 1)), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, total_cost_usd: 4.72, result: 'The full summary, longer than the log line.', usage: { input_tokens: 286, output_tokens: 98899, cache_read_input_tokens: 5, cache_creation_input_tokens: 6 } }));
    const jsonl = fileName(local(27, 15, 1, 2, 0), 3, 'jsonl');
    writeFileSync(join(sessions, jsonl), [
      { type: 'assistant', message: { id: 'm1', usage: { output_tokens: 10 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'assistant', message: { id: 'm2', usage: { output_tokens: 10 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'pwd' } }, { type: 'tool_use', name: 'Read', input: { file_path: '/x' } }] } },
    ].map((j) => JSON.stringify(j)).join('\n') + '\n');
    writeFileSync(join(dir, 'pause'), 'x');
    writeFileSync(join(dir, 'steer.jsonl'), JSON.stringify({ id: 'abc', at: iso(27, 15, 0), text: 'focus on food', target: 'next', source: 'dashboard' }) + '\n');
    writeFileSync(join(dir, 'criteria.json'), JSON.stringify({ attempts: { 'A8: Dragon Run on 5 seeds.': 3, 'A8: other': 1 } }));
    writeFileSync(join(root, 'docs/STATUS.md'), '## Next action\nFix food.\n## Founder input wanted\n- [decision] pick a model\n');
    writeFileSync(join(root, 'docs/ROADMAP.md'), ROADMAP);

    const data = new DataSource(root, 0);
    await data.snapshot();
    await data.scansIdle();
    const snap = await data.snapshot();
    const s1 = snap.sessions.find((s) => s.runnerPid === 34721 && s.n === 1)!;
    assert.deepEqual([s1.costUsd, s1.turns, s1.usage?.output, s1.summary], [4.72, 2, 98899, 'The full summary, longer than the log line.']);
    assert.equal(s1.transcriptFile, fileName(local(26, 16, 4, 8, 6), 1));
    const s3 = snap.sessions.find((s) => s.runnerPid === 2888 && s.n === 3)!;
    assert.deepEqual([s3.outcome, s3.transcriptFile, s3.tools], ['unknown', jsonl, { Bash: 2, Read: 1 }]);
    assert.equal(snap.runner.alive, false);
    assert.equal(snap.runner.flags.pause, true);
    assert.deepEqual(snap.steer.map((m) => [m.id, m.status]), [['abc', 'pending']]);
    assert.deepEqual(snap.founder, [{ kind: 'decision', text: 'pick a model' }]);
    assert.equal(snap.status.nextAction, 'Fix food.');
    assert.deepEqual(snap.criteria.stuck, [{ key: 'A8: Dragon Run on 5 seeds.', attempts: 3 }]);
    assert.equal(snap.roadmap.activeCriteria.find((c) => c.text.startsWith('Dragon'))!.attempts, 3);
    assert.equal(snap.alerts.length, 1);
    assert.equal(snap.log.length, LOG.trim().split('\n').length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

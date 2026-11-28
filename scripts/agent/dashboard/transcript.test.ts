import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TranscriptFile, TranscriptParser, parseResultFile, toolDetail } from './transcript.ts';

const ROOT = '/repo';
const L = (j: unknown) => JSON.stringify(j);
const asst = (id: string, out: number, content: unknown[], parent: string | null = null) =>
  L({ type: 'assistant', _at: '2026-11-28T01:26:38.454Z', message: { model: 'claude-opus-5-5', id, type: 'message', role: 'assistant', content, usage: { input_tokens: 2, output_tokens: out } }, parent_tool_use_id: parent, session_id: 's' });
const user = (content: unknown, parent: string | null = null) => L({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: parent, session_id: 's' });

// Shapes as the CLI (`-p --input-format stream-json --output-format stream-json --verbose --replay-user-messages`) and the runner write them.
const LINES = [
  L({ type: 'runner_start', _at: '2026-11-28T01:56:42.703Z', kind: ['mission', 'recovery'], prompt: 'Continue the current mission.', model: 'claude-opus-5-5', effort: 'high', head: '4743271' }),
  L({ type: 'runner_steer', id: 'abc123abc123', how: 'prompt', text: 'Focus on food first.' }),
  user('Continue the current mission.'),
  L({ type: 'system', subtype: 'init', cwd: ROOT, session_id: 's', tools: ['Bash', 'Read'], model: 'claude-opus-5-5', permissionMode: 'auto' }),
  asst('m1', 3, [{ type: 'thinking', thinking: '' }]),
  asst('m1', 9, [{ type: 'text', text: 'Looking at STATUS first.' }]),
  asst('m1', 12, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: '\nnpm run resume\necho done', description: 'resume' } }]),
  L({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }),
  L({ type: 'system', subtype: 'post_turn_summary', status_detail: 'noise' }),
  user([{ tool_use_id: 't1', type: 'tool_result', content: 'x'.repeat(5000), is_error: false }]),
  asst('m2', 20, [
    { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/repo/docs/STATUS.md' } },
    { type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'Next action', path: '/repo/docs' } },
    { type: 'tool_use', id: 't4', name: 'Agent', input: { description: 'Survey the runner', prompt: 'long prompt' } },
    { type: 'tool_use', id: 't5', name: 'mcp__x__thing', input: { n: 3, label: 'short label' } },
  ]),
  user([{ tool_use_id: 't2', type: 'tool_result', content: [{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }], is_error: true }]),
  asst('s1', 50, [{ type: 'tool_use', id: 'st1', name: 'Glob', input: { pattern: '**/*.ts' } }], 't4'),
  user([{ tool_use_id: 'st1', type: 'tool_result', content: 'a.ts' }], 't4'),
  user('Founder steering, sent live from the runner dashboard while you work (the founder\'s own words; ...):\nStop and eat.'), // the replay echo
  L({ type: 'runner_steer', id: 'def456def456', how: 'live', text: 'Stop and eat.' }),
  L({ type: 'system', subtype: 'task_started', task_id: 'k', description: 'npm run check' }),
  L({ type: 'system', subtype: 'task_notification', task_id: 'k', status: 'completed', summary: 'check passed' }),
  asst('m3', 30, [{ type: 'text', text: 'y'.repeat(5000) }]),
  L({ type: 'result', subtype: 'success', is_error: false, num_turns: 4, total_cost_usd: 1.5, result: 'Done.', duration_ms: 60000, usage: { input_tokens: 9, output_tokens: 70, cache_read_input_tokens: 100, cache_creation_input_tokens: 10 } }),
  L({ type: 'runner_stderr', text: 'warning: x' }),
  L({ type: 'runner_exit', code: 0, timedOut: false, idle: null, aborted: false }),
  'not json',
  '',
];

test('stream-json lines become display items; noise is dropped', () => {
  const p = new TranscriptParser(ROOT);
  const items = LINES.flatMap((l) => p.line(l));
  const brief = items.map((it) => [it.i, it.kind, it.tool ?? '', it.detail ?? '']);
  assert.deepEqual(brief, [
    [0, 'runner', '', ''], [1, 'steer', '', 'delivered in the prompt'], [2, 'user', '', 'prompt'], [3, 'system', '', ''],
    [4, 'thinking', '', ''], [5, 'text', '', ''], [6, 'tool', 'Bash', 'npm run resume'], [9, 'tool-result', '', ''],
    [10, 'tool', 'Read', 'docs/STATUS.md'], [10, 'tool', 'Grep', 'Next action'], [10, 'tool', 'Agent', 'Survey the runner'], [10, 'tool', 'mcp__x__thing', 'short label'],
    [11, 'tool-result', '', ''], [12, 'subagent', 'Glob', '**/*.ts'], [15, 'steer', '', 'delivered live'], [16, 'system', '', ''], [17, 'system', '', ''],
    [18, 'text', '', ''], [19, 'result', '', ''], [20, 'runner', '', ''], [21, 'runner', '', ''],
  ]);
  const at = (i: number) => items.find((it) => it.i === i)!;
  assert.equal(at(0).text, 'Session started (mission, recovery, claude-opus-5-5, high effort) at 4743271');
  assert.equal(at(0).at, '2026-11-28T01:56:42.703Z');
  assert.equal(at(3).text, 'Session initialised: claude-opus-5-5, auto permissions, 2 tools');
  assert.deepEqual([at(4).text, at(4).tokens], ['Thinking...', 3]); // tokens only on a message's first item
  assert.equal(at(5).tokens, undefined);
  assert.equal(at(6).text, '\nnpm run resume\necho done');
  assert.equal(at(9).text.length, 1200);
  assert.deepEqual([at(11).text, at(11).isError], ['line 1\nline 2', true]);
  assert.equal(at(15).text, 'Stop and eat.'); // shown once: the echo at 14 is dropped
  assert.equal(at(17).text, 'Task completed: check passed');
  assert.equal(at(18).text.length, 4000);
  assert.deepEqual([at(19).kind, at(19).text, at(19).costUsd, at(19).turns], ['result', 'Done.', 1.5, 4]);
  assert.deepEqual([at(20).text, at(20).isError], ['stderr: warning: x', true]);
  assert.equal(at(21).text, 'Session process exited (code 0)');
  assert.equal(p.lines, LINES.length);
  // Summary: the result's turns and tokens win; tool counts include the subagent's.
  assert.deepEqual(p.summary(), { turns: 4, tools: { Bash: 1, Read: 1, Grep: 1, Agent: 1, mcp__x__thing: 1, Glob: 1 }, outputTokens: 70, costUsd: 1.5 });
  const before = new TranscriptParser(ROOT);
  for (const l of LINES.slice(0, 12)) before.line(l);
  assert.deepEqual([before.summary().turns, before.summary().outputTokens], [2, 32]); // m1 counted once at its max (12), m2 20
});

test('tool details: Bash first line, root-relative paths, patterns, URLs', () => {
  assert.equal(toolDetail('Bash', { command: 'git status\ngit log' }), 'git status');
  assert.equal(toolDetail('Edit', { file_path: '/repo/a/b.ts', old_string: 'x' }, ROOT), 'a/b.ts');
  assert.equal(toolDetail('Read', { file_path: '/repository/a.ts' }, ROOT), '/repository/a.ts');
  assert.equal(toolDetail('WebFetch', { url: 'https://example.com', prompt: 'p' }), 'https://example.com');
  assert.equal(toolDetail('WebSearch', { query: 'mineflayer' }), 'mineflayer');
  assert.equal(toolDetail('Skill', { skill: 'next-mission', args: 'x' }), 'next-mission');
  assert.equal(toolDetail('Monitor', { long: 'z'.repeat(300), short: 'tail the log' }), 'tail the log');
});

test('old result files: one result item and its summary; an empty file says so', () => {
  const { items, parser } = parseResultFile(L({ type: 'result', subtype: 'success', is_error: false, num_turns: 142, total_cost_usd: 8.53, result: 'Mission 5 done.', usage: { output_tokens: 98899 } }));
  assert.deepEqual(items.map((i) => [i.kind, i.text, i.costUsd, i.turns]), [['result', 'Mission 5 done.', 8.53, 142]]);
  assert.deepEqual(parser.summary(), { turns: 142, tools: {}, outputTokens: 98899, costUsd: 8.53 });
  const empty = parseResultFile('');
  assert.deepEqual(empty.items.map((i) => [i.kind, i.isError]), [['runner', true]]);
});

test('a growing transcript is read incrementally, partial last lines wait, a rewrite starts over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dash-tr-'));
  try {
    const f = join(dir, 't.jsonl');
    writeFileSync(f, `${LINES[2]}\n${LINES[5]!.slice(0, 40)}`);
    const t = new TranscriptFile(f, ROOT, 3);
    assert.deepEqual((await t.update()).map((i) => i.kind), ['user']);
    assert.deepEqual(await t.update(), []); // unchanged file: nothing new
    appendFileSync(f, `${LINES[5]!.slice(40)}\n${LINES[19]}\n${LINES[21]}\n${LINES[3]}\n`);
    assert.deepEqual((await t.update()).map((i) => i.kind), ['text', 'result', 'runner', 'system']);
    assert.equal(t.total, 5);
    assert.deepEqual(t.chunk('t.jsonl', 2, true).items.map((i) => i.i), [3, 4]);
    assert.equal(t.parser.lines, 5);
    const gen = t.gen;
    writeFileSync(f, `${LINES[3]}\n`);
    assert.deepEqual((await t.update()).map((i) => i.kind), ['system']);
    assert.deepEqual([t.gen, t.total, t.parser.lines], [gen + 1, 1, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a first read of a big transcript holds at most `keep` items, in what it keeps and in what update() returns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dash-tr-'));
  try {
    const f = join(dir, 'big.jsonl');
    writeFileSync(f, `${Array.from({ length: 100 }, () => LINES[3]).join('\n')}\n`);
    const t = new TranscriptFile(f, ROOT, 10);
    const out = await t.update();
    assert.ok(out.length <= 15 && t.items.length <= 15, `${out.length} returned, ${t.items.length} kept`);
    assert.deepEqual([out.at(-1)!.i, t.items.at(-1)!.i, t.total], [99, 99, 100]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

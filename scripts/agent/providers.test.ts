import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAuth, claudeUsageFromLine, codexLine, launchArgs, parseCodexLimits, providerEnv } from './providers.ts';
import { chooseProvider, codexBudget, providerShare, usageLimitActive, type ChoiceIn } from './runner-lib.ts';
import { validateConfig } from './runner-control.ts';

const base: ChoiceIn = {
  need: 'mission', founderAsked: false, claudeReady: true, codex: 'routine',
  cfg: { codexReviews: true, codexOnStuck: true, codexFallback: true, codexSharePct: 12 },
  share20: 10, lastProvider: 'claude', reviewOfCodex: false, stuckSeenByCodex: false,
};
const pick = (o: Partial<ChoiceIn>) => { const c = chooseProvider({ ...base, ...o }); return `${c.provider}:${c.role}`; };

test('provider policy: Claude by default, Codex where independence or a second mind pays', () => {
  assert.equal(pick({}), 'claude:mission');
  assert.equal(pick({ need: 'review' }), 'codex:review');                          // cross-provider review of Claude's work
  assert.equal(pick({ need: 'review', reviewOfCodex: true }), 'claude:review');    // and Claude reviews Codex's
  assert.equal(pick({ need: 'review', codex: 'reserve' }), 'claude:review');       // reviews are routine use, not the reserve
  assert.equal(pick({ need: 'stuck', codex: 'reserve' }), 'codex:investigate');    // stuck problems may use the reserve
  assert.equal(pick({ need: 'stuck', stuckSeenByCodex: true }), 'claude:mission'); // once per criterion
  assert.equal(pick({ need: 'stuck', lastProvider: 'codex' }), 'claude:mission');  // never two Codex sessions in a row
  assert.equal(pick({ founderAsked: true, codex: 'reserve' }), 'codex:founder');
  assert.equal(pick({ founderAsked: true, codex: 'none' }), 'claude:mission');     // the request waits; Claude carries on
  assert.equal(pick({ share20: 0 }), 'codex:mission');                             // an occasional mission under half its share target
  assert.equal(pick({ share20: 0, lastProvider: 'codex' }), 'claude:mission');
  assert.equal(pick({ need: 'recovery' }), 'claude:recovery');
});

test('provider policy: fallback when one provider is out, and nobody when both are', () => {
  assert.equal(pick({ claudeReady: false }), 'codex:mission');
  assert.equal(pick({ claudeReady: false, codex: 'reserve' }), 'null:mission');    // fallback stays out of the reserve
  assert.equal(pick({ claudeReady: false, cfg: { ...base.cfg, codexFallback: false } }), 'null:mission');
  assert.equal(pick({ claudeReady: false, need: 'recovery' }), 'codex:recovery');
  assert.equal(pick({ codex: 'none', need: 'review' }), 'claude:review');
  assert.equal(pick({ codex: 'none', claudeReady: false, need: 'review' }), 'null:review');
  // Codex never reviews its own work: with Claude out the review waits, and fallback rules apply to a mission.
  assert.equal(pick({ claudeReady: false, need: 'review', reviewOfCodex: true }), 'codex:mission');
  assert.equal(pick({ claudeReady: false, need: 'review', reviewOfCodex: true, cfg: { ...base.cfg, codexReviews: false, codexFallback: false } }), 'null:mission');
  assert.equal(pick({ claudeReady: false, need: 'review', cfg: { ...base.cfg, codexReviews: false, codexFallback: false } }), 'null:review');
});

test('a reported usage limit ends at its reset, never stays for good', () => {
  const at = '2026-11-28T00:00:00.000Z', t = (iso: string) => new Date(iso);
  const u = { at, limited: 'rejected', fiveHour: { usedPct: 100, resetsAt: '2026-11-28T05:00:00.000Z' }, week: { usedPct: 40, resetsAt: '2026-12-02T00:00:00.000Z' } };
  assert.equal(usageLimitActive(u, t('2026-11-28T04:59:00.000Z')), true);
  assert.equal(usageLimitActive(u, t('2026-11-28T05:01:00.000Z')), false);        // the five-hour reset, not the week's
  assert.equal(usageLimitActive({ at, limited: 'rejected' }, t('2026-11-28T00:29:00.000Z')), true);
  assert.equal(usageLimitActive({ at, limited: 'rejected' }, t('2026-11-28T00:31:00.000Z')), false); // no reset time: 30 min
  assert.equal(usageLimitActive({ at, limited: null, fiveHour: u.fiveHour }, t(at)), false);
});

test('codex budget: provider-reported usage, a reserve, a daily cap; unknown usage is reserve-only', () => {
  const b = { enabled: true, ready: true, usedWeekPct: 20, usedFiveHourPct: 5, reservePct: 40, maxPerDay: 3, sessionsToday: 0 };
  assert.equal(codexBudget(b).level, 'routine');
  assert.equal(codexBudget({ ...b, usedWeekPct: 61 }).level, 'reserve');
  assert.equal(codexBudget({ ...b, usedFiveHourPct: 85 }).level, 'reserve');
  assert.equal(codexBudget({ ...b, usedWeekPct: 97 }).level, 'none');
  assert.equal(codexBudget({ ...b, usedWeekPct: null }).level, 'reserve');
  assert.equal(codexBudget({ ...b, usedFiveHourPct: null }).level, 'reserve');    // a partial reading is not a routine budget
  assert.equal(codexBudget({ ...b, sessionsToday: 3 }).level, 'none');
  assert.equal(codexBudget({ ...b, enabled: false }).level, 'none');
  assert.equal(providerShare([{}, { provider: 'codex' }, {}, {}], 'codex'), 25);
});

test('codex events become Claude-style stream-json lines', () => {
  const msg = JSON.parse(codexLine('{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Done."}}', 'gpt-x')!);
  assert.equal(msg.type, 'assistant'); assert.equal(msg.message.content[0].text, 'Done.');
  const cmd = JSON.parse(codexLine('{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"npm run check"}}', 'gpt-x')!);
  assert.deepEqual([cmd.message.content[0].name, cmd.message.content[0].input.command], ['Bash', 'npm run check']);
  const res = JSON.parse(codexLine('{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":4,"output_tokens":3,"reasoning_output_tokens":2}}', 'gpt-x')!);
  assert.deepEqual([res.type, res.is_error, res.usage.output_tokens], ['result', false, 5]);
  const err = JSON.parse(codexLine('{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit. Try again at 3:20 PM."}}', 'gpt-x')!);
  assert.deepEqual([err.type, err.is_error], ['result', true]);
  assert.equal(codexLine('not json', 'gpt-x'), null);
  assert.equal(codexLine('{"type":"turn.started"}', 'gpt-x'), null);
});

test('usage readings: Codex app-server limits and Claude rate_limit_event', () => {
  const u = parseCodexLimits({ primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1795864147 }, secondary: { usedPercent: 8, resetsAt: 1796412241 }, planType: 'plus', rateLimitReachedType: null })!;
  assert.deepEqual([u.fiveHour?.usedPct, u.week?.usedPct, u.plan, u.limited], [1, 8, 'plus', null]);
  const c = claudeUsageFromLine('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","unifiedWindows":{"five_hour":{"utilization":0.01,"resetsAt":1795863600},"seven_day":{"utilization":0.5,"resetsAt":1796277600}}}}')!;
  assert.deepEqual([c.fiveHour?.usedPct, c.week?.usedPct, c.limited], [1, 50, null]);
  assert.equal(claudeUsageFromLine('{"type":"assistant"}'), null);
});

test('subscription only: no API keys reach either CLI; Codex pinned to ChatGPT login and sandboxed', () => {
  const env = providerEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', CODEX_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', RUNNER_KEY_FILE: '/k' });
  assert.deepEqual([env.OPENAI_API_KEY, env.CODEX_API_KEY, env.ANTHROPIC_API_KEY, env.RUNNER_KEY_FILE], [undefined, undefined, undefined, undefined]);
  const a = launchArgs('codex', { root: '/r', model: 'gpt-x', effort: 'high' }).join(' ');
  assert.match(a, /model_provider="openai"/);
  assert.match(a, /forced_login_method="chatgpt"/);
  assert.match(a, /--sandbox workspace-write/);
  assert.doesNotMatch(a, /dangerously/);
});

test('only a successful status confirming the subscription can authorize launch', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-player-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'provider');
  const status = (provider: 'claude' | 'codex', output: string, exit = 0) => {
    writeFileSync(bin, `#!/bin/sh\ncat <<'STATUS'\n${output}\nSTATUS\nexit ${exit}\n`, { mode: 0o700 });
    return checkAuth(provider, bin);
  };
  const subscription = '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}';
  assert.equal(status('claude', subscription), null);
  assert.ok(status('claude', '{"loggedIn":true,"authMethod":"thirdParty","apiProvider":"bedrock"}'));
  assert.ok(status('claude', '{"loggedIn":true}'));
  assert.ok(status('claude', subscription, 1));
  assert.equal(status('codex', 'Logged in using ChatGPT'), null);
  assert.ok(status('codex', 'Logged in using ChatGPT', 1));
  assert.ok(status('codex', 'Not logged in using ChatGPT'));
});

test('config: provider settings validated', () => {
  assert.deepEqual(validateConfig({ codexEnabled: false, codexModel: 'gpt-6.2-sol', codexSharePct: 20 }).overrides, { codexEnabled: false, codexModel: 'gpt-6.2-sol', codexSharePct: 20 });
  assert.deepEqual(validateConfig({ codexEnabled: 'no', codexModel: 'gpt-1', codexSharePct: 80 }).rejected.length, 3);
});

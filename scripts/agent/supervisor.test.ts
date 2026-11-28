/**
 * The supervisor against a scripted runner and a scripted repair session in a scratch repo (with a bare
 * "origin"): restart once, repair a repeated fault, revert a repair that touches a protected file, kill a hung
 * runner, and the escalation plan. No real runner, CLI or network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardAddress, faultSignature, hangReason, planFor } from './supervisor.ts';

const HERE = new URL('.', import.meta.url).pathname;
const TSX = join(HERE, '../../node_modules/.bin/tsx');

function scratch() {
  const base = mkdtempSync(join(tmpdir(), 'gmi-supervisor-'));
  const origin = join(base, 'origin.git'), root = join(base, 'repo');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, root]);
  g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 'test');
  mkdirSync(join(root, 'scripts/agent'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), 'rules\n');
  writeFileSync(join(root, 'scripts/agent/runner.ts'), '// v1\n');
  writeFileSync(join(root, '.gitignore'), '.local/\nbin/\n');
  g('add', '-A'); g('commit', '-qm', 'init'); g('push', '-q', '-u', 'origin', 'main');
  mkdirSync(join(root, '.local/runner'), { recursive: true });
  mkdirSync(join(root, 'bin'));
  return { base, root, g };
}

/** A runner whose nth start (1-based) does `steps[n-1]`: 'ok' (exit 0), 'crash' (exit 1), 'ask' (exit 75), 'hang'. */
function fakeRunner(root: string, steps: string[]) {
  const f = join(root, 'bin/runner.sh');
  writeFileSync(f, `#!/bin/bash
cd "${root}"; c=$(( $(cat bin/count 2>/dev/null || echo 0) + 1 )); echo $c > bin/count
step=$(sed -n "\${c}p" bin/steps); now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
st() { printf '{"version":1,"pid":%s,"startedAt":"%s","updatedAt":"%s","phase":"%s","detail":"d","exitReason":"%s"}' $$ "$now" "$1" "$2" "$3" > .local/runner/state.json; }
case "$step" in
  ok) st "$now" exited "done: 1 sessions"; exit 0;;
  slow) sleep 5; st "$now" exited "done: 1 sessions"; exit 0;;
  crash) echo "TypeError: boom at runner.ts:12" >&2; st "$now" exited "error: boom"; exit 1;;
  ask) st "$now" exited "needs repair: 2 sessions in a row ended without a single turn"; exit 75;;
  hang) st 2020-01-01T00:00:00.000Z between ""; sleep 60;;
esac
`);
  writeFileSync(join(root, 'bin/steps'), steps.join('\n') + '\n');
  chmodSync(f, 0o755);
  return f;
}

/** A repair session: commits `file` (with `text`) and reports `verdict`. */
function fakeClaude(root: string, file: string, text: string, verdict: string) {
  const f = join(root, 'bin/claude');
  writeFileSync(f, `#!/bin/bash
cat > /dev/null; cd "${root}"; mkdir -p "$(dirname '${file}')"; echo '${text}' > '${file}'
git add -A '${file}' && git commit -qm "runner repair: test" && git push -q
echo '{"type":"result","is_error":false,"result":"looked into it\\nREPAIR: ${verdict}"}'
`);
  chmodSync(f, 0o755);
  return f;
}

function supervise(root: string, runner: string, claude: string | null, extra: Record<string, string> = {}) {
  const r = spawnSync(TSX, [join(HERE, 'supervisor.ts')], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: {
      ...process.env, RUNNER_ROOT: root, SUPERVISOR_RUNNER_CMD: runner, SUPERVISOR_CLAUDE_BIN: claude ?? '/nonexistent', SUPERVISOR_CHECK_CMD: 'true',
      SUPERVISOR_DASHBOARD: '0', SUPERVISOR_NO_ALERTS: '1', SUPERVISOR_CHECK_MS: '200', SUPERVISOR_RESTART_DELAY_MS: '100', SUPERVISOR_ENV_FAULT_WAIT_MS: '100',
      SUPERVISOR_STARTUP_GRACE_MS: '5000', ...extra,
    },
  });
  const mem = JSON.parse(readFileSync(join(root, '.local/runner/supervisor.json'), 'utf8'));
  return { code: r.status, out: r.stdout + r.stderr, mem, starts: Number(readFileSync(join(root, 'bin/count'), 'utf8')) };
}

test('supervisor: one crash is restarted; a deliberate exit ends supervision', () => {
  const { base, root } = scratch();
  try {
    const s = supervise(root, fakeRunner(root, ['crash', 'ok']), null);
    assert.equal(s.code, 0, s.out);
    assert.equal(s.starts, 2);
    assert.equal(s.mem.faults.length, 1);
    assert.equal(s.mem.repairs.length, 0);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('supervisor: the same crash twice gets a repair session, then a fresh start on its fix', () => {
  const { base, root, g } = scratch();
  try {
    const s = supervise(root, fakeRunner(root, ['crash', 'crash', 'ok']), fakeClaude(root, 'scripts/agent/runner.ts', '// v2 fixed', 'fixed - guarded the undefined'));
    assert.equal(s.code, 0, s.out);
    assert.equal(s.starts, 3);
    assert.equal(s.mem.repairs.length, 1);
    assert.equal(s.mem.repairs[0].outcome, 'fixed');
    assert.match(s.mem.repairs[0].note, /guarded/);
    assert.match(g('log', '-1', '--format=%s', 'origin/main'), /runner repair/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('supervisor: the runner asking for a repair (exit 75) gets one at once', () => {
  const { base, root } = scratch();
  try {
    const s = supervise(root, fakeRunner(root, ['ask', 'ok']), fakeClaude(root, 'scripts/agent/runner.ts', '// v2', 'environment - the network was down'));
    assert.equal(s.code, 0, s.out);
    assert.equal(s.starts, 2);
    assert.equal(s.mem.repairs[0].outcome, 'environment');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('supervisor: a repair that edits a protected file is reverted and pushed', () => {
  const { base, root, g } = scratch();
  try {
    const s = supervise(root, fakeRunner(root, ['crash', 'crash', 'ok']), fakeClaude(root, 'AGENTS.md', 'no rules', 'fixed - relaxed the rules'));
    assert.equal(s.code, 0, s.out);
    assert.equal(s.mem.repairs[0].outcome, 'reverted');
    assert.equal(g('show', 'origin/main:AGENTS.md'), 'rules\n');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('supervisor: a runner with a stale heartbeat is killed and restarted', () => {
  const { base, root } = scratch();
  try {
    const s = supervise(root, fakeRunner(root, ['hang', 'ok']), null, { SUPERVISOR_HEARTBEAT_STALE_MS: '1000' });
    assert.equal(s.code, 0, s.out);
    assert.equal(s.starts, 2);
    assert.equal(s.mem.faults[0].kind, 'hang');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('supervisor plan: restart, repair (bounded per fault and per day), roll back once, then hold', () => {
  const now = Date.parse('2026-11-28T12:00:00Z'), at = (min: number) => new Date(now - min * 60_000).toISOString();
  const f = { at: at(0), sig: 'a', kind: 'crash', text: 'boom' };
  const prior = { at: at(5), sig: 'a', kind: 'crash', text: 'boom' };
  const good = { commit: 'c1', code: 'old', at: at(600) };
  const base = { faults: [prior, f], repairs: [], lastGood: good, rolledBackFrom: null };
  assert.equal(planFor(f, { ...base, faults: [f] }, now, 'new', false).do, 'restart');
  assert.equal(planFor(f, { ...base, faults: [{ ...prior, at: at(120) }, f] }, now, 'new', false).do, 'restart'); // outside the window
  assert.equal(planFor(f, { ...base, faults: [f] }, now, 'new', true).do, 'repair');                               // the runner asked
  assert.equal(planFor(f, base, now, 'new', false).do, 'repair');
  const twice = [1, 2].map((i) => ({ at: at(i), sig: 'a', outcome: 'unfixed' as const, note: '', from: '', to: '' }));
  assert.equal(planFor(f, { ...base, repairs: twice }, now, 'new', false).do, 'rollback');
  assert.equal(planFor(f, { ...base, repairs: twice, rolledBackFrom: 'new' }, now, 'new', false).do, 'hold');
  assert.equal(planFor(f, { ...base, repairs: twice }, now, 'old', false).do, 'hold'); // already on the good code
  const busyDay = [1, 2, 3, 4, 5, 6].map((i) => ({ at: at(i * 60), sig: `s${i}`, outcome: 'fixed' as const, note: '', from: '', to: '' }));
  assert.equal(planFor(f, { ...base, repairs: busyDay }, now, 'new', false).do, 'rollback');
});

test('supervisor: fault signatures ignore numbers, paths and ids', () => {
  assert.equal(faultSignature('crash', 'error at /a/b.ts:12 pid 4411 abc1234'), faultSignature('crash', 'error at /c/d.ts:99 pid 7 fff9999'));
  assert.notEqual(faultSignature('crash', 'boom'), faultSignature('hang', 'boom'));
});

test('supervisor: hang reasons (startup, stale heartbeat, stuck phase, overrun session, overdue backoff)', () => {
  const t0 = Date.parse('2026-11-28T12:00:00Z'), iso = (min: number) => new Date(t0 + min * 60_000).toISOString();
  const st = (o: Record<string, unknown>) => ({ startedAt: iso(0), updatedAt: iso(60), phase: 'between', phaseSince: iso(59), ...o });
  assert.equal(hangReason(null, t0, t0 + 60_000), null);
  assert.match(hangReason(null, t0, t0 + 3 * 60_000)!, /no heartbeat/);
  assert.equal(hangReason(st({}), t0, t0 + 60 * 60_000), null);
  assert.match(hangReason(st({ updatedAt: iso(50) }), t0, t0 + 60 * 60_000)!, /heartbeat stale/);
  assert.match(hangReason(st({ phaseSince: iso(20) }), t0, t0 + 60 * 60_000)!, /stuck 40 min/);
  const session = { n: 3, provider: 'claude', startedAt: iso(0) };
  assert.equal(hangReason(st({ phase: 'session', session, config: { sessionTimeoutMin: 240 } }), t0, t0 + 60 * 60_000), null);
  assert.match(hangReason(st({ phase: 'session', session, config: { sessionTimeoutMin: 30 } }), t0, t0 + 60 * 60_000)!, /past its 30-min cap/);
  assert.match(hangReason(st({ phase: 'backoff', backoffUntil: iso(30) }), t0, t0 + 60 * 60_000)!, /still in backoff/);
  assert.equal(hangReason(st({ phase: 'paused', phaseSince: iso(0) }), t0, t0 + 60 * 60_000), null);
});

test('the dashboard address is the last one dashboard.out printed (its token changes with the checkout path)', () => {
  const out = 'Runner dashboard: http://127.0.0.1:4777/?t=old  (watching /a; Ctrl-C to stop)\nboom\nRunner dashboard: http://127.0.0.1:4777/?t=new  (watching /b; Ctrl-C to stop)\n';
  assert.equal(dashboardAddress(out), 'http://127.0.0.1:4777/?t=new');
  assert.equal(dashboardAddress('Port 4777 is already in use (another dashboard?).'), null);
});

test('supervisor: its first dashboard start opens the browser and prints the address', () => {
  const { base, root } = scratch();
  try {
    symlinkSync(join(HERE, '../../node_modules'), join(root, 'node_modules'));
    mkdirSync(join(root, 'scripts/agent/dashboard'));
    writeFileSync(join(root, 'scripts/agent/dashboard/server.ts'), `console.log(process.argv.includes('--no-open') ? 'args: no-open' : 'args: open');
console.log('Runner dashboard: http://127.0.0.1:1/?t=tok  (watching x; Ctrl-C to stop)'); setTimeout(() => undefined, 3000);\n`);
    const r = supervise(root, fakeRunner(root, ['slow']), null, { SUPERVISOR_DASHBOARD: '1', RUNNER_DASHBOARD_PORT: '1' });
    assert.match(r.out, /starting it \(opening it in the browser;/);
    assert.match(r.out, /supervisor: dashboard: http:\/\/127\.0\.0\.1:1\/\?t=tok/);
    assert.match(readFileSync(join(root, '.local/runner/dashboard.out'), 'utf8'), /args: open/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

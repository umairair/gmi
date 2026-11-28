/**
 * Runner supervisor: what `npm run runner` starts. It keeps the session runner (runner.ts) and the dashboard
 * alive and repairs them when they break, so unattended development doesn't stop on a runner bug.
 *
 *   npm run runner [-- --missions N]   supervise the runner until it stops deliberately
 *   npm run runner:direct [-- ...]     the runner alone, unsupervised (its --verify-* checks always run this way)
 *
 * What it watches, every CHECK_MS:
 * - the runner process: an exit with 0 or 130 (stop flag, missions done, SIGINT/SIGTERM) ends supervision; any other
 *   exit is a fault; exit 75 is the runner asking for a repair (its sessions keep failing to start); exit 2 means
 *   no provider can log in (the founder's to fix: alert, retry every 30 min).
 * - its heartbeat: state.json older than HEARTBEAT_STALE_MS (a blocked event loop), or a phase that outlives its
 *   bound (between sessions > BETWEEN_MAX_MS, a session past its cap + SESSION_GRACE_MS, a backoff past its end):
 *   the runner's process group is killed and that is a fault.
 * - the dashboard (http://127.0.0.1:4777): started if it isn't answering, restarted if it dies; repeated deaths are a fault.
 *
 * A fault: restart at once the first time (most are transient). The same fault again within FAULT_WINDOW_MS
 * gets a repair session: one Claude Code session (the founder's login, auto mode, no API key) given the error,
 * the logs and the rules; it may change only the runner's code (scripts/agent/**, not PROTECTED), must leave
 * `npm run check` passing, commits and pushes. The supervisor checks that itself and reverts a repair that touched
 * a protected file or broke the check. At most MAX_REPAIRS_PER_FAULT repairs per fault per day and MAX_REPAIRS_PER_DAY
 * in all; after that it rolls scripts/agent/ back to the last runner code that ran a session, once; after that it
 * holds (pause flag set, macOS alert, phase 'paused') until the founder resumes, stops, or new runner code lands.
 *
 * While the runner is down the supervisor holds .local/runner/lock (its own pid), so no other agent writes here;
 * the runner accepts a lock held by RUNNER_SUPERVISOR_PID. This file imports nothing from the runner's code, so a
 * broken runner can't break its supervisor; repairs may not edit it (PROTECTED).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const ROOT = env.RUNNER_ROOT ? resolve(env.RUNNER_ROOT) : fileURLToPath(new URL('../..', import.meta.url));
const DIR = join(ROOT, '.local/runner');
const F = {
  lock: join(DIR, 'lock'), state: join(DIR, 'state.json'), log: join(DIR, 'status.log'), mem: join(DIR, 'supervisor.json'),
  sessions: join(DIR, 'sessions.jsonl'), runnerOut: join(DIR, 'runner.out'), dashOut: join(DIR, 'dashboard.out'), repairs: join(DIR, 'repairs'),
  flag: (f: string) => join(DIR, f),
};
const ms = (name: string, dflt: number) => Number(env[`SUPERVISOR_${name}`] ?? dflt); // test overrides
const CHECK_MS = ms('CHECK_MS', 15_000);
const HEARTBEAT_STALE_MS = ms('HEARTBEAT_STALE_MS', 3 * 60_000);
const STARTUP_GRACE_MS = ms('STARTUP_GRACE_MS', 2 * 60_000);
const BETWEEN_MAX_MS = ms('BETWEEN_MAX_MS', 30 * 60_000);
const SESSION_GRACE_MS = ms('SESSION_GRACE_MS', 20 * 60_000);
const FAULT_WINDOW_MS = ms('FAULT_WINDOW_MS', 60 * 60_000);
const RESTART_DELAY_MS = ms('RESTART_DELAY_MS', 10_000);
const AUTH_RETRY_MS = ms('AUTH_RETRY_MS', 30 * 60_000);
const REPAIR_TIMEOUT_MS = ms('REPAIR_TIMEOUT_MS', 45 * 60_000);
const ENV_FAULT_WAIT_MS = ms('ENV_FAULT_WAIT_MS', 10 * 60_000);
const MAX_REPAIRS_PER_FAULT = 2, MAX_REPAIRS_PER_DAY = 6, DAY = 24 * 60 * 60_000;
const DASHBOARD_PORT = Number(env.RUNNER_DASHBOARD_PORT ?? 4777);
const KEEP_DASHBOARD = env.SUPERVISOR_DASHBOARD !== '0';
const REPAIR_MODEL = env.SUPERVISOR_REPAIR_MODEL ?? 'claude-opus-5-5', REPAIR_EFFORT = env.SUPERVISOR_REPAIR_EFFORT ?? 'high';
const CHECK_CMD = env.SUPERVISOR_CHECK_CMD ?? 'npm run check';
/** Repairs may not touch these: the safety checks, hooks and permissions, the steering signatures, and this supervisor. */
export const PROTECTED = ['.claude', 'AGENTS.md', 'scripts/agent/handoff-check.sh', 'scripts/agent/resume.sh', 'scripts/agent/supervisor.ts', 'scripts/agent/runner-control.ts'];
/** The runner code a rollback restores and whose hash marks "last good". */
const RUNNER_CODE = 'scripts/agent';

// ---- small helpers ----------------------------------------------------------------------------------

const stamp = () => new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
const short = (s: string, n = 200) => s.replace(/\s+/g, ' ').trim().slice(0, n);
function log(msg: string) {
  const line = `${stamp()}  supervisor: ${msg}`;
  try { mkdirSync(DIR, { recursive: true }); appendFileSync(F.log, line + '\n'); } catch { /* still print it */ }
  console.log(line);
}
function alert(kind: string, text: string) {
  log(`ALERT [${kind}] ${text}`);
  if (env.SUPERVISOR_NO_ALERTS === '1') return;
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  spawnSync('osascript', ['-e', `display notification "${esc(short(text, 200))}" with title "GMI runner: ${esc(kind)}" sound name "Glass"`]);
}
const git = (...a: string[]) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const head = () => git('rev-parse', 'HEAD').stdout.trim();
const sleep = (t: number) => new Promise((r) => setTimeout(r, t));
const readJson = <T>(f: string): T | null => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return null; } };
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const hasFlag = (f: string) => existsSync(F.flag(f));
const takeFlag = (f: string) => { try { unlinkSync(F.flag(f)); return true; } catch { return false; } };
const setFlag = (f: string) => { try { writeFileSync(F.flag(f), new Date().toISOString()); } catch { /* next tick */ } };
const tail = (f: string, n: number) => { try { return readFileSync(f, 'utf8').trimEnd().split('\n').slice(-n).join('\n'); } catch { return ''; } };
const codeHash = (rev = 'HEAD') => git('rev-parse', `${rev}:${RUNNER_CODE}`).stdout.trim();

/** A fault's identity across occurrences: its text with numbers, paths, times and hex ids blurred. */
export function faultSignature(kind: string, text: string): string {
  const norm = `${kind}:${text}`.toLowerCase()
    .replace(/\/[\w./-]+/g, '<path>').replace(/\b[0-9a-f]{7,40}\b/g, '<id>').replace(/\d+(\.\d+)?/g, '<n>').replace(/\s+/g, ' ').slice(0, 300);
  return createHash('sha1').update(norm).digest('hex').slice(0, 12);
}

interface Fault { at: string; sig: string; kind: string; text: string }
interface Repair { at: string; sig: string; outcome: 'fixed' | 'environment' | 'unfixed' | 'reverted' | 'unavailable'; note: string; from: string; to: string }
interface Memory { pid: number; startedAt: string; faults: Fault[]; repairs: Repair[]; lastGood: { commit: string; code: string; at: string } | null; rolledBackFrom: string | null; dashboardRestarts: string[] }
const freshMem = (): Memory => ({ pid: process.pid, startedAt: new Date().toISOString(), faults: [], repairs: [], lastGood: null, rolledBackFrom: null, dashboardRestarts: [] });

export type Plan = { do: 'restart' } | { do: 'repair' } | { do: 'rollback' } | { do: 'hold'; why: string };
/** What to do about a fault, given what happened before (pure, for tests). */
export function planFor(f: Fault, m: Pick<Memory, 'faults' | 'repairs' | 'lastGood' | 'rolledBackFrom'>, now: number, currentCode: string, askedRepair: boolean): Plan {
  const recent = m.faults.filter((x) => x.sig === f.sig && now - Date.parse(x.at) < FAULT_WINDOW_MS && x !== f);
  if (!askedRepair && !recent.length) return { do: 'restart' };
  const day = m.repairs.filter((r) => now - Date.parse(r.at) < DAY && r.outcome !== 'unavailable');
  const mine = day.filter((r) => r.sig === f.sig);
  if (mine.length < MAX_REPAIRS_PER_FAULT && day.length < MAX_REPAIRS_PER_DAY) return { do: 'repair' };
  if (m.lastGood && m.lastGood.code !== currentCode && m.rolledBackFrom !== currentCode) return { do: 'rollback' };
  return { do: 'hold', why: `${mine.length} repair(s) of this fault today${m.lastGood ? '' : ', and no known-good runner code to roll back to'}` };
}

// ---- state shown to the dashboard while the runner is down -------------------------------------------

let mem: Memory = freshMem();
const saveMem = () => { try { mkdirSync(DIR, { recursive: true }); writeFileSync(F.mem, JSON.stringify(mem, null, 1)); } catch { /* next save */ } };
function holdLock() { try { mkdirSync(DIR, { recursive: true }); writeFileSync(F.lock, String(process.pid)); } catch { /* next tick */ } }
function releaseLock() { try { if (readFileSync(F.lock, 'utf8').trim() === String(process.pid)) unlinkSync(F.lock); } catch { /* gone */ } }
/** state.json in the runner's own format, owned by this pid (the lock's), so the dashboard shows what is happening. */
function ownState(phase: 'repairing' | 'paused' | 'backoff' | 'starting' | 'exited', detail: string, extra: Record<string, unknown> = {}) {
  const prev = readJson<Record<string, unknown>>(F.state) ?? {};
  const now = new Date().toISOString();
  const { session: _s, backoffUntil: _b, ...rest } = prev;
  try { writeFileSync(F.state, JSON.stringify({ version: 1, failures: 0, sessionsDone: 0, missionsLimit: 0, config: {}, ...rest, pid: process.pid, startedAt: mem.startedAt, updatedAt: now, phase, phaseSince: now, detail, head: head().slice(0, 7), supervisor: true, ...extra }, null, 1)); } catch { /* next */ }
}

// ---- the runner ---------------------------------------------------------------------------------------

const tsx = () => join(ROOT, 'node_modules/.bin/tsx');
let child: ChildProcess | null = null;
let restarts = 0; // runner starts after the first: they keep the founder's pause and stop flags
let outTail: string[] = [];
interface Exit { code: number | null; signal: NodeJS.Signals | null; reason: string | null }

function startRunner(args: string[]): Promise<Exit> {
  const cmd = env.SUPERVISOR_RUNNER_CMD ? ['bash', '-c', env.SUPERVISOR_RUNNER_CMD] : [tsx(), join(ROOT, 'scripts/agent/runner.ts'), ...args];
  outTail = [];
  const c = spawn(cmd[0]!, cmd.slice(1), { cwd: ROOT, env: { ...env, RUNNER_SUPERVISOR_PID: String(process.pid), ...(restarts ? { RUNNER_KEEP_FLAGS: '1' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child = c;
  const keep = (d: Buffer, err: boolean) => {
    const s = d.toString();
    (err ? process.stderr : process.stdout).write(s);
    try { appendFileSync(F.runnerOut, s); } catch { /* fine */ }
    outTail.push(...s.split('\n').filter(Boolean)); outTail = outTail.slice(-80);
  };
  c.stdout!.on('data', (d: Buffer) => keep(d, false));
  c.stderr!.on('data', (d: Buffer) => keep(d, true));
  return new Promise((done) => {
    c.on('error', (e) => { outTail.push(`spawn error: ${e.message}`); });
    c.on('close', (code, signal) => {
      child = null;
      const st = readJson<{ exitReason?: string; pid?: number }>(F.state);
      done({ code, signal, reason: st?.exitReason ?? null });
    });
  });
}
const killGroup = (sig: NodeJS.Signals) => { if (child?.pid) try { process.kill(-child.pid, sig); } catch { /* gone */ } };

/** A reason to kill a runner that is alive but not working, or null. */
export function hangReason(st: Record<string, any> | null, spawnedAt: number, now: number): string | null {
  if (!st || Date.parse(st.startedAt ?? 0) < spawnedAt - 5_000) return now - spawnedAt > STARTUP_GRACE_MS ? `no heartbeat ${Math.round((now - spawnedAt) / 1000)} s after start` : null;
  if (st.phase === 'exited') return null;
  const age = now - Date.parse(st.updatedAt);
  if (age > HEARTBEAT_STALE_MS) return `heartbeat stale for ${Math.round(age / 1000)} s in phase ${st.phase} (${short(st.detail ?? '', 80)})`;
  const since = Date.parse(st.phaseSince ?? st.updatedAt);
  if ((st.phase === 'between' || st.phase === 'starting') && now - since > BETWEEN_MAX_MS) return `stuck ${Math.round((now - since) / 60_000)} min in phase ${st.phase} (${short(st.detail ?? '', 80)})`;
  if (st.phase === 'session' && st.session) {
    const capMin = st.session.provider === 'codex' ? st.config?.codexTimeoutMin : st.config?.sessionTimeoutMin;
    const over = now - Date.parse(st.session.startedAt) - (Number(capMin) || 240) * 60_000;
    if (over > SESSION_GRACE_MS) return `session ${st.session.n} ran ${Math.round(over / 60_000)} min past its ${capMin}-min cap (the session watchdog did not stop it)`;
  }
  if (st.phase === 'backoff' && st.backoffUntil && now - Date.parse(st.backoffUntil) > SESSION_GRACE_MS) return `still in backoff ${Math.round((now - Date.parse(st.backoffUntil)) / 60_000)} min after it should have ended`;
  return null;
}

/** Runs the runner until it exits, killing it if it hangs. Also minds the dashboard and marks known-good code. */
async function superviseOnce(args: string[]): Promise<Exit & { hung: string | null }> {
  const spawnedAt = Date.now();
  let hung: string | null = null;
  const exit = startRunner(args);
  let finished: Exit | null = null;
  void exit.then((e) => { finished = e; });
  let killedAt = 0;
  while (!finished) {
    await Promise.race([exit, sleep(CHECK_MS)]);
    if (finished) break;
    const st = readJson<Record<string, any>>(F.state);
    const why: string | null = hung ? null : hangReason(st, spawnedAt, Date.now());
    if (why) { hung = why; log(`the runner looks hung: ${why}; killing its process group`); killGroup('SIGTERM'); killedAt = Date.now(); }
    if (hung && killedAt && Date.now() - killedAt > 30_000) killGroup('SIGKILL');
    markGood(spawnedAt);
  }
  return { ...(finished as Exit), hung };
}

/** The runner code is good once a runner on it has recorded a session (any outcome: it ran end to end). */
function markGood(spawnedAt: number) {
  if (git('status', '--porcelain', '--', RUNNER_CODE).stdout.trim()) return;
  const last = tail(F.sessions, 1);
  const rec = (() => { try { return JSON.parse(last) as { endedAt?: string }; } catch { return null; } })();
  if (!rec?.endedAt || Date.parse(rec.endedAt) < spawnedAt) return;
  const code = codeHash();
  if (mem.lastGood?.code === code) return;
  mem.lastGood = { commit: head(), code, at: new Date().toISOString() }; mem.rolledBackFrom = null; saveMem();
  log(`runner code at ${mem.lastGood.commit.slice(0, 7)} ran a session: marked as the known-good version`);
}

// ---- the dashboard ------------------------------------------------------------------------------------

let dashChild: ChildProcess | null = null;
async function dashboardUp(): Promise<boolean> {
  try { const r = await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/`, { signal: AbortSignal.timeout(3_000) }); return r.status > 0; } catch { return false; }
}
/** On its own timer (also while the runner is down or a repair runs, so the founder can watch). */
async function mindDashboard() {
  if (!KEEP_DASHBOARD || dashBusy) return;
  dashBusy = true;
  try { await mindDashboardOnce(); } finally { dashBusy = false; }
}
let dashBusy = false;
async function mindDashboardOnce() {
  if (await dashboardUp()) return;
  const now = Date.now();
  mem.dashboardRestarts = [...mem.dashboardRestarts.filter((t) => now - Date.parse(t) < 30 * 60_000), new Date(now).toISOString()];
  saveMem();
  if (mem.dashboardRestarts.length > 3) {
    if (!pendingFault && child) { pendingFault = { kind: 'dashboard', text: `the dashboard died ${mem.dashboardRestarts.length - 1} times in 30 min; its output: ${short(tail(F.dashOut, 15), 600)}` }; setFlag('stop'); log('the dashboard keeps dying: the runner stops at its next boundary for a repair'); }
    return;
  }
  // the first start in this process opens it in the browser, as `npm run dashboard` does; restarts after a death don't
  const open = !dashStarted;
  dashStarted = true;
  log(`the dashboard is not answering on port ${DASHBOARD_PORT}: starting it (${open ? 'opening it in the browser' : 'no browser'}; output in .local/runner/dashboard.out)`);
  const from = existsSync(F.dashOut) ? statSync(F.dashOut).size : 0;
  const fd = openSync(F.dashOut, 'a');
  try { dashChild = spawn(tsx(), [join(ROOT, 'scripts/agent/dashboard/server.ts'), ...(open ? [] : ['--no-open'])], { cwd: ROOT, detached: true, stdio: ['ignore', fd, fd] }); dashChild.unref(); }
  catch (e) { log(`could not start the dashboard: ${(e as Error).message}`); return; } finally { closeSync(fd); }
  // its address carries the access token (which changes with the checkout's path): show it, or the founder can't get in
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const url = existsSync(F.dashOut) ? dashboardAddress(readFileSync(F.dashOut).subarray(from).toString()) : null;
    if (url) { log(`dashboard: ${url}`); return; }
  }
  log('the dashboard printed no address within 20 s (see .local/runner/dashboard.out)');
}
let dashStarted = false;
/** The last address a dashboard printed ("Runner dashboard: http://127.0.0.1:<port>/?t=<token>"), or null. */
export function dashboardAddress(text: string): string | null {
  return [...text.matchAll(/Runner dashboard: (http:\/\/\S+)/g)].at(-1)?.[1] ?? null;
}
/** A fault found while the runner works (the dashboard): the runner is asked to stop at its boundary, then repair runs. */
let pendingFault: { kind: string; text: string } | null = null;

// ---- repair -------------------------------------------------------------------------------------------

function repairPrompt(f: Fault, exit: string): string {
  const past = mem.repairs.filter((r) => r.sig === f.sig).slice(-3).map((r) => `- ${r.at.slice(0, 16)}: ${r.outcome}: ${r.note}`).join('\n');
  return `Runner self-repair. You are running unattended: nobody will answer questions. The GMI session runner (scripts/agent/runner.ts and its modules, see AGENTS.md "Autonomous runner" and docs/DEVELOPMENT.md "Session runner") broke, and its supervisor (scripts/agent/supervisor.ts) stopped it and started you to fix it. The runner is not running; you are the only writer in this checkout.

The fault (${f.kind}): ${f.text}
How the runner ended: ${exit}
${past ? `Earlier repairs of this same fault:\n${past}\n` : ''}
Last lines of .local/runner/status.log:
${tail(F.log, 60)}

Last runner output (stdout/stderr):
${outTail.slice(-40).join('\n')}

Do this:
1. Find the root cause: read the code the error points at, reproduce it as cheaply as you can (unit tests in scripts/agent/*.test.ts, \`npx tsx scripts/agent/runner.ts status\`, a small script). Do not start the runner, the supervisor, the dashboard, a Minecraft server or a bot, and do not run runner:* control commands.
2. If it is a defect in the runner's code (scripts/agent/**: runner.ts, runner-lib.ts, providers.ts, dashboard/**), make the smallest fix that removes the cause, add a regression test if one is cheap, and run \`npm run check\` until it passes. Never edit ${PROTECTED.join(', ')}: they are the safety checks, hooks, steering signatures and this supervisor; if the fix needs one of them, don't make it, and write a "- [decision] runner repair needs <file>: <why>" line in docs/STATUS.md "## Founder input wanted" instead. Never weaken a check, a timeout, a permission or a test to make the fault go away.
3. If the cause is outside the code (network down, a login expired, a full disk, a provider outage), change no code. If the founder must act, add a "- [blocked] <what to do>" line to docs/STATUS.md "## Founder input wanted".
4. If the working tree had someone else's uncommitted work, follow AGENTS.md "Recovering interrupted work" first.
5. Add one line under docs/STATUS.md "## Runner" (create it before "## Open branches" if missing): "- Runner repair (${stamp()}): <cause> -> <what you changed, or why nothing>." Commit with a message starting "runner repair:", push (\`npm run handoff\` must pass), and stop.
End your final message with exactly one line: "REPAIR: fixed - <one line>", "REPAIR: environment - <one line>" or "REPAIR: unfixed - <one line>".`;
}

function claudeBin(): string | null {
  for (const c of [env.SUPERVISOR_CLAUDE_BIN, env.CLAUDE_BIN, join(homedir(), '.local/bin/claude')]) if (c && existsSync(c)) return c;
  return spawnSync('sh', ['-lc', 'command -v claude'], { encoding: 'utf8' }).stdout.trim() || null;
}

/** One repair session; returns its outcome after checking its work independently. */
async function repair(f: Fault, exit: string): Promise<Repair> {
  const from = head(), at = new Date().toISOString();
  const rec = (outcome: Repair['outcome'], note: string): Repair => { const r = { at, sig: f.sig, outcome, note: short(note, 300), from: from.slice(0, 7), to: head().slice(0, 7) }; mem.repairs = [...mem.repairs, r].slice(-50); saveMem(); return r; };
  const bin = claudeBin();
  if (!bin) return rec('unavailable', 'the Claude Code CLI was not found');
  const pull = git('pull', '--ff-only');
  if (pull.status === 0 && head() !== from && codeHash() !== codeHash(from)) return rec('fixed', 'new runner code arrived with git pull; trying it first');
  ownState('repairing', `repairing the runner: ${short(f.text, 140)}`);
  log(`repair session starting (${REPAIR_MODEL} effort ${REPAIR_EFFORT}) for: ${short(f.text, 160)}`);
  mkdirSync(F.repairs, { recursive: true });
  const transcript = join(F.repairs, `${at.replace(/[:.]/g, '-')}.json`);
  const keyDir = join(homedir(), '.config/gmi-runner');
  const settings = JSON.stringify({ permissions: { deny: [`Read(/${keyDir}/**)`, `Edit(/${keyDir}/**)`] } });
  const sessEnv: NodeJS.ProcessEnv = { ...env, GMI_RUNNER_SESSION: '1', PATH: `${join(homedir(), '.local/bin')}:/opt/homebrew/bin:${env.PATH ?? ''}` };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'RUNNER_KEY_FILE', 'RUNNER_SUPERVISOR_PID']) delete sessEnv[k];
  const out = await new Promise<string>((done) => {
    const c = spawn(bin, ['-p', '--model', REPAIR_MODEL, '--effort', REPAIR_EFFORT, '--permission-mode', 'auto', '--settings', settings, '--output-format', 'json'],
      { cwd: ROOT, env: sessEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let buf = '';
    c.stdout!.on('data', (d: Buffer) => { buf += d.toString(); });
    c.stderr!.on('data', (d: Buffer) => { buf += d.toString(); });
    c.on('error', (e) => { buf += `spawn error: ${e.message}`; });
    const timer = setTimeout(() => { log('repair session over its time cap: stopping it'); try { process.kill(-c.pid!, 'SIGTERM'); } catch { /* gone */ } }, REPAIR_TIMEOUT_MS);
    c.on('close', () => { clearTimeout(timer); done(buf); });
    c.stdin!.end(repairPrompt(f, exit));
  });
  try { writeFileSync(transcript, out); } catch { /* fine */ }
  const result = (() => { try { const j = JSON.parse(out.trim().split('\n').at(-1) ?? ''); return { text: String(j.result ?? ''), error: Boolean(j.is_error) }; } catch { return { text: out, error: true }; } })();
  const verdict = result.text.match(/REPAIR:\s*(fixed|environment|unfixed)\s*-?\s*(.*)$/im);
  const note = verdict?.[2] ?? short(result.text, 200);
  if (!verdict && result.error && /limit|rate|overloaded|quota/i.test(result.text) && head() === from) return rec('unavailable', `the repair session could not run: ${short(result.text, 160)}`);

  // Check its work independently: protected files, the project check, everything pushed.
  const to = head();
  if (to !== from) {
    const touched = git('diff', '--name-only', `${from}..${to}`, '--', ...PROTECTED).stdout.trim();
    const check = touched ? null : spawnSync('bash', ['-lc', CHECK_CMD], { cwd: ROOT, encoding: 'utf8', timeout: 15 * 60_000 });
    if (touched || check?.status !== 0) {
      const why = touched ? `it changed protected files (${touched.split('\n').join(', ')})` : `\`${CHECK_CMD}\` fails after it: ${short((check?.stdout ?? '') + (check?.stderr ?? ''), 300)}`;
      git('reset', '--hard', '-q'); // a failed check may leave build output; the tree was clean when the repair ended (handoff) or is the repair's own
      const rv = git('revert', '--no-edit', `${from}..${to}`);
      if (rv.status !== 0) { git('revert', '--abort'); alert('runner repair', `could not revert a bad repair (${from.slice(0, 7)}..${to.slice(0, 7)}): ${why}`); }
      else { git('push', '-q'); log(`repair reverted: ${why}`); }
      return rec('reverted', why);
    }
  }
  if (git('status', '--porcelain').stdout.trim() || git('rev-list', '--count', '@{u}..HEAD').stdout.trim() !== '0') {
    const p = git('push', '-q');
    log(`repair session left work unpushed or uncommitted${p.status === 0 ? '; pushed its commits' : ''}`);
  }
  const outcome: Repair['outcome'] = verdict ? (verdict[1]!.toLowerCase() as Repair['outcome']) : to !== from ? 'fixed' : 'unfixed';
  log(`repair session ended: ${outcome}${to !== from ? ` (${from.slice(0, 7)}..${to.slice(0, 7)})` : ', no commits'}: ${short(note, 160)}`);
  return rec(outcome, note);
}

/** Restore scripts/agent/ to the last runner code that ran a session (a commit, pushed). */
function rollback(f: Fault): boolean {
  const good = mem.lastGood!;
  const current = codeHash();
  if (git('status', '--porcelain', '--', RUNNER_CODE).stdout.trim()) git('stash', 'push', '-q', '-m', 'supervisor: uncommitted runner edits before a rollback', '--', RUNNER_CODE);
  const keep = ['scripts/agent/supervisor.ts']; // old runner code ran fine with the rest; not an older supervisor than the one rolling back
  const co = git('checkout', good.commit, '--', RUNNER_CODE);
  if (co.status !== 0) { log(`rollback failed: ${short(co.stderr)}`); return false; }
  git('checkout', 'HEAD', '--', ...keep);
  const msg = `runner rollback: scripts/agent to ${good.commit.slice(0, 7)} (last code that ran a session) after repeated fault\n\n${short(f.text, 400)}`;
  const c = git('commit', '-q', '-m', msg, '--', RUNNER_CODE);
  if (c.status !== 0) { log(`rollback commit failed: ${short(c.stderr || c.stdout)}`); git('checkout', 'HEAD', '--', RUNNER_CODE); return false; }
  git('push', '-q');
  mem.rolledBackFrom = current; saveMem();
  alert('runner rolled back', `repairs did not fix "${short(f.text, 80)}"; runner code restored to ${good.commit.slice(0, 7)}. Details: .local/runner/status.log`);
  return true;
}

/** Wait for the founder: resume (pause flag removed), stop, or new runner code. 'stop' or 'go'. */
async function hold(why: string): Promise<'stop' | 'go'> {
  setFlag('pause');
  alert('runner needs you', `${why}. It is holding; fix or resume from the dashboard (or npm run runner:resume). Log: .local/runner/status.log`);
  const code = codeHash();
  for (let i = 0; ; i++) {
    ownState('paused', `runner fault, needs the founder: ${short(why, 160)}`);
    if (hasFlag('stop')) { takeFlag('stop'); return 'stop'; }
    if (!hasFlag('pause')) { log('resumed by the founder: restarting the runner'); return 'go'; }
    if (i % Math.max(1, Math.round(60_000 / Math.max(CHECK_MS, 5_000))) === 0 && git('pull', '--ff-only', '-q').status === 0 && codeHash() !== code) { takeFlag('pause'); log('new runner code arrived: restarting the runner on it'); return 'go'; }
    await sleep(Math.max(CHECK_MS, 5_000));
  }
}

/** Interruptible by the stop flag. */
async function waitFor(t: number, detail: string): Promise<'stop' | 'go'> {
  const end = Date.now() + t;
  ownState('backoff', detail, { backoffUntil: new Date(end).toISOString() });
  while (Date.now() < end) { if (hasFlag('stop')) { takeFlag('stop'); return 'stop'; } await sleep(Math.min(5_000, end - Date.now())); }
  return 'go';
}

// ---- main ---------------------------------------------------------------------------------------------

let quitting = false;
async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a.startsWith('--verify'))) { // the runner's checks run unsupervised
    const r = spawnSync(tsx(), [join(ROOT, 'scripts/agent/runner.ts'), ...args], { cwd: ROOT, stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  mkdirSync(DIR, { recursive: true });
  const lockPid = Number(readJson<number>(F.lock) ?? 0);
  if (lockPid && lockPid !== process.pid && pidAlive(lockPid)) { console.error(`a runner (or its supervisor) is already the writer for this checkout (pid ${lockPid})`); process.exit(1); }
  const carried = readJson<Memory>(F.mem);
  mem = carried && carried.pid === process.pid ? carried : { ...freshMem(), ...(carried ? { faults: carried.faults, repairs: carried.repairs, lastGood: carried.lastGood, rolledBackFrom: carried.rolledBackFrom } : {}) };
  mem.pid = process.pid;
  if (!mem.lastGood) {
    const last = (() => { try { return JSON.parse(tail(F.sessions, 1)) as { headBefore?: string; endedAt?: string }; } catch { return null; } })();
    const commit = last?.headBefore ? git('rev-parse', last.headBefore).stdout.trim() : '';
    if (commit) mem.lastGood = { commit, code: codeHash(commit), at: last!.endedAt ?? new Date().toISOString() };
  }
  saveMem();
  holdLock();
  const selfHash = createHash('sha1').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => {
    if (quitting) { killGroup('SIGKILL'); process.exit(130); }
    quitting = true;
    log(`${sig}: stopping the runner (it ends its session first) and exiting`);
    if (child) killGroup(sig); else { ownState('exited', `supervisor stopped by ${sig}`, { exitReason: `stopped by ${sig}` }); releaseLock(); process.exit(130); }
  });
  process.on('exit', () => releaseLock());
  void mindDashboard();
  setInterval(() => void mindDashboard(), Math.max(CHECK_MS, 60_000)).unref();
  log(`started (pid ${process.pid}${args.length ? `, runner args: ${args.join(' ')}` : ''}${mem.lastGood ? `, known-good runner code ${mem.lastGood.commit.slice(0, 7)}` : ''})`);

  for (;;) {
    const r = await superviseOnce(args);
    holdLock(); // the runner released it on exit; keep other writers out while deciding
    if (quitting) { ownState('exited', 'supervisor stopped', { exitReason: r.reason ?? 'stopped' }); return; }
    const fault = pendingFault; pendingFault = null;
    const deliberate = !r.hung && (r.code === 0 || r.code === 130);
    if (deliberate && !fault) { log(`the runner exited deliberately (${r.reason ?? `code ${r.code}`}): supervision ends`); return; }
    if (r.code === 2 && !r.hung) {
      alert('runner blocked', `no provider can start a session (${r.reason ?? 'login'}); retrying every ${Math.round(AUTH_RETRY_MS / 60_000)} min`);
      if ((await waitFor(AUTH_RETRY_MS, `no provider login: retrying at ${stamp()}`)) === 'stop') return;
      continue;
    }
    const kind = fault ? fault.kind : r.hung ? 'hang' : r.code === 75 ? 'runner-asked' : 'crash';
    const text = fault ? fault.text : r.hung ?? `${r.reason ?? `exit code ${r.code}${r.signal ? `, signal ${r.signal}` : ''}`}${outTail.length ? `; last output: ${short(outTail.slice(-6).join(' | '), 400)}` : ''}`;
    const f: Fault = { at: new Date().toISOString(), sig: faultSignature(kind, fault ? fault.text : r.hung ? r.hung.replace(/\d+/g, '') : r.reason ?? String(r.code)), kind, text };
    mem.faults = [...mem.faults, f].slice(-100); saveMem();
    const plan = planFor(f, mem, Date.now(), codeHash(), kind === 'runner-asked' || kind === 'dashboard');
    log(`fault (${kind}): ${short(text, 240)} -> ${plan.do}${plan.do === 'hold' ? ` (${plan.why})` : ''}`);
    if (plan.do === 'restart') { if ((await waitFor(RESTART_DELAY_MS, `restarting the runner after: ${short(text, 120)}`)) === 'stop') return; }
    else if (plan.do === 'repair') {
      const out = await repair(f, `${kind}: ${text}`);
      if (out.outcome === 'environment' || out.outcome === 'unavailable') { if ((await waitFor(ENV_FAULT_WAIT_MS, `waiting after a repair found an outside cause: ${short(out.note, 120)}`)) === 'stop') return; }
      if (kind === 'dashboard') mem.dashboardRestarts = [];
    } else if (plan.do === 'rollback') { if (!rollback(f) && (await hold(`rollback to ${mem.lastGood!.commit.slice(0, 7)} failed after: ${short(text, 120)}`)) === 'stop') return; }
    else if ((await hold(`${short(text, 140)} (${plan.why})`)) === 'stop') return;
    // New supervisor code (a pull or a repair's merge from elsewhere): load it before the next start.
    const nowHash = createHash('sha1').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
    const execve = (process as unknown as { execve?: (f: string, a: string[], e: NodeJS.ProcessEnv) => never }).execve;
    if (nowHash !== selfHash && !git('status', '--porcelain', '--', 'scripts/agent/supervisor.ts').stdout.trim() && typeof execve === 'function') {
      log('supervisor code changed: restarting in place (same pid, lock kept)'); saveMem();
      execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], env);
    }
    if (takeFlag('stop')) { log('stop requested while the runner was down: supervision ends'); ownState('exited', 'stopped', { exitReason: 'stop requested' }); return; }
    log('starting the runner again');
    restarts++;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => { releaseLock(); process.exit(0); }, (e) => { log(`supervisor error: ${(e as Error).stack ?? e}`); releaseLock(); process.exit(1); });
}

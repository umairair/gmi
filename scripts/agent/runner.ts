/**
 * Session runner: one fresh, unattended Claude Code session per bounded mission, back to back.
 * The repo is the only memory between sessions (AGENTS.md); this script only launches sessions,
 * checks the handoff, backs off on usage limits, pauses on repeated failure and alerts the founder.
 *
 *   npm run runner                     run missions until stopped, blocked or paused
 *   npm run runner -- --verify-handoff two short sessions that prove the handoff works, then exit
 *   npm run runner -- --missions 3     stop after N missions
 *   npm run runner:status              lock, recent log, pending alerts
 *   npm run runner:stop                stop after the current session (graceful)
 *
 * Between sessions it also reads the ROADMAP diff: a criterion worked on in 3+ sessions without being
 * met gets a "change the approach or reassess" note in the next prompt, and every REVIEW_EVERY mission
 * sessions that ticked something, the next session is an independent review of those ticks.
 * Each session streams to .local/runner/sessions/<time>-s<n>.jsonl (the full transcript); one that goes
 * silent for RUNNER_IDLE_TIMEOUT_MIN minutes (no stream output and no file written under artifacts/)
 * is stopped as hung.
 *
 * State (gitignored, this machine only): .local/runner/{lock,status.log,alerts.json,criteria.json,stop,sessions/}.
 * Uses the founder's own Claude Code CLI login in auto permission mode; never an API key.
 * Every session runs on MODEL at EFFORT (below), pinned rather than the CLI default.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { emptyCriteriaState, limitWait, parseFounderItems, recordMission, reviewDue, streamEvent, stuckNote, type CriteriaState, type FounderItem } from './runner-lib.ts';

const ROOT = new URL('../..', import.meta.url).pathname;
const DIR = join(ROOT, '.local/runner');
const LOCK = join(DIR, 'lock');
const LOG = join(DIR, 'status.log');
const ALERTS = join(DIR, 'alerts.json');
const STOP = join(DIR, 'stop');
const SESSIONS = join(DIR, 'sessions');
const MAX_FAILURES = 3;
// Founder instruction (TASTE 2026-11-26): every runner session is Opus 5.5 at high effort, never the CLI's default.
const MODEL = 'claude-opus-5-5';
const EFFORT = 'high';
let current: ReturnType<typeof spawn> | null = null; // the live session, killed if the runner stops
const SESSION_TIMEOUT_MS = Number(process.env.RUNNER_SESSION_TIMEOUT_MIN ?? 240) * 60_000;
// Longer than any legitimate silence: a foreground tool call is capped at 10 min, and game runs write logs as they go.
const IDLE_MS = Number(process.env.RUNNER_IDLE_TIMEOUT_MIN ?? 20) * 60_000;
const REVIEW_EVERY = Number(process.env.RUNNER_REVIEW_EVERY ?? 5); // mission sessions between reviews; 0 = never
const KEEP_TRANSCRIPTS = 60;
const CRITERIA = join(DIR, 'criteria.json');

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'verify-handoff': { type: 'boolean', default: false }, missions: { type: 'string', default: '0' } },
});

// ---- small helpers ---------------------------------------------------------------------------

const stamp = () => new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
function log(msg: string) {
  mkdirSync(DIR, { recursive: true });
  const line = `${stamp()}  ${msg}`;
  appendFileSync(LOG, line + '\n');
  console.log(line);
}
const git = (...a: string[]) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const head = () => git('rev-parse', '--short', 'HEAD').stdout.trim();
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (s: string, n = 160) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** macOS notification (the founder's alert channel); logged either way. */
function alert(kind: string, text: string) {
  log(`ALERT [${kind}] ${text}`);
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  spawnSync('osascript', ['-e', `display notification "${esc(short(text, 200))}" with title "AI Player: ${esc(kind)}" sound name "Glass"`]);
}

function claudeBin(): string {
  const cands = [process.env.CLAUDE_BIN, join(homedir(), '.local/bin/claude')].filter(Boolean) as string[];
  for (const c of cands) if (existsSync(c)) return c;
  const w = spawnSync('sh', ['-lc', 'command -v claude'], { encoding: 'utf8' }).stdout.trim();
  if (w) return w;
  throw new Error('Claude Code CLI not found (install it, or set CLAUDE_BIN)');
}

/** The child environment: the founder's subscription login, never an API key (different billing). */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;
  env.AI_PLAYER_RUNNER_SESSION = '1'; // lets the Stop hook tell runner sessions from interactive ones
  env.PATH = `${join(homedir(), '.local/bin')}:${env.PATH ?? ''}`;
  return env;
}

function checkAuth(bin: string): string | null {
  const r = spawnSync(bin, ['auth', 'status'], { encoding: 'utf8', env: childEnv(), timeout: 60_000 });
  try {
    const s = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string };
    if (!s.loggedIn) return 'the Claude Code CLI is not logged in: run `~/.local/bin/claude auth login` once (your Claude Max account)';
    if (/api/i.test(s.authMethod ?? '')) return `the CLI is using ${s.authMethod}, not your subscription login; log in with \`claude auth login\``;
    return null;
  } catch { return `could not read \`claude auth status\`: ${short(r.stdout + r.stderr)}`; }
}

// ---- handoff state ---------------------------------------------------------------------------

function handoffProblem(): string | null {
  const r = spawnSync('bash', [join(ROOT, 'scripts/agent/handoff-check.sh')], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? null : short(r.stderr || r.stdout, 300);
}

const roadmapAt = (rev: string) => git('show', `${rev}:docs/ROADMAP.md`).stdout ?? '';
function loadCriteria(): CriteriaState {
  try { return { ...emptyCriteriaState(), ...JSON.parse(readFileSync(CRITERIA, 'utf8')) }; } catch { return emptyCriteriaState(); }
}
const saveCriteria = (s: CriteriaState) => writeFileSync(CRITERIA, JSON.stringify(s, null, 1));

/**
 * Newest modification time of any file under artifacts/, where game runs, harnesses and smoke tests
 * write as they go. Not .local/: the founder's always-on test server autosaves there while nothing happens.
 */
function lastFileWrite(): number {
  let newest = 0;
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const p = join(dir, name);
      try {
        const st = statSync(p);
        if (st.isDirectory()) { if (depth < 6) walk(p, depth + 1); } else if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch { /* vanished */ }
    }
  };
  walk(join(ROOT, 'artifacts'), 0);
  return newest;
}

function pruneTranscripts() {
  const files = readdirSync(SESSIONS).filter((f) => /\.jsonl?$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP_TRANSCRIPTS))) try { unlinkSync(join(SESSIONS, f)); } catch { /* gone */ }
}

function founderItems(): FounderItem[] {
  return parseFounderItems(existsSync(join(ROOT, 'docs/STATUS.md')) ? readFileSync(join(ROOT, 'docs/STATUS.md'), 'utf8') : '');
}

function alertNewFounderItems(): { blocked: string | null } {
  const sent: string[] = existsSync(ALERTS) ? JSON.parse(readFileSync(ALERTS, 'utf8')) : [];
  let blocked: string | null = null;
  for (const it of founderItems()) {
    if (it.kind === 'blocked') blocked = it.text;
    const h = createHash('sha1').update(it.kind + it.text).digest('hex').slice(0, 16);
    if (sent.includes(h)) continue;
    sent.push(h);
    alert(it.kind === 'playtest' ? 'playtest ready' : it.kind === 'decision' ? 'decision needed' : 'blocked', it.text);
  }
  writeFileSync(ALERTS, JSON.stringify(sent.slice(-200)));
  return { blocked };
}

// ---- one session -----------------------------------------------------------------------------

const RUNNER_NOTE = `You are running unattended under the AI Player session runner (AGENTS.md "Autonomous runner"); nobody will answer questions in this session.`;
const MISSION_PROMPT = `Continue the current mission. ${RUNNER_NOTE} Do one bounded mission, or one coherent part of it, exactly as AGENTS.md describes: verify, implement, test proportionately, commit and push each unit, update docs/STATUS.md (and ROADMAP), and end the session at the mission's exit criteria or after a substantial unit of work. Anything that needs the founder goes in docs/STATUS.md "## Founder input wanted" as "- [playtest] ..." (ready to play, with the commands) or "- [decision] ..." lines, then carry on with work you can do alone. If nothing useful can proceed without the founder, add "- [blocked] <the specific blocker>" there, commit, push and stop.`;

/** A review session: an independent check of the criteria ticked since the last one (.agents/skills/independent-review). */
function reviewPrompt(s: CriteriaState): string {
  const since = s.reviewBase ? `the commits ${s.reviewBase}..HEAD` : 'the commits since the last review in docs/reviews/';
  const list = s.tickedSinceReview.map((k) => `"${k.slice(0, 160)}"`).join('; ');
  return `Independent review. ${RUNNER_NOTE} You are the reviewer, not the author: follow .agents/skills/independent-review/SKILL.md for ${since}, centred on the roadmap criteria ticked in them: ${list}. Reproduce each one's recorded evidence with its own command, the cheapest representative run within AGENTS.md's time caps (no single test run over ~10 minutes); with a player online, mark real-server checks Not checked rather than disturbing them. Untick any criterion whose evidence does not reproduce and log it under ROADMAP "Criteria changes"; write docs/reviews/<date>-runner-review.md; fix only small clear defects; put the rest in STATUS "Next action"; commit and push. Don't start new mission work in this session.`;
}

interface SessionResult { ok: boolean; text: string; turns?: number; cost?: number; durationMs: number; timedOut: boolean; idle: string | null; transcript: string }

async function runSession(bin: string, prompt: string, n: number): Promise<SessionResult> {
  mkdirSync(SESSIONS, { recursive: true });
  pruneTranscripts();
  const transcript = join(SESSIONS, `${new Date().toISOString().replace(/[:.]/g, '-')}-s${n}.jsonl`);
  const t0 = Date.now();
  return await new Promise((resolve) => {
    const child = spawn(bin, ['-p', prompt, '--model', MODEL, '--effort', EFFORT, '--permission-mode', 'auto', '--output-format', 'stream-json', '--verbose'], { cwd: ROOT, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    current = child;
    const file = createWriteStream(transcript);
    let buf = '', stderr = '', timedOut = false, idle: string | null = null, lastEvent = Date.now(), lastWhat = 'start';
    let result: Record<string, unknown> | undefined;
    const stop = () => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 30_000).unref(); };
    child.stdout.on('data', (d: Buffer) => {
      file.write(d); lastEvent = Date.now(); buf += d;
      const lines = buf.split('\n'); buf = lines.pop() ?? '';
      for (const l of lines) { const e = streamEvent(l); if (e.result) result = e.result; if (e.what) lastWhat = e.what; }
    });
    child.stderr.on('data', (d: Buffer) => { stderr += d; lastEvent = Date.now(); file.write(JSON.stringify({ type: 'runner_stderr', text: String(d) }) + '\n'); });
    const timer = setTimeout(() => { timedOut = true; stop(); }, SESSION_TIMEOUT_MS);
    // Hung-session watchdog: a silent stream AND nothing written under artifacts/ (a game run in progress).
    const watch = setInterval(() => {
      const quiet = Date.now() - Math.max(lastEvent, lastFileWrite());
      if (quiet < IDLE_MS || idle) return;
      idle = `silent for ${Math.round(quiet / 60_000)} min after ${lastWhat}`;
      log(`session ${n}: ${idle}; stopping it as hung`);
      stop();
    }, 60_000);
    child.on('close', (code) => {
      clearTimeout(timer); clearInterval(watch); current = null;
      if (buf) { const e = streamEvent(buf); if (e.result) result = e.result; }
      file.end(JSON.stringify({ type: 'runner_exit', code, timedOut, idle }) + '\n');
      let text = stderr, ok = code === 0 && !timedOut && !idle, turns: number | undefined, cost: number | undefined;
      if (result) {
        text = `${result.result ?? ''} ${result.subtype ?? ''} ${stderr}`; ok = ok && !result.is_error;
        turns = result.num_turns as number | undefined; cost = result.total_cost_usd as number | undefined;
      } else if (!stderr) text = `no result (exit ${code}, last event: ${lastWhat})`;
      resolve({ ok, text, turns, cost, durationMs: Date.now() - t0, timedOut, idle, transcript });
    });
  });
}

// ---- main loop -------------------------------------------------------------------------------

function takeLock() {
  mkdirSync(DIR, { recursive: true });
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    if (alive(pid)) throw new Error(`a runner is already the writer for this checkout (pid ${pid})`);
  }
  writeFileSync(LOCK, String(process.pid));
  const release = () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ } };
  process.on('exit', () => { current?.kill('SIGTERM'); release(); });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { log(`runner stopped (${sig})`); process.exit(130); });
}

function status() {
  const pid = existsSync(LOCK) ? Number(readFileSync(LOCK, 'utf8')) : 0;
  console.log(pid && alive(pid) ? `runner: RUNNING (pid ${pid}) - the sole writer for this checkout` : 'runner: not running');
  if (existsSync(STOP)) console.log('stop requested: it will stop after the current session');
  const items = founderItems();
  if (items.length) { console.log('\nFounder input wanted (docs/STATUS.md):'); for (const i of items) console.log(`  [${i.kind}] ${i.text}`); }
  if (existsSync(LOG)) { console.log('\nRecent log (.local/runner/status.log):'); console.log(readFileSync(LOG, 'utf8').trimEnd().split('\n').slice(-25).join('\n')); }
}

async function main() {
  if (positionals[0] === 'status') return status();
  if (positionals[0] === 'stop') { mkdirSync(DIR, { recursive: true }); writeFileSync(STOP, stamp()); console.log('stop requested: the runner stops after its current session'); return; }

  takeLock();
  if (existsSync(STOP)) unlinkSync(STOP);
  const bin = claudeBin();
  const authProblem = checkAuth(bin);
  if (authProblem) { alert('blocked', `Runner can't start: ${authProblem}`); process.exit(2); }

  const verify = Boolean(args['verify-handoff']);
  const maxMissions = verify ? 2 : Number(args.missions);
  log(`runner started (pid ${process.pid}, ${verify ? 'handoff verification: 2 sessions' : maxMissions ? `${maxMissions} missions` : 'until stopped'}, ${MODEL} effort ${EFFORT}, HEAD ${head()})`);

  let failures = 0, backoffStep = 0, n = 0, recovery: string | null = null;
  for (;;) {
    if (existsSync(STOP)) { unlinkSync(STOP); log('stop requested: runner exits at the mission boundary'); return; }
    if (maxMissions && n >= maxMissions) { log(`done: ${n} sessions`); return; }

    const pull = git('pull', '--ff-only');
    if (pull.status !== 0) log(`git pull --ff-only failed: ${short(pull.stderr)}`);
    const before = head();
    const pending = handoffProblem();
    const { blocked } = alertNewFounderItems();
    if (blocked && !verify) { log(`paused: STATUS reports a blocker: ${blocked}`); return; }

    n++;
    let crit = loadCriteria();
    const review = !verify && reviewDue(crit, REVIEW_EVERY);
    const stuck = verify || review ? null : stuckNote(crit);
    let prompt = review ? reviewPrompt(crit) : stuck ? `${MISSION_PROMPT}\n\n${stuck}` : MISSION_PROMPT;
    if (verify) prompt = n === 1
      ? `Runner handoff check 1 of 2. ${RUNNER_NOTE} Do only AGENTS.md "Continue the current mission" steps 1-3 (npm run resume, read the core docs, npm run doctor and npm run check). Then add a line to docs/STATUS.md under a "## Runner" section (create it before "## Open branches" if missing): "- Handoff check 1 (${stamp()}): next action found = <the next action, in one line>; npm run check <passed|failed>." Commit with message "runner: handoff check 1", push, and stop. Do not start implementation.`
      : `Runner handoff check 2 of 2. ${RUNNER_NOTE} Run npm run resume. Confirm docs/STATUS.md "## Runner" has handoff check 1's line from the previous session and that its next action matches STATUS "Next action". Add "- Handoff check 2 (${stamp()}): found check 1 = <yes|no>; next action matches = <yes|no>; <one-line note>." Commit with message "runner: handoff check 2", push, and stop. Do not start implementation.`;
    else if (recovery || pending) prompt = `The previous session ended with: ${recovery ?? pending}. First recover per AGENTS.md "Recovering interrupted work" (inspect, finish or park on a wip branch, push), then: ${prompt}`;
    const kind = [verify && 'handoff check', review && `review of ${crit.tickedSinceReview.length} ticked criteria`, stuck && 'stuck-criteria note', (recovery || pending) && 'recovery'].filter(Boolean).join(', ');
    log(`session ${n} start${kind ? ` (${kind})` : ''} at ${before}`);

    const r = await runSession(bin, prompt, n);
    const mins = Math.round(r.durationMs / 60_000);
    const wait = limitWait(r.text, backoffStep);
    if (!r.ok && wait !== null) {
      backoffStep++; n--;
      log(`session hit a usage limit after ${mins} min: waiting ${Math.round(wait / 60_000)} min (${short(r.text, 120)})`);
      await sleep(wait);
      continue;
    }
    backoffStep = 0;
    const after = head();
    const commits = Number(git('rev-list', '--count', `${before}..${after}`).stdout.trim() || 0);
    const problem = handoffProblem();
    const progressed = commits > 0;
    const cost = r.cost !== undefined ? `, $${r.cost.toFixed(2)} API-equivalent` : '';
    log(`session ${n} end: ${mins} min, ${r.turns ?? '?'} turns${cost}, ${commits} commit(s), handoff ${problem ? 'NOT ok' : 'ok'}${r.timedOut ? ', TIMED OUT' : ''}${r.idle ? `, HUNG (${r.idle})` : ''}${r.ok ? '' : ', session error'}: ${short(r.text)}`);
    alertNewFounderItems();

    // What the session did to the roadmap: ticks feed the next review, unmet edits count as attempts.
    if (!verify && commits > 0) {
      crit = loadCriteria();
      if (review && r.ok && !problem) crit = { ...crit, tickedSinceReview: [], missionsSinceReview: 0, reviewBase: null };
      else if (!review) {
        crit = recordMission(crit, roadmapAt(before), roadmapAt(after), before);
        const s = stuckNote(crit);
        if (s) log(`stuck criteria (next prompt gets a reassess note): ${Object.entries(crit.attempts).filter(([, k]) => k >= 3).map(([c, k]) => `${short(c, 60)} x${k}`).join('; ')}`);
      }
      saveCriteria(crit);
    }

    if (verify) {
      const st = readFileSync(join(ROOT, 'docs/STATUS.md'), 'utf8');
      const line = st.match(new RegExp(`^- Handoff check ${n} .*$`, 'm'))?.[0];
      if (problem || !progressed || !line) { alert('blocked', `Handoff check ${n} failed: ${problem ?? (!progressed ? 'no commit' : 'no STATUS line')}`); process.exit(1); }
      log(`handoff check ${n} OK: ${short(line, 200)}`);
      continue;
    }

    if (problem || !progressed || !r.ok) {
      failures++;
      recovery = problem
        ?? (r.idle ? `the runner stopping it as hung: ${r.idle} (its transcript: ${r.transcript.slice(ROOT.length)}); don't repeat a wait on output that may never come, bound every wait with a timeout`
        : !r.ok ? `a session error (${short(r.text, 120)})` : 'no commits (no progress)');
      if (failures >= MAX_FAILURES) {
        alert('blocked', `Runner paused after ${failures} failed sessions in a row. Last: ${recovery}. Log: .local/runner/status.log`);
        return;
      }
    } else { failures = 0; recovery = null; }
  }
}

main().catch((e) => { log(`runner error: ${(e as Error).message}`); process.exit(1); });

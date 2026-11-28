/**
 * Session runner: one fresh, unattended Claude Code session per bounded mission, back to back.
 * The repo is the only memory between sessions (AGENTS.md); this script only launches sessions,
 * checks the handoff, backs off on usage limits, pauses on repeated failure and alerts the founder.
 *
 *   npm run runner                     run missions until stopped (pauses itself on a blocker)
 *   npm run runner -- --verify-handoff two short sessions that prove the handoff works, then exit
 *   npm run runner -- --missions 3     stop after N missions
 *   npm run runner:status              lock, state, flags, pending steering, recent log, founder items
 *   npm run runner:stop                stop after the current session (graceful)
 *   npm run runner:pause | runner:resume   hold at the next session boundary / carry on
 *   npm run runner:steer -- "<text>" [--now]   a founder message for the next session (or the live one)
 *
 * The local dashboard (npm run dashboard) drives the same controls through the files in
 * scripts/agent/runner-control.ts: state.json (heartbeat), sessions.jsonl, config.json (model, effort,
 * timeouts, read at each session start), steering messages and flags (pause, abort, wrap-up, ...).
 *
 * Between sessions it also reads the ROADMAP diff: a criterion worked on in stuckThreshold+ sessions
 * without being met gets a "change the approach or reassess" note in the next prompt, and every
 * reviewEvery mission sessions that ticked something, the next session is an independent review of them.
 * Each session streams to .local/runner/sessions/<time>-s<n>.jsonl (the full transcript, each line
 * stamped with `_at`); one that goes silent for idleTimeoutMin minutes (no stream output and no file
 * written under artifacts/) is stopped as hung. Sessions take stream-json input, so founder steering
 * can reach a session while it works.
 *
 * Uses the founder's own Claude Code CLI login in auto permission mode; never an API key.
 * Every session runs on the configured model and effort (default: DEFAULT_CONFIG), never the CLI default.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  criteriaDelta, dayUse, emptyCriteriaState, scheduleGate, inputEcho, inputResult, inputSent, inputShouldClose, isLimitResult, limitWait, liveInput, parseFounderItems,
  recordMission, reviewDue, stampLine, streamEvent, stuckNote, userMessage, type CriteriaState, type FounderItem,
} from './runner-lib.ts';
import {
  appendSessionRecord, appendSteer, DEFAULT_CONFIG, effectiveConfig, FLAGS, hasFlag, liveSteerText, markSteerDelivered, pendingOf,
  pidAlive, readConfigFile, readSessionRecords, readState, readSteerLog, requeueSteers, runnerPaths, setFlag, steerPromptBlock, takeFlag, WRAP_UP_TEXT, writeState,
  type LiveSession, type RunnerConfig, type RunnerPhase, type RunnerState, type SessionRecord, type SteerMessage, type SteerTarget,
} from './runner-control.ts';

const ROOT = process.env.RUNNER_ROOT ? resolve(process.env.RUNNER_ROOT) : fileURLToPath(new URL('../..', import.meta.url));
const P = runnerPaths(ROOT);
const KEEP_TRANSCRIPTS = 60;
const POLL_MS = 2_000;       // flags and live steering
const HEARTBEAT_MS = 5_000;  // state.json
const EXIT_DRAIN_MS = 3_000; // after the CLI exits, how long its output may still arrive (a descendant may hold the pipes)
let current: ReturnType<typeof spawn> | null = null; // the live session, killed if the runner stops
let stopCurrent: ((why: string) => void) | null = null; // ends the live session gracefully (SIGTERM, then SIGKILL)

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'verify-handoff': { type: 'boolean', default: false }, missions: { type: 'string', default: '0' }, now: { type: 'boolean', default: false } },
});

// ---- small helpers ---------------------------------------------------------------------------

const stamp = () => new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
function log(msg: string) {
  mkdirSync(P.dir, { recursive: true });
  const line = `${stamp()}  ${msg}`;
  appendFileSync(P.log, line + '\n');
  console.log(line);
}
const git = (...a: string[]) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const head = () => git('rev-parse', '--short', 'HEAD').stdout.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (s: string, n = 160) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const rel = (p: string) => relative(ROOT, p);
const clock = (d: Date) => d.toLocaleTimeString('sv-SE', { hour12: false }).slice(0, 5);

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
  delete env.RUNNER_KEY_FILE; // the session has no business with the steering key
  env.AI_PLAYER_RUNNER_SESSION = '1'; // lets the Stop hook tell runner sessions from interactive ones; the runner CLI refuses founder controls
  env.PATH = `${join(homedir(), '.local/bin')}:${env.PATH ?? ''}`;
  return env;
}

/**
 * Extra settings for every session: its file tools may not read or edit the steering key's directory
 * (runner-control.ts "Integrity"). Bash is not sandboxed, so this keeps honest tools away from the key
 * rather than stopping a determined process running as the founder's user.
 */
const sessionSettings = () => {
  const keyDir = `/${dirname(P.key)}/**`; // `//abs/path` is an absolute path in permission rules
  return JSON.stringify({ permissions: { deny: [`Read(${keyDir})`, `Edit(${keyDir})`] } });
};

function checkAuth(bin: string): string | null {
  const r = spawnSync(bin, ['auth', 'status'], { encoding: 'utf8', env: childEnv(), timeout: 60_000 });
  try {
    const s = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string };
    if (!s.loggedIn) return 'the Claude Code CLI is not logged in: run `~/.local/bin/claude auth login` once (your Claude Max account)';
    if (/api/i.test(s.authMethod ?? '')) return `the CLI is using ${s.authMethod}, not your subscription login; log in with \`claude auth login\``;
    return null;
  } catch { return `could not read \`claude auth status\`: ${short(r.stdout + r.stderr)}`; }
}

// ---- state.json: what the runner is doing, for the dashboard -------------------------------------

let state: RunnerState | null = null; // set once this process holds the lock
let exitReason: string | null = null;
let stopping: string | null = null;   // set by a signal while a session runs: exit once that session is recorded

function saveState() {
  if (!state) return;
  state.updatedAt = new Date().toISOString();
  if (state.phase !== 'session') state.config = effectiveConfig(P); // dashboard edits show before the next session
  try { writeState(P, state); } catch { /* disk trouble: the next heartbeat retries */ }
}
function setPhase(phase: RunnerPhase, detail: string, extra: Partial<RunnerState> = {}) {
  if (!state) return;
  const { session: _s, backoffUntil: _b, ...rest } = state;
  state = { ...rest, phase, detail, head: head(), ...extra };
  saveState();
}

// ---- handoff state ---------------------------------------------------------------------------

function handoffProblem(): string | null {
  const r = spawnSync('bash', [join(ROOT, 'scripts/agent/handoff-check.sh')], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? null : short(r.stderr || r.stdout, 300);
}

const roadmapAt = (rev: string) => git('show', `${rev}:docs/ROADMAP.md`).stdout ?? '';
function loadCriteria(): CriteriaState {
  try { return { ...emptyCriteriaState(), ...JSON.parse(readFileSync(P.criteria, 'utf8')) }; } catch { return emptyCriteriaState(); }
}
const saveCriteria = (s: CriteriaState) => writeFileSync(P.criteria, JSON.stringify(s, null, 1));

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
  const files = readdirSync(P.sessionsDir).filter((f) => /\.jsonl?$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP_TRANSCRIPTS))) try { unlinkSync(join(P.sessionsDir, f)); } catch { /* gone */ }
}

function founderItems(): FounderItem[] {
  return parseFounderItems(existsSync(join(ROOT, 'docs/STATUS.md')) ? readFileSync(join(ROOT, 'docs/STATUS.md'), 'utf8') : '');
}

function alertNewFounderItems(): { blocked: string | null } {
  const sent: string[] = existsSync(P.alerts) ? JSON.parse(readFileSync(P.alerts, 'utf8')) : [];
  let blocked: string | null = null;
  for (const it of founderItems()) {
    if (it.kind === 'blocked') blocked = it.text;
    const h = createHash('sha1').update(it.kind + it.text).digest('hex').slice(0, 16);
    if (sent.includes(h)) continue;
    sent.push(h);
    alert(it.kind === 'playtest' ? 'playtest ready' : it.kind === 'decision' ? 'decision needed' : 'blocked', it.text);
  }
  writeFileSync(P.alerts, JSON.stringify(sent.slice(-200)));
  return { blocked };
}

// ---- verified control records: steering and config the founder signed -------------------------

const reported = new Set<string>();
/** Logs each planted or broken control record once, with one alert per batch; record text never goes into a notification. */
function reportRejected(items: { what: string; record: string }[]) {
  const fresh = items.filter(({ what, record }) => {
    const h = createHash('sha1').update(`${what}\n${record}`).digest('hex');
    return reported.has(h) ? false : (reported.add(h), true);
  });
  if (!fresh.length) return;
  for (const { what, record } of fresh) log(`rejected ${what}: ${short(record, 300)}`);
  const kinds = [...new Set(fresh.map((x) => x.what))].join('; ');
  alert('control file rejected', `${fresh.length} record(s) ignored (${short(kinds, 160)}). Only the dashboard and the runner CLI can queue steering or change the config; remove them from .local/runner/ (details in status.log)`);
}
function verifiedPending(target?: SteerTarget) {
  const { views, rejected } = readSteerLog(P);
  reportRejected(rejected.map((x) => ({ what: `${x.why} in .local/runner/${x.file}`, record: x.line })));
  return pendingOf(views, target);
}
function verifiedConfig(): RunnerConfig {
  const f = readConfigFile(P);
  if (f.problem) reportRejected([{ what: f.problem, record: f.raw ?? '' }]);
  return effectiveConfig(P);
}

// ---- flags: interruptible waits ----------------------------------------------------------------

/** Session-only one-shots raised while no session runs would otherwise hit the next session. */
function dropIdleFlags() {
  for (const f of ['abort', 'wrap-up'] as const) if (takeFlag(P, f)) log(`${f} ignored: no session was running`);
}

/** Sleep up to `ms`, polling flags: stop (exit), pause (hold at the loop top) and wake (retry now) end it early. */
async function interruptibleWait(ms: number): Promise<'done' | 'stop' | 'pause' | 'wake'> {
  const end = Date.now() + ms;
  for (;;) {
    dropIdleFlags();
    if (hasFlag(P, 'stop')) return 'stop';
    if (hasFlag(P, 'pause')) return 'pause';
    if (takeFlag(P, 'wake')) return 'wake';
    const left = end - Date.now();
    if (left <= 0) return 'done';
    await sleep(Math.min(POLL_MS, left));
  }
}

/** Hold while the pause flag exists; 'stop' if a stop was requested meanwhile. */
async function holdPaused(reason: string): Promise<'resumed' | 'stop'> {
  setPhase('paused', reason);
  log(`paused: ${reason}; waiting for resume (dashboard, or npm run runner:resume)`);
  for (;;) {
    dropIdleFlags();
    if (hasFlag(P, 'stop')) return 'stop';
    if (!hasFlag(P, 'pause')) return 'resumed';
    if (takeFlag(P, 'wake')) log('wake ignored while paused: resume to carry on');
    await sleep(POLL_MS);
  }
}

// ---- one session -----------------------------------------------------------------------------

const RUNNER_NOTE = `You are running unattended under the AI Player session runner (AGENTS.md "Autonomous runner"); nobody will answer questions in this session. The runner's control files in .local/runner/ and the runner:steer, runner:pause, runner:resume and runner:stop commands are the founder's channel to the runner: never write or run them.`;
const MISSION_PROMPT = `Continue the current mission. ${RUNNER_NOTE} Do one bounded mission, or one coherent part of it, exactly as AGENTS.md describes: verify, implement, test proportionately, commit and push each unit, update docs/STATUS.md (and ROADMAP), and end the session at the mission's exit criteria or after a substantial unit of work. Anything that needs the founder goes in docs/STATUS.md "## Founder input wanted" as "- [playtest] ..." (ready to play, with the commands) or "- [decision] ..." lines, then carry on with work you can do alone. If nothing useful can proceed without the founder, add "- [blocked] <the specific blocker>" there, commit, push and stop.`;

/** A review session: an independent check of the criteria ticked since the last one (.agents/skills/independent-review). */
function reviewPrompt(s: CriteriaState): string {
  const since = s.reviewBase ? `the commits ${s.reviewBase}..HEAD` : 'the commits since the last review in docs/reviews/';
  const focus = s.tickedSinceReview.length
    ? `centred on the roadmap criteria ticked in them: ${s.tickedSinceReview.map((k) => `"${k.slice(0, 160)}"`).join('; ')}`
    : 'which the founder asked for from the runner dashboard; no roadmap criteria were ticked in them, so centre it on their most consequential claims (STATUS "Verified" lines, ROADMAP evidence, benchmark results)';
  return `Independent review. ${RUNNER_NOTE} You are the reviewer, not the author: follow .agents/skills/independent-review/SKILL.md for ${since}, ${focus}. Reproduce each one's recorded evidence with its own command, the cheapest representative run within AGENTS.md's time caps (no single test run over ~10 minutes); with a player online, mark real-server checks Not checked rather than disturbing them. Untick any criterion whose evidence does not reproduce and log it under ROADMAP "Criteria changes"; write docs/reviews/<date>-runner-review.md; fix only small clear defects; put the rest in STATUS "Next action"; commit and push. Don't start new mission work in this session.`;
}

interface SessionResult {
  ok: boolean;              // the mission turn finished, and the session was not aborted
  finished: boolean;        // some turn ended in a non-error result before the runner stopped the session
  text: string; summary: string;
  limitText: string | null; // what to test for a usage limit: all of it if no turn finished, else the later error results
  turns?: number; cost?: number; usage?: SessionRecord['usage'];
  durationMs: number; timedOut: boolean; idle: string | null; aborted: boolean; stoppedBy: string | null; transcript: string;
  steered: string[];        // steering delivered to it (prompt and live)
  lost: string[];           // steering delivered in a turn that ended in a usage-limit error
}

async function runSession(bin: string, prompt: string, live: LiveSession, cfg: RunnerConfig, steers: SteerMessage[]): Promise<SessionResult> {
  mkdirSync(P.sessionsDir, { recursive: true });
  pruneTranscripts();
  const transcript = join(ROOT, live.transcript);
  const t0 = Date.now();
  const fd = openSync(transcript, 'a');
  const write = (line: string) => { try { writeSync(fd, line + '\n'); } catch { /* closed */ } };
  const note = (type: string, fields: Record<string, unknown>) => write(JSON.stringify({ type, _at: new Date().toISOString(), ...fields }));
  note('runner_start', { kind: live.kind, prompt, model: live.model, effort: live.effort, head: live.head });
  const steered = steers.map((m) => m.id);
  for (const m of steers) note('runner_steer', { id: m.id, how: 'prompt', text: m.text });

  return await new Promise((resolveSession) => {
    const child = spawn(bin, ['-p', '--model', cfg.model, '--effort', cfg.effort, '--permission-mode', 'auto', '--settings', sessionSettings(),
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages'],
      { cwd: ROOT, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    current = child;
    let buf = '', stderr = '', timedOut = false, idle: string | null = null, aborted = false, lastEvent = Date.now(), lastWhat = 'start';
    let stoppedAt: number | null = null, stoppedBy: string | null = null; // when (and, for a runner stop, why) the runner stopped it
    let exitCode: number | null | undefined; // set once the CLI has exited
    const results: { r: Record<string, unknown>; at: number }[] = [];
    let turnSteers = steers.map((m) => m.id); // delivered and not yet followed by a result (the prompt's belong to turn 1)
    const lost: string[] = [];
    let input = liveInput();
    const sentLive = new Map<string, string>(); // steering id -> text, sent live this session
    const msgTokens = new Map<string, number>();
    child.stdin.on('error', () => { /* the session exited first */ });

    const closeInput = () => {
      if (input.closed) return;
      input = { ...input, closed: true };
      live.liveSteerable = false;
      child.stdin.end();
      saveState();
      if (input.outstanding.length) log(`session ${live.n}: closing input with ${input.outstanding.length} steering message(s) unconfirmed; they stay pending for the next session`);
    };
    const send = (key: string, text: string) => { child.stdin.write(userMessage(text)); input = inputSent(input, key, text); };
    const acked = (key: string) => {
      if (key === 'wrap-up') { log(`session ${live.n}: wrap-up request delivered`); note('runner_steer', { id: 'wrap-up', how: 'live', text: WRAP_UP_TEXT }); return; }
      markSteerDelivered(P, { id: key, at: new Date().toISOString(), how: 'live', session: live.id });
      steered.push(key); turnSteers.push(key);
      note('runner_steer', { id: key, how: 'live', text: sentLive.get(key) ?? '' });
      log(`session ${live.n}: steering ${key} delivered live`);
      saveState();
    };
    const kill = () => { stoppedAt ??= Date.now(); child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 30_000).unref(); };
    stopCurrent = (why) => {
      if (exitCode !== undefined || stoppedBy) return;
      stoppedBy = why; aborted = true;
      log(`session ${live.n}: ${why}; stopping it (SIGTERM, then SIGKILL after 30 s)`);
      kill();
    };

    child.on('error', (e) => { stderr += `${e.message}\n`; });
    child.stdin.write(userMessage(prompt)); // its replay echo acknowledges nothing
    live.liveSteerable = true;
    saveState();

    const onLine = (l: string) => {
      if (!l) return;
      write(stampLine(l, new Date().toISOString()));
      const e = streamEvent(l);
      const now = Date.now();
      if (e.what) { lastWhat = e.what; live.lastEvent = e.what; live.lastEventAt = new Date(now).toISOString(); }
      if (e.msgId) {
        const prev = msgTokens.get(e.msgId);
        const tokens = Math.max(prev ?? 0, e.outputTokens ?? 0);
        msgTokens.set(e.msgId, tokens);
        live.turns = msgTokens.size; live.outputTokens += tokens - (prev ?? 0);
      }
      if (e.userText !== undefined) { const r = inputEcho(input, e.userText); input = r.s; if (r.key) acked(r.key); }
      if (e.result) {
        results.push({ r: e.result, at: now });
        if (isLimitResult(e.result)) lost.push(...turnSteers); // that turn did nothing with them
        turnSteers = [];
        input = inputResult(input, now); if (inputShouldClose(input, now)) closeInput();
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      lastEvent = Date.now(); buf += d;
      const lines = buf.split('\n'); buf = lines.pop() ?? '';
      for (const l of lines) onLine(l);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => { stderr += d; lastEvent = Date.now(); note('runner_stderr', { text: d }); });
    const timer = setTimeout(() => {
      if (exitCode !== undefined) return; // already gone: only its output is still draining
      timedOut = true; log(`session ${live.n}: over ${cfg.sessionTimeoutMin} min; stopping it`); kill();
    }, cfg.sessionTimeoutMin * 60_000);
    // Hung-session watchdog: a silent stream AND nothing written under artifacts/ (a game run in progress).
    const idleMs = cfg.idleTimeoutMin * 60_000;
    const watch = setInterval(() => {
      const quiet = Date.now() - Math.max(lastEvent, lastFileWrite());
      if (quiet < idleMs || idle || exitCode !== undefined) return;
      idle = `silent for ${Math.round(quiet / 60_000)} min after ${lastWhat}`;
      log(`session ${live.n}: ${idle}; stopping it as hung`);
      kill();
    }, 60_000);
    // Founder controls while the session runs: abort, wrap-up, live steering; and the input grace period.
    const poll = setInterval(() => {
      if (aborted) return;
      if (takeFlag(P, 'abort')) { aborted = true; log(`session ${live.n}: aborted from the dashboard; stopping it`); kill(); return; }
      if (takeFlag(P, 'wrap-up')) {
        if (input.closed) log(`session ${live.n}: wrap-up request could not be delivered (the session's input is already closed)`);
        else { send('wrap-up', WRAP_UP_TEXT); live.wrapUpSent = true; log(`session ${live.n}: wrap-up request sent`); saveState(); }
      }
      if (!input.closed) for (const m of verifiedPending('now')) {
        if (sentLive.has(m.id)) continue;
        sentLive.set(m.id, m.text); send(m.id, liveSteerText(m));
        log(`session ${live.n}: steering ${m.id} sent live: ${short(m.text, 80)}`);
      }
      if (inputShouldClose(input, Date.now())) closeInput();
    }, POLL_MS);

    let settled = false, drain: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(drain); clearInterval(watch); clearInterval(poll); current = null; stopCurrent = null;
      live.liveSteerable = false;
      if (buf) { onLine(buf); buf = ''; }
      const code = exitCode ?? null;
      note('runner_exit', { code, timedOut, idle, aborted, ...(stoppedBy ? { stoppedBy } : {}) });
      closeSync(fd);
      // The mission is the first turn that ended well before the runner stopped the session; later turns
      // (live steering, wrap-up) can still fail, hang or hit a limit without undoing it.
      const resText = (r: Record<string, unknown>) => `${r.result ?? ''} ${r.subtype ?? ''}`;
      const inTime = results.filter((x) => stoppedAt === null || x.at <= stoppedAt);
      const mission = inTime.find((x) => !x.r.is_error);
      const lastOk = [...inTime].reverse().find((x) => !x.r.is_error)?.r;
      const last = results.at(-1)?.r;
      const text = lastOk ? `${resText(lastOk)} ${stderr}` : last ? `${resText(last)} ${stderr}`
        : stderr || (stoppedBy ? `no result (${stoppedBy})` : `no result (exit ${code}, last event: ${lastWhat})`);
      const laterErrors = mission ? results.slice(results.indexOf(mission) + 1).filter((x) => x.r.is_error).map((x) => resText(x.r)) : [];
      const limitText = mission ? (laterErrors.length ? laterErrors.join(' ') : null) : text;
      let turns: number | undefined, cost: number | undefined, usage: SessionRecord['usage'];
      if (last) { // the CLI's counters are cumulative over the session's turns
        turns = last.num_turns as number | undefined; cost = last.total_cost_usd as number | undefined;
        const u = last.usage as Record<string, number> | undefined;
        if (u) usage = { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheCreate: u.cache_creation_input_tokens };
      }
      const summary = String(lastOk?.result ?? last?.result ?? text).trim().slice(0, 4000);
      resolveSession({
        ok: Boolean(mission) && !aborted, finished: Boolean(mission), text, summary, limitText, turns: turns ?? (live.turns || undefined), cost, usage,
        durationMs: Date.now() - t0, timedOut, idle, aborted, stoppedBy, transcript, steered, lost,
      });
    };
    // 'close' waits for every holder of the CLI's stdout/stderr; a descendant that inherited them could
    // hold the session open long after the CLI exited. So after 'exit', drain briefly, then let go.
    child.on('exit', (code) => {
      exitCode = code;
      drain = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(); }, EXIT_DRAIN_MS);
    });
    child.on('close', (code) => { if (exitCode === undefined) exitCode = code; finish(); }); // also the only event after a spawn error
  });
}

// ---- main loop -------------------------------------------------------------------------------

function takeLock(missionsLimit: number) {
  mkdirSync(P.dir, { recursive: true });
  if (existsSync(P.lock)) {
    const pid = Number(readFileSync(P.lock, 'utf8'));
    if (pidAlive(pid)) throw new Error(`a runner is already the writer for this checkout (pid ${pid})`);
  }
  writeFileSync(P.lock, String(process.pid));
  const now = new Date().toISOString();
  state = { version: 1, pid: process.pid, startedAt: now, updatedAt: now, phase: 'starting', detail: 'starting', config: effectiveConfig(P), failures: 0, sessionsDone: 0, missionsLimit, head: head() };
  saveState();
  setInterval(saveState, HEARTBEAT_MS).unref();
  const release = () => { try { if (readFileSync(P.lock, 'utf8') === String(process.pid)) unlinkSync(P.lock); } catch { /* gone */ } };
  process.on('exit', (code) => {
    current?.kill('SIGTERM');
    if (state) { const { session: _s, backoffUntil: _b, ...rest } = state; const reason = exitReason ?? `exit code ${code}`; state = { ...rest, phase: 'exited', detail: `exited: ${reason}`, exitReason: reason }; saveState(); }
    release();
  });
  // A stop during a session ends that session first and records it, keeping the lock until its CLI is
  // gone, so a runner started right after this one can't overlap it. A second signal exits at once
  // (one keypress can arrive twice, from the terminal and relayed by npm/tsx, so not within 2 s).
  let firstSignal = 0;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => {
    if (stopping && Date.now() - firstSignal < 2_000) return;
    if (!stopping && stopCurrent) {
      stopping = `stopped by ${sig}`; exitReason = stopping; firstSignal = Date.now();
      log(`runner stopping (${sig}): ending the running session first; send ${sig} again to exit at once`);
      stopCurrent(`the runner was ${stopping}`);
      return;
    }
    log(`runner stopped (${sig})`); exitReason = stopping ? `${stopping}, then forced by ${sig}` : `stopped by ${sig}`; process.exit(130);
  });
}

function status() {
  const pid = existsSync(P.lock) ? Number(readFileSync(P.lock, 'utf8')) : 0;
  const running = Boolean(pid && pidAlive(pid));
  const st = readState(P);
  const paused = running && st?.pid === pid && st.phase === 'paused';
  console.log(!running ? 'runner: not running'
    : paused ? `runner: PAUSED (pid ${pid}) - no session is running, but it holds the lock and resumes here (npm run runner:resume, or npm run runner:stop before working in this checkout)`
    : `runner: RUNNING (pid ${pid}) - the sole writer for this checkout`);
  if (running && st && st.pid === pid) {
    const ago = Math.round((Date.now() - Date.parse(st.updatedAt)) / 1000);
    console.log(`state: ${st.phase} - ${st.detail} (updated ${ago}s ago; ${st.sessionsDone} session(s) done, ${st.failures} failure(s) in a row)`);
    if (st.session) console.log(`session ${st.session.n}: ${st.session.kind.join(', ')}, ${st.session.turns} turns, ${st.session.outputTokens} output tokens, last ${st.session.lastEvent}${st.session.liveSteerable ? ', live steering open' : ''}${st.session.wrapUpSent ? ', wrap-up sent' : ''}`);
  } else if (st) console.log(`state: not running (last: ${st.phase}${st.exitReason ? `, ${st.exitReason}` : ''}, ${st.updatedAt})`);
  const flags = FLAGS.filter((f) => hasFlag(P, f));
  if (flags.length) console.log(`flags: ${flags.join(', ')}${flags.includes('stop') ? ' (it will stop after the current session)' : ''}`);
  const { views, rejected } = readSteerLog(P);
  const steer = pendingOf(views);
  if (steer.length) { console.log('\nPending steering:'); for (const m of steer) console.log(`  [${m.target}] ${m.id} ${short(m.text, 120)}`); }
  if (rejected.length) console.log(`\n${rejected.length} steering record(s) in .local/runner/ ignored (unsigned, mis-signed or malformed; not from the dashboard or the runner CLI)`);
  const cfg = readConfigFile(P);
  if (cfg.problem) console.log(`\n${cfg.problem}: ignored`);
  const items = founderItems();
  if (items.length) { console.log('\nFounder input wanted (docs/STATUS.md):'); for (const i of items) console.log(`  [${i.kind}] ${i.text}`); }
  if (existsSync(P.log)) { console.log('\nRecent log (.local/runner/status.log):'); console.log(readFileSync(P.log, 'utf8').trimEnd().split('\n').slice(-25).join('\n')); }
}

/** CLI subcommands; true if one ran. */
function command(): boolean {
  const cmd = positionals[0];
  if (cmd && ['stop', 'pause', 'resume', 'steer'].includes(cmd) && process.env.AI_PLAYER_RUNNER_SESSION) {
    console.error(`runner ${cmd}: refused inside a runner session (AI_PLAYER_RUNNER_SESSION is set). The runner's controls are the founder's; to ask for something, add a line to docs/STATUS.md "## Founder input wanted".`);
    process.exitCode = 1;
    return true;
  }
  switch (cmd) {
    case 'status': status(); return true;
    case 'stop': setFlag(P, 'stop'); console.log('stop requested: the runner stops after its current session'); return true;
    case 'pause': setFlag(P, 'pause'); console.log('pause requested: the runner holds at the next session boundary (npm run runner:resume to carry on)'); return true;
    case 'resume':
      console.log(hasFlag(P, 'pause') ? 'resumed: the runner carries on' : 'the runner was not paused');
      setFlag(P, 'pause', false); return true;
    case 'steer': {
      const text = positionals.slice(1).join(' ');
      try {
        const m = appendSteer(P, text, args.now ? 'now' : 'next', 'cli');
        console.log(`steering ${m.id} queued for ${m.target === 'now' ? 'the running session (else the next one)' : 'the next session'}`);
      } catch (e) { console.error(`steer: ${(e as Error).message}; usage: npm run runner:steer -- "<text>" [--now]`); process.exitCode = 1; }
      return true;
    }
    default: return false;
  }
}

async function main() {
  if (command()) return;
  const verify = Boolean(args['verify-handoff']);
  const maxMissions = verify ? 2 : Number(args.missions);
  takeLock(maxMissions);
  if (takeFlag(P, 'stop')) log('a stop request from before this start was cleared');
  if (takeFlag(P, 'pause')) log('a pause from before this start was cleared');
  dropIdleFlags();
  const bin = claudeBin();
  const authProblem = checkAuth(bin);
  if (authProblem) { alert('blocked', `Runner can't start: ${authProblem}`); exitReason = `can't start: ${authProblem}`; process.exit(2); }

  const startCfg = verifiedConfig();
  log(`runner started (pid ${process.pid}, ${verify ? 'handoff verification: 2 sessions' : maxMissions ? `${maxMissions} missions` : 'until stopped'}, ${startCfg.model} effort ${startCfg.effort}, HEAD ${head()})`);

  let failures = 0, backoffStep = 0, n = 0, recovery: string | null = null;
  let pauseReason: string | null = null; // set when the runner paused itself
  let resumed = false;                   // the founder resumed: run the next session despite a [blocked] item
  let backoff: number | null = null;     // a usage limit: wait this long (ms) before the next session
  let gateOverride = false, gateLogged: string | null = null; // schedule/budget gate: 'Retry now' once; last reason logged
  const done = (reason: string) => { exitReason = reason; log(reason); };
  for (;;) {
    if (takeFlag(P, 'stop')) return done('stop requested: runner exits at the mission boundary');
    if (maxMissions && n >= maxMissions) return done(`done: ${n} sessions`);
    if (hasFlag(P, 'pause')) {
      if ((await holdPaused(pauseReason ?? 'paused from the dashboard')) === 'stop') continue;
      log(`resumed${failures ? ` (failure count ${failures} reset)` : ''}`);
      failures = 0; pauseReason = null; resumed = true; state!.failures = 0;
      continue;
    }
    if (backoff !== null) {
      const until = new Date(Date.now() + backoff);
      setPhase('backoff', `usage limit: retry ${clock(until)}`, { backoffUntil: until.toISOString() });
      const w = await interruptibleWait(backoff);
      backoff = null;
      if (w === 'wake') log('backoff cut short (wake): retrying now');
      continue;
    }
    // Quiet hours, daily budget, daily session cap (dashboard Settings): wait, re-checking every few minutes so a
    // settings change applies; 'Retry now' (wake) runs one session anyway.
    const gate = verify || gateOverride ? null : scheduleGate(verifiedConfig(), dayUse(readSessionRecords(P), new Date()), new Date());
    gateOverride = false;
    if (gate) {
      if (gateLogged !== gate.reason) { log(`waiting: ${gate.reason}; next session at ${clock(gate.until)} (Retry now in the dashboard runs one anyway)`); gateLogged = gate.reason; }
      setPhase('backoff', `${gate.reason}: next session at ${clock(gate.until)}`, { backoffUntil: gate.until.toISOString() });
      const w = await interruptibleWait(Math.min(gate.until.getTime() - Date.now(), 5 * 60_000));
      if (w === 'wake') { log(`running a session despite ${gate.reason} (wake)`); gateOverride = true; }
      continue;
    }
    gateLogged = null;
    setPhase('between', n ? `between sessions: preparing session ${n + 1}` : 'preparing the first session');
    dropIdleFlags();
    if (takeFlag(P, 'forget-stuck')) { saveCriteria({ ...loadCriteria(), attempts: {} }); log('stuck-criteria counters cleared (dashboard)'); }

    const pull = git('pull', '--ff-only');
    if (pull.status !== 0) log(`git pull --ff-only failed: ${short(pull.stderr)}`);
    const before = head();
    const pending = handoffProblem();
    const { blocked } = alertNewFounderItems();
    if (blocked && !verify) {
      if (!resumed) { pauseReason = `STATUS reports a blocker: ${blocked}`; setFlag(P, 'pause'); continue; }
      log(`running despite the [blocked] item in STATUS: the founder resumed (${short(blocked, 100)})`);
    }
    const wasResumed: boolean = resumed;
    resumed = false;

    n++;
    const cfg = verifiedConfig();
    const diff = (Object.keys(cfg) as (keyof RunnerConfig)[]).filter((k) => cfg[k] !== DEFAULT_CONFIG[k]).map((k) => `${k} ${cfg[k]}`);
    if (diff.length) log(`session ${n} config (overrides): ${diff.join(', ')}`);
    let crit = loadCriteria();
    const forcedReview = !verify && takeFlag(P, 'review-next');
    const review = !verify && (forcedReview || reviewDue(crit, cfg.reviewEvery));
    const stuck = verify || review ? null : stuckNote(crit, cfg.stuckThreshold);
    let prompt = review ? reviewPrompt(crit) : stuck ? `${MISSION_PROMPT}\n\n${stuck}` : MISSION_PROMPT;
    if (verify) prompt = n === 1
      ? `Runner handoff check 1 of 2. ${RUNNER_NOTE} Do only AGENTS.md "Continue the current mission" steps 1-3 (npm run resume, read the core docs, npm run doctor and npm run check). Then add a line to docs/STATUS.md under a "## Runner" section (create it before "## Open branches" if missing): "- Handoff check 1 (${stamp()}): next action found = <the next action, in one line>; npm run check <passed|failed>." Commit with message "runner: handoff check 1", push, and stop. Do not start implementation.`
      : `Runner handoff check 2 of 2. ${RUNNER_NOTE} Run npm run resume. Confirm docs/STATUS.md "## Runner" has handoff check 1's line from the previous session and that its next action matches STATUS "Next action". Add "- Handoff check 2 (${stamp()}): found check 1 = <yes|no>; next action matches = <yes|no>; <one-line note>." Commit with message "runner: handoff check 2", push, and stop. Do not start implementation.`;
    else if (recovery || pending) prompt = `The previous session ended with: ${recovery ?? pending}. First recover per AGENTS.md "Recovering interrupted work" (inspect, finish or park on a wip branch, push), then: ${prompt}`;
    const steers: SteerMessage[] = verifiedPending();
    const block = steerPromptBlock(steers);
    if (block) prompt = `${prompt}\n\n${block}`;
    const isRecovery = !verify && Boolean(recovery || pending);
    const kindText = [verify && 'handoff check', review && (forcedReview ? `review (founder request, ${crit.tickedSinceReview.length} ticked criteria)` : `review of ${crit.tickedSinceReview.length} ticked criteria`), stuck && 'stuck-criteria note', isRecovery && 'recovery', steers.length && `${steers.length} steering message(s)`].filter(Boolean).join(', ');
    const kind = [verify ? 'handoff check' : review ? 'review' : 'mission', forcedReview && 'founder request', stuck && 'stuck-criteria note', isRecovery && 'recovery', steers.length && 'steered'].filter((k): k is string => Boolean(k));
    log(`session ${n} start${kindText ? ` (${kindText})` : ''} at ${before}`);

    const startedAt = new Date();
    const live: LiveSession = {
      n, id: startedAt.toISOString(), kind, startedAt: startedAt.toISOString(), head: before,
      transcript: rel(join(P.sessionsDir, `${startedAt.toISOString().replace(/[:.]/g, '-')}-s${n}.jsonl`)),
      model: cfg.model, effort: cfg.effort, lastEvent: 'start', lastEventAt: startedAt.toISOString(), turns: 0, outputTokens: 0, liveSteerable: false, wrapUpSent: false,
    };
    for (const m of steers) markSteerDelivered(P, { id: m.id, at: startedAt.toISOString(), how: 'prompt', session: live.id });
    setPhase('session', `session ${n} running (${kind.join(', ')})`, { session: live, config: cfg });
    const r = await runSession(bin, prompt, live, cfg, steers);

    // What the session did, recorded for the dashboard before deciding what comes next.
    const mins = Math.round(r.durationMs / 60_000);
    const wait = !r.aborted && r.limitText !== null ? limitWait(r.limitText, backoffStep) : null;
    const retry = wait !== null && !r.finished; // the limit came before any turn finished: run it again, uncounted
    const noWork = retry || live.turns === 0;   // it did nothing with what it was handed
    const after = head();
    const commits = Number(git('rev-list', '--count', `${before}..${after}`).stdout.trim() || 0);
    const problem = handoffProblem();
    const progressed = commits > 0;
    const roadmaps = !verify && commits > 0 ? [roadmapAt(before), roadmapAt(after)] as const : null;
    const delta = roadmaps && !review ? criteriaDelta(...roadmaps) : { ticked: [] as string[], workedUnmet: [] as string[] };
    // A finished mission is judged by its own result; a later turn's hang, timeout or limit doesn't undo it.
    const outcome: SessionRecord['outcome'] = r.aborted ? 'aborted' : retry ? 'usage-limit'
      : !r.finished ? (r.idle ? 'hung' : r.timedOut ? 'timed-out' : 'failed')
      : !progressed ? 'no-progress' : problem ? 'failed' : 'ok';
    try {
      appendSessionRecord(P, {
        id: live.id, n, runnerPid: process.pid, kind, startedAt: live.startedAt, endedAt: new Date().toISOString(), durationMin: Math.round(r.durationMs / 6_000) / 10,
        model: cfg.model, effort: cfg.effort, headBefore: before, headAfter: after, commits, turns: r.turns, costUsd: r.cost, usage: r.usage,
        outcome, handoffOk: !problem, summary: r.summary, transcript: rel(r.transcript), ticked: delta.ticked, workedUnmet: delta.workedUnmet, steered: r.steered,
      });
    } catch (e) { log(`could not record session ${n}: ${(e as Error).message}`); }
    state!.sessionsDone++;
    setPhase('between', `session ${n} ended: ${outcome}`);

    // What it was handed and did nothing with goes to the next session: steering, a founder-requested
    // review, and the founder's resume past a [blocked] item.
    const requeue = noWork ? r.steered : r.lost;
    if (requeue.length) {
      requeueSteers(P, requeue, live.id);
      log(`session ${n}: ${requeue.length} steering message(s) pending again for the next session (${noWork ? 'it did no work on them' : 'their turn hit a usage limit'})`);
    }
    if (noWork && forcedReview) { setFlag(P, 'review-next'); log(`session ${n}: the founder-requested review moves to the next session`); }
    if (noWork) resumed = wasResumed;
    backoffStep = wait !== null ? backoffStep + 1 : 0;
    if (wait !== null) backoff = wait;

    if (retry) {
      n--;
      log(`session hit a usage limit after ${mins} min: waiting ${Math.round(wait / 60_000)} min, then running it again (${short(r.text, 120)})`);
    } else {
      const cost = r.cost !== undefined ? `, $${r.cost.toFixed(2)} API-equivalent` : '';
      const later = r.finished && (r.timedOut || r.idle) ? ' in a later turn' : '';
      log(`session ${n} end: ${mins} min, ${r.turns ?? '?'} turns${cost}, ${commits} commit(s), handoff ${problem ? 'NOT ok' : 'ok'}${r.aborted ? ', ABORTED' : ''}${r.timedOut ? `, TIMED OUT${later}` : ''}${r.idle ? `, HUNG${later} (${r.idle})` : ''}${r.ok || r.aborted ? '' : ', session error'}: ${short(r.text)}`);
      if (wait !== null) log(`session ${n}: a turn after its mission hit a usage limit: waiting ${Math.round(wait / 60_000)} min before the next session (${short(r.limitText ?? '', 120)})`);
      alertNewFounderItems();

      // What the session did to the roadmap: ticks feed the next review, unmet edits count as attempts.
      if (roadmaps) {
        crit = loadCriteria();
        if (review && r.ok && !problem) crit = { ...crit, tickedSinceReview: [], missionsSinceReview: 0, reviewBase: null };
        else if (!review) {
          crit = recordMission(crit, ...roadmaps, before);
          if (stuckNote(crit, cfg.stuckThreshold)) log(`stuck criteria (next prompt gets a reassess note): ${Object.entries(crit.attempts).filter(([, k]) => k >= cfg.stuckThreshold).map(([c, k]) => `${short(c, 60)} x${k}`).join('; ')}`);
        }
        saveCriteria(crit);
      }
    }
    if (stopping) { process.exitCode = 130; return done(`runner ${stopping}: session ${n} ended (${outcome}) and is recorded`); }
    if (retry) continue;

    if (verify) {
      const st = readFileSync(join(ROOT, 'docs/STATUS.md'), 'utf8');
      const line = st.match(new RegExp(`^- Handoff check ${n} .*$`, 'm'))?.[0];
      if (problem || !progressed || !line) {
        const why = problem ?? (!progressed ? 'no commit' : 'no STATUS line');
        alert('blocked', `Handoff check ${n} failed: ${why}`); exitReason = `handoff check ${n} failed: ${why}`; process.exit(1);
      }
      log(`handoff check ${n} OK: ${short(line, 200)}`);
      continue;
    }

    if (r.aborted) { recovery = `the founder aborting it from the runner dashboard (its transcript: ${rel(r.transcript)}); its work may be half-done and must be recovered`; continue; }
    if (problem || !progressed || !r.ok) {
      failures++; state!.failures = failures;
      recovery = problem
        ?? (r.idle ? `the runner stopping it as hung: ${r.idle} (its transcript: ${rel(r.transcript)}); don't repeat a wait on output that may never come, bound every wait with a timeout`
        : !r.ok ? `a session error (${short(r.text, 120)})` : 'no commits (no progress)');
      if (failures >= cfg.maxFailures) {
        alert('blocked', `Runner paused after ${failures} failed sessions in a row. Last: ${recovery}. Log: .local/runner/status.log`);
        pauseReason = `${failures} failed sessions in a row (last: ${short(recovery, 120)})`;
        setFlag(P, 'pause');
      }
    } else { failures = 0; recovery = null; state!.failures = 0; }
  }
}

main().catch((e) => { log(`runner error: ${(e as Error).message}`); exitReason ??= `error: ${(e as Error).message}`; process.exit(1); });

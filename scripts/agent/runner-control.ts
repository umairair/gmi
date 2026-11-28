/**
 * The runner's control plane: the files through which the session runner (scripts/agent/runner.ts)
 * and its local dashboard (scripts/agent/dashboard/) talk. Everything lives in .local/runner/
 * (gitignored, this machine only). One writer per file, so there are no write races:
 *
 *   state.json        runner  -> dashboard   what the runner is doing now (atomic rewrite, heartbeat)
 *   sessions.jsonl    runner  -> dashboard   one structured record per finished session (append)
 *   config.json       dashboard -> runner    founder overrides, read at each session start
 *   steer.jsonl       dashboard -> runner    founder steering messages and cancellations (append)
 *   steer-done.jsonl  runner  -> dashboard   which steering messages were delivered, and how (append)
 *   flag files        dashboard creates, runner consumes (see FLAGS); `stop` predates the dashboard
 *
 * The runner also still writes lock, status.log, alerts.json, criteria.json and sessions/*.jsonl.
 *
 * Integrity: the session the runner supervises can write .local/runner/ too (it works in this repo with
 * full file access), so founder-authority records are signed: every steer.jsonl and steer-done.jsonl line
 * and config.json carry an HMAC-SHA256 (`mac`, `_mac`) under a key kept outside the repo
 * (~/.config/gmi-runner/control.key, 0600, created on first use; RUNNER_KEY_FILE overrides it).
 * Readers drop unsigned, mis-signed or malformed records and report them (readSteerLog, readConfigFile),
 * so a planted line is neither delivered as founder steering nor shown as sent by the founder.
 * Flag files are not signed: each only makes the runner do less (pause, stop, abort) or is benign.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Provider, ProviderUsage } from './providers.ts';

// ---- paths -------------------------------------------------------------------------------------

/** The signing key for founder-authority records: outside the repo, so a runner session's file tools never see it. */
export const runnerKeyFile = (env: NodeJS.ProcessEnv = process.env) =>
  env.RUNNER_KEY_FILE ? resolve(env.RUNNER_KEY_FILE) : join(homedir(), '.config/gmi-runner/control.key');

export function runnerPaths(root: string, opts: { keyFile?: string } = {}) {
  const dir = join(root, '.local/runner');
  return {
    root, dir,
    key: opts.keyFile ?? runnerKeyFile(),
    lock: join(dir, 'lock'),
    log: join(dir, 'status.log'),
    alerts: join(dir, 'alerts.json'),
    criteria: join(dir, 'criteria.json'),
    sessionsDir: join(dir, 'sessions'),
    state: join(dir, 'state.json'),
    sessionsLog: join(dir, 'sessions.jsonl'),
    config: join(dir, 'config.json'),
    steer: join(dir, 'steer.jsonl'),
    steerDone: join(dir, 'steer-done.jsonl'),
    runnerOut: join(dir, 'runner.out'), // stdout/stderr of a runner started from the dashboard
    flag: (f: Flag) => join(dir, f),
  };
}
export type RunnerPaths = ReturnType<typeof runnerPaths>;

// ---- flags: one file each; the dashboard creates them, the runner acts and (for one-shots) deletes --

/**
 * stop          exit at the next session boundary (persistent until the runner exits; `npm run runner:stop`)
 * pause         hold at the next session boundary until the file is removed (persistent; delete = resume)
 * abort         kill the current session now; the runner carries on (next session recovers) (one-shot)
 * wrap-up       send the live session a "wrap up at a clean boundary now" message (one-shot)
 * review-next   make the next session an independent review (one-shot)
 * wake          end a usage-limit backoff or pause-poll sleep early and retry now (one-shot)
 * forget-stuck  clear the stuck-criteria attempt counters at the next boundary (one-shot)
 * codex-next    run the next session on Codex: an independent investigation of the pending founder steering,
 *               or of the current work if there is none (one-shot; still within the Codex budget)
 */
export const FLAGS = ['stop', 'pause', 'abort', 'wrap-up', 'review-next', 'wake', 'forget-stuck', 'codex-next'] as const;
export type Flag = (typeof FLAGS)[number];
export const ONE_SHOT: readonly Flag[] = ['abort', 'wrap-up', 'review-next', 'wake', 'forget-stuck', 'codex-next'];

export const hasFlag = (p: RunnerPaths, f: Flag) => existsSync(p.flag(f));
export function setFlag(p: RunnerPaths, f: Flag, on = true) {
  mkdirSync(p.dir, { recursive: true });
  if (on) writeFileSync(p.flag(f), new Date().toISOString());
  else try { unlinkSync(p.flag(f)); } catch { /* already gone */ }
}
/** For one-shot flags: true once if the flag was set, removing it. */
export function takeFlag(p: RunnerPaths, f: Flag): boolean {
  if (!existsSync(p.flag(f))) return false;
  try { unlinkSync(p.flag(f)); } catch { /* raced with another consumer */ }
  return true;
}
export const flagsSet = (p: RunnerPaths): Record<Flag, boolean> =>
  Object.fromEntries(FLAGS.map((f) => [f, hasFlag(p, f)])) as Record<Flag, boolean>;

// ---- config: defaults (code) <- env <- config.json (founder, from the dashboard) ----------------

export const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] as const;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** Codex models on a ChatGPT plan (the CLI's model list, 2026-11); the first is the default. */
export const CODEX_MODELS = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-luna'] as const;

export interface RunnerConfig {
  model: (typeof MODELS)[number];
  effort: (typeof EFFORTS)[number];
  sessionTimeoutMin: number; // wall-clock cap per session
  idleTimeoutMin: number;    // hung-session watchdog
  reviewEvery: number;       // mission sessions between reviews; 0 = never
  stuckThreshold: number;    // sessions on one unmet criterion before the reassess note
  maxFailures: number;       // failed sessions in a row before the runner pauses itself
  quietFrom: number;         // quiet hours, local time: no session starts from this hour ...
  quietTo: number;           // ... until this hour (equal = no quiet hours; 23 -> 7 spans midnight)
  dailyBudgetUsd: number;    // no new session once today's API-equivalent spend reaches this; 0 = no cap
  maxSessionsPerDay: number; // no new session once this many started today; 0 = no cap
  // Providers (runner-lib chooseProvider). Claude is the default engine; Codex is used selectively.
  claudeEnabled: boolean;
  codexEnabled: boolean;
  codexModel: (typeof CODEX_MODELS)[number];
  codexEffort: (typeof EFFORTS)[number];
  codexSharePct: number;     // target share of sessions (last 20) on Codex; also the cap on Codex taking ordinary missions
  codexReservePct: number;   // of Codex's weekly limit, kept for founder requests and stuck problems: routine Codex use stops above 100 - this
  codexMaxPerDay: number;    // Codex sessions per local day (all kinds); 0 = none
  codexTimeoutMin: number;   // wall-clock cap on one Codex session
  codexReviews: boolean;     // independent reviews of Claude's work go to Codex when it has budget
  codexOnStuck: boolean;     // a criterion stuck for stuckThreshold sessions gets one independent Codex investigation
  codexFallback: boolean;    // Claude at its usage limit: Codex takes a bounded mission within its routine budget
}

/** Founder instruction (TASTE 2026-11-26): Opus 5.5 at high effort unless the founder overrides it. */
export const DEFAULT_CONFIG: RunnerConfig = {
  model: 'claude-opus-5-5', effort: 'high', sessionTimeoutMin: 240, idleTimeoutMin: 20, reviewEvery: 5, stuckThreshold: 3, maxFailures: 3,
  quietFrom: 0, quietTo: 0, dailyBudgetUsd: 0, maxSessionsPerDay: 0,
  // Founder directive 2026-11-28 (TASTE): Claude ~85-90% of the work, Codex ~10-15% where independence pays, a reserve kept.
  claudeEnabled: true, codexEnabled: true, codexModel: 'gpt-6.2-sol', codexEffort: 'high',
  codexSharePct: 12, codexReservePct: 40, codexMaxPerDay: 3, codexTimeoutMin: 90, codexReviews: true, codexOnStuck: true, codexFallback: true,
};

const BOOLS = ['claudeEnabled', 'codexEnabled', 'codexReviews', 'codexOnStuck', 'codexFallback'] as const;
const ENUMS: Partial<Record<keyof RunnerConfig, readonly string[]>> = { model: MODELS, effort: EFFORTS, codexModel: CODEX_MODELS, codexEffort: EFFORTS };
type NumKey = Exclude<keyof RunnerConfig, 'model' | 'effort' | 'codexModel' | 'codexEffort' | (typeof BOOLS)[number]>;
export const RANGES: Record<NumKey, [number, number]> = {
  sessionTimeoutMin: [10, 720], idleTimeoutMin: [5, 240], reviewEvery: [0, 50], stuckThreshold: [2, 20], maxFailures: [1, 10],
  quietFrom: [0, 23], quietTo: [0, 23], dailyBudgetUsd: [0, 10000], maxSessionsPerDay: [0, 500],
  codexSharePct: [0, 50], codexReservePct: [0, 90], codexMaxPerDay: [0, 20], codexTimeoutMin: [10, 240],
};

/** Keeps only valid keys and values; returns the cleaned overrides and a list of what was rejected. */
export function validateConfig(input: unknown): { overrides: Partial<RunnerConfig>; rejected: string[] } {
  const overrides: Partial<RunnerConfig> = {}, rejected: string[] = [];
  if (!input || typeof input !== 'object') return { overrides, rejected: input === undefined ? [] : ['not an object'] };
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const allowed = ENUMS[k as keyof RunnerConfig];
    if (allowed) { if (allowed.includes(v as string)) (overrides as Record<string, unknown>)[k] = v; else rejected.push(`${k} ${String(v)}`); }
    else if ((BOOLS as readonly string[]).includes(k)) { if (typeof v === 'boolean') (overrides as Record<string, unknown>)[k] = v; else rejected.push(`${k} ${String(v)} (true or false)`); }
    else if (k in RANGES) {
      const [lo, hi] = RANGES[k as keyof typeof RANGES];
      if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) (overrides as Record<string, number>)[k] = v;
      else rejected.push(`${k} ${String(v)} (integer ${lo}-${hi})`);
    } else rejected.push(`unknown key ${k}`);
  }
  return { overrides, rejected };
}

/** Env overrides predate config.json (RUNNER_SESSION_TIMEOUT_MIN, RUNNER_IDLE_TIMEOUT_MIN, RUNNER_REVIEW_EVERY). */
export function envConfig(env: NodeJS.ProcessEnv = process.env): Partial<RunnerConfig> {
  const num = (k: string) => (env[k] !== undefined && env[k] !== '' ? Number(env[k]) : undefined);
  const out: Partial<RunnerConfig> = {};
  const t = num('RUNNER_SESSION_TIMEOUT_MIN'), i = num('RUNNER_IDLE_TIMEOUT_MIN'), r = num('RUNNER_REVIEW_EVERY');
  if (t !== undefined && Number.isFinite(t)) out.sessionTimeoutMin = t;
  if (i !== undefined && Number.isFinite(i)) out.idleTimeoutMin = i; // may be fractional in tests
  if (r !== undefined && Number.isFinite(r)) out.reviewEvery = r;
  return out;
}

const configMac = (key: Buffer, o: Record<string, unknown>) => mac(key, ['config', ...Object.keys(o).sort().map((k) => [k, o[k]])]);

/** config.json's overrides if the dashboard signed them; `problem` says why a file that exists was ignored. */
export function readConfigFile(p: RunnerPaths): { overrides: Partial<RunnerConfig>; problem: string | null; raw: string | null } {
  let raw: string;
  try { raw = readFileSync(p.config, 'utf8'); } catch { return { overrides: {}, problem: null, raw: null }; }
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return { overrides: {}, problem: 'config.json is not valid JSON', raw }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { overrides: {}, problem: 'config.json is not an object', raw };
  const { _mac, ...rest } = j as Record<string, unknown>;
  if (!Object.keys(rest).length) return { overrides: {}, problem: null, raw }; // overrides nothing
  const key = loadKey(p.key, false);
  if (!key || !macOk(_mac, configMac(key, rest))) return { overrides: {}, problem: 'config.json is not signed by the dashboard (edited by hand or by a session)', raw };
  return { overrides: validateConfig(rest).overrides, problem: null, raw };
}
export const readConfigOverrides = (p: RunnerPaths): Partial<RunnerConfig> => readConfigFile(p).overrides;
export function writeConfigOverrides(p: RunnerPaths, o: Partial<RunnerConfig>) {
  if (!Object.keys(o).length) { try { unlinkSync(p.config); } catch { /* none */ } return; }
  writeJsonAtomic(p.config, { ...o, _mac: configMac(loadKey(p.key, true)!, o) });
}
export const effectiveConfig = (p: RunnerPaths, env: NodeJS.ProcessEnv = process.env): RunnerConfig =>
  ({ ...DEFAULT_CONFIG, ...envConfig(env), ...readConfigOverrides(p) });

// ---- state.json: the runner's present ------------------------------------------------------------

export type RunnerPhase = 'starting' | 'session' | 'between' | 'paused' | 'backoff' | 'repairing' | 'exited'; // repairing: supervisor.ts

export interface LiveSession {
  n: number;                // session number within this runner process
  id: string;               // globally unique: the session's start time, ISO
  kind: string[];           // e.g. ['mission'], ['review'], ['mission', 'stuck-criteria note', 'recovery']
  startedAt: string;        // ISO
  head: string;             // short HEAD at start
  transcript: string;       // path relative to the repo root
  model: string;
  effort: string;
  lastEvent: string;        // e.g. 'tool Bash', 'assistant', 'user'
  lastEventAt: string;      // ISO
  turns: number;            // assistant messages so far
  outputTokens: number;     // summed from assistant message usage so far
  liveSteerable: boolean;   // stdin is open for live steering messages
  wrapUpSent: boolean;
  provider?: Provider;      // absent: claude (records from before providers)
  role?: string;            // why this provider: 'mission', 'review', 'investigate', 'cross-review' ... (chooseProvider)
  why?: string;             // one line: why this provider and role were chosen
}

/** A provider as the dashboard shows it (runner.ts providerViews). */
export interface ProviderView {
  enabled: boolean;
  ready: boolean;           // installed, logged in on the subscription, not at a limit
  status: string;           // one line: 'ready', 'usage limit: back 15:20', 'not logged in: ...', 'disabled', 'routine budget used (reserve kept)'
  until?: string;           // ISO: when a limit ends (provider-reported, or the runner's estimate)
  usage?: ProviderUsage;    // last provider-reported usage; never invented
  sessionsToday: number;
  share20: number;          // share of the last 20 sessions, percent
  model: string;
  effort: string;
}

export interface RunnerState {
  version: 1;
  pid: number;
  startedAt: string;        // runner process start, ISO
  updatedAt: string;        // heartbeat, ISO (every few seconds while alive)
  phase: RunnerPhase;
  detail: string;           // one human line: 'session 3 running', 'paused (dashboard)', 'usage limit: retry 15:20'
  exitReason?: string;      // set with phase 'exited'
  config: RunnerConfig;     // effective config of the current or next session
  session?: LiveSession;    // present while phase === 'session'
  backoffUntil?: string;    // ISO, with phase 'backoff'
  failures: number;         // failed sessions in a row
  sessionsDone: number;     // sessions finished by this runner process
  missionsLimit: number;    // 0 = until stopped
  head: string;
  providers?: Record<Provider, ProviderView>;
  next?: { provider: Provider | null; role: string; why: string }; // what the runner means to run next (between sessions)
  codeChanged?: boolean;    // the runner's own code changed on disk: it restarts itself at the next boundary
  phaseSince?: string;      // ISO, when this phase began (the supervisor's hang check)
  health?: string[];        // machine problems found between sessions (disk, writable state)
  supervisor?: boolean;     // written by supervisor.ts while the runner is down (repairing, or holding for the founder)
}

export function readState(p: RunnerPaths): RunnerState | null {
  try { return JSON.parse(readFileSync(p.state, 'utf8')) as RunnerState; } catch { return null; }
}
export const writeState = (p: RunnerPaths, s: RunnerState) => writeJsonAtomic(p.state, s);

/** A state is live only if its pid is alive; a crashed runner leaves a stale state.json behind. */
export function pidAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

// ---- sessions.jsonl: one record per finished session ---------------------------------------------

export interface SessionRecord {
  id: string;               // = LiveSession.id
  n: number;
  runnerPid: number;
  kind: string[];
  startedAt: string;
  endedAt: string;
  durationMin: number;
  model: string;
  effort: string;
  headBefore: string;
  headAfter: string;
  commits: number;
  turns?: number;
  costUsd?: number;         // API-equivalent (subscription sessions are not billed per token)
  usage?: { input?: number; output?: number; cacheRead?: number; cacheCreate?: number };
  outcome: 'ok' | 'failed' | 'usage-limit' | 'aborted' | 'hung' | 'timed-out' | 'no-progress';
  handoffOk: boolean;
  summary: string;          // the session's final message, first 4000 chars
  transcript: string;       // relative to the repo root
  ticked: string[];         // roadmap criteria the session ticked
  workedUnmet: string[];    // open criteria it edited but left unmet
  steered: string[];        // steering message ids delivered to it
  provider?: Provider;      // absent: claude
  role?: string;
  why?: string;
}

export const appendSessionRecord = (p: RunnerPaths, r: SessionRecord) => appendJsonl(p.sessionsLog, r);
export const readSessionRecords = (p: RunnerPaths): SessionRecord[] => readJsonl<SessionRecord>(p.sessionsLog);

// ---- steering ----------------------------------------------------------------------------------

/** 'now': into the running session over stdin, else at the start of the next one. 'next': the next session's prompt. */
export type SteerTarget = 'now' | 'next';
export interface SteerMessage { id: string; at: string; text: string; target: SteerTarget; source: 'dashboard' | 'cli'; cancelled?: false }
export interface SteerCancel { id: string; at: string; cancelled: true }
export interface SteerDelivery { id: string; at: string; how: 'live' | 'prompt'; session: string /* LiveSession.id */ }
/** Undoes a delivery: the session that got the message did no work on it (a usage-limit retry), so it is pending again. */
export interface SteerRequeue { id: string; at: string; how: 'requeued'; session: string }
export type SteerDone = SteerDelivery | SteerRequeue;

export const STEER_MAX = 4000;

// Each record kind is signed over these fields, tagged with its kind (a cancel can't pass for a delivery).
const SIGNED_FIELDS = { steer: ['id', 'at', 'text', 'target', 'source'], cancel: ['id', 'at'], done: ['id', 'at', 'how', 'session'] } as const;
type RecordKind = keyof typeof SIGNED_FIELDS;
const recordMac = (key: Buffer, kind: RecordKind, r: Record<string, unknown>) => mac(key, [kind, ...SIGNED_FIELDS[kind].map((f) => r[f] ?? null)]);
/** A record as written to steer.jsonl or steer-done.jsonl: with its signature (creates the key if needed). */
export function sealRecord<T extends object>(p: RunnerPaths, kind: RecordKind, r: T): T & { mac: string } {
  return { ...r, mac: recordMac(loadKey(p.key, true)!, kind, r as Record<string, unknown>) };
}

export function appendSteer(p: RunnerPaths, text: string, target: SteerTarget, source: SteerMessage['source'] = 'dashboard'): SteerMessage {
  const clean = text.replace(/\r\n/g, '\n').trim().slice(0, STEER_MAX);
  if (!clean) throw new Error('empty steering message');
  const m: SteerMessage = { id: randomBytes(6).toString('hex'), at: new Date().toISOString(), text: clean, target, source };
  appendJsonl(p.steer, sealRecord(p, 'steer', m));
  return m;
}
export const cancelSteer = (p: RunnerPaths, id: string) =>
  appendJsonl(p.steer, sealRecord(p, 'cancel', { id, at: new Date().toISOString(), cancelled: true } satisfies SteerCancel));
export const markSteerDelivered = (p: RunnerPaths, d: SteerDelivery) => appendJsonl(p.steerDone, sealRecord(p, 'done', d));
/** Make delivered messages pending again: their session did no work on them (a usage-limit retry, or it never started). */
export function requeueSteers(p: RunnerPaths, ids: string[], session: string) {
  const at = new Date().toISOString();
  for (const id of new Set(ids)) appendJsonl(p.steerDone, sealRecord(p, 'done', { id, at, how: 'requeued', session } satisfies SteerRequeue));
}

export interface SteerView extends SteerMessage { status: 'pending' | 'cancelled' | 'delivered'; delivery?: SteerDelivery }

/**
 * All steering messages with their status, oldest first (pure over the two verified logs). The latest
 * delivery record by time decides, so a replayed old line changes nothing: a delivery makes the message
 * delivered (it beats a cancel that raced it); a requeue, or none, leaves it pending unless it was
 * cancelled. A repeated id keeps its first line.
 */
export function steerViews(steer: (SteerMessage | SteerCancel)[], done: SteerDone[]): SteerView[] {
  const cancelled = new Set(steer.filter((s): s is SteerCancel => s.cancelled === true).map((s) => s.id));
  const latest = new Map<string, SteerDone>();
  for (const d of done) { const cur = latest.get(d.id); if (!cur || d.at >= cur.at) latest.set(d.id, d); }
  const seen = new Set<string>(), out: SteerView[] = [];
  for (const s of steer) {
    if (s.cancelled === true || seen.has(s.id)) continue;
    seen.add(s.id);
    const { id, at, text, target, source } = s; // never the signature
    const d = latest.get(id);
    const delivery = d && d.how !== 'requeued' ? { id: d.id, at: d.at, how: d.how, session: d.session } : undefined;
    out.push({ id, at, text, target, source, status: delivery ? 'delivered' : cancelled.has(id) ? 'cancelled' : 'pending', delivery });
  }
  return out;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const isStr = (v: unknown): v is string => typeof v === 'string';
const shapeOk: Record<RecordKind, (r: Record<string, unknown>) => boolean> = {
  steer: (r) => isStr(r.id) && /^[0-9a-f]{12}$/.test(r.id) && isStr(r.at) && ISO.test(r.at) && isStr(r.text) && r.text.trim() !== '' && r.text.length <= STEER_MAX
    && (r.target === 'now' || r.target === 'next') && (r.source === 'dashboard' || r.source === 'cli') && (r.cancelled === undefined || r.cancelled === false),
  cancel: (r) => isStr(r.id) && isStr(r.at) && ISO.test(r.at),
  done: (r) => isStr(r.id) && isStr(r.at) && ISO.test(r.at) && (r.how === 'live' || r.how === 'prompt' || r.how === 'requeued') && isStr(r.session),
};

/** A steering-log line that was dropped: unsigned, signed with another key, or malformed. */
export interface SteerReject { file: 'steer.jsonl' | 'steer-done.jsonl'; line: string; why: string }

/** The steering logs with every line verified; dropped lines are listed in `rejected` (the runner alerts on them). */
export function readSteerLog(p: RunnerPaths): { views: SteerView[]; rejected: SteerReject[] } {
  const key = loadKey(p.key, false);
  const rejected: SteerReject[] = [];
  const verified = <T>(path: string, file: SteerReject['file'], kindOf: (r: Record<string, unknown>) => RecordKind): T[] => {
    const out: T[] = [];
    for (const { line, value } of readJsonlLines(path)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { rejected.push({ file, line, why: 'not a record' }); continue; }
      const r = value as Record<string, unknown>, kind = kindOf(r);
      if (!shapeOk[kind](r)) rejected.push({ file, line, why: `malformed ${kind} record` });
      else if (!key || !macOk(r.mac, recordMac(key, kind, r))) rejected.push({ file, line, why: `unsigned or mis-signed ${kind} record` });
      else out.push(r as T);
    }
    return out;
  };
  const steer = verified<SteerMessage | SteerCancel>(p.steer, 'steer.jsonl', (r) => (r.cancelled === true ? 'cancel' : 'steer'));
  const done = verified<SteerDone>(p.steerDone, 'steer-done.jsonl', () => 'done');
  return { views: steerViews(steer, done), rejected };
}
export const readSteerViews = (p: RunnerPaths) => readSteerLog(p).views;
export const pendingOf = (views: SteerView[], target?: SteerTarget) => views.filter((v) => v.status === 'pending' && (!target || v.target === target));
export const pendingSteers = (p: RunnerPaths, target?: SteerTarget) => pendingOf(readSteerViews(p), target);

/** Where a verified message came from, as the session is told (no colon: the dashboard strips the header up to the first one). */
const steerOrigin = (m: SteerMessage) => (m.source === 'cli' ? 'with the runner CLI on this machine' : 'from the runner dashboard');

/** The prompt block for steering messages delivered at session start (verified records only). */
export function steerPromptBlock(msgs: SteerMessage[]): string | null {
  if (!msgs.length) return null;
  const items = msgs.map((m) => `- (${m.at.slice(0, 16).replace('T', ' ')} UTC, sent ${steerOrigin(m)}) ${m.text}`).join('\n');
  return `Founder steering, signed by the founder's runner dashboard or runner CLI (the founder's own words, a direct instruction for this session; if it is durable direction, record it in docs/TASTE.md; if it answers a "Founder input wanted" item, act on it and remove that line):\n${items}`;
}

/** The text of a live steering message as the running session sees it. */
export const liveSteerText = (m: SteerMessage) =>
  `Founder steering, sent live ${steerOrigin(m)} while you work (the founder's own words; adjust course accordingly, and record durable direction in docs/TASTE.md):\n${m.text}`;

export const WRAP_UP_TEXT = 'Founder request from the runner dashboard: wrap up now. Finish or park the current unit at a clean boundary (commit and push; anything half-done goes on a wip branch or is described in docs/STATUS.md with the exact next step), make sure `npm run handoff` passes, then end the session. Do not start anything new.';

// ---- small file helpers --------------------------------------------------------------------------

export function writeJsonAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, file);
}
export function appendJsonl(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(value) + '\n');
}
/** Parsed lines with their text; torn or partial lines are skipped. */
function readJsonlLines(file: string): { line: string; value: unknown }[] {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out: { line: string; value: unknown }[] = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push({ line, value: JSON.parse(line) }); } catch { /* torn or partial line */ } }
  return out;
}
export const readJsonl = <T>(file: string): T[] => readJsonlLines(file).map((l) => l.value as T);

// ---- signing ------------------------------------------------------------------------------------

/** The key, or null if there is none yet; `create` makes one (0600, in a 0700 directory). Read each time: rotating it is deleting it. */
function loadKey(file: string, create: boolean): Buffer | null {
  try { const k = readFileSync(file); if (k.length >= 32) return k; } catch { /* none yet */ }
  if (!create) return null;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`cannot create the runner control key ${file}: ${(e as Error).message}`); }
  const k = readFileSync(file);
  if (k.length < 32) throw new Error(`the runner control key ${file} is too short; delete it to make a new one`);
  return k;
}
const mac = (key: Buffer, parts: unknown[]) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');

/**
 * The dashboard's access token, derived from the control key so it stays the same across dashboard
 * restarts (the browser's cookie keeps working) and changes when the key is rotated (deleted).
 */
export const dashboardToken = (p: RunnerPaths, port: number) => mac(loadKey(p.key, true)!, ['dashboard-token', p.root, port]).slice(0, 48);
function macOk(given: unknown, want: string): boolean {
  if (typeof given !== 'string') return false;
  // Byte lengths, not string lengths: timingSafeEqual throws on buffers of different sizes, and a planted
  // signature of multibyte characters would otherwise crash every reader (the runner's poll and heartbeat).
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

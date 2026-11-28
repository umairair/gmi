/**
 * The dashboard's data layer: one Snapshot (api.ts) assembled from the runner's files in .local/runner,
 * the repo docs, git and the test server. Cheap file reads happen on each build (at most every 2 s);
 * anything slow (transcript scans, RCON) runs in the background and the snapshot shows its last value.
 * Sessions come from sessions.jsonl and, for history from before it existed, from status.log plus the
 * old per-session result files.
 */
import { execFile } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AlertView, ConfigView, CriterionView, FounderItemView, GateView, SessionView, Snapshot } from './api.ts';
import {
  CODEX_MODELS, DEFAULT_CONFIG, EFFORTS, MODELS, envConfig, flagsSet, pidAlive, readConfigFile, readSessionRecords, readState, readSteerLog, runnerPaths,
  type LiveSession, type RunnerConfig, type RunnerPaths, type RunnerState, type SessionRecord, type SteerReject,
} from '../runner-control.ts';
import { emptyCriteriaState, parseCriteria, parseFounderItems, type CriteriaState } from '../runner-lib.ts';
import { TranscriptFile, cut, readResultFile, type ResultInfo } from './transcript.ts';
import type { PlaytestState } from '../../playtest.ts';
import { parseFeedback } from './feedback.ts';

const MIN = 60_000;
const MATCH_MS = 2 * MIN; // log times have minute precision
// With the runner's pid on both sides only that run's attempts of session n compete, so the window can cover a DST
// fall-back hour (log stamps are local time) without pairing across runner restarts.
const PID_MATCH_MS = 90 * MIN;
/** The snapshot carries the most recent sessions only (stats cover all of them): every push re-sends the list. */
export const SESSIONS_SENT = 300;

// ---- small helpers -------------------------------------------------------------------------------

export const readText = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const statSig = (f: string) => { try { const s = statSync(f); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ''; } };
const listDir = (d: string) => { try { return readdirSync(d); } catch { return []; } };
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** Run a command without a shell; resolves (never rejects) with its stdout, which is kept on failure. */
export function run(cmd: string, args: string[], cwd: string, timeout = 5000, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env, encoding: 'utf8', maxBuffer: 8 << 20 }, (err, stdout) => resolve({ ok: !err, out: String(stdout ?? '') }));
  });
}

export interface ChangeCommit { hash: string; at: string; subject: string; files: { path: string; add: number | null; del: number | null }[] }
/** Commits in from..to (first parent only, newest first, at most 60) with their changed files: what a session did. */
export async function sessionChanges(root: string, from: string, to: string): Promise<{ commits: ChangeCommit[]; files: number; add: number; del: number; truncated: boolean } | null> {
  if (!/^[0-9a-f]{4,40}$/.test(from) || !/^[0-9a-f]{4,40}$/.test(to)) return null;
  const r = await run('git', ['log', '--first-parent', '-n', '61', '--numstat', '--format=%x1e%h%x1f%cI%x1f%s', `${from}..${to}`], root, 8000);
  if (!r.ok) return null;
  const commits: ChangeCommit[] = [];
  for (const block of r.out.split('\x1e').slice(1)) {
    const [head, ...lines] = block.split('\n');
    const [hash, at, subject] = head!.split('\x1f');
    const files = lines.filter(Boolean).map((l) => { const [a, d, ...p] = l.split('\t'); return { path: p.join('\t'), add: a === '-' ? null : Number(a), del: d === '-' ? null : Number(d) }; });
    commits.push({ hash: hash!, at: at!, subject: subject ?? '', files });
  }
  const truncated = commits.length > 60;
  if (truncated) commits.length = 60;
  const paths = new Set(commits.flatMap((c) => c.files.map((f) => f.path)));
  const sum = (k: 'add' | 'del') => commits.reduce((s, c) => s + c.files.reduce((t, f) => t + (f[k] ?? 0), 0), 0);
  return { commits, files: paths.size, add: sum('add'), del: sum('del'), truncated };
}

/** The last `n` lines of a file, reading at most its last `maxBytes`. */
/** The last playtest (scripts/playtest.ts state), with whether its script and its bot are still alive. */
export function readPlaytest(root: string): Snapshot['playtest'] {
  let st: PlaytestState;
  try { st = JSON.parse(readFileSync(join(root, '.local/playtest/state.json'), 'utf8')) as PlaytestState; } catch { return null; }
  const alive = (pid?: number) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
  return { ...st, running: alive(st.pid) && st.step !== 'done' && st.step !== 'failed', botAlive: alive(st.botPid), log: tailLines(join(root, '.local/playtest/playtest.log'), 12, 8 << 10) };
}

export function tailLines(f: string, n: number, maxBytes = 64 << 10): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(f, 'r');
    const size = statSync(f).size, len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // partial first line
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.slice(-n);
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}

export function readLockPid(p: RunnerPaths): number | null {
  const n = Number(readText(p.lock).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * state.json if it is the live runner's own: its pid holds the lock and is alive. A runner killed without its exit
 * hook leaves a stale one behind (also seen while a new runner hasn't written its first), and nothing in that one
 * may count as a running session or a backoff. state.json is unsigned: this checks freshness, not authorship.
 */
export const ownState = (state: RunnerState | null, lockPid: number | null, alive: boolean): RunnerState | null =>
  alive && lockPid !== null && state?.pid === lockPid ? state : null;

/** The lock's pid, whether it is alive, state.json as written, and `own`: that state only if it is the live runner's (ownState). */
export function readRunner(p: RunnerPaths): { lockPid: number | null; alive: boolean; state: RunnerState | null; own: RunnerState | null } {
  const lockPid = readLockPid(p), alive = lockPid !== null && pidAlive(lockPid), state = readState(p);
  return { lockPid, alive, state, own: ownState(state, lockPid, alive) };
}

/** Written when the dashboard starts a runner: the spawned process (the tsx wrapper of runner.ts). */
export const dashboardStartFile = (p: RunnerPaths) => join(p.dir, 'dashboard-start.json');

/** The config as the page shows it, from config.json read once (`effective` is runner-control's effectiveConfig over that read). */
export function configView(p: RunnerPaths, file: { overrides: Partial<RunnerConfig> } = readConfigFile(p)): ConfigView {
  const { overrides } = file;
  return { effective: { ...DEFAULT_CONFIG, ...envConfig(), ...overrides }, overrides, defaults: DEFAULT_CONFIG, models: [...MODELS], efforts: [...EFFORTS], codexModels: [...CODEX_MODELS] };
}

const INTEGRITY_MAX = 20, INTEGRITY_LINE = 200;
/**
 * Snapshot.runner.integrity: control records the runner ignores because they failed their signature or shape check.
 * Rejected steering lines of both logs, ordered by the time they claim (lines without one first), at most 20, newest
 * last, each cut to 200 characters; and why config.json was ignored, if it was.
 */
export function integrityView(rejected: SteerReject[], configProblem: string | null): NonNullable<Snapshot['runner']['integrity']> {
  const claimed = (line: string) => {
    try { const at = (JSON.parse(line) as { at?: unknown } | null)?.at; const t = typeof at === 'string' ? Date.parse(at) : NaN; return Number.isFinite(t) ? t : -Infinity; } catch { return -Infinity; }
  };
  const ordered = rejected.map((r, i) => ({ r, i, t: claimed(r.line) })).sort((a, b) => a.t - b.t || a.i - b.i);
  return {
    rejectedSteer: ordered.slice(-INTEGRITY_MAX).map(({ r }) => ({ file: r.file, why: r.why, line: cut(r.line, INTEGRITY_LINE) })),
    configProblem,
  };
}

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// ---- status.log: sessions, alerts --------------------------------------------------------------

const LOG_LINE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\s+(.*)$/;
/** A status.log stamp (local time, minute precision) as ISO. */
export const logTimeIso = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();
const minutesBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / MIN));

/** Session kinds from a start line's parenthesis, in the runner's SessionRecord.kind vocabulary. */
export function logKinds(text: string): string[] {
  const base = /handoff check/.test(text) ? 'handoff check' : /\breview\b/.test(text) ? 'review' : 'mission';
  const extras: [RegExp, string][] = [[/founder request/, 'founder request'], [/stuck-criteria note/, 'stuck-criteria note'], [/recovery/, 'recovery'], [/steering/, 'steered']];
  return [base, ...extras.filter(([re]) => re.test(text)).map(([, k]) => k)];
}

/** The outcome an end line implies, in the runner's own order of precedence. */
function endOutcome(fields: string, commits: number | undefined): SessionRecord['outcome'] {
  if (/\bABORTED\b/.test(fields)) return 'aborted';
  if (/\bHUNG\b/.test(fields)) return 'hung';
  if (/TIMED OUT/.test(fields)) return 'timed-out';
  if (/session error/.test(fields)) return 'failed';
  if (commits === 0) return 'no-progress';
  if (/handoff NOT ok/.test(fields)) return 'failed';
  return 'ok';
}

/**
 * Sessions and alerts reconstructed from status.log. Session numbers restart with each runner run;
 * a session still open at the end of the log is 'running' if its runner (`live.pid`) is alive.
 */
export function parseStatusLog(text: string, live: { pid: number | null; alive: boolean } = { pid: null, alive: false }): { sessions: SessionView[]; alerts: AlertView[]; liveSent: string[] } {
  const sessions: SessionView[] = [], alerts: AlertView[] = [];
  let runPid: number | undefined, model: string | undefined, effort: string | undefined;
  let open: SessionView | null = null, openSent: string[] = [];
  const close = (outcome: SessionView['outcome'], at: string, extra: Partial<SessionView> = {}) => {
    if (!open) return;
    // An 'unknown' end was never logged: the next line's time is only an upper bound, so no end or length is claimed.
    Object.assign(open, { outcome, ...(outcome === 'unknown' ? {} : { endedAt: at, durationMin: minutesBetween(open.startedAt, at) }), ...extra });
    open = null; openSent = [];
  };
  for (const raw of text.split('\n')) {
    const m = raw.match(LOG_LINE);
    if (!m) continue;
    const at = logTimeIso(m[1]!, m[2]!), msg = m[3]!;
    let x: RegExpMatchArray | null;
    if ((x = msg.match(/^ALERT \[([^\]]+)\]\s*(.*)$/))) alerts.push({ at, kind: x[1]!, text: x[2]! });
    else if (/^runner started\b/.test(msg)) {
      close('unknown', at, { summary: 'The runner restarted without recording how this session ended.' });
      runPid = Number(msg.match(/pid (\d+)/)?.[1]) || undefined;
      const me = msg.match(/(claude-[\w.-]+) effort (\w+)/);
      model = me?.[1]; effort = me?.[2];
    } else if ((x = msg.match(/^session (\d+) start(?: \((.*)\))? at (\S+)\s*$/))) {
      close('unknown', at);
      const s: SessionView = {
        id: `log-${at}-s${x[1]}`, n: Number(x[1]), startedAt: at, kind: logKinds(x[2] ?? ''), headBefore: x[3]!,
        outcome: 'unknown', summary: '', source: 'log', ...(runPid ? { runnerPid: runPid } : {}), ...(model ? { model, effort } : {}),
      };
      sessions.push(s);
      open = s;
    } else if ((x = msg.match(/^session (\d+): steering ([0-9a-f]{12}) sent live\b/))) {
      if (open && open.n === Number(x[1])) openSent.push(x[2]!);
    } else if ((x = msg.match(/^session (\d+) end(?: \((?:Claude Code|Codex)\))?: (.*)$/))) {
      if (!open || open.n !== Number(x[1])) continue;
      const rest = x[2]!, sep = rest.indexOf(': ');
      const fields = sep < 0 ? rest.replace(/:\s*$/, '') : rest.slice(0, sep), summary = sep < 0 ? '' : rest.slice(sep + 2).trim();
      const commits = Number(fields.match(/(\d+) commit/)?.[1] ?? NaN);
      const turns = Number(fields.match(/(\d+) turns/)?.[1] ?? NaN), cost = Number(fields.match(/\$(\d+(?:\.\d+)?) API-equivalent/)?.[1] ?? NaN);
      const durationMin = Number(fields.match(/^(\d+) min/)?.[1] ?? NaN);
      close(endOutcome(fields, Number.isNaN(commits) ? undefined : commits), at, {
        summary, handoffOk: /handoff ok/.test(fields),
        ...(Number.isNaN(commits) ? {} : { commits }), ...(Number.isNaN(turns) ? {} : { turns }), ...(Number.isNaN(cost) ? {} : { costUsd: cost }),
        ...(Number.isNaN(durationMin) ? {} : { durationMin }),
      });
    } else if ((x = msg.match(/^session(?: \d+)? hit a usage limit after (\d+) min:?\s*(.*)$/))) {
      close('usage-limit', at, { durationMin: Number(x[1]), summary: `Usage limit: ${x[2]}` });
    } else if (/^runner stopped\b/.test(msg)) close('aborted', at, { summary: `The ${msg} while this session ran.` });
    else if ((x = msg.match(/^runner error: (.*)$/))) close('failed', at, { summary: `Runner error: ${x[1]}` });
  }
  const last = open as SessionView | null;
  if (last && live.alive && live.pid !== null && last.runnerPid === live.pid) last.outcome = 'running';
  // Steering the runner wrote to the stdin of the session still open at the end of the log. Until the CLI echoes it
  // back it stays 'pending' in steer-done.jsonl, but the session will act on it: it can no longer be cancelled.
  return { sessions, alerts, liveSent: last ? openSent : [] };
}

// ---- session files and records -------------------------------------------------------------------

const FILE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-s(\d+)\.(jsonl?)$/;
/** sessions/<ISO UTC start, ':' and '.' as '-'>-s<n>.json[l] */
export function parseSessionFile(name: string): { name: string; at: number; n: number } | null {
  const m = name.match(FILE);
  return m ? { name, at: Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`), n: Number(m[6]) } : null;
}

/** Pairs sessions with files one to one: same session number, start times within 2 minutes, nearest first. */
export function matchFiles(sessions: SessionView[], files: string[]): Map<SessionView, string> {
  const pairs: { s: SessionView; f: string; d: number }[] = [];
  for (const f of files) {
    const pf = parseSessionFile(f);
    if (!pf) continue;
    for (const s of sessions) {
      const d = Math.abs(pf.at - Date.parse(s.startedAt));
      if (s.n === pf.n && d <= MATCH_MS) pairs.push({ s, f, d });
    }
  }
  const out = new Map<SessionView, string>(), used = new Set<string>();
  for (const { s, f } of pairs.sort((a, b) => a.d - b.d)) if (!out.has(s) && !used.has(f)) { out.set(s, f); used.add(f); }
  return out;
}

/**
 * How far apart a log session and a record (or the live session) start, if they can be the same session: the
 * same number, the same runner run when both know its pid, and starts within the window. Null if they can't.
 */
function sameSession(s: SessionView, n: number | undefined, pid: number | undefined, startedAt: string): number | null {
  if (s.n !== undefined && n !== undefined && s.n !== n) return null;
  const pids = s.runnerPid !== undefined && pid !== undefined;
  if (pids && s.runnerPid !== pid) return null;
  const d = Math.abs(Date.parse(startedAt) - Date.parse(s.startedAt));
  return d <= (pids ? PID_MATCH_MS : MATCH_MS) ? d : null;
}

/**
 * Records first; log-reconstructed sessions only where no record covers them. A record covers the log session of
 * its runner run and number with the nearest start; pairs are one to one, nearest first. Oldest first.
 */
export function mergeSessions(records: SessionRecord[], logSessions: SessionView[]): SessionView[] {
  const out: SessionView[] = records.map((r) => ({ ...r, summary: r.summary ?? '', source: 'record' as const }));
  const pairs: { s: SessionView; r: SessionRecord; d: number }[] = [];
  for (const s of logSessions) for (const r of records) {
    const d = sameSession(s, r.n, r.runnerPid, r.startedAt);
    if (d !== null) pairs.push({ s, r, d });
  }
  const covered = new Set<SessionView>(), taken = new Set<SessionRecord>();
  for (const { s, r } of pairs.sort((a, b) => a.d - b.d)) if (!covered.has(s) && !taken.has(r)) { covered.add(s); taken.add(r); }
  for (const s of logSessions) if (!covered.has(s)) out.push(s);
  return out.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** A running session's length in whole minutes (the page ticks it from startedAt; a finer value changes every push). */
const runningMin = (startedAt: string, now: Date) => Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / MIN));

/**
 * The running session as state.json describes it (of runner `runnerPid`), merged into its log entry or added
 * (unless its record is already written). Its log entry is the one parseStatusLog marked running (already
 * pid-checked), else an open 'unknown' one of the same runner and number.
 */
export function withLiveSession(sessions: SessionView[], live: LiveSession, now: Date, runnerPid?: number): SessionView[] {
  if (sessions.some((x) => x.id === live.id && x.source === 'record')) return sessions;
  const view: Partial<SessionView> = {
    id: live.id, n: live.n, kind: live.kind, startedAt: live.startedAt, model: live.model, effort: live.effort, headBefore: live.head,
    transcript: live.transcript, transcriptFile: basename(live.transcript), turns: live.turns, outcome: 'running',
    durationMin: runningMin(live.startedAt, now), usage: { output: live.outputTokens }, ...(runnerPid ? { runnerPid } : {}),
    ...(live.provider ? { provider: live.provider, role: live.role, why: live.why } : {}),
  };
  const s = sessions.find((x) => x.outcome === 'running')
    ?? sessions.findLast((x) => x.source === 'log' && x.outcome === 'unknown' && sameSession(x, live.n, runnerPid, live.startedAt) !== null);
  if (s) { Object.assign(s, view); return sessions; }
  return [...sessions, { summary: '', source: 'record', ...view } as SessionView];
}

/** Fill cost, turns, usage, a fuller summary and tool counts from a session's result or transcript. */
export function fillFromResult(s: SessionView, info: ResultInfo | undefined, tools?: Record<string, number>) {
  if (tools && Object.keys(tools).length) s.tools = tools;
  if (!info) return;
  s.costUsd ??= info.costUsd;
  s.turns ??= info.turns;
  if (!s.usage || s.outcome === 'running') s.usage = info.usage;
  if (s.source === 'log' && info.text) s.summary = cut(info.text.trim(), 4000);
}

// ---- stats -------------------------------------------------------------------------------------

type Bucket = { sessions: number; commits: number; costUsd: number; minutes: number; costed: number };
/**
 * The sessions a success rate judges: those that ended on their own. Not running or unknown ones, not usage-limit
 * attempts (each limited attempt has its own record) and not aborted ones (stopped by the founder or a runner stop).
 */
export const judged = (s: SessionView) => !['running', 'unknown', 'usage-limit', 'aborted'].includes(s.outcome);
const RECENT = 20;

export function computeStats(sessions: SessionView[], now: Date): Snapshot['stats'] {
  const empty = (): Bucket => ({ sessions: 0, commits: 0, costUsd: 0, minutes: 0, costed: 0 });
  const add = (b: Bucket, s: SessionView) => {
    b.sessions++; b.commits += s.commits ?? 0; b.minutes += s.durationMin ?? 0; // no length (unknown end): no minutes
    if (Number.isFinite(s.costUsd)) { b.costUsd += s.costUsd!; b.costed++; }
  };
  const fix = ({ costed: _, ...b }: Bucket) => ({ ...b, costUsd: round(b.costUsd), minutes: Math.round(b.minutes) });
  const withAvg = (b: Bucket) => ({ ...fix(b), avgCostUsd: b.costed ? round(b.costUsd / b.costed) : null }); // over sessions with cost data
  const okRate = (ss: SessionView[]) => { const d = ss.filter(judged); return d.length ? round(d.filter((s) => s.outcome === 'ok').length / d.length, 3) : null; };
  const days: string[] = [];
  for (let i = 13; i >= 0; i--) days.push(localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
  const per = new Map(days.map((d) => [d, empty()]));
  const week = new Set(days.slice(-7)), today = days[days.length - 1]!;
  const all = empty(), wk = empty(), td = empty(), weekSessions: SessionView[] = [], outcomes: Record<string, number> = {};
  for (const s of sessions) {
    const day = localDay(new Date(s.startedAt));
    add(all, s);
    outcomes[s.outcome] = (outcomes[s.outcome] ?? 0) + 1;
    const b = per.get(day);
    if (b) add(b, s);
    if (week.has(day)) { add(wk, s); weekSessions.push(s); }
    if (day === today) add(td, s);
  }
  const recent = sessions.filter(judged).slice(-RECENT), recentOk = recent.filter((s) => s.outcome === 'ok').length;
  return {
    today: withAvg(td), week: { ...withAvg(wk), okRate: okRate(weekSessions) },
    perDay: days.map((day) => ({ day, ...fix(per.get(day)!) })),
    all: { ...withAvg(all), okRate: okRate(sessions) }, outcomes,
    recent: { judged: recent.length, ok: recentOk, okRate: recent.length ? round(recentOk / recent.length, 3) : null },
  };
}

// ---- docs: STATUS and ROADMAP ----------------------------------------------------------------------

export function parseStatusDoc(text: string): { nextAction: string; charter: string; charterTitle: string; sections: string[] } {
  const secs = text.split(/^## /m).slice(1).map((part) => {
    const nl = part.indexOf('\n');
    return { heading: (nl < 0 ? part : part.slice(0, nl)).trim(), body: nl < 0 ? '' : part.slice(nl + 1).trim() };
  });
  const charter = secs.find((s) => /charter/i.test(s.heading));
  return {
    nextAction: secs.find((s) => /^next action\b/i.test(s.heading))?.body ?? '',
    charter: charter?.body ?? '', charterTitle: charter?.heading ?? '', sections: secs.map((s) => s.heading),
  };
}

/** The Active milestone's acceptance criteria with attempts from criteria.json (keyed as runner-lib parseCriteria keys them). */
export const activeCriteria = (roadmap: string, active: string | null, attempts: Record<string, number> = {}): CriterionView[] =>
  keyedCriteria(roadmap, active).map(({ key, view }) => ({ ...view, attempts: attempts[key] ?? 0 }));

function keyedCriteria(roadmap: string, active: string | null): { key: string; view: CriterionView }[] {
  if (!active) return [];
  const out: { key: string; view: CriterionView }[] = [];
  let inMilestone = false, inCriteria = false;
  for (const line of roadmap.split('\n')) {
    if (/^##+ /.test(line)) { inMilestone = new RegExp(`^### ${active.replace(/\W/g, '\\$&')}\\b`).test(line); inCriteria = false; continue; }
    if (!inMilestone) continue;
    const field = line.match(/^- \*\*(.+?):\*\*/);
    if (field) { inCriteria = field[1] === 'Acceptance criteria'; continue; }
    const m = inCriteria && line.match(/^\s*-\s*\[( |x)\]\s*(.+)$/i);
    if (!m) continue;
    const body = m[2]!, tag = body.match(/\((auto|review|founder|testers)\)/i);
    const pri = body.match(/\[(P[0-2])\]/);
    const text = (tag ? body.slice(0, tag.index) : body).replace(/\s+/g, ' ').trim();
    const after = pri ? body.slice(pri.index! + pri[0].length) : tag ? body.slice(tag.index! + tag[0].length) : '';
    out.push({
      key: parseCriteria(`### ${active}\n${line}`)[0]?.key ?? `${active}: ${text}`,
      view: {
        milestone: active, text, ticked: m[1]!.toLowerCase() === 'x', priority: (pri?.[1] as CriterionView['priority']) ?? null,
        tag: tag?.[1]!.toLowerCase() ?? '', attempts: 0, ...(after.trim() ? { note: cut(after.trim(), 600) } : {}),
      },
    });
  }
  return out;
}

interface RoadmapJson { active: string | null; missionBudget: string | null; gates: GateView[]; problems: string[] }

export function readCriteria(p: RunnerPaths): CriteriaState {
  try { return { ...emptyCriteriaState(), ...JSON.parse(readFileSync(p.criteria, 'utf8')) }; } catch { return emptyCriteriaState(); }
}

// ---- the test server ---------------------------------------------------------------------------

/**
 * `tsx scripts/rcon.ts list` output ('> list', then the server's reply, e.g. "There are 2 of a max of 20 players
 * online: Steve, Alex") as Snapshot.server's fields: `value` is '0' with nobody online, else the names (the raw
 * reply when it can't be parsed, with count null).
 */
export function playersView(out: string): { value: string | null; count: number | null; names: string[] } {
  const reply = out.replace(/§./g, '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('> '));
  for (const line of reply) {
    const m = line.match(/There are (\d+)(?: of a max of |\/)\d+ players online:?\s*(.*)$/);
    if (!m) continue;
    const count = Number(m[1]), names = m[2]!.split(',').map((x) => x.trim()).filter(Boolean);
    return { value: count === 0 ? '0' : names.length ? names.join(', ') : String(count), count, names };
  }
  return { value: reply[0] ?? null, count: null, names: [] };
}

// ---- the snapshot ------------------------------------------------------------------------------

export class DataSource {
  readonly p: RunnerPaths;
  private last: { at: number; snap: Snapshot } | null = null;
  private building: Promise<Snapshot> | null = null;
  private logCache = { sig: '', sessions: [] as SessionView[], alerts: [] as AlertView[], liveSent: [] as string[] };
  private base = { sig: '', sessions: [] as SessionView[], present: new Set<string>() }; // merged history, before live data
  private results = new Map<string, { sig: string; info: ResultInfo | null }>();
  private summaries = new Map<string, TranscriptFile>(); // tool counts of .jsonl transcripts, scanned in the background
  private queue = new Set<TranscriptFile>();
  private scanning = false;
  private rm: { sig: string; json: RoadmapJson | null; criteria: { key: string; view: CriterionView }[] } | null = null;
  private players = { value: null as string | null, count: null as number | null, names: [] as string[], at: null as string | null, lastTry: 0, busy: false };

  constructor(readonly root: string, private ttlMs = 2000) { this.p = runnerPaths(root); }

  /** The current snapshot; rebuilt at most every ttlMs, concurrent callers share one build. */
  snapshot(): Promise<Snapshot> {
    // Stamped at build start (with a little slack) so a caller ticking every ttlMs gets a fresh build each tick.
    if (this.last && Date.now() - this.last.at < this.ttlMs - 50) return Promise.resolve(this.last.snap);
    const at = Date.now();
    this.building ??= this.build()
      .then((snap) => { this.last = { at, snap }; return snap; })
      .finally(() => { this.building = null; });
    return this.building;
  }

  /** Forget the cached snapshot (after a write, so the next push shows its effect). */
  invalidate() { this.last = null; }

  /** Absolute path of the transcript the running session is writing, if any. */
  liveTranscript(s: Snapshot): string | null {
    const f = s.sessions.findLast((x) => x.outcome === 'running')?.transcriptFile;
    return f?.endsWith('.jsonl') ? join(this.p.sessionsDir, f) : null;
  }

  /**
   * Ids of 'pending' steering messages the runner has already written to the running session's stdin: they wait
   * only for the CLI's echo and the session will act on them, so they can no longer be cancelled.
   */
  sentLive(): Set<string> {
    const { lockPid, alive, own } = readRunner(this.p);
    return this.liveSent(lockPid, alive, own);
  }

  /** `own` is the live runner's own state (ownState); a stale state.json has no session to have sent anything to. */
  private liveSent(lockPid: number | null, alive: boolean, own: RunnerState | null): Set<string> {
    if (own?.phase !== 'session') return new Set();
    return new Set(this.log(lockPid, alive).liveSent);
  }

  /** Resolves when every queued transcript scan is done (tests and first loads). */
  async scansIdle(timeoutMs = 10_000) {
    const t0 = Date.now();
    while ((this.scanning || this.queue.size) && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 25));
  }

  private async build(): Promise<Snapshot> {
    const { p, root } = this, now = new Date();
    const { lockPid, alive, state, own } = readRunner(p);
    const cfgFile = readConfigFile(p), steerLog = readSteerLog(p); // each read once: the views and the integrity warnings
    const config = configView(p, cfgFile), cfg = config.effective;
    const crit = readCriteria(p);
    const statusText = readText(join(root, 'docs/STATUS.md'));
    const [git, roadmap, statusUpdated] = await Promise.all([this.git(), this.roadmap(crit.attempts), this.statusUpdatedAt()]);

    const log = this.log(lockPid, alive);
    // state.json is the live runner's only if its pid holds the lock (a crashed runner leaves a stale one behind).
    const live = own?.phase === 'session' ? own.session : undefined;
    const all = this.sessions(log, live, own?.pid, now);
    const sending = this.liveSent(lockPid, alive, own);
    const serverPid = Number(readText(join(root, '.local/server/server.pid')).trim()) || null;
    const serverRunning = serverPid !== null && pidAlive(serverPid);
    this.refreshPlayers(serverRunning);
    const startRec = (() => { try { return JSON.parse(readText(dashboardStartFile(p))) as { pid?: number }; } catch { return null; } })();

    return {
      now: now.toISOString(), root,
      runner: {
        lockPid, alive, state, flags: flagsSet(p),
        startedByDashboard: alive && typeof startRec?.pid === 'number' && pidAlive(startRec.pid),
        outTail: tailLines(p.runnerOut, 40, 16 << 10),
        integrity: integrityView(steerLog.rejected, cfgFile.problem),
      },
      config,
      sessions: all.slice(-SESSIONS_SENT), sessionsTotal: all.length,
      alerts: log.alerts.slice(-100),
      log: tailLines(p.log, 300, 256 << 10),
      founder: parseFounderItems(statusText).map((i) => ({ kind: i.kind as FounderItemView['kind'], text: i.text })),
      steer: steerLog.views.map((v) => {
        const fb = parseFeedback(v.text);
        return { ...v, ...(v.status === 'pending' && sending.has(v.id) ? { sentLive: true as const } : {}), ...(fb ? { feedback: fb } : {}) };
      }),
      criteria: {
        ...crit, threshold: cfg.stuckThreshold, reviewEvery: cfg.reviewEvery,
        stuck: Object.entries(crit.attempts).filter(([, n]) => n >= cfg.stuckThreshold).sort((a, b) => b[1] - a[1]).map(([key, attempts]) => ({ key, attempts })),
      },
      roadmap,
      status: { sizeKb: round(Buffer.byteLength(statusText) / 1024, 1), updatedAt: statusUpdated, ...parseStatusDoc(statusText) },
      git,
      server: {
        running: serverRunning, pid: serverPid, players: serverRunning ? this.players.value : null, playersAt: serverRunning ? this.players.at : null,
        playerCount: serverRunning ? this.players.count : null, playerNames: serverRunning ? this.players.names : [],
      },
      stats: computeStats(all, now),
      playtest: readPlaytest(p.root),
    };
  }

  private log(lockPid: number | null, alive: boolean) {
    const sig = `${statSig(this.p.log)}:${lockPid}:${alive}`;
    if (this.logCache.sig !== sig) this.logCache = { sig, ...parseStatusLog(readText(this.p.log), { pid: lockPid, alive }) };
    return this.logCache;
  }

  /** Every known session, oldest first, with the live one (of runner `runnerPid`) merged in. */
  private sessions(log: { sig: string; sessions: SessionView[] }, live: LiveSession | undefined, runnerPid: number | undefined, now: Date): SessionView[] {
    const files = listDir(this.p.sessionsDir).filter((f) => /\.jsonl?$/.test(f));
    // The merge is redone only when sessions.jsonl, status.log or the session files change (not on every 2 s build).
    const sig = `${statSig(this.p.sessionsLog)}|${log.sig}|${files.join('/')}`;
    if (this.base.sig !== sig) {
      const merged = mergeSessions(readSessionRecords(this.p), log.sessions.map((s) => ({ ...s }))); // copies: the log parse is cached
      const present = new Set(files);
      for (const s of merged) if (s.source === 'record' && s.transcript && present.has(basename(s.transcript))) s.transcriptFile = basename(s.transcript);
      for (const [s, f] of matchFiles(merged.filter((s) => s.source === 'log'), files)) s.transcriptFile = f;
      this.base = { sig, sessions: merged, present };
    }
    const { present } = this.base;
    let sessions = this.base.sessions.map((s) => ({ ...s })); // copies: filled in below
    if (live) sessions = withLiveSession(sessions, live, now, runnerPid);
    for (const s of sessions) {
      if (s.outcome === 'running') s.durationMin = runningMin(s.startedAt, now);
      const f = s.transcriptFile;
      if (!f || !present.has(f)) continue;
      if (f.endsWith('.json')) fillFromResult(s, this.resultFile(f));
      else {
        const t = this.summary(f, s.outcome === 'running');
        if (t.scanned) fillFromResult(s, t.parser.result, t.parser.summary().tools);
      }
    }
    for (const f of this.summaries.keys()) if (!present.has(f)) this.summaries.delete(f);
    return sessions;
  }

  private resultFile(f: string): ResultInfo | undefined {
    const path = join(this.p.sessionsDir, f), sig = statSig(path);
    let c = this.results.get(f);
    if (!c || c.sig !== sig) { c = { sig, info: readResultFile(path) }; this.results.set(f, c); }
    return c.info ?? undefined;
  }

  private summary(f: string, running: boolean): TranscriptFile {
    let t = this.summaries.get(f);
    if (!t) { t = new TranscriptFile(join(this.p.sessionsDir, f), this.root, 0); this.summaries.set(f, t); }
    // A finished session's transcript that reached its result line no longer changes what the summary shows.
    if (t.scanned && t.parser.result && !running) return t;
    this.queue.add(t);
    if (!this.scanning) {
      this.scanning = true;
      void (async () => {
        try { for (const next of this.queue) { this.queue.delete(next); await next.update().catch(() => undefined); } } finally { this.scanning = false; }
      })();
    }
    return t;
  }

  private async git(): Promise<Snapshot['git']> {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }; // never take index.lock: the runner's session commits here
    const g = (...a: string[]) => run('git', a, this.root, 5000, env).then((r) => (r.ok ? r.out : ''));
    const [branch, log, counts, status] = await Promise.all([
      g('rev-parse', '--abbrev-ref', 'HEAD'), g('log', '-30', '--format=%h%x1f%cI%x1f%s'),
      g('rev-list', '--left-right', '--count', 'HEAD...@{upstream}'), g('status', '--porcelain=v1'),
    ]);
    const recent = log.split('\n').filter(Boolean).map((l) => { const [hash = '', at = '', subject = ''] = l.split('\x1f'); return { hash, at, subject }; });
    const [ahead = 0, behind = 0] = counts.trim().split(/\s+/).map(Number);
    return {
      branch: branch.trim(), head: recent[0]?.hash ?? '', headSubject: recent[0]?.subject ?? '',
      ahead: ahead || 0, behind: behind || 0,
      dirty: status.split('\n').filter(Boolean).slice(0, 200).map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3) })),
      recent,
    };
  }

  private async statusUpdatedAt(): Promise<string | null> {
    const r = await run('git', ['log', '-1', '--format=%cI', '--', 'docs/STATUS.md'], this.root, 5000, { ...process.env, GIT_OPTIONAL_LOCKS: '0' });
    return r.ok && r.out.trim() ? r.out.trim() : null;
  }

  private async roadmap(attempts: Record<string, number>): Promise<Snapshot['roadmap']> {
    const file = join(this.root, 'docs/ROADMAP.md'), sig = statSig(file);
    if (!this.rm || this.rm.sig !== sig) {
      const r = await run(process.execPath, [join(this.root, 'scripts/roadmap.mjs'), '--json'], this.root, 15_000);
      let json: RoadmapJson | null = null;
      try { json = JSON.parse(r.out) as RoadmapJson; } catch { /* old roadmap.mjs or a crash */ }
      const text = readText(file);
      const active = json?.active ?? text.match(/^Active milestone: (\S+)/m)?.[1] ?? null;
      this.rm = { sig, json, criteria: keyedCriteria(text, active) };
    }
    const { json, criteria } = this.rm;
    return {
      active: json?.active ?? criteria[0]?.view.milestone ?? null, gates: json?.gates ?? [],
      activeCriteria: criteria.map(({ key, view }) => ({ ...view, attempts: attempts[key] ?? 0 })),
      missionBudget: json?.missionBudget ?? null, problems: json ? json.problems : ['could not compute the roadmap (node scripts/roadmap.mjs --json failed)'],
    };
  }

  private refreshPlayers(running: boolean) {
    const pl = this.players;
    if (!running) { Object.assign(pl, { value: null, count: null, names: [], at: null }); return; }
    if (pl.busy || Date.now() - pl.lastTry < 60_000) return;
    pl.busy = true; pl.lastTry = Date.now();
    void run(join(this.root, 'node_modules/.bin/tsx'), ['scripts/rcon.ts', 'list'], this.root, 8000)
      .then((r) => { if (r.ok) Object.assign(pl, playersView(r.out), { at: new Date().toISOString() }); })
      .finally(() => { pl.busy = false; });
  }
}

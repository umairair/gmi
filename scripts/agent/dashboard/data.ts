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
  DEFAULT_CONFIG, EFFORTS, MODELS, effectiveConfig, flagsSet, pidAlive, readConfigOverrides, readSessionRecords, readState, readSteerViews, runnerPaths,
  type LiveSession, type RunnerPaths, type SessionRecord,
} from '../runner-control.ts';
import { emptyCriteriaState, parseCriteria, parseFounderItems, type CriteriaState } from '../runner-lib.ts';
import { TranscriptFile, cut, readResultFile, type ResultInfo } from './transcript.ts';

const MIN = 60_000;
const MATCH_MS = 2 * MIN; // log times have minute precision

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

/** The last `n` lines of a file, reading at most its last `maxBytes`. */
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

/** Written when the dashboard starts a runner: the spawned process (the tsx wrapper of runner.ts). */
export const dashboardStartFile = (p: RunnerPaths) => join(p.dir, 'dashboard-start.json');

export const configView = (p: RunnerPaths): ConfigView =>
  ({ effective: effectiveConfig(p), overrides: readConfigOverrides(p), defaults: DEFAULT_CONFIG, models: [...MODELS], efforts: [...EFFORTS] });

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
export function parseStatusLog(text: string, live: { pid: number | null; alive: boolean } = { pid: null, alive: false }): { sessions: SessionView[]; alerts: AlertView[] } {
  const sessions: SessionView[] = [], alerts: AlertView[] = [];
  let runPid: number | undefined, model: string | undefined, effort: string | undefined;
  let open: SessionView | null = null;
  const close = (outcome: SessionView['outcome'], at: string, extra: Partial<SessionView> = {}) => {
    if (!open) return;
    Object.assign(open, { outcome, endedAt: at, durationMin: minutesBetween(open.startedAt, at), ...extra });
    open = null;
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
    } else if ((x = msg.match(/^session (\d+) end: (.*)$/))) {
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
  return { sessions, alerts };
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

/** Records first; log-reconstructed sessions only where no record covers them (nearest start within 2 min). Oldest first. */
export function mergeSessions(records: SessionRecord[], logSessions: SessionView[]): SessionView[] {
  const out: SessionView[] = records.map((r) => ({ ...r, summary: r.summary ?? '', source: 'record' as const }));
  const taken = new Set<SessionRecord>();
  for (const s of logSessions) {
    const t = Date.parse(s.startedAt);
    const cover = records
      .filter((r) => !taken.has(r) && Math.abs(Date.parse(r.startedAt) - t) <= MATCH_MS && (r.n === s.n || s.n === undefined))
      .sort((a, b) => Math.abs(Date.parse(a.startedAt) - t) - Math.abs(Date.parse(b.startedAt) - t))[0];
    if (cover) taken.add(cover);
    else out.push(s);
  }
  return out.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** The running session as state.json describes it, merged into its log entry or added (unless its record is already written). */
export function withLiveSession(sessions: SessionView[], live: LiveSession, now: Date): SessionView[] {
  if (sessions.some((x) => x.id === live.id && x.source === 'record')) return sessions;
  const t = Date.parse(live.startedAt);
  const view: Partial<SessionView> = {
    id: live.id, n: live.n, kind: live.kind, startedAt: live.startedAt, model: live.model, effort: live.effort, headBefore: live.head,
    transcript: live.transcript, transcriptFile: basename(live.transcript), turns: live.turns, outcome: 'running',
    durationMin: round((now.getTime() - t) / MIN, 1), usage: { output: live.outputTokens },
  };
  const s = sessions.find((x) => x.outcome === 'running' || (x.source === 'log' && x.n === live.n && Math.abs(Date.parse(x.startedAt) - t) <= MATCH_MS && x.outcome === 'unknown'));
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

type Bucket = { sessions: number; commits: number; costUsd: number; minutes: number };
const DONE = (s: SessionView) => !['running', 'unknown', 'usage-limit'].includes(s.outcome);

export function computeStats(sessions: SessionView[], now: Date): Snapshot['stats'] {
  const empty = (): Bucket => ({ sessions: 0, commits: 0, costUsd: 0, minutes: 0 });
  const add = (b: Bucket, s: SessionView) => { b.sessions++; b.commits += s.commits ?? 0; b.costUsd += s.costUsd ?? 0; b.minutes += s.durationMin ?? 0; };
  const fix = (b: Bucket) => ({ ...b, costUsd: round(b.costUsd), minutes: Math.round(b.minutes) });
  const okRate = (ss: SessionView[]) => { const d = ss.filter(DONE); return d.length ? round(d.filter((s) => s.outcome === 'ok').length / d.length, 3) : null; };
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
  return {
    today: fix(td), week: { ...fix(wk), okRate: okRate(weekSessions) },
    perDay: days.map((day) => ({ day, ...fix(per.get(day)!) })),
    all: { ...fix(all), okRate: okRate(sessions) }, outcomes,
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

// ---- the snapshot ------------------------------------------------------------------------------

export class DataSource {
  readonly p: RunnerPaths;
  private last: { at: number; snap: Snapshot } | null = null;
  private building: Promise<Snapshot> | null = null;
  private logCache = { sig: '', sessions: [] as SessionView[], alerts: [] as AlertView[] };
  private results = new Map<string, { sig: string; info: ResultInfo | null }>();
  private summaries = new Map<string, TranscriptFile>(); // tool counts of .jsonl transcripts, scanned in the background
  private queue = new Set<TranscriptFile>();
  private scanning = false;
  private rm: { sig: string; json: RoadmapJson | null; criteria: { key: string; view: CriterionView }[] } | null = null;
  private players = { value: null as string | null, at: null as string | null, lastTry: 0, busy: false };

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

  /** Resolves when every queued transcript scan is done (tests and first loads). */
  async scansIdle(timeoutMs = 10_000) {
    const t0 = Date.now();
    while ((this.scanning || this.queue.size) && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 25));
  }

  private async build(): Promise<Snapshot> {
    const { p, root } = this, now = new Date();
    const lockPid = readLockPid(p), alive = lockPid !== null && pidAlive(lockPid);
    const state = readState(p);
    const cfg = effectiveConfig(p);
    const crit = readCriteria(p);
    const statusText = readText(join(root, 'docs/STATUS.md'));
    const [git, roadmap, statusUpdated] = await Promise.all([this.git(), this.roadmap(crit.attempts), this.statusUpdatedAt()]);

    const log = this.log(lockPid, alive);
    const sessions = this.sessions(log.sessions, alive, state?.phase === 'session' ? state.session : undefined, now);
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
      },
      config: configView(p),
      sessions,
      alerts: log.alerts.slice(-100),
      log: tailLines(p.log, 300, 256 << 10),
      founder: parseFounderItems(statusText).map((i) => ({ kind: i.kind as FounderItemView['kind'], text: i.text })),
      steer: readSteerViews(p),
      criteria: {
        ...crit, threshold: cfg.stuckThreshold, reviewEvery: cfg.reviewEvery,
        stuck: Object.entries(crit.attempts).filter(([, n]) => n >= cfg.stuckThreshold).sort((a, b) => b[1] - a[1]).map(([key, attempts]) => ({ key, attempts })),
      },
      roadmap,
      status: { sizeKb: round(Buffer.byteLength(statusText) / 1024, 1), updatedAt: statusUpdated, ...parseStatusDoc(statusText) },
      git,
      server: { running: serverRunning, pid: serverPid, players: serverRunning ? this.players.value : null, playersAt: serverRunning ? this.players.at : null },
      stats: computeStats(sessions, now),
    };
  }

  private log(lockPid: number | null, alive: boolean) {
    const sig = `${statSig(this.p.log)}:${lockPid}:${alive}`;
    if (this.logCache.sig !== sig) this.logCache = { sig, ...parseStatusLog(readText(this.p.log), { pid: lockPid, alive }) };
    return this.logCache;
  }

  private sessions(fromLog: SessionView[], alive: boolean, live: LiveSession | undefined, now: Date): SessionView[] {
    const files = listDir(this.p.sessionsDir).filter((f) => /\.jsonl?$/.test(f));
    let sessions = mergeSessions(readSessionRecords(this.p), fromLog.map((s) => ({ ...s }))); // copies: the log parse is cached
    const present = new Set(files);
    for (const s of sessions) if (s.source === 'record' && s.transcript && present.has(basename(s.transcript))) s.transcriptFile = basename(s.transcript);
    for (const [s, f] of matchFiles(sessions.filter((s) => s.source === 'log'), files)) s.transcriptFile = f;
    if (live && alive) sessions = withLiveSession(sessions, live, now);
    for (const s of sessions) {
      if (s.outcome === 'running') s.durationMin = round((now.getTime() - Date.parse(s.startedAt)) / MIN, 1);
      const f = s.transcriptFile;
      if (!f || !present.has(f)) continue;
      if (f.endsWith('.json')) fillFromResult(s, this.resultFile(f));
      else {
        const t = this.summary(f);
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

  private summary(f: string): TranscriptFile {
    let t = this.summaries.get(f);
    if (!t) { t = new TranscriptFile(join(this.p.sessionsDir, f), this.root, 0); this.summaries.set(f, t); }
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
    if (!running) { pl.value = null; pl.at = null; return; }
    if (pl.busy || Date.now() - pl.lastTry < 60_000) return;
    pl.busy = true; pl.lastTry = Date.now();
    void run(join(this.root, 'node_modules/.bin/tsx'), ['scripts/rcon.ts', 'list'], this.root, 8000)
      .then((r) => { if (r.ok) { pl.value = r.out.split('\n')[1]?.trim() || null; pl.at = new Date().toISOString(); } })
      .finally(() => { pl.busy = false; });
  }
}

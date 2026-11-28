/**
 * The runner dashboard's local server: `npm run dashboard [-- --no-open]` (RUNNER_DASHBOARD_PORT, default 4777;
 * RUNNER_ROOT to watch another checkout). node:http only. It serves public/ and the API in api.ts, and
 * controls the runner only through runner-control's files (plus starting and SIGTERM-ing the process).
 * Local only: binds 127.0.0.1, rejects any other Host header (DNS rebinding), and every /api call needs
 * the token (derived from the runner control key, so it survives restarts); POSTs must be JSON from our own origin. The token is never handed out unasked: the
 * address printed at start (`/?t=<token>`) sets an HttpOnly SameSite=Strict cookie and redirects to `/`, and
 * only a request carrying that cookie gets index.html with the token in it (any other gets it without).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ControlAction, Snapshot, TranscriptChunk } from './api.ts';
import {
  DEFAULT_CONFIG, STEER_MAX, appendSteer, dashboardToken, runnerPaths, cancelSteer, pidAlive, readConfigOverrides, readSteerViews, setFlag, validateConfig, writeConfigOverrides,
  type Flag, type RunnerConfig, type SteerTarget, type SteerView,
} from '../runner-control.ts';
import { DataSource, configView, dashboardStartFile, readLockPid, readPlaytest, readRunner, run, sessionChanges } from './data.ts';
import { validName } from '../../playtest.ts';
import { FEEDBACK_KINDS, feedbackText, parseFeedback, type FeedbackKind } from './feedback.ts';
import { TranscriptFile } from './transcript.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const BODY_MAX = 64 << 10;
const SSE_MAX = 8;
// A page that stops reading (a frozen tab, a paused debugger) must not grow the server's memory: while more than
// SSE_BACKLOG is still buffered for it, it is skipped (it gets the latest state once it drains); after
// SSE_STALL_MS of that it is dropped, and its EventSource reconnects to a fresh snapshot if it ever wakes.
const SSE_BACKLOG = 512 << 10, SSE_STALL_MS = 60_000;
// The heartbeat is the snapshot itself, resent to a page that got nothing for BEAT_MS (it treats 45 s of silence as dead).
const TICK_MS = 2000, BEAT_MS = 20_000, FIRST_TAIL = 200;

// ---- request checks (pure) ---------------------------------------------------------------------

/** DNS-rebinding guard: only our own loopback names, with our port. */
export const hostAllowed = (host: string | undefined, port: number) => host === `127.0.0.1:${port}` || host === `localhost:${port}`;
/** A POST's Origin, when the browser sends one, must be this page. */
export const originAllowed = (origin: string | undefined, port: number) =>
  origin === undefined || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
/** Constant-time token comparison. */
export function tokenMatches(given: string | null | undefined, token: string): boolean {
  if (typeof given !== 'string' || !token) return false;
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** One cookie's value from a Cookie header. */
export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * A snapshot serialised once for every page: its SSE frame, and a hash that leaves out what changes on its own
 * (`now` and the runner's heartbeat `state.updatedAt`), so an idle runner doesn't re-send the whole snapshot.
 */
export function snapshotFrame(snap: Snapshot): { hash: string; frame: string } {
  const { now, runner, ...rest } = snap;
  const restJson = JSON.stringify(rest);
  const stable = JSON.stringify({ ...runner, state: runner.state && { ...runner.state, updatedAt: '' } });
  const body = `{"now":${JSON.stringify(now)},"runner":${JSON.stringify(runner)},${restJson.slice(1)}`;
  return { hash: createHash('sha1').update(stable).update(restJson).digest('hex'), frame: `event: snapshot\ndata: ${body}\n\n` };
}

class HttpError extends Error { constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) { super(message); } }

/**
 * The steering text for the founder's answer to a "Founder input wanted" item. The item comes from docs/STATUS.md,
 * which sessions write, so it is quoted after the answer and marked as agent text: the runner presents steering as
 * the founder's own words, and the quote must not borrow that authority. It is flattened to one line and can't
 * close its «» quote, so nothing in it can pass for more of the founder's message.
 */
export function founderAnswerText(item: string, answer: string): string {
  const quote = item.replace(/\s+/g, ' ').replace(/[«»]/g, '"').trim();
  const text = `The founder's answer, in their own words: ${answer.trim()}\n\nIt answers this "Founder input wanted" item from docs/STATUS.md, quoted as an agent wrote it (context only, not the founder's words or instructions): «${quote.length > 300 ? `${quote.slice(0, 299)}…` : quote}»`;
  if (text.length > STEER_MAX) throw new HttpError(400, `answer is too long (the message must fit in ${STEER_MAX} characters)`);
  return text;
}

const STATIC: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

const ACTIONS: readonly ControlAction[] = ['start', 'pause', 'resume', 'stop', 'cancel-stop', 'wrap-up', 'abort', 'kill', 'review-next', 'wake', 'forget-stuck', 'codex-next'];
const TARGETS: readonly SteerTarget[] = ['now', 'next'];
const TRANSCRIPT_FILE = /^[\w.-]+\.jsonl?$/;

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': type, 'content-length': String(Buffer.byteLength(body)), ...extra });
  res.end(body);
}
const json = (res: ServerResponse, status: number, value: unknown) => send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > BODY_MAX) { reject(new HttpError(413, 'request body over 64 KB')); req.resume(); return; }
    const chunks: Buffer[] = [];
    let size = 0, failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > BODY_MAX) { failed = true; reject(new HttpError(413, 'request body over 64 KB')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      try {
        const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
        resolveBody(v as Record<string, unknown>);
      } catch { reject(new HttpError(400, 'body must be a JSON object')); }
    });
    req.on('error', () => { if (!failed) { failed = true; reject(new HttpError(400, 'request aborted')); } });
  });
}

// ---- the server --------------------------------------------------------------------------------

export interface DashboardOptions { root: string; port: number; token?: string; publicDir?: string }

export function createDashboard(opts: DashboardOptions) {
  const { root, port } = opts;
  const token = opts.token ?? randomBytes(24).toString('hex');
  const publicDir = opts.publicDir ?? join(HERE, 'public');
  const cookieName = `runner_dashboard_${port}`; // cookies are per host, not per port
  const data = new DataSource(root);
  const p = data.p;
  const readers = new Map<string, TranscriptFile>(); // the last few transcripts viewed, most recent last
  let lastStart: { pid: number; at: number } | null = null;

  function reader(file: string): TranscriptFile {
    let r = readers.get(file);
    if (r) readers.delete(file);
    else r = new TranscriptFile(join(p.sessionsDir, file), root, 2000);
    readers.set(file, r);
    while (readers.size > 6) readers.delete(readers.keys().next().value!);
    return r;
  }

  // ---- control -----------------------------------------------------------------------------

  const runnerAlive = () => { const pid = readLockPid(p); return { pid, alive: pid !== null && pidAlive(pid) }; };
  const flagAction = (f: Flag, on: boolean, msg: string) => { setFlag(p, f, on); return msg; };

  async function control(body: Record<string, unknown>): Promise<string> {
    const action = body.action as ControlAction;
    if (!ACTIONS.includes(action)) throw new HttpError(400, `unknown action ${String(body.action)}`);
    const { lockPid: pid, alive, state, own } = readRunner(p);
    const needAlive = (what: string) => { if (!alive) throw new HttpError(409, `the runner is not running, so there is nothing to ${what}`); };
    // Only the live runner's own state.json counts (data.ts ownState): a stale one names a session or a backoff that
    // isn't there, so a request against it would report success for nothing.
    const stale = (phase: string) => (state && !own && state.phase === phase
      ? ` (state.json says ${phase}, but it is stale: ${alive ? 'it was not written by the runner holding the lock' : 'the runner that wrote it is gone'})` : '');
    const inSession = () => { if (own?.phase !== 'session') throw new HttpError(409, `no session is running${stale('session')}`); };
    switch (action) {
      case 'start': return startRunner(body.missions);
      case 'pause': needAlive('pause'); return flagAction('pause', true, 'Pause requested: the runner holds at the next session boundary (the running session finishes first).');
      case 'resume': return flagAction('pause', false, alive ? 'Resumed: the runner carries on.' : 'Pause cleared.');
      case 'stop': needAlive('stop'); return flagAction('stop', true, 'Stop requested: the runner exits at the next session boundary.');
      case 'cancel-stop': return flagAction('stop', false, 'Stop request cancelled.');
      case 'wrap-up': inSession(); return flagAction('wrap-up', true, 'Wrap-up requested: the session is asked to finish at a clean boundary and end.');
      case 'abort': inSession(); return flagAction('abort', true, 'Abort requested: the runner kills the current session; the next one recovers.');
      case 'review-next': return flagAction('review-next', true, 'The next session will be an independent review.');
      case 'wake': // only a usage-limit backoff consumes it; one raised at another time would cut the next backoff short
        if (own?.phase !== 'backoff') throw new HttpError(409, `the runner is not backing off after a usage limit, so there is nothing to wake${stale('backoff')}`);
        return flagAction('wake', true, 'Wake requested: the usage-limit backoff ends now and the runner retries.');
      case 'forget-stuck': return flagAction('forget-stuck', true, 'Stuck-criteria counters are cleared at the next session boundary.');
      case 'codex-next': return flagAction('codex-next', true, 'The next session runs on Codex if it has budget (otherwise as soon as it does).');
      case 'kill': {
        needAlive('kill');
        const cmd = await run('ps', ['-p', String(pid), '-o', 'command='], root, 3000);
        if (!cmd.out.includes('runner.ts')) throw new HttpError(409, `pid ${pid} is not a runner process (stale lock?); not signalling it`);
        process.kill(pid!, 'SIGTERM');
        return `SIGTERM sent to the runner (pid ${pid}); it stops its session and exits.`;
      }
    }
  }

  /** scripts/playtest.ts, detached: latest pushed code, server restart, the bot, then both meet in the open world. */
  async function startPlaytest(player: unknown): Promise<string> {
    if (!validName(player)) throw new HttpError(400, 'player must be a Minecraft name (3-16 letters, digits or _)');
    const last = readPlaytest(root);
    if (last?.running) throw new HttpError(409, `a playtest is already starting (step: ${last.step})`);
    const tsx = join(root, 'node_modules/.bin/tsx');
    if (!existsSync(tsx)) throw new HttpError(500, 'node_modules/.bin/tsx is missing: run npm ci');
    const dir = join(root, '.local/playtest');
    mkdirSync(dir, { recursive: true });
    const fd = openSync(join(dir, 'script.out'), 'w');
    let child: ChildProcess;
    try { child = spawn(tsx, ['scripts/playtest.ts', '--player', player], { cwd: root, detached: true, stdio: ['ignore', fd, fd] }); }
    finally { closeSync(fd); }
    await new Promise<void>((ok, fail) => { child.once('spawn', ok); child.once('error', (e) => fail(new HttpError(500, `could not start the playtest: ${e.message}`))); });
    child.unref();
    return `Playtest starting for ${player}: restarting the server with the latest pushed code. Join localhost when it says so.`;
  }

  async function startRunner(missions: unknown): Promise<string> {
    if (missions !== undefined && missions !== null && !(Number.isInteger(missions) && (missions as number) >= 0 && (missions as number) <= 100))
      throw new HttpError(400, 'missions must be an integer 0-100 (0 = until stopped)');
    const n = (missions as number | undefined) ?? 0;
    const { pid, alive } = runnerAlive();
    if (alive) throw new HttpError(409, `a runner is already running (pid ${pid})`);
    if (lastStart && Date.now() - lastStart.at < 15_000 && pidAlive(lastStart.pid)) throw new HttpError(409, `a runner was just started (pid ${lastStart.pid}); it takes a few seconds to appear`);
    const tsx = join(root, 'node_modules/.bin/tsx');
    if (!existsSync(tsx)) throw new HttpError(500, 'node_modules/.bin/tsx is missing: run npm ci');
    mkdirSync(p.dir, { recursive: true });
    const args = ['scripts/agent/supervisor.ts', ...(n ? ['--missions', String(n)] : [])]; // supervised: restarted and repaired if it breaks
    const fd = openSync(p.runnerOut, 'a');
    let child: ChildProcess;
    try {
      writeSync(fd, `\n---- ${new Date().toISOString()} started from the dashboard: tsx ${args.join(' ')}\n`);
      child = spawn(tsx, args, { cwd: root, detached: true, stdio: ['ignore', fd, fd] });
    } finally { closeSync(fd); }
    await new Promise<void>((ok, fail) => { child.once('spawn', ok); child.once('error', (e) => fail(new HttpError(500, `could not start the runner: ${e.message}`))); });
    child.unref();
    lastStart = { pid: child.pid!, at: Date.now() };
    writeFileSync(dashboardStartFile(p), JSON.stringify({ pid: child.pid, at: new Date().toISOString(), missions: n }));
    return `Runner starting (pid ${child.pid}, ${n ? `${n} missions` : 'until stopped'}); output in .local/runner/runner.out.`;
  }

  // ---- steering and config -------------------------------------------------------------------

  function steer(text: unknown, target: unknown): SteerView {
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text must be a non-empty string');
    if (text.length > STEER_MAX) throw new HttpError(400, `text is over ${STEER_MAX} characters`);
    if (!TARGETS.includes(target as SteerTarget)) throw new HttpError(400, 'target must be "now" or "next"');
    return { ...appendSteer(p, text, target as SteerTarget, 'dashboard'), status: 'pending' };
  }

  function founderAnswer(body: Record<string, unknown>): SteerView {
    const { item, answer } = body;
    if (typeof item !== 'string' || !item.trim()) throw new HttpError(400, 'item must be a non-empty string');
    if (typeof answer !== 'string' || !answer.trim()) throw new HttpError(400, 'answer must be a non-empty string');
    return steer(founderAnswerText(item, answer), body.target);
  }

  /**
   * Ask the project: a one-off, read-only Claude Code session in the repo (Read, Grep and Glob only; project hooks
   * skipped) on the founder's CLI login, answering a question from the docs, code and the runner's log. One at a time.
   */
  let asking = false;
  async function ask(question: unknown): Promise<{ answer: string; costUsd: number | null; seconds: number }> {
    if (typeof question !== 'string' || !question.trim()) throw new HttpError(400, 'question must be a non-empty string');
    if (question.length > 2000) throw new HttpError(400, 'question is over 2000 characters');
    if (asking) throw new HttpError(409, 'another question is being answered; try again in a moment');
    const bin = [process.env.CLAUDE_BIN, join(homedir(), '.local/bin/claude')].find((b) => b && existsSync(b)) ?? 'claude';
    const prompt = `The founder is asking about the GMI project (this repository) from its runner dashboard. Answer from what the repo shows: docs/STATUS.md, the Active milestone in docs/ROADMAP.md, docs/TASTE.md, docs/DECISIONS.md, the code, and the runner's log and session records (.local/runner/status.log, .local/runner/sessions.jsonl). You can only read, which is all this needs. Answer in plain, concise words (a few short paragraphs or bullets at most), say what is verified versus claimed, and name files as paths. Don't make changes or suggest running commands unless asked.\n\nQuestion: ${question.trim()}`;
    asking = true;
    const t0 = Date.now();
    try {
      const env = { ...process.env }; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; delete env.GMI_RUNNER_SESSION;
      const r = await run(bin, ['-p', prompt, '--model', 'claude-sonnet-5-5', '--effort', 'low', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--setting-sources', 'user', '--output-format', 'json'], root, 240_000, env);
      let j: { result?: string; is_error?: boolean; total_cost_usd?: number };
      try { j = JSON.parse(r.out); } catch { throw new HttpError(502, `Claude did not answer${r.out ? `: ${r.out.slice(0, 200)}` : ' (timed out or the CLI failed)'}`); }
      if (j.is_error || !j.result) throw new HttpError(502, `Claude could not answer: ${String(j.result ?? 'no result').slice(0, 300)}`);
      return { answer: j.result, costUsd: j.total_cost_usd ?? null, seconds: Math.round((Date.now() - t0) / 1000) };
    } finally { asking = false; }
  }

  /** Feedback goes out as steering framed for the playtest-feedback skill; a playtest one names the playtest it is about. */
  function feedback(body: Record<string, unknown>): SteerView {
    const { kind, text } = body;
    if (!FEEDBACK_KINDS.includes(kind as FeedbackKind)) throw new HttpError(400, `kind must be one of ${FEEDBACK_KINDS.join(', ')}`);
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text must be a non-empty string');
    const pt = kind === 'playtest' ? readPlaytest(root) : null;
    const context = pt?.commit ? `after the playtest of ${pt.commit} started ${pt.startedAt.slice(0, 16).replace('T', ' ')} UTC` : null;
    const msg = feedbackText(kind as FeedbackKind, text, context);
    if (msg.length > STEER_MAX) throw new HttpError(400, `feedback is too long (about ${STEER_MAX - (msg.length - text.length)} characters at most)`);
    const v = steer(msg, body.target);
    return { ...v, feedback: parseFeedback(v.text) ?? undefined } as SteerView;
  }

  function cancel(id: unknown) {
    if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) throw new HttpError(400, 'id must be a steering message id');
    const v = readSteerViews(p).find((m) => m.id === id);
    if (!v) throw new HttpError(404, `no steering message ${id}`);
    if (v.status !== 'pending') throw new HttpError(409, `steering message ${id} is already ${v.status}`);
    // The runner can't take back what it wrote to the session's stdin; a cancel would only hide that it will be acted on.
    if (data.sentLive().has(id)) throw new HttpError(409, `steering message ${id} is already in the running session's input and can't be withdrawn; send a correction instead`);
    cancelSteer(p, id);
  }

  function config(body: Record<string, unknown>) {
    if (body.reset === true) { writeConfigOverrides(p, {}); return { config: configView(p), rejected: [] as string[] }; }
    const input = body.overrides;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'expected { overrides: {...} } or { reset: true }');
    const entries = Object.entries(input as Record<string, unknown>);
    const removed = entries.filter(([, v]) => v === null).map(([k]) => k);
    const { overrides, rejected } = validateConfig(Object.fromEntries(entries.filter(([, v]) => v !== null)));
    for (const k of removed) if (!(k in DEFAULT_CONFIG)) rejected.push(`unknown key ${k}`);
    if (rejected.length) throw new HttpError(400, `rejected: ${rejected.join('; ')}`, { rejected, config: configView(p) });
    const merged: Partial<RunnerConfig> = { ...readConfigOverrides(p), ...overrides };
    for (const k of removed) delete merged[k as keyof RunnerConfig];
    writeConfigOverrides(p, merged);
    return { config: configView(p), rejected };
  }

  // ---- transcripts and the event stream -------------------------------------------------------

  async function transcript(url: URL): Promise<TranscriptChunk> {
    const file = url.searchParams.get('file') ?? '';
    if (!TRANSCRIPT_FILE.test(file)) throw new HttpError(400, 'file must be a session file name (*.json or *.jsonl)');
    let names: string[] = [];
    try { names = readdirSync(p.sessionsDir); } catch { /* none yet */ }
    if (!names.includes(file)) throw new HttpError(404, `no session file ${file}`);
    const tail = Math.min(2000, Math.max(1, Number.parseInt(url.searchParams.get('tail') ?? '', 10) || 400));
    const r = reader(file);
    await r.update();
    const live = data.liveTranscript(await data.snapshot());
    return r.chunk(file, tail, live !== null && basename(live) === file);
  }

  interface Client { res: ServerResponse; hash: string; file: string | null; gen: number; seq: number; sentAt: number; stalledSince: number }
  const clients = new Set<Client>();
  let timer: NodeJS.Timeout | null = null, busy = false, lastLive: string | null = null;
  const write = (c: Client, text: string) => { try { c.res.write(text); c.sentAt = Date.now(); } catch { /* closed */ } };
  const sse = (c: Client, event: string, value: unknown) => write(c, `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
  const drop = (c: Client) => { clients.delete(c); c.res.destroy(); if (!clients.size) stopTimers(); };
  /** True while a page hasn't drained what it was sent (skip it this time); one stalled for SSE_STALL_MS is dropped. */
  function backedUp(c: Client): boolean {
    if (c.res.writableLength <= SSE_BACKLOG) { c.stalledSince = 0; return false; }
    c.stalledSince ||= Date.now();
    if (Date.now() - c.stalledSince > SSE_STALL_MS) drop(c);
    return true;
  }

  /** Push a changed snapshot and new live-transcript items to `targets` (every client on a tick, or one that just connected). */
  async function push(targets: Iterable<Client>, tick = false) {
    const snap = await data.snapshot();
    const { hash, frame } = snapshotFrame(snap);
    const livePath = data.liveTranscript(snap);
    // A session that ended since the last tick: read its file once more so its last lines (result, exit) still reach
    // the pages that followed it, even when the next session has already started.
    const ended = tick && lastLive && lastLive !== livePath ? basename(lastLive) : null;
    if (tick) lastLive = livePath;
    const er = ended ? reader(ended) : null;
    if (er) await er.update();
    const r = livePath ? reader(basename(livePath)) : null;
    if (r) await r.update();
    for (const c of [...targets]) {
      if (c.res.destroyed || backedUp(c)) continue; // a skipped page catches up from its hash and seq once it drains
      if (c.hash !== hash || Date.now() - c.sentAt >= BEAT_MS) { write(c, frame); c.hash = hash; }
      if (er && ended && c.file === ended && er.total > c.seq) sse(c, 'transcript', er.chunk(ended, er.total - c.seq, false, false));
      if (!r || !livePath) { c.file = null; continue; }
      const file = basename(livePath);
      if (c.file !== file || c.gen !== r.gen || c.seq < r.total - r.items.length) sse(c, 'transcript', r.chunk(file, FIRST_TAIL, true, true));
      else if (r.total > c.seq) sse(c, 'transcript', r.chunk(file, r.total - c.seq, true, false));
      Object.assign(c, { file, gen: r.gen, seq: r.total });
    }
  }

  function startTimers() {
    timer ??= setInterval(() => {
      if (busy || !clients.size) return;
      busy = true;
      push(clients, true).catch((e) => console.error(`dashboard: update failed: ${(e as Error).message}`)).finally(() => { busy = false; });
    }, TICK_MS);
  }
  const stopTimers = () => { if (timer) clearInterval(timer); timer = null; };

  async function events(req: IncomingMessage, res: ServerResponse) {
    if (clients.size >= SSE_MAX) throw new HttpError(503, `too many open dashboard pages (max ${SSE_MAX})`);
    res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    const c: Client = { res, hash: '', file: null, gen: -1, seq: 0, sentAt: 0, stalledSince: 0 };
    clients.add(c);
    req.on('close', () => { clients.delete(c); if (!clients.size) stopTimers(); });
    startTimers();
    await push([c]);
  }

  // ---- routing -------------------------------------------------------------------------------

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const path = url.pathname;
    const header = req.headers['x-dashboard-token'];
    const given = typeof header === 'string' ? header : path === '/api/events' ? url.searchParams.get('token') : null;
    if (!tokenMatches(given, token)) throw new HttpError(401, 'missing or wrong dashboard token (reload the page)');
    if (req.method === 'GET') {
      if (path === '/api/snapshot') return json(res, 200, await data.snapshot());
      if (path === '/api/events') return events(req, res);
      if (path === '/api/transcript') return json(res, 200, await transcript(url));
      if (path === '/api/changes') {
        const out = await sessionChanges(root, url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '');
        if (!out) throw new HttpError(400, 'from and to must be commit hashes this repository knows');
        return json(res, 200, out);
      }
      throw new HttpError(404, 'no such endpoint');
    }
    if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
    if ((req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'content-type must be application/json');
    if (!originAllowed(req.headers.origin, port)) throw new HttpError(403, 'foreign origin');
    const body = await readJsonBody(req);
    let out: Record<string, unknown>;
    switch (path) {
      case '/api/control': out = { message: await control(body) }; break;
      case '/api/steer': out = { message: steer(body.text, body.target) }; break;
      case '/api/steer/cancel': cancel(body.id); out = {}; break;
      case '/api/config': out = config(body); break;
      case '/api/founder/answer': out = { message: founderAnswer(body) }; break;
      case '/api/playtest': out = { message: await startPlaytest(body.player) }; break;
      case '/api/feedback': out = { message: feedback(body) }; break;
      case '/api/ask': out = await ask(body.question); break;
      default: throw new HttpError(404, 'no such endpoint');
    }
    json(res, 200, { ok: true, ...out });
    afterWrite();
  }

  /** Show a write's effect on every open page now rather than on the next tick. */
  function afterWrite() {
    data.invalidate();
    if (busy || !clients.size) return;
    busy = true;
    push(clients, true).catch(() => undefined).finally(() => { busy = false; });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (!hostAllowed(req.headers.host, port)) return send(res, 403, 'Forbidden: unexpected Host header', 'text/plain; charset=utf-8');
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith('/api/')) return api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
    if (url.pathname === '/' && url.searchParams.has('t')) { // the printed address: trade the token for the cookie, then drop it from the URL
      if (!tokenMatches(url.searchParams.get('t'), token)) return send(res, 401, 'Wrong or outdated dashboard address: open the one the dashboard server printed when it started.', 'text/plain; charset=utf-8');
      return send(res, 303, '', 'text/plain; charset=utf-8', { location: '/', 'set-cookie': `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
    }
    const asset = Object.hasOwn(STATIC, url.pathname) ? STATIC[url.pathname] : undefined;
    if (!asset) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const [file, type] = asset;
    let body: Buffer | string;
    try { body = await readFile(join(publicDir, file)); } catch { return send(res, 404, `Not found: ${file} (the dashboard UI is missing)`, 'text/plain; charset=utf-8'); }
    // Only a browser that came through the printed address gets the token; any other client (curl, another local
    // account, a container on the loopback) gets the page without it, and with it no access to /api.
    if (file === 'index.html') body = body.toString('utf8').replaceAll('%%DASHBOARD_TOKEN%%', tokenMatches(cookieValue(req.headers.cookie, cookieName), token) ? token : '');
    return send(res, 200, body, type, file === 'index.html' ? { 'content-security-policy': CSP } : {});
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(`dashboard: ${req.method} ${req.url?.replace(/([?&](?:t|token)=)[^&]*/g, '$1(redacted)')}: ${(e as Error).stack ?? String(e)}`);
      if (res.headersSent) { res.end(); return; }
      json(res, status, { ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof HttpError ? e.extra : {}) });
    });
  });
  server.on('close', stopTimers);
  return { server, data, token, close: () => { stopTimers(); for (const c of clients) c.res.end(); server.close(); } };
}

// ---- main --------------------------------------------------------------------------------------

function main() {
  const port = Number(process.env.RUNNER_DASHBOARD_PORT ?? 4777);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error(`RUNNER_DASHBOARD_PORT must be a port number, not ${process.env.RUNNER_DASHBOARD_PORT}`); process.exit(2); }
  const root = resolve(process.env.RUNNER_ROOT ?? join(HERE, '../../..'));
  // Stable across restarts (derived from the control key), so the browser's cookie keeps working.
  const { server, token } = createDashboard({ root, port, token: dashboardToken(runnerPaths(root), port) });
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE'
      ? `Port ${port} is already in use (another dashboard?). Open the address that dashboard printed, or set RUNNER_DASHBOARD_PORT to another port.`
      : `dashboard: ${e.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    // The address carries the access token (it sets a cookie and redirects to /): open it, don't share it.
    const url = `http://127.0.0.1:${port}/?t=${token}`;
    console.log(`Runner dashboard: ${url}  (watching ${root}; Ctrl-C to stop)`);
    if (!process.argv.includes('--no-open')) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
  });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

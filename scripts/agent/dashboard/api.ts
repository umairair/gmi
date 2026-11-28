/**
 * The dashboard's HTTP contract (server.ts implements it; public/app.js consumes it).
 * Local only: the server binds 127.0.0.1, checks the Host header, and every /api call carries the
 * per-start token: header `x-dashboard-token` for fetch, `?token=` for the EventSource stream. The page
 * gets it in `<meta name="dashboard-token">` only when the request carries the cookie that the address
 * printed at start (`/?t=<token>`) sets; to any other client the meta tag is empty.
 *
 *   GET  /?t=<token>                303 to / with an HttpOnly SameSite=Strict cookie (401 for a wrong token)
 *   GET  /                          index.html (token injected for that cookie); /app.js, /styles.css, /favicon.svg
 *   GET  /api/snapshot              Snapshot (below)
 *   GET  /api/events?token=         SSE: `snapshot` (a full Snapshot, on change, at most every 2 s, and resent
 *                                   as a heartbeat after 20 s without any event) and `transcript` (TranscriptChunk:
 *                                   new items of the live session's transcript as they are written). A page that
 *                                   stops reading is skipped, and dropped after 60 s (its EventSource reconnects).
 *   GET  /api/transcript?file=<basename>&tail=<n>   TranscriptChunk for any session file in .local/runner/sessions
 *   POST /api/control   ControlRequest          -> { ok, message }
 *   POST /api/steer     SteerRequest            -> { ok, message: SteerView }
 *   POST /api/steer/cancel  { id }              -> { ok } (409 once delivered, cancelled or `sentLive`)
 *   POST /api/config    { overrides } | { reset: true }  -> { ok, config: ConfigView, rejected: string[] }
 *                       (an override set to null removes it; anything invalid -> 400 with `rejected`, nothing applied)
 *   POST /api/founder/answer  { item: string, answer: string, target: SteerTarget } -> { ok, message: SteerView }
 *   POST /api/feedback  { kind: FeedbackKind, text, target: SteerTarget } -> { ok, message: SteerView } (a steering message framed as feedback)
 *   POST /api/playtest  { player }              -> { ok, message } (restarts the test server; 409 while one is running)
 *
 * Errors: HTTP 4xx/5xx with { ok: false, error }.
 */
import type { Flag, RunnerConfig, RunnerState, SessionRecord, SteerTarget, SteerView } from '../runner-control.ts';
import type { CriteriaState } from '../runner-lib.ts';
import type { PlaytestState } from '../../playtest.ts';
import type { FeedbackInfo } from './feedback.ts';

export type ControlAction =
  | 'start'        // spawn the runner detached (body.missions: optional N); refused if one is alive
  | 'pause'        // hold at the next boundary
  | 'resume'       // remove pause
  | 'stop'         // exit at the next boundary
  | 'cancel-stop'  // remove stop
  | 'wrap-up'      // live "wrap up now" message to the running session
  | 'abort'        // kill the current session now; the runner carries on
  | 'kill'         // SIGTERM the runner itself (it kills its session and exits)
  | 'review-next'  // next session is a review
  | 'wake'         // cut a usage-limit backoff short (409 unless the runner is backing off)
  | 'forget-stuck' // clear stuck-criteria counters at the next boundary
  | 'codex-next';  // next session on Codex (founder request; within its budget)
export interface ControlRequest { action: ControlAction; missions?: number }
export interface SteerRequest { text: string; target: SteerTarget }

export interface ConfigView { effective: RunnerConfig; overrides: Partial<RunnerConfig>; defaults: RunnerConfig; models: string[]; efforts: string[]; codexModels: string[] }

/** A finished session as the dashboard shows it: from sessions.jsonl, or reconstructed from status.log + old result files. */
export interface SessionView extends Partial<Omit<SessionRecord, 'outcome'>> {
  id: string;
  startedAt: string;        // ISO (minute precision for log-reconstructed sessions)
  endedAt?: string;
  durationMin?: number;
  commits?: number;
  outcome: SessionRecord['outcome'] | 'running' | 'unknown';
  summary: string;
  source: 'record' | 'log';
  transcriptFile?: string;  // basename in .local/runner/sessions, if one exists
  tools?: Record<string, number>; // tool-use counts, when a transcript or result file has them
}

/** A steering message in the snapshot. */
export interface SteerItemView extends SteerView {
  // 'pending' but already written to the running session's stdin (waiting for the CLI's echo): the session will act
  // on it, so it can't be cancelled any more (POST /api/steer/cancel answers 409); send a correction instead.
  sentLive?: true;
  // Present when the message is founder feedback from the Feedback tab (dashboard/feedback.ts parses its text).
  feedback?: FeedbackInfo;
}

export interface AlertView { at: string; kind: string; text: string }
export interface FounderItemView { kind: 'playtest' | 'decision' | 'blocked'; text: string }

export interface MilestoneView { id: string; title: string; status: string; met: number; total: number; active: boolean }
export interface GateView { id: string; name: string; passed: boolean; milestonesDone: number; milestonesTotal: number; met: number; total: number; exitMet: number; exitTotal: number; milestones: MilestoneView[] }
export interface CriterionView {
  milestone: string; text: string; ticked: boolean; priority: 'P0' | 'P1' | 'P2' | null; tag: string; attempts: number;
  note?: string;            // the progress/evidence text after the tags, truncated to 600
}

export interface Snapshot {
  now: string;
  root: string;
  runner: {
    lockPid: number | null;
    alive: boolean;           // the lock's pid is alive
    state: RunnerState | null; // may be stale when !alive (phase is then shown as stopped)
    flags: Record<Flag, boolean>;
    startedByDashboard: boolean;
    outTail?: string[];       // last 40 lines of runner.out (stdout/stderr of a runner the dashboard started)
    // Control files that failed their signature or shape check: someone other than the dashboard or the
    // runner:* CLI wrote them (possibly a session). The runner ignores them; the dashboard shows a warning.
    integrity?: { rejectedSteer: { file: string; why: string; line: string }[]; configProblem: string | null };
  };
  config: ConfigView;
  sessions: SessionView[];  // oldest first: the most recent 300 (data.ts SESSIONS_SENT); stats cover every session
  sessionsTotal?: number;   // how many sessions are known in all (> sessions.length when older ones are left out)
  alerts: AlertView[];      // newest last, last 100
  log: string[];            // last 300 lines of status.log
  founder: FounderItemView[];
  steer: SteerItemView[];   // all, oldest first
  criteria: CriteriaState & { threshold: number; reviewEvery: number; stuck: { key: string; attempts: number }[] };
  roadmap: {
    active: string | null; gates: GateView[]; activeCriteria: CriterionView[];
    missionBudget?: string | null; // the Active milestone's "Mission budget" field
    problems?: string[];           // what `npm run roadmap:check` would reject (empty when ok)
  };
  status: { sizeKb: number; updatedAt: string | null; nextAction: string; charter: string; sections: string[]; charterTitle?: string };
  git: { branch: string; head: string; headSubject: string; ahead: number; behind: number; dirty: { status: string; path: string }[]; recent: { hash: string; at: string; subject: string }[] };
  server: {
    running: boolean; pid: number | null;
    players: string | null;     // display text: '0' when nobody is online, else the names (the raw RCON reply if unparsed)
    playersAt: string | null;
    playerCount?: number | null; // parsed from `list`; null when unknown
    playerNames?: string[];
  };
  // Minutes add up session lengths (a session whose end was never logged has none). costUsd sums sessions with cost
  // data; avgCostUsd averages over those only. A success rate (okRate) is ok / sessions that ended on their own:
  // running, unknown, usage-limit and aborted sessions are left out (data.ts `judged`).
  stats: {
    today: { sessions: number; commits: number; costUsd: number; minutes: number; avgCostUsd?: number | null };
    week: { sessions: number; commits: number; costUsd: number; minutes: number; okRate: number | null; avgCostUsd?: number | null };
    perDay: { day: string; sessions: number; commits: number; costUsd: number; minutes: number }[]; // last 14 days
    all?: { sessions: number; commits: number; costUsd: number; minutes: number; okRate: number | null; avgCostUsd?: number | null }; // every known session
    outcomes?: Record<string, number>; // every known session, by outcome
    recent?: { judged: number; ok: number; okRate: number | null }; // the last 20 judged sessions
  };
  // The last founder playtest (POST /api/playtest { player }; scripts/playtest.ts), null if none yet.
  playtest?: (PlaytestState & { running: boolean; botAlive: boolean; log: string[] }) | null;
}

/** One display item parsed from a stream-json transcript line. */
export interface TranscriptItem {
  i: number;                // line index in the file
  j?: number;               // index among the items parsed from that line (several tool results share a line); (i, j) is unique
  at?: string;              // ISO, from the runner's `_at` stamp when present
  kind: 'text' | 'thinking' | 'tool' | 'tool-result' | 'user' | 'steer' | 'system' | 'result' | 'runner' | 'subagent';
  text: string;             // display text, truncated (text 4000, tool-result 1200, others 600)
  tool?: string;            // tool name for 'tool'
  detail?: string;          // one-line input summary for 'tool' (the Bash command, the file path, the pattern ...)
  isError?: boolean;
  tokens?: number;          // output tokens of an assistant message
  costUsd?: number;         // for 'result': the session's API-equivalent cost
  turns?: number;           // for 'result': the session's turns
}
export interface TranscriptChunk {
  file: string; items: TranscriptItem[]; totalLines: number; live: boolean; summary?: { turns: number; tools: Record<string, number>; outputTokens: number; costUsd?: number };
  reset?: boolean;          // true: items are the file's tail (replace what you show); false: new items to append (SSE)
}

/**
 * The dashboard's HTTP contract (server.ts implements it; public/app.js consumes it).
 * Local only: the server binds 127.0.0.1, checks the Host header, and every /api call carries the
 * per-start token the server injects into index.html (`<meta name="dashboard-token">`):
 * header `x-dashboard-token` for fetch, `?token=` for the EventSource stream.
 *
 *   GET  /                          index.html (token injected); /app.js, /styles.css, /favicon.svg
 *   GET  /api/snapshot              Snapshot (below)
 *   GET  /api/events?token=         SSE: `snapshot` (a full Snapshot, on change, at most every 2 s, and a
 *                                   heartbeat every 15 s) and `transcript` (TranscriptChunk: new items of the
 *                                   live session's transcript as they are written)
 *   GET  /api/transcript?file=<basename>&tail=<n>   TranscriptChunk for any session file in .local/runner/sessions
 *   POST /api/control   ControlRequest          -> { ok, message }
 *   POST /api/steer     SteerRequest            -> { ok, message: SteerView }
 *   POST /api/steer/cancel  { id }              -> { ok }
 *   POST /api/config    { overrides } | { reset: true }  -> { ok, config: ConfigView, rejected: string[] }
 *                       (an override set to null removes it; anything invalid -> 400 with `rejected`, nothing applied)
 *   POST /api/founder/answer  { item: string, answer: string, target: SteerTarget } -> { ok, message: SteerView }
 *
 * Errors: HTTP 4xx/5xx with { ok: false, error }.
 */
import type { Flag, RunnerConfig, RunnerState, SessionRecord, SteerTarget, SteerView } from '../runner-control.ts';
import type { CriteriaState } from '../runner-lib.ts';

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
  | 'forget-stuck';// clear stuck-criteria counters at the next boundary
export interface ControlRequest { action: ControlAction; missions?: number }
export interface SteerRequest { text: string; target: SteerTarget }

export interface ConfigView { effective: RunnerConfig; overrides: Partial<RunnerConfig>; defaults: RunnerConfig; models: string[]; efforts: string[] }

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
  };
  config: ConfigView;
  sessions: SessionView[];  // oldest first, all known
  alerts: AlertView[];      // newest last, last 100
  log: string[];            // last 300 lines of status.log
  founder: FounderItemView[];
  steer: SteerView[];       // all, oldest first
  criteria: CriteriaState & { threshold: number; reviewEvery: number; stuck: { key: string; attempts: number }[] };
  roadmap: {
    active: string | null; gates: GateView[]; activeCriteria: CriterionView[];
    missionBudget?: string | null; // the Active milestone's "Mission budget" field
    problems?: string[];           // what `npm run roadmap:check` would reject (empty when ok)
  };
  status: { sizeKb: number; updatedAt: string | null; nextAction: string; charter: string; sections: string[]; charterTitle?: string };
  git: { branch: string; head: string; headSubject: string; ahead: number; behind: number; dirty: { status: string; path: string }[]; recent: { hash: string; at: string; subject: string }[] };
  server: { running: boolean; pid: number | null; players: string | null; playersAt: string | null };
  stats: {
    today: { sessions: number; commits: number; costUsd: number; minutes: number };
    week: { sessions: number; commits: number; costUsd: number; minutes: number; okRate: number | null };
    perDay: { day: string; sessions: number; commits: number; costUsd: number; minutes: number }[]; // last 14 days
    all?: { sessions: number; commits: number; costUsd: number; minutes: number; okRate: number | null }; // every known session
    outcomes?: Record<string, number>; // every known session, by outcome
  };
}

/** One display item parsed from a stream-json transcript line. */
export interface TranscriptItem {
  i: number;                // line index in the file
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

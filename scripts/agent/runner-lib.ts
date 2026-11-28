/** Pure parsing and bookkeeping used by the session runner (unit-tested in runner-lib.test.ts). */

export interface FounderItem { kind: string; text: string }

/** Founder-facing lines in STATUS "## Founder input wanted": `- [playtest] ...`, `- [decision] ...`, `- [blocked] ...`. */
export function parseFounderItems(status: string): FounderItem[] {
  const sec = status.split(/^## Founder input wanted\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  return [...sec.matchAll(/^\s*-\s*\[(playtest|decision|blocked)\]\s*(.+)$/gim)].map((m) => ({ kind: m[1]!.toLowerCase(), text: m[2]!.trim() }));
}

/** If the output says we hit a usage limit, how long to wait (ms); otherwise null. */
export function limitWait(text: string, backoffStep: number, now = new Date()): number | null {
  if (!/usage limit|rate limit|limit reached|hit your limit|limit will reset|resets? (at )?\d/i.test(text)) return null;
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) return Math.max(60_000, Number(epoch[1]) * 1000 - now.getTime() + 120_000);
  const t = text.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (t) {
    let h = Number(t[1]) % 12; const m = Number(t[2] ?? 0);
    if ((t[3] ?? '').toLowerCase() === 'pm') h += 12;
    if (!t[3] && Number(t[1]) >= 12) h = Number(t[1]);
    const at = new Date(now); at.setHours(h, m, 0, 0);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at.getTime() - now.getTime() + 120_000;
  }
  return Math.min(3 * 3600_000, 30 * 60_000 * 2 ** backoffStep);
}

/** A stream-json result line that reports a usage limit: an error result whose text limitWait recognises. */
export const isLimitResult = (r: Record<string, unknown>) => r.is_error === true && limitWait(`${r.result ?? ''} ${r.subtype ?? ''}`, 0) !== null;

// ---- roadmap criteria: what a session ticked, and what it worked on without meeting -----------

export interface Criterion { key: string; ticked: boolean; line: string }

/**
 * Tagged acceptance criteria (`- [ ] ... (auto) [P1] ...`) keyed by milestone and their wording up
 * to the verification tag, so a key survives edits to the progress notes after it. Founder and tester
 * criteria are left out: they wait on people, not on the agent's approach.
 */
export function parseCriteria(roadmap: string): Criterion[] {
  const out: Criterion[] = [];
  let milestone = '';
  for (const line of roadmap.split('\n')) {
    const h = line.match(/^###\s+(\S+)/);
    if (h) { milestone = h[1]!; continue; }
    const m = line.match(/^\s*-\s*\[( |x)\]\s*(.+?)\s*\((auto|review|founder|testers)\)\s*\[P[0-2]\]/i);
    if (!m || /founder|testers/i.test(m[3]!)) continue;
    out.push({ key: `${milestone}: ${m[2]!.replace(/\s+/g, ' ').trim()}`, ticked: m[1]!.toLowerCase() === 'x', line: line.trim() });
  }
  return out;
}

/** Criteria a session ticked, and open criteria whose line it changed but left unmet. */
export function criteriaDelta(before: string, after: string): { ticked: string[]; workedUnmet: string[] } {
  const prev = new Map(parseCriteria(before).map((c) => [c.key, c]));
  const ticked: string[] = [], workedUnmet: string[] = [];
  for (const c of parseCriteria(after)) {
    const p = prev.get(c.key);
    if (!p || p.ticked) continue;
    if (c.ticked) ticked.push(c.key);
    else if (c.line !== p.line) workedUnmet.push(c.key);
  }
  return { ticked, workedUnmet };
}

/** Runner memory across sessions (.local/runner/criteria.json). */
export interface CriteriaState {
  attempts: Record<string, number>; // open criterion -> sessions that worked on it without meeting it
  tickedSinceReview: string[];
  missionsSinceReview: number;
  reviewBase: string | null; // the commit the next review starts from
}
export const emptyCriteriaState = (): CriteriaState => ({ attempts: {}, tickedSinceReview: [], missionsSinceReview: 0, reviewBase: null });

/** Fold one mission session's ROADMAP change into the state (pure). */
export function recordMission(s: CriteriaState, before: string, after: string, beforeHead: string): CriteriaState {
  const { ticked, workedUnmet } = criteriaDelta(before, after);
  const open = new Set(parseCriteria(after).filter((c) => !c.ticked).map((c) => c.key));
  const attempts: Record<string, number> = {};
  for (const [k, n] of Object.entries(s.attempts)) if (open.has(k)) attempts[k] = n; // ticked, moved or removed: forget
  for (const k of workedUnmet) attempts[k] = (attempts[k] ?? 0) + 1;
  return {
    attempts,
    tickedSinceReview: [...new Set([...s.tickedSinceReview, ...ticked])],
    missionsSinceReview: s.missionsSinceReview + 1,
    reviewBase: s.reviewBase ?? beforeHead,
  };
}

/** Prompt text for criteria worked on in >= threshold sessions without being met; null if none. */
export function stuckNote(s: CriteriaState, threshold = 3): string | null {
  const stuck = Object.entries(s.attempts).filter(([, n]) => n >= threshold).sort((a, b) => b[1] - a[1]);
  if (!stuck.length) return null;
  const list = stuck.map(([k, n]) => `"${k.slice(0, 140)}" (${n} sessions)`).join('; ');
  return `Runner note, measured from ROADMAP history: these criteria were worked on in several runner sessions without being met: ${list}. Before another attempt, write in STATUS in two or three lines why the earlier attempts fell short, then either change the approach (a different lever, a smaller sub-goal, a different tool or model) or reassess under ROADMAP rules 9-10 (a P1 or P2 gets a smaller budget or goes to the backlog; a P0 stays open with a stated reason). Don't spend this session repeating the last attempt. Two exceptions, each needing one line in STATUS: a criterion that only waits on a founder [decision] already listed (leave it alone), and planned parts of one mission that are each landing (carry on).`;
}

/** A review is due after `every` mission sessions, if anything was ticked meanwhile (0 disables). */
export const reviewDue = (s: CriteriaState, every: number) => every > 0 && s.missionsSinceReview >= every && s.tickedSinceReview.length > 0;

// ---- session transcripts (stream-json) ----------------------------------------------------------

export interface StreamEvent {
  result?: Record<string, unknown>; // the line is a result
  what?: string;                    // short description: 'tool Bash', 'assistant', 'user', 'system' ...
  msgId?: string;                   // assistant message id (one message spans several lines)
  outputTokens?: number;            // that message's usage.output_tokens so far
  userText?: string;                // a user line with string content: the replay echo of a message we sent
}

/** One stream-json line: the final result if it is one, and a short description of what it shows. */
export function streamEvent(line: string): StreamEvent {
  let j: { type?: string; message?: { id?: string; usage?: { output_tokens?: number }; content?: string | { type?: string; name?: string }[] } };
  try { j = JSON.parse(line); } catch { return {}; }
  if (!j || typeof j !== 'object') return {};
  if (j.type === 'result') return { result: j as Record<string, unknown>, what: 'result' };
  const content = j.message?.content;
  if (j.type === 'user' && typeof content === 'string') return { what: 'user', userText: content };
  if (j.type !== 'assistant') return { what: j.type };
  const tool = Array.isArray(content) ? content.find((c) => c.type === 'tool_use')?.name : undefined;
  return { what: tool ? `tool ${tool}` : 'assistant', msgId: j.message?.id, outputTokens: j.message?.usage?.output_tokens };
}

/** A transcript line with the runner's receive time: `"_at":"<iso>"` injected after the opening brace of a JSON object line. */
export function stampLine(line: string, at: string): string {
  if (!line.startsWith('{')) return line;
  const rest = line.slice(1);
  return `{"_at":${JSON.stringify(at)}${rest.trimStart().startsWith('}') ? '' : ','}${rest}`;
}

/** A stream-json input line carrying one user message. */
export const userMessage = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';

// ---- live input: steering messages written to a running session's stdin ----------------------

/**
 * The CLI keeps a stream-json session alive until stdin closes, so the runner decides when to close it.
 * A message written to stdin is outstanding until its replay echo arrives. On a result line, stdin
 * closes if nothing is outstanding; otherwise it stays open for the echo and the next result (an echo
 * after a result means the message started a new turn). If un-echoed messages wait INPUT_GRACE_MS
 * after a result, stdin closes anyway and they stay undelivered (the next session's prompt carries them).
 */
export const INPUT_GRACE_MS = 90_000;
export interface LiveInput { outstanding: { key: string; text: string }[]; resultAt: number | null; closed: boolean }
export const liveInput = (): LiveInput => ({ outstanding: [], resultAt: null, closed: false });

export const inputSent = (s: LiveInput, key: string, text: string): LiveInput => ({ ...s, outstanding: [...s.outstanding, { key, text }] });

/** A replayed user message: which outstanding message it acknowledges, if any. */
export function inputEcho(s: LiveInput, text: string): { s: LiveInput; key: string | null } {
  const i = s.outstanding.findIndex((o) => o.text.trim() === text.trim());
  if (i < 0) return { s, key: null };
  const key = s.outstanding[i]!.key;
  return { s: { ...s, outstanding: s.outstanding.filter((_, j) => j !== i), resultAt: null }, key };
}

export const inputResult = (s: LiveInput, now: number): LiveInput => ({ ...s, resultAt: now });

/** Whether to close stdin now (checked on every result line and on a timer). */
export const inputShouldClose = (s: LiveInput, now: number) =>
  !s.closed && s.resultAt !== null && (s.outstanding.length === 0 || now - s.resultAt >= INPUT_GRACE_MS);

// ---- schedule and budget: may a new session start now? ---------------------------------------------

export interface GateConfig { quietFrom: number; quietTo: number; dailyBudgetUsd: number; maxSessionsPerDay: number }
export interface DayUse { costUsd: number; sessions: number } // sessions started today (local time), API-equivalent spend

/** Why no session may start now and until when (local time), or null if one may. Sessions already running are never cut. */
export function scheduleGate(c: GateConfig, today: DayUse, now: Date): { reason: string; until: Date } | null {
  const at = (h: number, dayOffset = 0) => { const d = new Date(now); d.setDate(d.getDate() + dayOffset); d.setHours(h, 0, 0, 0); return d; };
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  if (c.quietFrom !== c.quietTo) {
    const h = now.getHours();
    const quiet = c.quietFrom < c.quietTo ? h >= c.quietFrom && h < c.quietTo : h >= c.quietFrom || h < c.quietTo;
    if (quiet) return { reason: `quiet hours (${hh(c.quietFrom)}-${hh(c.quietTo)})`, until: at(c.quietTo, h >= c.quietTo ? 1 : 0) };
  }
  if (c.dailyBudgetUsd > 0 && today.costUsd >= c.dailyBudgetUsd)
    return { reason: `today's budget reached ($${today.costUsd.toFixed(2)} of $${c.dailyBudgetUsd} API-equivalent)`, until: at(0, 1) };
  if (c.maxSessionsPerDay > 0 && today.sessions >= c.maxSessionsPerDay)
    return { reason: `today's session cap reached (${today.sessions} of ${c.maxSessionsPerDay})`, until: at(0, 1) };
  return null;
}

/** Today's use (local day of `now`) from session records' start times and costs. */
export function dayUse(records: { startedAt: string; costUsd?: number }[], now: Date): DayUse {
  const day = now.toDateString();
  const mine = records.filter((r) => new Date(r.startedAt).toDateString() === day);
  return { sessions: mine.length, costUsd: mine.reduce((s, r) => s + (r.costUsd ?? 0), 0) };
}


// ---- provider choice: which agent runs the next session, and in what role --------------------------

export type ProviderName = 'claude' | 'codex';
/** What the next session is for, before a provider is chosen. */
export type Need = 'mission' | 'review' | 'stuck' | 'recovery';
export type Role = 'mission' | 'review' | 'investigate' | 'founder' | 'recovery';

export interface CodexBudgetIn {
  enabled: boolean; ready: boolean;
  usedWeekPct: number | null; usedFiveHourPct: number | null; // provider-reported; null if unknown
  reservePct: number; maxPerDay: number; sessionsToday: number;
}
/** How much Codex may be used now: 'routine' (anything), 'reserve' (founder requests, stuck problems), 'none'; with why. */
export function codexBudget(b: CodexBudgetIn): { level: 'routine' | 'reserve' | 'none'; why: string } {
  if (!b.enabled) return { level: 'none', why: 'disabled' };
  if (!b.ready) return { level: 'none', why: 'not available' };
  if (b.sessionsToday >= b.maxPerDay) return { level: 'none', why: `today's cap reached (${b.sessionsToday} of ${b.maxPerDay})` };
  const week = b.usedWeekPct, five = b.usedFiveHourPct;
  if ((week ?? 0) >= 97 || (five ?? 0) >= 95) return { level: 'none', why: `near its limit (week ${week ?? '?'}%, 5 h ${five ?? '?'}%)` };
  // Without a current reading of both windows, stay conservative: the reserve (founder, stuck) only.
  if (week === null || five === null) return { level: 'reserve', why: 'usage unknown: reserve use only' };
  if (week > 100 - b.reservePct || five > 80) return { level: 'reserve', why: `routine budget used (week ${week}% of ${100 - b.reservePct}%); reserve kept for founder requests and stuck problems` };
  return { level: 'routine', why: `within budget (week ${week}%, 5 h ${five ?? '?'}%)` };
}

/**
 * Whether a provider-reported "limit reached" still holds at `now`: until the reset of a window at 100%,
 * else the earliest reported reset, else 30 minutes after the reading. A stale reading never keeps a
 * provider out for good (the only thing that replaces it is a session of that provider).
 */
export function usageLimitActive(u: { at: string; limited?: string | null; fiveHour?: { usedPct: number; resetsAt: string }; week?: { usedPct: number; resetsAt: string } } | undefined, now: Date): boolean {
  if (!u?.limited) return false;
  const wins = [u.fiveHour, u.week].filter((w): w is { usedPct: number; resetsAt: string } => Boolean(w && Number.isFinite(Date.parse(w.resetsAt))));
  const full = wins.filter((w) => w.usedPct >= 100);
  const resets = (full.length ? full : wins).map((w) => Date.parse(w.resetsAt));
  const until = resets.length ? (full.length ? Math.max(...resets) : Math.min(...resets)) : Date.parse(u.at) + 30 * 60_000;
  return now.getTime() < until;
}

export interface ChoiceIn {
  need: Need;
  founderAsked: boolean;        // the codex-next flag
  claudeReady: boolean;         // enabled, logged in, not at its limit
  codex: 'routine' | 'reserve' | 'none';
  cfg: { codexReviews: boolean; codexOnStuck: boolean; codexFallback: boolean; codexSharePct: number };
  share20: number;              // Codex's share of the last 20 sessions, percent
  lastProvider: ProviderName | null;
  reviewOfCodex: boolean;       // the work under review came mostly from Codex sessions
  stuckSeenByCodex: boolean;    // every stuck criterion has had its Codex investigation already
}
export interface Choice { provider: ProviderName | null; role: Role; why: string }

/**
 * The provider policy (simple and predictable; founder directive 2026-11-28): Claude is the default
 * engine. Codex runs when independence or a second mind is likely to pay: an independent review of
 * Claude's work, one investigation of a stuck criterion, a founder request, or a bounded mission while
 * Claude is at its usage limit, plus an occasional mission while its share is under target. Never two
 * Codex sessions in a row unless the founder asked or Claude is unavailable. Null: nobody can run now.
 */
export function chooseProvider(c: ChoiceIn): Choice {
  const can = (lvl: 'routine' | 'reserve') => c.codex === 'routine' || (lvl === 'reserve' && c.codex === 'reserve');
  if (c.founderAsked && can('reserve')) return { provider: 'codex', role: 'founder', why: 'the founder asked for Codex' };
  if (c.need === 'recovery') {
    if (c.claudeReady) return { provider: 'claude', role: 'recovery', why: 'recovering the last session' };
    if (c.cfg.codexFallback && can('routine')) return { provider: 'codex', role: 'recovery', why: 'Claude is unavailable: Codex recovers the last session' };
    return { provider: null, role: 'recovery', why: 'no provider available' };
  }
  if (c.need === 'review') {
    if (c.reviewOfCodex) {
      // Codex never reviews its own work: while Claude is out, the review waits and the mission rules below apply.
      if (c.claudeReady) return { provider: 'claude', role: 'review', why: 'the work under review is mostly Codex\'s: Claude reviews it' };
    } else {
      if (c.cfg.codexReviews && can('routine')) return { provider: 'codex', role: 'review', why: 'independent review of Claude\'s work by the other model' };
      if (c.claudeReady) return { provider: 'claude', role: 'review', why: c.cfg.codexReviews ? 'review (Codex has no routine budget now)' : 'review (Codex reviews off)' };
      if (c.cfg.codexFallback && can('routine')) return { provider: 'codex', role: 'review', why: 'review (Claude is unavailable)' };
      return { provider: null, role: 'review', why: 'no provider available' };
    }
  }
  if (c.need === 'stuck' && c.cfg.codexOnStuck && !c.stuckSeenByCodex && c.lastProvider !== 'codex' && can('reserve'))
    return { provider: 'codex', role: 'investigate', why: 'a criterion is stuck: an independent investigation by the other model' };
  if (c.claudeReady) {
    if (c.need === 'mission' && c.lastProvider !== 'codex' && can('routine') && c.share20 < c.cfg.codexSharePct / 2)
      return { provider: 'codex', role: 'mission', why: `Codex's share is ${c.share20}% (target ${c.cfg.codexSharePct}%): it takes this mission` };
    return { provider: 'claude', role: 'mission', why: c.need === 'stuck' ? 'mission with the stuck-criteria note' : 'default engine' };
  }
  if (c.cfg.codexFallback && can('routine')) return { provider: 'codex', role: 'mission', why: 'Claude is unavailable: Codex takes a bounded mission' };
  return { provider: null, role: 'mission', why: c.codex === 'none' ? 'Claude is unavailable and Codex has no budget' : 'Claude is unavailable; Codex fallback is off or over its routine budget' };
}

/** Codex's share (percent, rounded) of the last `n` session records (records without a provider are Claude's). */
export const providerShare = (records: { provider?: string }[], p: ProviderName, n = 20) => {
  const last = records.slice(-n);
  return last.length ? Math.round((100 * last.filter((r) => (r.provider ?? 'claude') === p).length) / last.length) : 0;
};

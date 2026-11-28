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


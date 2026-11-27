/**
 * Its own goals (ROADMAP A8 "Its own goals"): the long-term goal the agent chose for itself, why it
 * chose it, and since when, kept per agent so it survives a bot restart (`.local/agents/<id>/goals.json`
 * for a live bot, or only in memory). Every choice and every end (done, dropped for another goal)
 * is appended with its reason to `goals.jsonl`, the goal log.
 *
 * The mind's model names the goal each decision; rewording it ("wood" -> "gather wood for tools")
 * is the same goal, so only a goal that shares little with the current one counts as a new choice.
 * Nothing here decides what to do: it remembers what the model decided, for the model and for chat.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { words } from '../learn/library.ts';

export interface Goal { text: string; why: string; since: string; agent: string }
export interface EndedGoal extends Goal { ended: string; result: 'done' | 'dropped' }
export type GoalEventType = 'chosen' | 'done' | 'dropped' | 'resumed';

const MAX_TEXT = 80, MAX_WHY = 160, KEEP_ENDED = 8;
const clip = (s: string, n: number) => s.replace(/[^\w ,.'()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
/** how long ago, in words a player would use */
export const ago = (iso: string, now = Date.now()) => { const m = Math.round((now - Date.parse(iso)) / 60_000); return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/** Two goal texts name the same goal: most of the shorter one's words are in the other. */
export function sameGoal(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size) >= 0.6;
}

export class Goals {
  current: Goal | null = null;
  private ended: EndedGoal[] = [];

  /** dir: where goals.json and goals.jsonl are kept, or null for memory only */
  constructor(readonly agent: string, private dir: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}, private now: () => number = Date.now) {
    if (dir && existsSync(join(dir, 'goals.json'))) {
      try {
        const j = JSON.parse(readFileSync(join(dir, 'goals.json'), 'utf8')) as { current?: Goal | null; ended?: EndedGoal[] };
        this.current = j.current ?? null;
        this.ended = j.ended ?? [];
      } catch (err) { log('goals_unreadable', { message: (err as Error).message.slice(0, 120) }); }
    }
  }

  /** the goals it finished or gave up lately, newest last */
  get recent(): readonly EndedGoal[] { return this.ended; }

  /**
   * What the model said this decision: its goal (null: none now), why (needed when the goal is new),
   * and whether the current goal is now achieved. Returns what changed, if anything.
   */
  update(text: string | null, why: string | null, done = false): { type: GoalEventType; goal: Goal } | null {
    const t = text ? clip(text, MAX_TEXT) : '', w = why ? clip(why, MAX_WHY) : '';
    const cur = this.current;
    if (cur && t && sameGoal(cur.text, t) && !done) return null;
    let changed: { type: GoalEventType; goal: Goal } | null = null;
    if (cur && (done || t)) {
      // a goal that is done ends as done; one replaced by a different goal is dropped, with the new goal's reason
      this.end(cur, done ? 'done' : 'dropped', done ? w || 'achieved' : `for "${t}"${w ? `: ${w}` : ''}`);
      changed = { type: done ? 'done' : 'dropped', goal: cur };
    }
    if (t && !(done && cur && sameGoal(cur.text, t))) {
      const g: Goal = { text: t, why: w, since: new Date(this.now()).toISOString(), agent: this.agent };
      this.current = g;
      this.append('chosen', g, w);
      changed = { type: 'chosen', goal: g };
    }
    if (changed) this.save();
    return changed;
  }

  /** a new session picked the stored goal up again */
  resumed(): void {
    if (this.current) this.append('resumed', this.current, this.current.why);
  }

  /** for the model: the goal, why, how long ago it was chosen */
  describe(): { goal: string; why: string; chosen: string } | null {
    const g = this.current;
    return g ? { goal: g.text, why: g.why, chosen: ago(g.since, this.now()) } : null;
  }

  private end(g: Goal, result: 'done' | 'dropped', note: string): void {
    this.ended.push({ ...g, ended: new Date(this.now()).toISOString(), result });
    if (this.ended.length > KEEP_ENDED) this.ended.splice(0, this.ended.length - KEEP_ENDED);
    this.current = null;
    this.append(result, g, note);
  }

  private append(type: GoalEventType, g: Goal, reason: string): void {
    this.log('goal', { type, goal: g.text, reason });
    if (!this.dir) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(join(this.dir, 'goals.jsonl'), JSON.stringify({ type, agent: this.agent, at: new Date(this.now()).toISOString(), goal: g.text, reason }) + '\n');
    } catch (err) { this.log('goals_write_failed', { message: (err as Error).message.slice(0, 120) }); }
  }

  private save(): void {
    if (!this.dir) return;
    mkdirSync(this.dir, { recursive: true });
    const f = join(this.dir, 'goals.json');
    writeFileSync(`${f}.tmp`, JSON.stringify({ agent: this.agent, current: this.current, ended: this.ended }, null, 1));
    renameSync(`${f}.tmp`, f);
  }
}

/**
 * Per-agent task arbiter: the one place that decides which task drives which controls each tick.
 *
 * - A task is a goal (data, `goals.ts`) plus bookkeeping: agent id, assignee, priority, source,
 *   generation, state. Records are plain JSON, so they can be persisted and restored.
 * - Controls are split into channels (`move`: locomotion keys, `look`: camera beyond locomotion's
 *   own, `hands`: held item / use / attack). Every tick the highest-priority live tasks are granted
 *   the channels they need (a grant is the task's control lease for that tick); a task that loses a
 *   channel is suspended first, then the winner starts, so two behaviours never write the same
 *   control in one tick.
 * - Reflexes (eating now; threats in S1 T2) submit high-priority tasks; the task they displace is
 *   suspended and restarted from the current world state when the channel frees up. Goals are
 *   world-state predicates, so restarting is resuming.
 * - Completion is the goal predicate, never "the skill returned": a skill that finishes with the
 *   goal unmet is retried up to `maxAttempts`, then the task fails `goal_unmet`.
 * - Cancellation tokens and a generation counter make late callbacks and stale commands inert.
 * - A `sequence` goal holds no controls itself: it is decomposed into one child task per step
 *   (`parentId`), started in order. A step is done only when its own predicate holds; a failed or
 *   cancelled step ends the sequence with the step's reason; ending the sequence cancels its child.
 *   The current step index lives in the record, so a restored sequence continues where it was.
 *
 * No process-wide state: one Arbiter per agent (multi-agent rule 1).
 */
import { EventEmitter } from 'node:events';
import { isComplete, isMaintained, type AgentId, type GoalSpec, type WorldView } from './goals.ts';

export type Channel = 'move' | 'look' | 'hands';
export const CHANNELS: readonly Channel[] = ['move', 'look', 'hands'];
export type TaskState = 'pending' | 'running' | 'suspended' | 'done' | 'failed' | 'cancelled';
/** self: a goal the agent chose itself (the mind loop); a player's directive outranks it */
export type TaskSource = 'player' | 'self' | 'reflex' | 'system';

/** Priorities: reflexes beat player directives beat the agent's own goals beat background work. */
export const PRIORITY = { background: 10, own: 30, directive: 50, reflex: 80, safety: 95 } as const;

export interface TaskRecord {
  id: string;
  agentId: AgentId;
  goal: GoalSpec;
  /** who should do it; null = unassigned (what is separate from who, multi-agent rule 2) */
  assignee: AgentId | null;
  priority: number;
  source: TaskSource;
  /** at most one live task per slot: a new one supersedes the old ("follow me" replaces "come here") */
  slot?: string;
  /** directive generation it was issued under */
  generation: number;
  parentId?: string;
  /** sequence goals: index of the step being worked on (persisted, so a restore continues there) */
  step?: number;
  state: TaskState;
  attempts: number;
  createdTick: number;
  reason?: string;
  /** what failed, in a few words for a replan (a program's failing step); failures only */
  detail?: string;
  /** who asked (player name), for replies */
  requester?: string;
}

export interface CancelToken { readonly cancelled: boolean }

export interface SkillCtl {
  readonly token: CancelToken;
  /** the skill believes it is finished; the arbiter checks the goal predicate */
  done(): void;
  /** detail: what exactly failed (kept on the task record, for a replan) */
  fail(reason: string, detail?: string): void;
}

/** A bounded executor for one task. `start` is also how a suspended task resumes. */
export interface Skill {
  readonly channels: readonly Channel[];
  /** while running, completion is checked when the skill calls done() (e.g. a walk that slows to a
   * stop and faces the player), not every tick, so the goal predicate can't cut it off mid-stride */
  readonly selfCompleting?: boolean;
  start(ctl: SkillCtl): void;
  /** release every control it holds, synchronously */
  suspend(): void;
  /** same as suspend, for good */
  cancel(): void;
  tick?(): void;
}

export type SkillFactory = (task: Readonly<TaskRecord>) => Skill | null;

export interface TaskEvent { type: 'started' | 'resumed' | 'suspended' | 'done' | 'failed' | 'cancelled' | 'rejected' | 'retry'; task: Readonly<TaskRecord>; by?: string }

export interface SubmitOptions {
  priority?: number;
  source?: TaskSource;
  slot?: string;
  /** reject if issued under an older generation than the arbiter's current one */
  generation?: number;
  parentId?: string;
  requester?: string;
}

interface Live { rec: TaskRecord; skill: Skill | null; token: { cancelled: boolean } | null }

const LIVE: readonly TaskState[] = ['pending', 'running', 'suspended'];

export class Arbiter extends EventEmitter {
  private live = new Map<string, Live>();
  private seq = 0;
  private tickNo = 0;
  private gen = 0;
  private grants: Record<Channel, string | null> = { move: null, look: null, hands: null };
  private paused: string | null = null;

  constructor(
    readonly agentId: AgentId,
    private view: () => WorldView,
    private makeSkill: SkillFactory,
    private opts: { maxAttempts?: number } = {},
  ) { super(); }

  get generation(): number { return this.gen; }
  /** Call for each new player directive; commands issued under older generations are rejected. */
  nextGeneration(): number { return ++this.gen; }

  submit(goal: GoalSpec, o: SubmitOptions = {}): TaskRecord | null {
    if (goal.kind === 'sequence') {
      // nothing can follow a maintained step (it never completes)
      const end = goal.steps.findIndex(isMaintained);
      const steps = end >= 0 ? goal.steps.slice(0, end + 1) : goal.steps;
      if (!steps.length) return null;
      goal = { kind: 'sequence', steps };
    }
    const rec: TaskRecord = {
      id: `${this.agentId}:${++this.seq}`, agentId: this.agentId, goal, assignee: this.agentId,
      priority: o.priority ?? PRIORITY.directive, source: o.source ?? 'player', slot: o.slot,
      generation: o.generation ?? this.gen, parentId: o.parentId, state: 'pending', attempts: 0,
      createdTick: this.tickNo, requester: o.requester, ...(goal.kind === 'sequence' ? { step: 0 } : {}),
    };
    if (o.generation !== undefined && o.generation < this.gen) {
      rec.state = 'cancelled'; rec.reason = 'stale';
      this.emitTask('rejected', rec);
      return null;
    }
    if (rec.slot) for (const l of this.live.values()) if (l.rec.slot === rec.slot) this.finish(l, 'cancelled', 'superseded');
    this.live.set(rec.id, { rec, skill: null, token: null });
    return { ...rec };
  }

  cancel(id: string, reason = 'cancelled'): void {
    const l = this.live.get(id);
    if (l) this.finish(l, 'cancelled', reason);
  }

  /** Cancel every live task and release all controls now (not next tick). */
  stop(reason = 'stop'): void {
    for (const l of [...this.live.values()]) this.finish(l, 'cancelled', reason);
  }

  /**
   * Release every control and hold all live tasks suspended until `unpause` (death: nothing can act
   * until we respawn, and the runtime then decides what each task does).
   */
  pause(reason: string): void {
    this.paused = reason;
    for (const l of this.sorted()) {
      if (l.rec.state !== 'running') continue;
      this.release(l);
      l.rec.state = 'suspended';
      this.emitTask('suspended', l.rec, reason);
    }
  }
  unpause(): void { this.paused = null; }
  get pausedFor(): string | null { return this.paused; }

  /** Live tasks (copies), highest priority first. */
  tasks(): TaskRecord[] { return this.sorted().map((l) => ({ ...l.rec })); }
  find(pred: (t: Readonly<TaskRecord>) => boolean): TaskRecord | undefined { for (const l of this.live.values()) if (pred(l.rec)) return { ...l.rec }; return undefined; }
  holders(): Record<Channel, string | null> { return { ...this.grants }; }

  /** Persistable state: live tasks as plain records. */
  snapshot(): TaskRecord[] { return this.tasks().map((r) => JSON.parse(JSON.stringify(r)) as TaskRecord); }

  /** Restore persisted tasks (e.g. after a restart). Running ones come back pending. */
  restore(records: TaskRecord[]): void {
    for (const r of records) {
      if (!LIVE.includes(r.state)) continue;
      const rec: TaskRecord = { ...r, agentId: this.agentId, state: r.state === 'running' ? 'suspended' : r.state };
      this.live.set(rec.id, { rec, skill: null, token: null });
      const n = Number(rec.id.split(':').at(-1));
      if (Number.isFinite(n)) this.seq = Math.max(this.seq, n);
      this.gen = Math.max(this.gen, rec.generation);
    }
  }

  tick(): void {
    this.tickNo++;
    if (this.paused) return;
    const w = this.view();
    // 1. completion from world state
    for (const l of [...this.live.values()]) {
      if (l.rec.state === 'running' && l.skill?.selfCompleting) continue;
      if (isComplete(l.rec.goal, w) === true) this.finish(l, 'done', 'goal_met');
    }
    // 1b. sequences without a live step start their current one
    for (const l of [...this.live.values()]) if (l.rec.goal.kind === 'sequence') this.advance(l);
    // 2. channel grants by priority
    const want = this.sorted();
    const grant: Record<Channel, string | null> = { move: null, look: null, hands: null };
    const winners: Live[] = [];
    for (const l of want) {
      if (l.rec.goal.kind === 'sequence') continue; // its child task holds the controls
      if (!l.skill) {
        l.skill = this.makeSkill(l.rec);
        if (!l.skill) { this.finish(l, 'failed', 'no_skill'); continue; }
      }
      const ch = l.skill.channels;
      if (ch.every((c) => grant[c] === null)) { for (const c of ch) grant[c] = l.rec.id; winners.push(l); }
    }
    const winSet = new Set(winners);
    // 3. suspend losers before starting winners (one writer per control per tick)
    for (const l of want) {
      if (l.rec.state === 'running' && !winSet.has(l) && l.rec.goal.kind !== 'sequence') {
        const by = l.skill!.channels.map((c) => grant[c]).find((id) => id) ?? undefined;
        this.release(l);
        l.rec.state = 'suspended';
        this.emitTask('suspended', l.rec, by);
      }
    }
    this.grants = grant;
    for (const l of winners) {
      if (l.rec.state === 'running') continue;
      if (!this.live.has(l.rec.id)) continue; // finished during this tick
      const resumed = l.rec.state === 'suspended';
      l.rec.state = 'running';
      this.startSkill(l);
      if (this.live.has(l.rec.id) && l.rec.state === 'running') this.emitTask(resumed ? 'resumed' : 'started', l.rec);
    }
    // 4. per-tick work
    for (const l of winners) if (l.rec.state === 'running') l.skill?.tick?.();
  }

  // ---- internals --------------------------------------------------------------------------

  private sorted(): Live[] {
    return [...this.live.values()].sort((a, b) => b.rec.priority - a.rec.priority || a.rec.createdTick - b.rec.createdTick || a.rec.id.localeCompare(b.rec.id));
  }

  /** Make sure a live sequence has a task for its current step (none while paused). */
  private advance(parent: Live): void {
    const g = parent.rec.goal;
    if (g.kind !== 'sequence') return;
    for (const l of this.live.values()) if (l.rec.parentId === parent.rec.id) {
      if (parent.rec.state !== 'running') { const resumed = parent.rec.state === 'suspended'; parent.rec.state = 'running'; this.emitTask(resumed ? 'resumed' : 'started', parent.rec); }
      return;
    }
    const step = parent.rec.step ?? 0;
    const goal = g.steps[step];
    if (!goal) { this.finish(parent, 'done', 'goal_met'); return; }
    const p = parent.rec;
    const rec: TaskRecord = {
      id: `${this.agentId}:${++this.seq}`, agentId: this.agentId, goal, assignee: p.assignee, priority: p.priority, source: p.source,
      generation: p.generation, parentId: p.id, state: 'pending', attempts: 0, createdTick: this.tickNo, requester: p.requester,
    };
    this.live.set(rec.id, { rec, skill: null, token: null });
    const resumed = p.state === 'suspended';
    if (p.state !== 'running') { p.state = 'running'; this.emitTask(step === 0 && !resumed ? 'started' : 'resumed', p); }
  }

  private startSkill(l: Live): void {
    const token = { cancelled: false };
    l.token = token;
    const ctl: SkillCtl = {
      token,
      done: () => { if (!token.cancelled && l.rec.state === 'running') this.onSkillDone(l); },
      fail: (reason, detail) => { if (!token.cancelled && l.rec.state === 'running') this.finish(l, 'failed', reason, detail); },
    };
    try { l.skill!.start(ctl); } catch (err) { this.finish(l, 'failed', `error: ${(err as Error).message}`); }
  }

  private onSkillDone(l: Live): void {
    const met = isComplete(l.rec.goal, this.view());
    if (met !== false) { this.finish(l, 'done', met ? 'goal_met' : 'skill_done'); return; }
    l.rec.attempts++;
    if (l.rec.attempts >= (this.opts.maxAttempts ?? 3)) { this.finish(l, 'failed', 'goal_unmet'); return; }
    this.release(l);
    l.skill = null; // fresh skill next tick
    l.rec.state = 'pending';
    this.emitTask('retry', l.rec);
  }

  private release(l: Live): void {
    if (l.token) l.token.cancelled = true;
    l.token = null;
    try { l.skill?.suspend(); } catch { /* releasing must not throw past us */ }
    for (const c of CHANNELS) if (this.grants[c] === l.rec.id) this.grants[c] = null;
  }

  private finish(l: Live, state: 'done' | 'failed' | 'cancelled', reason: string, detail?: string): void {
    if (!this.live.has(l.rec.id)) return;
    this.live.delete(l.rec.id);
    const wasRunning = l.rec.state === 'running';
    if (l.token) l.token.cancelled = true;
    l.token = null;
    // only a running skill holds controls (suspended ones already released them)
    if (wasRunning) try { l.skill?.cancel(); } catch { /* ignore */ }
    for (const c of CHANNELS) if (this.grants[c] === l.rec.id) this.grants[c] = null;
    l.rec.state = state;
    l.rec.reason = reason;
    if (detail) l.rec.detail = detail;
    this.emitTask(state, l.rec);
    if (l.rec.goal.kind === 'sequence') {
      for (const c of [...this.live.values()]) if (c.rec.parentId === l.rec.id) this.finish(c, 'cancelled', reason);
    } else if (l.rec.parentId) {
      const parent = this.live.get(l.rec.parentId);
      if (!parent || parent.rec.goal.kind !== 'sequence') return;
      if (state !== 'done') { this.finish(parent, state, reason, detail); return; }
      parent.rec.step = (parent.rec.step ?? 0) + 1;
      if (parent.rec.step >= parent.rec.goal.steps.length) this.finish(parent, 'done', 'goal_met');
    }
  }

  private emitTask(type: TaskEvent['type'], rec: TaskRecord, by?: string): void {
    this.emit('task', { type, task: { ...rec }, by } satisfies TaskEvent);
  }
}

/**
 * The mind loop's scheduling core (ROADMAP A11, ARCHITECTURE "Full control"): game events wake the
 * agent's model, which decides to act, talk or do nothing. Pure and clock-injected so it is tested
 * without a server; the agent (`agent.ts`) turns bot events into `wake` calls and supplies `decide`.
 *
 * - Events queue up; a decision runs `debounceMs` after the first one (so a burst is one call), at
 *   most one call is in flight, and calls are at least `minGapMs` apart.
 * - Urgent events (a player shows up, hurt, a task ends, dusk or dawn) always wake it. Minor ones
 *   (an animal in sight, inventory changes, idle) wake it only while it is engaged; after
 *   `quietAfter` decisions in a row that did nothing they wait for the next real wake-up and are
 *   handed over with it.
 * - Its own timer wakes it every `timerMs`, doubling per further do-nothing decision up to
 *   `maxTimerMs`; anything it acts on or says resets the back-off.
 * Reflexes never wait on any of this: they run in the tick loop below it.
 */

export type WakeKind = 'start' | 'sees' | 'hurt' | 'task_done' | 'task_failed' | 'time' | 'inventory' | 'idle' | 'timer' | 'note' | 'notice' | 'hungry';

export interface MindEvent {
  kind: WakeKind;
  /** ms timestamp (the loop's clock) */
  at: number;
  /** what happened, in a few words, for the model */
  text: string;
  /** wakes it even after it has gone quiet */
  urgent?: boolean;
  /** recorded for context but never wakes it (chat lines the chat path answers, refusals) */
  silent?: boolean;
}

export type Outcome = 'acted' | 'said' | 'nothing' | 'skipped';

export interface MindTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

export interface MindLoopOptions {
  /** run one decision over the events that woke it (oldest first); resolve with what it did */
  decide: (woke: readonly MindEvent[], recent: readonly MindEvent[]) => Promise<Outcome>;
  timers?: MindTimers;
  debounceMs?: number;
  minGapMs?: number;
  timerMs?: number;
  maxTimerMs?: number;
  quietAfter?: number;
  /** how many past events the model sees */
  recentMax?: number;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

const REAL: MindTimers = { now: Date.now, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };

export class MindLoop {
  private pending: MindEvent[] = [];
  private recentEvents: MindEvent[] = [];
  private busy = false;
  private stopped = false;
  private handle: unknown = null;
  private dueAt = Infinity;
  private lastRun = -Infinity;
  private lastTimerWake: number;
  /** decisions in a row that did nothing */
  nothingStreak = 0;
  decisions = 0;
  private t: MindTimers;
  private o: Required<Omit<MindLoopOptions, 'decide' | 'timers' | 'log'>>;
  private log: (event: string, data?: Record<string, unknown>) => void;

  constructor(private opts: MindLoopOptions) {
    this.t = opts.timers ?? REAL;
    this.o = {
      debounceMs: opts.debounceMs ?? 50, minGapMs: opts.minGapMs ?? 1000, timerMs: opts.timerMs ?? 45_000,
      maxTimerMs: opts.maxTimerMs ?? 600_000, quietAfter: opts.quietAfter ?? 3, recentMax: opts.recentMax ?? 12,
    };
    this.log = opts.log ?? (() => {});
    this.lastTimerWake = this.t.now();
    this.arm();
  }

  get quiet(): boolean { return this.nothingStreak >= this.o.quietAfter; }

  /** the timer period now: doubles for each do-nothing decision past `quietAfter` */
  get timerPeriod(): number {
    const extra = Math.max(0, this.nothingStreak - this.o.quietAfter + 1);
    return Math.min(this.o.maxTimerMs, this.o.timerMs * 2 ** extra);
  }

  get recent(): readonly MindEvent[] { return this.recentEvents; }

  wake(e: Omit<MindEvent, 'at'> & { at?: number }): void {
    if (this.stopped) return;
    const ev: MindEvent = { ...e, at: e.at ?? this.t.now(), text: String(e.text).slice(0, 200) };
    this.recentEvents.push(ev);
    if (this.recentEvents.length > this.o.recentMax) this.recentEvents.splice(0, this.recentEvents.length - this.o.recentMax);
    if (ev.silent) return;
    this.pending.push(ev);
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.handle !== null) this.t.clearTimeout(this.handle);
    this.handle = null;
  }

  /** an outside decision (a player's line answered by the chat path) counts as engagement */
  engaged(): void { this.nothingStreak = 0; this.arm(); }

  /** When the next decision should run, given what is pending; Infinity = only the timer. */
  private nextDue(): number {
    const now = this.t.now();
    const triggering = this.pending.filter((e) => e.urgent || !this.quiet);
    const timerAt = this.lastTimerWake + this.timerPeriod;
    const eventAt = triggering.length ? Math.max(triggering[0]!.at + this.o.debounceMs, this.lastRun + this.o.minGapMs) : Infinity;
    return Math.max(now, Math.min(eventAt, timerAt));
  }

  private arm(): void {
    if (this.stopped || this.busy) return;
    const due = this.nextDue();
    if (this.handle !== null && due >= this.dueAt) return;
    if (this.handle !== null) this.t.clearTimeout(this.handle);
    this.dueAt = due;
    this.handle = this.t.setTimeout(() => { this.handle = null; this.dueAt = Infinity; void this.run(); }, Math.max(0, due - this.t.now()));
  }

  private async run(): Promise<void> {
    if (this.stopped || this.busy) return;
    const now = this.t.now();
    const triggering = this.pending.some((e) => e.urgent || !this.quiet);
    const timerDue = now >= this.lastTimerWake + this.timerPeriod;
    if (!triggering && !timerDue) { this.arm(); return; }
    if (timerDue) { this.lastTimerWake = now; if (!this.pending.length) this.pending.push({ kind: 'timer', at: now, text: 'your own timer' }); }
    const woke = this.pending.splice(0);
    this.busy = true;
    this.lastRun = now;
    let outcome: Outcome = 'skipped';
    try {
      outcome = await this.opts.decide(woke, this.recentEvents.slice());
    } catch (err) {
      this.log('error', { where: 'mind', message: (err as Error).message });
    }
    this.busy = false;
    this.decisions++;
    if (outcome === 'nothing') this.nothingStreak++;
    else if (outcome !== 'skipped') this.nothingStreak = 0;
    // a decision is a timer wake-up too: the next timer counts from here
    this.lastTimerWake = this.t.now();
    this.arm();
  }
}

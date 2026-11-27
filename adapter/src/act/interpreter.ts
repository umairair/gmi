/**
 * Runs a validated program (`program.ts`) as one arbiter task: the skill holds every control
 * channel (move, look, hands), so while it runs it is the one action owner, and a reflex that
 * needs a channel suspends it like any skill. Control flow and bounds live here; what each
 * primitive and condition does in the world lives behind `ProgramEnv` (`hands.ts` for a live bot),
 * so the interpreter can be tested without a server.
 *
 * Runs at tick rate: waits, holds, repeats and polls advance one physics tick at a time, every
 * repeat iteration takes at least one tick (a loop of instant steps can't spin), and the whole
 * program stops at `maxTicks`. A suspended program restarts from the top when it resumes (like
 * every skill today; ARCHITECTURE "Full control" keeps progress in world state later).
 */
import type { Channel, Skill, SkillCtl } from '../tasks/arbiter.ts';
import { LIMITS, type EventSpec, type Node, type Pred, type Prim, type Program } from './program.ts';

export class ProgramFailure extends Error {
  /** the step that failed (set by the interpreter) */
  step?: Node | { check: Pred };
}
class Stopped extends Error {}

/** What the interpreter needs from the world. */
export interface ProgramEnv {
  /** game ticks since start (advances once per physics tick) */
  now(): number;
  /** resolves at the next physics tick */
  nextTick(): Promise<void>;
  /** run one primitive; throws ProgramFailure(reason) when it can't */
  prim(p: Prim, cancelled: () => boolean): Promise<void>;
  test(p: Pred): boolean;
  /** call `fn` when the event happens; returns an unsubscribe */
  onEvent(e: EventSpec, fn: () => void): () => void;
  /** let go of every key, the camera, a held use and an open window (synchronously) */
  release(): void;
  /** close an open window and have the server resend the inventory (what a click moved can be missing from our view until then) */
  resync?(): Promise<void>;
}

export interface RunStats { ops: number; ticks: number }

/** Steps executed per run, beyond the tick limit: guards against huge loops of cheap steps. */
const MAX_OPS = 2000;
/** Ticks a program's check may take to hold after its last step (server round trip). */
export const CHECK_SETTLE_TICKS = 10;

export class ProgramSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  readonly selfCompleting = true;
  private run: { cancelled: boolean } | null = null;
  last: RunStats | null = null;

  constructor(private program: Program, private env: ProgramEnv, private onEnd?: (r: { ok: boolean; reason?: string } & RunStats) => void) {}

  start(ctl: SkillCtl): void {
    const run = { cancelled: false };
    this.run = run;
    const t0 = this.env.now();
    const stats: RunStats = { ops: 0, ticks: 0 };
    const deadline = t0 + this.program.maxTicks;
    const live = () => !run.cancelled && !ctl.token.cancelled;
    const stopped = () => !live() || this.env.now() > deadline;
    const guard = () => {
      if (!live()) throw new Stopped();
      if (this.env.now() > deadline) throw new ProgramFailure('time_limit');
    };
    const tick = async () => { await this.env.nextTick(); guard(); };

    const exec = async (ns: readonly Node[]): Promise<void> => { for (const n of ns) await one(n); };
    const one = async (n: Node): Promise<void> => {
      guard();
      if (++stats.ops > MAX_OPS) throw new ProgramFailure('too_many_steps');
      switch (n.op) {
        case 'seq': return exec(n.do);
        case 'repeat': {
          const max = n.times ?? LIMITS.repeat;
          for (let i = 0; i < max; i++) {
            if (n.until && this.env.test(n.until)) return;
            await exec(n.do);
            await tick();
          }
          if (n.until && !this.env.test(n.until) && n.times === null) throw new ProgramFailure('repeat_limit');
          return;
        }
        case 'if': return exec(this.env.test(n.cond) ? n.then : n.else);
        case 'wait_until':
          for (let i = 0; i < n.ticks && !this.env.test(n.cond); i++) await tick();
          return;
        case 'wait_for': {
          let fired = false;
          const off = this.env.onEvent(n.event, () => { fired = true; });
          try { for (let i = 0; i < n.ticks && !fired; i++) await tick(); } finally { off(); }
          return;
        }
        case 'fail': throw Object.assign(new ProgramFailure(n.reason.replace(/\s+/g, '_')), { step: n });
        default:
          try { await this.env.prim(n, stopped); } catch (err) { if (err instanceof ProgramFailure) err.step ??= n; throw err; }
          guard();
      }
    };

    void (async () => {
      try {
        await exec(this.program.body);
        guard();
        // the server confirms a result a few ticks after the step (milk in the bucket, a block placed): the check gets that long
        for (let i = 0; i < CHECK_SETTLE_TICKS && this.program.check && !this.env.test(this.program.check); i++) await tick();
        // still unmet with a window open: our view of a click's result can be wrong until the server resends it (the 1.21 smithing table)
        if (this.program.check && !this.env.test(this.program.check) && this.env.resync) { await this.env.resync(); guard(); }
        if (this.program.check && !this.env.test(this.program.check)) throw Object.assign(new ProgramFailure('check_failed'), { step: { check: this.program.check } });
        this.finish(run, stats, t0);
        this.onEnd?.({ ok: true, ...stats });
        ctl.done();
      } catch (err) {
        if (err instanceof Stopped || run.cancelled || ctl.token.cancelled) return;
        const reason = err instanceof ProgramFailure ? err.message : `error: ${(err as Error).message}`.slice(0, 80);
        this.finish(run, stats, t0);
        this.onEnd?.({ ok: false, reason, ...stats });
        ctl.fail(reason, err instanceof ProgramFailure && err.step ? JSON.stringify(err.step).slice(0, 600) : undefined);
      }
    })();
  }

  suspend(): void {
    if (this.run) this.run.cancelled = true;
    this.run = null;
    this.env.release();
  }
  cancel(): void { this.suspend(); }

  private finish(run: { cancelled: boolean }, stats: RunStats, t0: number): void {
    stats.ticks = this.env.now() - t0;
    this.last = stats;
    if (this.run === run) { this.run = null; this.env.release(); }
  }
}

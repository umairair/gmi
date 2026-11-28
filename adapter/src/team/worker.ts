/**
 * One agent's part in a team delivery project (A7 "first team task"): claim a unit from the
 * coordinator, gather it with the ordinary `have` skill (which leaves a teammate's trees and rock
 * face alone through the runtime's `team` reservations), put it in the project chest with the
 * ordinary chest program, report what actually left the inventory, repeat. The claim's lease is
 * renewed while the worker runs; a worker that stops (death that ends the errand, disconnect,
 * `stop()`) stops renewing, so its share returns to the pool for a teammate.
 *
 * The agent stays an individual: its reflexes (eat, fight, breath) outrank this work through its
 * own arbiter, and nothing here talks to another agent; the coordinator is the only shared state.
 */
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Bot } from 'mineflayer';
import { chestProgram } from '../act/builtins.ts';
import { countOf } from '../tasks/acquire.ts';
import type { TaskEvent } from '../tasks/arbiter.ts';
import { inventory } from '../tasks/gather.ts';
import type { GoalSpec } from '../tasks/goals.ts';
import type { TaskRuntime } from '../tasks/runtime.ts';
import type { Claim, Coordinator } from './coordinator.ts';

export type WorkerLog =
  | { kind: 'claim'; claim: Claim }
  | { kind: 'gathered'; item: string; count: number }
  | { kind: 'delivered'; item: string; count: number }
  | { kind: 'failed'; item: string; step: 'gather' | 'store'; reason: string }
  | { kind: 'waiting' };

export interface WorkerOptions {
  clock?: () => number;
  /** how often the lease is renewed (well under the coordinator's leaseMs) */
  heartbeatMs?: number;
  /** consecutive failed units before the worker gives up */
  maxFailures?: number;
}

export type WorkerEnd = 'complete' | 'stopped' | 'gave_up';

/** Emits 'log' (WorkerLog). */
export class TeamWorker extends EventEmitter {
  private stopped = false;
  /** crashed: stopped without giving anything back (the lease lapses on its own, as for a process that died) */
  private crashed = false;
  private current: string | null = null;
  private readonly clock: () => number;

  constructor(private rt: TaskRuntime, private bot: Bot, private coord: Coordinator, private o: WorkerOptions = {}) {
    super();
    this.clock = o.clock ?? Date.now;
  }

  get id(): string { return this.rt.agentId; }

  /** Stop working: cancel the current task and stop renewing the lease (the share lapses back to the pool). */
  stop(): void {
    this.stopped = true;
    if (this.current) this.rt.arbiter.cancel(this.current, 'team_stop');
  }

  /** Simulate this agent's process dying: stop renewing and give nothing back, so only the lease expiring frees its share. */
  crash(): void { this.crashed = true; this.stop(); }

  async run(): Promise<WorkerEnd> {
    const id = this.id;
    this.rt.team = this.coord.claimsFor(id, this.clock);
    const hb = setInterval(() => { if (!this.stopped) this.coord.heartbeat(id, this.clock()); }, this.o.heartbeatMs ?? 2_000);
    let failures = 0;
    try {
      while (!this.stopped && !this.coord.complete) {
        const c = this.coord.claim(id, this.clock());
        if (!c) {
          // the rest is claimed by teammates; wait in case one of them stops and its lease lapses
          this.log({ kind: 'waiting' });
          await sleep(1_000);
          continue;
        }
        this.log({ kind: 'claim', claim: c });
        const got = await this.runTask({ kind: 'have', item: c.item, count: c.count });
        if (this.stopped) break;
        this.coord.heartbeat(id, this.clock());
        if (got.type !== 'done') {
          this.log({ kind: 'failed', item: c.item, step: 'gather', reason: got.reason });
          this.coord.release(id);
          if (++failures >= (this.o.maxFailures ?? 3)) return 'gave_up';
          await sleep(1_000);
          continue;
        }
        const before = countOf(inventory(this.bot), c.item);
        this.log({ kind: 'gathered', item: c.item, count: before });
        const stored = await this.runTask({ kind: 'program', program: chestProgram('deposit', this.coord.project.chest, c.item, Math.min(before, c.count)), label: `store ${c.item} in the team chest` });
        // what left our inventory is what went in (the chest is the record; this is our share of it)
        const n = Math.max(0, before - countOf(inventory(this.bot), c.item));
        if (this.crashed) break;
        this.coord.deliver(id, c.item, n, this.clock());
        if (n) this.log({ kind: 'delivered', item: c.item, count: n });
        if (stored.type !== 'done') {
          this.log({ kind: 'failed', item: c.item, step: 'store', reason: stored.reason });
          if (++failures >= (this.o.maxFailures ?? 3)) return 'gave_up';
          continue;
        }
        failures = 0;
      }
      return this.coord.complete ? 'complete' : this.stopped ? 'stopped' : 'complete';
    } finally {
      clearInterval(hb);
      this.rt.team = null;
      if (!this.crashed) this.coord.release(id);
    }
  }

  private log(l: WorkerLog): void { this.emit('log', l); }

  /** Submit a goal as this agent's directive and wait for it to end. */
  private runTask(goal: GoalSpec): Promise<{ type: string; reason: string }> {
    const t = this.rt.arbiter.submit(goal, { slot: 'directive', source: 'system' });
    if (!t) return Promise.resolve({ type: 'rejected', reason: 'rejected' });
    this.current = t.id;
    return new Promise((resolve) => {
      const on = (ev: TaskEvent) => {
        if (ev.task.id !== t.id || !['done', 'failed', 'cancelled'].includes(ev.type)) return;
        this.rt.arbiter.removeListener('task', on);
        this.current = null;
        resolve({ type: ev.type, reason: ev.task.reason ?? '' });
      };
      this.rt.arbiter.on('task', on);
    });
  }
}

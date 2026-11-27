/**
 * Reflexes: rules that run every tick, need no language model, and submit high-priority tasks.
 * (Breath lives inside locomotion because it steers swimming directly; see ARCHITECTURE "Breath".)
 *
 * Eating (A3): at food <= 14 with food in the inventory and not in a fight, eat until food >= 18.
 * Like a player, it waits for a natural pause (the leader stopped, we arrived) to eat, unless food
 * is low enough to stop sprinting (<= 6) or no pause has come within `maxWaitTicks`.
 */
import { PRIORITY, type Arbiter, type TaskEvent } from './arbiter.ts';

export interface EatInputs {
  food: number;
  hasFood: boolean;
  /** recently hurt or fighting: eating now would get us killed */
  inCombat: boolean;
  /** travelling right now (locomotion is moving us) */
  moving: boolean;
}

export const EAT_AT = 14;
export const EAT_TO = 18;
export const SPRINT_FOOD = 6;

export class EatReflex {
  private hungrySince = -1;
  private tickNo = 0;
  private retryAt = 0;
  constructor(private arbiter: Arbiter, private opts: { maxWaitTicks?: number } = {}) {
    // a failed attempt (e.g. the server didn't confirm) waits 5 s before the next try
    arbiter.on('task', (e: TaskEvent) => { if (e.task.slot === 'reflex:eat' && e.type === 'failed') this.retryAt = this.tickNo + 100; });
  }

  /** Don't start a meal for `ticks` (after a player's "stop": stopping means stopping, not eating). */
  hold(ticks: number): void { this.retryAt = Math.max(this.retryAt, this.tickNo + ticks); }

  tick(i: EatInputs): void {
    this.tickNo++;
    if (this.tickNo < this.retryAt) return;
    const active = this.arbiter.find((t) => t.slot === 'reflex:eat');
    if (active) {
      if (i.inCombat) this.arbiter.cancel(active.id, 'combat');
      return;
    }
    if (i.food > EAT_AT || !i.hasFood || i.inCombat) { this.hungrySince = -1; return; }
    if (this.hungrySince < 0) this.hungrySince = this.tickNo;
    const waited = this.tickNo - this.hungrySince;
    const urgent = i.food <= SPRINT_FOOD || waited >= (this.opts.maxWaitTicks ?? 400);
    if (i.moving && !urgent) return;
    this.arbiter.submit({ kind: 'fed', atLeast: EAT_TO }, { priority: PRIORITY.reflex, source: 'reflex', slot: 'reflex:eat' });
    this.hungrySince = -1;
  }
}

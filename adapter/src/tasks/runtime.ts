/**
 * Wires one agent's task system: arbiter + reflexes + skills over its bot and locomotion. Ticked on
 * the bot's physics tick, after locomotion. One instance per agent; nothing shared.
 */
import type { Bot } from 'mineflayer';
import { Arbiter } from './arbiter.ts';
import { EatReflex } from './reflexes.ts';
import { bestFood, makeSkillFactory, worldView, type Mover } from './skills.ts';

const COMBAT_TICKS = 60; // hurt in the last 3 s = in a fight
const STOP_HOLD_TICKS = 100; // after stop, no new meal for 5 s (breath, in locomotion, is never held)

export class TaskRuntime {
  readonly arbiter: Arbiter;
  readonly eat: EatReflex;
  private tickNo = 0;
  private lastHurt = -1_000;
  private lastHealth: number;
  private onTick = () => this.tick();
  private onHealth = () => {
    if (this.bot.health < this.lastHealth) this.lastHurt = this.tickNo;
    this.lastHealth = this.bot.health;
  };
  private onEnd = () => this.stop('disconnect');

  constructor(private bot: Bot, private loco: Mover, readonly agentId: string = bot.username) {
    this.arbiter = new Arbiter(agentId, () => worldView(bot, agentId), makeSkillFactory(bot, loco));
    this.eat = new EatReflex(this.arbiter);
    this.lastHealth = bot.health ?? 20;
    bot.on('physicsTick', this.onTick);
    bot.on('health', this.onHealth);
    bot.on('end', this.onEnd);
  }

  /** Hurt in the last 3 s. Starvation (food 0) hurts too, and must not stop us eating. */
  get inCombat(): boolean { return this.tickNo - this.lastHurt < COMBAT_TICKS && (this.bot.food ?? 20) > 0; }

  /** A new player directive: anything issued under an older generation is now stale. */
  nextGeneration(): number { return this.arbiter.nextGeneration(); }

  /** Cancel every task and leave neutral controls, synchronously. */
  stop(reason = 'stop'): void {
    this.arbiter.stop(reason);
    this.eat.hold(STOP_HOLD_TICKS);
    this.loco.stop();
    this.bot.clearControlStates();
    if (this.bot.usingHeldItem) try { this.bot.deactivateItem(); } catch { /* not connected */ }
  }

  destroy(): void {
    this.stop('destroy');
    this.bot.removeListener('physicsTick', this.onTick);
    this.bot.removeListener('health', this.onHealth);
    this.bot.removeListener('end', this.onEnd);
  }

  private tick(): void {
    this.tickNo++;
    if (!this.bot.entity) return;
    this.eat.tick({ food: this.bot.food, hasFood: bestFood(this.bot) !== null, inCombat: this.inCombat, moving: this.loco.state === 'moving' });
    this.arbiter.tick();
  }
}

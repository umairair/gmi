/**
 * Wires one agent's task system: arbiter + reflexes + skills over its bot and locomotion. Ticked on
 * the bot's physics tick, after locomotion. One instance per agent; nothing shared.
 */
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Arbiter } from './arbiter.ts';
import { SLOT as COMBAT_SLOT, ThreatReflex, ThreatSensor, type AttackLog } from './combat.ts';
import { EatReflex } from './reflexes.ts';
import { bestFood, makeSkillFactory, worldView, type Mover } from './skills.ts';

const COMBAT_TICKS = 60; // hurt in the last 3 s = in a fight
const STOP_HOLD_TICKS = 100; // after stop, no new meal or fight for 5 s (self-defence after 1 s; breath, in locomotion, is never held)

/** Emits 'attack' (AttackLog) for every melee hit we send. */
export class TaskRuntime extends EventEmitter {
  readonly arbiter: Arbiter;
  readonly eat: EatReflex;
  readonly threat: ThreatReflex;
  private sensor: ThreatSensor;
  private dead = new Set<number>();
  private tickNo = 0;
  private alert = false;
  private lastHurt = -1_000;
  private hurtBy: { id: number; tick: number } | null = null;
  private lastHealth: number;
  private onTick = () => this.tick();
  private onHealth = () => {
    if (this.bot.health < this.lastHealth) this.lastHurt = this.tickNo;
    this.lastHealth = this.bot.health;
  };
  private onEnd = () => this.stop('disconnect');
  private onHurt = (e: Entity, source?: Entity) => { if (e === this.bot.entity && source) this.hurtBy = { id: source.id, tick: this.tickNo }; };
  private onDead = (e: Entity) => { this.dead.add(e.id); };
  private onGone = (e: Entity) => { this.dead.delete(e.id); };
  private onRespawn = () => { this.dead.clear(); };

  constructor(private bot: Bot, private loco: Mover, readonly agentId: string = bot.username) {
    super();
    const isDead = (id: number) => this.dead.has(id);
    this.arbiter = new Arbiter(agentId, () => worldView(bot, agentId, isDead), makeSkillFactory(bot, loco, { isDead, onAttack: (a: AttackLog) => this.emit('attack', a) }));
    this.eat = new EatReflex(this.arbiter);
    this.threat = new ThreatReflex(this.arbiter);
    this.sensor = new ThreatSensor(bot, isDead);
    this.lastHealth = bot.health ?? 20;
    bot.on('physicsTick', this.onTick);
    bot.on('health', this.onHealth);
    bot.on('end', this.onEnd);
    bot.on('entityHurt', this.onHurt);
    bot.on('entityDead', this.onDead);
    bot.on('entityGone', this.onGone);
    bot.on('respawn', this.onRespawn);
  }

  /** Hurt in the last 3 s (starvation, food 0, hurts too and must not stop us eating), or fighting. */
  get inCombat(): boolean {
    return (this.tickNo - this.lastHurt < COMBAT_TICKS && (this.bot.food ?? 20) > 0) || Boolean(this.arbiter.find((t) => t.slot === COMBAT_SLOT));
  }

  /** A new player directive: anything issued under an older generation is now stale. */
  nextGeneration(): number { return this.arbiter.nextGeneration(); }

  /** Cancel every task and leave neutral controls, synchronously. `hold`: a player's stop also pauses new meals and fights for a while. */
  stop(reason = 'stop', hold = true): void {
    this.arbiter.stop(reason);
    if (hold) { this.eat.hold(STOP_HOLD_TICKS); this.threat.hold(STOP_HOLD_TICKS); }
    this.loco.stop();
    this.bot.clearControlStates();
    if (this.bot.usingHeldItem) try { this.bot.deactivateItem(); } catch { /* not connected */ }
  }

  destroy(): void {
    this.stop('destroy');
    this.bot.removeListener('physicsTick', this.onTick);
    this.bot.removeListener('health', this.onHealth);
    this.bot.removeListener('end', this.onEnd);
    this.bot.removeListener('entityHurt', this.onHurt);
    this.bot.removeListener('entityDead', this.onDead);
    this.bot.removeListener('entityGone', this.onGone);
    this.bot.removeListener('respawn', this.onRespawn);
  }

  private tick(): void {
    this.tickNo++;
    if (!this.bot.entity) return;
    const hurtRecently = this.tickNo - this.lastHurt < COMBAT_TICKS;
    const hurtBy = this.hurtBy && this.tickNo - this.hurtBy.tick < COMBAT_TICKS ? this.hurtBy.id : null;
    this.threat.tick({ threats: this.sensor.scan(), health: this.bot.health ?? 20, hurtBy, hurtRecently });
    this.eat.tick({ food: this.bot.food, hasFood: bestFood(this.bot) !== null, inCombat: this.inCombat, moving: this.loco.state === 'moving' });
    this.arbiter.tick();
    // in a fight the camera flicks to threats faster (the baseline mover has no camera of its own)
    const alert = this.inCombat;
    if (alert !== this.alert && 'setAlert' in this.loco) { this.alert = alert; this.loco.setAlert(alert); }
  }
}

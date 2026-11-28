/**
 * Wires one agent's task system: arbiter + reflexes + skills over its bot and locomotion. Ticked on
 * the bot's physics tick, after locomotion. One instance per agent; nothing shared.
 */
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Arbiter, type TaskRecord } from './arbiter.ts';
import { SLOT as COMBAT_SLOT, ThreatReflex, ThreatSensor, type AttackLog } from './combat.ts';
import { EatReflex } from './reflexes.ts';
import { bestFood, makeSkillFactory, worldView, type Mover } from './skills.ts';
import { currentStep, type WorldView } from './goals.ts';
import { BotHands, type ProgramMover } from '../act/hands.ts';
import type { WorkLog } from './gather.ts';
import { playStyle, type PlayStyle, type StyleName } from '../playstyle.ts';
import { syncedName } from '../act/perceive.ts';
import type { BlockClaims } from '../team/coordinator.ts';
import { BuiltBlocks } from '../act/built.ts';

const COMBAT_TICKS = 60; // hurt in the last 3 s = in a fight
const STOP_HOLD_TICKS = 100; // after stop, no new meal or fight for 5 s (self-defence after 1 s; breath, in locomotion, is never held)
const RESPAWN_SETTLE_TICKS = 20; // after respawning, 1 s for our position and nearby players to arrive before deciding
const MAX_DEATHS_PER_TASK = 2; // dying twice on one errand: give it up rather than walk back into whatever killed us

export interface DeathEvent { cause: string | null; pos: [number, number, number] }
/** One hit we took: the game's damage type (`fall`, `in_wall`, `starve`, `mob_attack`...) and who dealt it, as a player sees and hears it. */
export interface DamageEvent { type: string | null; by: string | null; /** before this hit lands (the health packet follows) */ health: number; pos: [number, number, number] }
export interface RespawnEvent extends DeathEvent {
  resumed: TaskRecord[];
  abandoned: Array<{ task: TaskRecord; reason: string }>;
}

/**
 * After a respawn, what each task left from before the death should do. Reflex tasks are already
 * gone (cancelled at death). Following someone resumes only if we can see them from here (no
 * peeking at far-away positions); going to a place resumes unless this errand already killed us
 * `MAX_DEATHS_PER_TASK` times. A sequence is judged by its current step; its child tasks go with it.
 */
export function planAfterRespawn(tasks: readonly TaskRecord[], w: WorldView, deaths: ReadonlyMap<string, number>): { resume: TaskRecord[]; abandon: Array<{ task: TaskRecord; reason: string }> } {
  const resume: TaskRecord[] = [], abandon: Array<{ task: TaskRecord; reason: string }> = [];
  for (const t of tasks) {
    if (t.parentId && tasks.some((p) => p.id === t.parentId)) continue;
    const g = currentStep(t.goal, t.step);
    if (!g) continue;
    if ((deaths.get(t.id) ?? 0) >= MAX_DEATHS_PER_TASK) { abandon.push({ task: t, reason: 'died_again' }); continue; }
    switch (g.kind) {
      case 'follow':
      case 'mine_with':
      case 'near_player':
        if (w.playerPos(g.player)) resume.push(t); else abandon.push({ task: t, reason: 'cant_see_player' });
        break;
      case 'defeat':
      case 'away_from':
        abandon.push({ task: t, reason: 'died' });
        break;
      default:
        resume.push(t);
    }
  }
  return { resume, abandon };
}

/** Emits 'work' (WorkLog: mined, crafted, placed), 'attack' (AttackLog) for every melee hit we send, 'damage' (DamageEvent) for every hit we take, 'died' (DeathEvent) and 'respawned' (RespawnEvent). */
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
  private wardHurtBy: { id: number; tick: number } | null = null;
  /** the last hit we took (1.20+ `damage_event`): why a death with no attacker happened */
  private lastDamage: { type: string | null; tick: number } | null = null;
  private onDamage = (p: { entityId: number; sourceTypeId: number; sourceCauseId: number; sourceDirectId: number }) => {
    const me = this.bot.entity;
    if (!me || p.entityId !== me.id) return;
    const type = syncedName(this.bot, 'damage_type', p.sourceTypeId) ?? null;
    const by = this.bot.entities[p.sourceCauseId - 1]?.name ?? this.bot.entities[p.sourceDirectId - 1]?.name ?? null;
    this.lastDamage = { type, tick: this.tickNo };
    const q = me.position;
    this.emit('damage', { type, by, health: Math.round(this.bot.health ?? 0), pos: [Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)] } satisfies DamageEvent);
  };
  /** what hurt us last, when it was in the last 3 s (a player knows what hit them: a fall, a wall, fire, hunger) */
  get recentDamage(): string | null { return this.lastDamage && this.tickNo - this.lastDamage.tick < COMBAT_TICKS ? this.lastDamage.type : null; }
  /** the team's block reservations when this agent works on a team project (team/worker.ts), else null */
  team: BlockClaims | null = null;
  /** the player we guard (bodyguard role): mobs near them are ours to fight too */
  private ward: string | null = null;
  /** how this agent plays (Human / Expert / Unrestrained): one profile read by every consumer */
  private style: PlayStyle = playStyle();
  private lastHealth: number;
  private onTick = () => this.tick();
  private onHealth = () => {
    if (this.bot.health < this.lastHealth) this.lastHurt = this.tickNo;
    this.lastHealth = this.bot.health;
  };
  private onEnd = () => this.stop('disconnect');
  private onHurt = (e: Entity, source?: Entity) => {
    if (!source) return;
    if (e === this.bot.entity) this.hurtBy = { id: source.id, tick: this.tickNo };
    else if (this.ward && e === this.wardEntity()) this.wardHurtBy = { id: source.id, tick: this.tickNo };
  };
  private onDead = (e: Entity) => { this.dead.add(e.id); };
  private onGone = (e: Entity) => { this.dead.delete(e.id); };
  private onRespawn = () => { this.dead.clear(); };
  /** set from death until we have respawned and settled */
  private death: (DeathEvent & { settleAt: number | null }) | null = null;
  private deathsByTask = new Map<string, number>();
  private onDeath = () => this.handleDeath();
  private onSpawn = () => { if (this.death && this.death.settleAt === null) this.death.settleAt = this.tickNo + RESPAWN_SETTLE_TICKS; };

  /** programs' hands: primitives and conditions over this agent's bot */
  readonly hands: BotHands;

  /** `say`: how a program's `say` reaches chat (the agent's sanitized chat line); default: not at all */
  constructor(private bot: Bot, private loco: Mover, readonly agentId: string = bot.username, say: (text: string) => void = () => {}) {
    super();
    const isDead = (id: number) => this.dead.has(id);
    // what it saw players place (its own work is its own): what tasks must not break as a side effect
    const b = bot as Bot & { built?: BuiltBlocks };
    const built = b.built ??= new BuiltBlocks(bot, agentId);
    const onWork = (w: WorkLog) => { if (w.kind === 'placed') built.own(w.pos, w.block); this.emit('work', w); };
    this.hands = new BotHands(bot, loco as unknown as ProgramMover, { say, isDead, onWork });
    this.arbiter = new Arbiter(agentId, () => worldView(bot, agentId, isDead), makeSkillFactory(bot, loco, { isDead, onAttack: (a: AttackLog) => this.emit('attack', a), style: () => this.style, onWork, hands: this.hands, claims: () => this.team }));
    this.eat = new EatReflex(this.arbiter);
    this.threat = new ThreatReflex(this.arbiter);
    this.sensor = new ThreatSensor(bot, isDead);
    this.lastHealth = bot.health ?? 20;
    bot.on('physicsTick', this.onTick);
    bot.on('health', this.onHealth);
    bot.on('end', this.onEnd);
    bot.on('entityHurt', this.onHurt);
    (bot as unknown as { _client: EventEmitter })._client.on('damage_event', this.onDamage);
    bot.on('entityDead', this.onDead);
    bot.on('entityGone', this.onGone);
    bot.on('respawn', this.onRespawn);
    // before locomotion's own death handler, so tasks are paused rather than failed by "died"
    bot.prependListener('death', this.onDeath);
    bot.on('spawn', this.onSpawn);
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

  /** Switch play style: camera and planning (locomotion), reaction and risk (threat reflex), melee timing and aim (combat skill). Kept through death. */
  setPlayStyle(name: StyleName): void {
    this.style = playStyle(name);
    this.threat.style = this.style;
    if ('setPlayStyle' in this.loco) this.loco.setPlayStyle(this.style);
  }
  get playStyle(): StyleName { return this.style.name; }

  /** Guard a player (bodyguard role) or nobody (null). Kept through death; it is a role, not a task. */
  guard(player: string | null): void { this.ward = player; this.wardHurtBy = null; }
  get guarding(): string | null { return this.ward; }

  /** the guarded player's entity, only if the server is sending it to us (legitimately perceived) */
  private wardEntity(): Entity | null { return this.ward ? this.bot.players[this.ward]?.entity ?? null : null; }

  destroy(): void {
    this.stop('destroy');
    this.hands.destroy();
    this.bot.removeListener('physicsTick', this.onTick);
    this.bot.removeListener('health', this.onHealth);
    this.bot.removeListener('end', this.onEnd);
    this.bot.removeListener('entityHurt', this.onHurt);
    (this.bot as unknown as { _client: EventEmitter })._client.removeListener('damage_event', this.onDamage);
    this.bot.removeListener('entityDead', this.onDead);
    this.bot.removeListener('entityGone', this.onGone);
    this.bot.removeListener('respawn', this.onRespawn);
    this.bot.removeListener('death', this.onDeath);
    this.bot.removeListener('spawn', this.onSpawn);
  }

  private handleDeath(): void {
    const me = this.bot.entity as (Entity & { isInLava?: boolean; isInWater?: boolean }) | undefined;
    const by = this.hurtBy && this.tickNo - this.hurtBy.tick < COMBAT_TICKS ? this.bot.entities[this.hurtBy.id]?.name ?? null : null;
    const cause = by ?? (me?.isInLava ? 'lava' : me?.isInWater && (this.bot.oxygenLevel ?? 20) <= 0 ? 'drowning' : this.recentDamage);
    const p = me?.position;
    this.death = { cause, pos: p ? [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)] : [0, 0, 0], settleAt: null };
    // nothing to fight or eat for any more; what we were asked to do waits until we are back
    for (const t of this.arbiter.tasks()) if (t.source === 'reflex') this.arbiter.cancel(t.id, 'died');
    this.arbiter.pause('died');
    for (const t of this.arbiter.tasks()) this.deathsByTask.set(t.id, (this.deathsByTask.get(t.id) ?? 0) + 1);
    this.loco.stop();
    this.bot.clearControlStates();
    this.hurtBy = null;
    this.emit('died', { cause, pos: this.death.pos } satisfies DeathEvent);
  }

  private afterRespawn(): void {
    const d = this.death!;
    this.death = null;
    const { resume, abandon } = planAfterRespawn(this.arbiter.tasks(), worldView(this.bot, this.agentId), this.deathsByTask);
    for (const a of abandon) this.arbiter.cancel(a.task.id, a.reason);
    for (const id of this.deathsByTask.keys()) if (!this.arbiter.find((t) => t.id === id)) this.deathsByTask.delete(id);
    this.lastHurt = -1_000;
    this.arbiter.unpause();
    this.emit('respawned', { cause: d.cause, pos: d.pos, resumed: resume, abandoned: abandon } satisfies RespawnEvent);
  }

  private tick(): void {
    this.tickNo++;
    if (!this.bot.entity) return;
    if (this.death) {
      if (this.death.settleAt !== null && this.tickNo >= this.death.settleAt) this.afterRespawn();
      else return;
    }
    const hurtRecently = this.tickNo - this.lastHurt < COMBAT_TICKS;
    const hurtBy = this.hurtBy && this.tickNo - this.hurtBy.tick < COMBAT_TICKS ? this.hurtBy.id : null;
    const wardHurtBy = this.wardHurtBy && this.tickNo - this.wardHurtBy.tick < COMBAT_TICKS ? this.wardHurtBy.id : null;
    const ward = this.wardEntity();
    this.threat.tick({ threats: this.sensor.scan(ward && ward.position.distanceTo(this.bot.entity.position) <= 24 ? ward : null), health: this.bot.health ?? 20, hurtBy, hurtRecently, wardHurtBy });
    this.eat.tick({ food: this.bot.food, hasFood: bestFood(this.bot) !== null, inCombat: this.inCombat, moving: this.loco.state === 'moving' });
    this.arbiter.tick();
    // in a fight the camera flicks to threats faster (the baseline mover has no camera of its own)
    const alert = this.inCombat;
    if (alert !== this.alert && 'setAlert' in this.loco) { this.alert = alert; this.loco.setAlert(alert); }
  }
}

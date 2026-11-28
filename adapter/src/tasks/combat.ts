/**
 * Combat (A3, slice S1 T2): perceiving hostile mobs, deciding what to fight, and melee as a bounded
 * skill on the arbiter. No language model anywhere on this path.
 *
 * - `perceiveThreats` lists hostile mobs the server sent us, with distance and line of sight (an
 *   occluded mob is only engaged when it is on top of us or just hurt us).
 * - `ThreatReflex` submits one combat task at a time in the `reflex:combat` slot: `defeat` (fight
 *   it) or, at low health, `away_from` (get clear). Target choice prefers whoever hurt us and close
 *   creepers, with hysteresis so it doesn't flip between two zombies.
 * - `CombatSkill` closes in through locomotion (still the only writer of keys and camera), strikes
 *   at full attack charge when the target is in reach and in front of us, and backs off from
 *   creepers after each hit (hit-and-run) or when one starts to swell.
 * - Friendly fire: players are never targets, and when a player stands inside a sword's sweep zone
 *   around the target the skill strikes below 90% charge, which vanilla never sweeps (Player.attack:
 *   sweeping needs attack strength > 0.9).
 */
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { wrap, yawTo } from '../locomotion/motion.ts';
import { PRIORITY, type Arbiter, type Channel, type Skill, type SkillCtl, type TaskEvent } from './arbiter.ts';
import type { GoalSpec } from './goals.ts';
import { playStyle, type PlayStyle } from '../playstyle.ts';

/** Mobs we fight on sight (melee-able, always hostile at night). Endermen, piglins etc. are neutral: never provoked. */
export const HOSTILE = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'spider', 'cave_spider',
  'creeper', 'witch', 'silverfish', 'slime', 'magma_cube', 'vindicator', 'pillager', 'evoker', 'vex', 'phantom',
]);
const RANGED = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'witch']);
export const REACH = 2.95; // vanilla client entity reach is 3.0 blocks, eye to hitbox
export const ENGAGE = 12;
export const ENGAGE_RANGED = 16;
export const DISENGAGE = 20; // a target this far away is left alone
export const SLOT = 'reflex:combat';
/** a creeper this close preempts any other target (it starts to swell at 3 blocks) */
export const CREEPER_FIRST = 6;
/** a fight with no hit and no step closer for this long is given up (a witch on a hut, a mob across water) */
export const NO_PROGRESS_TICKS = 200;
/** after giving up for no progress, that mob is left alone this long (a short retry would just get stuck again) */
export const NO_PROGRESS_IGNORE_TICKS = 1200;

/**
 * wardDist: distance from the mob to the player we guard (bodyguard role), when we can see them.
 * passive: a hostile-type mob that won't start a fight (a spider in daylight); left alone unless it hurts us or our ward.
 */
export interface Threat { id: number; name: string; dist: number; dy: number; visible: boolean; wardDist?: number; passive?: boolean }

export function engageRange(name: string): number { return RANGED.has(name) ? ENGAGE_RANGED : ENGAGE; }

/**
 * What to fight now. Keeps the current target while it is still a reasonable choice (within 3
 * blocks of the best score), so two mobs at similar range don't make it turn back and forth.
 * Guarding someone (bodyguard), a mob counts as close when it is close to them or to us, and one
 * that hurt them is preferred like one that hurt us (`wardHurtBy`).
 */
export function chooseTarget(threats: Threat[], currentId: number | null, hurtBy: number | null, ignore: ReadonlySet<number> = new Set(), wardHurtBy: number | null = null): Threat | null {
  const ok = (t: Threat) => !ignore.has(t.id) && Math.abs(t.dy) <= 6;
  const near = (t: Threat) => Math.min(t.dist, t.wardDist ?? Infinity);
  const hurt = (t: Threat) => t.id === hurtBy || t.id === wardHurtBy;
  const cands = threats.filter((t) => ok(t) && (!t.passive || hurt(t)) && near(t) <= engageRange(t.name) && (t.visible || t.dist < 4 || hurt(t)));
  const cur = threats.find((t) => t.id === currentId && ok(t) && t.dist <= DISENGAGE);
  if (cur && !cands.includes(cur)) cands.push(cur);
  if (!cands.length) return null;
  // a creeper closing in comes first, whatever we were fighting: it is the mob that can kill us.
  // Hysteresis: once on a creeper, stay on it until it is 2 blocks further out (hit-and-run backs off to 7.5)
  if (cur?.name === 'creeper' && near(cur) < CREEPER_FIRST + 2) return cur;
  const creeper = cands.filter((t) => t.name === 'creeper' && near(t) < CREEPER_FIRST).sort((x, y) => near(x) - near(y))[0];
  if (creeper) return creeper;
  const score = (t: Threat) => near(t) - (hurt(t) ? 4 : 0) - (t.name === 'creeper' && near(t) < 5 ? 3 : 0);
  let best = cands[0]!;
  for (const t of cands) if (score(t) < score(best)) best = t;
  if (cur && score(cur) <= score(best) + 3) return cur;
  return best;
}

export interface ThreatInputs {
  threats: Threat[];
  health: number;
  /** entity id of whoever hurt us in the last 3 s, if we saw it */
  hurtBy: number | null;
  /** entity id of whoever hurt the player we guard in the last 3 s, if we saw it */
  wardHurtBy?: number | null;
  hurtRecently: boolean;
}

export class ThreatReflex {
  private tickNo = 0;
  private holdUntil = 0;
  private holdSelfDefenceAt = 0;
  private fleeing = false;
  private ignore = new Map<number, number>(); // entity id -> tick until which we leave it alone
  /** entity id -> tick it was first perceived (reaction time: not a target until `reactionTicks` later) */
  private seen = new Map<number, number>();
  /** the agent's play style: reaction time and retreat thresholds */
  style: PlayStyle = playStyle();
  constructor(private arbiter: Arbiter) {
    // a fight that failed (unreachable target, say) is not retried against that mob for 10 s
    arbiter.on('task', (e: TaskEvent) => {
      if (e.task.slot !== SLOT || e.type !== 'failed') return;
      const g = e.task.goal;
      if (g.kind === 'defeat' || g.kind === 'away_from') this.ignore.set(g.entityId, this.tickNo + (e.task.reason === 'no_progress' ? NO_PROGRESS_IGNORE_TICKS : 200));
    });
  }

  /** After a player's "stop": no new fights for `ticks`, except self-defence once 1 s has passed. */
  hold(ticks: number): void { this.holdUntil = this.tickNo + ticks; this.holdSelfDefenceAt = this.tickNo + 20; }

  tick(i: ThreatInputs): void {
    this.tickNo++;
    // perception doesn't pause during a hold: a mob seen while held is already noticed afterwards
    const reacting = reactingTo(this.seen, i.threats, this.tickNo, this.style.reactionTicks);
    if (this.tickNo < this.holdUntil && !(i.hurtRecently && this.tickNo >= this.holdSelfDefenceAt)) return;
    for (const [id, until] of this.ignore) if (until <= this.tickNo) this.ignore.delete(id);
    const active = this.arbiter.find((t) => t.slot === SLOT);
    const ag = active?.goal as Extract<GoalSpec, { entityId: number }> | undefined;
    const ignore = new Set(this.ignore.keys());
    for (const id of reacting) if (id !== ag?.entityId) ignore.add(id);
    const target = chooseTarget(i.threats, ag?.entityId ?? null, i.hurtBy, ignore, i.wardHurtBy ?? null);
    if (!target) {
      if (active && ag?.kind === 'defeat') this.arbiter.cancel(active.id, 'disengage');
      return;
    }
    if (i.health <= this.style.retreatHp) this.fleeing = true;
    else if (i.health >= this.style.recoverHp) this.fleeing = false;
    const kind = this.fleeing ? 'away_from' : 'defeat';
    if (active && ag?.kind === kind && ag.entityId === target.id) return;
    const goal: GoalSpec = kind === 'defeat'
      ? { kind: 'defeat', entityId: target.id, mob: target.name }
      : { kind: 'away_from', entityId: target.id, mob: target.name, distance: engageRange(target.name) + 2 };
    this.arbiter.submit(goal, { priority: kind === 'defeat' ? PRIORITY.reflex + 5 : PRIORITY.safety, source: 'reflex', slot: SLOT });
  }
}

/**
 * Reaction time: records when each threat was first perceived (it drops out of `seen` once it is no
 * longer perceived, so a mob that comes back is noticed afresh) and returns the ids still inside
 * their reaction window. Mutates `seen`.
 */
export function reactingTo(seen: Map<number, number>, threats: readonly Threat[], tick: number, reactionTicks: number): number[] {
  const now = new Set<number>();
  const out: number[] = [];
  for (const t of threats) {
    now.add(t.id);
    if (!seen.has(t.id)) seen.set(t.id, tick);
    if (tick - seen.get(t.id)! < reactionTicks) out.push(t.id);
  }
  for (const id of seen.keys()) if (!now.has(id)) seen.delete(id);
  return out;
}

// ---- perception ---------------------------------------------------------------------------------

const EYE = 1.62;

function solidAt(bot: Bot, x: number, y: number, z: number): boolean {
  const b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), false) as unknown as { boundingBox?: string } | null;
  return b?.boundingBox === 'block';
}

/** Straight line from our eyes to the mob's upper body is free of full blocks (sampled every 0.25). */
export function lineOfSight(bot: Bot, e: Entity): boolean {
  const a = bot.entity.position.offset(0, EYE, 0);
  const b = e.position.offset(0, (e.height ?? 1.8) * 0.8, 0);
  const d = a.distanceTo(b);
  const n = Math.ceil(d / 0.25);
  for (let k = 1; k < n; k++) {
    const f = k / n;
    if (solidAt(bot, a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f)) return false;
  }
  return true;
}

/** Hostile mobs the server has sent us within 24 blocks. LOS is recomputed every 5 ticks per mob. */
export class ThreatSensor {
  private los = new Map<number, { tick: number; ok: boolean }>();
  private tickNo = 0;
  constructor(private bot: Bot, private isDead: (id: number) => boolean) {}
  /** ward: the player we guard, if we can see them; each threat then carries its distance to them */
  scan(ward: Entity | null = null): Threat[] {
    this.tickNo++;
    const me = this.bot.entity?.position;
    if (!me) return [];
    const out: Threat[] = [];
    for (const e of Object.values(this.bot.entities)) {
      if (e === this.bot.entity || !e.name || !HOSTILE.has(e.name) || this.isDead(e.id)) continue;
      const dist = e.position.distanceTo(me);
      if (dist > 24) continue;
      let l = this.los.get(e.id);
      if (!l || this.tickNo - l.tick >= 5) { l = { tick: this.tickNo, ok: lineOfSight(this.bot, e) }; this.los.set(e.id, l); }
      out.push({ id: e.id, name: e.name, dist, dy: e.position.y - me.y, visible: l.ok, ...(ward ? { wardDist: e.position.distanceTo(ward.position) } : {}), ...(this.passive(e) ? { passive: true } : {}) });
    }
    if (this.tickNo % 100 === 0) for (const id of this.los.keys()) if (!this.bot.entities[id]) this.los.delete(id);
    return out;
  }

  /** vanilla spiders only start a fight in the dark: by day under open sky (or by a bright light) they are neutral */
  private passive(e: Entity): boolean {
    if (e.name !== 'spider') return false;
    const t = this.bot.time?.timeOfDay ?? 0;
    const day = t < 12_500 || t >= 23_500;
    const b = this.bot.blockAt(e.position.offset(0, 0.5, 0).floored()) as unknown as { skyLight?: number; light?: number } | null;
    return (day && (b?.skyLight ?? 15) >= 12) || (b?.light ?? 0) >= 12;
  }
}

// ---- melee --------------------------------------------------------------------------------------

/** Attack speed per weapon (vanilla attribute), as ticks for a full charge: ceil(20 / speed). */
const WEAPONS: Array<[string, number, number]> = [
  // name, damage, ticks to full charge
  ['netherite_sword', 8, 13], ['diamond_sword', 7, 13], ['iron_sword', 6, 13], ['stone_sword', 5, 13], ['golden_sword', 4, 13], ['wooden_sword', 4, 13],
  ['netherite_axe', 10, 20], ['diamond_axe', 9, 20], ['iron_axe', 9, 23], ['stone_axe', 9, 25], ['golden_axe', 7, 20], ['wooden_axe', 7, 25],
];
const HAND_TICKS = 5;
/** Below 90% charge vanilla never sweeps; 8 ticks into a sword's 12.5 is 68%, safe against a +-2 tick drift with the server. */
const NO_SWEEP_TICKS = 8;

export function weaponTicks(name: string | undefined): number { return WEAPONS.find((w) => w[0] === name)?.[2] ?? HAND_TICKS; }

/** Best melee weapon in the inventory by damage per second (a sword beats an axe of the same tier). */
export function bestWeapon(bot: Bot) {
  let best: ReturnType<Bot['inventory']['items']>[number] | null = null, bestDps = 0;
  for (const it of bot.inventory.items()) {
    const w = WEAPONS.find((x) => x[0] === it.name);
    if (!w) continue;
    const dps = w[1] / w[2];
    if (dps > bestDps) { best = it; bestDps = dps; }
  }
  return best;
}

/** Distance from our eyes to the nearest point of the entity's hitbox (what vanilla reach measures). */
export function reachTo(me: Vec3, e: Entity): number {
  const hw = (e.width ?? 0.6) / 2, h = e.height ?? 1.8;
  const ex = me.x, ey = me.y + EYE, ez = me.z;
  const cx = Math.max(e.position.x - hw, Math.min(ex, e.position.x + hw));
  const cy = Math.max(e.position.y, Math.min(ey, e.position.y + h));
  const cz = Math.max(e.position.z - hw, Math.min(ez, e.position.z + hw));
  return Math.hypot(ex - cx, ey - cy, ez - cz);
}

/**
 * A player a sweep could hit: vanilla sweeps every living entity whose box touches the target's box
 * inflated by 1 block horizontally (and within 3 blocks of us). Box test per axis, with a margin for
 * movement between our check and the server's.
 */
export function sweepRisk(target: { x: number; z: number; width: number }, players: Array<{ x: number; z: number }>): boolean {
  const r = 1 + target.width / 2 + 0.3 + 0.4; // inflation + target half-width + player half-width + margin
  return players.some((p) => Math.abs(p.x - target.x) < r && Math.abs(p.z - target.z) < r);
}

export interface AttackLog { tick: number; targetId: number; target: string; charge: number; sweepGuard: boolean }

export type CombatMover = {
  follow(entity: Entity, opts?: { distance?: number; backoff?: number }): void;
  goTo(target: Vec3, opts?: { range?: number }): void;
  stop(): void;
  on(ev: string, fn: (...a: never[]) => void): unknown;
  removeListener(ev: string, fn: (...a: never[]) => void): unknown;
  state: string;
};

/**
 * Fight (or get clear of) one entity. `fight`: close in and strike; creepers get hit-and-run.
 * `flee`: keep moving away until the arbiter sees the goal distance met.
 */
export class CombatSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  private t = 0;
  private lastSwing = -100;
  private equipping = false;
  private ctl: SkillCtl | null = null;
  private off: (() => void) | null = null;
  private phase: 'close' | 'back' | 'flee' = 'close';
  private phaseAt = 0;
  private moveFails = 0;
  private reissue = false;
  /** closest reach to the target so far, and the tick of the last hit or step closer (fight mode) */
  private bestReach = Infinity;
  private progressAt = 0;
  private lastHit = -100;

  constructor(
    private bot: Bot,
    private loco: CombatMover,
    private targetId: number,
    private mode: 'fight' | 'flee',
    private isDead: (id: number) => boolean,
    private onAttack?: (a: AttackLog) => void,
    private style: () => PlayStyle = () => playStyle(),
  ) {}

  private target(): Entity | null {
    const e = this.bot.entities[this.targetId];
    return e && !this.isDead(e.id) ? e : null;
  }

  start(ctl: SkillCtl): void {
    this.ctl = ctl;
    const e = this.target();
    if (!e) { ctl.done(); return; }
    if (e.type === 'player') { ctl.fail('refuse_player'); return; }
    const onFailed = (reason: string) => {
      if (reason === 'target_lost') { ctl.done(); return; } // the arbiter checks whether it is really gone
      if (reason === 'died') { ctl.fail('died'); return; }
      // a retreat or approach that can't be planned: try another direction a few times
      if (++this.moveFails <= 4) { this.reissue = true; return; }
      ctl.fail(reason);
    };
    const onArrived = () => { if (this.phase !== 'close') this.reissue = true; };
    this.loco.on('failed', onFailed as never);
    this.loco.on('arrived', onArrived as never);
    this.off = () => { this.loco.removeListener('failed', onFailed as never); this.loco.removeListener('arrived', onArrived as never); };
    if (this.mode === 'fight') void this.equipWeapon();
    this.enter(this.mode === 'flee' ? 'flee' : 'close', e);
  }

  suspend(): void { this.off?.(); this.off = null; this.loco.stop(); }
  cancel(): void { this.suspend(); }

  tick(): void {
    this.t++;
    const e = this.target();
    if (!e) { this.ctl?.done(); return; }
    const me = this.bot.entity.position;
    const dist = Math.hypot(e.position.x - me.x, e.position.z - me.z);
    const creeper = e.name === 'creeper';
    const swelling = creeper && Number((e.metadata as unknown[])[16] ?? -1) > 0;
    const inPhase = this.t - this.phaseAt;
    if (this.reissue) { this.reissue = false; this.enter(this.phase, e); return; }
    if (this.mode === 'fight') {
      const r = reachTo(me, e);
      // only closing in counts: backing off from a creeper is not stalling
      if (this.phase !== 'close' || r < this.bestReach - 1 || this.lastHit > this.progressAt) { this.bestReach = Math.min(this.bestReach, r); this.progressAt = this.t; }
      // can't get at it: give the body back (the reflex leaves this mob alone for a while)
      if (this.t - this.progressAt > NO_PROGRESS_TICKS) { this.ctl?.fail('no_progress'); return; }
    }
    switch (this.phase) {
      case 'close':
        // a creeper that starts to hiss while our weapon isn't ready: get out of the blast first
        if (creeper && swelling && dist < 4.5 && this.t - this.lastSwing < this.swingReady()) { this.enter('back', e); return; }
        if (this.tryAttack(e) && creeper) this.enter('back', e);
        return;
      case 'back':
        if (inPhase % 10 === 0 && dist < 6) this.enter('back', e);
        else if (dist >= 7.5 && !swelling && inPhase >= 20) this.enter('close', e);
        return;
      case 'flee':
        if (inPhase % 20 === 0 && dist < 8) this.enter('flee', e);
        return;
    }
  }

  private enter(phase: CombatSkill['phase'], e: Entity): void {
    this.phase = phase;
    this.phaseAt = this.t;
    if (phase === 'close') this.bestReach = Infinity; // closing in again counts afresh
    if (phase === 'close') {
      // keep a mob at arm's length: hold at 2.4, step back inside 1.9 (zombies hit from ~1.4)
      if (e.name === 'creeper') this.loco.follow(e, { distance: 2.2, backoff: 0 });
      else this.loco.follow(e, { distance: 2.4, backoff: 1.9 });
    } else {
      const p = retreatPoint(this.bot, e, phase === 'back' ? 8 : 10, this.moveFails);
      this.loco.goTo(p, { range: 1.5 });
    }
  }

  /** Strike if the target is in reach, in front of us and our charge is right. Returns true if we attacked. */
  private tryAttack(e: Entity): boolean {
    if (this.equipping) return false;
    const me = this.bot.entity;
    if (reachTo(me.position, e) > REACH) return false;
    const face = yawTo(me.position.x, me.position.z, e.position.x, e.position.z);
    const st = this.style();
    if (Math.abs(wrap(me.yaw - face)) > st.aimTolerance && Math.hypot(e.position.x - me.position.x, e.position.z - me.position.z) > 1) return false;
    const held = this.bot.heldItem?.name;
    const full = weaponTicks(held);
    const ready = this.swingReady();
    const since = this.t - this.lastSwing;
    const others = Object.values(this.bot.players).filter((p) => p.entity && p.entity !== me).map((p) => ({ x: p.entity.position.x, z: p.entity.position.z }));
    const guard = Boolean(held?.endsWith('_sword')) && sweepRisk({ x: e.position.x, z: e.position.z, width: e.width ?? 0.6 }, others);
    if (guard) {
      if (since > NO_SWEEP_TICKS + 1) { this.bot.swingArm('right'); this.lastSwing = this.t; return false; } // resets the server's charge
      if (since < NO_SWEEP_TICKS) return false;
    } else if (since < ready) return false;
    this.bot.attack(e);
    this.lastSwing = this.lastHit = this.t;
    this.onAttack?.({ tick: this.t, targetId: e.id, target: e.name ?? '?', charge: +Math.min(1, (since + 0.5) / (full - 0.5)).toFixed(2), sweepGuard: guard });
    return true;
  }

  /** Ticks after a swing until the next one: full charge plus the play style's lateness. */
  private swingReady(): number { return weaponTicks(this.bot.heldItem?.name) + this.style().swingLateTicks; }

  private async equipWeapon(): Promise<void> {
    const w = bestWeapon(this.bot);
    if (!w || this.bot.heldItem?.name === w.name) return;
    this.equipping = true;
    try { await this.bot.equip(w, 'hand'); } catch { /* fight with what we hold */ }
    this.equipping = false;
    this.lastSwing = this.t; // changing item resets the attack charge
  }
}

/** A walkable point `dist` blocks away from the entity, trying the straight-away direction first, then fanning out. */
export function retreatPoint(bot: Bot, from: Entity, dist: number, rotate = 0): Vec3 {
  const me = bot.entity.position;
  const away = yawTo(from.position.x, from.position.z, me.x, me.z); // yaw pointing from the mob to us
  const offsets = [0, 45, -45, 90, -90, 135, -135].map((d) => (d * Math.PI) / 180);
  let best: Vec3 | null = null, bestLen = 0;
  for (let i = 0; i < offsets.length; i++) {
    const yaw = away + offsets[(i + rotate) % offsets.length]!;
    const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
    let len = 0;
    for (let k = 1; k <= dist; k++) {
      const x = me.x + dx * k, z = me.z + dz * k;
      if (solidAt(bot, x, me.y + 0.5, z) || solidAt(bot, x, me.y + 1.5, z) || !solidAt(bot, x, me.y - 0.5, z)) break;
      len = k;
    }
    if (len >= dist) return new Vec3(me.x + dx * len, me.y, me.z + dz * len);
    if (len > bestLen) { bestLen = len; best = new Vec3(me.x + dx * len, me.y, me.z + dz * len); }
  }
  // boxed in: the planner may still find a way round
  if (!best || bestLen < 2) { const dx = -Math.sin(away), dz = -Math.cos(away); return new Vec3(me.x + dx * dist, me.y, me.z + dz * dist); }
  return best;
}

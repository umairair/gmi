/**
 * Skills: bounded executors for goals, on top of the locomotion controller (which
 * stays the only writer of movement keys and camera) and mineflayer's item use.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { Locomotion } from '../locomotion/controller.ts';
import type { BaselineLocomotion } from '../locomotion/baseline.ts';
import type { Channel, Skill, SkillCtl, SkillFactory, TaskRecord } from './arbiter.ts';
import type { WorldView } from './goals.ts';
import { CombatSkill, type AttackLog, type CombatMover } from './combat.ts';
import type { PlayStyle } from '../playstyle.ts';
import { GatherSkill, inventory, type WorkLog, type WorkMover } from './gather.ts';
import { ProgramFailure, ProgramSkill } from '../act/interpreter.ts';
import { CoMineSkill } from './comine.ts';
import type { BotHands } from '../act/hands.ts';
import type { BlockClaims } from '../team/coordinator.ts';

export type Mover = Locomotion | BaselineLocomotion;

/** Wraps one locomotion intent; `issue` (re)starts it from the current world state. */
class MoveSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look'];
  readonly selfCompleting: boolean;
  private off: (() => void) | null = null;
  constructor(private loco: Mover, private issue: (ctl: SkillCtl) => boolean, private completes: boolean) { this.selfCompleting = completes; }
  start(ctl: SkillCtl): void {
    const onArrived = () => { if (this.completes) ctl.done(); };
    const onFailed = (reason: string) => ctl.fail(reason);
    this.loco.on('arrived', onArrived);
    this.loco.on('failed', onFailed);
    this.off = () => { this.loco.removeListener('arrived', onArrived); this.loco.removeListener('failed', onFailed); };
    if (!this.issue(ctl)) this.release();
  }
  suspend(): void { this.release(); this.loco.stop(); }
  cancel(): void { this.suspend(); }
  private release(): void { this.off?.(); this.off = null; }
}

/**
 * A walk to a place or a player that, when walking can't get there (out of a pit, past a wall, up a
 * ledge, over a gap), digs and places the way through the agent's hands (act/travel.ts).
 */
class TravelSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'look', 'hands'];
  readonly selfCompleting = true;
  private off: (() => void) | null = null;
  private run: { cancelled: boolean } | null = null;
  constructor(private loco: Mover, private hands: BotHands, private issue: (ctl: SkillCtl) => boolean, private target: () => Vec3 | null, private range: number) {}
  start(ctl: SkillCtl): void {
    const run = { cancelled: false };
    this.run = run;
    const stopped = () => run.cancelled || ctl.token.cancelled;
    const onArrived = () => { this.release(); ctl.done(); };
    const onFailed = (reason: string) => {
      this.release();
      const t = this.target();
      if (!t) { ctl.fail(reason); return; }
      void this.hands.travel(() => this.target() ?? t, this.range, stopped).then(
        () => { if (!stopped()) ctl.done(); },
        (e: Error) => { if (!stopped()) ctl.fail(e instanceof ProgramFailure ? e.message : `travel: ${e.message}`); },
      );
    };
    this.loco.on('arrived', onArrived);
    this.loco.on('failed', onFailed);
    this.off = () => { this.loco.removeListener('arrived', onArrived); this.loco.removeListener('failed', onFailed); };
    if (!this.issue(ctl)) this.release();
  }
  suspend(): void { this.release(); if (this.run) this.run.cancelled = true; this.hands.release(); }
  cancel(): void { this.suspend(); }
  private release(): void { this.off?.(); this.off = null; }
}

/**
 * Eat the best food we carry. Stops moving to eat (prismarine-physics doesn't model the item-use
 * slowdown, so moving while eating would desync our movement predictions), puts the previous item
 * back in hand afterwards.
 */
class EatSkill implements Skill {
  readonly channels: readonly Channel[] = ['move', 'hands'];
  private previous: string | null = null;
  private eating = false;
  constructor(private bot: Bot, private loco: Mover, private atLeast: number) {}
  start(ctl: SkillCtl): void {
    const first = bestFood(this.bot);
    if (!first) { ctl.fail('no_food'); return; }
    this.loco.stop();
    const held = this.bot.heldItem;
    this.previous = held && !(this.bot.registry as unknown as { foodsByName: Record<string, unknown> }).foodsByName[held.name] ? held.name : null;
    this.eating = true;
    void (async () => {
      try {
        // keep eating until the goal is met or the food runs out (one bread from 3 isn't "fed")
        for (let food: typeof first | null = first; food && this.bot.food < this.atLeast; food = bestFood(this.bot)) {
          if (this.bot.heldItem?.name !== food.name) await this.bot.equip(food, 'hand');
          if (ctl.token.cancelled) return;
          await this.bot.consume();
          if (ctl.token.cancelled) return;
        }
        this.eating = false;
        await this.restoreHand();
        ctl.done();
      } catch (err) {
        if (!ctl.token.cancelled) ctl.fail(`eat: ${(err as Error).message}`);
      }
    })();
  }
  suspend(): void {
    if (this.eating) { try { this.bot.deactivateItem(); } catch { /* not using */ } this.eating = false; }
    void this.restoreHand();
  }
  cancel(): void { this.suspend(); }
  private async restoreHand(): Promise<void> {
    const name = this.previous;
    this.previous = null;
    if (!name) return;
    const it = this.bot.inventory.items().find((i) => i.name === name);
    if (it) try { await this.bot.equip(it, 'hand'); } catch { /* best effort */ }
  }
}

const AVOID_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew', 'chorus_fruit']);

/** Highest food points among safe foods we carry (raw chicken, rotten flesh etc. only as a human would: never, for now). */
export function bestFood(bot: Bot) {
  const foods = (bot.registry as unknown as { foodsByName: Record<string, { foodPoints: number }> }).foodsByName;
  let best: ReturnType<Bot['inventory']['items']>[number] | null = null, bestPts = 0;
  for (const it of bot.inventory.items()) {
    const f = foods[it.name];
    if (!f || AVOID_FOOD.has(it.name)) continue;
    if (f.foodPoints > bestPts) { best = it; bestPts = f.foodPoints; }
  }
  return best;
}

export interface SkillDeps {
  /** the server told us this entity died (it lingers ~1 s for the death animation) */
  isDead: (id: number) => boolean;
  onAttack?: (a: AttackLog) => void;
  /** the agent's current play style (read at each swing, so a change applies mid-fight) */
  style?: () => PlayStyle;
  /** blocks mined, items crafted, blocks placed (logs and scenario checks) */
  onWork?: (w: WorkLog) => void;
  /** the agent's program environment (one per agent); without it, program goals fail no_skill */
  hands?: BotHands;
  /** this agent's view of its team's block reservations (team/coordinator.ts), when it works in one */
  claims?: () => BlockClaims | null;
}

export function makeSkillFactory(bot: Bot, loco: Mover, deps: SkillDeps = { isDead: () => false }): SkillFactory {
  return (task: Readonly<TaskRecord>): Skill | null => {
    const g = task.goal;
    switch (g.kind) {
      case 'near_player':
        if (deps.hands) {
          return new TravelSkill(loco, deps.hands, (ctl) => {
            const ent = bot.players[g.player]?.entity;
            if (!ent) { ctl.fail('target_lost'); return false; }
            loco.approach(ent, { distance: Math.max(1.5, g.distance - 1) });
            return true;
          }, () => bot.players[g.player]?.entity?.position.clone() ?? null, Math.max(1.5, g.distance - 1));
        }
      // falls through: without hands it only walks
      case 'follow':
        return new MoveSkill(loco, (ctl) => {
          const ent = bot.players[g.player]?.entity;
          if (!ent) { ctl.fail('target_lost'); return false; }
          if (g.kind === 'follow') loco.follow(ent, { distance: g.distance });
          else loco.approach(ent, { distance: Math.max(1.5, g.distance - 1) }); // stop inside the goal's radius
          return true;
        }, g.kind === 'near_player');
      case 'at': {
        const [x, y, z] = g.pos;
        const range = Math.max(0.6, g.range - 0.4);
        const issue = () => { loco.goTo(new Vec3(x, g.xz ? bot.entity.position.y : y, z), { range, xz: g.xz }); return true; };
        // a column (xz) goal has no height to dig to: it only walks
        if (deps.hands && !g.xz) return new TravelSkill(loco, deps.hands, issue, () => new Vec3(x, y, z), range);
        return new MoveSkill(loco, issue, true);
      }
      case 'fed':
        return new EatSkill(bot, loco, g.atLeast);
      case 'mine_with':
        return new CoMineSkill(bot, loco as unknown as WorkMover, g.player, deps.onWork);
      case 'have':
        return new GatherSkill(bot, loco as unknown as WorkMover, g.item, g.count, deps.onWork, deps.claims?.(), deps.hands ? (t, r, s) => deps.hands!.travel(t, r, s) : undefined);
      case 'program':
        return deps.hands ? new ProgramSkill(g.program, deps.hands) : null;
      case 'sequence':
        return null; // the arbiter runs its steps as child tasks; it never asks for a skill
      case 'defeat':
      case 'away_from':
        return new CombatSkill(bot, loco as unknown as CombatMover, g.entityId, g.kind === 'defeat' ? 'fight' : 'flee', deps.isDead, deps.onAttack, deps.style);
    }
  };
}

export function worldView(bot: Bot, agentId: string, isDead: (id: number) => boolean = () => false): WorldView {
  const inv = inventory(bot);
  const p = bot.entity?.position;
  return {
    agentId,
    pos: p ? [p.x, p.y, p.z] : [0, 0, 0],
    food: bot.food ?? 20,
    health: bot.health ?? 20,
    inventory: inv,
    playerPos: (name) => { const e = bot.players[name]?.entity; return e ? [e.position.x, e.position.y, e.position.z] : null; },
    entityPos: (id) => { const e = bot.entities[id]; return e && !isDead(id) ? [e.position.x, e.position.y, e.position.z] : null; },
  };
}

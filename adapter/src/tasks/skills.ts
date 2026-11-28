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
import { ProgramSkill } from '../act/interpreter.ts';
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
      case 'follow':
      case 'near_player':
        return new MoveSkill(loco, (ctl) => {
          const ent = bot.players[g.player]?.entity;
          if (!ent) { ctl.fail('target_lost'); return false; }
          if (g.kind === 'follow') loco.follow(ent, { distance: g.distance });
          else loco.approach(ent, { distance: Math.max(1.5, g.distance - 1) }); // stop inside the goal's radius
          return true;
        }, g.kind === 'near_player');
      case 'at': {
        const [x, y, z] = g.pos;
        return new MoveSkill(loco, () => {
          loco.goTo(new Vec3(x, g.xz ? bot.entity.position.y : y, z), { range: Math.max(0.6, g.range - 0.4), xz: g.xz });
          return true;
        }, true);
      }
      case 'fed':
        return new EatSkill(bot, loco, g.atLeast);
      case 'mine_with':
        return new CoMineSkill(bot, loco as unknown as WorkMover, g.player, deps.onWork);
      case 'have':
        return new GatherSkill(bot, loco as unknown as WorkMover, g.item, g.count, deps.onWork, deps.claims?.());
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

/**
 * Reference implementation: stock mineflayer-pathfinder executor, configured as the original
 * agent was (sprinting allowed, no digging). Kept only for side-by-side measurement.
 */
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { Vec3 } from 'vec3';
import type { LocoState } from './controller.ts';

const { pathfinder, Movements, goals } = pathfinderPkg;

export class BaselineLocomotion extends EventEmitter {
  state: LocoState = 'idle';
  constructor(private bot: Bot) {
    super();
    if (!(bot as unknown as { pathfinder?: unknown }).pathfinder) bot.loadPlugin(pathfinder);
    const m = new Movements(bot);
    m.allowSprinting = true;
    m.canDig = false;
    bot.pathfinder.setMovements(m);
    bot.on('goal_reached', () => { if (this.state === 'moving') { this.state = 'arrived'; this.emit('arrived'); } });
    bot.on('path_update', (r) => {
      this.emit('plan', { status: r.status, nodes: r.path.length, ms: +r.time.toFixed(1), visited: r.visitedNodes });
      if (r.status === 'noPath' && r.path.length === 0 && this.state === 'moving') { this.state = 'failed'; this.emit('failed', 'no_path'); }
    });
    bot.on('path_reset', (reason) => this.emit('plan_start', { reason }));
  }
  goTo(target: Vec3, opts: { range?: number; xz?: boolean } = {}) {
    this.state = 'moving';
    this.bot.pathfinder.setGoal(opts.xz ? new goals.GoalXZ(Math.floor(target.x), Math.floor(target.z)) : new goals.GoalNear(target.x, target.y, target.z, opts.range ?? 1));
  }
  approach(entity: Entity, opts: { distance?: number } = {}) {
    this.state = 'moving';
    const p = entity.position;
    this.bot.pathfinder.setGoal(new goals.GoalNear(p.x, p.y, p.z, Math.round(opts.distance ?? 2)));
  }
  follow(entity: Entity, opts: { distance?: number; backoff?: number } = {}) {
    this.state = 'moving';
    this.bot.pathfinder.setGoal(new goals.GoalFollow(entity, opts.distance ?? 3), true);
  }
  stop() { this.state = 'idle'; this.bot.pathfinder.setGoal(null); this.bot.clearControlStates(); }
  attend(_e: Entity | null, _flick?: boolean) {}
  destroy() { this.stop(); }
}

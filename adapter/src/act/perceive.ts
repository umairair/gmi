/**
 * What the agent can see right now, compactly, for a model's decision: entities and the blocks a
 * player would interact with (containers, workstations, beds, doors...), only those in line of
 * sight, nearest first. Ids and positions here are what programs then refer to. Nothing out of
 * sight is included (no x-ray).
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { lineOfSight } from '../tasks/gather.ts';
import { eyeOf } from './body.ts';

export const NOTABLE = /^(chest|trapped_chest|barrel|ender_chest|\w*shulker_box|crafting_table|furnace|blast_furnace|smoker|\w+_bed|\w+_door|\w+_trapdoor|\w+_fence_gate|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|lever|\w+_button|cauldron|composter|grindstone|stonecutter|smithing_table|loom|cartography_table|fletching_table|lectern|bell|jukebox|hopper|dispenser|dropper)$/;
export const CONTAINER = /^(chest|trapped_chest|barrel|\w*shulker_box)$/;

export interface SeenEntity { id: number; type: string; pos: [number, number, number]; dist: number; name?: string }
export interface SeenBlock { block: string; pos: [number, number, number]; dist: number }

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Visible blocks matching `names` within `range`, nearest first. */
export function visibleBlocks(bot: Bot, names: RegExp, range = 16, max = 10): Block[] {
  const eye = eyeOf(bot);
  const found = bot.findBlocks({ matching: (b) => names.test(b.name), maxDistance: range, count: max * 4 });
  const out: Block[] = [];
  for (const p of found) {
    if (!lineOfSight(bot, eye, p)) continue;
    const b = bot.blockAt(p);
    if (b) out.push(b);
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.position.distanceTo(eye) - b.position.distanceTo(eye));
}

/** Entities and notable blocks in sight. */
export function perceive(bot: Bot, o: { isDead?: (id: number) => boolean; range?: number; max?: number; blocks?: boolean; kinds?: ReadonlySet<string> } = {}): { entities: SeenEntity[]; blocks: SeenBlock[] } {
  const range = o.range ?? 24, max = o.max ?? 10;
  const eye = eyeOf(bot), me = bot.entity.position;
  const entities: SeenEntity[] = [];
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || o.isDead?.(e.id) || (o.kinds && !o.kinds.has(e.type))) continue;
    const d = e.position.distanceTo(me);
    if (d > range) continue;
    const mid = e.position.offset(0, ((e as unknown as { height?: number }).height ?? 1) / 2, 0).floored();
    if (!lineOfSight(bot, eye, mid)) continue;
    const type = e.type === 'player' ? 'player' : e.name ?? 'unknown';
    const item = e.name === 'item' ? (e.getDroppedItem?.()?.name ?? undefined) : undefined;
    entities.push({ id: e.id, type, pos: [r1(e.position.x), r1(e.position.y), r1(e.position.z)], dist: r1(d), ...(e.type === 'player' ? { name: e.username } : item ? { name: item } : {}) });
  }
  entities.sort((a, b) => a.dist - b.dist);
  const blocks = o.blocks === false ? [] : visibleBlocks(bot, NOTABLE, 16, max).map((b): SeenBlock => ({ block: b.name, pos: [b.position.x, b.position.y, b.position.z], dist: r1(b.position.offset(0.5, 0.5, 0.5).distanceTo(eye)) }));
  return { entities: entities.slice(0, max), blocks };
}

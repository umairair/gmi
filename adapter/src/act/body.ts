/**
 * Small physical helpers shared by skills and the program interpreter: walk through locomotion
 * until it arrives, turn the camera onto a point through locomotion's spring, resync the
 * inventory after a craft, and find loaded blocks near us. Locomotion stays the only writer of
 * movement keys and camera.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { pitchTo, wrap, yawTo } from '../locomotion/motion.ts';

/** what these helpers need from locomotion */
export interface WorkMover {
  goTo(target: Vec3, opts?: { range?: number; xz?: boolean }): void;
  stop(): void;
  lookAt?(point: Vec3 | null): void;
  on(ev: string, fn: (...a: never[]) => void): unknown;
  removeListener(ev: string, fn: (...a: never[]) => void): unknown;
}

export const EYE = 1.62;
export const eyeOf = (bot: Bot): Vec3 => bot.entity.position.offset(0, EYE, 0);

/** Walk until locomotion arrives (true), fails (false), `maxTicks` pass or `cancelled()` (false). `start` defaults to a goTo. */
export async function walkTo(bot: Bot, loco: WorkMover, to: Vec3, o: { range: number; xz?: boolean; maxTicks?: number; cancelled: () => boolean; start?: () => void }): Promise<boolean> {
  loco.lookAt?.(null);
  const result = await new Promise<boolean>((resolve) => {
    let ticks = 0;
    const finish = (r: boolean) => { loco.removeListener('arrived', onArrived); loco.removeListener('failed', onFailed); bot.removeListener('physicsTick', onTick); resolve(r); };
    const onArrived = () => finish(true);
    const onFailed = () => finish(false);
    const onTick = () => { if (o.cancelled() || ++ticks > (o.maxTicks ?? 600)) finish(false); };
    loco.on('arrived', onArrived);
    loco.on('failed', onFailed);
    bot.on('physicsTick', onTick);
    if (o.start) o.start(); else loco.goTo(to, { range: o.range, xz: o.xz });
  });
  if (!o.cancelled()) loco.stop();
  return result;
}

/**
 * Turn the camera onto a point (through locomotion's spring); up to `maxTicks` (~1 s). The look point stays set.
 * `tol` (radians): close enough to stop waiting; the default suits a block or entity in reach, a deliberate
 * look or turn asks for less (a sneak-bridge's 85 degrees down is no good at 80).
 */
export async function aimAt(bot: Bot, loco: WorkMover, p: Vec3 | (() => Vec3), cancelled: () => boolean, maxTicks = 20, tol = { yaw: 0.06, pitch: 0.08 }): Promise<void> {
  if (!loco.lookAt) return;
  const at = typeof p === 'function' ? p : () => p;
  for (let i = 0; i < maxTicks && !cancelled(); i++) {
    const q = at();
    loco.lookAt(q);
    const e = bot.entity, eye = eyeOf(bot);
    const dy = Math.abs(wrap(yawTo(eye.x, eye.z, q.x, q.z) - e.yaw));
    const dp = Math.abs(pitchTo(q.x - eye.x, q.y - eye.y, q.z - eye.z) - e.pitch);
    if (dy < tol.yaw && dp < tol.pitch) return;
    await bot.waitForTicks(1);
  }
}

/** Mineflayer's inventory model lags the server after inventory crafting: resync (and clear the 2x2 grid). */
export async function syncInventory(bot: Bot): Promise<void> {
  const b = bot as unknown as { _syncWindow?: (w: unknown) => Promise<void> };
  const sync = async () => { if (b._syncWindow) await Promise.race([b._syncWindow(bot.inventory), bot.waitForTicks(20)]); };
  await sync();
  if ([1, 2, 3, 4].some((i) => bot.inventory.slots[i])) {
    bot.closeWindow(bot.inventory);
    await bot.waitForTicks(2);
    await sync();
  }
}

/**
 * Loaded blocks whose name matches, within `range` of our feet, nearest first (at most `count`).
 * Not mineflayer's `findBlocks`: it walks chunk sections in a diamond and skips the diagonal ones
 * inside the radius (a chest 19 blocks away, two chunks over in x and one in z, was never found;
 * no-skill "kill the spider by the chest", 2026-11-27). Sections are skipped by their palette first.
 * This lists what is loaded, not what is seen: callers check line of sight.
 */
export function blocksWithin(bot: Bot, match: (name: string) => boolean, range: number, count = Infinity): Vec3[] {
  const game = bot.game as unknown as { minY?: number; height?: number };
  const c = bot.entity.position.floored(), minY = game.minY ?? -64, maxY = minY + (game.height ?? 384) - 1;
  const names = bot.registry.blocksByStateId as Record<number, { name: string } | undefined>;
  const hit = (id: number) => { const n = names[id]?.name; return n !== undefined && match(n); };
  const world = bot.world as unknown as { getColumn(x: number, z: number): { sections: Array<{ palette?: number[] | null; data?: { value?: number } } | null> } | null; getBlockStateId(p: Vec3): number };
  const out: Array<{ p: Vec3; d: number }> = [];
  const cur = new Vec3(0, 0, 0);
  const y0 = Math.max(minY, c.y - range), y1 = Math.min(maxY, c.y + range);
  for (let cx = (c.x - range) >> 4; cx <= (c.x + range) >> 4; cx++) {
    for (let cz = (c.z - range) >> 4; cz <= (c.z + range) >> 4; cz++) {
      const col = world.getColumn(cx, cz);
      if (!col) continue;
      for (let sy = (y0 - minY) >> 4; sy <= (y1 - minY) >> 4; sy++) {
        const sec = col.sections[sy];
        if (!sec) continue;
        const pal = sec.palette ?? (typeof sec.data?.value === 'number' ? [sec.data.value] : null);
        if (pal && !pal.some(hit)) continue;
        const by = minY + sy * 16;
        for (let x = cx * 16; x < cx * 16 + 16; x++) for (let y = Math.max(by, y0); y < Math.min(by + 16, y1 + 1); y++) for (let z = cz * 16; z < cz * 16 + 16; z++) {
          const d = Math.hypot(x - c.x, y - c.y, z - c.z);
          if (d > range) continue;
          cur.x = x; cur.y = y; cur.z = z;
          if (hit(world.getBlockStateId(cur))) out.push({ p: cur.clone(), d });
        }
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out.slice(0, count === Infinity ? undefined : count).map((o) => o.p);
}

/** a block lookup, as `bot.blockAt` answers (only the fields the floor checks read) */
export type BlockLookup = (p: Vec3) => { name: string; boundingBox: string } | null;
const SAFE_FALL = 3; // blocks a player falls without damage
const solidAt = (at: BlockLookup, p: Vec3) => at(p)?.boundingBox === 'block';
const catches = (at: BlockLookup, p: Vec3) => { const b = at(p); return b?.boundingBox === 'block' || /water/.test(b?.name ?? ''); };

/**
 * Would breaking `cell` drop us further than a safe fall (A11 grove sessions: a staircase step
 * mined the floor under the bot's own feet over a 50-block void)? Only when `cell` is the last
 * block holding up our 0.6-wide footprint and nothing (a block, water) catches us within 3 blocks
 * under it, or lava is the first thing there. Not when we aren't standing (swimming, climbing).
 */
export function floorDrop(at: BlockLookup, feet: Vec3, cell: Vec3, onGround: boolean): boolean {
  if (!onGround || /water|ladder|vine|scaffolding/.test(at(feet.floored())?.name ?? '')) return false;
  const y = Math.floor(feet.y - 0.01), xs = new Set([Math.floor(feet.x - 0.3), Math.floor(feet.x + 0.3)]), zs = new Set([Math.floor(feet.z - 0.3), Math.floor(feet.z + 0.3)]);
  if (cell.y !== y || !xs.has(cell.x) || !zs.has(cell.z)) return false; // not under us
  for (const x of xs) for (const z of zs) if ((x !== cell.x || z !== cell.z) && solidAt(at, new Vec3(x, y, z))) return false; // something else holds us up
  for (let d = 1; d <= SAFE_FALL; d++) {
    const p = cell.offset(0, -d, 0);
    if (/lava|fire|magma/.test(at(p)?.name ?? '')) return true;
    if (catches(at, p)) return false;
  }
  return true;
}

/**
 * Somewhere next to us to stand while we break `cell` (a player steps back off the block before
 * mining it out over a drop): a neighbouring spot with a floor, room for feet and head, no lava,
 * not over `cell`, and with `cell` within `reach` of the eye there. Nearest first; null if none.
 */
export function stepOffSpot(at: BlockLookup, feet: Vec3, cell: Vec3, reach: number): Vec3 | null {
  const f = feet.floored(), open = (p: Vec3) => { const b = at(p); return !!b && b.boundingBox === 'empty' && !/lava|fire|water/.test(b.name); };
  const spots: Vec3[] = [];
  for (const dy of [0, 1, -1]) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    if (!dx && !dz) continue;
    const s = f.offset(dx, dy, dz);
    if (s.x === cell.x && s.z === cell.z) continue;
    if (!solidAt(at, s.offset(0, -1, 0)) || !open(s) || !open(s.offset(0, 1, 0))) continue;
    if (dx && dz && !(open(f.offset(dx, dy, 0)) || open(f.offset(0, dy, dz)))) continue; // a diagonal squeezed between two blocks
    if (s.offset(0.5, EYE, 0.5).distanceTo(cell.offset(0.5, 0.5, 0.5)) > reach) continue;
    spots.push(s);
  }
  const d = (s: Vec3) => s.offset(0.5, 0, 0.5).distanceTo(feet) + Math.abs(s.y - f.y);
  return spots.sort((a, b) => d(a) - d(b))[0] ?? null;
}

/**
 * Block states the server itself sends for `pos` from now until `stop()` (mineflayer's own world
 * also changes on our predictions: a dig sets the block to air locally when its timer ends, even
 * when the server refused it). A refused dig shows as no air from the server.
 */
export function watchServerBlock(bot: Bot, pos: Vec3): { states: number[]; stop: () => void } {
  const states: number[] = [];
  const client = bot._client as unknown as { on(ev: string, f: (p: never) => void): void; removeListener(ev: string, f: (p: never) => void): void };
  const one = (p: { location: { x: number; y: number; z: number }; type: number }) => { if (p.location.x === pos.x && p.location.y === pos.y && p.location.z === pos.z) states.push(p.type); };
  const multi = (p: { chunkCoordinates?: { x: number; y: number; z: number }; chunkX?: number; chunkZ?: number; records: Array<number | { horizontalPos: number; y: number; blockId: number }> }) => {
    const single = bot.supportFeature('usesMultiblockSingleLong');
    const base = bot.supportFeature('usesMultiblock3DChunkCoords') ? new Vec3(p.chunkCoordinates!.x, p.chunkCoordinates!.y, p.chunkCoordinates!.z) : new Vec3(p.chunkX!, 0, p.chunkZ!);
    for (const r of p.records) {
      const [x, y, z, id] = single ? [((r as number) >> 8) & 0xf, (r as number) & 0xf, ((r as number) >> 4) & 0xf, (r as number) >> 12]
        : [((r as { horizontalPos: number }).horizontalPos >> 4) & 0xf, (r as { y: number }).y, (r as { horizontalPos: number }).horizontalPos & 0xf, (r as { blockId: number }).blockId];
      const q = base.scaled(16).offset(x, y, z);
      if (q.equals(pos)) states.push(id);
    }
  };
  client.on('block_change', one as never);
  client.on('multi_block_change', multi as never);
  return { states, stop: () => { client.removeListener('block_change', one as never); client.removeListener('multi_block_change', multi as never); } };
}

/**
 * Small physical helpers shared by skills and the program interpreter: walk through locomotion
 * until it arrives, turn the camera onto a point through locomotion's spring, and resync the
 * inventory after a craft. Locomotion stays the only writer of movement keys and camera.
 */
import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';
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

/** Turn the camera onto a point (through locomotion's spring); up to `maxTicks` (~1 s). The look point stays set. */
export async function aimAt(bot: Bot, loco: WorkMover, p: Vec3 | (() => Vec3), cancelled: () => boolean, maxTicks = 20): Promise<void> {
  if (!loco.lookAt) return;
  const at = typeof p === 'function' ? p : () => p;
  for (let i = 0; i < maxTicks && !cancelled(); i++) {
    const q = at();
    loco.lookAt(q);
    const e = bot.entity, eye = eyeOf(bot);
    const dy = Math.abs(wrap(yawTo(eye.x, eye.z, q.x, q.z) - e.yaw));
    const dp = Math.abs(pitchTo(q.x - eye.x, q.y - eye.y, q.z - eye.z) - e.pitch);
    if (dy < 0.06 && dp < 0.08) return;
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

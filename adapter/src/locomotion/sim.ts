/**
 * Lookahead simulation with prismarine-physics (the same physics the live bot runs). The live
 * controller and the simulation share `applyDrive`, so a simulated plan is executed exactly as
 * simulated, including camera smoothing.
 */
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { isWaterAt, SWIM_EYE } from './physics-fix.ts';
import { canSprintWithFood, keysFor, pitchTo, springStep, springStepLinear, wrap, yawTo, DEG, type Spring } from './motion.ts';

const require = createRequire(import.meta.url);
const { PlayerState } = require('prismarine-physics') as { PlayerState: new (bot: Bot, control: Controls) => Body };

export interface Controls { forward: boolean; back: boolean; left: boolean; right: boolean; jump: boolean; sprint: boolean; sneak: boolean }

/** Subset of prismarine-physics PlayerState we rely on. */
export interface Body {
  pos: Vec3; vel: Vec3;
  onGround: boolean; isInWater: boolean; isInLava: boolean; isInWeb: boolean;
  isCollidedHorizontally: boolean; isCollidedVertically: boolean;
  jumpTicks: number; jumpQueued: boolean;
  yaw: number; pitch: number;
  control: Controls;
}

export type JumpMode = 'never' | 'hold' | 'auto';
export interface Drive {
  aimX: number; aimZ: number; // steer towards this point
  sprint: boolean;
  jump: JumpMode;
  /** camera yaw target when attention is decoupled from travel (e.g. watching a player); null = look where you go */
  lookYaw: number | null;
}

/** Camera dynamics: tuned to read as a hand on a mouse (see motion.springStep). */
export const CAMERA = { omega: 0.42, maxRate: 38 * DEG, maxAcc: 10 * DEG };
/** A player who has spotted a threat flicks faster: a 180-degree turn is within 20 degrees in 8 ticks (normal: 11). */
export const CAMERA_ALERT = { omega: 0.6, maxRate: 45 * DEG, maxAcc: 16 * DEG };
function turn(cam: Spring, target: number): void {
  const k = cam.alert || cam.flick ? CAMERA_ALERT : CAMERA;
  if (cam.flick) cam.flick--;
  springStep(cam, target, k.omega, k.maxRate, k.maxAcc);
}

export interface World { getBlock(pos: Vec3): BlockLike | null }
export interface BlockLike { type: number; name: string; boundingBox: string; shapes: number[][]; position: Vec3 }

/**
 * Exact numeric key for a block position (|x|,|z| < 2^21, -64 <= y < 448): 22+22+9 bits <= 2^53.
 * String keys dominated cache time in profiles.
 */
export const blockKey = (x: number, y: number, z: number) => ((y + 64) * 4194304 + (x + 2097152)) * 4194304 + (z + 2097152);

/**
 * Block lookups by state id with one shared template per state: no Block construction per
 * lookup. For wide scans (breath search) that only need name, bounding box and waterlogging,
 * not position or block entities.
 */
export function stateWorld(bot: Bot): World {
  const w = bot.world as unknown as { getBlockStateId(p: Vec3): number | undefined };
  const Block = require('prismarine-block')(bot.registry) as { fromStateId(id: number, biome: number): BlockLike };
  const memo = stateTemplates.get(bot) ?? new Map<number, BlockLike>();
  stateTemplates.set(bot, memo);
  const p = new Vec3(0, 0, 0);
  return {
    getBlock(pos: Vec3) {
      p.x = Math.floor(pos.x); p.y = Math.floor(pos.y); p.z = Math.floor(pos.z);
      const id = w.getBlockStateId(p);
      if (id === undefined || id === null) return null;
      let b = memo.get(id);
      if (!b) { b = Block.fromStateId(id, 0); memo.set(id, b); }
      return b;
    },
  };
}
const stateTemplates = new WeakMap<Bot, Map<number, BlockLike>>();

/** Per-decision block cache; the world does not change within a tick. */
export function cachedWorld(bot: Bot): World & { size(): number } {
  const cache = new Map<number, BlockLike | null>();
  return {
    getBlock(pos: Vec3) {
      const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
      const k = blockKey(x, y, z);
      let b = cache.get(k);
      if (b === undefined) { b = (bot.blockAt(new Vec3(x, y, z), false) as unknown as BlockLike | null) ?? null; cache.set(k, b); }
      return b;
    },
    size: () => cache.size,
  };
}

export const isSolidFull = (b: BlockLike | null) => !!b && b.boundingBox === 'block';

/**
 * A 1-block step ahead that needs a jump (taller than auto-step, with headroom above it).
 * A jump needs ~3 ticks to rise a full block, so look as far ahead as we'll travel in 3 ticks.
 */
export function stepAhead(world: World, pos: Vec3, yaw: number, speed = 0.22): boolean {
  const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
  const maxReach = 0.45 + Math.min(1.2, Math.max(0.15, speed) * 3.1);
  for (let reach = 0.45; reach <= maxReach + 1e-6; reach += 0.25) {
    const ax = pos.x + dx * reach, az = pos.z + dz * reach;
    const feet = world.getBlock(new Vec3(ax, pos.y + 0.01, az));
    if (!feet || feet.boundingBox !== 'block') continue;
    const top = Math.max(0, ...feet.shapes.map((s) => s[4]!));
    if (Math.floor(pos.y + 0.01) + top - pos.y <= 0.6) continue; // auto-step handles it
    const head1 = world.getBlock(new Vec3(ax, pos.y + 1.01, az));
    const head2 = world.getBlock(new Vec3(ax, pos.y + 2.01, az));
    return head1?.boundingBox !== 'block' && head2?.boundingBox !== 'block'; // first obstacle decides
  }
  return false;
}

/**
 * Vanilla (LocalPlayer, 1.17+) stops a sprint only on a "major" horizontal collision: one where
 * the attempted movement is more than 8 degrees off the direction the keys push. Grazing a wall
 * while running along it (a 1-wide tunnel) keeps the sprint. `vel` is the velocity at the start
 * of the tick (before input acceleration); the attempted movement is approximated as that plus
 * this tick's input acceleration.
 */
export function majorCollision(yaw: number, c: Controls, vel: { x: number; z: number }, onGround: boolean): boolean {
  const fwd = (c.forward ? 1 : 0) - (c.back ? 1 : 0), strafe = (c.left ? 1 : 0) - (c.right ? 1 : 0);
  if (!fwd && !strafe) return true;
  // input direction in world space (yaw 0 faces -z; left is -x at yaw 0)
  const s = Math.sin(yaw), co = Math.cos(yaw);
  let ix = -s * fwd - co * strafe, iz = -co * fwd + s * strafe;
  const il = Math.hypot(ix, iz); ix /= il; iz /= il;
  const acc = onGround ? (c.sprint ? 0.17 : 0.13) : 0.026;
  const mx = vel.x + ix * acc, mz = vel.z + iz * acc;
  const ml = Math.hypot(mx, mz);
  if (ml < 3e-3) return true;
  return Math.acos(Math.max(-1, Math.min(1, (mx * ix + mz * iz) / ml))) >= 8 * DEG;
}

/** Applies a drive to a body for one tick of input (camera spring + keys). Mutates body and spring. */
/** Heading error beyond which travel stops holding plain W (see applyDrive). */
const SHARP_TURN = 75 * DEG;

export function applyDrive(body: Body, cam: Spring, drive: Drive, world: World, food: number): void {
  const heading = yawTo(body.pos.x, body.pos.z, drive.aimX, drive.aimZ);
  turn(cam, drive.lookYaw ?? heading);
  body.yaw = cam.angle;
  const c = body.control;
  if (drive.lookYaw === null && Math.abs(wrap(heading - cam.angle)) < SHARP_TURN) {
    // travel: W and steer with the mouse, like a person
    c.forward = true; c.back = false; c.left = false; c.right = false;
  } else {
    // a sharp turn (a tunnel corner, a reversal): holding W while the mouse swings round walks a
    // loop; a player presses the keys that move them towards the aim until the view catches up
    Object.assign(c, keysFor(heading, cam.angle));
  }
  const aligned = c.forward && !c.back && Math.abs(wrap(heading - cam.angle)) < 50 * DEG;
  c.sprint = drive.sprint && aligned && canSprintWithFood(food) && !body.isInWater;
  c.sneak = false;
  if (body.isInWater || body.isInLava) c.jump = true; // swim up / out
  else if (drive.jump === 'hold') c.jump = body.onGround && c.forward;
  else if (drive.jump === 'auto') c.jump = body.onGround && stepAhead(world, body.pos, body.yaw, Math.hypot(body.vel.x, body.vel.z) / 0.546);
  else c.jump = false;
}

/** Swimming input: steer yaw and pitch at a 3D point (the look direction sets vertical speed). */
export interface SwimDrive { aimX: number; aimY: number; aimZ: number; forward: boolean; sprint: boolean; jump: boolean }
export const STAND_EYE = 1.62;

export function applySwim(body: Body, cam: Spring, pitch: Spring, d: SwimDrive, world: World, food: number): void {
  const heading = yawTo(body.pos.x, body.pos.z, d.aimX, d.aimZ);
  turn(cam, heading);
  body.yaw = cam.angle;
  // aim from the swim-pose body centre; the spring keeps pitch changes mouse-like
  const want = Math.max(-80 * DEG, Math.min(80 * DEG, pitchTo(d.aimX - body.pos.x, d.aimY - (body.pos.y + 0.3), d.aimZ - body.pos.z)));
  springStepLinear(pitch, want, 0.3, 10 * DEG, 3 * DEG);
  body.pitch = pitch.angle;
  const c = body.control;
  const wasSprinting = c.sprint;
  c.forward = d.forward; c.back = false; c.left = false; c.right = false; c.sneak = false;
  const aligned = Math.abs(wrap(heading - cam.angle)) < 50 * DEG;
  // vanilla: sprint starts only with the eyes under water and stops once the swim-pose eye is out
  const submerged = isWaterAt(world as never, body.pos as never, wasSprinting ? SWIM_EYE : STAND_EYE);
  c.sprint = d.sprint && d.forward && aligned && canSprintWithFood(food) && body.isInWater && submerged;
  c.jump = d.jump;
  // not swimming yet and the aim is below: hold sneak to sink until the eyes are under (then sprint)
  c.sneak = !c.sprint && !c.jump && body.isInWater && d.aimY < body.pos.y - 0.5;
}

/** Releases movement keys (camera keeps settling towards lookYaw if given). */
export function applyCoast(body: Body, cam: Spring, lookYaw: number | null): void {
  if (lookYaw !== null) turn(cam, lookYaw);
  body.yaw = cam.angle;
  Object.assign(body.control, { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
}

export class Simulator {
  private base: Body | null = null;
  world: World & { size(): number };
  simTicks = 0; // ticks simulated since reset (cost accounting)

  constructor(private bot: Bot) {
    this.world = cachedWorld(bot);
  }

  /** Call once per live tick before simulating. */
  reset(): void {
    this.world = cachedWorld(this.bot);
    const ctl = { ...(this.bot.controlState as unknown as Controls) };
    this.base = new PlayerState(this.bot, ctl);
    this.simTicks = 0;
  }

  /** Fresh copy of the live body. */
  body(): Body {
    const b = this.base!;
    const s = Object.create(Object.getPrototypeOf(b)) as Body;
    Object.assign(s, b);
    s.pos = b.pos.clone();
    s.vel = b.vel.clone();
    s.control = { ...b.control };
    return s;
  }

  step(body: Body): void {
    (this.bot.physics as unknown as { simulatePlayer(s: Body, w: World): void }).simulatePlayer(body, this.world);
    this.simTicks++;
  }
}

/**
 * Pure motion helpers shared by the live controller and its lookahead simulation.
 * Angles use mineflayer's convention: yaw 0 faces -Z, direction vector = (-sin yaw, -cos yaw);
 * pitch > 0 looks up.
 */
import type { CameraGains } from '../playstyle.ts';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export function wrap(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Yaw that faces from (x0,z0) towards (x1,z1). */
export function yawTo(x0: number, z0: number, x1: number, z1: number): number {
  return Math.atan2(-(x1 - x0), -(z1 - z0));
}

/** Pitch that looks from an eye position towards a point. */
export function pitchTo(dx: number, dy: number, dz: number): number {
  return Math.atan2(dy, Math.hypot(dx, dz));
}

export interface Keys { forward: boolean; back: boolean; left: boolean; right: boolean }

/**
 * Picks WASD so the player moves along `heading` while the camera faces `cameraYaw`.
 * Eight 45-degree sectors, like a person combining keys. Returns forward-only when aligned.
 */
export function keysFor(heading: number, cameraYaw: number): Keys {
  const rel = wrap(heading - cameraYaw); // 0 forward, -pi/2 right, +pi/2 left
  const sector = Math.round(rel / (Math.PI / 4)); // -4..4
  const k: Keys = { forward: false, back: false, left: false, right: false };
  switch (sector) {
    case 0: k.forward = true; break;
    case -1: k.forward = true; k.right = true; break;
    case -2: k.right = true; break;
    case -3: k.back = true; k.right = true; break;
    case 1: k.forward = true; k.left = true; break;
    case 2: k.left = true; break;
    case 3: k.back = true; k.left = true; break;
    default: k.back = true; break; // +-4
  }
  return k;
}

const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));

/**
 * Second-order (critically damped) angle follower: smooth start, ease-out, no constant-rate
 * robotic sweep and no snapping. `omega` is the natural frequency per tick; `maxRate` caps the
 * angular velocity (rad/tick) like a hand's limit on mouse speed; `maxAcc` limits how abruptly a
 * turn starts, which gives the bell-shaped speed profile of a hand-driven mouse movement.
 */
/**
 * alert: threat gains until cleared; flick: ticks left of them for one quick social turn (someone
 * spoke to us); gains: the play style's camera (playstyle.ts), carried on the spring so simulated
 * rollouts (which copy it) turn exactly like the live camera. Default: Human.
 */
export interface Spring { angle: number; vel: number; alert?: boolean; flick?: number; gains?: { normal: CameraGains; alert: CameraGains } }

export function springStep(s: Spring, target: number, omega: number, maxRate: number, maxAcc = Infinity): void {
  const err = wrap(target - s.angle);
  const acc = clamp(omega * omega * err - 2 * omega * s.vel, maxAcc);
  s.vel = Math.max(-maxRate, Math.min(maxRate, s.vel + acc));
  // never overshoot by more than a hair when settling on a still target
  if (Math.abs(err) < Math.abs(s.vel) && Math.sign(err) === Math.sign(s.vel)) s.vel = err;
  s.angle = wrap(s.angle + s.vel);
}

/** Same as springStep for a non-wrapping quantity (pitch). */
export function springStepLinear(s: Spring, target: number, omega: number, maxRate: number, maxAcc = Infinity): void {
  const err = target - s.angle;
  const acc = clamp(omega * omega * err - 2 * omega * s.vel, maxAcc);
  s.vel = Math.max(-maxRate, Math.min(maxRate, s.vel + acc));
  if (Math.abs(err) < Math.abs(s.vel) && Math.sign(err) === Math.sign(s.vel)) s.vel = err;
  s.angle += s.vel;
}

/** Vanilla rule: a player cannot start or keep sprinting with food <= 6. */
export const canSprintWithFood = (food: number) => food > 6;

/** Distance from point p to segment ab in the XZ plane. */
export function distToSegmentXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

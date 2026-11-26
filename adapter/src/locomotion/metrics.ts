/**
 * Movement quality metrics computed from telemetry samples. These are proxies for "moves like an
 * experienced player", not the definition of it; see docs/EVALUATION.md.
 */
import type { TickSample } from './telemetry.ts';

const TICK_S = 0.05;
const RAD2DEG = 180 / Math.PI;

export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
}
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface MovementMetrics {
  ticks: number;
  durationS: number;
  traveled: number; // horizontal blocks actually moved
  straight: number; // horizontal start->end distance
  avgSpeed: number; // traveled / duration (blocks/s)
  progressSpeed: number; // straight / duration (blocks/s)
  pathEfficiency: number; // straight / traveled
  movingSpeedP50: number; // median horizontal speed while moving (blocks/s)
  fracSprintJumpSpeed: number; // fraction of ticks >= 6.3 b/s
  fracSprintSpeed: number; // fraction of ticks in [5.0, 6.3)
  fracSlow: number; // fraction of ticks < 3 b/s (excluding final settle)
  stops: number; // episodes of < 0.5 b/s for >= 3 ticks before the end window
  stoppedS: number;
  collisionTicks: number;
  collisionEpisodes: number;
  jumps: number;
  sprintJumps: number;
  headingChangeDegPerBlock: number; // velocity-heading wobble per block travelled
  camYawRateP50: number; camYawRateP95: number; camYawRateMax: number; // deg/tick of sent camera yaw
  camSnaps: number; // ticks with sent yaw change > 45 deg
  camPitchMean: number; camPitchStd: number; // deg (positive = looking down)
  camMisalignP50: number; camMisalignP95: number; // deg between camera yaw and travel direction while moving fast
  tickMsP50: number; tickMsP95: number; tickMsP99: number; tickMsMax: number;
}

/** endSettleTicks: trailing ticks treated as arrival, excluded from stop counting. */
export function computeMetrics(samples: TickSample[], endSettleTicks = 10): MovementMetrics {
  const n = samples.length;
  const speeds: number[] = [];
  let traveled = 0;
  for (let k = 1; k < n; k++) {
    const a = samples[k - 1]!, b = samples[k]!;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    traveled += d;
    speeds.push(d / TICK_S);
  }
  const first = samples[0], last = samples[n - 1];
  const straight = first && last ? Math.hypot(last.x - first.x, last.z - first.z) : 0;
  const durationS = Math.max(0, n - 1) * TICK_S;

  // stops
  let stops = 0, stoppedTicks = 0, run = 0;
  const activeEnd = Math.max(0, speeds.length - endSettleTicks);
  // ignore the start-up window until the bot first moves
  const firstMove = speeds.findIndex((v) => v > 1);
  for (let k = Math.max(0, firstMove); k < activeEnd; k++) {
    if (speeds[k]! < 0.5) { run++; if (run === 3) stops++; if (run >= 3) stoppedTicks += run === 3 ? 3 : 1; }
    else run = 0;
  }

  const active = speeds.slice(Math.max(0, firstMove), activeEnd);
  const moving = speeds.filter((v) => v > 1);

  let collisionTicks = 0, collisionEpisodes = 0, prevCol = false;
  let jumps = 0, sprintJumps = 0;
  for (let k = 0; k < n; k++) {
    const s = samples[k]!;
    if (s.collidedH) { collisionTicks++; if (!prevCol) collisionEpisodes++; }
    prevCol = s.collidedH;
    if (k > 0) {
      const p = samples[k - 1]!;
      if (p.onGround && !s.onGround && s.vy > 0.3) { jumps++; if (p.ctl & 32 || s.ctl & 32) sprintJumps++; }
    }
  }

  // heading wobble: sum |dheading| over moving ticks / traveled
  let headingChange = 0;
  let prevHeading: number | null = null;
  for (let k = 1; k < n; k++) {
    const a = samples[k - 1]!, b = samples[k]!;
    const dx = b.x - a.x, dz = b.z - a.z;
    if (Math.hypot(dx, dz) / TICK_S < 2) { prevHeading = null; continue; }
    const h = Math.atan2(-dx, -dz);
    if (prevHeading !== null) headingChange += Math.abs(wrapAngle(h - prevHeading));
    prevHeading = h;
  }

  // camera, from what the server received
  const yawRates: number[] = [];
  const pitches: number[] = [];
  const misalign: number[] = [];
  let snaps = 0;
  for (let k = 1; k < n; k++) {
    const a = samples[k - 1]!, b = samples[k]!;
    if (b.sentYaw !== null && a.sentYaw !== null) {
      const d = Math.abs(wrapAngle(b.sentYaw - a.sentYaw)) * RAD2DEG;
      yawRates.push(d);
      if (d > 45) snaps++;
    }
    if (b.sentPitch !== null) pitches.push(-b.sentPitch * RAD2DEG);
    const dx = b.x - a.x, dz = b.z - a.z;
    if (b.sentYaw !== null && Math.hypot(dx, dz) / TICK_S > 3) {
      misalign.push(Math.abs(wrapAngle(Math.atan2(-dx, -dz) - b.sentYaw)) * RAD2DEG);
    }
  }
  const pitchMean = pitches.length ? pitches.reduce((s, v) => s + v, 0) / pitches.length : 0;
  const pitchStd = pitches.length ? Math.sqrt(pitches.reduce((s, v) => s + (v - pitchMean) ** 2, 0) / pitches.length) : 0;
  const tickMs = samples.map((s) => s.tickMs);

  return {
    ticks: n,
    durationS: r2(durationS),
    traveled: r2(traveled),
    straight: r2(straight),
    avgSpeed: r2(durationS ? traveled / durationS : 0),
    progressSpeed: r2(durationS ? straight / durationS : 0),
    pathEfficiency: r2(traveled ? straight / traveled : 0),
    movingSpeedP50: r2(pct(moving, 0.5)),
    fracSprintJumpSpeed: r2(active.length ? active.filter((v) => v >= 6.3).length / active.length : 0),
    fracSprintSpeed: r2(active.length ? active.filter((v) => v >= 5 && v < 6.3).length / active.length : 0),
    fracSlow: r2(active.length ? active.filter((v) => v < 3).length / active.length : 0),
    stops,
    stoppedS: r2(stoppedTicks * TICK_S),
    collisionTicks,
    collisionEpisodes,
    jumps,
    sprintJumps,
    headingChangeDegPerBlock: r2(traveled ? (headingChange * RAD2DEG) / traveled : 0),
    camYawRateP50: r2(pct(yawRates, 0.5)), camYawRateP95: r2(pct(yawRates, 0.95)), camYawRateMax: r2(pct(yawRates, 1)),
    camSnaps: snaps,
    camPitchMean: r2(pitchMean), camPitchStd: r2(pitchStd),
    camMisalignP50: r2(pct(misalign, 0.5)), camMisalignP95: r2(pct(misalign, 0.95)),
    tickMsP50: r2(pct(tickMs, 0.5)), tickMsP95: r2(pct(tickMs, 0.95)), tickMsP99: r2(pct(tickMs, 0.99)), tickMsMax: r2(pct(tickMs, 1)),
  };
}

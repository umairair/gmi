/**
 * Per-tick movement telemetry for one bot. Records what the client simulated, what it sent to the
 * server (the camera other players see), and how long tick processing took. Pure data; the
 * metrics module turns samples into scores.
 */
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { Bot } from 'mineflayer';

export interface TickSample {
  i: number; // physics tick index since recording started
  t: number; // ms since recording started
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  onGround: boolean;
  collidedH: boolean;
  inWater: boolean;
  /** controls bitmask: 1 fwd, 2 back, 4 left, 8 right, 16 jump, 32 sprint, 64 sneak */
  ctl: number;
  yaw: number; pitch: number; // client-internal (radians, mineflayer convention)
  sentYaw: number | null; sentPitch: number | null; // last look sent to the server this tick (radians)
  tickMs: number; // time spent in physicsTick listeners (all plugins + controller)
  food: number;
  hp: number;
  inLava: boolean;
}

export interface Mark { t: number; kind: string; data?: Record<string, unknown> }

export interface Recording {
  samples: TickSample[];
  marks: Mark[];
  wallMs: number;
  cpuUserMs: number;
  cpuSystemMs: number;
  eventLoop: { p50: number; p99: number; max: number }; // ms
  tickIntervalMs: { p50: number; p95: number; max: number };
}

const CTL_BITS: Array<[keyof Bot['controlState'], number]> = [
  ['forward', 1], ['back', 2], ['left', 4], ['right', 8], ['jump', 16], ['sprint', 32], ['sneak', 64],
];

export function controlMask(bot: Bot): number {
  let m = 0;
  for (const [k, b] of CTL_BITS) if (bot.controlState[k]) m |= b;
  return m;
}

// mineflayer conversions: notchian yaw degrees -> radians used by bot.entity
const fromNotchYaw = (deg: number) => Math.PI - (deg * Math.PI) / 180;
const fromNotchPitch = (deg: number) => (-deg * Math.PI) / 180;

/**
 * Starts recording. Wraps bot.emit for physicsTick timing and bot._client.write for sent looks.
 * Call stop() to unhook and get the recording.
 */
export function startRecording(bot: Bot) {
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  const el = monitorEventLoopDelay({ resolution: 5 });
  el.enable();
  const samples: TickSample[] = [];
  const marks: Mark[] = [];
  let sentYaw: number | null = null;
  let sentPitch: number | null = null;
  let lastTickAt: number | null = null;
  const intervals: number[] = [];

  const client = (bot as unknown as { _client: { write: (name: string, data: Record<string, unknown>) => void } })._client;
  const origWrite = client.write;
  client.write = function (name: string, data: Record<string, unknown>) {
    if ((name === 'look' || name === 'position_look') && typeof data.yaw === 'number') {
      sentYaw = fromNotchYaw(data.yaw as number);
      sentPitch = fromNotchPitch(data.pitch as number);
    }
    return origWrite.call(this, name, data);
  };

  type Emit = (this: unknown, event: string | symbol, ...args: unknown[]) => boolean;
  const host = bot as unknown as { emit: Emit };
  const origEmit = host.emit;
  host.emit = function (this: unknown, event: string | symbol, ...args: unknown[]) {
    if (event !== 'physicsTick') return origEmit.call(this, event, ...args);
    const s = performance.now();
    const r = origEmit.call(this, event, ...args);
    const tickMs = performance.now() - s;
    if (lastTickAt !== null) intervals.push(s - lastTickAt);
    lastTickAt = s;
    const e = bot.entity;
    samples.push({
      i: samples.length, t: s - t0,
      x: e.position.x, y: e.position.y, z: e.position.z,
      vx: e.velocity.x, vy: e.velocity.y, vz: e.velocity.z,
      onGround: e.onGround,
      collidedH: Boolean((e as unknown as { isCollidedHorizontally?: boolean }).isCollidedHorizontally),
      inWater: Boolean((e as unknown as { isInWater?: boolean }).isInWater),
      ctl: controlMask(bot), yaw: e.yaw, pitch: e.pitch,
      sentYaw, sentPitch, tickMs, food: bot.food, hp: bot.health,
      inLava: Boolean((e as unknown as { isInLava?: boolean }).isInLava),
    });
    return r;
  };

  return {
    mark(kind: string, data?: Record<string, unknown>) { marks.push({ t: performance.now() - t0, kind, data }); },
    get samples() { return samples; },
    stop(): Recording {
      client.write = origWrite;
      host.emit = origEmit;
      el.disable();
      const cpu = process.cpuUsage(cpu0);
      const sorted = [...intervals].sort((a, b) => a - b);
      const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : 0);
      return {
        samples, marks,
        wallMs: performance.now() - t0,
        cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000,
        eventLoop: { p50: el.percentile(50) / 1e6, p99: el.percentile(99) / 1e6, max: el.max / 1e6 },
        tickIntervalMs: { p50: q(0.5), p95: q(0.95), max: sorted.at(-1) ?? 0 },
      };
    },
  };
}
export type Recorder = ReturnType<typeof startRecording>;

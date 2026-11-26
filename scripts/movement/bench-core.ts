/**
 * Cost of the computational pieces of locomotion, measured on a live bot in natural terrain:
 * block access, one physics tick, and A* planning. Grounds the "would Rust help?" decision.
 *   npx tsx scripts/movement/bench-core.ts [--goals 12]
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import mineflayer from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { Planner, goals } from '../../adapter/src/locomotion/planner.ts';
import { Simulator } from '../../adapter/src/locomotion/sim.ts';

const { values: args } = parseArgs({ options: { goals: { type: 'string', default: '12' }, slice: { type: 'string', default: '1000' } } });
const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(process.env.MC_PORT ?? 25565), username: 'Bench', version: '1.21.11', auth: 'offline' });
await new Promise((r) => bot.once('spawn', () => r(null)));
await rcon.send('spreadplayers 40 40 0 1 false Bench');
await bot.waitForTicks(60);
const origin = bot.entity.position.floored();

function per(label: string, n: number, fn: () => void) {
  fn();
  const t = performance.now();
  for (let i = 0; i < n; i++) fn();
  const us = ((performance.now() - t) * 1000) / n;
  console.log(`${label.padEnd(34)} ${us.toFixed(2)} us`);
  return us;
}

const pts: Vec3[] = [];
for (let i = 0; i < 4096; i++) pts.push(origin.offset((i * 7) % 33 - 16, ((i * 3) % 9) - 4, ((i * 13) % 33) - 16));
let k = 0;
const world = bot.world as unknown as { getBlockStateId(p: Vec3): number };
const r: Record<string, number> = {};
r.blockAt = per('bot.blockAt (Block object)', 200000, () => { bot.blockAt(pts[k++ & 4095]!, false); });
r.stateId = per('world.getBlockStateId (number)', 200000, () => { world.getBlockStateId(pts[k++ & 4095]!); });
const sim = new Simulator(bot);
sim.reset();
r.physicsTick = per('physics tick (cached world)', 20000, () => { const b = sim.body(); b.control.forward = true; b.control.sprint = true; sim.step(b); });

const planner = new Planner(bot);
const rows: Array<{ dist: number; status: string; nodes: number; visited: number; ms: number; usPerNode: number }> = [];
const n = Number(args.goals);
for (let i = 0; i < n; i++) {
  const ang = (i / n) * Math.PI * 2;
  const dist = 30 + (i % 4) * 30;
  const g = origin.offset(Math.round(Math.cos(ang) * dist), 0, Math.round(Math.sin(ang) * dist));
  planner.start({ goal: new goals.GoalXZ(g.x, g.z), goalKey: 'bench', timeoutMs: 10000 }, bot.entity.position);
  let res = null;
  while (!(res = planner.step(Number(args.slice))));
  rows.push({ dist, status: res.status, nodes: res.path.length, visited: res.visited, ms: +res.computeMs.toFixed(1), usPerNode: +((res.computeMs * 1000) / Math.max(1, res.visited)).toFixed(0) });
}
console.table(rows);
const tot = rows.reduce((a, b) => ({ ms: a.ms + b.ms, v: a.v + b.visited }), { ms: 0, v: 0 });
console.log(JSON.stringify({ ...r, planUsPerNode: +((tot.ms * 1000) / tot.v).toFixed(1), planMsMax: Math.max(...rows.map((x) => x.ms)), planMsMedian: rows.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)] }));
bot.quit(); await rcon.end(); process.exit(0);

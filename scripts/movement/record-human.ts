/**
 * Record a human player running a movement arena, for comparison with the bot.
 *
 *   npm run record-human -- --player <YourName> --arena flat
 *
 * An invisible spectator "Observer" watches the player. The player is teleported to the arena
 * start facing a gold block at the goal; recording starts when they move and ends at the gold
 * block. Positions come from normal entity updates (what any other player would see), so this
 * measures the same things as the bot traces. Output: artifacts/human/*.json (raw) and a printed
 * metrics line; add --save to also write bench/human/<arena>-<time>.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer from 'mineflayer';
import { Rcon } from 'rcon-client';
import { computeMetrics } from '../../adapter/src/locomotion/metrics.ts';
import type { TickSample } from '../../adapter/src/locomotion/telemetry.ts';
import { ARENAS, world } from './arenas.ts';

const { values: args } = parseArgs({ options: { player: { type: 'string' }, arena: { type: 'string', default: 'flat' }, save: { type: 'boolean', default: false }, timeout: { type: 'string', default: '90' } } });
if (!args.player) { console.error('usage: --player <name> [--arena flat|forest|hills|obstacles|corridor|field|water|gaps|hazards]'); process.exit(2); }
const a = ARENAS[String(args.arena)];
if (!a) { console.error(`unknown arena ${args.arena}`); process.exit(2); }

const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
const cmd = (c: string) => rcon.send(c);
const [sx, sy, sz] = world(a, a.start[0] + 0.5, a.start[1], a.start[2] + 0.5);
const [gx, gy, gz] = world(a, a.goal[0], a.goal[1], a.goal[2]);
const yaw = (-Math.atan2(gx + 0.5 - sx, gz + 0.5 - sz) * 180) / Math.PI;

const obs = mineflayer.createBot({ host: '127.0.0.1', port: Number(process.env.MC_PORT ?? 25565), username: 'Observer', version: '1.21.11', auth: 'offline' });
await new Promise((r) => obs.once('spawn', () => r(null)));
await cmd('gamemode spectator Observer');
await cmd(`tp Observer ${sx} ${sy + 12} ${sz}`);
await cmd(`setblock ${gx} ${gy - 1} ${gz} minecraft:gold_block`);
await cmd(`tp ${args.player} ${sx} ${sy} ${sz} ${yaw.toFixed(1)} 0`);
await cmd(`effect give ${args.player} minecraft:saturation 1 20 true`);
await cmd(`tellraw ${args.player} {"text":"Run to the gold block whenever you're ready. Timing starts when you move.","color":"gold"}`);
await sleep(1500);

const target = () => obs.players[String(args.player)]?.entity;
const t0 = Date.now();
while (!target() && Date.now() - t0 < 10000) await sleep(100);
const ent = target();
if (!ent) { console.error(`can't see ${args.player} from the observer`); process.exit(1); }

// raw observations (positions arrive with entity updates), resampled to 20 Hz afterwards
const raw: Array<{ t: number; x: number; y: number; z: number; yaw: number; pitch: number; onGround: boolean }> = [];
const start = ent.position.clone();
let moving = false, done = false;
const begin = Date.now();
obs.on('physicsTick', () => {
  const p = ent.position;
  if (!moving && p.distanceTo(start) > 0.15) moving = true;
  if (!moving) return;
  raw.push({ t: Date.now(), x: p.x, y: p.y, z: p.z, yaw: ent.yaw, pitch: ent.pitch, onGround: ent.onGround });
  if (Math.hypot(p.x - (gx + 0.5), p.z - (gz + 0.5)) < 1.2) done = true;
});
while (!done && Date.now() - begin < Number(args.timeout) * 1000) await sleep(50);
await sleep(600);

const samples: TickSample[] = [];
if (raw.length > 1) {
  const tStart = raw[0]!.t, tEnd = raw.at(-1)!.t;
  let k = 0;
  for (let t = tStart, i = 0; t <= tEnd; t += 50, i++) {
    while (k < raw.length - 2 && raw[k + 1]!.t < t) k++;
    const A = raw[k]!, B = raw[k + 1] ?? A;
    const f = B.t > A.t ? Math.min(1, Math.max(0, (t - A.t) / (B.t - A.t))) : 0;
    const L = (u: number, w: number) => u + (w - u) * f;
    samples.push({ i, t: t - tStart, x: L(A.x, B.x), y: L(A.y, B.y), z: L(A.z, B.z), vx: 0, vy: 0, vz: 0, onGround: A.onGround, collidedH: false, inWater: false, ctl: 0, yaw: A.yaw, pitch: A.pitch, sentYaw: A.yaw, sentPitch: A.pitch, tickMs: 0, food: 20, hp: 20, inLava: false });
  }
}
const metrics = computeMetrics(samples);
const result = { arena: a.name, player: 'founder', reachedGoal: done, timeS: +(samples.length / 20).toFixed(2), metrics };
console.log(JSON.stringify(result, null, 2));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync('artifacts/human', { recursive: true });
writeFileSync(`artifacts/human/${a.name}-${stamp}.json`, JSON.stringify({ result, raw }));
if (args.save) { mkdirSync('bench/human', { recursive: true }); writeFileSync(`bench/human/${a.name}-${stamp}.json`, JSON.stringify(result, null, 2)); }
await cmd(`setblock ${gx} ${gy - 1} ${gz} minecraft:grass_block`);
obs.quit(); await rcon.end(); process.exit(0);

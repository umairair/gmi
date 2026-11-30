/**
 * God mode probe (A12): checks the world mod on the running test server, end to end and against a
 * live player: a bot joins (so chunks around it are loaded, as in play), then every endpoint is
 * called and 512-block searches run while the server's tick gap is measured (50 ms when nothing
 * stalls). Prints one JSON summary; `--save` writes it under bench/god/.
 *
 *   npm run god [-- --save] [-- --at x,y,z]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer from 'mineflayer';
import { WorldMod } from '../adapter/src/act/god.ts';

const { values: args } = parseArgs({ options: { save: { type: 'boolean' }, at: { type: 'string' } } });
const mod = WorldMod.fromEnv();
if (!mod) throw new Error('no world mod configured: start the server with `npm run server:start` (Fabric + the mod)');
if ((await mod.players()).length) throw new Error('players are online: the probe waits for an empty server');

const bot = mineflayer.createBot({ host: '127.0.0.1', port: Number(process.env.MC_PORT ?? 25565), username: 'GMI_GodProbe', version: '1.21.11', auth: 'offline' });
await new Promise<void>((res, rej) => { bot.once('spawn', () => res()); bot.once('error', rej); bot.once('kicked', (r) => rej(new Error(String(r)))); });
await sleep(6000); // chunks around it load
const me = bot.entity.position;
const at = args.at ? (([x, y, z]) => ({ x: x!, y: y!, z: z! }))(args.at.split(',').map(Number)) : { x: me.x, y: me.y + 1.62, z: me.z };

const out: Record<string, unknown> = { at, commit: process.env.GIT_COMMIT ?? null };
const timed = async <T>(name: string, f: () => Promise<T>, brief: (r: T) => unknown) => {
  const t0 = performance.now();
  try { const r = await f(); out[name] = { ms: Math.round(performance.now() - t0), ...(brief(r) as object) }; return r; }
  catch (err) { out[name] = { error: (err as Error).message }; return null; }
};

await mod.info(); // reset the tick window
await timed('find_stone_open', () => mod.find({ blocks: ['stone'], at, r: 512, max: 16, exposed: true }), (r) => ({ n: r.found.length, nearest: r.found[0], chunks: r.chunks, searched: r.searched }));
await timed('find_diamond_512', () => mod.find({ blocks: ['diamond_ore', 'deepslate_diamond_ore'], at, r: 512, max: 16 }), (r) => ({ n: r.found.length, nearest: r.found[0], chunks: r.chunks, searched: r.searched }));
await timed('find_ancient_debris_512', () => mod.find({ blocks: ['ancient_debris'], at, r: 512, max: 4 }), (r) => ({ n: r.found.length, chunks: r.chunks, searched: r.searched }));
// heavy: ores in most sections, the nearest 1000 out to 512 (each loaded section with one is read block by block)
await timed('find_ores_1000_512', () => mod.find({ blocks: ['coal_ore', 'iron_ore', 'copper_ore', 'deepslate_iron_ore', 'deepslate_copper_ore'], at, r: 512, max: 1000 }), (r) => ({ n: r.found.length, farthest: r.found.at(-1)?.dist, chunks: r.chunks, searched: r.searched }));
const ticks = (await mod.info()).ticks_since_last_info;
out.ticks_during_finds = ticks;
await timed('players', () => mod.players(), (r) => ({ n: r.length, names: r.map((p) => p.name), inventoryOf: r[0]?.inventory.length }));
await timed('entities', () => mod.entities({ at, r: 128 }), (r) => ({ n: r.length, types: [...new Set(r.map((e) => e.type))].slice(0, 10) }));
const n = await timed('find_for_block', () => mod.find({ blocks: ['stone'], at, r: 64, max: 1 }), (r) => ({ pos: r.found[0]?.pos }));
const p = n?.found[0]?.pos;
if (p) await timed('block', () => mod.block({ x: p[0], y: p[1], z: p[2] }), (r) => r);
await timed('volume_16', () => mod.volume([Math.floor(at.x) - 8, Math.floor(at.y) - 8, Math.floor(at.z) - 8], [Math.floor(at.x) + 7, Math.floor(at.y) + 7, Math.floor(at.z) + 7]), (r) => ({ size: r.size, palette: r.palette.length, unknown: r.data.filter((d) => d < 0).length }));
await timed('volume_64', () => mod.volume([Math.floor(at.x) - 32, Math.floor(at.y) - 32, Math.floor(at.z) - 32], [Math.floor(at.x) + 31, Math.floor(at.y) + 31, Math.floor(at.z) + 31]), (r) => ({ size: r.size, cells: r.data.length, palette: r.palette.length, unknown: r.data.filter((d) => d < 0).length }));
await timed('locate_village', () => mod.locate({ structure: '#village', at }), (r) => r);
await timed('locate_forest', () => mod.locate({ biome: '#is_forest', at }), (r) => r);
// events: break a block next to the bot by command and see it reported
const ev0 = (await mod.events(0, 1)).latest;
bot.chat('/say gmi god probe'); // a chat event is only reported for player chat, not /say
bot.chat('god probe chat line');
await sleep(500);
await timed('events', () => mod.events(ev0), (r) => ({ n: r.events.length, types: r.events.map((e) => e.type) }));
bot.quit();

const pass = ticks.max_ms <= 50 && ticks.max_gap_ms <= 100 && (out.find_stone_open as { n?: number }).n! > 0 && !Object.values(out).some((v) => v && typeof v === 'object' && 'error' in v);
out.pass = pass;
console.log(JSON.stringify(out, null, 1));
if (args.save) {
  mkdirSync('bench/god', { recursive: true });
  const file = `bench/god/${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`saved ${file}`);
}
process.exit(pass ? 0 : 1);

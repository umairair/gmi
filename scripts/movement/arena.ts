/**
 * Playtest helper: teleport yourself (and the bot, if online) to a movement arena.
 *   npm run arena -- --player <YourName> --arena forest     (list: npm run arena -- --list)
 *   npm run arena -- --player <YourName> --arena field --night
 *     --night: dusk with the day cycle running, mobs spawning (normal difficulty), and an iron sword,
 *     iron armour and bread for you and the bot (a night-survival playtest). Without it: noon, frozen, no mobs.
 * Builds the arena first if needed. Only touches the disposable local test world.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Rcon } from 'rcon-client';
import { ARENAS, buildArena, CONSUMED, ensureArenas, world } from './arenas.ts';

const { values: args } = parseArgs({ options: { player: { type: 'string' }, arena: { type: 'string', default: 'field' }, bot: { type: 'string', default: 'GMI_Alpha' }, list: { type: 'boolean', default: false }, night: { type: 'boolean', default: false } } });
if (args.list || !args.player) {
  for (const a of Object.values(ARENAS)) console.log(`${a.name.padEnd(10)} ${a.note}`);
  if (!args.player) console.log('\nusage: npm run arena -- --player <YourName> --arena <name>');
  process.exit(args.player ? 0 : 2);
}
const a = ARENAS[String(args.arena)];
if (!a) { console.error(`unknown arena ${args.arena}`); process.exit(2); }
const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
const cmd = (c: string) => rcon.send(c);
if (CONSUMED.has(a.name)) await buildArena(cmd, a); // play uses it up (trees, ore): fresh each time
else await ensureArenas(cmd, [a.name]);
const night = ['gamerule advance_time true', 'time set 13000', 'gamerule spawn_mobs true', 'difficulty normal'];
const day = ['gamerule advance_time false', 'time set 6000', 'gamerule spawn_mobs false'];
for (const c of [...(args.night ? night : day), 'gamerule advance_weather false', 'weather clear']) await cmd(c);
const [sx, sy, sz] = world(a, a.start[0] + 0.5, a.start[1], a.start[2] + 0.5);
const [gx, , gz] = world(a, a.goal[0] + 0.5, 0, a.goal[2] + 0.5);
const yaw = (-Math.atan2(gx - sx, gz - sz) * 180) / Math.PI;
console.log(await cmd(`tp ${args.player} ${sx} ${sy} ${sz} ${yaw.toFixed(1)} 0`));
const online = /:\s*(.*)$/.exec(await cmd('list'))?.[1]?.split(',').map((n) => n.trim()) ?? [];
const kit = async (who: string) => {
  await cmd(`give ${who} minecraft:iron_sword 1`);
  await cmd(`give ${who} minecraft:bread 16`);
  for (const [slot, piece] of [['head', 'helmet'], ['chest', 'chestplate'], ['legs', 'leggings'], ['feet', 'boots']]) await cmd(`item replace entity ${who} armor.${slot} with minecraft:iron_${piece}`);
};
if (args.night) await kit(String(args.player));
if (online.includes(String(args.bot))) {
  console.log(await cmd(`tp ${args.bot} ${sx} ${sy} ${sz + 2} ${yaw.toFixed(1)} 0`));
  if (args.night) await kit(String(args.bot));
}
else console.log(`${args.bot} is not online, so only you were moved. Start it in another terminal tab with "npm run bot", then run this again.`);
console.log(`${a.name}: ${a.note}\nfar end is at ${Math.floor(gx)} ${sy} ${Math.floor(gz)} (say "go to ${Math.floor(gx)} ${sy} ${Math.floor(gz)}")`);
await rcon.end();

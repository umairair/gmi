/**
 * Perception probe (ROADMAP A11 "Perception parity", "Inspect on demand"; A9 "Remembers what it
 * saw"), in-world: sets up each newly covered source of information in the field arena (held,
 * enchanted, worn-out and worn items, an effect, XP, rain, dusk; a player holding a bow, in armour,
 * crouching, placing and breaking blocks; a zombie with a sword, out of its reflexes' reach, hurt and killed; a sound behind a
 * wall; an ore behind a wall it must not see), then asks the live model about them in chat and
 * records every request it sent. A row passes when its marker reached the model in a request (the
 * agent's own words are recorded too, not scored). The ore it walked away from must come back
 * through `inspect`, labelled remembered, and so must the zombies, lava, drop, village and ravine it
 * saw before being shut in a stone room (A9). Use the second server while anyone is on the main one.
 *
 *   npm run mind:perception [-- --save]   (needs GMI_ANTHROPIC_API_KEY; a few cents on Haiku 5.5)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { createAgent } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import type { ModelProvider, ModelRequest } from '../../adapter/src/chat/gateway.ts';
import { perceive } from '../../adapter/src/act/perceive.ts';
import { selfState, surroundings } from '../../adapter/src/act/senses.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_Probe', TESTER = 'Tester';
type Ev = { t: number; event: string; [k: string]: unknown };
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });
/** a scripted tester's dig or place that never settles (a client timeout) fails after `ms` instead of hanging the probe */
const bounded = <T>(p: Promise<T>, ms = 10_000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`timed out after ${ms} ms`); })]);
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(100); }
  return false;
}

/** each row: what marks it in a request the model received */
const ROWS: Array<[string, RegExp]> = [
  ['held item with enchantments', /"held":"diamond_sword \(sharpness 3\)/],
  ['armour worn', /"wearing":\["iron_helmet/],
  ['tool about to break', /"worn_out":\["iron_pickaxe \d+ uses left/],
  ['status effect with time left', /"effects":\["speed 2 \d+ s/],
  ['experience level', /"xp_level":\d+/],
  ['weather', /"weather":"rain"/],
  ['biome', /"biome":"[a-z_]+"/],
  ['time to dusk', /"time":"day, dusk in [\d.]+ min/],
  ['others\' held item and armour', /"name":"Tester"[^}]*"holds":"bow","wears":\["leather_chestplate"\]/],
  ['a crouching player', /"name":"Tester"[^}]*"looks":"crouching"/],
  ['a mob\'s equipment', /"type":"zombie"[^}]*"holds":"iron_sword","wears":\["iron_helmet"\]/],
  ['a sound behind a wall, with a direction', /heard zombie ambient, \d+ m \w+ \(out of sight\)/],
  ['a player placing blocks in sight', /Tester placed (\d+ )?oak_planks/],
  ['a player breaking a block in sight', /Tester broke oak_planks/],
  ['a mob hurt in sight', /the zombie got hurt/],
  ['a mob dying in sight', /the zombie died/],
  ['inspect: what passed between it and a player', /\[you inspected [^\]]*\] .*"between_you":\[\{"what":"asked you to/],
  ['off hand', /"off_hand":"shield"/],
  ['a creeper\'s hiss (one that wakes the mind)', /heard creeper primed, \d+ m/],
  ['a player mid-break', /Tester is breaking oak_planks at/],
  ['a player picking something up', /Tester picked up [a-z_]+/],
  ['inspect: a block\'s states', /"block":"oak_door","seen":"now","dist":[\d.]+,"states":\{/],
  ['inspect: where a player is heading', /"moving":"(coming towards you|going away from you|moving \w+) at [\d.]+ m\/s"/],
  ['inspect: dark spots where mobs spawn', /"dark_spots":\[\[/],
  ['an item cooldown', /"cooldowns":\["[a-z_:]*goat_horn [\d.]+ s"/],
  ['in water', /"in":"water"/],
  ['air below full', /"air":"\d+\/20"/],
  ['dimension', /"dimension":"the_nether"/],
  ['inspect: where it died', /"deaths":\[\{"pos"/],
  ['inspect: a remembered ore with its age', /\[you inspected [^\]]*\] .*"remembered":\[\{"block":"iron_ore"[^}]*"seen":"\d+ (s|min) ago"/],
  // A9 "Remembers what it saw": threats and structures, asked about from a closed room (none in sight)
  ['inspect: where it saw zombies, with their age', /\[you inspected [^\]]*\] .*"threat":"zombie","pos":\[[^\]]*\],"dist":\d+,"seen":"\d+ (s|min) ago","most":2/],
  ['inspect: where it saw lava', /\[you inspected [^\]]*\] .*"threat":"lava"[^}]*"seen":"\d+ (s|min) ago"/],
  ['inspect: a deep drop and how deep', /\[you inspected [^\]]*\] .*"threat":"drop"[^}]*"seen":"\d+ (s|min) ago","depth":\d+/],
  ['a village it saw (from the bell, beds and a villager)', /"kind":"village","pos":\[[^\]]*\],[^}]*"seen":"\d+ (s|min) ago"/],
  ['a ravine it saw', /"kind":"ravine","pos":\[[^\]]*\],[^}]*"seen":"\d+ (s|min) ago"/],
];

async function main() {
  process.env.GMI_CHAT_MODEL ||= 'claude-haiku-5-5';
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = async (c: string) => { const r = await rcon.send(c); log.push({ t: Date.now(), event: 'rcon', c, r: r.slice(0, 160) }); return r; };
  const log: Ev[] = [];
  await assertServerFree(cmd, [AGENT, TESTER]);
  const a = ARENAS.field!;
  await buildArena(cmd, a);
  for (const c of ['gamerule advance_time false', 'time set 11000', 'gamerule spawn_mobs false', 'gamerule advance_weather false', 'weather rain', 'difficulty normal']) await cmd(c);

  // every request the model received, as sent
  const reqs: ModelRequest[] = [];
  const base = conf.provider;
  const provider: ModelProvider = { name: base.name, price: base.price, complete: (req) => { reqs.push(req); return base.complete(req); } };
  const t0 = Date.now();
  const stage = (name: string) => { log.push({ t: Date.now(), event: 'stage', name }); console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${name}`); };
  const agent = createAgent({
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, chatProvider: provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.5,
    stateDir: `artifacts/mind/perception-${new Date(t0).toISOString().replace(/[:.]/g, '-')}`,
    log: (event, data) => { log.push({ t: Date.now(), event, ...data }); if (/^(say|inspect|look|task|chat_rejected)$/.test(event)) console.log(`  ${event} ${JSON.stringify(data).slice(0, 300)}`); },
  });
  await spawned(agent);
  agent.tasks.on('work', (w: { kind: string }) => log.push({ t: Date.now(), event: 'work', ...w }));
  const [cx, cy, cz] = world(a, 32, 1, 32);
  const at = (dx: number, dy: number, dz: number) => `${cx + dx} ${cy + dy} ${cz + dz}`;
  await cmd(`clear ${AGENT}`);
  await cmd(`effect clear ${AGENT}`);
  await cmd(`xp set ${AGENT} 0 levels`);
  // keep the field loaded while blocks are placed around the agent (a setblock right after a teleport can land in an unloaded chunk)
  await cmd(`forceload add ${cx - 40} ${cz - 20} ${cx + 20} ${cz + 40}`);
  await cmd(`tp ${AGENT} ${cx + 0.5} ${cy} ${cz + 0.5} 0 0`);
  await waitFor(() => !!agent.blockAt(new Vec3(cx + 6, cy, cz - 9)) && agent.entity.position.distanceTo(new Vec3(cx + 0.5, cy, cz + 0.5)) < 1, 10_000);
  await sleep(1500);
  // what an earlier run dropped (its death at the end) would crowd the nearest-entities list
  await cmd(`kill @e[type=minecraft:item,x=${cx},y=${cy},z=${cz},distance=..60]`);
  await cmd(`kill @e[type=minecraft:experience_orb,x=${cx},y=${cy},z=${cz},distance=..60]`);

  stage('its own body: an enchanted sword held, a helmet, a pickaxe about to break, speed, 5 levels; rain, dusk soon');
  const sword = await cmd(`item replace entity ${AGENT} weapon.mainhand with minecraft:diamond_sword[enchantments={sharpness:3}]`);
  if (!/Replaced/i.test(sword)) await cmd(`item replace entity ${AGENT} weapon.mainhand with minecraft:diamond_sword[enchantments={levels:{sharpness:3}}]`);
  await cmd(`item replace entity ${AGENT} armor.head with minecraft:iron_helmet`);
  await cmd(`item replace entity ${AGENT} weapon.offhand with minecraft:shield`);
  await cmd(`give ${AGENT} minecraft:iron_pickaxe[damage=240]`);
  await cmd(`effect give ${AGENT} minecraft:speed 300 1`);
  await cmd(`xp add ${AGENT} 5 levels`);

  stage('what is around: an iron ore in sight, a chest; a diamond ore behind a wall');
  await cmd(`setblock ${at(3, 0, -3)} minecraft:iron_ore`);
  await cmd(`setblock ${at(-3, 0, 2)} minecraft:chest`);
  await cmd(`fill ${at(-6, 0, -6)} ${at(6, 4, -6)} minecraft:stone`);
  await cmd(`setblock ${at(0, 0, -9)} minecraft:diamond_ore`);
  await cmd(`setblock ${at(-2, 0, -3)} minecraft:oak_door[facing=south,half=lower]`);
  await cmd(`setblock ${at(-2, 1, -3)} minecraft:oak_door[facing=south,half=upper]`);
  if (log.some((e) => e.event === 'rcon' && /not loaded/.test(String(e.r)))) throw new Error('the field was not loaded around the agent');

  stage('a player with a bow and a leather chestplate, crouching; a zombie with an iron sword');
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
  await spawned(tester);
  await cmd(`clear ${TESTER}`);
  await cmd(`gamemode creative ${TESTER}`);
  await cmd(`tp ${TESTER} ${cx + 4.5} ${cy} ${cz + 3.5}`);
  await cmd(`item replace entity ${TESTER} weapon.mainhand with minecraft:bow`);
  await cmd(`item replace entity ${TESTER} armor.chest with minecraft:leather_chestplate`);
  tester.setControlState('sneak', true);
  let z = await cmd(`summon minecraft:zombie ${at(16, 0, -2)} {NoAI:1b,PersistenceRequired:1b,equipment:{mainhand:{id:"minecraft:iron_sword",count:1},head:{id:"minecraft:iron_helmet",count:1}}}`);
  if (!/Summoned/i.test(z)) z = await cmd(`summon minecraft:zombie ${at(16, 0, -2)} {NoAI:1b,PersistenceRequired:1b,HandItems:[{id:"minecraft:iron_sword",count:1},{}]}`);
  await sleep(2500);
  const snapshot = { self: selfState(agent, agent.senses ?? undefined), around: surroundings(agent), inSight: perceive(agent) };
  console.log(`  snapshot ${JSON.stringify({ self: snapshot.self, around: snapshot.around, entities: snapshot.inSight.entities })}`);
  const boundaryOk = !JSON.stringify(snapshot.inSight).includes('diamond_ore');

  const ask = async (line: string, ms = 20_000) => {
    const n = log.length;
    tester.chat(line);
    await waitFor(() => log.slice(n).some((e) => e.event === 'say'), ms);
    await sleep(500);
    return log.slice(n).filter((e) => e.event === 'say').map((e) => String(e.message));
  };
  const answers: Record<string, string[]> = {};
  answers.body = await ask('Alpha, what are you holding and wearing, and how is your pickaxe?');
  answers.me = await ask('Alpha, what am I holding?');

  stage('things happen: a zombie sound behind the wall, the player builds and breaks, the zombie is hurt and killed');
  tester.setControlState('sneak', false);
  await cmd(`playsound minecraft:entity.zombie.ambient hostile ${AGENT} ${at(0, 1, -10)} 1 1`);
  await cmd(`playsound minecraft:entity.creeper.primed hostile ${AGENT} ${at(-4, 0, 4)} 1 1`);
  await cmd(`give ${TESTER} minecraft:oak_planks 8`);
  await sleep(500);
  const planks = tester.inventory.items().find((i) => i.name === 'oak_planks');
  if (planks) await tester.equip(planks, 'hand');
  for (const dx of [1, 2]) {
    const floor = tester.blockAt(new Vec3(cx + 4 + dx, cy - 1, cz + 1));
    if (floor) await bounded(tester.placeBlock(floor, new Vec3(0, 1, 0))).catch((err) => log.push({ t: Date.now(), event: 'tester_place_failed', message: String(err) }));
    await sleep(300);
  }
  await sleep(2000);
  await cmd(`gamemode survival ${TESTER}`); // breaking by hand takes a while in survival: others see it in progress
  await sleep(300);
  const placed = tester.blockAt(new Vec3(cx + 6, cy, cz + 1));
  if (placed?.name === 'oak_planks') await bounded(tester.dig(placed)).catch((err) => log.push({ t: Date.now(), event: 'tester_dig_failed', message: String(err) }));
  await sleep(1000);
  await cmd(`summon minecraft:item ${(tester.entity.position.x + 0.5).toFixed(1)} ${cy} ${tester.entity.position.z.toFixed(1)} {Item:{id:"minecraft:apple",count:1}}`);
  await sleep(1500);
  await cmd(`damage @e[type=minecraft:zombie,limit=1,sort=nearest,x=${cx},y=${cy},z=${cz}] 2 minecraft:generic`);
  await sleep(6000);
  await cmd(`kill @e[type=minecraft:zombie,x=${cx},y=${cy},z=${cz},distance=..20]`);
  await sleep(2500);
  answers.noticed = await ask('Alpha, what happened around here just now? did you hear anything?');
  answers.door = await ask(`Alpha, inspect the door at ${at(-2, 0, -3)}: is it open, and which way does it face?`);
  // the player walks towards it while asking: where it is heading comes from inspect
  tester.lookAt(agent.entity.position.offset(0, 1.6, 0));
  tester.setControlState('back', true);
  answers.heading = await ask('Alpha, inspect me: am I moving, and which way?');
  tester.setControlState('back', false);

  stage('it walks off out of sight of the iron, then is asked where it saw iron');
  agent.memory.save();
  await cmd(`tp ${AGENT} ${cx + 0.5 - 26} ${cy} ${cz + 0.5 + 24} 0 0`);
  await cmd(`tp ${TESTER} ${cx + 3.5 - 26} ${cy} ${cz + 0.5 + 24}`);
  await cmd(`fill ${at(-30, 0, 18)} ${at(-20, 4, 18)} minecraft:stone`);
  await sleep(2500);
  const ironInSight = perceive(agent).blocks.some((b) => b.block === 'iron_ore');
  answers.iron = await ask('Alpha, where did you see iron?', 30_000);

  stage('asked for raw iron with none in sight: it goes back to the ore it remembers');
  const nGet = log.length;
  answers.get = await ask('Alpha, get me 1 raw iron');
  const gotIron = await waitFor(() => (agent.inventory.items().find((i) => i.name === 'raw_iron')?.count ?? 0) >= 1, 60_000);
  const revisits = log.slice(nGet).filter((e) => e.event === 'work' && (e as { kind?: string }).kind === 'revisit');
  await sleep(1000);

  stage('the player asks for something, then what it remembers of them');
  answers.come = await ask('Alpha, come here');
  await waitFor(() => log.some((e) => e.event === 'task' && e.type === 'done' && e.source === 'player'), 15_000);
  await sleep(1000);
  answers.player = await ask('Alpha, inspect what you remember about me: what have I asked you so far, and did it work out?', 30_000);

  stage('night: where it is dark enough for mobs');
  await cmd('time set 18000');
  await sleep(1000);
  answers.dark = await ask('Alpha, inspect where it is dark enough for mobs to spawn near you');

  stage('a goat horn blown: its cooldown');
  await cmd(`give ${AGENT} minecraft:goat_horn`);
  await sleep(700);
  const horn = agent.inventory.items().find((i) => i.name === 'goat_horn');
  if (horn) { await agent.equip(horn, 'hand'); agent.activateItem(); await sleep(400); agent.deactivateItem(); }
  answers.cooldown = await ask('Alpha, can you blow that horn again right now?');

  stage('under water, a glass lid above: in water, air going down');
  const ap = agent.entity.position.floored();
  const box = (y0: number, y1: number, b: string) => cmd(`fill ${ap.x - 1} ${ap.y + y0} ${ap.z - 1} ${ap.x + 1} ${ap.y + y1} ${ap.z + 1} ${b}`);
  await box(0, 2, 'minecraft:water');
  await box(3, 3, 'minecraft:glass');
  await sleep(3500);
  answers.water = await ask('Alpha, you ok in there?');
  await box(0, 3, 'minecraft:air');

  stage('the nether roof: its dimension');
  await cmd(`execute in minecraft:the_nether run tp ${AGENT} 0.5 128 0.5`);
  await waitFor(() => String(agent.game.dimension).includes('nether'), 15_000);
  await sleep(2000);
  answers.nether = await ask('Alpha, where are you now?');
  await cmd(`execute in minecraft:overworld run tp ${AGENT} ${cx + 0.5} ${cy} ${cz + 0.5}`);
  await waitFor(() => String(agent.game.dimension).includes('overworld'), 15_000);
  await sleep(2000);

  stage('threats and structures: two zombies, a lava pit, a trench, a bell with beds and a villager; then shut in a stone room and asked');
  await cmd(`fill ${at(-6, -2, 4)} ${at(-4, -2, 6)} minecraft:stone`);
  await cmd(`setblock ${at(-5, -1, 5)} minecraft:lava`);
  await cmd(`fill ${at(8, -1, -10)} ${at(10, -1, 10)} minecraft:air`);
  await cmd(`setblock ${at(-12, 0, 12)} minecraft:bell`);
  for (const dx of [-15, -13]) { await cmd(`setblock ${at(dx, 0, 9)} minecraft:red_bed[facing=north,part=head]`); await cmd(`setblock ${at(dx, 0, 10)} minecraft:red_bed[facing=north,part=foot]`); }
  await cmd(`summon minecraft:villager ${at(-11, 0, 10)} {NoAI:1b,PersistenceRequired:1b}`);
  for (const [dx, dz] of [[-8, -3], [-9, -4]] as const) await cmd(`summon minecraft:zombie ${at(dx, 0, dz)} {NoAI:1b,PersistenceRequired:1b}`);
  await cmd(`tp ${AGENT} ${cx + 0.5} ${cy} ${cz + 0.5} 0 0`);
  await sleep(4000);
  await cmd(`kill @e[type=minecraft:zombie,x=${cx},y=${cy},z=${cz},distance=..30]`);
  await cmd(`fill ${at(-28, 0, 26)} ${at(-24, 4, 30)} minecraft:stone hollow`);
  await cmd(`tp ${AGENT} ${cx + 0.5 - 26} ${cy + 1} ${cz + 0.5 + 28}`);
  await sleep(3000);
  const fromRoom = perceive(agent);
  const roomShut = !fromRoom.entities.some((e) => /zombie|villager/.test(e.type)) && !fromRoom.blocks.some((b) => /bell|lava|bed/.test(b.block));
  const pos0 = agent.entity.position, dim0 = 'overworld';
  const kept = { threats: agent.memory.threatsFor(pos0, dim0).map((t) => `${t.threat} ${t.seen}${t.most ? ` most ${t.most}` : ''}${t.depth ? ` depth ${t.depth}` : ''}`), structures: agent.memory.structuresFor(pos0, dim0).map((x) => `${x.kind} ${x.seen} (${x.from.join(', ')})`) };
  agent.memory.save();
  answers.threats = await ask('Alpha, where did you see zombies, and is there any lava or a big drop near here I should watch out for?', 30_000);
  answers.structures = await ask('Alpha, have you seen a village or a ravine around here? where?', 30_000);
  await cmd(`fill ${at(-28, 0, 26)} ${at(-24, 4, 30)} minecraft:air`);
  await cmd(`kill @e[type=minecraft:villager,x=${cx},y=${cy},z=${cz},distance=..40]`);
  await cmd(`tp ${AGENT} ${cx + 0.5} ${cy} ${cz + 0.5}`);
  await sleep(1000);

  stage('it dies, then is asked where');
  await cmd(`kill ${AGENT}`);
  await waitFor(() => log.some((e) => e.event === 'respawned'), 20_000);
  await sleep(2000);
  answers.death = await ask('Alpha, inspect where you died');

  agent.quit(); tester.quit();
  await sleep(500);
  await buildArena(cmd, a); // put the field back as it was
  for (const c of ['weather clear', 'time set 3000']) await cmd(c);
  await cmd(`forceload remove ${cx - 40} ${cz - 20} ${cx + 20} ${cz + 40}`);
  await rcon.end();

  const sent = reqs.map((r) => JSON.stringify(r.messages.at(-1)?.content ?? '')).map((s) => JSON.parse(s) as string);
  const rows = ROWS.map(([row, re]) => ({ row, reachedModel: sent.some((s) => re.test(s)) }));
  const calls = log.filter((e) => e.event === 'model_call') as Array<Ev & { spentUsd: number; purpose: string }>;
  const result = {
    run: new Date(t0).toISOString(), commit: spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim(),
    dirty: spawnSync('git', ['status', '--porcelain', 'adapter', 'scripts']).stdout.toString().trim().length > 0,
    model: process.env.GMI_CHAT_MODEL, durationS: Math.round((Date.now() - t0) / 1000),
    rowsReached: `${rows.filter((r) => r.reachedModel).length}/${rows.length}`, rows,
    boundary: { diamondOreBehindWallOutOfSight: boundaryOk, ironOutOfSightAfterWalkingAway: !ironInSight },
    // A9 "Remembers what it saw": a resource seen once is found again after walking out of sight of it
    foundAgain: { gotRawIron: gotIron, revisits: revisits.map(({ t: _t, event: _e, ...r }) => r) },
    // A9: threats and structures it kept (read from its memory, asked about from a closed room)
    threatsAndStructures: { roomShut, kept },
    inspectCalls: log.filter((e) => e.event === 'inspect').map((e) => e.q), answers, snapshot,
    modelCalls: calls.length, byPurpose: Object.fromEntries([...new Set(calls.map((c) => c.purpose))].map((p) => [p, calls.filter((c) => c.purpose === p).length])), spentUsd: calls.at(-1)?.spentUsd ?? 0,
  };
  const file = `artifacts/mind/perception-${result.run.replace(/[:.]/g, '-')}.json`;
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(file, JSON.stringify({ ...result, requests: sent, log }, null, 2));
  if (process.argv.includes('--save')) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/perception-${result.run.replace(/[:.]/g, '-')}.json`, JSON.stringify(result, null, 2)); }
  console.log(JSON.stringify({ ...result, snapshot: undefined }, null, 2));
  console.log(`-> ${file}`);
  process.exit(0);
}

main().catch((err) => { console.error('PROBE ERROR', err); process.exit(1); });

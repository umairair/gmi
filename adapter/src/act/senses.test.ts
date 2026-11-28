/**
 * Perception boundaries (ROADMAP A11 "Perception parity"): what a player legitimately knows reaches
 * the model, and nothing else does. A real prismarine world and blocks, a bot reduced to the fields
 * perception reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import registryLoader from 'prismarine-registry';
import chunkLoader from 'prismarine-chunk';
import worldLoader from 'prismarine-world';
import { Vec3 } from 'vec3';
import { inspect } from './inspect.ts';
import { WorldMemory } from './memory.ts';
import { perceive } from './perceive.ts';
import { direction, selfState, Senses, surroundings, timeOfDay } from './senses.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const registry = (registryLoader as any)('1.21.11');
const Chunk = (chunkLoader as any)(registry);
const World = (worldLoader as any)(registry);

/** a stone floor at y 63 around the origin, the bot standing on it at (0.5, 64, 0.5), plus `blocks` */
function world(blocks: Record<string, string> = {}) {
  const w = new World(null, null, 0).sync;
  for (let cx = -2; cx <= 1; cx++) for (let cz = -2; cz <= 1; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) { c.setBlockStateId(new Vec3(x, 63, z), registry.blocksByName.stone.defaultState); for (let y = 64; y < 80; y++) c.setSkyLight(new Vec3(x, y, z), 15); }
    w.setColumn(cx, cz, c);
  }
  const set = (k: string, name: string) => w.setBlockStateId(new Vec3(...(k.split(',').map(Number) as [number, number, number])), registry.blocksByName[name].defaultState);
  for (const [k, name] of Object.entries(blocks)) set(k, name);
  const bot = Object.assign(new EventEmitter(), {
    username: 'GMI_Alpha', registry, world: w, blockAt: (p: Vec3) => w.getBlock(p.floored()),
    game: { minY: -64, height: 384, dimension: 'overworld' }, time: { timeOfDay: 6000 }, isRaining: false, thunderState: 0,
    entity: { id: 1, type: 'player', username: 'GMI_Alpha', position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, height: 1.8, effects: {} },
    entities: {} as Record<number, any>, players: {}, inventory: { slots: [] as any[], items: () => [] }, heldItem: null, experience: { level: 0 },
  });
  bot.entities[1] = bot.entity;
  return { bot: bot as unknown as Bot & EventEmitter, set };
}
const mob = (id: number, name: string, pos: Vec3, extra: Record<string, unknown> = {}) => ({ id, type: name === 'player' ? 'player' : 'hostile', name, position: pos, velocity: new Vec3(0, 0, 0), yaw: 0, height: 1.9, metadata: [], equipment: [], ...extra });
/** a stone wall across x -6..6, y 64..70 at z = -4: everything north of it is out of sight */
const WALL = Object.fromEntries(Array.from({ length: 13 * 7 }, (_, i) => [`${(i % 13) - 6},${64 + Math.floor(i / 13)},-4`, 'stone']));

test('behind a wall: a chest and a zombie past it are neither in sight nor inspectable as now; in the open they are', () => {
  const { bot } = world({ ...WALL, '0,64,-7': 'chest' });
  (bot.entities as any)[2] = mob(2, 'zombie', new Vec3(1.5, 64, -8.5));
  const seen = perceive(bot);
  assert.ok(!seen.blocks.some((b) => b.block === 'chest'));
  assert.ok(!seen.entities.some((e) => e.type === 'zombie'));
  assert.equal(inspect(bot, { at: [0, 64, -7] }).seen, 'no');
  assert.equal(inspect(bot, { entity: 2 }).seen, 'no');
  assert.ok(!('in_sight' in inspect(bot, { kind: 'chest' })));
  const open = world({ '0,64,-7': 'chest' }).bot;
  (open.entities as any)[2] = mob(2, 'zombie', new Vec3(1.5, 64, -8.5), { equipment: [{ name: 'iron_sword' }, null, null, null, null, { name: 'iron_helmet' }] });
  assert.ok(perceive(open).blocks.some((b) => b.block === 'chest'));
  const z = perceive(open).entities.find((e) => e.type === 'zombie')!;
  assert.equal(z.holds, 'iron_sword');
  assert.deepEqual(z.wears, ['iron_helmet']);
  const b = inspect(open, { at: [0, 64, -7] });
  assert.equal(b.seen, 'now');
  assert.equal((b.states as { facing: string }).facing, 'north');
  assert.equal(inspect(open, { entity: 2 }).holds, 'iron_sword');
});

test('unexplored: a block in a chunk it never loaded is unknown, not guessed', () => {
  const { bot } = world();
  const a = inspect(bot, { at: [200, 64, 200] });
  assert.equal(a.seen, 'no');
  assert.match(String(a.note), /not seen that far/);
});

test('others\' inventories and health stay hidden: only what they visibly hold and wear', () => {
  const { bot } = world();
  (bot.entities as any)[3] = mob(3, 'player', new Vec3(3.5, 64, 0.5), { username: 'umairforce', type: 'player', health: 7, inventory: ['diamond'], equipment: [{ name: 'bow' }, null, { name: 'leather_boots' }, null, null, null] });
  const p = inspect(bot, { entity: 3 });
  assert.equal(p.holds, 'bow');
  assert.deepEqual(p.wears, ['leather_boots']);
  const text = JSON.stringify(p) + JSON.stringify(perceive(bot));
  assert.doesNotMatch(text, /diamond|"health"/);
});

test('memory: an ore seen once is recalled after walking away, labelled remembered; seen gone, it is forgotten', () => {
  const { bot, set } = world({ '2,64,-3': 'iron_ore' });
  let now = 1_000_000;
  const mem = new WorldMemory('GMI_Alpha', null, () => {}, () => now);
  mem.update(bot, true);
  assert.equal(mem.recall('iron', bot.entity.position, 'overworld').length, 1);
  // it walks off behind a wall: the ore is out of sight, still remembered with its age
  bot.entity.position = new Vec3(0.5, 64, 10.5);
  set('-1,64,9', 'stone'); for (let x = -6; x <= 6; x++) for (let y = 64; y < 71; y++) set(`${x},${y},8`, 'stone');
  now += 5 * 60_000;
  mem.update(bot, true);
  const k = inspect(bot, { kind: 'iron' }, { memory: mem });
  assert.ok(!('in_sight' in k));
  assert.deepEqual((k.remembered as Array<{ pos: number[]; seen: string }>)[0]!.pos, [2, 64, -3]);
  assert.equal((k.remembered as Array<{ seen: string }>)[0]!.seen, '5 min ago');
  // back in sight and mined out: forgotten
  bot.entity.position = new Vec3(0.5, 64, 0.5);
  set('2,64,-3', 'air');
  mem.update(bot, true);
  assert.equal(mem.recall('iron', bot.entity.position, 'overworld').length, 0);
});

test('senses: a sound behind a wall is heard with a direction; its own sounds and a block changing out of sight are not noticed', () => {
  const { bot, set } = world(WALL);
  let now = 0;
  const notable: string[] = [];
  const s = new Senses(bot, { now: () => now, onNotable: (n) => notable.push(n.what) });
  s.sound('minecraft:entity.zombie.ambient', new Vec3(0.5, 64, -9.5));
  s.sound('minecraft:block.stone.break', new Vec3(1.5, 63.5, 0.5)); // its own pick
  now = 1000;
  s.sound('minecraft:entity.creeper.primed', new Vec3(3.5, 64, 2.5));
  const heard = s.recent().map((n) => n.what);
  assert.deepEqual(heard, ['heard zombie ambient, 10 m north (out of sight)', 'heard creeper primed, 4 m southeast']);
  assert.deepEqual(notable, ['heard creeper primed, 4 m southeast']);
  // a block broken behind the wall: not seen, so not noticed
  const before = bot.blockAt(new Vec3(0, 64, -6));
  set('0,64,-6', 'oak_planks');
  bot.emit('blockUpdate', before, bot.blockAt(new Vec3(0, 64, -6)));
  s.flushBlocks();
  assert.equal(s.recent().length, 2);
  s.stop();
});

test('senses: a player placing blocks in sight is one line', () => {
  const { bot, set } = world();
  (bot.entities as any)[3] = mob(3, 'player', new Vec3(4.5, 64, -2.5), { username: 'umairforce', type: 'player' });
  const s = new Senses(bot, { now: () => 0 });
  for (const x of [5, 6, 7]) {
    const before = bot.blockAt(new Vec3(x, 64, -3));
    set(`${x},64,-3`, 'oak_planks');
    bot.emit('blockUpdate', before, bot.blockAt(new Vec3(x, 64, -3)));
  }
  s.flushBlocks();
  assert.deepEqual(s.recent().map((n) => n.what), ['umairforce placed 3 oak_planks around 5 64 -3']);
  s.stop();
});

test('self state and surroundings: compact, only fields that say something', () => {
  const { bot } = world();
  assert.deepEqual(selfState(bot), {});
  assert.deepEqual(surroundings(bot), { time: 'day, dusk in 5.5 min' });
  (bot as any).time.timeOfDay = 20_000; (bot as any).isRaining = true; (bot as any).oxygenLevel = 12; (bot as any).experience.level = 3;
  assert.deepEqual(surroundings(bot), { time: 'night, dawn in 2.9 min', weather: 'rain' });
  assert.deepEqual(selfState(bot), { air: '12/20', xp_level: 3 });
  assert.equal(timeOfDay({ time: { timeOfDay: 23_800 } } as unknown as Bot), 'day, dusk in 10.6 min');
  assert.equal(direction(new Vec3(0, 64, 0), new Vec3(0, 54, 0)), '10 m below');
});

test('senses: a mob it hits itself is not news; one hurt by something else is', () => {
  const { bot } = world();
  let now = 0;
  (bot as any).attack = () => {};
  (bot.entities as any)[2] = mob(2, 'zombie', new Vec3(2.5, 64, 0.5));
  const s = new Senses(bot, { now: () => now });
  (bot as any).attack(bot.entities[2]);
  bot.emit('entityHurt', bot.entities[2]);
  assert.equal(s.recent().length, 0);
  now = 10_000;
  bot.emit('entityHurt', bot.entities[2]);
  assert.deepEqual(s.recent().map((n) => n.what), ['the zombie got hurt, 3 m east']);
  s.stop();
});

test('people: where it last saw a player and what passed between them, recalled by name', () => {
  const { bot } = world();
  let now = 0;
  const mem = new WorldMemory('GMI_Alpha', null, () => {}, () => now);
  (bot.entities as any)[3] = mob(3, 'player', new Vec3(3.5, 64, 0.5), { username: 'umairforce', type: 'player' });
  mem.update(bot, true);
  mem.dealt('umairforce', 'asked you to get 3 oak_log: done');
  delete (bot.entities as any)[3];
  now = 120_000;
  const p = inspect(bot, { kind: 'Umairforce' }, { memory: mem });
  assert.deepEqual(p.last_seen, { pos: [3, 64, 0], seen: '2 min ago' });
  assert.deepEqual(p.between_you, [{ what: 'asked you to get 3 oak_log: done', when: '2 min ago' }]);
  // and what chat sees of them every line
  assert.deepEqual(mem.peopleFor('overworld'), [{ name: 'umairforce', seen: '2 min ago', recent: ['asked you to get 3 oak_log: done (2 min ago)'] }]);
});

test('a player\'s heading comes from their moves (the server sends players\' positions, not velocity); a kill is one line', () => {
  const { bot } = world();
  let now = 0;
  const p = mob(3, 'player', new Vec3(8.5, 64, 0.5), { username: 'umairforce', type: 'player' });
  (bot.entities as any)[3] = p;
  const s = new Senses(bot, { now: () => now });
  bot.emit('entityMoved', p);
  now = 500; p.position = new Vec3(6.5, 64, 0.5);
  bot.emit('entityMoved', p);
  assert.match(String(inspect(bot, { entity: 3 }, { senses: s }).moving), /^coming towards you at 4 m\/s$/);
  now = 2000;
  assert.equal(inspect(bot, { entity: 3 }, { senses: s }).moving, 'still');
  (bot.entities as any)[2] = mob(2, 'zombie', new Vec3(2.5, 64, 0.5));
  bot.emit('entityHurt', bot.entities[2]);
  now = 2300;
  bot.emit('entityDead', bot.entities[2]);
  assert.deepEqual(s.recent().map((n) => n.what), ['the zombie died, 3 m east']);
  s.stop();
});

test('who hit it comes from the damage packet: the player it names is remembered, once per hit window', () => {
  const { bot } = world();
  let now = 0;
  const client = new EventEmitter();
  (bot as any)._client = client;
  (bot.entities as any)[3] = mob(3, 'player', new Vec3(6.5, 64, 0.5), { username: 'Alex', type: 'player' });
  (bot.entities as any)[4] = mob(4, 'zombie', new Vec3(2.5, 64, 0.5));
  const hits: string[] = [];
  const s = new Senses(bot, { now: () => now, onPlayer: (name, what) => hits.push(`${name}: ${what}`) });
  client.emit('damage_event', { entityId: 1, sourceTypeId: 0, sourceCauseId: 5, sourceDirectId: 5 }); // a zombie: not a player
  client.emit('damage_event', { entityId: 4, sourceTypeId: 0, sourceCauseId: 4, sourceDirectId: 4 }); // someone else was hit
  client.emit('damage_event', { entityId: 1, sourceTypeId: 0, sourceCauseId: 4, sourceDirectId: 4 }); // Alex hit it (6 blocks away: no swing needed)
  now = 2000;
  client.emit('damage_event', { entityId: 1, sourceTypeId: 0, sourceCauseId: 4, sourceDirectId: 4 });
  assert.deepEqual(hits, ['Alex: hit you']);
  assert.deepEqual(s.recent().map((n) => n.what), ['Alex hit you']);
  s.stop();
});

test('memory: threats (zombies, lava, a deep drop) and structures as wholes (a ravine, a village, a camp) are kept with when, survive a restart, and are forgotten when seen gone', () => {
  const trench: Record<string, string> = {};
  for (let x = 4; x <= 6; x++) for (let z = -12; z <= 12; z++) trench[`${x},63,${z}`] = 'air'; // a ravine: floor both sides of it
  const { bot, set } = world({ ...trench, '-3,64,-3': 'lava', '-10,64,6': 'bell', '-12,64,8': 'red_bed', '-12,64,10': 'red_bed', '-3,64,10': 'chest', '-2,64,11': 'crafting_table', '-4,64,11': 'furnace' });
  (bot.entities as any)[2] = mob(2, 'zombie', new Vec3(1.5, 64, -8.5));
  (bot.entities as any)[3] = mob(3, 'zombie', new Vec3(2.5, 64, -7.5)); // across an 8-block boundary from the first: still one group
  (bot.entities as any)[4] = mob(4, 'villager', new Vec3(-10.5, 64, 9.5), { type: 'passive' });
  const file = join(mkdtempSync(join(tmpdir(), 'mem-')), 'seen.json');
  let now = 1_000_000;
  const mem = new WorldMemory('GMI_Alpha', file, () => {}, () => now);
  mem.update(bot, true);
  const threats = mem.threatsFor(bot.entity.position, 'overworld');
  assert.deepEqual(threats.find((t) => t.threat === 'zombie')?.most, 2, 'two zombies seen at once in one cell');
  assert.ok(threats.some((t) => t.threat === 'lava'));
  assert.ok(threats.some((t) => t.threat === 'drop' && t.depth! >= 8));
  assert.ok(!threats.some((t) => t.threat === 'villager'), 'villagers are not threats');
  const kinds = mem.structuresFor(bot.entity.position, 'overworld').map((s) => s.kind);
  assert.ok(kinds.includes('ravine') && kinds.includes('village'), kinds.join());
  assert.ok(!kinds.includes('camp'), 'chests by a village are the village\'s');
  // the zombies leave; minutes later, after a restart, it still knows where they were, labelled with the age
  delete (bot.entities as any)[2]; delete (bot.entities as any)[3];
  mem.save();
  now += 3 * 60_000;
  const again = new WorldMemory('GMI_Alpha', file, () => {}, () => now);
  const z = inspect(bot, { kind: 'zombies' }, { memory: again });
  assert.equal((z.remembered_sightings as Array<{ seen: string }>)[0]!.seen, '3 min ago');
  const all = inspect(bot, { kind: 'remembered' }, { memory: again });
  assert.ok((all.structures as Array<{ kind: string; seen: string }>).some((s) => s.kind === 'village' && s.seen === '3 min ago'));
  assert.ok((inspect(bot, { kind: 'threats' }, { memory: again }).threats as unknown[]).length >= 3);
  // the lava is gone and the ravine filled in, in sight: forgotten
  set('-3,64,-3', 'air');
  for (const k of Object.keys(trench)) set(k, 'stone');
  again.update(bot, true);
  const left = again.threatsFor(bot.entity.position, 'overworld').map((t) => t.threat);
  assert.deepEqual(left, ['zombie']);
  assert.ok(!again.structuresFor(bot.entity.position, 'overworld').some((s) => s.kind === 'ravine'));
});

test('memory: a cliff edge is a drop, not a ravine; a chest, crafting table and furnace together away from a village are a camp', () => {
  const cliff: Record<string, string> = {};
  for (let x = 4; x <= 31; x++) for (let z = -16; z <= 16; z++) cliff[`${x},63,${z}`] = 'air';
  const { bot } = world({ ...cliff, '-3,64,10': 'chest', '-2,64,11': 'crafting_table', '-4,64,11': 'furnace' });
  const mem = new WorldMemory('GMI_Alpha', null, () => {}, () => 0);
  mem.update(bot, true);
  // walking along the edge and back, scanning as it goes
  const start = bot.entity.position.clone();
  for (const z of [-12, 12, 0]) { bot.entity.position = new Vec3(0.5, 64, z + 0.5); mem.update(bot, true); }
  bot.entity.position = start;
  const drops = mem.threatsFor(bot.entity.position, 'overworld', 'drop', 99);
  assert.ok(drops.length > 0);
  // one edge, one record per stretch: no two drop records closer than the merge distance (a record that moved to each newest column walked along the edge and left near-duplicates)
  for (const a of drops) for (const b of drops) if (a !== b) assert.ok(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]) > 12, `drop records ${a.pos} and ${b.pos} (${drops.length} in all)`);
  const s = mem.structuresFor(bot.entity.position, 'overworld');
  assert.deepEqual(s.map((x) => x.kind), ['camp']);
  assert.deepEqual([...s[0]!.from].sort(), ['chest', 'crafting_table', 'furnace']);
});

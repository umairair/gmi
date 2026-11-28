/**
 * `inspect` (ROADMAP A11 "Inspect on demand"): what the default observation leaves out, when the
 * model asks: one block's states and light, one entity's details and equipment, everything of a
 * kind in sight, or what it remembers of a kind. Each answer is labelled `seen: "now"`,
 * `seen: "<age> ago"` (remembered: it may have changed) or `inferred` (heard, not seen). Nothing out
 * of sight is answered as current: a block behind a wall or an entity out of view is refused or
 * comes only from memory.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { lineOfSight } from '../tasks/gather.ts';
import { eyeOf } from './body.ts';
import { builtReason } from './built.ts';
import { agoMs, type Person, type WorldMemory } from './memory.ts';
import { chestNote, contentsAt, equipmentOf, facingOf, looksOf, perceive, visibleBlocks } from './perceive.ts';
import { direction, type Senses } from './senses.ts';

export interface InspectQuery { at?: [number, number, number] | null; entity?: number | null; kind?: string | null }

const RANGE = 24;
const r1 = (v: number) => Math.round(v * 10) / 10;
const dimOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');

/** Answer one inspect query from what the agent perceives now and remembers. */
export function inspect(bot: Bot, q: InspectQuery, d: { memory?: WorldMemory; senses?: Senses } = {}): Record<string, unknown> {
  if (!bot.entity) return { error: 'not in the world' };
  if (Array.isArray(q.at) && q.at.length === 3) return inspectBlock(bot, new Vec3(...q.at.map(Math.floor) as [number, number, number]), d);
  if (typeof q.entity === 'number') return inspectEntity(bot, q.entity, d.senses);
  if (typeof q.kind === 'string' && q.kind.trim()) return inspectKind(bot, q.kind, d);
  return { error: 'give at (a block), entity (an id) or kind (a block or mob name, "dark", "remembered", "threats", "structures" or "deaths")' };
}

function inspectBlock(bot: Bot, p: Vec3, d: { memory?: WorldMemory }): Record<string, unknown> {
  const eye = eyeOf(bot), b = bot.blockAt(p), pos = [p.x, p.y, p.z];
  if (!b || p.distanceTo(eye) > RANGE || !lineOfSight(bot, eye, p)) {
    const m = d.memory?.recall('', p, dimOf(bot), 1).find((s) => s.pos.join() === pos.join());
    if (m) return { at: pos, block: m.block, seen: d.memory!.ago(m.last), note: 'remembered, not in sight now: it may have changed' };
    return { at: pos, seen: 'no', note: b ? 'you cannot see that block from here' : 'you have not seen that far' };
  }
  const props = b.getProperties() as Record<string, unknown>;
  const tools = Object.keys((b as unknown as { harvestTools?: Record<string, boolean> }).harvestTools ?? {}).map((id) => bot.registry.items[Number(id)]?.name).filter(Boolean);
  const held = contentsAt(bot, p), chest = chestNote(b);
  const light = { block: (b as unknown as { light?: number }).light, sky: (b as unknown as { skyLight?: number }).skyLight };
  const above = bot.blockAt(p.offset(0, 1, 0));
  const built = builtReason(bot, p);
  return {
    at: pos, block: b.name, seen: 'now', dist: r1(p.offset(0.5, 0.5, 0.5).distanceTo(eye)),
    // someone's build: gathering leaves it; mining it is a choice to make on purpose
    ...(built ? { built } : {}),
    ...(Object.keys(props).length ? { states: props } : {}),
    ...(tools.length ? { needs_tool: tools.length > 3 ? `${tools[0]} or better` : tools.join(' or ') } : {}),
    // light on the face a mob would stand on (the cell above a solid block)
    ...(above && b.boundingBox === 'block' ? { light_above: { block: (above as unknown as { light?: number }).light, sky: (above as unknown as { skyLight?: number }).skyLight } } : { light }),
    ...(held ? { holds: `${held.slots} (when you last closed it, ${agoMs(Date.now() - held.t)})` } : {}),
    ...(chest ? { chest } : {}),
  };
}

function inspectEntity(bot: Bot, id: number, senses?: Senses): Record<string, unknown> {
  const e = bot.entities[id], eye = eyeOf(bot);
  if (!e || e === bot.entity) return { entity: id, seen: 'no', note: 'no such entity in sight' };
  const h = (e as unknown as { height?: number }).height ?? 1;
  if (e.position.distanceTo(bot.entity.position) > RANGE * 2 || !lineOfSight(bot, eye, e.position.offset(0, h / 2, 0).floored())) return { entity: id, seen: 'no', note: 'out of sight: you cannot tell what it is doing' };
  // blocks per second: from its moves when the senses track them (players' velocity isn't sent), else the entity's own (per tick)
  const v = senses?.velocityOf(id) ?? e.velocity.scaled(20), speed = Math.hypot(v.x, v.z);
  const toMe = bot.entity.position.minus(e.position), closing = speed > 0.5 ? (v.x * toMe.x + v.z * toMe.z) / (Math.hypot(v.x, v.z) * Math.hypot(toMe.x, toMe.z) || 1) : 0;
  const moving = speed <= 0.5 ? 'still' : `${closing > 0.7 ? 'coming towards you' : closing < -0.7 ? 'going away from you' : `moving ${facingOf(Math.atan2(-v.x, -v.z))}`} at ${r1(speed)} m/s`;
  const looks = e.type === 'player' ? undefined : looksOf(bot, e);
  const vehicle = (e as unknown as { vehicle?: { name?: string } }).vehicle;
  return {
    entity: id, type: e.type === 'player' ? 'player' : e.name, ...(e.username ? { name: e.username } : {}), seen: 'now',
    pos: [r1(e.position.x), r1(e.position.y), r1(e.position.z)], where: direction(eye, e.position), facing: facingOf(e.yaw), moving,
    ...(looks ? { looks } : {}), ...equipmentOf(e),
    ...(e.type === 'player' && h < 1.7 ? { crouching: true } : {}),
    ...(vehicle ? { riding: vehicle.name } : {}),
    note: 'health, hunger and inventories of others are not visible to you',
  };
}

function inspectKind(bot: Bot, raw: string, d: { memory?: WorldMemory; senses?: Senses }): Record<string, unknown> {
  const kind = raw.toLowerCase().trim().replace(/\s+/g, '_').slice(0, 40), eye = eyeOf(bot), dim = dimOf(bot), mem = d.memory;
  if (/^(remembered|memory|places|named_places|everything)$/.test(kind)) return { places: d.memory?.placesFor(bot.entity.position, dim) ?? [], people: d.memory?.peopleFor(dim) ?? [], remembered: d.memory?.summary(bot.entity.position, dim) ?? {}, threats: d.memory?.threatsFor(bot.entity.position, dim) ?? [], structures: d.memory?.structuresFor(bot.entity.position, dim) ?? [], note: 'remembered from earlier: each may have changed since; places are the ones players named; people are the players you met; threats are where you saw hostile mobs (most: how many at once), lava and deep drops; structures are read from what you saw' };
  if (/^(threats?|dangers?|hostiles?|mobs)$/.test(kind)) return { threats: d.memory?.threatsFor(bot.entity.position, dim, '', 16) ?? [], note: 'where you saw them, remembered: mobs move, so they may be gone or elsewhere now' };
  if (/^(structures?|buildings?|landmarks?)$/.test(kind)) return { structures: d.memory?.structuresFor(bot.entity.position, dim) ?? [], note: 'remembered, read from what you saw there' };
  if (/^deaths?$/.test(kind)) return { deaths: (d.memory?.deaths ?? []).filter((x) => x.dim === dim).map((x) => ({ pos: x.pos, cause: x.cause, seen: mem!.ago(x.at) })) };
  if (/^(dark|dark_spots?|spawn_spots?)$/.test(kind)) return darkSpots(bot);
  // a player by name: what they look like and do now when in sight, where it last saw them, what passed between them
  const online = Object.values(bot.entities).find((x) => x.type === 'player' && x !== bot.entity && x.username?.toLowerCase() === kind)?.username;
  const person: [string, Person] | undefined = Object.entries(mem?.people ?? {}).find(([name]) => name.toLowerCase() === kind) ?? (online ? [online, { dealings: [] }] : undefined);
  if (person) {
    const [name, p] = person, e = Object.values(bot.entities).find((x) => x.type === 'player' && x.username === name);
    const inSight = !!e && lineOfSight(bot, eye, e.position.offset(0, 1, 0).floored()) && e.position.distanceTo(eye) <= RANGE * 2;
    return {
      player: name, ...(inSight ? inspectEntity(bot, e!.id, d.senses) : p.last ? { last_seen: { pos: p.last.pos, seen: mem!.ago(p.last.at), ...(p.last.dim !== dim ? { dimension: p.last.dim } : {}) } } : { seen: 'not yet' }),
      ...(p.dealings.length ? { between_you: p.dealings.slice(-6).map((x) => ({ what: x.what, when: mem!.ago(x.at) })) } : {}),
    };
  }
  const match = (n: string) => n.includes(kind);
  const blocks = visibleBlocks(bot, match, RANGE, 16).map((b) => ({ block: b.name, pos: [b.position.x, b.position.y, b.position.z], dist: r1(b.position.offset(0.5, 0.5, 0.5).distanceTo(eye)) }));
  const entities = perceive(bot, { blocks: false, range: RANGE, max: 40 }).entities.filter((e) => match(e.type) || (e.name !== undefined && match(e.name.toLowerCase()))).slice(0, 12);
  const now_ = new Set(blocks.map((b) => b.pos.join()));
  const remembered = (d.memory?.recall(kind, bot.entity.position, dim, 10) ?? []).filter((s) => !now_.has(s.pos.join())).map((s) => ({ block: s.block, pos: s.pos, dist: s.dist, seen: mem!.ago(s.last), ...(s.by !== mem?.agent ? { by: s.by } : {}) }));
  const one = kind.replace(/s$/, ''); // "zombies", "villages"
  const threats = (d.memory?.threatsFor(bot.entity.position, dim, one) ?? []), structures = (d.memory?.structuresFor(bot.entity.position, dim) ?? []).filter((x) => x.kind.includes(one));
  const heard = (d.senses?.all() ?? []).filter((n) => n.what.startsWith('heard ') && n.what.replace(/ /g, '_').includes(kind)).slice(-3).map((n) => ({ what: n.what, inferred: `heard ${d.senses!.ago(n.at)}` }));
  return {
    kind,
    ...(blocks.length ? { in_sight: blocks } : {}), ...(entities.length ? { entities_in_sight: entities } : {}),
    ...(remembered.length ? { remembered } : {}), ...(threats.length ? { remembered_sightings: threats } : {}), ...(structures.length ? { remembered_structures: structures } : {}), ...(heard.length ? { heard } : {}),
    ...(!blocks.length && !entities.length && !remembered.length && !threats.length && !structures.length && !heard.length ? { note: `none in sight, remembered or heard` } : {}),
  };
}

/** floor cells in sight nearby dark enough for mobs to spawn on (block light 0, and no daylight on them) */
function darkSpots(bot: Bot): Record<string, unknown> {
  const eye = eyeOf(bot), me = bot.entity.position.floored(), out: Array<[number, number, number]> = [];
  const night = (bot.time?.timeOfDay ?? 6000) >= 13_000 && (bot.time?.timeOfDay ?? 6000) < 23_000;
  let n = 0;
  for (let dx = -12; dx <= 12; dx++) for (let dz = -12; dz <= 12; dz++) for (let dy = -4; dy <= 4; dy++) {
    const feet = me.offset(dx, dy, dz), floor = bot.blockAt(feet.offset(0, -1, 0)), at = bot.blockAt(feet), head = bot.blockAt(feet.offset(0, 1, 0));
    if (!floor || !at || !head || floor.boundingBox !== 'block' || at.boundingBox !== 'empty' || head.boundingBox !== 'empty') continue;
    const bl = (at as unknown as { light?: number }).light ?? 15, sky = (at as unknown as { skyLight?: number }).skyLight ?? 15;
    if (bl > 0 || (sky > 7 && !night)) continue;
    if (!lineOfSight(bot, eye, feet.offset(0, -1, 0))) continue;
    n++;
    if (out.length < 12) out.push([feet.x, feet.y, feet.z]);
  }
  return { dark_spots: out, ...(n > out.length ? { count: n } : {}), note: n ? 'cells with no block light where mobs can spawn (a torch lights about 12 blocks)' : 'no dark floor in sight nearby' };
}

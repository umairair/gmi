/**
 * What a player knows besides what they see (ROADMAP A11 "Perception parity",
 * `docs/benchmarks/perception-coverage.md`): its own state (what it holds and wears, a tool about to
 * break, air, effects, XP, cooldowns), where it is (biome, dimension, weather, time to dusk) and what
 * it notices happen around it (sounds with a direction, as vanilla subtitles; blocks changing in
 * sight; others hurt, dying, mining, picking things up). Compact: a field appears only when it says
 * something. Nothing here is beyond a vanilla client: sounds are what the server sends this player
 * (heard through walls, as players do); everything else is in line of sight.
 */
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import type { Entity } from 'prismarine-entity';
import type { Item } from 'prismarine-item';
import { Vec3 } from 'vec3';
import { lineOfSight } from '../tasks/gather.ts';
import { eyeOf } from './body.ts';
import { agoMs } from './memory.ts';
import { syncedName } from './perceive.ts';

const ARMOUR_SLOTS = [5, 6, 7, 8] as const; // head, chest, legs, feet
const OFF_HAND = 45;

/** how much use an item has left, when it wears out */
export function usesLeft(it: Item): { n: number; max: number } | null {
  const max = (it as unknown as { maxDurability?: number }).maxDurability;
  if (!max) return null;
  return { n: max - ((it as unknown as { durabilityUsed?: number }).durabilityUsed ?? 0), max };
}

/** an item's enchantments by name and level (1.21 items carry ids into the server's synced enchantment registry) */
function enchantsOf(bot: Bot | undefined, it: Item): string[] {
  try {
    const raw = it.enchants as unknown;
    const list = (Array.isArray(raw) ? raw : (raw as { enchantments?: unknown[] } | undefined)?.enchantments ?? []) as Array<{ name?: string; id?: number; lvl?: number; level?: number }>;
    return list.map((e) => `${e.name ?? (e.id !== undefined ? (bot && syncedName(bot, 'enchantment', e.id)) ?? bot?.registry.enchantments?.[e.id]?.name ?? `enchantment ${e.id}` : 'enchantment')} ${e.lvl ?? e.level ?? 1}`);
  } catch { return []; } // unreadable components: just the name
}

/** an item as a player reads it at a glance: its name, enchantments, and the uses left once it is worn down (under a quarter) */
export function itemLabel(it: Item, bot?: Bot): string {
  const ench = enchantsOf(bot, it);
  const left = usesLeft(it);
  return `${it.name}${it.count > 1 ? ` x${it.count}` : ''}${ench.length ? ` (${ench.join(', ')})` : ''}${left && left.n < left.max / 4 ? ` [${left.n}/${left.max} uses left]` : ''}`;
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;
/** where `to` is from `from`, as a player would say it: "12 m northeast", "3 m below" */
export function direction(from: Vec3, to: Vec3): string {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, flat = Math.hypot(dx, dz), d = Math.round(Math.hypot(flat, dy));
  if (flat < 2 && Math.abs(dy) >= 2) return `${d} m ${dy > 0 ? 'above' : 'below'}`;
  const way = COMPASS[Math.round(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) / 45) % 8]!;
  return `${d} m ${way}${Math.abs(dy) > 4 ? (dy > 0 ? ', above' : ', below') : ''}`;
}

/** Day or night from the sky, and how long until it turns (a day is 20 minutes: 1200 ticks a minute). */
export function timeOfDay(bot: Bot): string {
  const t = bot.time?.timeOfDay ?? 6000;
  const night = t >= 12_542 && t < 23_460;
  const min = (ticks: number) => Math.max(0, Math.round(ticks / 120) / 10);
  return night ? `night, dawn in ${min(23_460 - t)} min` : `day, dusk in ${min((12_542 - t + 24_000) % 24_000)} min`;
}

/** Its own body and state beyond health, food and inventory: only the fields that say something now. */
export function selfState(bot: Bot, senses?: Senses): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const slots = bot.inventory?.slots ?? [];
  const held = bot.heldItem;
  if (held) out.held = itemLabel(held, bot);
  const off = slots[OFF_HAND];
  if (off) out.off_hand = itemLabel(off, bot);
  const worn = ARMOUR_SLOTS.map((s) => slots[s]).filter((x): x is Item => !!x).map((x) => itemLabel(x, bot));
  if (worn.length) out.wearing = worn;
  // tools and armour in the bag about to break (the held and worn ones say it above)
  const low = (bot.inventory?.items() ?? []).filter((it) => it.slot !== held?.slot).flatMap((it) => { const l = usesLeft(it); return l && l.n < l.max / 10 ? [`${it.name} ${l.n} uses left`] : []; });
  if (low.length) out.worn_out = low.slice(0, 4);
  const air = (bot as unknown as { oxygenLevel?: number }).oxygenLevel;
  if (typeof air === 'number' && air < 20) out.air = `${air}/20`;
  const fx = effectsOf(bot, senses);
  if (fx.length) out.effects = fx;
  const level = bot.experience?.level;
  if (level) out.xp_level = level;
  const e = bot.entity as unknown as { isInLava?: boolean; isInWater?: boolean };
  if (e?.isInLava) out.in = 'lava';
  else if (e?.isInWater) out.in = 'water';
  const cd = senses?.cooldowns() ?? [];
  if (cd.length) out.cooldowns = cd;
  return out;
}

/** status effects on it, as the inventory screen shows them: name, level, time left */
function effectsOf(bot: Bot, senses?: Senses): string[] {
  const fx = (bot.entity as unknown as { effects?: Record<string, { id: number; amplifier: number; duration: number }> })?.effects ?? {};
  const reg = bot.registry as unknown as { effects?: Record<number, { name: string }> };
  return Object.values(fx).slice(0, 6).map((f) => {
    const name = (reg.effects?.[f.id]?.name ?? `effect ${f.id}`).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    const since = senses?.effectSince(f.id) ?? Date.now();
    const left = f.duration < 0 ? null : Math.max(0, Math.round(f.duration / 20 - (Date.now() - since) / 1000));
    return `${name}${f.amplifier > 0 ? ` ${f.amplifier + 1}` : ''}${left === null ? '' : left > 3600 ? '' : ` ${left} s`}`;
  });
}

/** Where it is: biome, dimension (outside the overworld), weather when it isn't clear, and the time of day. */
export function surroundings(bot: Bot): Record<string, unknown> {
  const out: Record<string, unknown> = { time: timeOfDay(bot) };
  if (bot.thunderState > 0) out.weather = 'thunderstorm';
  else if (bot.isRaining) out.weather = 'rain';
  // biome ids index the server's synced biome registry (minecraft-data's table has no names for them)
  const b = bot.entity ? (bot.blockAt(bot.entity.position.floored()) as unknown as { biome?: { id?: number; name?: string } } | null)?.biome : undefined;
  const biome = (b?.id !== undefined ? syncedName(bot, 'worldgen/biome', b.id) : undefined) ?? (b?.name || undefined);
  if (biome) out.biome = biome.replace('minecraft:', '');
  const dim = String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');
  if (dim !== 'overworld') out.dimension = dim;
  return out;
}

// ---- what it notices happen ----------------------------------------------------------------------

/** sounds no player pays attention to (music, the weather, its own splashing) */
const SKIP_SOUND = /^(music|music_disc|ui|weather)\.|\.(step|swim|splash|land|fall|ambient_underwater|tick|hit)$|^entity\.item\.pickup|^item\.armor\.equip|^entity\.experience_orb/;
/** sounds worth thinking about even when the thing that made them is in sight */
const NOTABLE_SOUND = /^entity\.(creeper\.primed|generic\.explode|tnt\.primed|player\.death|lightning_bolt\.thunder|wither\.spawn|ender_dragon\.growl|warden\.(emerge|roar|sonic_boom)|zombie\.(break_wooden_door|attack_wooden_door))/;
const OPENABLE = /_(door|trapdoor|fence_gate)$/;
const FLUID_OR_AIR = /^(air|cave_air|void_air|water|lava|fire|soul_fire|bubble_column)$/;
const KEEP_MS = 60_000, SOUND_GAP_MS = 10_000, BLOCK_FLUSH_MS = 1500;

export interface Noticed { at: number; what: string; notable?: boolean; /** the entity it is about */ about?: number }

/**
 * The events a player notices without looking for them, newest last: `recent()` for an
 * observation; `onNotable` for the few worth thinking about at once (an explosion, a creeper's hiss,
 * a player dying in sight). Its own sounds and changes are left out (it knows what it does).
 */
export class Senses {
  private items: Noticed[] = [];
  private lastKey = new Map<string, number>();
  private swings = new Map<number, number>();
  private blocks = new Map<string, { actor: string | null; verb: string; block: string; n: number; pos: Vec3 }>();
  private flushTimer: NodeJS.Timeout | null = null;
  private fxSince = new Map<number, number>();
  private cds = new Map<string, number>();
  private off: Array<() => void> = [];
  /** others' movement, from their position updates (the server sends players' moves, not their velocity) */
  private moves = new Map<number, { pos: Vec3; t: number; v: Vec3 }>();

  constructor(private bot: Bot, private o: { onNotable?: (n: Noticed) => void; onPlayer?: (name: string, what: string) => void; now?: () => number } = {}) {
    const on = <A extends unknown[]>(em: { on(e: string, f: (...a: A) => void): void; removeListener(e: string, f: (...a: A) => void): void }, ev: string, f: (...a: A) => void) => { em.on(ev, f); this.off.push(() => em.removeListener(ev, f)); };
    const b = bot as unknown as { on(e: string, f: (...a: unknown[]) => void): void; removeListener(e: string, f: (...a: unknown[]) => void): void };
    on(b, 'blockUpdate', (old, nw) => this.block(old as Block | null, nw as Block | null));
    on(b, 'entitySwingArm', (e) => this.swings.set((e as Entity).id, this.now()));
    // the server doesn't echo its own swings: note its own attacks, so a mob it hit isn't news to it
    const self = bot as unknown as { attack?: (e: Entity, ...a: unknown[]) => unknown };
    const attack = self.attack;
    if (typeof attack === 'function') {
      self.attack = (e: Entity, ...a: unknown[]) => { this.swings.set(bot.entity?.id ?? -1, this.now()); return attack.call(bot, e, ...a); };
      this.off.push(() => { self.attack = attack; });
    }
    on(b, 'entityHurt', (e) => this.hurt(e as Entity));
    on(b, 'entityMoved', (e) => this.moved(e as Entity));
    on(b, 'entityGone', (e) => this.moves.delete((e as Entity).id));
    on(b, 'entityDead', (e) => this.dead(e as Entity));
    on(b, 'blockBreakProgressObserved', (block, _stage, e) => this.mining(block as Block, e as Entity | undefined));
    on(b, 'playerCollect', (who, what) => this.collect(who as Entity, what as Entity));
    on(b, 'entityEffect', (e, fx) => { if (e === bot.entity) this.fxSince.set((fx as { id: number }).id, this.now()); });
    const client = (bot as unknown as { _client?: typeof b })._client;
    // sounds from the packets: mineflayer names id-only sounds one entry off (minecraft-data's sound ids are the protocol id + 1; checked against the 1.21.11 server's registry report, all 1838 match)
    const soundName = (p: { sound?: { soundId?: number; data?: { soundName?: string } } }) => p.sound?.data?.soundName ?? (p.sound?.soundId !== undefined ? (bot.registry as unknown as { sounds?: Record<number, { name: string }> }).sounds?.[p.sound.soundId + 1]?.name : undefined);
    if (client) on(client, 'sound_effect', (p) => { const pk = p as { x: number; y: number; z: number }, n = soundName(pk as never); if (n) this.sound(n, new Vec3(pk.x / 8, pk.y / 8, pk.z / 8)); });
    if (client) on(client, 'entity_sound_effect', (p) => { const pk = p as { entityId: number }, n = soundName(pk as never), e = bot.entities[pk.entityId]; if (n && e) this.sound(n, e.position.offset(0, 1, 0)); });
    // who hit it, from the server's damage packet (1.20+: the attacker's entity id + 1), not guessed from swings
    if (client) on(client, 'damage_event', (p) => { const pk = p as { entityId: number; sourceCauseId: number; sourceDirectId: number }; if (pk.entityId === bot.entity?.id) this.hitBy(bot.entities[pk.sourceCauseId - 1] ?? bot.entities[pk.sourceDirectId - 1]); });
    if (client) on(client, 'set_cooldown', (p) => {
      const pk = p as { cooldownGroup?: string; itemID?: number; cooldownTicks: number };
      const name = pk.cooldownGroup ?? (pk.itemID !== undefined ? (bot.registry.items[pk.itemID]?.name ?? `item ${pk.itemID}`) : 'item');
      this.cds.set(name.replace('minecraft:', ''), this.now() + pk.cooldownTicks * 50);
    });
  }

  private now(): number { return this.o.now?.() ?? Date.now(); }

  /** what it noticed in the last minute, newest last, at most `max` */
  recent(max = 10): Array<{ ago_s: number; what: string }> {
    const now = this.now();
    this.items = this.items.filter((n) => now - n.at <= KEEP_MS);
    return this.items.slice(-max).map((n) => ({ ago_s: Math.round((now - n.at) / 1000), what: n.what }));
  }

  /** everything kept, for `inspect` (what it heard of a kind) */
  all(): readonly Noticed[] { return this.items; }

  /** an entity's velocity in blocks per second, from its last moves (still after half a second without one) */
  velocityOf(id: number): Vec3 | null {
    const m = this.moves.get(id);
    if (!m) return null;
    return this.now() - m.t > 500 ? new Vec3(0, 0, 0) : m.v;
  }

  private moved(e: Entity): void {
    if (e === this.bot.entity) return;
    const now = this.now(), m = this.moves.get(e.id);
    if (!m) { this.moves.set(e.id, { pos: e.position.clone(), t: now, v: new Vec3(0, 0, 0) }); return; }
    const dt = (now - m.t) / 1000;
    if (dt < 0.1) return;
    const v = e.position.minus(m.pos).scaled(1 / dt);
    this.moves.set(e.id, { pos: e.position.clone(), t: now, v: dt > 1 ? new Vec3(0, 0, 0) : v });
  }

  /** how long ago a time on its clock was, in words */
  ago(at: number): string { return agoMs(this.now() - at); }

  effectSince(id: number): number | undefined { return this.fxSince.get(id); }

  /** item cooldowns running now (an ender pearl, a shield after an axe hit), with the time left */
  cooldowns(): string[] {
    const now = this.now(), out: string[] = [];
    for (const [k, until] of this.cds) { if (until <= now) this.cds.delete(k); else out.push(`${k} ${Math.ceil((until - now) / 100) / 10} s`); }
    return out;
  }

  stop(): void { for (const f of this.off) f(); this.off = []; if (this.flushTimer) clearTimeout(this.flushTimer); }

  private add(what: string, notable = false, about?: number): void {
    const n: Noticed = { at: this.now(), what, ...(notable ? { notable } : {}), ...(about !== undefined ? { about } : {}) };
    this.items.push(n);
    if (this.items.length > 40) this.items.splice(0, this.items.length - 40);
    if (notable) this.o.onNotable?.(n);
  }

  /** the player nearest `p` within `r` blocks (itself included), by name */
  private nearestPlayer(p: Vec3, r: number): string | null {
    let best: string | null = null, bd = r;
    for (const e of Object.values(this.bot.entities)) {
      if (e.type !== 'player') continue;
      const d = e.position.offset(0, 1, 0).distanceTo(p);
      if (d <= bd) { bd = d; best = e === this.bot.entity ? this.bot.username : e.username ?? null; }
    }
    return best;
  }

  private seen(p: Vec3): boolean { return lineOfSight(this.bot, eyeOf(this.bot), p.floored()); }
  private what(e: Entity): string { return e.type === 'player' ? e.username ?? 'a player' : `the ${(e.name ?? 'mob').replace(/_/g, ' ')}`; }

  sound(raw: string, pos: Vec3): void {
    if (!this.bot.entity || !pos) return;
    const name = raw.replace(/^minecraft:/, '');
    if (SKIP_SOUND.test(name)) return;
    const eye = eyeOf(this.bot);
    if (pos.distanceTo(eye) < 2) return;
    // its own doing (its pick on stone, its own door, its own hurt): a block, item or player sound whose nearest player is itself
    if (/^(block|item|entity\.player)\./.test(name) && this.nearestPlayer(pos, 5) === this.bot.username) return;
    const notable = NOTABLE_SOUND.test(name), now = this.now();
    if (now - (this.lastKey.get(name) ?? -Infinity) < SOUND_GAP_MS) return;
    const inSight = this.seen(pos);
    // what it can see makes noises it doesn't need told about (the mob, the block being placed: those are seen)
    if (inSight && !notable && /^(entity|block)\./.test(name)) return;
    this.lastKey.set(name, now);
    const words = name.replace(/^(entity|block|item|ambient|event)\./, '').replace(/[._]/g, ' ');
    this.add(`heard ${words}, ${direction(eye, pos)}${inSight ? '' : ' (out of sight)'}`, notable && pos.distanceTo(eye) <= 24);
  }

  block(old: Block | null, nw: Block | null): void {
    if (!old || !nw || !this.bot.entity) return;
    const toggled = OPENABLE.test(nw.name) && old.name === nw.name && (old.getProperties() as { open?: boolean }).open !== (nw.getProperties() as { open?: boolean }).open;
    if (old.name === nw.name && !toggled) return; // a crop growing, water settling: states only
    if (FLUID_OR_AIR.test(old.name) && FLUID_OR_AIR.test(nw.name)) return; // flowing water, fire
    const p = nw.position, eye = eyeOf(this.bot);
    if (p.distanceTo(eye) > 16 || !this.seen(p)) return;
    const actor = this.nearestPlayer(p.offset(0.5, 0.5, 0.5), 5.5);
    if (actor === this.bot.username) return; // its own digging and building
    const gone = FLUID_OR_AIR.test(nw.name);
    if (!actor && /_leaves$/.test(old.name)) return; // leaves decaying after a tree came down
    const verb = toggled ? ((nw.getProperties() as { open?: boolean }).open ? 'opened' : 'closed') : gone ? 'broke' : FLUID_OR_AIR.test(old.name) ? 'placed' : 'changed';
    const block = verb === 'broke' ? old.name : verb === 'changed' ? `${old.name} to ${nw.name}` : nw.name;
    const key = `${actor ?? ''}|${verb}|${block}`;
    const g = this.blocks.get(key);
    if (g) g.n++; else this.blocks.set(key, { actor, verb, block, n: 1, pos: p.clone() });
    this.flushTimer ??= setTimeout(() => this.flushBlocks(), BLOCK_FLUSH_MS);
  }

  /** the block changes of the last moment as a few lines ("umairforce placed 4 oak_planks around 3 64 -2") */
  flushBlocks(): void {
    this.flushTimer = null;
    for (const g of this.blocks.values()) {
      const at = `${g.n > 1 ? 'around' : 'at'} ${g.pos.x} ${g.pos.y} ${g.pos.z}`;
      if (g.actor) this.add(`${g.actor} ${g.verb} ${g.n > 1 ? `${g.n} ` : ''}${g.block} ${at}`);
      // nobody near: a door a villager opened, or many blocks gone at once (an explosion); single changes are the world ticking
      else if (g.verb === 'opened' || g.verb === 'closed') this.add(`the ${g.block} ${at} ${g.verb}`);
      else if (g.verb === 'broke' && g.n >= 3) this.add(`${g.n} blocks (${g.block}) were destroyed ${at}`, true);
    }
    this.blocks.clear();
  }

  private hurt(e: Entity): void {
    if (!this.bot.entity) return;
    if (e === this.bot.entity) return; // who hit it comes from the damage packet (hitBy)
    if (e.position.distanceTo(this.bot.entity.position) > 24) return;
    const now = this.now(), key = `hurt:${e.id}`;
    if (now - (this.lastKey.get(key) ?? -Infinity) < 5000 || !this.seen(e.position.offset(0, 1, 0))) return;
    // who hit it: a player beside it who just swung
    let by: Entity | null = null;
    for (const p of Object.values(this.bot.entities)) if (p.type === 'player' && p !== e && now - (this.swings.get(p.id) ?? -Infinity) < 700 && p.position.distanceTo(e.position) < 4.5) by = p;
    if (by === this.bot.entity) return; // its own hit
    this.lastKey.set(key, now);
    this.add(by ? `${this.what(by)} hit ${this.what(e)}` : `${this.what(e)} got hurt, ${direction(eyeOf(this.bot), e.position)}`, false, e.id);
  }

  /** a player hit it (the damage packet names them): worth remembering about them */
  private hitBy(p: Entity | undefined): void {
    if (!p || p.type !== 'player' || p === this.bot.entity) return;
    const key = `hitme:${p.id}`, now = this.now();
    if (now - (this.lastKey.get(key) ?? -Infinity) < 10_000) return;
    this.lastKey.set(key, now);
    this.add(`${this.what(p)} hit you`);
    if (p.username) this.o.onPlayer?.(p.username, 'hit you');
  }

  private dead(e: Entity): void {
    if (!this.bot.entity || e === this.bot.entity || e.position.distanceTo(this.bot.entity.position) > 24 || !this.seen(e.position.offset(0, 0.5, 0))) return;
    // hurt and then dead at once (a killing blow) is one thing seen: "died"
    const now = this.now();
    this.items = this.items.filter((n) => !(n.about === e.id && now - n.at < 2000 && / got hurt,/.test(n.what)));
    this.add(`${this.what(e)} died, ${direction(eyeOf(this.bot), e.position)}`, e.type === 'player', e.id);
  }

  private mining(block: Block | null, e: Entity | undefined): void {
    if (!block || !e || e === this.bot.entity || e.type !== 'player' || !this.bot.entity) return;
    const key = `mine:${e.id}:${block.position}`, now = this.now();
    if (now - (this.lastKey.get(key) ?? -Infinity) < 20_000 || !this.seen(block.position)) return;
    this.lastKey.set(key, now);
    this.add(`${this.what(e)} is breaking ${block.name} at ${block.position.x} ${block.position.y} ${block.position.z}`);
  }

  private collect(who: Entity, what: Entity): void {
    if (!who || who === this.bot.entity || who.type !== 'player' || !this.bot.entity) return;
    const key = `collect:${who.id}`, now = this.now();
    if (now - (this.lastKey.get(key) ?? -Infinity) < 5000 || !this.seen(who.position.offset(0, 1, 0))) return;
    this.lastKey.set(key, now);
    const item = (what as unknown as { getDroppedItem?: () => { name: string } | null }).getDroppedItem?.()?.name;
    this.add(`${this.what(who)} picked up ${item ?? 'something'}`);
  }
}

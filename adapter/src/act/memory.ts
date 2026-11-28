/**
 * What it saw and where (ROADMAP A9 "Remembers what it saw"): resources (ores), the blocks a player
 * comes back to (chests, workstations, beds, spawners, portals), where it died, and the players it
 * met (where it last saw them, what they asked and how it ended, who hit it), kept per world
 * with when it saw them and which agent saw them (so teammates can share it later). Only from its own
 * sight: `update` records what is in line of sight now and forgets a remembered block it can see is
 * gone. Recalled through `inspect`, always labelled remembered with its age, never shown as current.
 * Places players name ("this is my base", "call this the mine") are kept the same way, with who
 * named them (A9 "recalls named locations, the player's base"). Threats it saw (hostile mobs, lava, a
 * deep drop at its feet' level) are kept one record per group (the same kind within a few blocks); structures as wholes
 * (a village, a camp, a dungeon, a portal, a ravine) are read from those records when asked, so they
 * are forgotten with what they were read from. Stored in
 * `<stateDir>/worlds/<world>/seen.json` (a live bot) or only in memory; `npm run memory` lists and
 * deletes it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { lineOfSight } from '../tasks/gather.ts';
import { eyeOf } from './body.ts';
import { NOTABLE, visibleBlocks } from './perceive.ts';

/** what is worth remembering where it is: ores and rare blocks, and what a player comes back to */
export const REMEMBERED = (name: string) => /(_ore$|^ancient_debris$|^budding_amethyst$|^(trial_)?spawner$|^nether_portal$|^end_portal_frame$|^obsidian$|^bee_nest$)/.test(name) || NOTABLE.test(name) && !/_(door|trapdoor|fence_gate|button)$|^lever$/.test(name);

export interface Seen { block: string; pos: [number, number, number]; dim: string; first: number; last: number; by: string }
export interface Death { pos: [number, number, number]; dim: string; at: number; cause: string | null; by: string }
/** a player it has met: where it last saw them, and what passed between them (asked, done, hit), newest last */
export interface Person { last?: { pos: [number, number, number]; dim: string; at: number; by?: string }; dealings: Array<{ at: number; what: string; by?: string }> }
/** a kind of thing seen in one spot (the same kind within MERGE blocks is one record): hostile mobs of a kind, villagers (a village's people), lava, a drop of `depth` blocks from `pos` (the edge's floor level; `trench`: high ground on both sides, a ravine) */
export interface Sighting { kind: string; pos: [number, number, number]; dim: string; first: number; last: number; most: number; by: string; depth?: number; trench?: boolean }
/** a structure as a whole, read from what it remembers (`from`: what it was read from) */
export interface Structure { kind: string; pos: [number, number, number]; dist: number; seen: string; from: string[]; depth?: number }

/** a place someone named: `named_by` the player who named it (null: the agent itself), `by` the agent that keeps it */
export interface Place { name: string; pos: [number, number, number]; dim: string; at: number; by: string; named_by: string | null }

/** a place's name as it is kept: lower case, single spaces, no leading "the" or "my" ("My Base" -> "base") */
export const placeName = (raw: string) => raw.toLowerCase().replace(/[^\w' -]/g, '').replace(/\s+/g, ' ').trim().replace(/^(the|my|our) /, '').slice(0, 40);

/** the mobs that live in a village: seen, not threats */
const RESIDENT = /^(villager|iron_golem|wandering_trader)$/;
/** a drop this deep below the floor it is on is a threat (a fall of 8 hurts, 23 kills from full health) */
const DROP = 8, DROP_LOOK = 24, MAX_SIGHTINGS = 300;
/** sightings of a kind this close together are one record (a group of zombies, one lava pool, one stretch of a ravine) */
const MERGE = (kind: string) => kind === 'drop' ? 12 : 8;
const CAMP = /^(chest|barrel|crafting_table|furnace|blast_furnace|smoker|\w+_bed)$/;
const dist3 = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

const MAX = 3000, RESCAN_MS = 8000, SAVE_MS = 30_000, MOVED = 3;
const key = (dim: string, p: readonly number[]) => `${dim}|${p.join(',')}`;
const dimOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');

/** how long ago, in words a player would use */
export const agoMs = (ms: number) => { const s = Math.round(ms / 1000); return s < 90 ? `${s} s ago` : s < 90 * 60 ? `${Math.round(s / 60)} min ago` : s < 48 * 3600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };

/** A short id for the world it is in: the server it joined (memory of one server's world is not another's). */
export const worldId = (host: string, port: number) => `${host}_${port}`.replace(/[^\w.-]/g, '_');

export class WorldMemory {
  private seen = new Map<string, Seen>();
  deaths: Death[] = [];
  people: Record<string, Person> = {};
  places: Place[] = [];
  private sightings: Sighting[] = [];
  private lastScan = { at: -Infinity, pos: null as Vec3 | null };
  private dirty = false;
  private lastSave = 0;

  /** file: where seen.json is kept, or null for memory only */
  constructor(readonly agent: string, private file: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}, private now: () => number = Date.now) {
    if (file && existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as { seen?: Seen[]; deaths?: Death[]; people?: Record<string, Person>; places?: Place[]; sightings?: Sighting[] };
        for (const s of j.seen ?? []) this.seen.set(key(s.dim, s.pos), s);
        this.deaths = j.deaths ?? [];
        this.people = j.people ?? {};
        this.places = j.places ?? [];
        this.sightings = j.sightings ?? [];
      } catch (err) { log('memory_unreadable', { message: (err as Error).message.slice(0, 120) }); }
    }
  }

  get size(): number { return this.seen.size; }

  /** how long ago a time on its clock was, in words */
  ago(at: number): string { return agoMs(this.now() - at); }

  /**
   * Remember what is in sight now and forget what it can see is gone. Cheap to call often: it looks
   * again only after moving a few blocks or every few seconds.
   */
  update(bot: Bot, force = false): void {
    if (!bot.entity) return;
    const now = this.now(), here = bot.entity.position, dim = dimOf(bot), eye = eyeOf(bot);
    // the players in sight, every call (cheap, and they come and go faster than a rescan): where it last saw each
    for (const e of Object.values(bot.entities)) {
      if (e.type !== 'player' || e === bot.entity || !e.username || e.position.distanceTo(eye) > 24 || !lineOfSight(bot, eye, e.position.offset(0, 1, 0).floored())) continue;
      (this.people[e.username] ??= { dealings: [] }).last = { pos: [Math.floor(e.position.x), Math.floor(e.position.y), Math.floor(e.position.z)], dim, at: now, by: this.agent };
      this.dirty = true;
    }
    // hostile mobs and villagers in sight, every call too (they move): one record per group, with the most seen at once
    const groups: Array<{ kind: string; pos: [number, number, number]; n: number }> = [];
    for (const e of Object.values(bot.entities)) {
      const kind = e.name ?? '';
      if (e === bot.entity || !(e.type === 'hostile' || RESIDENT.test(kind)) || e.position.distanceTo(eye) > 24 || !lineOfSight(bot, eye, e.position.offset(0, 0.5, 0).floored())) continue;
      const pos: [number, number, number] = [Math.floor(e.position.x), Math.floor(e.position.y), Math.floor(e.position.z)];
      const g = groups.find((x) => x.kind === kind && dist3(x.pos, pos) <= MERGE(kind));
      if (g) g.n++; else groups.push({ kind, pos, n: 1 });
    }
    for (const { kind, pos, n } of groups) this.sighted(kind, dim, pos, now, n);
    if (!force && now - this.lastScan.at < RESCAN_MS && this.lastScan.pos && this.lastScan.pos.distanceTo(here) < MOVED) { if (this.dirty && now - this.lastSave > SAVE_MS) this.save(); return; }
    this.lastScan = { at: now, pos: here.clone() };
    for (const b of visibleBlocks(bot, REMEMBERED, 16, 32)) {
      const p: [number, number, number] = [b.position.x, b.position.y, b.position.z], k = key(dim, p);
      const s = this.seen.get(k);
      if (s && s.block === b.name) { s.last = now; this.seen.delete(k); this.seen.set(k, s); }
      else this.seen.set(k, { block: b.name, pos: p, dim, first: now, last: now, by: this.agent });
      this.dirty = true;
    }
    // lava in sight and drops at its floor's level, one record per cell
    for (const b of visibleBlocks(bot, /^lava$/, 16, 24)) this.sighted('lava', dim, [b.position.x, b.position.y, b.position.z], now, 1);
    for (const d of dropsInSight(bot)) this.sighted('drop', dim, d.pos, now, 1, d);
    // a lava or drop it remembers here and can see now is not there any more (filled in, flowed away)
    for (const t of [...this.sightings]) {
      if (t.dim !== dim || t.last === now || (t.kind !== 'lava' && t.kind !== 'drop')) continue;
      const v = new Vec3(...t.pos);
      if (v.distanceTo(eye) > 16 || !lineOfSight(bot, eye, v)) continue;
      const f = t.kind === 'drop' ? floorBelow(bot, t.pos[0], t.pos[1], t.pos[2]) : undefined;
      const gone = t.kind === 'lava' ? bot.blockAt(v)?.name !== 'lava' : typeof f === 'number' && t.pos[1] - f < DROP;
      if (gone) { this.sightings = this.sightings.filter((x) => x !== t); this.dirty = true; }
    }
    // what it remembers here and can see now is not there any more (mined, broken, moved)
    for (const [k, s] of this.seen) {
      if (s.dim !== dim || s.last === now) continue;
      const v = new Vec3(...s.pos);
      if (v.distanceTo(eye) > 16) continue;
      const b = bot.blockAt(v);
      if (!b || b.name === s.block || !lineOfSight(bot, eye, v)) continue;
      this.seen.delete(k); this.dirty = true;
    }
    while (this.seen.size > MAX) this.seen.delete(this.seen.keys().next().value!);
    if (this.dirty && now - this.lastSave > SAVE_MS) this.save();
  }

  private sighted(kind: string, dim: string, pos: [number, number, number], now: number, n: number, drop?: { depth: number; trench: boolean }): void {
    let t: Sighting | undefined, best = Infinity;
    for (const x of this.sightings) { const d = x.kind === kind && x.dim === dim ? dist3(x.pos, pos) : Infinity; if (d <= MERGE(kind) && d < best) { t = x; best = d; } }
    if (t) {
      // mobs: where they were seen last; lava and drops stay put (a drop moves only to a deeper column), or a
      // record walks along a long edge or pool to its far end and the next scan starts a near-duplicate
      if (drop ? drop.depth > (t.depth ?? 0) : kind !== 'lava') t.pos = pos;
      if (drop) { t.depth = Math.max(t.depth ?? 0, drop.depth); t.trench ||= drop.trench; }
      t.last = now; t.most = Math.max(t.most, n);
    } else this.sightings.push({ kind, pos, dim, first: now, last: now, most: n, by: this.agent, ...(drop ? { depth: drop.depth, trench: drop.trench } : {}) });
    // over the cap: forget the one seen longest ago
    if (this.sightings.length > MAX_SIGHTINGS) { const old = this.sightings.reduce((a, b) => (b.last < a.last ? b : a)); this.sightings = this.sightings.filter((x) => x !== old); }
    this.dirty = true;
  }

  /** the threats it remembers in this dimension for the model (hostile mobs, lava, drops), latest first; `kind` narrows them ("zombie", "lava") */
  threatsFor(from: Vec3, dim: string, kind = '', max = 10): Array<{ threat: string; pos: [number, number, number]; dist: number; seen: string; most?: number; depth?: number }> {
    const k = kind.toLowerCase().trim().replace(/\s+/g, '_');
    return this.sightings.filter((t) => t.dim === dim && !RESIDENT.test(t.kind) && t.kind.includes(k)).sort((a, b) => b.last - a.last).slice(0, max)
      .map((t) => ({ threat: t.kind, pos: t.pos, dist: Math.round(from.distanceTo(new Vec3(...t.pos))), seen: agoMs(this.now() - t.last), ...(t.most > 1 ? { most: t.most } : {}), ...(t.depth ? { depth: t.depth } : {}) }));
  }

  /**
   * Structures as wholes, read from what it remembers in this dimension, nearest first: a village (a
   * bell, or villagers by beds), a camp (a chest, crafting table, furnace or bed with two other such
   * kinds within 8 blocks, away from a village: a player's base or its own), a dungeon (a spawner),
   * trial chambers, a stronghold (portal frames), a nether portal, a ravine (drops with high ground on
   * both sides). `seen` is when it last saw any part of it.
   */
  structuresFor(from: Vec3, dim: string): Structure[] {
    const out: Array<Omit<Structure, 'dist' | 'seen'> & { last: number }> = [];
    const add = (kind: string, pos: [number, number, number], last: number, what: string, within: number, depth?: number) => {
      const o = out.find((x) => x.kind === kind && dist3(x.pos, pos) <= within);
      if (!o) { out.push({ kind, pos, last, from: [what], ...(depth ? { depth } : {}) }); return; }
      o.last = Math.max(o.last, last);
      if (!o.from.includes(what)) o.from.push(what);
      if (depth && depth > (o.depth ?? 0)) o.depth = depth;
    };
    const blocks = [...this.seen.values()].filter((s) => s.dim === dim), sights = this.sightings.filter((t) => t.dim === dim);
    for (const s of blocks) if (s.block === 'bell') add('village', s.pos, s.last, 'bell', 48);
    const villagers = sights.filter((t) => t.kind === 'villager');
    for (const v of villagers) if (blocks.filter((s) => s.block.endsWith('_bed') && dist3(s.pos, v.pos) <= 32).length >= 2) add('village', v.pos, v.last, 'villagers by beds', 48);
    for (const v of out.filter((x) => x.kind === 'village')) {
      if (villagers.some((t) => dist3(t.pos, v.pos) <= 48)) add('village', v.pos, v.last, 'villagers', 48);
      const beds = blocks.filter((s) => s.block.endsWith('_bed') && dist3(s.pos, v.pos) <= 48).length;
      if (beds) add('village', v.pos, v.last, `${Math.ceil(beds / 2)} beds`, 48);
    }
    const villages = out.filter((x) => x.kind === 'village');
    const LANDMARK: Record<string, string> = { spawner: 'dungeon', trial_spawner: 'trial_chambers', end_portal_frame: 'stronghold', nether_portal: 'nether_portal' };
    for (const s of blocks) if (LANDMARK[s.block]) add(LANDMARK[s.block]!, s.pos, s.last, s.block, 24);
    for (const s of blocks) {
      if (!CAMP.test(s.block) || villages.some((v) => dist3(v.pos, s.pos) <= 48)) continue;
      const kinds = new Set(blocks.filter((o) => CAMP.test(o.block) && dist3(o.pos, s.pos) <= 8).map((o) => o.block.endsWith('_bed') ? 'bed' : o.block));
      if (kinds.size >= 3) for (const kd of kinds) add('camp', s.pos, s.last, kd, 12);
    }
    for (const t of sights) if (t.kind === 'drop' && t.trench) add('ravine', t.pos, t.last, 'deep drop', 24, t.depth);
    return out.map(({ last, ...x }) => ({ ...x, dist: Math.round(from.distanceTo(new Vec3(...x.pos))), seen: agoMs(this.now() - last) })).sort((a, b) => a.dist - b.dist);
  }

  /** something that passed between it and a player ("asked you to get 3 logs: done", "hit you") */
  dealt(player: string, what: string): void {
    const p = (this.people[player] ??= { dealings: [] });
    p.dealings.push({ at: this.now(), what: what.slice(0, 120), by: this.agent });
    if (p.dealings.length > 12) p.dealings.shift();
    this.dirty = true;
  }

  /** forget everything it saw (an independent benchmark scene) */
  clear(): void { this.seen.clear(); this.sightings = []; this.deaths = []; this.people = {}; this.places = []; this.dirty = true; this.lastScan = { at: -Infinity, pos: null }; }

  died(pos: [number, number, number], dim: string, cause: string | null): void {
    this.deaths.push({ pos, dim, at: this.now(), cause, by: this.agent });
    if (this.deaths.length > 10) this.deaths.shift();
    this.dirty = true;
    this.save();
  }

  /** name a place (a player's "this is my base"; the same name from the same player moves it); returns it, or null for an empty name */
  mark(raw: string, pos: [number, number, number], dim: string, namedBy: string | null): Place | null {
    const name = placeName(raw);
    if (!name) return null;
    this.places = this.places.filter((p) => !(p.name === name && p.named_by === namedBy));
    const place: Place = { name, pos, dim, at: this.now(), by: this.agent, named_by: namedBy };
    this.places.push(place);
    if (this.places.length > 64) this.places.shift();
    this.dirty = true;
    this.save();
    return place;
  }

  /** forget a named place: the one this player named, else any of that name; returns it, or null when it knew none */
  unmark(raw: string, namedBy: string | null): Place | null {
    const name = placeName(raw);
    const p = this.places.find((x) => x.name === name && x.named_by === namedBy) ?? this.places.find((x) => x.name === name);
    if (!p) return null;
    this.places = this.places.filter((x) => x !== p);
    this.dirty = true;
    this.save();
    return p;
  }

  /** the named places in this dimension for the model: whose each is ("you" for its own), how far, since when */
  placesFor(from: Vec3, dim: string): Array<{ name: string; pos: [number, number, number]; whose: string; dist: number; named: string }> {
    return this.places.filter((p) => p.dim === dim).map((p) => ({ name: p.name, pos: p.pos, whose: p.named_by ?? 'you', dist: Math.round(from.distanceTo(new Vec3(...p.pos))), named: agoMs(this.now() - p.at) }));
  }

  /** the players it has met here for the model, latest first (at most 6): when it last saw each and the last 3 things that passed between them */
  peopleFor(dim: string): Array<{ name: string; seen: string; recent?: string[] }> {
    const when = (p: Person) => Math.max(p.last?.at ?? -Infinity, p.dealings.at(-1)?.at ?? -Infinity);
    return Object.entries(this.people).sort(([, a], [, b]) => when(b) - when(a)).slice(0, 6).map(([name, p]) => ({
      name, seen: p.last ? `${agoMs(this.now() - p.last.at)}${p.last.dim !== dim ? ` (in the ${p.last.dim})` : ''}` : 'not seen',
      ...(p.dealings.length ? { recent: p.dealings.slice(-3).map((d) => `${d.what} (${agoMs(this.now() - d.at)})`) } : {}),
    }));
  }

  /** remembered blocks whose name contains `kind` ("iron", "chest"), nearest first */
  recall(kind: string, from: Vec3, dim: string, max = 8): Array<Seen & { dist: number }> {
    const k = kind.toLowerCase().trim().replace(/\s+/g, '_');
    const all = [...this.seen.values()].filter((s) => s.dim === dim && s.block.includes(k));
    return all.map((s) => ({ ...s, dist: Math.round(from.distanceTo(new Vec3(...s.pos))) })).sort((a, b) => a.dist - b.dist).slice(0, max);
  }

  /** what it remembers in this dimension: each kind with how many and the nearest */
  summary(from: Vec3, dim: string): Record<string, { count: number; nearest: [number, number, number]; dist: number; seen: string }> {
    const out: Record<string, { count: number; nearest: [number, number, number]; dist: number; seen: string }> = {};
    const now = this.now();
    for (const s of this.seen.values()) {
      if (s.dim !== dim) continue;
      const d = Math.round(from.distanceTo(new Vec3(...s.pos))), o = out[s.block];
      if (!o) out[s.block] = { count: 1, nearest: s.pos, dist: d, seen: agoMs(now - s.last) };
      else { o.count++; if (d < o.dist) Object.assign(o, { nearest: s.pos, dist: d, seen: agoMs(now - s.last) }); }
    }
    return out;
  }

  save(): void {
    this.lastSave = this.now();
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ seen: [...this.seen.values()], deaths: this.deaths, people: this.people, places: this.places, sightings: this.sightings }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) { this.log('memory_save_failed', { message: (err as Error).message.slice(0, 120) }); }
  }
}

/** the y of the top solid block (or water, lava) in a column from `y` down to `bottom`, null when none, undefined when not loaded */
function floorBelow(bot: Bot, x: number, y: number, z: number, bottom = y - DROP_LOOK): number | null | undefined {
  const v = new Vec3(x, y, z);
  for (let yy = y; yy >= bottom; yy--) {
    const b = bot.blockAt(v.set(x, yy, z));
    if (!b) return undefined;
    if (b.boundingBox === 'block' || b.name === 'water' || b.name === 'lava') return yy;
  }
  return null;
}

/**
 * Drops it can see at the level of the floor it stands on: a column (every 2nd within 16) whose floor
 * is DROP or more below that level next to one at it, its opening or bottom in sight. `pos` is the
 * opening at floor level, `depth` how far down (DROP_LOOK+1: no bottom within DROP_LOOK), `trench`
 * when the floor's level rises again on the far side along x or z within 8 (a ravine, not a cliff).
 */
export function dropsInSight(bot: Bot, radius = 16): Array<{ pos: [number, number, number]; depth: number; trench: boolean }> {
  const eye = eyeOf(bot), me = bot.entity.position.floored(), level = me.y - 1, step = 2;
  const h = new Map<string, number | null>();
  const at = (x: number, z: number) => { const k = `${x},${z}`; if (!h.has(k)) { const f = floorBelow(bot, x, level + 2, z, level - DROP_LOOK); h.set(k, f === undefined ? null : f ?? level - DROP_LOOK - 1); } return h.get(k)!; };
  const high = (x: number, z: number) => { const f = at(x, z); return f !== null && f >= level - 1; };
  const out: Array<{ pos: [number, number, number]; depth: number; trench: boolean }> = [];
  for (let dx = -radius; dx <= radius; dx += step) for (let dz = -radius; dz <= radius; dz += step) {
    if (Math.hypot(dx, dz) > radius) continue;
    const x = me.x + dx, z = me.z + dz, f = at(x, z);
    if (f === null || level - f < DROP) continue;
    if (![[step, 0], [-step, 0], [0, step], [0, -step]].some(([ox, oz]) => high(x + ox!, z + oz!))) continue;
    if (!lineOfSight(bot, eye, new Vec3(x, level, z)) && !lineOfSight(bot, eye, new Vec3(x, f, z))) continue;
    const across = (ox: number, oz: number) => { for (let i = step; i <= 8; i += step) if (high(x + ox * i, z + oz * i)) return true; return false; };
    out.push({ pos: [x, level, z], depth: level - f, trench: (across(1, 0) && across(-1, 0)) || (across(0, 1) && across(0, -1)) });
  }
  return out;
}

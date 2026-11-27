/**
 * What it saw and where (ROADMAP A9 "Remembers what it saw"): resources (ores), the blocks a player
 * comes back to (chests, workstations, beds, spawners, portals), where it died, and the players it
 * met (where it last saw them, what they asked and how it ended, who hit it), kept per world
 * with when it saw them and which agent saw them (so teammates can share it later). Only from its own
 * sight: `update` records what is in line of sight now and forgets a remembered block it can see is
 * gone. Recalled through `inspect`, always labelled remembered with its age, never shown as current.
 * Stored in `<stateDir>/worlds/<world>/seen.json` (a live bot) or only in memory.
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
export interface Person { last?: { pos: [number, number, number]; dim: string; at: number }; dealings: Array<{ at: number; what: string }> }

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
  private lastScan = { at: -Infinity, pos: null as Vec3 | null };
  private dirty = false;
  private lastSave = 0;

  /** file: where seen.json is kept, or null for memory only */
  constructor(readonly agent: string, private file: string | null = null, private log: (event: string, data?: Record<string, unknown>) => void = () => {}, private now: () => number = Date.now) {
    if (file && existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as { seen?: Seen[]; deaths?: Death[]; people?: Record<string, Person> };
        for (const s of j.seen ?? []) this.seen.set(key(s.dim, s.pos), s);
        this.deaths = j.deaths ?? [];
        this.people = j.people ?? {};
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
    const now = this.now(), here = bot.entity.position;
    if (!force && now - this.lastScan.at < RESCAN_MS && this.lastScan.pos && this.lastScan.pos.distanceTo(here) < MOVED) return;
    this.lastScan = { at: now, pos: here.clone() };
    const dim = dimOf(bot), eye = eyeOf(bot);
    for (const b of visibleBlocks(bot, REMEMBERED, 16, 32)) {
      const p: [number, number, number] = [b.position.x, b.position.y, b.position.z], k = key(dim, p);
      const s = this.seen.get(k);
      if (s && s.block === b.name) { s.last = now; this.seen.delete(k); this.seen.set(k, s); }
      else this.seen.set(k, { block: b.name, pos: p, dim, first: now, last: now, by: this.agent });
      this.dirty = true;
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
    // the players in sight: where it last saw each
    for (const e of Object.values(bot.entities)) {
      if (e.type !== 'player' || e === bot.entity || !e.username || e.position.distanceTo(eye) > 24 || !lineOfSight(bot, eye, e.position.offset(0, 1, 0).floored())) continue;
      (this.people[e.username] ??= { dealings: [] }).last = { pos: [Math.floor(e.position.x), Math.floor(e.position.y), Math.floor(e.position.z)], dim, at: now };
      this.dirty = true;
    }
    while (this.seen.size > MAX) this.seen.delete(this.seen.keys().next().value!);
    if (this.dirty && now - this.lastSave > SAVE_MS) this.save();
  }

  /** something that passed between it and a player ("asked you to get 3 logs: done", "hit you") */
  dealt(player: string, what: string): void {
    const p = (this.people[player] ??= { dealings: [] });
    p.dealings.push({ at: this.now(), what: what.slice(0, 120) });
    if (p.dealings.length > 12) p.dealings.shift();
    this.dirty = true;
  }

  /** forget everything it saw (an independent benchmark scene) */
  clear(): void { this.seen.clear(); this.deaths = []; this.people = {}; this.dirty = true; this.lastScan = { at: -Infinity, pos: null }; }

  died(pos: [number, number, number], dim: string, cause: string | null): void {
    this.deaths.push({ pos, dim, at: this.now(), cause, by: this.agent });
    if (this.deaths.length > 10) this.deaths.shift();
    this.dirty = true;
    this.save();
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
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ seen: [...this.seen.values()], deaths: this.deaths, people: this.people }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) { this.log('memory_save_failed', { message: (err as Error).message.slice(0, 120) }); }
  }
}

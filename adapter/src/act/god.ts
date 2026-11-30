/**
 * God mode (founder direction 2026-11-30, TASTE): the GMI world mod (`mod/`) on our server tells the
 * agent everything about the world over a loopback HTTP API: where any block is (loaded and saved
 * chunks), every player and entity, structures and biomes, what a volume holds, what just happened.
 * Knowing is unrestricted; acting still goes through the agent's own player.
 *
 * Found from `GMI_WORLD_URL` + `GMI_WORLD_TOKEN`, else `<MC_SERVER_DIR or .local/server>/gmi-world.json`
 * (written by scripts/server.sh). `GMI_GOD=0` turns it off. Without the mod the agent falls back to
 * what it legitimately perceives.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';

export type Pos = [number, number, number];
export interface FoundBlock { block: string; pos: Pos; dist: number; exposed: boolean; loaded: boolean }
export interface FindResult { found: FoundBlock[]; chunks: { loaded: number; saved: number; unknown: number }; searched: number; ms: number }
export interface FindQuery { blocks: string[]; at: { x: number; y: number; z: number }; r?: number; max?: number; exposed?: boolean; ymin?: number; ymax?: number; dim?: string }
export interface WorldItem { item: string; count: number; damage?: string; name?: string; slot?: number }
export interface WorldEntity { id: number; type: string; name?: string; uuid: string; dim: string; pos: Pos; yaw: number; health?: number; max_health?: number; holds?: WorldItem; stack?: WorldItem; riding?: string; dist?: number }
export interface WorldPlayer extends WorldEntity { name: string; pitch: number; food: number; saturation: number; xp_level: number; gamemode: string; sleeping: boolean; offhand?: WorldItem; armor: Record<string, WorldItem>; inventory: WorldItem[] }
export interface WorldEvent { seq: number; type: 'block_break' | 'block_place' | 'death' | 'join' | 'leave' | 'chat' | 'dimension'; dim: string; tick: number; ms: number; [k: string]: unknown }
export interface WorldInfo { mod: string; version: string; minecraft: string; dims: string[]; seed: number; game_time: number; day_time: number; raining: boolean; thundering: boolean; players: number; ticks_since_last_info: { max_ms: number; avg_ms: number; count: number; max_gap_ms: number } }
export interface Located { pos?: Pos; structure?: string; biome?: string; dist?: number; found?: null }
export interface Volume { from: Pos; size: Pos; palette: string[]; data: number[] }
export interface BlockInfo { pos: Pos; loaded: boolean; known?: boolean; block?: string; state?: string; block_entity?: string }

export class WorldMod {
  constructor(readonly url: string, private token: string, private timeoutMs = 15_000) {}

  /** the mod for the server this process points at, if configured (doesn't check that it answers) */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): WorldMod | null {
    if (env.GMI_GOD === '0') return null;
    if (env.GMI_WORLD_URL && env.GMI_WORLD_TOKEN) return new WorldMod(env.GMI_WORLD_URL.replace(/\/$/, ''), env.GMI_WORLD_TOKEN);
    const file = join(env.MC_SERVER_DIR ?? '.local/server', 'gmi-world.json');
    if (!existsSync(file)) return null;
    try {
      const c = JSON.parse(readFileSync(file, 'utf8')) as { port?: number; token?: string };
      return c.port && c.token ? new WorldMod(`http://127.0.0.1:${c.port}`, c.token) : null;
    } catch { return null; }
  }

  private async get<T>(path: string, q: Record<string, string | number | boolean | undefined> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    const qs = Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
    const res = await fetch(`${this.url}/v1/${path}${qs ? `?${qs}` : ''}`, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(`world mod ${path}: ${body.error ?? res.status}`);
    return body;
  }

  info(): Promise<WorldInfo> { return this.get('info', {}, 3000); }
  find(f: FindQuery): Promise<FindResult> {
    return this.get('find', { blocks: f.blocks.join(','), x: f.at.x, y: f.at.y, z: f.at.z, r: f.r, max: f.max, exposed: f.exposed ? 1 : undefined, ymin: f.ymin, ymax: f.ymax, dim: f.dim });
  }
  players(): Promise<WorldPlayer[]> { return this.get('players'); }
  entities(q: { at?: { x: number; y: number; z: number }; r?: number; types?: string[]; max?: number; dim?: string } = {}): Promise<WorldEntity[]> {
    return this.get('entities', { x: q.at?.x, y: q.at?.y, z: q.at?.z, r: q.r, type: q.types?.join(','), max: q.max, dim: q.dim });
  }
  events(since: number, max?: number): Promise<{ next: number; latest: number; oldest: number; events: WorldEvent[] }> { return this.get('events', { since, max }); }
  block(p: { x: number; y: number; z: number }, dim?: string): Promise<BlockInfo> { return this.get('block', { x: p.x, y: p.y, z: p.z, dim }); }
  volume(a: Pos, b: Pos, dim?: string): Promise<Volume> { return this.get('volume', { x1: a[0], y1: a[1], z1: a[2], x2: b[0], y2: b[1], z2: b[2], dim }); }
  locate(q: { structure?: string; biome?: string; at: { x: number; y?: number; z: number }; dim?: string }): Promise<Located> {
    return this.get('locate', { structure: q.structure, biome: q.biome, x: q.at.x, y: q.at.y, z: q.at.z, dim: q.dim }, 60_000);
  }
}

/** each agent's connection to the mod (per bot, so several agents in one process each have their own) */
const mods = new WeakMap<object, WorldMod>();

/** the world mod this agent knows the world through, or null (no mod: legitimate perception only) */
export function godFor(bot: Bot): WorldMod | null { return mods.get(bot) ?? null; }

/** set or clear an agent's mod (a harness running a legitimate-perception scenario clears it) */
export function setGod(bot: Bot, mod: WorldMod | null): void { if (mod) mods.set(bot, mod); else mods.delete(bot); }

/** connect an agent to the mod if one answers; returns it (or null) and logs either way */
export async function attachGod(bot: Bot, log: (event: string, data: Record<string, unknown>) => void, mod = WorldMod.fromEnv()): Promise<WorldMod | null> {
  if (!mod) return null;
  try {
    const info = await mod.info();
    mods.set(bot, mod);
    log('god_mode', { url: mod.url, mod: `${info.mod} ${info.version}`, minecraft: info.minecraft });
    return mod;
  } catch (err) {
    log('god_mode_unavailable', { url: mod.url, message: (err as Error).message.slice(0, 120) });
    return null;
  }
}

/** the dimension name the mod uses for where the bot is */
export function dimOf(bot: Bot): string { return String((bot.game as { dimension?: string }).dimension ?? 'overworld').replace(/^minecraft:/, ''); }

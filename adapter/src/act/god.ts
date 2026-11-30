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
type GameServer = { host: string; port: number };

export class WorldMod {
  constructor(readonly url: string, private token: string, private timeoutMs = 15_000) {}

  /** Use the disposable server's config only for agents connecting to that server. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, server?: GameServer): WorldMod | null {
    if (env.GMI_GOD === '0') return null;
    if (env.GMI_WORLD_URL && env.GMI_WORLD_TOKEN) return new WorldMod(env.GMI_WORLD_URL.replace(/\/$/, ''), env.GMI_WORLD_TOKEN);
    if (server && !['127.0.0.1', 'localhost'].includes(server.host.toLowerCase())) return null;
    const dir = env.MC_SERVER_DIR ?? '.local/server';
    const file = join(dir, 'gmi-world.json');
    if (!existsSync(file)) return null;
    try {
      if (server) {
        const properties = readFileSync(join(dir, 'server.properties'), 'utf8');
        const gamePort = /^server-port=(\d+)\s*$/m.exec(properties)?.[1];
        if (Number(gamePort) !== server.port) return null;
      }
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
export async function attachGod(bot: Bot, log: (event: string, data: Record<string, unknown>) => void, server: GameServer): Promise<WorldMod | null> {
  const mod = WorldMod.fromEnv(process.env, server);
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

/** What the model's `world` tool asks (exactly one field set). */
export interface WorldAsk { find?: string | null; player?: string | null; mobs?: string | null; structure?: string | null; biome?: string | null; at?: Pos | null; events?: boolean | null }

const r1 = (v: number) => Math.round(v * 10) / 10;
const items = (xs: WorldItem[] | undefined) => (xs ?? []).map((i) => `${i.item}${i.count > 1 ? ` x${i.count}` : ''}`);
const unprefix = (s: string) => s.trim().toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_');

/**
 * The model's `world` tool (god mode): one question about the whole world, answered compactly from the
 * mod. `blocksFor` maps a name ("iron", "diamonds", "oak_log") to the block kinds that give it.
 */
export async function askWorld(bot: Bot, mod: WorldMod, q: WorldAsk, blocksFor: (name: string) => string[]): Promise<Record<string, unknown>> {
  const me = bot.entity.position, dim = dimOf(bot);
  const at = { x: me.x, y: me.y + 1.62, z: me.z };
  if (q.find) {
    const blocks = [...new Set(q.find.split(',').flatMap((n) => blocksFor(unprefix(n))))].slice(0, 12);
    if (!blocks.length) return { error: `no block gives ${q.find}` };
    const [open, all] = await Promise.all([mod.find({ blocks, at, r: 512, max: 5, exposed: true, dim }), mod.find({ blocks, at, r: 512, max: 5, dim })]);
    const show = (f: FoundBlock) => ({ block: f.block, pos: f.pos, dist: r1(f.dist), ...(f.exposed ? { open: true } : { buried: true }) });
    return { blocks, nearest_open: open.found.map(show), nearest_any: all.found.map(show), searched: all.searched, note: 'open: a face shows to air (walk to it); buried: dig to it. get goes to the nearest by itself.' };
  }
  if (q.player) {
    const want = unprefix(q.player);
    const ps = (await mod.players()).filter((p) => want === 'all' || p.name.toLowerCase() === want);
    if (!ps.length) return { error: `${q.player} is not online` };
    return { players: ps.map((p) => ({ name: p.name, dim: p.dim, pos: p.pos.map(Math.round), dist: p.dim === dim ? r1(Math.hypot(p.pos[0] - me.x, p.pos[1] - me.y, p.pos[2] - me.z)) : null, health: p.health, food: p.food, gamemode: p.gamemode, holds: p.holds?.item ?? null, armor: Object.values(p.armor).map((a) => a.item), carries: items(p.inventory).slice(0, 36), ...(p.sleeping ? { sleeping: true } : {}), ...(p.riding ? { riding: p.riding } : {}) })) };
  }
  if (q.mobs) {
    const kinds = unprefix(q.mobs) === 'all' ? undefined : q.mobs.split(',').map(unprefix);
    const es = (await mod.entities({ at, r: 160, types: kinds, max: 60, dim })).filter((e) => e.type !== 'player' && e.id !== bot.entity.id && (kinds || e.type !== 'item'));
    const byKind: Record<string, number> = {};
    for (const e of es) byKind[e.type] = (byKind[e.type] ?? 0) + 1;
    return { within: 160, counts: byKind, nearest: es.slice(0, 15).map((e) => ({ type: e.type, id: e.id, pos: e.pos.map(Math.round), dist: e.dist, ...(e.health !== undefined ? { health: e.health } : {}), ...(e.name ? { name: e.name } : {}), ...(e.stack ? { item: `${e.stack.item} x${e.stack.count}` } : {}) })) };
  }
  if (q.structure || q.biome) {
    const name = unprefix((q.structure ?? q.biome)!);
    const kind = q.structure ? 'structure' : 'biome';
    // a family ("village", "is_forest") is a tag; a single kind ("stronghold", "plains") an id
    // the biome API accepts an unknown tag and finds nothing, so an empty tag answer falls through to the id
    let known = false;
    for (const n of name.startsWith('#') ? [name] : [`#${name}`, name]) {
      try {
        const r = await mod.locate({ [kind]: n, at, dim });
        if (r.pos) return { [kind]: r.structure ?? r.biome, pos: r.pos, dist: r.dist };
        known = true;
      } catch { /* not a tag: try the id */ }
    }
    return known ? { [kind]: name, found: null, note: 'none within range' } : { error: `no ${kind} called ${name}` };
  }
  if (q.at) {
    const b = await mod.block({ x: q.at[0], y: q.at[1], z: q.at[2] }, dim);
    return b.block_entity ? { ...b, block_entity: b.block_entity.slice(0, 1500) } : { ...b };
  }
  if (q.events) {
    const latest = (await mod.events(0, 1)).latest;
    const r = await mod.events(Math.max(0, latest - 30), 30);
    return { events: r.events.filter((e) => !(e.player === bot.username)).map(({ seq: _s, ms: _m, ...e }) => e) };
  }
  return { error: 'ask one of find, player, mobs, structure, biome, at, events' };
}

/** one line for the mind from the world's events: urgent wakes it, silent is context for its next decision */
export interface News { text: string; urgent: boolean; silent: boolean }
type Ref = { id?: number; type?: string; name?: string };

/**
 * God mode: what the mind hears of what happened anywhere since it last looked (ROADMAP A12 "everyone
 * and everything"). Its own doings and chat (the chat path hears that) are left out; a player dying
 * wakes it; someone breaking or placing blocks near one of its places wakes it, elsewhere it is context;
 * joins and leaves are news; a named mob or pet dying is news; other mobs dying are not.
 */
export function worldNews(events: WorldEvent[], o: { self: string; me: { x: number; y: number; z: number }; dim: string; places: Array<{ name: string; pos: Pos; whose?: string }> }): News[] {
  const out: News[] = [];
  const away = (dim: string, p?: unknown) => {
    if (!Array.isArray(p)) return '';
    const at = (p as number[]).map(Math.round).join(' ');
    return dim !== o.dim ? ` at ${at} in the ${dim}` : ` at ${at}, ${Math.round(Math.hypot(p[0] - o.me.x, p[1] - o.me.y, p[2] - o.me.z))} m from you`;
  };
  const nearPlace = (dim: string, p: Pos) => dim === o.dim ? o.places.find((pl) => Math.hypot(pl.pos[0] - p[0], pl.pos[1] - p[1], pl.pos[2] - p[2]) <= 16) : undefined;
  const blocks = new Map<string, { player: string; verb: string; dim: string; kinds: Map<string, number>; last: Pos; place?: string }>();
  for (const e of events) {
    const who = typeof e.player === 'string' ? e.player : undefined;
    if (e.type === 'chat' || who === o.self) continue;
    if (e.type === 'join' || e.type === 'leave') out.push({ text: `${who} ${e.type === 'join' ? 'joined the game' : 'left the game'}`, urgent: false, silent: false });
    else if (e.type === 'dimension') out.push({ text: `${who} went to the ${e.dim}`, urgent: false, silent: true });
    else if (e.type === 'death') {
      const ent = (e.entity ?? {}) as Ref, killer = e.killer as Ref | undefined;
      const player = ent.type === 'player';
      if ((!player && !ent.name) || ent.name === o.self) continue;
      const by = killer ? `, killed by ${killer.name ?? `a ${String(killer.type).replace(/_/g, ' ')}`}` : '';
      out.push({ text: `${player ? ent.name : `${ent.name} (a ${String(ent.type).replace(/_/g, ' ')})`} died (${String(e.cause).replace(/([A-Z])/g, ' $1').toLowerCase()}${by})${away(e.dim, e.pos)}`, urgent: player, silent: false });
    } else if ((e.type === 'block_break' || e.type === 'block_place') && who && Array.isArray(e.pos)) {
      const verb = e.type === 'block_break' ? 'broke' : 'placed';
      const pos = e.pos as Pos;
      const pl = nearPlace(e.dim, pos);
      const key = JSON.stringify([who, verb, e.dim, pl?.name, pl?.pos, pl?.whose]);
      const place = pl ? `${!pl.whose || pl.whose === 'you' ? 'your' : pl.whose === who ? 'their own' : `${pl.whose}'s`} "${pl.name}"` : undefined;
      const g = blocks.get(key) ?? { player: who, verb, dim: e.dim, kinds: new Map<string, number>(), last: pos, place };
      g.kinds.set(String(e.block), (g.kinds.get(String(e.block)) ?? 0) + 1);
      g.last = pos;
      blocks.set(key, g);
    }
  }
  for (const g of blocks.values()) {
    const n = [...g.kinds.values()].reduce((a, b) => a + b, 0);
    const kinds = [...g.kinds].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, c]) => `${k}${c > 1 ? ` x${c}` : ''}`).join(', ');
    out.push({ text: `${g.player} ${g.verb} ${n} block${n > 1 ? 's' : ''} (${kinds})${g.place ? ` at ${g.place}` : ''}${away(g.dim, g.last)}`, urgent: Boolean(g.place), silent: !g.place });
  }
  return out;
}

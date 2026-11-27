/**
 * Behaviour programs (ROADMAP A11, ARCHITECTURE "Full control"): the typed, bounded language a
 * model (or a built-in skill) uses to drive the agent through player-level primitives. Programs
 * are data: a JSON tree validated here before anything runs, then run at tick rate by the one
 * action owner (`interpreter.ts`, an arbiter task). No code is generated or executed; no field
 * reaches the game except through a primitive's own checks (reach, line of sight, item exists).
 *
 * Shape: `{ body: Node[], maxTicks?, check? }`. A node is a primitive (`op` names a player input
 * or interaction) or control flow (`seq`, `repeat`, `if`, `wait_until`, `wait_for`, `fail`).
 * Conditions are typed predicates over what the agent perceives (`test` names one).
 *
 * Bounds (all enforced here, so a program can't run away): at most MAX_NODES nodes and MAX_DEPTH
 * levels of nesting, every wait and hold has a tick limit, repeats need `times` or `until` and run
 * at most MAX_REPEAT times, and the whole program stops at `maxTicks` (default 2 min, at most 10).
 */

export type Vec = [number, number, number];
/** something to look at, walk to or interact with: a block position, a perceived entity, a player */
export type Target = { pos: Vec } | { entity: number } | { player: string };
export const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'] as const;
export type Key = (typeof KEYS)[number];
export const SLOTS = ['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'] as const;
export type EquipSlot = (typeof SLOTS)[number];
export const BEACON_POWERS = ['speed', 'haste', 'resistance', 'jump_boost', 'strength', 'regeneration'] as const;
export type BeaconPower = (typeof BEACON_POWERS)[number];
export const CLICKS = ['left', 'right', 'shift', 'drop', 'swap'] as const;
export type ClickButton = (typeof CLICKS)[number];
/** a count, or every one we have (or that the container has) */
export type Count = number | 'all';

/** One player input or interaction. */
export type Prim =
  | { op: 'wait'; ticks: number }
  | { op: 'look'; at: Target }
  /** absolute camera angles in degrees, Minecraft's convention (yaw 0 = south, 90 = west; pitch -90 up, 90 down) */
  | { op: 'turn'; yaw: number; pitch: number }
  /** hold these movement keys (relative to where we face) for `ticks`; the fall guard still applies */
  | { op: 'keys'; keys: Key[]; ticks: number }
  /** raw input frame by frame (keys, camera, attack and use together, as a player's hands do): see `Frame` */
  | { op: 'input'; frames: Frame[] }
  | { op: 'goto'; pos: Vec; range: number }
  | { op: 'approach'; target: Target; distance: number }
  | { op: 'hotbar'; slot: number }
  | { op: 'equip'; item: string; to: EquipSlot }
  /** one swing at an entity in reach */
  | { op: 'attack'; target: Target }
  /** fight one entity until it is dead or gone: chase, strike at full charge (a mob or animal, never a player) */
  | { op: 'kill'; target: Target }
  /** right-click with the held item (eat, drink, draw a bow, raise a shield): tap, or hold `ticks` */
  | { op: 'use'; ticks: number; offhand: boolean }
  /** right-click a block (door, lever, button, trapdoor, gate) */
  | { op: 'use_on'; pos: Vec }
  /** right-click an entity (trade, breed with held food, shear, leash, name) */
  | { op: 'interact'; target: Target; item: string | null }
  /** walk over dropped items in sight (all, or one kind) within `within` blocks until none are left */
  | { op: 'collect'; item: string | null; within: number }
  | { op: 'mount'; target: Target }
  | { op: 'dismount' }
  | { op: 'mine'; pos: Vec }
  /** place an item as a block at `pos` (against a solid neighbour) */
  | { op: 'place'; item: string; pos: Vec }
  /** tower up where we stand: jump and place `item` under our feet, `height` times (how a player climbs) */
  | { op: 'pillar'; item: string; height: number }
  /** wall in where we stand (a night shelter): every open cell beside our feet and head and the one above gets a block (item null: the building block we carry most of) */
  | { op: 'enclose'; item: string | null }
  /** throw items: towards `to`'s feet (handing them over), or wherever we look */
  | { op: 'drop'; item: string; count: Count; to: Target | null }
  /** open a container (chest, barrel, furnace...), or a door, gate or trapdoor (left open if it already is) */
  | { op: 'open'; pos: Vec }
  /** close the open container; with `pos`, shut that door, gate or trapdoor (left shut if it already is) */
  | { op: 'close'; pos: Vec | null }
  /** move items between our inventory and the open container */
  | { op: 'deposit'; item: string; count: Count }
  | { op: 'withdraw'; item: string; count: Count }
  /**
   * click a slot of the open window (our inventory when none is open): left picks up or puts down
   * a stack, right half of it or one, shift moves it to the other side (a workstation's output
   * into the inventory), drop throws it, swap trades it with hotbar slot `hotbar` (the off-hand: `swap_hands`)
   */
  | { op: 'click'; slot: number; button: ClickButton; hotbar: number | null }
  /** put `count` of an item from our inventory into one slot of the open window (a workstation input) or of our inventory */
  | { op: 'put'; item: string; slot: number; count: Count }
  /** press a button of the open window: an enchanting offer (0-2), a stonecutter recipe or loom pattern (its index, or the first whose output is `item`) */
  | { op: 'button'; id: number | null; item: string | null; pattern?: string | null }
  /** type a name into the open anvil */
  | { op: 'rename'; text: string }
  /** trade with a villager: offer `index` of its list, `count` times */
  | { op: 'trade'; target: Target; index: number; count: number }
  /** choose the open beacon's powers (pays with the item in its slot, as the vanilla Done button) */
  | { op: 'beacon'; primary: BeaconPower; secondary: BeaconPower | null }
  /** write pages in a book and quill we carry; with a title, sign it (it becomes a written book) */
  | { op: 'write_book'; pages: string[]; title: string | null }
  /** glide with the elytra (worn, or put on): from the ground it steps off the edge ahead first; glides where we look until we land or `ticks` pass */
  | { op: 'glide'; ticks: number }
  /** write on a sign (up to 4 lines): right-click it to edit, as a player does (the side we face) */
  | { op: 'sign'; pos: Vec; lines: string[] }
  /** swap the items in the main hand and off-hand (the F key) */
  | { op: 'swap_hands' }
  /** the open furnace, smoker or blast furnace: if its fuel slot is empty, put in enough carried fuel to cook what is in it */
  | { op: 'fuel' }
  /** cast the held (or carried) fishing rod and reel in on a bite, waiting at most `ticks` */
  | { op: 'fish'; ticks: number }
  /** craft (in the inventory grid, or at a crafting table in reach) */
  | { op: 'craft'; item: string; count: number }
  | { op: 'sleep'; pos: Vec }
  | { op: 'wake' }
  | { op: 'say'; text: string }
  /** a skill as one step: gather/mine/craft until we hold `count` of `item` (the `get` skill) */
  | { op: 'get'; item: string; count: number };

/**
 * One frame of an `input` step: held for `ticks` ticks, or until `until` holds (then `ticks` is the
 * cap). keys: movement keys held (the fall guard still applies). look/turn: where the camera points
 * (an entity is tracked as it moves). attack: a left click on the frame's first tick (the entity
 * looked at or under the crosshair, in reach; never a player). use: right button held through the
 * frame: a held block is placed against the block face under the crosshair (every 4 ticks, as the
 * vanilla client repeats), any other item is used (drawn, raised, eaten) and let go when a frame
 * without use comes or the step ends.
 */
export interface Frame { ticks: number; keys: Key[]; look: Target | null; turn: { yaw: number; pitch: number } | null; attack: boolean; use: boolean; offhand: boolean; until: Pred | null }

export type Pred =
  | { test: 'has'; item: string; count: number }
  | { test: 'near'; target: Target; within: number }
  /** a block we can see is this kind, and has the states named (`carrots[age=7]`; never true for a block out of sight: no x-ray) */
  | { test: 'block'; pos: Vec; is: string }
  | { test: 'health_below'; value: number }
  | { test: 'food_below'; value: number }
  | { test: 'holding'; item: string }
  | { test: 'night' }
  | { test: 'in_water' }
  | { test: 'on_ground' }
  /** in the air and moving down (the moment a hit is a critical) */
  | { test: 'falling' }
  /** an entity of this type (zombie, cow, item, boat, player...) in sight within `within` blocks */
  | { test: 'sees'; type: string; within: number }
  | { test: 'container_open' }
  /** the open container (a chest, a furnace's output) holds at least `count` of `item` */
  | { test: 'contains'; item: string; count: number }
  | { test: 'not'; of: Pred }
  | { test: 'all'; of: Pred[] }
  | { test: 'any'; of: Pred[] };

export type EventSpec =
  | { event: 'chat'; from: string | null; contains: string | null }
  | { event: 'hurt' }
  | { event: 'sees'; type: string; within: number };

export type Flow =
  | { op: 'seq'; do: Node[] }
  | { op: 'repeat'; do: Node[]; times: number | null; until: Pred | null }
  | { op: 'if'; cond: Pred; then: Node[]; else: Node[] }
  /** wait until the condition holds or `ticks` pass (not a failure: follow it with an `if`) */
  | { op: 'wait_until'; cond: Pred; ticks: number }
  | { op: 'wait_for'; event: EventSpec; ticks: number }
  /** end the program as failed */
  | { op: 'fail'; reason: string };

export type Node = Prim | Flow;

export interface Program {
  body: Node[];
  maxTicks: number;
  /** what must hold when the program ends for it to count as done (else it fails `check_failed`) */
  check: Pred | null;
}

export const LIMITS = {
  nodes: 64, depth: 6, repeat: 200, waitTicks: 12_000, holdTicks: 200, maxTicks: 12_000, defaultTicks: 2400,
  text: 100, reason: 100, distance: 64, count: 2304, preds: 16, frames: 32, inputTicks: 400,
} as const;

/** what may be written on an anvil name or a sign */
const PLAIN = /^[\p{L}\p{N} _.,'!?&():#+=<>*-]*$/u;
/** the highest slot index of any window (a double chest: 54 + our 36) */
const SLOT_MAX = 89;
/** Minecraft's world border (blocks) and build height (1.18+). */
const WORLD = 29_999_984, Y_MIN = -64, Y_MAX = 320;
const NAME = /^[a-z0-9_]{1,48}$/;
/** a block name with optional states: `oak_door[open=true]`, `carrots[age=7]` */
const BLOCK_STATE = /^[a-z0-9_]{1,48}(\[[a-z0-9_]+=[a-z0-9_]+(,[a-z0-9_]+=[a-z0-9_]+)*\])?$/;
const PLAYER = /^[A-Za-z0-9_]{1,16}$/;

export interface ProgramContext {
  /** an item name or family (log, planks) the game knows, as its canonical name; null if unknown */
  item: (raw: string) => string | null;
  /** players online (exact names) */
  players: readonly string[];
  /** is this an exact item id? Then it is kept as written ("stone" to place or put is stone, not the cobblestone `get` mines) */
  exact?: (name: string) => boolean;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

class Invalid extends Error {}
const bad = (msg: string): never => { throw new Invalid(msg); };

/** Validate untrusted JSON as a program: every field typed and bounded, unknown fields rejected. */
export function validateProgram(raw: unknown, ctx: ProgramContext): Checked<Program> {
  try {
    const st = { nodes: 0, preds: 0 };
    // `label` belongs to the run step; a model sometimes nests it in the program (set 6), so it is tolerated and ignored here
    const o = obj(raw, 'program', ['body', 'maxTicks', 'check', 'label']);
    const body = nodes(o.body, ctx, st, 1, 'body');
    if (!body.length) bad('program: empty body');
    // longer than the limit is cut to it: still bounded, and "wait for night" asked for a day is not refused
    const maxTicks = o.maxTicks === undefined || o.maxTicks === null ? LIMITS.defaultTicks : Math.min(int(o.maxTicks, 1, Number.MAX_SAFE_INTEGER, 'maxTicks'), LIMITS.maxTicks);
    const check = o.check === undefined || o.check === null ? null : pred(o.check, ctx, st, 1);
    return { ok: true, value: { body, maxTicks, check } };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, error: err.message.slice(0, 120) };
    throw err;
  }
}

function obj(v: unknown, what: string, allowed: readonly string[]): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) bad(`${what}: not an object`);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${what}: unknown field ${JSON.stringify(k).slice(0, 30)}`);
  return o;
}

/** a wait's length or timeout: longer than the limit is cut to it (the program's maxTicks bounds it anyway) */
function waitTicks(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) bad(`${what}: a number of ticks`);
  return Math.max(1, Math.min(Math.floor(v as number), LIMITS.waitTicks));
}
function int(v: unknown, lo: number, hi: number, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${what}: not a number in ${lo}..${hi}`);
  return Math.floor(v as number);
}

function num(v: unknown, lo: number, hi: number, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${what}: not a number in ${lo}..${hi}`);
  return v as number;
}

function vec(v: unknown, what: string): Vec {
  if (!Array.isArray(v) || v.length !== 3) bad(`${what}: not [x, y, z]`);
  const a = v as unknown[];
  return [int(a[0], -WORLD, WORLD, what), int(a[1], Y_MIN, Y_MAX, what), int(a[2], -WORLD, WORLD, what)];
}

function str(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string' || v.length > max) bad(`${what}: not a string of <= ${max} chars`);
  return v as string;
}

/** the loom's patterns that need no pattern item, in its menu order (button id = index; 1.21.11 tag banner_pattern/no_item_required) */
export const LOOM_PATTERNS = ['square_bottom_left', 'square_bottom_right', 'square_top_left', 'square_top_right', 'stripe_bottom', 'stripe_top', 'stripe_left', 'stripe_right', 'stripe_center', 'stripe_middle', 'stripe_downright', 'stripe_downleft', 'small_stripes', 'cross', 'straight_cross', 'triangle_bottom', 'triangle_top', 'triangles_bottom', 'triangles_top', 'diagonal_left', 'diagonal_up_right', 'diagonal_up_left', 'diagonal_right', 'circle', 'rhombus', 'half_vertical', 'half_horizontal', 'half_vertical_right', 'half_horizontal_bottom', 'border', 'gradient', 'gradient_up'];

function itemName(v: unknown, ctx: ProgramContext, what: string): string {
  const s = str(v, 48, what);
  const id = s.trim().toLowerCase().replace(/^minecraft:/, '');
  if (ctx.exact?.(id)) return id;
  const item = ctx.item(s);
  if (!item) bad(`${what}: unknown item ${JSON.stringify(s).slice(0, 30)}`);
  return item!;
}

function kind(v: unknown, what: string): string {
  const s = str(v, 48, what);
  if (!NAME.test(s)) bad(`${what}: not a name`);
  return s;
}

function count(v: unknown, what: string): Count {
  return v === 'all' ? 'all' : int(v, 1, LIMITS.count, what);
}

function oneOf<T extends string>(v: unknown, opts: readonly T[], what: string): T {
  if (!(opts as readonly unknown[]).includes(v)) bad(`${what}: one of ${opts.join(', ')}`);
  return v as T;
}

function player(v: unknown, ctx: ProgramContext, what: string): string {
  const s = str(v, 16, what);
  if (!PLAYER.test(s)) bad(`${what}: not a player name`);
  const online = ctx.players.find((p) => p.toLowerCase() === s.toLowerCase());
  if (!online) bad(`${what}: ${s} is not online`);
  return online!;
}

function target(v: unknown, ctx: ProgramContext, what: string): Target {
  if (Array.isArray(v)) return { pos: vec(v, `${what}.pos`) }; // a bare [x, y, z] is a position
  const o = obj(v, what, ['pos', 'entity', 'player']);
  const keys = Object.keys(o).filter((k) => o[k] !== null && o[k] !== undefined);
  if (keys.length !== 1) bad(`${what}: exactly one of pos, entity, player`);
  if (keys[0] === 'pos') return { pos: vec(o.pos, `${what}.pos`) };
  if (keys[0] === 'entity') return { entity: int(o.entity, 0, 2 ** 31 - 1, `${what}.entity`) };
  return { player: player(o.player, ctx, `${what}.player`) };
}

const PRIM_FIELDS: Record<Prim['op'], readonly string[]> = {
  wait: ['ticks'], look: ['at'], turn: ['yaw', 'pitch'], keys: ['keys', 'ticks'], input: ['frames'], goto: ['pos', 'range'], approach: ['target', 'distance'],
  hotbar: ['slot'], equip: ['item', 'to'], attack: ['target'], kill: ['target'], use: ['ticks', 'offhand'], use_on: ['pos'], interact: ['target', 'item'],
  collect: ['item', 'within'], mount: ['target'], dismount: [], mine: ['pos'], place: ['item', 'pos'], pillar: ['item', 'height'], enclose: ['item'], drop: ['item', 'count', 'to'], open: ['pos'], close: ['pos'],
  deposit: ['item', 'count'], withdraw: ['item', 'count'], click: ['slot', 'button', 'hotbar'], put: ['item', 'slot', 'count'], button: ['id', 'item', 'pattern'], rename: ['text'],
  trade: ['target', 'index', 'count'], sign: ['pos', 'lines'], beacon: ['primary', 'secondary'], write_book: ['pages', 'title'], glide: ['ticks'], swap_hands: [], fuel: [], fish: ['ticks'], craft: ['item', 'count'], sleep: ['pos'], wake: [], say: ['text'], get: ['item', 'count'],
};
const FLOW_FIELDS: Record<Flow['op'], readonly string[]> = {
  seq: ['do'], repeat: ['do', 'times', 'until'], if: ['cond', 'then', 'else'], wait_until: ['cond', 'ticks'], wait_for: ['event', 'ticks'], fail: ['reason'],
};
/** where an item goes when no slot is named: armour on its slot, a shield in the off-hand, the rest in hand */
export function wornOn(item: string): EquipSlot {
  if (/(_helmet|^turtle_helmet|_head|^carved_pumpkin)$/.test(item)) return 'head';
  if (/(_chestplate|^elytra)$/.test(item)) return 'torso';
  if (/_leggings$/.test(item)) return 'legs';
  if (/_boots$/.test(item)) return 'feet';
  return item === 'shield' ? 'off-hand' : 'hand';
}
const OP_ALIAS: Record<string, string> = { take: 'withdraw', store: 'deposit' };
export const PRIM_OPS = Object.keys(PRIM_FIELDS) as Array<Prim['op']>;

function nodes(v: unknown, ctx: ProgramContext, st: { nodes: number; preds: number }, depth: number, what: string): Node[] {
  if (typeof v === 'object' && v !== null && !Array.isArray(v) && 'op' in v) v = [v]; // one step where a list goes ("then": {op...})
  if (!Array.isArray(v)) bad(`${what}: not a list`);
  if (depth > LIMITS.depth) bad(`${what}: nested too deep`);
  return (v as unknown[]).map((n, i) => node(n, ctx, st, depth, `${what}[${i}]`));
}

function frame(v: unknown, ctx: ProgramContext, st: { nodes: number; preds: number }, what: string): Frame {
  // a model sometimes labels a frame like a step ({op:'attack', ticks, attack:true}): the label is ignored
  const o = obj(v, what, ['ticks', 'keys', 'look', 'turn', 'attack', 'use', 'offhand', 'until', 'op']);
  const flag = (k: string) => (o[k] === undefined || o[k] === null ? false : typeof o[k] === 'boolean' ? o[k] as boolean : bad(`${what}.${k}: true or false`));
  if (o.keys !== undefined && o.keys !== null && (!Array.isArray(o.keys) || o.keys.length > KEYS.length)) bad(`${what}.keys: a list of ${KEYS.join(', ')}`);
  const keys = [...new Set(((o.keys ?? []) as unknown[]).map((k) => oneOf(k, KEYS, `${what}.keys`)))];
  const has = (k: string) => o[k] !== undefined && o[k] !== null;
  if (has('look') && has('turn')) bad(`${what}: look or turn, not both`);
  const t = has('turn') ? obj(o.turn, `${what}.turn`, ['yaw', 'pitch']) : null;
  return {
    ticks: Math.min(int(o.ticks, 1, Number.MAX_SAFE_INTEGER, `${what}.ticks`), LIMITS.holdTicks), keys, // longer is cut to the bound, as waits are
    look: has('look') ? target(o.look, ctx, `${what}.look`) : null,
    turn: t ? { yaw: num(t.yaw, -360, 360, `${what}.turn.yaw`), pitch: num(t.pitch, -90, 90, `${what}.turn.pitch`) } : null,
    attack: flag('attack'), use: flag('use'), offhand: flag('offhand'),
    until: has('until') ? pred(o.until, ctx, st, 1) : null,
  };
}

function node(v: unknown, ctx: ProgramContext, st: { nodes: number; preds: number }, depth: number, what: string): Node {
  if (++st.nodes > LIMITS.nodes) bad(`program: more than ${LIMITS.nodes} steps`);
  // the chat skills' names for the same container steps ("take" after "open")
  if (typeof v === 'object' && v !== null && typeof (v as { op?: unknown }).op === 'string' && Object.hasOwn(OP_ALIAS, (v as { op: string }).op)) { const { at: _at, ...rest } = v as Record<string, unknown>; v = { ...rest, op: OP_ALIAS[(v as { op: string }).op] }; } // the skill's `at` is the container already open
  const op = (typeof v === 'object' && v !== null ? (v as { op?: unknown }).op : undefined);
  if (typeof op !== 'string' || !(Object.hasOwn(PRIM_FIELDS, op) || Object.hasOwn(FLOW_FIELDS, op))) bad(`${what}: unknown op ${JSON.stringify(op ?? null).slice(0, 30)}`);
  const w = `${what} ${op}`;
  const o = obj(v, w, ['op', ...(PRIM_FIELDS[op as Prim['op']] ?? FLOW_FIELDS[op as Flow['op']])]);
  const opt = <T>(k: string, def: T, f: (x: unknown) => T): T => (o[k] === undefined || o[k] === null ? def : f(o[k]));
  switch (op as Node['op']) {
    case 'wait': return { op: 'wait', ticks: waitTicks(o.ticks, `${w}.ticks`) };
    case 'look': return { op: 'look', at: target(o.at, ctx, `${w}.at`) };
    case 'turn': return { op: 'turn', yaw: num(o.yaw, -360, 360, `${w}.yaw`), pitch: num(o.pitch, -90, 90, `${w}.pitch`) };
    case 'keys': {
      if (!Array.isArray(o.keys) || o.keys.length > KEYS.length) bad(`${w}.keys: a list of ${KEYS.join(', ')}`);
      const keys = [...new Set((o.keys as unknown[]).map((k) => oneOf(k, KEYS, `${w}.keys`)))];
      return { op: 'keys', keys, ticks: int(o.ticks, 1, LIMITS.holdTicks, `${w}.ticks`) };
    }
    case 'input': {
      if (!Array.isArray(o.frames) || !o.frames.length || o.frames.length > LIMITS.frames) bad(`${w}.frames: a list of 1..${LIMITS.frames} frames`);
      const frames = (o.frames as unknown[]).map((f, i) => frame(f, ctx, st, `${w}.frames[${i}]`));
      if (frames.reduce((n, f) => n + f.ticks, 0) > LIMITS.inputTicks) bad(`${w}.frames: more than ${LIMITS.inputTicks} ticks in all (repeat the step for longer)`);
      return { op: 'input', frames };
    }
    case 'goto': return { op: 'goto', pos: vec(o.pos, `${w}.pos`), range: opt('range', 1, (x) => Math.max(0.5, num(x, 0, 16, `${w}.range`))) };
    case 'collect': return { op: 'collect', item: opt('item', null as string | null, (x) => ctx.item(str(x, 48, `${w}.item`)) ?? kind(x, `${w}.item`)), within: opt('within', 8, (x) => num(x, 1, 16, `${w}.within`)) };
    case 'approach': return { op: 'approach', target: target(o.target, ctx, `${w}.target`), distance: opt('distance', 2, (x) => num(x, 1, 16, `${w}.distance`)) };
    case 'hotbar': return { op: 'hotbar', slot: int(o.slot, 0, 8, `${w}.slot`) };
    case 'equip': { const item = itemName(o.item, ctx, `${w}.item`); return { op: 'equip', item, to: opt('to', wornOn(item), (x) => oneOf(x, SLOTS, `${w}.to`)) }; }
    case 'attack': return { op: 'attack', target: target(o.target, ctx, `${w}.target`) };
    case 'kill': {
      const t = target(o.target, ctx, `${w}.target`);
      if ('player' in t) bad(`${w}.target: won't attack players`);
      if ('pos' in t) bad(`${w}.target: an entity id`);
      return { op: 'kill', target: t };
    }
    case 'use': return { op: 'use', ticks: opt('ticks', 0, (x) => int(x, 0, LIMITS.holdTicks, `${w}.ticks`)), offhand: opt('offhand', false, (x) => (typeof x === 'boolean' ? x : bad(`${w}.offhand: true or false`))) };
    case 'use_on': return { op: 'use_on', pos: vec(o.pos, `${w}.pos`) };
    case 'interact': return { op: 'interact', target: target(o.target, ctx, `${w}.target`), item: opt('item', null as string | null, (x) => itemName(x, ctx, `${w}.item`)) };
    case 'mount': return { op: 'mount', target: target(o.target, ctx, `${w}.target`) };
    case 'dismount': return { op: 'dismount' };
    case 'mine': return { op: 'mine', pos: vec(o.pos, `${w}.pos`) };
    case 'place': return { op: 'place', item: itemName(o.item, ctx, `${w}.item`), pos: vec(o.pos, `${w}.pos`) };
    case 'pillar': return { op: 'pillar', item: itemName(o.item, ctx, `${w}.item`), height: opt('height', 1, (x) => int(x, 1, 32, `${w}.height`)) };
    case 'enclose': return { op: 'enclose', item: opt('item', null as string | null, (x) => itemName(x, ctx, `${w}.item`)) };
    case 'drop': return { op: 'drop', item: itemName(o.item, ctx, `${w}.item`), count: opt('count', 'all' as Count, (x) => count(x, `${w}.count`)), to: opt('to', null as Target | null, (x) => target(x, ctx, `${w}.to`)) };
    case 'open': return { op: 'open', pos: vec(o.pos, `${w}.pos`) };
    case 'close': return { op: 'close', pos: opt('pos', null as Vec | null, (x) => vec(x, `${w}.pos`)) };
    case 'deposit':
    case 'withdraw': return { op: op as 'deposit', item: o.item === null || o.item === undefined ? '*' : itemName(o.item, ctx, `${w}.item`), count: opt('count', 'all' as Count, (x) => count(x, `${w}.count`)) };
    case 'click': {
      const button = opt('button', 'left' as ClickButton, (x) => oneOf(x, CLICKS, `${w}.button`));
      const hotbar = opt('hotbar', null as number | null, (x) => int(x, 0, 8, `${w}.hotbar`));
      if (button === 'swap' && hotbar === null) bad(`${w}.hotbar: a swap needs a hotbar slot (0-8; the off-hand is swap_hands)`);
      return { op: 'click', slot: int(o.slot, 0, SLOT_MAX, `${w}.slot`), button, hotbar };
    }
    case 'put': return { op: 'put', item: itemName(o.item, ctx, `${w}.item`), slot: int(o.slot, 0, SLOT_MAX, `${w}.slot`), count: opt('count', 'all' as Count, (x) => count(x, `${w}.count`)) };
    case 'button': {
      const id = opt('id', null as number | null, (x) => int(x, 0, 63, `${w}.id`));
      // a loom pattern by name ("stripe_center"); the model can't know the menu's order
      const pattern = opt('pattern', null as string | null, (x) => { const n = str(x, 48, `${w}.pattern`).trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_'); if (!LOOM_PATTERNS.includes(n)) bad(`${w}.pattern: not a loom pattern (${LOOM_PATTERNS.join(' ')})`); return n; });
      const item = pattern ? null : opt('item', null as string | null, (x) => itemName(x, ctx, `${w}.item`));
      if ([id, item, pattern].filter((x) => x !== null).length !== 1) bad(`${w}: exactly one of id, item, pattern`);
      return pattern ? { op: 'button', id: LOOM_PATTERNS.indexOf(pattern), item: null, pattern } : { op: 'button', id, item };
    }
    case 'rename': {
      const text = str(o.text, 50, `${w}.text`); // vanilla's anvil limit
      if (!PLAIN.test(text)) bad(`${w}.text: letters, digits and simple punctuation`);
      return { op: 'rename', text };
    }
    case 'trade': {
      const t = target(o.target, ctx, `${w}.target`);
      if (!('entity' in t)) bad(`${w}.target: an entity id`);
      return { op: 'trade', target: t, index: opt('index', 0, (x) => int(x, 0, 31, `${w}.index`)), count: opt('count', 1, (x) => int(x, 1, 64, `${w}.count`)) };
    }
    case 'sign': {
      const raw = typeof o.lines === 'string' ? (o.lines as string).split('\n') : o.lines;
      if (!Array.isArray(raw) || !raw.length || raw.length > 4) bad(`${w}.lines: 1 to 4 lines`);
      const lines = (raw as unknown[]).map((l, i) => { const t = str(l, 30, `${w}.lines[${i}]`); if (!PLAIN.test(t)) bad(`${w}.lines: letters, digits and simple punctuation`); return t; });
      return { op: 'sign', pos: vec(o.pos, `${w}.pos`), lines };
    }
    case 'write_book': {
      const raw = typeof o.pages === 'string' ? [o.pages] : o.pages;
      if (!Array.isArray(raw) || !raw.length || raw.length > 8) bad(`${w}.pages: 1 to 8 pages`);
      const pages = (raw as unknown[]).map((p, i) => { const t = str(p, 256, `${w}.pages[${i}]`); if (!PLAIN.test(t.replace(/\n/g, ' '))) bad(`${w}.pages: letters, digits and simple punctuation`); return t; });
      const title = opt('title', null as string | null, (x) => { const t = str(x, 32, `${w}.title`); if (!t.trim() || !PLAIN.test(t)) bad(`${w}.title: a few plain words`); return t; });
      return { op: 'write_book', pages, title };
    }
    case 'glide': return { op: 'glide', ticks: opt('ticks', 400, (x) => waitTicks(x, `${w}.ticks`)) };
    case 'beacon': return { op: 'beacon', primary: oneOf(o.primary, BEACON_POWERS, `${w}.primary`), secondary: opt('secondary', null as BeaconPower | null, (x) => oneOf(x, BEACON_POWERS, `${w}.secondary`)) };
    case 'swap_hands': return { op: 'swap_hands' };
    case 'fuel': return { op: 'fuel' };
    case 'fish': return { op: 'fish', ticks: opt('ticks', 1200, (x) => waitTicks(x, `${w}.ticks`)) };
    case 'craft': return { op: 'craft', item: itemName(o.item, ctx, `${w}.item`), count: opt('count', 1, (x) => int(x, 1, 64, `${w}.count`)) };
    case 'sleep': return { op: 'sleep', pos: vec(o.pos, `${w}.pos`) };
    case 'wake': return { op: 'wake' };
    case 'say': {
      const text = str(o.text, LIMITS.text, `${w}.text`);
      // chat, never a command (the sanitizer strips one too; refuse it here as well)
      if (/^[\s/\\／∕⁄]*[/\\／∕⁄]/.test(text)) bad(`${w}.text: chat lines can't be commands`);
      return { op: 'say', text };
    }
    case 'get': return { op: 'get', item: itemName(o.item, { ...ctx, exact: undefined }, `${w}.item`), count: int(o.count, 1, 256, `${w}.count`) };
    case 'seq': return { op: 'seq', do: nodes(o.do, ctx, st, depth + 1, `${w}.do`) };
    case 'repeat': {
      const times = opt('times', null as number | null, (x) => int(x, 1, LIMITS.repeat, `${w}.times`));
      const until = opt('until', null as Pred | null, (x) => pred(x, ctx, st, 1));
      if (times === null && until === null) bad(`${w}: needs times or until`);
      return { op: 'repeat', do: nodes(o.do, ctx, st, depth + 1, `${w}.do`), times, until };
    }
    case 'if': return { op: 'if', cond: pred(o.cond, ctx, st, 1), then: nodes(o.then, ctx, st, depth + 1, `${w}.then`), else: opt('else', [] as Node[], (x) => nodes(x, ctx, st, depth + 1, `${w}.else`)) };
    case 'wait_until': return { op: 'wait_until', cond: pred(o.cond, ctx, st, 1), ticks: waitTicks(o.ticks, `${w}.ticks`) };
    case 'wait_for': return { op: 'wait_for', event: eventSpec(o.event, ctx, `${w}.event`), ticks: waitTicks(o.ticks, `${w}.ticks`) };
    case 'fail': {
      const reason = str(o.reason, LIMITS.reason, `${w}.reason`);
      if (/[\u0000-\u001f\u007f/\\]/.test(reason)) bad(`${w}.reason: plain text only`); // a note to itself for the retry ("look for the pink axolotl from here"); said only through the chat sanitizer
      return { op: 'fail', reason };
    }
  }
}

const PRED_FIELDS: Record<Pred['test'], readonly string[]> = {
  has: ['item', 'count'], near: ['target', 'within'], block: ['pos', 'is'], health_below: ['value'], food_below: ['value'], holding: ['item'],
  night: [], in_water: [], on_ground: [], falling: [], sees: ['type', 'within'], container_open: [], contains: ['item', 'count'], not: ['of'], all: ['of'], any: ['of'],
};

function pred(v: unknown, ctx: ProgramContext, st: { nodes: number; preds: number }, depth: number): Pred {
  if (++st.preds > LIMITS.preds * 4) bad('program: too many conditions');
  if (depth > 4) bad('condition: nested too deep');
  const t = (typeof v === 'object' && v !== null ? (v as { test?: unknown }).test : undefined);
  if (typeof t !== 'string' || !Object.hasOwn(PRED_FIELDS, t)) bad(`condition: unknown test ${JSON.stringify(t ?? null).slice(0, 30)}`);
  const w = `condition ${t}`;
  const o = obj(v, w, ['test', ...PRED_FIELDS[t as Pred['test']]]);
  switch (t as Pred['test']) {
    case 'contains': return { test: 'contains', item: itemName(o.item, ctx, `${w}.item`), count: o.count === undefined || o.count === null ? 1 : int(o.count, 0, LIMITS.count, `${w}.count`) };
    case 'has': return { test: 'has', item: itemName(o.item, ctx, `${w}.item`), count: o.count === undefined || o.count === null ? 1 : int(o.count, 0, LIMITS.count, `${w}.count`) };
    case 'near': return { test: 'near', target: target(o.target, ctx, `${w}.target`), within: num(o.within, 0.5, LIMITS.distance, `${w}.within`) };
    case 'block': { const is = str(o.is, 120, `${w}.is`); if (!BLOCK_STATE.test(is)) bad(`${w}.is: a block name, optionally with states (carrots[age=7])`); return { test: 'block', pos: vec(o.pos, `${w}.pos`), is }; }
    case 'health_below':
    case 'food_below': return { test: t as 'health_below', value: num(o.value, 0, 20, `${w}.value`) };
    case 'holding': return { test: 'holding', item: itemName(o.item, ctx, `${w}.item`) };
    case 'night':
    case 'in_water':
    case 'on_ground':
    case 'falling':
    case 'container_open': return { test: t as 'night' };
    case 'sees': return { test: 'sees', type: kind(o.type, `${w}.type`), within: o.within === undefined || o.within === null ? 16 : num(o.within, 1, LIMITS.distance, `${w}.within`) };
    case 'not': return { test: 'not', of: pred(o.of, ctx, st, depth + 1) };
    case 'all':
    case 'any': {
      if (!Array.isArray(o.of) || !o.of.length || o.of.length > LIMITS.preds) bad(`${w}.of: a list of 1..${LIMITS.preds} conditions`);
      return { test: t as 'all', of: (o.of as unknown[]).map((p) => pred(p, ctx, st, depth + 1)) };
    }
  }
}

function eventSpec(v: unknown, ctx: ProgramContext, what: string): EventSpec {
  const e = (typeof v === 'object' && v !== null ? (v as { event?: unknown }).event : undefined);
  switch (e) {
    case 'chat': {
      const o = obj(v, what, ['event', 'from', 'contains']);
      return { event: 'chat', from: o.from === undefined || o.from === null ? null : player(o.from, ctx, `${what}.from`), contains: o.contains === undefined || o.contains === null ? null : str(o.contains, 40, `${what}.contains`).toLowerCase() };
    }
    case 'hurt': obj(v, what, ['event']); return { event: 'hurt' };
    case 'sees': {
      const o = obj(v, what, ['event', 'type', 'within']);
      return { event: 'sees', type: kind(o.type, `${what}.type`), within: o.within === undefined || o.within === null ? 16 : num(o.within, 1, LIMITS.distance, `${what}.within`) };
    }
    default: return bad(`${what}: event is one of chat, hurt, sees`);
  }
}

/** A short human-readable summary (logs, the `task` report). */
export function describeProgram(p: Program, label?: string): string {
  if (label) return label;
  const ops = p.body.map((n) => n.op);
  return `run ${ops.slice(0, 4).join(', ')}${ops.length > 4 ? ', ...' : ''}`;
}

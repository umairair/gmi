/**
 * The chat tool surface: the only things chat (from the keyword fallback or a model) can make the
 * agent do. Each tool maps to a skill or a deterministic answer; arguments are typed and checked
 * here against legitimate game state before anything runs. Model output is data, never code
 * (ARCHITECTURE "Intelligence architecture", foundation 6): unknown tools, unknown or extra
 * fields, out-of-world coordinates and players who aren't online are rejected.
 */

import mcData from 'minecraft-data';
import type { WorldAsk } from '../act/god.ts';
import { STYLES, type StyleName } from '../playstyle.ts';
import { Acquirer, type Registry } from '../tasks/acquire.ts';
import { PRIM_OPS, validateProgram, type Count, type Program } from '../act/program.ts';

export const ROLES = ['companion', 'bodyguard', 'independent', 'rival'] as const;
export type Role = (typeof ROLES)[number];
export const REPORTS = ['position', 'health', 'inventory', 'task'] as const;
export type ReportKind = (typeof REPORTS)[number];

export type Action =
  | { tool: 'follow'; args: { player: string } }
  | { tool: 'come'; args: { player: string } }
  | { tool: 'mine_with'; args: { player: string } }
  | { tool: 'stop'; args: Record<string, never> }
  | { tool: 'goto'; args: { x: number; y: number | null; z: number } }
  | { tool: 'eat'; args: Record<string, never> }
  | { tool: 'report'; args: { what: ReportKind } }
  | { tool: 'set_role'; args: { role: Role } }
  | { tool: 'set_mode'; args: { mode: StyleName } }
  | { tool: 'get'; args: { item: string; count: number } }
  | { tool: 'give'; args: { player: string; item: string; count: Count } }
  | { tool: 'store'; args: { item: string; count: Count; at: [number, number, number] | null } }
  | { tool: 'take'; args: { item: string; count: Count; at: [number, number, number] | null } }
  /** a model-written program, or a learned skill's (`skill`: its name) */
  | { tool: 'run'; args: { program: Program; label: string | null; skill?: string } }
  | { tool: 'mark'; args: { name: string; at: [number, number, number] | null; forget: boolean } };
/** tools a model may call: every action, and `skill` (validated into a `run` of the learned program) */
export type ToolName = Action['tool'] | 'skill';

/** A raw call from the fallback parser or a model: untrusted until `validateCall` accepts it. */
export interface ToolCall { name: string; args?: unknown }

export interface ToolContext {
  /** this agent's username */
  self: string;
  /** who sent the chat line */
  speaker: string;
  /** players online (from the server's player list), not including this agent */
  players: readonly string[];
  /** an item request's words as a plannable item name, or null (default: the game's item table, GAME_VERSION) */
  item?: (raw: string) => string | null;
  /** a learned skill's program for now (moved to `at`), or why not; absent: none learned (learn/library.ts) */
  skill?: (name: string, at: [number, number, number] | null) => { name: string; program: unknown } | string;
  /** sight (act/sight.ts): a picture of what it sees now, or turned towards `at`, as base64 PNG with a line about it; absent: no `look` tool */
  view?: (at: [number, number, number] | null) => Promise<{ png: string; note: string } | null>;
  /** inspect (act/inspect.ts): what the observation leaves out, on demand, labelled seen now, remembered or inferred; absent: no `inspect` tool */
  inspect?: (q: { at?: [number, number, number] | null; entity?: number | null; kind?: string | null }) => Record<string, unknown>;
  /** god mode (act/god.ts): one question about the whole world, from the server's world mod; absent: no `world` tool */
  world?: (q: WorldAsk) => Promise<Record<string, unknown>>;
}

export const GAME_VERSION = '1.21.11';
let defaultAcquirer: Acquirer | null = null;
export function canonicalItem(raw: string): string | null {
  defaultAcquirer ??= new Acquirer(mcData(GAME_VERSION) as unknown as Registry);
  return defaultAcquirer.canonical(raw);
}
/** an exact item id the game knows (no aliases, no ore-to-drop mapping) */
export function knownItem(name: string): boolean {
  defaultAcquirer ??= new Acquirer(mcData(GAME_VERSION) as unknown as Registry);
  return defaultAcquirer.isItem(name);
}
/** tools, armour and blocks you place one of: "make a pickaxe" means one */
const SINGLE = /(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|^crafting_table|^furnace|^chest|^shield|^bucket)$/;
const MAX_GET = 256;

/** A JSON Schema tool definition, the form every provider's tool-calling API accepts. */
export interface ModelTool { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false } }
export interface ToolDef extends ModelTool { name: ToolName }

const player = { type: 'string', description: "a player's exact username; the speaker's own name for 'me'" };
const at = { type: ['array', 'null'], items: { type: 'integer' }, description: 'block position [x, y, z]' };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

export const TOOL_DEFS: readonly ToolDef[] = [
  { name: 'follow', description: 'Keep following a player around until told otherwise.', parameters: obj({ player }, ['player']) },
  { name: 'come', description: 'Walk (or go find) a player once and stop next to them.', parameters: obj({ player }, ['player']) },
  { name: 'mine_with', description: "Mine together with a player (\"let's mine\", \"come mine with me\", \"help me mine\"): bring a pickaxe (make one if you have none), then dig your own tunnel beside theirs at their pace and take the ore it shows, never in their way; keeps going until told otherwise.", parameters: obj({ player }, ['player']) },
  { name: 'stop', description: 'Stop what you are doing and stay where you are.', parameters: obj({}) },
  {
    name: 'goto', description: 'Walk to block coordinates. When only two numbers (x and z) were given, y is null: never fill it in yourself.',
    parameters: obj({ x: { type: 'integer' }, y: { type: ['integer', 'null'] }, z: { type: 'integer' } }, ['x', 'y', 'z']),
  },
  { name: 'eat', description: 'Eat food from your inventory now.', parameters: obj({}) },
  { name: 'report', description: 'Tell the speaker your position, health, inventory or current task (answered from game state).', parameters: obj({ what: { type: 'string', enum: REPORTS } }, ['what']) },
  { name: 'set_role', description: 'Change how you play alongside the speaker: companion (the default, normal mode: hang out, keep them company), bodyguard (stays close and protects them; already includes following), independent (do your own thing), rival (compete).', parameters: obj({ role: { type: 'string', enum: ROLES } }, ['role']) },
  {
    name: 'get', description: "Gather, mine or craft items (chop wood, mine stone, make tools). item: a Minecraft item id (oak_log, cobblestone, wooden_pickaxe, stone_pickaxe, crafting_table, stick), or log / planks for any kind; 'wood' is log; a pickaxe with no material named is wooden_pickaxe. count: how many, or null if they didn't say.",
    parameters: obj({ item: { type: 'string' }, count: { type: ['integer', 'null'] } }, ['item', 'count']),
  },
  { name: 'give', description: "Hand items to a player (walk up and throw them over). count: how many, or null for all you have.", parameters: obj({ player, item: { type: 'string' }, count: { type: ['integer', 'null'] } }, ['player', 'item', 'count']) },
  { name: 'store', description: 'Put items into a chest, barrel, shulker box, hopper or dispenser you can see, or a furnace, smoker or blast furnace named by at (fuel goes under the fire, the rest on top). item: null for everything you carry. count: how many, or null for all. at: that container\'s [x,y,z] from in_sight when they mean a particular one, or null for the nearest.', parameters: obj({ item: { type: ['string', 'null'] }, count: { type: ['integer', 'null'] }, at }, ['item', 'count', 'at']) },
  { name: 'take', description: 'Take items out of a chest, barrel, shulker box, hopper or dispenser you can see, or a furnace, smoker or blast furnace named by at (fails, saying what it holds, if the item is not in it). item: null for everything in it. count: how many, or null for all. at: that container\'s [x,y,z] from in_sight when they mean a particular one, or null for the nearest.', parameters: obj({ item: { type: ['string', 'null'] }, count: { type: ['integer', 'null'] }, at }, ['item', 'count', 'at']) },
  {
    name: 'run',
    description: [
      'Do something no other tool covers, as a small program of player actions (label: a few words saying what it does).',
      'program = {body:[step...], check, maxTicks?}. check (always give one): the cond that holds once it is done (has, block, contains, near...); a program whose check held is kept as a skill for next time. Steps {op,...}: wait{ticks} look{at} turn{yaw,pitch} keys{keys:[forward|back|left|right|jump|sneak|sprint],ticks} input{frames:[{ticks,keys?,look?(target)|turn?{yaw,pitch},attack?,use?,offhand?,until?(cond)}...]} (raw hands tick by tick, for what no other step does: each frame holds its keys and camera for its ticks or until its cond; attack clicks once at its start at what you look at; use holds the right button: a held block goes on the face you look at every 4 ticks, any other item is drawn, raised or eaten and let go at the next frame without use. A critical hit: {ticks:1,keys:[forward,sprint,jump],look:T}, {ticks:12,keys:[forward],until:{test:falling}} (sprinting hits never crit), {ticks:1,look:T,attack:true}; a bow: full draw is 20 ticks, and stand still a few ticks before letting go (arrows carry your own motion); looking at a target while holding a bow, crossbow, trident, snowball, egg, ender pearl or splash potion aims over it for the drop, so look at the target itself; a splash potion carries about 6 blocks and hits everything within 4 of where it breaks, you too, so throw it from about 6 blocks off (approach{distance:6}); a thrown pearl lands where it first hits, so to get onto something look at the air just above its top; sneak-bridging: back to the gap, turn{pitch:85} so you look at the edge under you, then keys [back,sneak] with use and a block in hand) goto{pos,range(0.5 to stand on that spot)} (walks, jumps, opens doors and climbs ladders on the way: to get up somewhere, goto the spot on top; in a boat: rows there; in a minecart: pushes it along the track there) approach{target,distance} hotbar{slot} equip{item,to:hand|off-hand|head|torso|legs|feet} attack{target} (one swing) kill{target} (fight it until dead) use{ticks,offhand} use_on{pos} interact{target,item?(held for it)} (a chest minecart or chest boat: opens it for deposit/withdraw) collect{item?,within} (pick up dropped items in sight) mount{target} dismount mine{pos} (a cell that is already open just passes; water or lava there fails) place{item,pos} (from where you stand: at most 1 block above your head; seeds and saplings: pos is the cell they grow in, above the soil) pillar{item,height} (jump and place under yourself height times: how you get up to build or reach higher) enclose{item?} (wall yourself in where you stand: blocks beside your feet and head and one over your head, only where open; item null: your most plentiful building block; a night shelter in one step, mine a wall block to get out) drop{item,count} open{pos} close{pos?} (a door, gate or trapdoor at pos, else the open container) deposit{item,count} withdraw{item,count} (item null: everything) craft{item,count} sleep{pos} wake say{text} get{item,count} trade{target:{entity},index,count} (villager offer index) sign{pos,lines:[...]} write_book{pages:[...],title?} swap_hands fish{ticks} glide{ticks} (elytra: steps off the edge you face, glides where you look);',
      'windows: open{pos} also opens anvil, enchanting_table, brewing_stand, smithing_table, grindstone, stonecutter, loom, cartography_table, lectern, crafter, beacon; then put{item,slot,count} (into a slot), click{slot,button:left|right|shift|drop|swap,hotbar?} (shift on the output takes it), button{id} (enchanting offer 0-2, lectern 1 back 2 next 3 take) or button{item} (the stonecutter result: pick it before taking the output) or button{pattern} (loom: stripe_center is a vertical stripe down the middle, stripe_middle horizontal; also stripe_left/right/top/bottom, cross, straight_cross, border, circle, rhombus, half_vertical, half_horizontal, gradient, small_stripes, triangle_top/bottom, diagonal_left/right, square_top_left...), rename{text} (anvil), beacon{primary,secondary?} (after put the payment in slot 0). Slots: anvil, grindstone 0,1 in 2 out; enchanting 0 item 1 lapis; brewing 0-2 bottles 3 ingredient 4 blaze_powder; smithing 0 template 1 item 2 material 3 out; stonecutter 0 in 1 out; loom 0 banner 1 dye 3 out; furnace 0 in 1 fuel 2 out; fuel (an open furnace, smoker or blast furnace: puts in enough of the fuel you carry for what is in it). Cooking and smelting end with the result in your inventory: open, put the input, fuel, wait_until{contains the result, count} (furnace 10 s an item, smoker and blast furnace 5 s), withdraw it. A campfire takes one food per interact{item} (4 at most) and drops it cooked after 30 s: wait, then collect. With nothing open click/put act on your inventory: 9-35 main, 36-44 hotbar, 5-8 armour.',
      'control: seq{do:[...]} repeat{do,times|until} if{cond,then,else} wait_until{cond,ticks} wait_for{event:{event:chat|hurt|sees,...},ticks} fail{reason} (ends it as failed; you get one retry with a fresh view: also how to look again once you got somewhere, when what the request needs is not in sight yet).',
      'target = {pos:[x,y,z]} | {entity:id} | {player:name}; positions and entity ids come from what you see in the game state; 20 ticks = 1 s; count may be "all".',
      'cond = {test:has,item,count} | {test:near,target,within} | {test:block,pos,is} (is may name states: carrots[age=7] is ripe; bone meal grows a crop only a few stages, so repeat it until that) | health_below{value} | food_below{value} | holding{item} | night | in_water | on_ground | falling | sees{type,within} | container_open | {test:contains,item,count} (the open container holds) | not{of} | all{of:[...]} | any{of:[...]}.',
    ].join(' '),
    parameters: obj({ program: { type: 'object' }, label: { type: ['string', 'null'] } }, ['program', 'label']),
  },
  {
    name: 'skill',
    description: 'Do something again with one of your known_skills (a program of yours that worked before) instead of writing it out as a run program. name: the skill\'s name. at: where it should happen now, as the new [x,y,z] of the skill\'s at position (the whole skill moves with it), or null for the same place.',
    parameters: obj({ name: { type: 'string' }, at }, ['name', 'at']),
  },
  { name: 'mark', description: 'Remember a place by the name the speaker gives it ("this is my base", "call this spot the mine", "remember 100 64 -20 as the farm"), kept across restarts; forget: true forgets one ("forget the mine"). name: a few words, without "my" or "the" ("base", "mine"); who named it is kept. at: [x,y,z] when they gave one, else null: where the speaker stands (where you stand when you cannot see them).', parameters: obj({ name: { type: 'string' }, at, forget: { type: ['boolean', 'null'] } }, ['name', 'at', 'forget']) },
  { name: 'set_mode', description: 'Change your play style, i.e. how skilled and fast your hands are (not your role): human (the default: plays like a normal person), expert (plays like a very strong player: tryhard, pro, sweaty), unrestrained (full machine precision and speed, no holding back).', parameters: obj({ mode: { type: 'string', enum: STYLES } }, ['mode']) },
];

/**
 * What a model is offered: one `act` tool whose `steps` list holds every action of the line, in
 * order. With one tool per action, models made the first call and waited for a result that never
 * comes, dropping later steps ("go there then come back"; S2 live eval 2026-11-27). Built from
 * TOOL_DEFS, so the per-tool definitions stay the one source; each step is expanded back into a
 * plain call (`expandPlanCalls`) and validated exactly like any other. Only `tool` is required per
 * step: writing every unused field as null was most of an answer's output tokens (latency, cost).
 */
const STEP_FIELDS: Record<string, unknown> = {};
for (const d of TOOL_DEFS) {
  for (const [k, v] of Object.entries(d.parameters.properties)) {
    if (STEP_FIELDS[k]) continue;
    const t = v as { type: string | string[]; enum?: unknown[] };
    // nullable: enums as anyOf (strict schemas reject null inside a typed enum), others as a type list
    STEP_FIELDS[k] = t.enum ? { anyOf: [t, { type: 'null' }] } : { ...t, type: [...new Set([...[t.type].flat(), 'null'])] };
  }
}
export const PLAN_TOOL: ModelTool = {
  name: 'act',
  description: [
    'Your whole answer to a chat line. say: the one line you type in game chat, or null to stay quiet (actions announce themselves). steps: one per action the player asked for, in the order they should happen, or empty; leave out fields a step\'s tool does not use. Tools:',
    ...TOOL_DEFS.map((d) => `- ${d.name}(${Object.keys(d.parameters.properties).join(', ')}): ${d.description}`),
  ].join('\n'),
  parameters: {
    type: 'object', additionalProperties: false, required: ['say', 'steps'],
    properties: {
      say: { type: ['string', 'null'] },
      steps: {
        type: 'array',
        items: { type: 'object', additionalProperties: false, required: ['tool'], properties: { tool: { type: 'string', enum: TOOL_DEFS.map((d) => d.name) }, ...STEP_FIELDS } },
      },
    },
  },
};

/** The chat line of an `act` call: a string, null (stay quiet), or undefined when there is no `act` call (use the provider's text). */
export function planSay(calls: readonly ToolCall[]): string | null | undefined {
  const act = Array.isArray(calls) ? calls.find((c) => c?.name === PLAN_TOOL.name) : undefined;
  if (!act) return undefined;
  const say = (act.args as { say?: unknown } | undefined)?.say;
  return typeof say === 'string' ? say : null;
}

const OP_STEPS = 'steps';
/** The first complete JSON value in a string, ignoring what follows (a model's stray closing brace); undefined if none. */
export function firstJson(text: string): unknown {
  const start = text.search(/[[{]/);
  if (start < 0) return undefined;
  let depth = 0, inStr = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '[' || ch === '{') depth++;
    else if ((ch === ']' || ch === '}') && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; }
    }
  }
  return undefined;
}
/**
 * JSON with its brackets repaired: a closer that matches nothing open is dropped and what is left
 * open is closed (a stringified step list came with one `}` too many: Haiku 5.5, 2026-11-27). Still validated after.
 */
export function balancedJson(text: string): unknown {
  const start = text.search(/[[{]/);
  if (start < 0) return undefined;
  const open: string[] = [];
  let out = '', inStr = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) { out += ch; if (ch === '\\') out += text[++i] ?? ''; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '[' || ch === '{') open.push(ch === '[' ? ']' : '}');
    else if (ch === ']' || ch === '}') { if (open[open.length - 1] !== ch) continue; open.pop(); }
    out += ch;
    if (!open.length && (ch === ']' || ch === '}')) break;
  }
  try { return JSON.parse(out + open.reverse().join('')); } catch { return undefined; }
}
/** Expand `act` calls into one plain call per step (keeping only that tool's own fields); other calls pass through. */
export function expandPlanCalls(calls: readonly ToolCall[]): ToolCall[] {
  if (!Array.isArray(calls)) return calls as ToolCall[];
  return calls.flatMap((c): ToolCall[] => {
    if (c?.name !== PLAN_TOOL.name) return [c];
    let steps = (c.args as { steps?: unknown } | undefined)?.steps;
    // models sometimes send the list as a JSON string (Haiku 5.5, no-skill set 2026-11-27), now and then with a bare word for a string value ("test":has)
    if (typeof steps === 'string') { const t = steps; steps = firstJson(t) ?? balancedJson(t) ?? firstJson(t.replace(/:\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?=[,}\]])/g, (m, w: string) => (/^(true|false|null)$/.test(w) ? m : `:"${w}"`))); }
    if (!Array.isArray(steps)) return [{ name: 'act', args: c.args }]; // rejected by the validator as an unknown tool
    const out: ToolCall[] = [];
    for (const st of steps) {
      if (!st || typeof st !== 'object') { out.push({ name: '?' }); continue; }
      const { tool, ...rest } = st as Record<string, unknown>;
      const def = TOOL_DEFS.find((d) => d.name === tool);
      if (!def) {
        // a program step written as a step of its own ("equip" five times): run it as a program,
        // consecutive ones as one program; the program validator checks it like any other
        if (typeof tool === 'string' && (PRIM_OPS as readonly string[]).includes(tool)) {
          const node = { op: tool, ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== null)) };
          const prev = out.at(-1), body = (prev?.args as { program?: { body?: unknown[] }; label?: unknown } | undefined);
          if (prev?.name === 'run' && body?.label === OP_STEPS) body.program!.body!.push(node);
          else out.push({ name: 'run', args: { program: { body: [node] }, label: OP_STEPS } });
          continue;
        }
        out.push({ name: String(tool) });
        continue;
      }
      const args: Record<string, unknown> = {};
      for (const k of Object.keys(def.parameters.properties)) if (k in rest && (rest[k] !== null || k === 'y')) args[k] = rest[k];
      out.push({ name: def.name, args });
    }
    return out;
  });
}

/** Most actions one chat line may turn into; more is a mistake or a flood. */
export const MAX_ACTIONS = 5;
/** Minecraft's world border limit (blocks) and build height (1.18+). */
const WORLD_LIMIT = 29_999_984, Y_MIN = -64, Y_MAX = 320;
const NAME = /^[A-Za-z0-9_]{1,16}$/;

export type Validation = { ok: true; action: Action } | { ok: false; error: string };

const fail = (error: string): Validation => ({ ok: false, error });

export function validateCall(call: ToolCall, ctx: ToolContext): Validation {
  if (!call || typeof call.name !== 'string') return fail('malformed call');
  const def = TOOL_DEFS.find((d) => d.name === call.name);
  if (!def) return fail(`unknown tool ${JSON.stringify(call.name).slice(0, 40)}`);
  const raw = call.args ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return fail('args must be an object');
  const args = raw as Record<string, unknown>;
  for (const k of Object.keys(args)) if (!Object.hasOwn(def.parameters.properties, k)) return fail(`unknown field ${JSON.stringify(k).slice(0, 40)}`);
  switch (def.name) {
    case 'follow':
    case 'come':
    case 'mine_with': {
      const p = resolvePlayer(args.player, ctx);
      return typeof p === 'string' ? { ok: true, action: { tool: def.name, args: { player: p } } } : p;
    }
    case 'stop':
    case 'eat':
      return { ok: true, action: { tool: def.name, args: {} } };
    case 'goto': {
      const x = coord(args.x, -WORLD_LIMIT, WORLD_LIMIT), z = coord(args.z, -WORLD_LIMIT, WORLD_LIMIT);
      const y = args.y === null || args.y === undefined ? null : coord(args.y, Y_MIN, Y_MAX);
      if (x === undefined || z === undefined || y === undefined) return fail('coordinates out of range');
      return { ok: true, action: { tool: 'goto', args: { x, y, z } } };
    }
    case 'report':
      return (REPORTS as readonly unknown[]).includes(args.what) ? { ok: true, action: { tool: 'report', args: { what: args.what as ReportKind } } } : fail('unknown report');
    case 'set_role':
      return (ROLES as readonly unknown[]).includes(args.role) ? { ok: true, action: { tool: 'set_role', args: { role: args.role as Role } } } : fail('unknown role');
    case 'set_mode':
      return (STYLES as readonly unknown[]).includes(args.mode) ? { ok: true, action: { tool: 'set_mode', args: { mode: args.mode as StyleName } } } : fail('unknown mode');
    case 'give':
    case 'store':
    case 'take': {
      // store/take with no item: everything ("empty that chest")
      const all = def.name !== 'give' && (args.item === null || args.item === undefined);
      if (!all && (typeof args.item !== 'string' || args.item.length > 40)) return fail('not an item');
      const item = all ? '*' : (ctx.item ?? canonicalItem)(args.item as string);
      if (!item) return fail('unknown item');
      const n: Count | undefined = args.count === null || args.count === undefined ? 'all' : coord(args.count, 1, MAX_GET * 9);
      if (n === undefined) return fail('bad count');
      if (def.name !== 'give') {
        const pos = blockPos(args.at);
        if (pos === undefined) return fail('bad container position');
        return { ok: true, action: { tool: def.name, args: { item, count: n, at: pos } } };
      }
      const p = resolvePlayer(args.player, ctx);
      return typeof p === 'string' ? { ok: true, action: { tool: 'give', args: { player: p, item, count: n } } } : p;
    }
    case 'run': {
      const v = validateProgram(args.program, { item: ctx.item ?? canonicalItem, exact: knownItem, players: [ctx.speaker, ...ctx.players] });
      if (!v.ok) return fail(`program: ${v.error}`);
      const named = typeof args.label === 'string' ? args.label : (args.program as { label?: unknown } | null)?.label;
      const label = typeof named === 'string' ? named.replace(/[^\w ,.'-]/g, '').slice(0, 60) || null : null;
      return { ok: true, action: { tool: 'run', args: { program: v.value, label } } };
    }
    case 'skill': {
      if (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 60) return fail('not a skill name');
      const at = blockPos(args.at);
      if (at === undefined) return fail('bad skill position');
      if (!ctx.skill) return fail(`no skill called ${JSON.stringify(args.name.slice(0, 40))}`);
      const r = ctx.skill(args.name, at);
      if (typeof r === 'string') return fail(r);
      // a skill is a program like any other: checked again where it is going to run now
      const v = validateProgram(r.program, { item: ctx.item ?? canonicalItem, exact: knownItem, players: [ctx.speaker, ...ctx.players] });
      if (!v.ok) return fail(`skill ${r.name}: ${v.error}`);
      return { ok: true, action: { tool: 'run', args: { program: v.value, label: r.name, skill: r.name } } };
    }
    case 'mark': {
      if (typeof args.name !== 'string' || !/\w/.test(args.name) || args.name.length > 40) return fail('not a place name');
      const pos = blockPos(args.at);
      if (pos === undefined) return fail('bad place position');
      return { ok: true, action: { tool: 'mark', args: { name: args.name.trim(), at: pos, forget: args.forget === true } } };
    }
    case 'get': {
      if (typeof args.item !== 'string' || args.item.length > 40) return fail('not an item');
      const item = (ctx.item ?? canonicalItem)(args.item);
      if (!item) return fail('unknown item');
      const n = args.count === null || args.count === undefined ? (SINGLE.test(item) ? 1 : 8) : coord(args.count, 1, MAX_GET);
      if (n === undefined) return fail('bad count');
      return { ok: true, action: { tool: 'get', args: { item, count: n } } };
    }
  }
}

/** A finite whole number in range (block coordinates), else undefined. Strings are not numbers. */
function coord(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return undefined;
  return Math.floor(v);
}

/** null/missing -> null; a whole-block [x, y, z] in the world -> it; anything else -> undefined */
function blockPos(v: unknown): [number, number, number] | null | undefined {
  if (v === null || v === undefined) return null;
  const a = Array.isArray(v) && v.length === 3 ? [coord(v[0], -WORLD_LIMIT, WORLD_LIMIT), coord(v[1], Y_MIN, Y_MAX), coord(v[2], -WORLD_LIMIT, WORLD_LIMIT)] : [];
  return a.length === 3 && a.every((x) => x !== undefined) ? a as [number, number, number] : undefined;
}

/** "me" / missing -> the speaker; otherwise an online player, matched case-insensitively. */
function resolvePlayer(v: unknown, ctx: ToolContext): string | Validation {
  if (v === undefined || v === null || v === '' || (typeof v === 'string' && /^(me|myself)$/i.test(v))) return ctx.speaker || fail('no player named');
  if (typeof v !== 'string' || !NAME.test(v)) return fail('not a player name');
  if (v.toLowerCase() === ctx.self.toLowerCase()) return fail('that is me');
  const online = [ctx.speaker, ...ctx.players].find((n) => n.toLowerCase() === v.toLowerCase());
  return online ?? fail(`${v} is not online`);
}

/** Validate a list of calls: accepted actions (consecutive duplicates merged, at most MAX_ACTIONS) and rejections. */
export function validateCalls(calls: readonly ToolCall[], ctx: ToolContext): { actions: Action[]; rejected: Array<{ call: ToolCall; error: string }> } {
  const actions: Action[] = [], rejected: Array<{ call: ToolCall; error: string }> = [];
  if (!Array.isArray(calls)) return { actions, rejected: [{ call: { name: '?' }, error: 'calls must be a list' }] };
  for (const call of calls) {
    const v = validateCall(call, ctx);
    if (!v.ok) { rejected.push({ call, error: v.error }); continue; }
    const prev = actions[actions.length - 1];
    if (prev && JSON.stringify(prev) === JSON.stringify(v.action)) continue;
    if (actions.length >= MAX_ACTIONS) { rejected.push({ call, error: 'too many actions' }); continue; }
    actions.push(v.action);
  }
  return { actions, rejected };
}

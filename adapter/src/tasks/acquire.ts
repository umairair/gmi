/**
 * Acquisition planner: how to come to hold `count` of an item from what we carry and what we can
 * see, using the game's own recipe and drop tables (minecraft-data), not per-item scripts.
 *
 * Goal regression over a virtual inventory: an item we lack is crafted (its ingredients acquired
 * first, a crafting table placed when the recipe is 3x3) or mined from a block we perceive that
 * drops it (its harvest tool acquired first; tools are kept, ingredients consumed). Among the ways
 * to get an item the cheapest wins (mining costs more the further the nearest source is). The plan
 * is recomputed from the real inventory after every unit of work, so an interrupted or partly
 * failed plan simply continues from the world as it is (ARCHITECTURE "Intelligence architecture",
 * goals as world-state predicates).
 *
 * Smelting is planned the same way: input and fuel acquired first, a furnace placed if none is
 * near. minecraft-data has no furnace recipes, so the few a survival player needs are listed here
 * (vanilla values, https://minecraft.wiki/w/Smelting and https://minecraft.wiki/w/Fuel).
 */

/** Interchangeable item groups a player asks for by kind ("some logs", "planks"). */
export const FAMILIES: Record<string, (name: string) => boolean> = {
  log: (n) => n.endsWith('_log') && !n.startsWith('stripped_'),
  planks: (n) => n.endsWith('_planks'),
};

export function countOf(inv: Readonly<Record<string, number>>, item: string): number {
  const fam = FAMILIES[item];
  if (!fam) return inv[item] ?? 0;
  let n = 0;
  for (const [k, c] of Object.entries(inv)) if (fam(k)) n += c;
  return n;
}

/** The slice of minecraft-data the planner reads (`bot.registry` or `minecraft-data(version)`). */
export interface Registry {
  itemsByName: Record<string, { id: number; name: string }>;
  items: Record<number, { id: number; name: string }>;
  blocksArray: Array<{ name: string; drops?: Array<number | { id?: number; drop?: number | { id: number } }>; harvestTools?: Record<string, boolean> }>;
  recipes: Record<number, RawRecipe[]>;
}
type Ingredient = number | { id: number } | null;
interface RawRecipe { result: { id: number; count: number }; inShape?: Ingredient[][]; ingredients?: Ingredient[] }

/** furnace recipes: [input item or family, output] */
const SMELTING: Array<[string, string]> = [
  ['raw_iron', 'iron_ingot'], ['raw_gold', 'gold_ingot'], ['raw_copper', 'copper_ingot'],
  ['cobblestone', 'stone'], ['stone', 'smooth_stone'], ['sand', 'glass'], ['clay_ball', 'brick'], ['log', 'charcoal'],
  ['beef', 'cooked_beef'], ['porkchop', 'cooked_porkchop'], ['chicken', 'cooked_chicken'], ['mutton', 'cooked_mutton'],
  ['rabbit', 'cooked_rabbit'], ['cod', 'cooked_cod'], ['salmon', 'cooked_salmon'], ['potato', 'baked_potato'], ['kelp', 'dried_kelp'],
];
/** fuels a player uses, with the items one unit smelts */
const FUELS: Array<[string, number]> = [
  ['coal', 8], ['charcoal', 8], ['planks', 1.5], ['log', 1.5], ['stick', 0.5],
  ['wooden_pickaxe', 1], ['wooden_axe', 1], ['wooden_shovel', 1], ['wooden_sword', 1], ['wooden_hoe', 1],
];
/** what we burn first from what we carry: coal, then wood we have no other use for, sticks last */
const CARRIED_FUEL_ORDER = ['coal', 'charcoal', 'wooden_axe', 'wooden_shovel', 'wooden_sword', 'wooden_hoe', 'wooden_pickaxe', 'log', 'planks', 'stick'];

export type Step =
  /** mine `count` more blocks of these kinds (all drop `item`) with a harvest tool if one is needed */
  | { kind: 'mine'; item: string; blocks: string[]; count: number; tool: string | null }
  /** craft `item` `times` times (each makes `makes`); `table`: needs a crafting table in reach */
  | { kind: 'craft'; item: string; times: number; makes: number; table: boolean }
  /** smelt `times` of `input` (an item or family) into `item`, burning these fuels (items or families) in order */
  | { kind: 'smelt'; item: string; input: string; times: number; fuel: Array<{ item: string; count: number }> }
  /** put a crafting table or furnace down next to us */
  | { kind: 'place'; block: 'crafting_table' | 'furnace' };

export interface AcquireWorld {
  /** distance to the nearest perceived block of one of these kinds, or null if we see none */
  nearest(blocks: string[]): number | null;
  /** a crafting table is in reach or close by */
  tableNear: boolean;
  /** a furnace is close by */
  furnaceNear?: boolean;
}

/** `missing`: an item that could be mined but whose source we can't see (what exploring would look for) */
export type Plan = { ok: true; steps: Step[] } | { ok: false; reason: string; missing?: string; /** every item it found no source for in sight this pass */ unseen?: string[] };

const ALIASES: Record<string, string> = {
  wood: 'log', logs: 'log', wood_log: 'log', wood_logs: 'log', plank: 'planks', wood_planks: 'planks', wooden_planks: 'planks',
  pickaxe: 'wooden_pickaxe', pick: 'wooden_pickaxe', axe: 'wooden_axe', shovel: 'wooden_shovel', sword: 'wooden_sword',
  tree: 'log', trees: 'log', stone: 'cobblestone', rock: 'cobblestone', rocks: 'cobblestone',
  cobble: 'cobblestone', iron: 'raw_iron', coal_ore: 'coal', table: 'crafting_table', workbench: 'crafting_table', sticks: 'stick',
};

/** pickaxe/axe/shovel tiers in the order a player would try them (gold is never worth it) */
const TIER = ['wooden', 'stone', 'copper', 'iron', 'diamond', 'netherite'];
const MAX_DEPTH = 12;

interface State { inv: Record<string, number>; table: boolean; furnace: boolean; steps: Step[]; cost: number }
const clone = (s: State): State => ({ inv: { ...s.inv }, table: s.table, furnace: s.furnace, steps: [...s.steps], cost: s.cost });

/** spend `n` of an item (any members of a family) from a virtual inventory */
function take(inv: Record<string, number>, item: string, n: number): void {
  const fam = FAMILIES[item];
  if (!fam) { inv[item] = (inv[item] ?? 0) - n; return; }
  for (const k of Object.keys(inv).filter(fam).sort((a, b) => inv[b]! - inv[a]!)) {
    const d = Math.min(n, Math.max(0, inv[k]!));
    inv[k]! -= d; n -= d;
    if (n <= 0) return;
  }
  if (n > 0) inv[item] = (inv[item] ?? 0) - n;
}

export class Acquirer {
  private dropsBy = new Map<string, string[]>(); // item -> block names that drop it
  private harvest = new Map<string, string[]>(); // block -> tool item names (any one will do)
  constructor(private reg: Registry) {
    for (const b of reg.blocksArray) {
      if (b.harvestTools) {
        const tools = Object.keys(b.harvestTools).map((id) => reg.items[Number(id)]?.name).filter((n): n is string => Boolean(n) && !n!.startsWith('golden_'));
        tools.sort((a, z) => tierOf(a) - tierOf(z));
        this.harvest.set(b.name, tools);
      }
      for (const d of b.drops ?? []) {
        const id = typeof d === 'number' ? d : typeof d.drop === 'number' ? d.drop : d.drop?.id ?? d.id;
        const name = id === undefined ? undefined : reg.items[id]?.name;
        if (!name) continue;
        const l = this.dropsBy.get(name) ?? [];
        if (!l.includes(b.name)) l.push(b.name);
        this.dropsBy.set(name, l);
      }
    }
  }

  /** Item names a request may name: real items plus the families. */
  /** an exact item id (no families) */
  isItem(item: string): boolean { return Boolean(this.reg.itemsByName[item]); }
  isKnown(item: string): boolean { return Boolean(FAMILIES[item] || this.reg.itemsByName[item]); }

  /**
   * What a request's item words mean, as an item we can plan for, or null: ids with or without
   * `minecraft:`, spaces, plurals, a few player words ("wood", "cobble"), and an ore for what
   * mining it gives (no silk touch: "iron ore" -> raw_iron).
   */
  canonical(raw: string): string | null {
    let n = raw.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_');
    n = ALIASES[n] ?? n;
    if (!this.isKnown(n) && n.endsWith('s') && this.isKnown(n.slice(0, -1))) n = n.slice(0, -1);
    if (!this.isKnown(n) && this.isKnown(ALIASES[n] ?? '')) n = ALIASES[n]!;
    if (!this.isKnown(n)) return null;
    const ore = this.reg.blocksArray.find((b) => b.name === n && /_ore$/.test(n));
    if (ore) {
      const drop = [...this.dropsBy.entries()].find(([item, blocks]) => item !== n && blocks.includes(n))?.[0];
      if (drop) return drop;
    }
    return n;
  }

  /** Blocks that drop `item` (or any member of a family). */
  sources(item: string): string[] {
    const fam = FAMILIES[item];
    if (!fam) return this.dropsBy.get(item) ?? [];
    return [...this.dropsBy.entries()].filter(([k]) => fam(k)).flatMap(([, v]) => v);
  }

  /** Tools that can harvest a block (empty: none needed). */
  toolsFor(block: string): string[] { return this.harvest.get(block) ?? []; }

  plan(item: string, count: number, inv: Readonly<Record<string, number>>, world: AcquireWorld): Plan {
    this.world = world;
    this.noSource.clear();
    this.lastFail = 'no_source';
    this.unseen = [];
    const r = this.acquire({ inv: { ...inv }, table: world.tableNear, furnace: Boolean(world.furnaceNear), steps: [], cost: 0 }, item, count, 0, new Set());
    if (!r) {
      // what to look for: an ore first (digging finds those), else whatever we saw no source for first
      const missing = this.unseen.find((m) => this.sources(m).some((b) => b.endsWith('_ore'))) ?? this.unseen[0];
      return { ok: false, reason: this.lastFail, ...(missing ? { missing, unseen: [...this.unseen] } : {}) };
    }
    return { ok: true, steps: batchSteps(r.steps) };
  }

  private world: AcquireWorld = { nearest: () => null, tableNear: false };
  /** items with no recipe and no perceived source this pass (pruning) */
  private noSource = new Set<string>();
  private lastFail = 'no_source';
  /** items with mining sources none of which we can see, in the order we hit them */
  private unseen: string[] = [];

  private acquire(s: State, item: string, n: number, depth: number, stack: Set<string>): State | null {
    if (countOf(s.inv, item) >= n) return s;
    if (depth > MAX_DEPTH || stack.has(item) || this.noSource.has(item)) return null;
    const members = FAMILIES[item] ? Object.keys(this.reg.itemsByName).filter(FAMILIES[item]!) : [item];
    const deficit = n - countOf(s.inv, item);
    const next = new Set(stack).add(item);
    let best: State | null = null;
    const consider = (r: State | null) => { if (r && (!best || r.cost < best.cost)) best = r; };
    for (const m of members) {
      const id = this.reg.itemsByName[m]?.id;
      if (id === undefined) continue;
      for (const rec of this.reg.recipes[id] ?? []) consider(this.viaRecipe(s, m, rec, deficit, depth, next));
      for (const [input, out] of SMELTING) if (out === m) consider(this.viaSmelting(s, m, input, deficit, depth, next));
      consider(this.viaMining(s, m, deficit, depth, next));
    }
    const hasRecipe = Boolean(this.reg.recipes[this.reg.itemsByName[item]?.id ?? -1]?.length) || SMELTING.some(([, out]) => out === item);
    if (!best && !FAMILIES[item] && depth > 0 && !hasRecipe) this.noSource.add(item);
    return best;
  }

  private viaRecipe(s0: State, item: string, rec: RawRecipe, deficit: number, depth: number, stack: Set<string>): State | null {
    const need = ingredientCounts(rec, this.reg);
    if (!need) return null;
    const makes = rec.result.count || 1;
    const times = Math.ceil(deficit / makes);
    let s = clone(s0);
    const table = needsTable(rec);
    if (table && !s.table) {
      const t = this.station(s, 'crafting_table', depth, stack);
      if (!t) return null;
      s = t;
    }
    for (const [ing, per] of need) {
      const r = this.acquire(s, ing, per * times, depth + 1, stack);
      if (!r) return null;
      s = clone(r);
      take(s.inv, ing, per * times); // consumed now, so a later ingredient can't spend it
    }
    s.inv[item] = (s.inv[item] ?? 0) + makes * times;
    s.steps.push({ kind: 'craft', item, times, makes, table });
    s.cost += 0.5;
    return s;
  }

  /** get a crafting table or furnace and put it down (it stays where it is for later steps) */
  private station(s0: State, block: 'crafting_table' | 'furnace', depth: number, stack: Set<string>): State | null {
    const t = this.acquire(s0, block, 1, depth + 1, stack);
    if (!t) return null;
    const s = clone(t);
    take(s.inv, block, 1);
    if (block === 'furnace') s.furnace = true; else s.table = true;
    s.steps.push({ kind: 'place', block });
    s.cost += 1;
    return s;
  }

  private viaSmelting(s0: State, item: string, input: string, deficit: number, depth: number, stack: Set<string>): State | null {
    if (stack.has(input)) return null;
    let s = s0;
    if (!s.furnace) { const f = this.station(s, 'furnace', depth, stack); if (!f) return null; s = f; }
    const withInput = this.acquire(s, input, deficit, depth + 1, stack);
    if (!withInput) return null;
    s = clone(withInput);
    take(s.inv, input, deficit);
    // fuel: burn what we carry first (a mix is fine: the furnace takes one after another), then
    // the cheapest one to get for the rest; never the input or the output itself
    const usable = (f: string) => f !== input && f !== item && !stack.has(f);
    const fuel: Array<{ item: string; count: number }> = [];
    let left = deficit;
    for (const f of CARRIED_FUEL_ORDER) {
      if (left <= 0 || !usable(f)) continue;
      const per = FUELS.find(([x]) => x === f)![1];
      const n = Math.min(countOf(s.inv, f), Math.ceil(left / per));
      if (n <= 0) continue;
      take(s.inv, f, n);
      fuel.push({ item: f, count: n });
      left -= n * per;
    }
    if (left > 0) {
      let best: { st: State; fuel: string; n: number } | null = null;
      for (const [f, per] of FUELS) {
        if (!usable(f)) continue;
        const n = Math.ceil(left / per);
        const r = this.acquire(s, f, n, depth + 1, new Set(stack).add(input));
        if (r && (!best || r.cost < best.st.cost)) best = { st: r, fuel: f, n };
      }
      if (!best) return null;
      s = clone(best.st);
      take(s.inv, best.fuel, best.n);
      fuel.push({ item: best.fuel, count: best.n });
    }
    s.inv[item] = (s.inv[item] ?? 0) + deficit;
    s.steps.push({ kind: 'smelt', item, input, times: deficit, fuel });
    s.cost += 0.5 + 0.6 * deficit; // ten seconds an item
    return s;
  }

  private viaMining(s0: State, item: string, deficit: number, depth: number, stack: Set<string>): State | null {
    let best: State | null = null;
    // the blocks that drop it, grouped by the tool they need, nearest group first
    const byTools = new Map<string, string[]>();
    for (const b of this.dropsBy.get(item) ?? []) {
      const key = this.toolsFor(b).join(',');
      byTools.set(key, [...(byTools.get(key) ?? []), b]);
    }
    for (const [key, blocks] of byTools) {
      const d = this.world.nearest(blocks);
      if (d === null) { if (!this.unseen.includes(item)) this.unseen.push(item); continue; }
      let s = s0, tool: string | null = null;
      const tools = key ? key.split(',') : [];
      if (tools.length) {
        tool = tools.find((t) => (s.inv[t] ?? 0) > 0) ?? null;
        if (!tool) {
          // cheapest tier first; the first that we can get is the one a player would make
          for (const t of tools) {
            const r = this.acquire(s, t, 1, depth + 1, stack);
            if (r) { s = r; tool = t; break; }
          }
          if (!tool) { this.lastFail = `no_tool_for_${blocks[0]}`; continue; }
        }
      }
      const r = clone(s);
      r.inv[item] = (r.inv[item] ?? 0) + deficit;
      r.steps.push({ kind: 'mine', item, blocks, count: deficit, tool });
      r.cost += deficit * (1 + d / 16);
      if (!best || r.cost < best.cost) best = r;
    }
    return best;
  }
}

function tierOf(tool: string): number {
  const i = TIER.indexOf(tool.split('_')[0]!);
  return i < 0 ? TIER.length : i;
}

function ingredientCounts(rec: RawRecipe, reg: Registry): Map<string, number> | null {
  const list = rec.inShape ? rec.inShape.flat() : rec.ingredients ?? [];
  const out = new Map<string, number>();
  for (const ing of list) {
    if (ing === null || ing === undefined) continue;
    const id = typeof ing === 'number' ? ing : ing.id;
    if (id < 0) continue;
    const name = reg.items[id]?.name;
    if (!name) return null;
    out.set(name, (out.get(name) ?? 0) + 1);
  }
  return out.size ? out : null;
}

export function needsTable(rec: { inShape?: unknown[][]; ingredients?: unknown[] }): boolean {
  if (rec.inShape) return rec.inShape.length > 2 || rec.inShape.some((row) => row.length > 2);
  return (rec.ingredients?.length ?? 0) > 4;
}

/**
 * A player gathers what the whole plan needs in one go, and crafts all the planks at once: the
 * first step takes every later step of the same kind and item (the executor crafts only as many
 * as the inventory allows, then replans).
 */
function batchSteps(steps: Step[]): Step[] {
  const first = steps[0];
  if (!first || first.kind === 'place' || first.kind === 'smelt') return steps;
  const same = (st: Step) => st.kind === first.kind && st.item === first.item;
  const total = steps.reduce((n, st) => n + (!same(st) ? 0 : st.kind === 'mine' ? st.count : st.kind === 'craft' ? st.times : 0), 0);
  const head: Step = first.kind === 'mine' ? { ...first, count: total } : { ...first, times: total };
  return [head, ...steps.slice(1).filter((st) => !same(st))];
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import mcData from 'minecraft-data';
import { Acquirer, countOf, type AcquireWorld, type Registry } from './acquire.ts';

const reg = mcData('1.21.11') as unknown as Registry;
const acq = new Acquirer(reg);
const sees = (dist: Record<string, number>, tableNear = false, furnaceNear = false): AcquireWorld => ({
  nearest: (blocks) => { const d = blocks.map((b) => dist[b]).filter((x): x is number => x !== undefined); return d.length ? Math.min(...d) : null; },
  tableNear, furnaceNear,
});
const kindsOf = (steps: Parameters<typeof JSON.stringify>[0][]) => steps.map((s: any) => s.kind === 'craft' ? `craft:${s.item}` : s.kind === 'mine' ? `mine:${s.item}x${s.count}` : s.kind === 'smelt' ? `smelt:${s.item}x${s.times}:${s.fuel.map((f: any) => `${f.item}x${f.count}`).join('+')}` : `place:${s.block}`);

test('wooden pickaxe from nothing next to oak trees: logs first (all of them), then planks, table, sticks, pickaxe', () => {
  const t0 = performance.now();
  const p = acq.plan('wooden_pickaxe', 1, {}, sees({ oak_log: 5 }));
  const ms = performance.now() - t0;
  assert.ok(p.ok, JSON.stringify(p));
  const kinds = kindsOf(p.steps);
  assert.equal(kinds[0], 'mine:oak_logx3'); // 9 planks = 3 logs, gathered in one go
  assert.ok(kinds.indexOf('place:crafting_table') < kinds.indexOf('craft:wooden_pickaxe'));
  assert.ok(kinds.indexOf('craft:stick') < kinds.indexOf('craft:wooden_pickaxe'));
  assert.equal(kinds.at(-1), 'craft:wooden_pickaxe');
  assert.ok(ms < 200, `planning took ${ms.toFixed(0)} ms`);
});

test('uses what it carries and the nearest wood; a table already in reach is not rebuilt', () => {
  const p = acq.plan('wooden_pickaxe', 1, { birch_planks: 3, stick: 2 }, sees({ oak_log: 5 }, true));
  assert.ok(p.ok);
  assert.deepEqual(p.steps, [{ kind: 'craft', item: 'wooden_pickaxe', times: 1, makes: 1, table: true }]);
  const q = acq.plan('planks', 8, {}, sees({ oak_log: 20, birch_log: 4 }));
  assert.ok(q.ok);
  assert.equal(q.steps[0]!.kind === 'mine' && q.steps[0]!.blocks.includes('birch_log'), true);
});

test('stone needs a pickaxe: cobblestone plan makes a wooden one first; no visible source means no plan', () => {
  const p = acq.plan('cobblestone', 3, {}, sees({ oak_log: 4, stone: 6 }));
  assert.ok(p.ok);
  const mineStone = p.steps.find((s) => s.kind === 'mine' && s.item === 'cobblestone');
  assert.equal(mineStone && mineStone.kind === 'mine' && mineStone.tool, 'wooden_pickaxe');
  assert.ok(p.steps.findIndex((s) => s.kind === 'craft' && s.item === 'wooden_pickaxe') < p.steps.indexOf(mineStone!));
  const none = acq.plan('cobblestone', 3, {}, sees({ oak_log: 4 }));
  assert.equal(none.ok, false);
});

test('families: "log" counts any log; already holding enough is an empty plan', () => {
  assert.equal(countOf({ oak_log: 2, birch_log: 3, stripped_oak_log: 4 }, 'log'), 5);
  const p = acq.plan('log', 5, { oak_log: 2, birch_log: 3 }, sees({}));
  assert.deepEqual(p, { ok: true, steps: [] });
  assert.equal(acq.isKnown('log') && acq.isKnown('cobblestone') && !acq.isKnown('rm -rf'), true);
});

test('iron pickaxe with a stone pickaxe and iron in sight: furnace from cobblestone, 3 ore, smelted with planks', () => {
  const t0 = performance.now();
  const p = acq.plan('iron_pickaxe', 1, { stone_pickaxe: 1, oak_planks: 4 }, sees({ oak_log: 6, stone: 4, iron_ore: 8 }, true));
  const ms = performance.now() - t0;
  assert.ok(p.ok, JSON.stringify(p));
  const kinds = kindsOf(p.steps);
  assert.equal(kinds.join(' '), 'mine:cobblestonex8 craft:furnace place:furnace mine:raw_ironx3 smelt:iron_ingotx3:planksx2 craft:stick craft:iron_pickaxe');
  const smelt = kinds.findIndex((k) => k.startsWith('smelt:iron_ingotx3'));
  assert.ok(kinds.indexOf('place:furnace') < smelt && smelt < kinds.indexOf('craft:iron_pickaxe'), kinds.join(' '));
  assert.match(kinds[smelt]!, /:planksx2$/); // 3 items at 1.5 a plank
  assert.ok(ms < 300, `planning took ${ms.toFixed(0)} ms`);
  // coal carried is the cheaper fuel; a furnace already near isn't rebuilt
  const q = acq.plan('iron_ingot', 3, { raw_iron: 3, coal: 1 }, sees({}, true, true));
  assert.ok(q.ok);
  assert.deepEqual(q.steps, [{ kind: 'smelt', item: 'iron_ingot', input: 'raw_iron', times: 3, fuel: [{ item: 'coal', count: 1 }] }]);
  // no single fuel is enough: the spare wooden pickaxe, then the plank, then sticks
  const r = acq.plan('iron_ingot', 3, { raw_iron: 3, stick: 4, oak_planks: 1, wooden_pickaxe: 1, stone_pickaxe: 1 }, sees({}, true, true));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(kindsOf(r.steps), ['smelt:iron_ingotx3:wooden_pickaxex1+planksx1+stickx1']);
});

test('no iron in sight: no plan, and the planner says raw iron is what to look for', () => {
  const p = acq.plan('iron_pickaxe', 1, { stone_pickaxe: 1 }, sees({ oak_log: 6, stone: 4 }, true));
  assert.equal(p.ok, false);
  assert.equal(!p.ok && p.missing, 'raw_iron');
});

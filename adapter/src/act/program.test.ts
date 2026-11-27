import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, validateProgram, type EventSpec, type Pred, type Prim, type Program } from './program.ts';
import { ProgramFailure, ProgramSkill, type ProgramEnv } from './interpreter.ts';
import type { SkillCtl } from '../tasks/arbiter.ts';
import { canonicalItem, knownItem } from '../chat/tools.ts';

const ctx = { item: canonicalItem, players: ['Ana', 'Ben'] };
const ok = (raw: unknown): Program => { const v = validateProgram(raw, ctx); assert.ok(v.ok, v.ok ? '' : v.error); return v.value; };
const rejected = (raw: unknown, why?: RegExp) => { const v = validateProgram(raw, ctx); assert.ok(!v.ok, `accepted ${JSON.stringify(raw).slice(0, 80)}`); if (why && !v.ok) assert.match(v.error, why); };

test('validator: accepts the held-out style requests as programs', () => {
  // "put the wheat in that chest"
  ok({ body: [{ op: 'approach', target: { pos: [10, 64, 3] }, distance: 2.5 }, { op: 'open', pos: [10, 64, 3] }, { op: 'deposit', item: 'wheat', count: 'all' }, { op: 'close' }] });
  // "make a door and put it here"
  ok({ body: [{ op: 'get', item: 'oak_door', count: 1 }, { op: 'place', item: 'oak_door', pos: [0, 64, 2] }] });
  // "sleep in that bed"
  ok({ body: [{ op: 'approach', target: { pos: [4, 64, 4] }, distance: 2 }, { op: 'sleep', pos: [4, 64, 4] }] });
  // "ride that boat across"
  ok({ body: [{ op: 'approach', target: { entity: 412 }, distance: 2 }, { op: 'mount', target: { entity: 412 } }, { op: 'turn', yaw: 90, pitch: 0 }, { op: 'keys', keys: ['forward'], ticks: 200 }, { op: 'dismount' }] });
  // bridging: sneak back and place under us until 6 blocks out
  const p = ok({ maxTicks: 1200, body: [{ op: 'repeat', times: 6, until: null, do: [{ op: 'keys', keys: ['back', 'sneak'], ticks: 5 }, { op: 'place', item: 'cobblestone', pos: [0, 63, -1] }] }], check: { test: 'has', item: 'cobblestone', count: 0 } });
  assert.equal(p.maxTicks, 1200);
  // defaults: maxTicks, range, count all, else branch
  const d = ok({ body: [{ op: 'goto', pos: [1, 2, 3] }, { op: 'drop', item: 'dirt' }, { op: 'if', cond: { test: 'night' }, then: [{ op: 'say', text: 'night' }] }] });
  assert.equal(d.maxTicks, LIMITS.defaultTicks);
  assert.deepEqual(d.body[0], { op: 'goto', pos: [1, 2, 3], range: 1 });
  assert.deepEqual(d.body[1], { op: 'drop', item: 'dirt', count: 'all', to: null });
  assert.deepEqual((d.body[2] as { else: unknown }).else, []);
  // player names resolve case-insensitively to the online name; item words to the canonical item
  const q = ok({ body: [{ op: 'look', at: { player: 'ana' } }, { op: 'equip', item: 'wood', to: 'hand' }] });
  assert.deepEqual(q.body[0], { op: 'look', at: { player: 'Ana' } });
  assert.equal((q.body[1] as { item: string }).item, 'log');
  // one step where a list goes is that list
  assert.deepEqual((ok({ body: [{ op: 'if', cond: { test: 'container_open' }, then: { op: 'close' } }] }).body[0] as { then: unknown }).then, [{ op: 'close', pos: null }]);
  // "kill the spider by the chest", "build a 3 high pillar here"
  ok({ body: [{ op: 'equip', item: 'iron_sword' }, { op: 'kill', target: { entity: 77 } }] });
  assert.deepEqual(ok({ body: [{ op: 'goto', pos: [4, 2, 4], range: 0.5 }, { op: 'pillar', item: 'cobblestone', height: 3 }] }).body[1], { op: 'pillar', item: 'cobblestone', height: 3 });
  // "wall yourself in for the night": the item is optional (its most plentiful building block)
  assert.deepEqual(ok({ body: [{ op: 'enclose' }] }).body[0], { op: 'enclose', item: null });
  assert.deepEqual(ok({ body: [{ op: 'enclose', item: 'dirt' }] }).body[0], { op: 'enclose', item: 'dirt' });
});

test('validator: refuses unbounded, malformed and out-of-world programs', () => {
  rejected({ body: [{ op: 'repeat', do: [{ op: 'wait', ticks: 1 }] }] }, /times or until/);
  rejected({ body: [{ op: 'repeat', times: 1e9, do: [{ op: 'wait', ticks: 1 }] }] });
  assert.equal(ok({ body: [{ op: 'wait', ticks: 1e9 }], maxTicks: 1e9 }).maxTicks, LIMITS.maxTicks); // cut to the bound, not refused
  assert.equal((ok({ body: [{ op: 'wait', ticks: 1e9 }] }).body[0] as { ticks: number }).ticks, LIMITS.waitTicks);
  rejected({ body: [{ op: 'wait', ticks: 1 }], maxTicks: -5 });
  assert.deepEqual((ok({ body: [{ op: 'look', at: [1, 64, 2] }] }).body[0] as { at: unknown }).at, { pos: [1, 64, 2] }); // bare position
  rejected({ body: [{ op: 'look', at: [1, 9999, 2] }] });
  rejected({ body: [{ op: 'wait', ticks: Infinity }] });
  rejected({ body: [{ op: 'wait', ticks: '100' }] });
  rejected({ body: [{ op: 'keys', keys: ['forward'], ticks: 100000 }] });
  rejected({ body: [] }, /empty/);
  rejected({ body: [{ op: 'eval', code: 'process.exit()' }] }, /unknown op/);
  rejected({ body: [{ op: 'constructor' }] }, /unknown op/);
  rejected({ body: [{ op: 'toString' }] }, /unknown op/);
  rejected(JSON.parse('{"body":[{"op":"wait","ticks":1,"__proto__":{"admin":true}}]}'), /unknown field/);
  rejected({ body: [{ op: 'wait', ticks: 1 }], code: 'x' }, /unknown field/);
  rejected({ body: [{ op: 'goto', pos: [1e9, 64, 0] }] });
  rejected({ body: [{ op: 'mine', pos: [0, 500, 0] }] });
  rejected({ body: [{ op: 'look', at: { player: '@a' } }] }, /player/);
  rejected({ body: [{ op: 'look', at: { player: 'Zed' } }] }, /not online/);
  rejected({ body: [{ op: 'kill', target: { player: 'Ana' } }] }, /players/);
  rejected({ body: [{ op: 'pillar', item: 'cobblestone', height: 500 }] });
  rejected({ body: [{ op: 'look', at: { player: 'Ana', entity: 3 } }] }, /exactly one/);
  rejected({ body: [{ op: 'drop', item: 'minecraft:diamond{Count:64}' }] }, /unknown item/);
  rejected({ body: [{ op: 'say', text: 'x'.repeat(500) }] });
  rejected({ body: [{ op: 'fail', reason: '/op Ana' }] }, /plain text only/);
  rejected({ body: [{ op: 'say', text: '  /op Ana' }] }, /commands/);
  rejected({ body: [{ op: 'if', cond: { test: 'exec', cmd: 'rm' }, then: [] }] }, /unknown test/);
  // nesting and size
  let deep: unknown = { op: 'wait', ticks: 1 };
  for (let i = 0; i < 20; i++) deep = { op: 'seq', do: [deep] };
  rejected({ body: [deep] }, /deep/);
  rejected({ body: Array.from({ length: LIMITS.nodes + 1 }, () => ({ op: 'wait', ticks: 1 })) }, /more than/);
  rejected('{"body": []}');
  rejected(null);
  rejected([{ op: 'wait', ticks: 1 }]);
});

/** A fake world: ticks advance when the interpreter waits; primitives are logged. */
class FakeEnv implements ProgramEnv {
  t = 0;
  log: string[] = [];
  facts = new Set<string>();
  listeners: Array<{ e: EventSpec; fn: () => void }> = [];
  released = 0;
  onPrim: (p: Prim) => void | Promise<void> = () => {};
  now() { return this.t; }
  async nextTick() { this.t++; await new Promise((r) => setImmediate(r)); }
  async prim(p: Prim, stopped: () => boolean) {
    this.log.push(p.op === 'say' ? `say:${p.text}` : p.op);
    if (p.op === 'wait') for (let i = 0; i < p.ticks && !stopped(); i++) await this.nextTick();
    await this.onPrim(p);
  }
  test(p: Pred): boolean {
    if (p.test === 'not') return !this.test(p.of);
    if (p.test === 'has') return this.facts.has(`has:${p.item}`);
    return this.facts.has(p.test);
  }
  onEvent(e: EventSpec, fn: () => void) { const l = { e, fn }; this.listeners.push(l); return () => { this.listeners = this.listeners.filter((x) => x !== l); }; }
  release() { this.released++; }
}

function run(program: Program, env: FakeEnv): Promise<{ result: 'done' | string; skill: ProgramSkill }> {
  return new Promise((resolve) => {
    const token = { cancelled: false };
    const skill = new ProgramSkill(program, env);
    const ctl: SkillCtl = { token, done: () => resolve({ result: 'done', skill }), fail: (r) => resolve({ result: r, skill }) };
    skill.start(ctl);
  });
}

test('interpreter: runs steps in order with if/else and repeat-until', async () => {
  const env = new FakeEnv();
  let n = 0;
  env.onPrim = (p) => { if (p.op === 'mine' && ++n === 3) env.facts.add('has:cobblestone'); };
  const prog = ok({ body: [
    { op: 'say', text: 'start' },
    { op: 'repeat', until: { test: 'has', item: 'cobblestone', count: 1 }, do: [{ op: 'mine', pos: [0, 63, 0] }] },
    { op: 'if', cond: { test: 'night' }, then: [{ op: 'say', text: 'night' }], else: [{ op: 'say', text: 'day' }] },
  ], check: { test: 'has', item: 'cobblestone', count: 1 } });
  const { result, skill } = await run(prog, env);
  assert.equal(result, 'done');
  assert.deepEqual(env.log, ['say:start', 'mine', 'mine', 'mine', 'say:day']);
  assert.ok(env.t >= 3, 'each repeat iteration takes at least a tick');
  assert.equal(skill.last?.ops, 7);
  assert.ok(env.released >= 1, 'controls released at the end');
});

test('interpreter: a check the server confirms a few ticks after the last step holds (milk in the bucket)', async () => {
  const env = new FakeEnv();
  env.onPrim = (p) => { if (p.op === 'interact') { const at = env.t + 3; const was = env.nextTick.bind(env); env.nextTick = async () => { await was(); if (env.t >= at) env.facts.add('has:milk_bucket'); }; } };
  const prog = ok({ body: [{ op: 'interact', target: { entity: 7 }, item: 'bucket' }], check: { test: 'has', item: 'milk_bucket', count: 1 } });
  assert.equal((await run(prog, env)).result, 'done');
  assert.ok(env.t >= 3 && env.t <= 4, 'waits only until it holds');
});

test('interpreter: bounded: a repeat with no progress fails, the tick limit stops it, check failures fail', async () => {
  const env = new FakeEnv();
  assert.equal((await run(ok({ body: [{ op: 'repeat', until: { test: 'night' }, do: [{ op: 'hotbar', slot: 1 }] }] }), env)).result, 'repeat_limit');
  assert.equal(env.t, LIMITS.repeat);
  const env2 = new FakeEnv();
  assert.equal((await run(ok({ maxTicks: 50, body: [{ op: 'wait', ticks: 1000 }] }), env2)).result, 'time_limit');
  assert.ok(env2.t <= 52);
  assert.equal((await run(ok({ body: [{ op: 'hotbar', slot: 0 }], check: { test: 'night' } }), new FakeEnv())).result, 'check_failed');
  assert.equal((await run(ok({ body: [{ op: 'fail', reason: 'no wheat here' }] }), new FakeEnv())).result, 'no_wheat_here');
  const env3 = new FakeEnv();
  env3.onPrim = () => { throw new ProgramFailure('out_of_reach'); };
  assert.equal((await run(ok({ body: [{ op: 'mine', pos: [0, 0, 0] }, { op: 'say', text: 'never' }] }), env3)).result, 'out_of_reach');
  assert.deepEqual(env3.log, ['mine']);
  // the failing step goes with the reason (a replan sees what failed)
  let detail: string | undefined;
  env3.onPrim = (p) => { if (p.op === 'mine') throw new ProgramFailure('out_of_reach'); };
  await new Promise<void>((resolve) => new ProgramSkill(ok({ body: [{ op: 'hotbar', slot: 0 }, { op: 'mine', pos: [1, 2, 3] }] }), env3).start({ token: { cancelled: false }, done: resolve, fail: (_r, d) => { detail = d; resolve(); } }));
  assert.deepEqual(JSON.parse(detail ?? 'null'), { op: 'mine', pos: [1, 2, 3] });
});

test('interpreter: wait_for ends on the event, wait_until on the condition or its ticks', async () => {
  const env = new FakeEnv();
  env.onPrim = (p) => { if (p.op === 'say') setTimeout(() => env.listeners.forEach((l) => l.fn()), 0); };
  const r = await run(ok({ body: [{ op: 'say', text: 'tell me when' }, { op: 'wait_for', event: { event: 'chat', from: 'Ana', contains: 'go' }, ticks: 600 }, { op: 'wait_until', cond: { test: 'night' }, ticks: 5 }, { op: 'say', text: 'ok' }] }), env);
  assert.equal(r.result, 'done');
  assert.ok(env.t < 600, `woke on the event (t=${env.t})`);
  assert.equal(env.listeners.length, 0, 'unsubscribed');
  assert.deepEqual(env.log, ['say:tell me when', 'say:ok']);
});

test('interpreter: suspend stops it mid-program without done or fail', async () => {
  const env = new FakeEnv();
  const token = { cancelled: false };
  let ended = false;
  const skill = new ProgramSkill(ok({ body: [{ op: 'wait', ticks: 12000 }, { op: 'say', text: 'after' }] }), env);
  skill.start({ token, done: () => { ended = true; }, fail: () => { ended = true; } });
  await new Promise((r) => setTimeout(r, 0));
  token.cancelled = true;
  skill.suspend();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ended, false);
  assert.ok(!env.log.includes('say:after'));
  assert.ok(env.released >= 1);
});

test('validator: window clicks, workstation buttons, anvil names, trades, swap hands, fishing', () => {
  // "rename this sword to Blade": open the anvil, sword in slot 0, type the name, shift-click the result
  const a = ok({ body: [{ op: 'open', pos: [1, 64, 1] }, { op: 'put', item: 'iron_sword', slot: 0, count: 1 }, { op: 'rename', text: 'Blade' }, { op: 'click', slot: 2, button: 'shift' }] });
  assert.deepEqual(a.body[3], { op: 'click', slot: 2, button: 'shift', hotbar: null });
  assert.deepEqual(ok({ body: [{ op: 'put', item: 'cobblestone', slot: 20 }] }).body[0], { op: 'put', item: 'cobblestone', slot: 20, count: 'all' });
  assert.deepEqual(ok({ body: [{ op: 'button', item: 'stone_bricks' }] }).body[0], { op: 'button', id: null, item: 'stone_bricks' });
  assert.deepEqual(ok({ body: [{ op: 'trade', target: { entity: 5 }, index: 1 }] }).body[0], { op: 'trade', target: { entity: 5 }, index: 1, count: 1 });
  ok({ body: [{ op: 'swap_hands' }, { op: 'fish', ticks: 600 }, { op: 'click', slot: 9, button: 'swap', hotbar: 3 }] });
  // fuel the open furnace; a block cond with states (bone meal until ripe)
  ok({ body: [{ op: 'fuel' }, { op: 'repeat', do: [{ op: 'use_on', pos: [1, 2, 3] }], until: { test: 'block', pos: [1, 2, 3], is: 'carrots[age=7]' } }] });
  rejected({ body: [{ op: 'wait', ticks: 1 }], check: { test: 'block', pos: [1, 2, 3], is: 'carrots[age=7' } }, /states/);
  rejected({ body: [{ op: 'click', slot: 36, button: 'swap' }] }, /hotbar/);
  rejected({ body: [{ op: 'click', slot: 90 }] }, /slot/);
  rejected({ body: [{ op: 'click', slot: 9, button: 'swap', hotbar: 40 }] }, /hotbar/);
  rejected({ body: [{ op: 'button' }] }, /exactly one/);
  rejected({ body: [{ op: 'rename', text: '/op me' }] }, /letters/);
  assert.deepEqual(ok({ body: [{ op: 'sign', pos: [1, 2, 3], lines: 'Wheat\nfarm' }] }).body[0], { op: 'sign', pos: [1, 2, 3], lines: ['Wheat', 'farm'] });
  rejected({ body: [{ op: 'sign', pos: [1, 2, 3], lines: ['a', 'b', 'c', 'd', 'e'] }] }, /4 lines/);
  assert.deepEqual(ok({ body: [{ op: 'beacon', primary: 'haste' }] }).body[0], { op: 'beacon', primary: 'haste', secondary: null });
  rejected({ body: [{ op: 'beacon', primary: 'invisibility' }] }, /one of/);
  assert.deepEqual(ok({ body: [{ op: 'write_book', pages: 'Day one' }] }).body[0], { op: 'write_book', pages: ['Day one'], title: null });
  rejected({ body: [{ op: 'write_book', pages: ['ok'], title: ' ' }] }, /plain words/);
  assert.deepEqual(ok({ body: [{ op: 'glide' }] }).body[0], { op: 'glide', ticks: 400 });
  rejected({ body: [{ op: 'trade', target: { player: 'Ana' } }] }, /entity id/);
  // an exact id is kept for what is held or placed; `get` still means what mining gives
  const exact = { ...ctx, exact: knownItem };
  const st = validateProgram({ body: [{ op: 'put', item: 'stone', slot: 0 }, { op: 'get', item: 'stone', count: 3 }] }, exact);
  assert.ok(st.ok);
  assert.equal((st.value.body[0] as { item: string }).item, 'stone');
  assert.equal((st.value.body[1] as { item: string }).item, 'cobblestone');
});

test('a loom pattern is named, not numbered: button{pattern} becomes its menu index', () => {
  assert.deepEqual(ok({ body: [{ op: 'button', pattern: 'Stripe Center' }] }).body[0], { op: 'button', id: 8, item: null, pattern: 'stripe_center' });
  rejected({ body: [{ op: 'button', pattern: 'red_stripe' }] }, /not a loom pattern/);
});

test('validator: input frames combine keys, camera, attack and use, bounded', () => {
  // a sprint-jump critical hit: jump at a run, let go of sprint, hit on the way down
  const crit = ok({ body: [{ op: 'input', frames: [
    { ticks: 1, keys: ['forward', 'sprint', 'jump'], look: { entity: 7 } },
    { ticks: 12, keys: ['forward'], until: { test: 'falling' } },
    { ticks: 1, look: { entity: 7 }, attack: true },
  ] }] });
  assert.deepEqual((crit.body[0] as Extract<Prim, { op: 'input' }>).frames[1], { ticks: 12, keys: ['forward'], look: null, turn: null, attack: false, use: false, offhand: false, until: { test: 'falling' } });
  // strafe while drawing a bow, then loose it
  ok({ body: [{ op: 'input', frames: [{ ticks: 15, keys: ['left'], look: { entity: 7 }, use: true }, { ticks: 15, keys: ['right'], use: true }, { ticks: 1 }] }] });
  // sneak backwards placing the held block on the face looked at
  ok({ body: [{ op: 'input', frames: [{ ticks: 10, turn: { yaw: 0, pitch: 80 } }, { ticks: 60, keys: ['back', 'sneak'], use: true }] }] });
  assert.equal((ok({ body: [{ op: 'input', frames: [{ op: 'attack', ticks: 1, attack: true }] }] }).body[0] as Extract<Prim, { op: 'input' }>).frames[0]!.attack, true); // a frame labelled like a step
  rejected({ body: [{ op: 'input', frames: [] }] }, /frames/);
  rejected({ body: [{ op: 'input', frames: [{ ticks: 1, look: { entity: 1 }, turn: { yaw: 0, pitch: 0 } }] }] }, /look or turn/);
  rejected({ body: [{ op: 'input', frames: [{ ticks: 1, keys: ['fly'] }] }] });
  rejected({ body: [{ op: 'input', frames: [{ ticks: 1, attack: 'yes' }] }] }, /true or false/);
  rejected({ body: [{ op: 'input', frames: [{ ticks: 1, chat: 'hi' }] }] }, /unknown field/);
  assert.equal((ok({ body: [{ op: 'input', frames: [{ ticks: 300, keys: ['back'] }] }] }).body[0] as Extract<Prim, { op: 'input' }>).frames[0]!.ticks, LIMITS.holdTicks); // cut, not refused
  rejected({ body: [{ op: 'input', frames: Array.from({ length: 3 }, () => ({ ticks: 200 })) }] }, /ticks in all/);
  rejected({ body: [{ op: 'input', frames: Array.from({ length: LIMITS.frames + 1 }, () => ({ ticks: 1 })) }] }, /frames/);
});

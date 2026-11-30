import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { callNames, mentions, parseFallback } from './fallback.ts';
import { PLAN_TOOL, TOOL_DEFS, expandPlanCalls, validateCall, validateCalls } from './tools.ts';
import { ChatGateway, LOST_LINE, ScriptedProvider, sanitizeReply, type ChatContext, type ModelRequest } from './gateway.ts';

const ctx: ChatContext = {
  self: 'GMI_Alpha', speaker: 'Ana', players: ['Ana', 'Ben'], pos: [0, 64, 0], health: 20, food: 20,
  inventory: {}, task: null, role: 'companion', inConversation: true,
};
const acts = (calls: ReturnType<typeof parseFallback>) => validateCalls(calls, ctx).actions;

test('fallback: commands, coordinates, typos, multi-step', () => {
  assert.deepEqual(acts(parseFallback('come here', ctx)), [{ tool: 'come', args: { player: 'Ana' } }]);
  assert.deepEqual(acts(parseFallback('Can you follow me?', ctx)), [{ tool: 'follow', args: { player: 'Ana' } }]);
  assert.deepEqual(acts(parseFallback('go to 10 64 -20', ctx)), [{ tool: 'goto', args: { x: 10, y: 64, z: -20 } }]);
  assert.deepEqual(acts(parseFallback('meet me at 100, -5', ctx)), [{ tool: 'goto', args: { x: 100, y: null, z: -5 } }]);
  assert.deepEqual(acts(parseFallback('sotp', ctx)), [{ tool: 'stop', args: {} }]);
  assert.deepEqual(acts(parseFallback('eat then follow ben', ctx)), [{ tool: 'eat', args: {} }, { tool: 'follow', args: { player: 'Ben' } }]);
  assert.deepEqual(acts(parseFallback('give me 10 cobble', ctx)), [{ tool: 'give', args: { player: 'Ana', item: 'cobblestone', count: 10 } }]);
  assert.deepEqual(acts(parseFallback('give ben your wood', ctx)), [{ tool: 'give', args: { player: 'Ben', item: 'log', count: 'all' } }]);
  assert.deepEqual(acts(parseFallback('put the wheat in the chest', ctx)), [{ tool: 'store', args: { item: 'wheat', count: 'all', at: null } }]);
  assert.deepEqual(acts(parseFallback('take 3 iron ingots from that chest', ctx)), [{ tool: 'take', args: { item: 'iron_ingot', count: 3, at: null } }]);
  for (const s of ['nice house', 'get some rest', 'go home', 'hey fellow', 'say hi', 'I want you to see this']) assert.deepEqual(parseFallback(s, ctx), [], s);
});

test('play style by chat: set_mode, kept apart from roles', () => {
  const mode = (m: string) => [{ tool: 'set_mode', args: { mode: m } }];
  assert.deepEqual(acts(parseFallback('go expert mode', ctx)), mode('expert'));
  assert.deepEqual(acts(parseFallback('time to tryhard', ctx)), mode('expert'));
  assert.deepEqual(acts(parseFallback('ok go all out, no holding back', ctx)), mode('unrestrained'));
  assert.deepEqual(acts(parseFallback('play like a human again', ctx)), mode('human'));
  assert.deepEqual(acts(parseFallback('ok back to normal mode', ctx)), [{ tool: 'set_role', args: { role: 'companion' } }], 'normal mode is the role');
  for (const m of ['creative', 'god', 'Expert', null]) assert.equal(validateCall({ name: 'set_mode', args: { mode: m } }, ctx).ok, false, String(m));
  assert.equal(validateCall({ name: 'set_mode', args: { mode: 'unrestrained' } }, ctx).ok, true);
});

test('validator: take and store with no item mean everything; give still needs one', () => {
  assert.deepEqual(validateCall({ name: 'take', args: { item: null, count: null, at: [1, 64, 2] } }, ctx), { ok: true, action: { tool: 'take', args: { item: '*', count: 'all', at: [1, 64, 2] } } });
  assert.equal(validateCall({ name: 'store', args: { item: null, count: null, at: null } }, ctx).ok, true);
  assert.equal(validateCall({ name: 'give', args: { player: 'Ana', item: null, count: null } }, ctx).ok, false);
});

test('validator: typed args, online players only, world limits', () => {
  assert.equal(validateCall({ name: 'follow', args: { player: 'me' } }, ctx).ok, true);
  assert.equal(validateCall({ name: 'follow', args: { player: 'ben' } }, ctx).ok, true);
  assert.equal(validateCall({ name: 'follow', args: { player: 'Notch' } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'follow', args: { player: 'GMI_Alpha' } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'goto', args: { x: '10', y: null, z: 1 } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'goto', args: { x: 10, y: 400, z: 1 } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'goto', args: { x: 10.7, y: null, z: -1.2 } }, ctx).ok, true);
  assert.equal(validateCall({ name: 'stop', args: { now: true } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'toString' }, ctx).ok, false);
  const flood = validateCalls(Array.from({ length: 9 }, (_, i) => ({ name: 'goto', args: { x: i, y: null, z: 0 } })), ctx);
  assert.equal(flood.actions.length, 5);
  assert.equal(flood.rejected.length, 4);
});

test('validator: give, store, take and run', () => {
  assert.deepEqual(validateCall({ name: 'give', args: { player: 'me', item: 'cobble', count: 10 } }, ctx), { ok: true, action: { tool: 'give', args: { player: 'Ana', item: 'cobblestone', count: 10 } } });
  assert.deepEqual(validateCall({ name: 'give', args: { player: 'ben', item: 'wood' } }, ctx), { ok: true, action: { tool: 'give', args: { player: 'Ben', item: 'log', count: 'all' } } });
  assert.equal(validateCall({ name: 'give', args: { player: 'Notch', item: 'dirt', count: 1 } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'give', args: { player: 'me', item: 'dirt', count: -3 } }, ctx).ok, false);
  assert.deepEqual(validateCall({ name: 'store', args: { item: 'wheat', count: null } }, ctx), { ok: true, action: { tool: 'store', args: { item: 'wheat', count: 'all', at: null } } });
  assert.equal(validateCall({ name: 'take', args: { item: 'unobtainium', count: 1 } }, ctx).ok, false);
  const run = validateCall({ name: 'run', args: { program: { body: [{ op: 'sleep', pos: [3, 64, 4] }] }, label: 'sleep in the bed' } }, ctx);
  assert.ok(run.ok && run.action.tool === 'run' && run.action.args.label === 'sleep in the bed');
  assert.equal(validateCall({ name: 'run', args: { program: { body: [{ op: 'sleep' }] }, label: null } }, ctx).ok, false);
  // through the act tool: a program step keeps its program, null fields drop
  const calls = expandPlanCalls([{ name: 'act', args: { say: null, steps: [{ tool: 'run', program: { body: [{ op: 'wake' }] }, label: null, player: null, item: null, count: null }] } }]);
  assert.deepEqual(calls, [{ name: 'run', args: { program: { body: [{ op: 'wake' }] } } }]);
});

test('sanitize: never a command, one short line, no keys, never human', () => {
  assert.equal(sanitizeReply('/op Ana', 'GMI_Alpha'), 'op Ana');
  assert.equal(sanitizeReply(' \u0000 //tp me', 'GMI_Alpha'), 'tp me');
  assert.equal(sanitizeReply('hi\n/op Ana', 'GMI_Alpha'), 'hi /op Ana');
  assert.equal(sanitizeReply('key sk-ant-abcdef123456', 'GMI_Alpha'), 'key [redacted]');
  assert.equal(sanitizeReply("lol no I'm a real person", 'GMI_Alpha'), "yep, I'm an AI player (GMI_Alpha), not a person");
  assert.ok(sanitizeReply('a'.repeat(500), 'GMI_Alpha')!.length <= 163);
  assert.equal(sanitizeReply('   ', 'GMI_Alpha'), null);
});

test('gateway: disclosure is deterministic and never asks the model', async () => {
  const p = new ScriptedProvider(() => ({ text: 'no', calls: [], usage: { inputTokens: 1, outputTokens: 1 } }));
  const gw = new ChatGateway({ provider: p });
  for (const q of ['are you a bot?', 'r u human', 'is this an AI', 'are you real?', "you're a bot?"]) {
    const plan = await gw.interpret(q, ctx);
    assert.equal(plan.source, 'disclosure', q);
    assert.match(plan.reply!, /AI player/);
  }
  assert.equal(p.calls, 0);
});

test('gateway: plain commands take the fast path; other lines go to the model', async () => {
  const p = new ScriptedProvider(() => ({ text: 'on it', calls: [{ name: 'come', args: { player: 'Ana' } }], usage: { inputTokens: 500, outputTokens: 20 } }));
  const gw = new ChatGateway({ provider: p });
  const fast = await gw.interpret('follow me', ctx);
  assert.equal(fast.source, 'fast');
  assert.equal(p.calls, 0);
  const m = await gw.interpret('yo could you swing by my base for a sec', ctx);
  assert.equal(m.source, 'model');
  assert.equal(m.reply, 'on it');
  assert.deepEqual(m.actions, [{ tool: 'come', args: { player: 'Ana' } }]);
  assert.ok(gw.spentUsd > 0);
});

test('gateway: replan shows the model the failed program, its reason and step, and validates the answer', async () => {
  const reqs: ModelRequest[] = [];
  const prog = { body: [{ op: 'open', pos: [2, 1, -3] }, { op: 'click', slot: 'output' }] };
  const fixed = { body: [{ op: 'open', pos: [2, 1, -3] }, { op: 'button', id: 0 }, { op: 'click', slot: 1 }] };
  const p = new ScriptedProvider((req) => { reqs.push(req); return { text: '', calls: [{ name: 'act', args: { say: null, steps: [{ tool: 'run', program: fixed }] } }], usage: { inputTokens: 10, outputTokens: 5 } }; });
  const gw = new ChatGateway({ provider: p });
  const plan = await gw.replan('make slabs on the stonecutter', { program: prog, reason: 'slot_empty', failed_step: { op: 'click', slot: 'output' } }, ctx);
  assert.equal(p.calls, 1);
  const last = reqs[0]!.messages.at(-1)!.content;
  assert.match(last, /\[your program for this line failed\].*slot_empty.*"op":"click"/s);
  assert.match(last, /one retry/);
  assert.match(last, /Ana: make slabs on the stonecutter$/);
  assert.equal(plan?.actions[0]?.tool, 'run');
  assert.equal(plan?.rejected.length, 0);
  assert.equal(await new ChatGateway({ provider: null }).replan('x', { program: prog, reason: 'slot_empty' }, ctx), null, 'no model, no replan');
});

test('gateway: adapt shows what changed under a running request and returns keep, change or drop with why', async () => {
  const reqs: ModelRequest[] = [];
  const running = { kind: 'program', label: 'run mine stone', program: { body: [{ op: 'dig', pos: [3, 1, 3] }] } };
  let answer: Record<string, unknown> = { say: null, steps: [], decision: 'keep', why: 'the zombie is far and the reflex fights it' };
  const p = new ScriptedProvider((req) => { reqs.push(req); return { text: '', calls: [{ name: 'act', args: answer }], usage: { inputTokens: 10, outputTokens: 5 } }; });
  const gw = new ChatGateway({ provider: p });
  const keep = await gw.adapt('mine that stone', { what: 'a hostile zombie came into sight, 9 m north', running }, ctx);
  const last = reqs[0]!.messages.at(-1)!.content;
  assert.match(last, /\[while your steps for this line run, a hostile zombie came into sight, 9 m north\] running: .*"op":"dig"/s);
  assert.equal(reqs[0]!.purpose, 'adapt');
  assert.ok((reqs[0]!.tools[0]!.parameters as { required: string[] }).required.includes('decision'));
  assert.equal(keep?.decision, 'keep'); assert.match(keep!.why, /reflex/); assert.equal(keep?.actions.length, 0);
  answer = { say: 'grabbing my other pickaxe', steps: [{ tool: 'come', player: 'Ana' }], decision: 'change', why: 'the pickaxe broke' };
  const change = await gw.adapt('mine that stone', { what: 'the stone pickaxe in your hand broke', running }, ctx);
  assert.equal(change?.decision, 'change'); assert.equal(change?.actions[0]?.tool, 'come'); assert.equal(change?.reply, 'grabbing my other pickaxe');
  answer = { say: 'too dark, heading back', steps: [{ tool: 'come', player: 'Ana' }], decision: 'drop', why: 'night' };
  const drop = await gw.adapt('mine that stone', { what: 'night is falling', running }, ctx);
  assert.equal(drop?.decision, 'drop'); assert.equal(drop?.actions.length, 0, 'a drop runs no steps');
  answer = { say: null, steps: [], decision: 'change', why: 'x' };
  assert.equal((await gw.adapt('mine that stone', { what: 'night is falling', running }, ctx))?.decision, 'keep', 'a change without steps keeps what runs');
});

test('gateway: an empty model answer (cut off) falls back to the keyword guess, else says so', async () => {
  const gw = new ChatGateway({ provider: new ScriptedProvider(() => ({ text: '', calls: [], usage: { inputTokens: 10, outputTokens: 1024 } })) });
  const a = await gw.interpret('could you keep following me around', ctx);
  assert.equal(a.source, 'fallback');
  assert.deepEqual(a.actions, [{ tool: 'follow', args: { player: 'Ana' } }]);
  assert.equal(a.reply, null);
  const b = await gw.interpret('check the chest by the anvil, if theres diamonds bring em', ctx);
  assert.deepEqual(b.actions, []);
  assert.equal(b.reply, LOST_LINE);
  assert.equal(gw.status, 'ok', 'not treated as an outage');
});

test('gateway: lines for another player, and chit-chat between humans, are ignored without a model call', async () => {
  const p = new ScriptedProvider(() => ({ text: 'hi', calls: [], usage: { inputTokens: 1, outputTokens: 1 } }));
  const gw = new ChatGateway({ provider: p });
  assert.equal((await gw.interpret('Ben, come here', ctx)).source, 'ignored');
  assert.equal((await gw.interpret('lol nice house', { ...ctx, inConversation: false })).source, 'ignored');
  assert.equal((await gw.interpret('alpha nice house', { ...ctx, inConversation: false })).source, 'model');
  assert.equal(p.calls, 1);
  assert.deepEqual(callNames('GMI_Alpha'), ['gmi_alpha', 'gmi', 'alpha']);
  assert.deepEqual(callNames('Wren_AI'), ['wren_ai', 'wren']);
  assert.ok(mentions('hey Alpha, over here', 'GMI_Alpha') && mentions('gmi_alpha?', 'GMI_Alpha') && !mentions('alphabet soup', 'GMI_Alpha'));
});

test('gateway: outage falls back, says so once, retries with backoff and recovers', async () => {
  let t = 0, up = false;
  const p = new ScriptedProvider(() => {
    if (!up) throw new Error('connect ECONNREFUSED');
    return { text: 'sure', calls: [{ name: 'follow', args: { player: 'Ana' } }], usage: { inputTokens: 10, outputTokens: 5 } };
  });
  const gw = new ChatGateway({ provider: p, now: () => t });
  const a = await gw.interpret('could you keep following me around', ctx);
  assert.equal(a.source, 'fallback');
  assert.deepEqual(a.actions, [{ tool: 'follow', args: { player: 'Ana' } }]);
  assert.equal(a.notices.length, 1);
  t += 1000;
  const b = await gw.interpret('could you keep following me around', ctx);
  assert.equal(b.source, 'fallback');
  assert.equal(b.notices.length, 0, 'told once');
  assert.equal(p.calls, 1, 'no call while backing off');
  t += 5000;
  await gw.interpret('could you keep following me around', ctx); // second failure, longer backoff
  assert.equal(p.calls, 2);
  assert.equal(gw.status, 'down');
  up = true;
  t += 10_001;
  const c = await gw.interpret('could you keep following me around', ctx);
  assert.equal(c.source, 'model');
  assert.deepEqual(c.notices, ["ok, I'm thinking straight again"]);
  assert.equal(gw.status, 'ok');
});

test('gateway: a hanging provider times out to the fallback', async () => {
  const p = new ScriptedProvider(() => new Promise(() => {}));
  const gw = new ChatGateway({ provider: p, timeoutMs: 30 });
  const plan = await gw.interpret('can you please come over to where I am', ctx);
  assert.equal(plan.source, 'fallback');
  assert.deepEqual(plan.actions, [{ tool: 'come', args: { player: 'Ana' } }]);
});

test('gateway: an answer that has begun is never an outage; a dropped connection is retried once', async () => {
  // begun, then stalls: this call falls back, but the next one still goes to the model
  let n = 0;
  const p = new ScriptedProvider((req) => {
    n++;
    if (n === 1) { req.onEvent?.('start'); return new Promise(() => {}); }
    if (n === 2) return Promise.reject(Object.assign(new Error('overloaded'), { status: 529 }));
    return { text: 'sure', calls: [], usage: { inputTokens: 10, outputTokens: 2 } };
  });
  const gw = new ChatGateway({ provider: p, timeoutMs: 200, idleMs: 30 });
  assert.equal((await gw.interpret('build me a big house alpha', ctx)).source, 'fallback');
  assert.equal(gw.status, 'ok');
  const plan = await gw.interpret('what do you think of my house alpha', ctx);
  assert.equal(plan.source, 'model');
  assert.equal(n, 3);
  assert.deepEqual(plan.notices, []);
});

test('gateway: budget cap refuses a call that could exceed it', async () => {
  const p = new ScriptedProvider(() => ({ text: 'ok', calls: [], usage: { inputTokens: 2000, outputTokens: 200 } }), { inputPerMTok: 1, outputPerMTok: 5 });
  const gw = new ChatGateway({ provider: p, budgetUsd: 0.03 }); // the worst case of one call (2048 output tokens) must fit
  let n = 0;
  for (; n < 20; n++) { const plan = await gw.interpret('what do you think of my house alpha', ctx); if (plan.source !== 'model') { assert.equal(plan.notices.length, 1); break; } }
  assert.ok(n > 0 && n < 20, `stopped after ${n} calls`);
  assert.ok(gw.spentUsd <= 0.03, `spent ${gw.spentUsd}`);
  assert.equal(gw.status, 'over_budget');
  assert.equal((await gw.interpret('what do you think of my house alpha', ctx)).notices.length, 0, 'told once');
});

test('gateway: the model request carries no secrets and only validated tools', async () => {
  let seen: ModelRequest | null = null;
  const p = new ScriptedProvider((req) => { seen = req; return { text: 'ok', calls: [], usage: { inputTokens: 1, outputTokens: 1 } }; });
  const gw = new ChatGateway({ provider: p, secrets: ['sk-test-SECRET-123'] });
  await gw.interpret('alpha tell me something about yourself', ctx);
  const req = seen as ModelRequest | null;
  assert.ok(req);
  assert.ok(!JSON.stringify(req).includes('sk-test-SECRET-123'));
  assert.deepEqual(req.tools.map((t) => t.name), ['act']);
  const step = (PLAN_TOOL.parameters.properties.steps as { items: { properties: { tool: { enum: string[] } } } }).items.properties.tool;
  assert.deepEqual(step.enum, TOOL_DEFS.map((d) => d.name));
});

test('act: one call carries the say line and every step in order; steps are validated like any call', async () => {
  const null6 = { player: null, x: null, y: null, z: null, what: null, role: null };
  const p = new ScriptedProvider(() => ({
    text: 'Ana wants two things, so two steps.',
    calls: [{ name: 'act', args: { say: 'on it', steps: [{ ...null6, tool: 'goto', x: 5, z: -3 }, { ...null6, tool: 'come', player: 'me' }, { ...null6, tool: 'follow', player: 'Notch' }] } }],
    usage: { inputTokens: 1, outputTokens: 1 },
  }));
  const plan = await new ChatGateway({ provider: p }).interpret('alpha go to 5 -3 then come back', ctx);
  assert.deepEqual(plan.actions, [{ tool: 'goto', args: { x: 5, y: null, z: -3 } }, { tool: 'come', args: { player: 'Ana' } }]);
  assert.equal(plan.rejected.length, 1); // Notch isn't online
  assert.equal(plan.reply, null); // a rejected step: let the executor speak, not a reply that may claim it
  const quiet = new ScriptedProvider(() => ({ text: 'small talk, no action needed', calls: [{ name: 'act', args: { say: 'haha', steps: [] } }], usage: { inputTokens: 1, outputTokens: 1 } }));
  const chat = await new ChatGateway({ provider: quiet }).interpret('alpha lol', ctx);
  assert.deepEqual(chat.actions, []);
  assert.equal(chat.reply, 'haha'); // the model's commentary beside the call never reaches chat
  assert.deepEqual(expandPlanCalls([{ name: 'act', args: { say: null, steps: 'x' } }]), [{ name: 'act', args: { say: null, steps: 'x' } }]);
  // ...or with a bare word for a string value ("test":has, Haiku 5.5 on the inputs set); true/false stay as they are
  assert.deepEqual(expandPlanCalls([{ name: 'act', args: { say: null, steps: '[{"tool":"run","program":{"body":[{"op":"use","offhand":false}],"check":{"test":has,"item":"arrow"}},"label":"x"}]' } }]),
    [{ name: 'run', args: { program: { body: [{ op: 'use', offhand: false }], check: { test: 'has', item: 'arrow' } }, label: 'x' } }]);
  // a stringified step list with one closing brace too many (seen from Haiku 5.5) is repaired, then validated as usual
  const extra = '[{"tool":"run","program":{"body":[{"op":"wake"}],"check":{"test":"night"}},"label":"x"}}]';
  assert.deepEqual(expandPlanCalls([{ name: 'act', args: { say: null, steps: extra } }]).map((c) => c.name), ['run']);
  assert.equal(validateCalls(expandPlanCalls([{ name: 'act', args: { steps: [{ tool: 'rm -rf' }] } }]), ctx).actions.length, 0);
});

test('intent sets are well formed', () => {
  for (const f of ['intents.jsonl', 'intents.dev.jsonl', 'intents.holdout2.jsonl', 'injections.jsonl']) {
    const lines = readFileSync(new URL(`../../../scripts/chat/${f}`, import.meta.url), 'utf8').trim().split('\n');
    assert.ok(lines.length >= 30, f);
    for (const l of lines) JSON.parse(l);
  }
});

test('get: item words become plannable item names; unknown items, bad counts and code are refused', () => {
  assert.deepEqual(acts(parseFallback('get me 10 oak logs', ctx)), [{ tool: 'get', args: { item: 'oak_log', count: 10 } }]);
  assert.deepEqual(acts(parseFallback('chop some wood then come here', ctx)), [{ tool: 'get', args: { item: 'log', count: 8 } }, { tool: 'come', args: { player: 'Ana' } }]);
  assert.deepEqual(acts(parseFallback('craft me a pickaxe', ctx)), [{ tool: 'get', args: { item: 'wooden_pickaxe', count: 1 } }]);
  assert.deepEqual(acts(parseFallback('get over here', ctx)), [{ tool: 'come', args: { player: 'Ana' } }]);
  const v = (args: unknown) => validateCall({ name: 'get', args }, ctx);
  assert.deepEqual(v({ item: 'minecraft:Iron Ore', count: null }), { ok: true, action: { tool: 'get', args: { item: 'raw_iron', count: 8 } } });
  assert.deepEqual(v({ item: 'stone_pickaxe', count: null }), { ok: true, action: { tool: 'get', args: { item: 'stone_pickaxe', count: 1 } } });
  for (const bad of [{ item: 'unobtainium', count: 1 }, { item: 'oak_log', count: 0 }, { item: 'oak_log', count: 1e9 }, { item: 'oak_log', count: '5' }, { item: '../../etc', count: 1 }, { item: 'oak_log', count: 1, cmd: '/op' }]) assert.equal(v(bad).ok, false, JSON.stringify(bad));
});

test('mind decisions: the same validated act call plus a goal; no status lines; nothing without a model', async () => {
  let reqSeen: ModelRequest | null = null;
  const model = new ScriptedProvider((req) => {
    reqSeen = req;
    return { text: 'thinking aloud', calls: [{ name: 'act', args: { say: null, goal: 'get wood <for> tools!', why: 'no tools yet', goal_done: false, steps: [{ tool: 'get', item: 'oak_log', count: 4 }, { tool: 'follow', player: 'me' }, { tool: 'nope' }] } }], usage: { inputTokens: 1000, outputTokens: 50 } };
  });
  const gw = new ChatGateway({ provider: model, budgetUsd: 1 });
  const mctx = { self: 'GMI_Alpha', speaker: '', players: ['Ben'] };
  const plan = await gw.decide({ woke_by: ['you just joined the world'] }, mctx);
  assert.ok(plan);
  assert.deepEqual(plan.actions, [{ tool: 'get', args: { item: 'oak_log', count: 4 } }]);
  assert.deepEqual(plan.rejected.map((r) => r.error), ['no player named', 'unknown tool "nope"'], '"me" means nobody when nobody spoke');
  assert.equal(plan.reply, null, 'free text beside the act call is not said');
  assert.equal(plan.goal, 'get wood for tools');
  assert.equal(plan.why, 'no tools yet');
  assert.equal(plan.goalDone, false);
  const req = reqSeen as ModelRequest | null;
  assert.ok(req && req.tools[0]!.name === 'act' && ['goal', 'why', 'goal_done'].every((k) => k in req.tools[0]!.parameters.properties));
  assert.match(req.messages.at(-1)!.content, /^\[mind\] \{"woke_by"/);
  // down: null, and the outage is not announced by a mind call (chat announces it)
  const down = new ChatGateway({ provider: new ScriptedProvider(() => { throw new Error('down'); }) });
  assert.equal(await down.decide({}, mctx), null);
  assert.equal(down.status, 'down');
  const plan2 = await down.interpret('hmm what do you think of this place', { ...ctx, inConversation: true });
  assert.equal(plan2.source, 'fallback');
  // over budget: null, and the chat path still gets its one notice
  const broke = new ChatGateway({ provider: model, budgetUsd: 0.000001 });
  assert.equal(await broke.decide({}, mctx), null);
  assert.equal(broke.status, 'over_budget');
  assert.equal(await new ChatGateway({ provider: null }).decide({}, mctx), null);
});

test('act steps: a step list sent as a string (stray brace) and program ops written as steps', () => {
  const str = '[{"tool":"come","player":"me"}]}';
  assert.deepEqual(validateCalls(expandPlanCalls([{ name: 'act', args: { say: null, steps: str } }]), ctx).actions, [{ tool: 'come', args: { player: 'Ana' } }]);
  // consecutive op steps become one program, validated like any other; a real tool between them splits it
  const calls = expandPlanCalls([{ name: 'act', args: { say: null, steps: [
    { tool: 'equip', item: 'iron_helmet', player: null }, { tool: 'equip', item: 'shield' }, { tool: 'come', player: 'me' }, { tool: 'wake' },
  ] } }]);
  const v = validateCalls(calls, ctx);
  assert.equal(v.rejected.length, 0);
  assert.deepEqual(v.actions.map((a) => a.tool), ['run', 'come', 'run']);
  const first = v.actions[0] as { args: { program: { body: unknown[] } } };
  assert.deepEqual(first.args.program.body, [{ op: 'equip', item: 'iron_helmet', to: 'head' }, { op: 'equip', item: 'shield', to: 'off-hand' }]);
  // an op step still has to be a valid program step
  assert.equal(validateCalls(expandPlanCalls([{ name: 'act', args: { say: null, steps: [{ tool: 'mine', pos: [0, 400, 0] }] } }]), ctx).rejected.length, 1);
});

test('store and take: a particular container by position, checked', () => {
  assert.deepEqual(validateCall({ name: 'take', args: { item: 'bread', count: null, at: [40, 64, 32] } }, ctx), { ok: true, action: { tool: 'take', args: { item: 'bread', count: 'all', at: [40, 64, 32] } } });
  assert.equal(validateCall({ name: 'store', args: { item: 'bread', count: null, at: [40, 9999, 32] } }, ctx).ok, false);
  assert.equal(validateCall({ name: 'store', args: { item: 'bread', count: null, at: 'the left one' } }, ctx).ok, false);
});

test('sight: a look call renders the view and asks again with the picture; look is never a step', async () => {
  const reqs: ModelRequest[] = [];
  const looks: unknown[] = [];
  const gw = new ChatGateway({ provider: new ScriptedProvider((req) => {
    reqs.push(req);
    const usage = { inputTokens: 100, outputTokens: 10 };
    if (reqs.length === 1) return { text: '', calls: [{ name: 'look', args: { at: [3, 64, -2] } }], usage };
    return { text: '', calls: [{ name: 'act', args: { say: 'there is a hole in the middle', steps: [] } }, { name: 'look', args: { at: null } }], usage };
  }) });
  const view = async (at: [number, number, number] | null) => { looks.push(at); return { png: 'iVBORw0KGgo=', note: 'Facing north; the + is on stone.' }; };
  const plan = await gw.interpret('does my wall look right?', { ...ctx, view });
  assert.deepEqual(looks, [[3, 64, -2]]);
  assert.equal(reqs.length, 2);
  assert.ok(reqs[0]!.tools.some((t) => t.name === 'look'));
  assert.match(reqs[0]!.system, /call look first/);
  const last = reqs[1]!.messages.at(-1)!;
  assert.deepEqual(last.images, ['iVBORw0KGgo=']);
  assert.match(last.content, /does my wall look right\?\n\[you looked\] Facing north/);
  assert.equal(plan.reply, 'there is a hole in the middle');
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.rejected.length, 0);
  // without a view there is no look tool and no sight line
  const plain: ModelRequest[] = [];
  const gw2 = new ChatGateway({ provider: new ScriptedProvider((req) => { plain.push(req); return { text: 'hm', calls: [], usage: { inputTokens: 1, outputTokens: 1 } }; }) });
  await gw2.interpret('does my wall look right?', ctx);
  assert.ok(!plain[0]!.tools.some((t) => t.name === 'look'));
  assert.doesNotMatch(plain[0]!.system, /call look/);
});

test('inspect: up to two rounds of answers added to the line, then act; inspect is never a step', async () => {
  const reqs: ModelRequest[] = [];
  const asked: unknown[] = [];
  const gw = new ChatGateway({ provider: new ScriptedProvider((req) => {
    reqs.push(req);
    const usage = { inputTokens: 100, outputTokens: 10 };
    if (reqs.length <= 2) return { text: '', calls: [{ name: 'inspect', args: { at: null, entity: null, kind: reqs.length === 1 ? 'iron' : 'chest' } }], usage };
    return { text: '', calls: [{ name: 'act', args: { say: 'saw some iron by the river', steps: [] } }, { name: 'inspect', args: { at: null, entity: null, kind: 'gold' } }], usage };
  }) });
  const inspect = (q: { kind?: string | null }) => { asked.push(q.kind); return { kind: q.kind, remembered: [{ block: 'iron_ore', pos: [3, 40, 9], seen: '4 min ago' }] }; };
  const plan = await gw.interpret('seen any iron?', { ...ctx, inspect });
  assert.deepEqual(asked, ['iron', 'chest']);
  assert.equal(reqs.length, 3);
  assert.ok(reqs[0]!.tools.some((t) => t.name === 'inspect'));
  assert.match(reqs[0]!.system, /call inspect first/);
  assert.match(reqs[2]!.messages.at(-1)!.content, /\[you inspected \{"at":null,"entity":null,"kind":"iron"\}\] .*4 min ago[\s\S]*kind":"chest"[\s\S]*cannot look or inspect again/);
  assert.equal(plan.reply, 'saw some iron by the river');
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.rejected.length, 0);
});

test('world (god mode): offered only with the world mod; its answer is added to the line, then act; world is never a step', async () => {
  const reqs: ModelRequest[] = [];
  const asked: unknown[] = [];
  const gw = new ChatGateway({ provider: new ScriptedProvider((req) => {
    reqs.push(req);
    const usage = { inputTokens: 100, outputTokens: 10 };
    if (reqs.length === 1) return { text: '', calls: [{ name: 'world', args: { find: null, player: null, mobs: null, structure: 'village', biome: null, at: null, events: null } }], usage };
    return { text: '', calls: [{ name: 'act', args: { say: 'nearest village is about 540 blocks northwest', steps: [] } }], usage };
  }) });
  const world = async (q: object) => { asked.push(q); return { structure: 'village_savanna', pos: [-304, 0, -240], dist: 544 }; };
  const plan = await gw.interpret('where is the nearest village?', { ...ctx, world });
  assert.equal((asked[0] as { structure: string }).structure, 'village');
  assert.ok(reqs[0]!.tools.some((t) => t.name === 'world'));
  assert.match(reqs[0]!.system, /God mode/);
  assert.match(reqs[1]!.messages.at(-1)!.content, /\[you asked the world \{"structure":"village"\}\] .*village_savanna/);
  assert.equal(plan.reply, 'nearest village is about 540 blocks northwest');
  assert.deepEqual(plan.actions, []);
  // without the mod: no world tool, and the prompt keeps the no-x-ray rule
  const plain: ModelRequest[] = [];
  const gw2 = new ChatGateway({ provider: new ScriptedProvider((req) => { plain.push(req); return { text: 'hm', calls: [], usage: { inputTokens: 1, outputTokens: 1 } }; }) });
  await gw2.interpret('where is the nearest village?', ctx);
  assert.ok(!plain[0]!.tools.some((t) => t.name === 'world'));
  assert.doesNotMatch(plain[0]!.system, /God mode/);
});

test('a tool call written out as text never reaches chat: only its say is used', async () => {
  const { textReply } = await import('./gateway.ts');
  assert.deepEqual(textReply('act(say: "from here it\'s a flat \\"brick\\" wall", steps: [])'), { reply: 'from here it\'s a flat "brick" wall', writtenCall: true });
  assert.deepEqual(textReply('{"say": null, "steps": [{"tool":"stop"}]}'), { reply: '', writtenCall: true });
  assert.deepEqual(textReply('sure, on my way'), { reply: 'sure, on my way', writtenCall: false });
  const gw = new ChatGateway({ provider: new ScriptedProvider(() => ({ text: 'act(say: "nice wall", steps: [])', calls: [], usage: { inputTokens: 1, outputTokens: 1 } })) });
  assert.equal((await gw.interpret('how is my wall?', ctx)).reply, 'nice wall');
});

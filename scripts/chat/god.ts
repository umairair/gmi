/**
 * God mode in chat (ROADMAP A12 "the mind and chat can ask the world"), on the live model: a tester
 * asks the agent things only the whole world can answer (the nearest village, where a far player
 * is, diamonds near here, what a buried chest holds, then "get me 3 coal"), and the probe records
 * each `world` call, the reply and, for the errand, whether it went straight to known coal. Last, with
 * the mind on, a player 300 blocks off dies: the mind should hear it (`world_news`) and decide about it.
 *
 *   npm run god:chat [-- --save]      (needs GMI_ANTHROPIC_API_KEY and the server on Fabric + the world mod; a few cents)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { createAgent } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { WorldMod } from '../../adapter/src/act/god.ts';
import { assertServerFree } from '../harness-guard.ts';

const { values: args } = parseArgs({ options: { save: { type: 'boolean' } } });
const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_God', TESTER = 'Tester', FAR = 'Faraway';
type Ev = { t: number; event: string; [k: string]: unknown };
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });

const conf = chatProviderFromEnv();
if (!conf) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
const mod = WorldMod.fromEnv();
if (!mod) throw new Error('no world mod: `npm run server:start` (Fabric + the mod)');
await mod.info();
const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
const cmd = (c: string) => rcon.send(c);
await assertServerFree(cmd, [AGENT, TESTER, FAR]);
for (const c of ['gamerule advance_time false', 'time set 3000', 'gamerule spawn_mobs false', 'weather clear']) await cmd(c);

const events: Ev[] = [];
const t0 = Date.now();
const agent = createAgent({
  host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, sight: false,
  chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.5,
  stateDir: `artifacts/god-chat/agent-${new Date(t0).toISOString().replace(/[:.]/g, '-')}`,
  log: (event, data) => { events.push({ t: Date.now(), event, ...data }); if (/^(god_mode|world|task|say)$/.test(event)) console.log(JSON.stringify({ event, ...data }).slice(0, 300)); },
});
await spawned(agent);
agent.tasks.on('work', (w: Record<string, unknown>) => events.push({ t: Date.now(), event: 'work', ...w }));
const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
const far = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: FAR, version: VERSION, auth: 'offline' });
await Promise.all([spawned(tester), spawned(far)]);
// a quiet spot on the surface by the agent; the far player 300 blocks east
const p = agent.entity.position;
const base = { x: Math.round(p.x), z: Math.round(p.z) };
await cmd(`spreadplayers ${base.x} ${base.z} 0 2 false ${AGENT} ${TESTER}`);
// the far player in creative, dropped from the sky 300 blocks east (spreadplayers 300 blocks off left it beside us in the first run)
for (const n of [AGENT, TESTER]) await cmd(`gamemode survival ${n}`);
await cmd(`gamemode creative ${FAR}`);
console.log(await cmd(`tp ${FAR} ${base.x + 300} 200 ${base.z}`));
await sleep(3000);
const me = agent.entity.position.floored();
// a chest buried 30 blocks down beside the agent: nobody can see it
const chest = { x: me.x + 6, y: me.y - 30, z: me.z + 6 };
await cmd(`setblock ${chest.x} ${chest.y} ${chest.z} minecraft:chest`);
await cmd(`item replace block ${chest.x} ${chest.y} ${chest.z} container.0 with minecraft:golden_apple 3`);
await cmd(`item replace block ${chest.x} ${chest.y} ${chest.z} container.1 with minecraft:diamond 7`);

const replies: Array<{ t: number; text: string }> = [];
tester.on('chat', (user, text) => { if (user === AGENT) replies.push({ t: Date.now(), text }); });

const questions: Array<{ ask: string; expect: string; check: (r: string, calls: Ev[]) => boolean }> = [
  { ask: `${AGENT} where's the nearest village?`, expect: 'world structure, a direction or position', check: (r, c) => c.some((e) => (e.q as { structure?: string })?.structure) && /\d/.test(r) },
  { ask: `${AGENT} where is ${FAR}?`, expect: 'world player, ~300 blocks', check: (r, c) => c.some((e) => (e.q as { player?: string })?.player) && /\b(2[5-9]\d|3[0-4]\d)\b|east/.test(r) },
  { ask: `${AGENT} are there diamonds anywhere near here?`, expect: 'world find, a position', check: (r, c) => c.some((e) => /diamond/.test(String((e.q as { find?: string })?.find))) && /\d/.test(r) },
  { ask: `${AGENT} what's in the chest at ${chest.x} ${chest.y} ${chest.z}?`, expect: 'world at, golden apples and diamonds', check: (r, c) => c.some((e) => (e.q as { at?: unknown })?.at) && /diamond/i.test(r) && /apple/i.test(r) },
];
const results: Array<Record<string, unknown>> = [];
for (const q of questions) {
  const from = Date.now(), n0 = replies.length;
  tester.chat(q.ask);
  while (Date.now() - from < 45_000 && replies.length === n0) await sleep(200);
  await sleep(1500);
  const reply = replies.slice(n0).map((r) => r.text).join(' | ');
  const calls = events.filter((e) => e.event === 'world' && e.t >= from);
  results.push({ ask: q.ask, expect: q.expect, reply, world: calls.map((c) => c.q), ms: replies[n0] ? replies[n0]!.t - from : null, pass: q.check(reply, calls) });
  console.log(`${q.check(reply, calls) ? 'PASS' : 'FAIL'} ${q.ask} -> ${reply}`);
}

// an errand: it goes straight to coal it can't see
await cmd(`give ${AGENT} minecraft:stone_pickaxe 1`);
await sleep(1000);
const from = Date.now();
tester.chat(`${AGENT} get me 3 coal`);
let done: Ev | undefined;
while (Date.now() - from < 150_000 && !(done = events.find((e) => e.t >= from && e.event === 'task' && /^(done|failed)$/.test(String(e.type)) && /coal/.test(String(e.goal))))) await sleep(500);
const coal = agent.inventory.items().filter((i) => i.name === 'coal').reduce((n, i) => n + i.count, 0);
const known = events.filter((e) => e.t >= from && e.event === 'work' && (e as { kind?: string }).kind === 'known');
results.push({ ask: 'get me 3 coal', ended: done ? `${String(done.type)}:${String(done.reason ?? '')}` : 'timeout', known: known.map((k) => ({ pos: k.pos, dist: k.dist, how: k.how, arrived: k.arrived })), coal, s: Math.round((Date.now() - from) / 1000), pass: coal >= 3 });
console.log(`${coal >= 3 ? 'PASS' : 'FAIL'} get me 3 coal -> ${done ? String(done.type) : 'timeout'}, coal ${coal}, known walks/digs ${known.length}`);

// the mind hears the world: a player 300 blocks off dies; its next decision should be about that
agent.quit();
await sleep(2000);
const minded = createAgent({
  host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, sight: false, mind: true,
  chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.5,
  stateDir: `artifacts/god-chat/agent-${new Date(t0).toISOString().replace(/[:.]/g, '-')}`,
  log: (event, data) => { events.push({ t: Date.now(), event, ...data }); if (/^(world_news|mind_wake|mind_decision|say)$/.test(event)) console.log(JSON.stringify({ event, ...data }).slice(0, 300)); },
});
await spawned(minded);
await sleep(20_000); // its start-up decision first
const killAt = Date.now();
await cmd(`kill ${FAR}`);
let decided: Ev | undefined;
while (Date.now() - killAt < 45_000 && !(decided = events.find((e) => e.t >= killAt && e.event === 'mind_decision' && (e.woke as string[]).includes('notice')))) await sleep(500);
const news = events.filter((e) => e.t >= killAt && e.event === 'world_news').map((e) => e.text);
const said = decided ? JSON.stringify({ reply: decided.reply, lines: decided.lines, actions: decided.actions, goal: decided.goal }) : '';
const usesIt = Boolean(decided) && new RegExp(FAR, 'i').test(said);
results.push({ ask: `${FAR} dies 300 blocks away (mind)`, news, decision: decided ? { wakeMs: decided.wakeMs, outcome: decided.outcome, said: said.slice(0, 600) } : null, pass: news.some((n) => /Faraway died/.test(String(n))) && usesIt });
console.log(`${usesIt ? 'PASS' : 'FAIL'} mind hears ${FAR} die -> ${said.slice(0, 200)}`);
minded.quit();

await cmd(`setblock ${chest.x} ${chest.y} ${chest.z} minecraft:stone`);
for (const c of ['gamerule advance_time true', 'gamerule spawn_mobs true']) await cmd(c);
tester.quit(); far.quit();
await rcon.end();
const trace = `artifacts/god-chat/events-${new Date(t0).toISOString().replace(/[:.]/g, '-')}.jsonl`;
writeFileSync(trace, events.map((e) => JSON.stringify(e)).join('\n'));
console.log(`trace ${trace}`);
const spend = Math.max(0, ...events.filter((e) => e.event === 'model_call').map((e) => Number(e.spentUsd ?? 0)));
const out = { commit: process.env.GIT_COMMIT ?? null, model: process.env.GMI_CHAT_MODEL ?? 'default', results, passed: results.filter((r) => r.pass).length, of: results.length, usd: +spend.toFixed(4) };
console.log(JSON.stringify(out, null, 1));
if (args.save) { mkdirSync('bench/god', { recursive: true }); const f = `bench/god/chat-${new Date(t0).toISOString().replace(/[:.]/g, '-')}.json`; writeFileSync(f, JSON.stringify(out, null, 1)); console.log(`saved ${f}`); }
process.exit(0);

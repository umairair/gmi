/**
 * Natural-seed acquisition (ROADMAP A6 "wooden -> stone -> iron pickaxe in <= 20 min game time in >= 4/5 seeds"):
 * a fresh world from a seed on a disposable server, the agent where the world spawns it, empty-handed, no
 * arena, no setup commands, no model (the built-in `have` skill only), asked for one item. Records game
 * ticks to done, the work log and damage, and the spawn's surroundings (trees and stone in sight).
 *
 *   MC_SERVER_DIR=.local/server-dragon MC_PORT=25567 MC_RCON_PORT=25577 \
 *   npm run natural -- --seed random [--item iron_pickaxe] [--minutes 10] [--save-summary]
 *
 * Capped at 10 real minutes (AGENTS.md), i.e. 12000 game ticks at 20 TPS: stricter than the criterion's 20 minutes.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Rcon } from 'rcon-client';
import { createAgent } from '../../adapter/src/agent.ts';
import type { TaskEvent } from '../../adapter/src/tasks/arbiter.ts';
import type { WorkLog } from '../../adapter/src/tasks/gather.ts';
import { assertCanStayAwake, assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565), AGENT = 'GMI_Natural';
const { values: args } = parseArgs({ options: { seed: { type: 'string', default: 'random' }, item: { type: 'string', default: 'iron_pickaxe' }, minutes: { type: 'string', default: '10' }, 'save-summary': { type: 'boolean', default: false } } });

async function main() {
  const minutes = Number(args.minutes);
  if (!(minutes > 0 && minutes <= 10)) throw new Error('--minutes must be in (0, 10]');
  assertCanStayAwake();
  if (!process.env.MC_SERVER_DIR || /(^|\/)\.local\/server\/?$/.test(process.env.MC_SERVER_DIR)) throw new Error('resets the world: point MC_SERVER_DIR (with MC_PORT, MC_RCON_PORT) at a disposable server, not the playtest one');
  const seed = args.seed === 'random' ? String(Math.floor(Math.random() * 2 ** 52) - 2 ** 51) : args.seed!;
  const env = { ...process.env, MC_SEED: seed };
  for (const step of ['reset', 'setup', 'start']) if (spawnSync('bash', ['scripts/server.sh', step], { stdio: 'inherit', env }).status !== 0) throw new Error(`server ${step} failed`);
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  await assertServerFree((c) => rcon.send(c), [AGENT]);
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'adapter', 'scripts']).stdout.toString().trim().length > 0;
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const stateDir = `artifacts/natural/${runId}`;
  mkdirSync(stateDir, { recursive: true });
  const events: Array<{ t: number; event: string; [k: string]: unknown }> = [];
  const t0 = Date.now();
  const agent = createAgent({ host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, stateDir, sight: false,
    log: (event, data) => {
      events.push({ t: Date.now() - t0, event, ...data });
      if (['task', 'died', 'damage', 'lava', 'breath', 'say'].includes(event)) console.log(`[${((Date.now() - t0) / 1000).toFixed(0)} s] ${event} ${JSON.stringify(data).slice(0, 240)}`);
    } });
  await new Promise<void>((res, rej) => { agent.once('spawn', () => res()); agent.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); agent.once('error', rej); });
  await sleep(3000); // chunks load
  const p = agent.entity.position;
  const near = (re: RegExp) => agent.findBlocks({ matching: (b) => re.test(b.name), maxDistance: 32, count: 200 }).length;
  const start = { pos: p.toArray().map(Math.round), biome: (agent.blockAt(p.floored()) as unknown as { biome?: { name?: string } })?.biome?.name ?? null, logs32: near(/_log$/), stone32: near(/^(stone|deepslate|andesite|diorite|granite)$/) };
  console.log(`seed ${seed} start ${JSON.stringify(start)}`);
  const work: Array<WorkLog & { tick: number }> = [];
  const tick0 = agent.time.age;
  agent.tasks.on('work', (w: WorkLog) => work.push({ ...w, tick: agent.time.age - tick0 }));
  const task = agent.tasks.arbiter.submit({ kind: 'have', item: args.item!, count: 1 }, { slot: 'directive' })!;
  let end: TaskEvent | null = null;
  agent.tasks.arbiter.on('task', (e: TaskEvent) => { if (e.task.id === task.id && ['done', 'failed', 'cancelled'].includes(e.type)) end = e; });
  const deadline = t0 + minutes * 60_000;
  // A Mac on battery with the lid closed sleeps through runs (three 0-tick records on 2026-11-29): wall time jumps
  // past the deadline while the server and bot are frozen. Measure the gaps and mark such a run invalid, not failed.
  let sleptS = 0;
  for (let last = Date.now(); !end && Date.now() < deadline; last = Date.now()) {
    await sleep(500);
    const gap = Date.now() - last - 500;
    if (gap > 5000) sleptS += gap / 1000;
  }
  const ticks = agent.time.age - tick0;
  const got = agent.inventory.items().some((i) => i.name === args.item);
  const e = end as TaskEvent | null;
  const summary = {
    runId, commit, dirty, seed, item: args.item, start,
    result: sleptS > 0 ? 'invalid:machine_slept' : e ? `${e.type}:${e.task.reason ?? ''}` : 'timeout', sleptS: +sleptS.toFixed(1), pass: sleptS === 0 && got && ticks <= 24000, gameTicks: ticks, gameMin: +(ticks / 1200).toFixed(2), realS: +((Date.now() - t0) / 1000).toFixed(1),
    end: { pos: agent.entity.position.toArray().map(Math.round), hp: agent.health, food: agent.food },
    deaths: events.filter((x) => x.event === 'died').length,
    damage: events.filter((x) => x.event === 'damage').map((x) => ({ t: x.t, type: x.type, by: x.by, hp: x.health })).slice(0, 40),
    mined: Object.entries(work.filter((w) => w.kind === 'mined').reduce<Record<string, number>>((m, w) => ((m[(w as { block: string }).block] = (m[(w as { block: string }).block] ?? 0) + 1), m), {})),
    crafted: work.filter((w) => w.kind === 'crafted').map((w) => `${(w as { item?: string }).item ?? ''}@${w.tick}`),
    explore: work.filter((w) => w.kind === 'explore').map((w) => ({ ...w })).slice(0, 20),
    known: work.filter((w) => w.kind === 'known').map((w) => ({ ...w })).slice(0, 20),
    scouts: work.filter((w) => w.kind === 'scout').length,
    smelted: work.filter((w) => w.kind === 'smelted').map((w) => `${(w as { item: string }).item}x${(w as { count: number }).count}@${w.tick}`),
    tasks: events.filter((x) => x.event === 'task' && ['failed', 'done'].includes(String(x.type))).map((x) => `${x.t}ms ${x.type} ${x.goal} ${x.reason ?? ''}`).slice(-30),
  };
  console.log(`${summary.pass ? 'PASS' : 'FAIL'} ${summary.result} ${summary.gameMin} game min ${JSON.stringify({ end: summary.end, mined: summary.mined, deaths: summary.deaths })}`);
  writeFileSync(`${stateDir}/events.json`, JSON.stringify({ events, work }, null, 1));
  if (args['save-summary']) { mkdirSync('bench/natural', { recursive: true }); writeFileSync(`bench/natural/${runId}.json`, JSON.stringify(summary, null, 2)); }
  agent.quit();
  await rcon.end();
  process.exit(0);
}
main().catch((err) => { console.error(err); process.exit(1); });

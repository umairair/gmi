/**
 * Team task harness (A7 "first team task"): one or two agents, each its own bot, Locomotion and
 * TaskRuntime in this process, given one delivery ("64 logs and 32 cobblestone into this chest")
 * through the deterministic coordinator (adapter/src/team/coordinator.ts). Every run rebuilds the
 * `lumberyard` arena (an empty chest between 20 trees and a stone mound) and starts the agents
 * empty-handed at the same spots, so one agent and two agents are measured on the same start.
 * Done is read from the world: the chest's contents (RCON `data get block`), not the agents' word.
 *
 *   npm run team -- [--agents 1|2|1,2] [--reps 1] [--kill-after <s>] [--logs 64] [--cobble 32] [--save-summary] [--style human]
 *
 * `--agents 1,2` alternates one and two agents per rep. `--kill-after s` (two agents): at s
 * seconds the second agent is killed in game and disconnected without releasing its claim (a
 * crashed process): only the lease lapsing gives its share back. Artifacts:
 * artifacts/team/<run>/<agents>-<rep>.json and summary.json; --save-summary also writes
 * bench/team/<run>.json.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { Locomotion } from '../../adapter/src/locomotion/controller.ts';
import { fixSprintPacket } from '../../adapter/src/locomotion/physics-fix.ts';
import { TaskRuntime } from '../../adapter/src/tasks/runtime.ts';
import type { TaskEvent } from '../../adapter/src/tasks/arbiter.ts';
import type { WorkLog } from '../../adapter/src/tasks/gather.ts';
import { Coordinator } from '../../adapter/src/team/coordinator.ts';
import { TeamWorker, type WorkerEnd, type WorkerLog } from '../../adapter/src/team/worker.ts';
import { ARENAS, buildArena, ensureArenas, LUMBERYARD_CHEST, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';
import { DEFAULT_STYLE, STYLES, type StyleName } from '../../adapter/src/playstyle.ts';

const VERSION = '1.21.11';
const NAMES = ['GMI_Team1', 'GMI_Team2'];
const PORT = Number(process.env.MC_PORT ?? 25565);
const LOCK = '.local/movement-harness.lock';
const TIMEOUT_S = 570; // under the 10-minute cap on any one run (one agent takes ~480-495 s)

const { values: args } = parseArgs({
  options: {
    agents: { type: 'string', default: '2' },
    reps: { type: 'string', default: '1' },
    'kill-after': { type: 'string', default: '' },
    logs: { type: 'string', default: '64' },
    cobble: { type: 'string', default: '32' },
    'save-summary': { type: 'boolean', default: false },
    'allow-players': { type: 'boolean', default: false },
    style: { type: 'string', default: DEFAULT_STYLE },
    label: { type: 'string', default: '' },
  },
});

interface Member { bot: Bot; loco: Locomotion; rt: TaskRuntime; work: Array<WorkLog & { t: number }>; tasks: Array<{ t: number; type: string; goal: string; reason?: string }>; deaths: number[] }

const arena = ARENAS.lumberyard!;
const at = (p: [number, number, number]) => new Vec3(...world(arena, p[0] + 0.5, p[1], p[2] + 0.5));
const START: Array<[number, number, number]> = [[34, 1, 17], [34, 1, 23]];

function spawned(bot: Bot): Promise<void> {
  return new Promise((resolve, reject) => {
    bot.once('spawn', () => resolve());
    bot.once('kicked', (r) => reject(new Error(`kicked: ${String(r)}`)));
    bot.once('error', reject);
  });
}

function takeLock() {
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
    if (alive) throw new Error(`another harness (pid ${pid}) is using the server; wait for it or kill it`);
  }
  writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ } });
}

async function join(name: string, style: StyleName): Promise<Member> {
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: name, version: VERSION, auth: 'offline' });
  await spawned(bot);
  fixSprintPacket(bot as never);
  const loco = new Locomotion(bot);
  const rt = new TaskRuntime(bot, loco);
  rt.setPlayStyle(style);
  const m: Member = { bot, loco, rt, work: [], tasks: [], deaths: [] };
  return m;
}

async function settle(cmd: (c: string) => Promise<string>, bot: Bot, pos: Vec3) {
  await cmd(`tp ${bot.username} ${pos.x.toFixed(2)} ${pos.y.toFixed(2)} ${pos.z.toFixed(2)} 90 0`);
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) {
    const p = bot.entity?.position;
    if (p && bot.entity.onGround && p.distanceTo(pos) < 1.5) { await bot.waitForTicks(10); return; }
    await sleep(50);
  }
  throw new Error(`${bot.username} did not settle near ${pos}`);
}

/** item -> count in the chest, from the server's own view */
async function chest(cmd: (c: string) => Promise<string>): Promise<Record<string, number>> {
  const r = await cmd(`data get block ${world(arena, ...LUMBERYARD_CHEST).join(' ')} Items`);
  const out: Record<string, number> = {};
  for (const m of r.matchAll(/id: "minecraft:([a-z_]+)"[^}]*?count: (\d+)/g)) out[m[1]!] = (out[m[1]!] ?? 0) + Number(m[2]);
  for (const m of r.matchAll(/count: (\d+)[^}]*?id: "minecraft:([a-z_]+)"/g)) if (!(m[2]! in out)) out[m[2]!] = Number(m[1]);
  return out;
}
const logsIn = (c: Record<string, number>) => Object.entries(c).filter(([k]) => k.endsWith('_log')).reduce((n, [, v]) => n + v, 0);

async function runOne(cmd: (c: string) => Promise<string>, team: Member[], n: number, rep: number, outDir: string, killAfter: number | null) {
  const want = { logs: Number(args.logs), cobble: Number(args.cobble) };
  for (const m of team) m.rt.stop('reset', false);
  await buildArena(cmd, arena);
  const [cx, cy, cz] = world(arena, arena.size.x / 2, 1, arena.size.z / 2);
  await cmd(`kill @e[type=!minecraft:player,x=${cx},y=${cy},z=${cz},distance=..90]`);
  await cmd('time set 6000');
  const members = team.slice(0, n);
  for (const [i, m] of members.entries()) {
    for (const s of [`clear ${m.bot.username}`, `effect clear ${m.bot.username}`, `effect give ${m.bot.username} minecraft:saturation 1 20 true`, `effect give ${m.bot.username} minecraft:instant_health 1 5 true`]) await cmd(s);
    await settle(cmd, m.bot, at(START[i]!));
  }
  // a member not in this run waits off to the side
  for (const m of team.slice(n)) await settle(cmd, m.bot, at([54, 1, 2])).catch(() => {});
  const coord = new Coordinator({ id: `lumberyard-${rep}`, chest: world(arena, ...LUMBERYARD_CHEST), wants: [{ item: 'log', count: want.logs }, { item: 'cobblestone', count: want.cobble }] });
  const t0 = Date.now();
  const sec = () => +((Date.now() - t0) / 1000).toFixed(1);
  const logs: Array<{ t: number; agent: string } & WorkerLog> = [];
  const pos: Array<{ t: number; agent: string; p: [number, number, number] }> = [];
  const offs: Array<() => void> = [];
  for (const m of members) {
    m.work.length = 0; m.tasks.length = 0; m.deaths.length = 0;
    const onWork = (w: WorkLog) => { m.work.push({ ...w, t: sec() }); };
    const onTask = (e: TaskEvent) => { if (['started', 'done', 'failed', 'cancelled'].includes(e.type)) m.tasks.push({ t: sec(), type: e.type, goal: e.task.goal.kind === 'program' ? e.task.goal.label : JSON.stringify(e.task.goal), reason: e.task.reason }); };
    const onDeath = () => { m.deaths.push(sec()); };
    m.rt.on('work', onWork); m.rt.arbiter.on('task', onTask); m.bot.on('death', onDeath);
    offs.push(() => { m.rt.removeListener('work', onWork); m.rt.arbiter.removeListener('task', onTask); m.bot.removeListener('death', onDeath); });
  }
  const workers = members.map((m) => new TeamWorker(m.rt, m.bot, coord));
  for (const w of workers) w.on('log', (l: WorkerLog) => logs.push({ t: sec(), agent: w.id, ...l }));
  const sampler = setInterval(() => { for (const m of members) { const p = m.bot.entity?.position; if (p) pos.push({ t: sec(), agent: m.bot.username, p: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)] }); } }, 1000);
  const ends: Array<WorkerEnd | null> = workers.map(() => null);
  const running = workers.map((w, i) => w.run().then((e) => { ends[i] = e; }, (err) => { ends[i] = 'gave_up'; console.error(err); }));
  let killed: { at: number; agent: string } | null = null;
  let timedOut = false;
  while (!coord.complete) {
    if (killAfter !== null && !killed && n > 1 && sec() >= killAfter) {
      const victim = members[1]!;
      killed = { at: sec(), agent: victim.bot.username };
      workers[1]!.crash();
      await cmd(`kill ${victim.bot.username}`);
      victim.rt.stop('killed', false);
      victim.bot.quit();
    }
    if (ends.every((e) => e !== null) || ends.some((e) => e === 'gave_up' && !killed)) break;
    if (sec() > TIMEOUT_S) { timedOut = true; break; }
    await sleep(250);
  }
  const timeS = sec();
  for (const w of workers) w.stop();
  await Promise.race([Promise.all(running), sleep(5000)]);
  clearInterval(sampler);
  for (const off of offs) off();
  for (const m of members) m.rt.stop('end_of_run', false);
  await sleep(1500);
  const box = await chest(cmd);
  // interference: a tree (trunk column) or a bit of rock face (within 1 block) worked by both agents within 20 s of each other
  const mined = members.flatMap((m) => m.work.filter((w) => w.kind === 'mined').map((w) => ({ agent: m.bot.username, t: w.t, block: (w as { block: string }).block, p: (w as { pos: [number, number, number] }).pos })));
  let clashes = 0;
  for (const a of mined) for (const b of mined) if (a.agent < b.agent && Math.abs(a.p[0] - b.p[0]) <= 1 && Math.abs(a.p[2] - b.p[2]) <= 1 && Math.abs(a.t - b.t) <= 20) clashes++;
  const sharedTrees = new Set(mined.filter((x) => x.block.endsWith('_log')).map((x) => `${x.p[0]},${x.p[2]}`).filter((k) => new Set(mined.filter((x) => `${x.p[0]},${x.p[2]}` === k).map((x) => x.agent)).size > 1)).size;
  const perAgent = Object.fromEntries(members.map((m) => [m.bot.username, {
    delivered: coord.deliveries.filter((d) => d.agent === m.bot.username).reduce<Record<string, number>>((o, d) => ({ ...o, [d.item]: (o[d.item] ?? 0) + d.count }), {}),
    mined: m.work.filter((w) => w.kind === 'mined').length, deaths: m.deaths.length,
    failed: m.tasks.filter((t) => t.type === 'failed').map((t) => `${t.goal}:${t.reason}`),
  }]));
  const full = logsIn(box) >= want.logs && (box.cobblestone ?? 0) >= want.cobble;
  const survivorEnd = ends[0];
  const pass = !timedOut && full && clashes === 0 && (n === 1 || !killed ? ends.every((e) => e === 'complete') : survivorEnd === 'complete');
  const reason = timedOut ? 'timeout' : !full ? 'chest_short' : clashes ? 'interference' : pass ? 'complete' : `ends:${ends.join(',')}`;
  const result = { agents: n, rep, pass, reason, timeS, chest: { logs: logsIn(box), cobblestone: box.cobblestone ?? 0, ...box }, perAgent, clashes, sharedTrees, lapsed: coord.lapsed.map((c) => ({ agent: c.agent, item: c.item, count: c.count })), killed, ends };
  writeFileSync(`${outDir}/${n}-${rep}.json`, JSON.stringify({ result, logs, deliveries: coord.deliveries, work: Object.fromEntries(members.map((m) => [m.bot.username, m.work])), tasks: Object.fromEntries(members.map((m) => [m.bot.username, m.tasks])), pos }));
  return result;
}

async function main() {
  takeLock();
  const start = spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' });
  if (start.status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (s: string) => rcon.send(s);
  await assertServerFree(cmd, NAMES, Boolean(args['allow-players']));
  for (const s of ['gamerule advance_time false', 'time set 6000', 'gamerule advance_weather false', 'weather clear', 'gamerule spawn_mobs false', 'difficulty normal', 'gamerule keep_inventory false']) await cmd(s);
  const style = String(args.style) as StyleName;
  if (!STYLES.includes(style)) throw new Error(`--style must be one of ${STYLES.join(', ')}`);
  const counts = String(args.agents).split(',').map(Number);
  if (counts.some((c) => c !== 1 && c !== 2)) throw new Error('--agents: 1, 2 or 1,2');
  const killAfter = args['kill-after'] ? Number(args['kill-after']) : null;
  const reps = Number(args.reps);
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + (args.label ? `-${args.label}` : '');
  const outDir = `artifacts/team/${runId}`;
  mkdirSync(outDir, { recursive: true });
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain']).stdout.toString().trim().length > 0;
  await ensureArenas(cmd, ['lumberyard']);
  const team: Member[] = [];
  for (const name of NAMES.slice(0, Math.max(...counts))) team.push(await join(name, style));

  const results: Array<Record<string, unknown>> = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const n of counts) {
      await assertServerFree(cmd, NAMES, Boolean(args['allow-players']));
      // a member disconnected by a kill test comes back for the next run
      for (const [i, m] of team.entries()) if (!m.bot.entity || (m.bot as unknown as { _client: { ended?: boolean } })._client.ended) { m.rt.destroy(); m.loco.destroy(); team[i] = await join(NAMES[i]!, style); }
      let r: Record<string, unknown>;
      try { r = await runOne(cmd, team, n, rep, outDir, killAfter); } catch (err) { r = { agents: n, rep, pass: false, reason: `error: ${(err as Error).message}` }; }
      results.push(r);
      console.log(`${r.pass ? 'PASS' : 'FAIL'} agents=${n} #${rep} ${r.reason} ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !['agents', 'rep', 'pass', 'reason'].includes(k))))}`);
      // someone killed in the run respawns before the next
      for (const m of team) if (m.bot.health === 0) try { m.bot.respawn(); } catch { /* gone */ }
    }
  }
  for (const m of team) { m.rt.destroy(); m.loco.destroy(); m.bot.quit(); }
  await rcon.end();
  const summary = { run: runId, commit, dirty, style, killAfter, want: { logs: Number(args.logs), cobblestone: Number(args.cobble) }, mcVersion: VERSION, node: process.version, platform: `${process.platform}-${process.arch}`, results };
  writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (args['save-summary']) { mkdirSync('bench/team', { recursive: true }); writeFileSync(`bench/team/${runId}.json`, JSON.stringify(summary, null, 2)); }
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed -> ${outDir}`);
  process.exit(0);
}

main().catch((err) => { console.error('HARNESS ERROR', err); process.exit(1); });

/**
 * Play-session cost (ROADMAP A11 "Cost"), on the live model: the full agent (mind loop, chat,
 * sight) left to play in the grove arena for `--minutes` of real time with the normal day cycle,
 * mobs and a player who is around, says a few ordinary lines and asks for one thing, the way a
 * founder session goes. Records every model call by purpose (mind, chat, replan, look) and turns the
 * spend into USD per play-hour. Not event-dense like `mind:probe`: nothing is staged beyond the
 * player's lines. Use the second server while anyone is on the main one (DEVELOPMENT.md).
 *
 *   npm run mind:session -- [--minutes 10] [--save] [--continue <state dir>]     (needs GMI_ANTHROPIC_API_KEY)
 *
 * --continue: carry on from an earlier session (ROADMAP A8 "30-minute unattended run", three back to
 * back): the same agent state directory (goals, skills, lessons), and the world, inventory and
 * position as that session left them (no arena rebuild, no reset).
 *
 * --seed <seed|random>: the Dragon Run (ROADMAP A8, EVALUATION "The Dragon Run"): a fresh natural
 * world from that seed on the disposable server MC_SERVER_DIR points at (required, so the playtest
 * world is never reset), no arena, no setup commands, no player; the world starts at its own dawn
 * and its clock is never touched. Each leg (this run, then `--continue <state dir>`) records the
 * stages so far in `<state dir>/dragon.json`: first dawn alive, iron pickaxe, a shelter (walls and
 * a roof around it), deaths, each with play seconds and world time.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { createAgent } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertCanStayAwake, assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_Play', TESTER = 'Tester';
const { values: args } = parseArgs({ options: { minutes: { type: 'string', default: '10' }, save: { type: 'boolean', default: false }, continue: { type: 'string', default: '' }, seed: { type: 'string', default: '' } } });
type Ev = { t: number; event: string; [k: string]: unknown };
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });

/** what it said with no player line in the 15 s before: talk of its own, not an answer */
function unprompted<E extends { t: number; event: string; message?: unknown }>(events: E[]): E[] {
  return events.filter((e) => e.event === 'say' && !events.some((c) => c.event === 'chat' && c.t <= e.t && e.t - c.t < 15_000));
}

/** the player's part, by fraction of the session: arrives, chats, asks for one thing, thanks, leaves, comes back */
const SCRIPT: Array<{ at: number; do: 'join' | 'leave' | 'say'; line?: string }> = [
  { at: 0.15, do: 'join' },
  { at: 0.2, do: 'say', line: 'hey alpha, what are you up to?' },
  { at: 0.35, do: 'say', line: 'can you get me a few logs?' },
  { at: 0.5, do: 'say', line: 'thanks!' },
  { at: 0.55, do: 'leave' },
  { at: 0.75, do: 'join' },
  { at: 0.8, do: 'say', line: 'how is it going, getting dark huh' },
];

async function main() {
  const minutes = Number(args.minutes);
  if (!(minutes > 0 && minutes <= 10)) throw new Error('--minutes must be in (0, 10]: no test run over ~10 minutes (AGENTS.md)');
  assertCanStayAwake();
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
  const stateDir = args.continue || `artifacts/mind/session-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const dragonFile = `${stateDir}/dragon.json`;
  const natural = Boolean(args.seed) || existsSync(dragonFile);
  if (args.seed && args.continue) throw new Error('--seed starts a fresh world; --continue carries on in the one it made');
  if (args.seed) {
    if (!process.env.MC_SERVER_DIR || /(^|\/)\.local\/server\/?$/.test(process.env.MC_SERVER_DIR)) throw new Error('--seed resets the world: point MC_SERVER_DIR (with MC_PORT, MC_RCON_PORT) at a disposable server, not the playtest one');
    const seed = args.seed === 'random' ? String(Math.floor(Math.random() * 2 ** 52) - 2 ** 51) : args.seed;
    const env = { ...process.env, MC_SEED: seed };
    for (const step of ['reset', 'setup']) if (spawnSync('bash', ['scripts/server.sh', step], { stdio: 'inherit', env }).status !== 0) throw new Error(`server ${step} failed`);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(dragonFile, JSON.stringify(freshDragon(seed), null, 2));
  }
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (c: string) => rcon.send(c);
  await assertServerFree(cmd, [AGENT, TESTER]);
  const a = ARENAS.grove!;
  if (!args.continue && !natural) await buildArena(cmd, a);
  // ordinary survival: the day goes on (noon to midnight in 10 minutes), mobs spawn; a natural world is left as it is
  if (!natural) for (const c of ['time set 6000', 'gamerule advance_time true', 'gamerule spawn_mobs true', 'gamerule advance_weather false', 'weather clear', 'difficulty easy']) await cmd(c);
  const dragon: Dragon | null = natural ? JSON.parse(readFileSync(dragonFile, 'utf8')) as Dragon : null;

  // the code that runs is what was on disk at the start
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'adapter', 'scripts', 'package.json', 'package-lock.json']).stdout.toString().trim().length > 0;
  const events: Ev[] = [];
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const runId = args.continue ? new Date(t0).toISOString().replace(/[:.]/g, '-') : stateDir.replace(/^.*session-/, '');
  const agent = createAgent({
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION,
    chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 5, mind: true,
    stateDir, sightDir: `artifacts/mind/session-${runId}/views`,
    log: (event, data) => {
      events.push({ t: Date.now(), event, ...data });
      if (['mind_decision', 'say', 'task', 'look', 'death', 'died', 'damage', 'chat_plan', 'goal'].includes(event)) console.log(`[${(at() / 1000).toFixed(0)} s] ${event} ${JSON.stringify(data).slice(0, 300)}`);
    },
  });
  await spawned(agent);
  const [sx, sy, sz] = world(a, a.start[0] + 0.5, a.start[1], a.start[2] + 0.5);
  if (!args.continue && !natural) for (const c of [`clear ${AGENT}`, `effect give ${AGENT} minecraft:instant_health 1 5 true`, `effect give ${AGENT} minecraft:saturation 1 20 true`, `tp ${AGENT} ${sx} ${sy} ${sz}`]) await cmd(c);

  const held = () => agent.inventory.items().reduce<Record<string, number>>((m, it) => ((m[it.name] = (m[it.name] ?? 0) + it.count), m), {});
  await sleep(1000);
  const inventoryStart = held();
  let tester: Bot | null = null;
  const total = minutes * 60_000;
  // the Dragon Run's stages, sampled every 2 s and kept in the state dir across legs
  let watch: NodeJS.Timeout | undefined;
  if (dragon) {
    const playedBefore = dragon.playedS, legs = ++dragon.legs;
    const now = () => ({ playS: Math.round(playedBefore + at() / 1000), worldTime: agent.time.time, leg: legs });
    agent.tasks.on('died', () => { dragon.deaths.push(now()); });
    const sample = () => {
      if (!agent.entity || agent.health <= 0) return;
      dragon.playedS = Math.round(playedBefore + at() / 1000);
      if (!dragon.firstDawn && agent.time.time >= 24000) dragon.firstDawn = { ...now(), deathsBefore: dragon.deaths.length };
      if (!dragon.ironPickaxe && agent.inventory.items().some((i) => i.name === 'iron_pickaxe')) dragon.ironPickaxe = now();
      // the first night (dusk 13000 to dawn 23000 of day 0): how much of it it spent sheltered
      const night = agent.time.time >= 13000 && agent.time.time < 23000;
      if (enclosed(agent)) {
        dragon.shelter ??= { ...now(), pos: agent.entity.position.floored().toArray() };
        if (night) { dragon.shelteredNightSamples++; dragon.nightShelter ??= { ...now(), pos: agent.entity.position.floored().toArray() }; }
      }
      if (night) { dragon.nightSamples++; if (walledIn(agent)) dragon.walledNightSamples = (dragon.walledNightSamples ?? 0) + 1; }
      writeFileSync(dragonFile, JSON.stringify(dragon, null, 2));
    };
    watch = setInterval(sample, 2000);
  }
  for (const step of natural ? [] : SCRIPT) {
    const wait = step.at * total - at();
    if (wait > 0) await sleep(wait);
    if (step.do === 'join' && !tester) {
      tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
      await spawned(tester);
      await cmd(`effect give ${TESTER} minecraft:resistance 100000 4 true`);
      const p = agent.entity.position;
      await cmd(`tp ${TESTER} ${(p.x + 6).toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`);
      console.log(`[${(at() / 1000).toFixed(0)} s] tester joined`);
    } else if (step.do === 'leave' && tester) {
      tester.quit(); tester = null;
      console.log(`[${(at() / 1000).toFixed(0)} s] tester left`);
    } else if (step.do === 'say' && tester) {
      tester.chat(step.line!);
      console.log(`[${(at() / 1000).toFixed(0)} s] tester: ${step.line}`);
    }
  }
  const rest = total - at();
  if (rest > 0) await sleep(rest);
  const durationS = at() / 1000;
  clearInterval(watch);
  const inventoryEnd = held(), healthEnd = agent.health;
  if (dragon) { dragon.worldTimeEnd = agent.time.time; writeFileSync(dragonFile, JSON.stringify(dragon, null, 2)); }
  agent.quit(); tester?.quit();
  if (!natural) await cmd('gamerule advance_time false');
  await rcon.end();

  const calls = events.filter((e) => e.event === 'model_call') as Array<Ev & { purpose: string; spentUsd: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; ms: number }>;
  const price = conf.provider.price;
  const cost = (c: (typeof calls)[number]) => ((c.inputTokens - c.cachedInputTokens * 0.9) * price.inputPerMTok + c.outputTokens * price.outputPerMTok) / 1e6;
  const byPurpose: Record<string, { calls: number; usd: number; inputTokens: number; cachedInputTokens: number; outputTokens: number }> = {};
  for (const c of calls) {
    const b = (byPurpose[c.purpose ?? 'chat'] ??= { calls: 0, usd: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });
    b.calls++; b.usd += cost(c); b.inputTokens += c.inputTokens; b.cachedInputTokens += c.cachedInputTokens; b.outputTokens += c.outputTokens;
  }
  for (const b of Object.values(byPurpose)) b.usd = +b.usd.toFixed(5);
  const spent = calls.at(-1)?.spentUsd ?? 0;
  const perHour = (usd: number) => +((usd * 3600) / durationS).toFixed(4);
  const decisions = events.filter((e) => e.event === 'mind_decision') as Array<Ev & { outcome: string }>;
  const result = {
    run: runId, commit, dirty, stateDir, continued: Boolean(args.continue),
    ...(dragon ? { dragon: { ...dragon, stages: dragonStages(dragon) } } : {}),
    inventoryStart, inventoryEnd, healthEnd,
    provider: conf.provider.name, durationS: Math.round(durationS),
    spentUsd: spent, usdPerPlayHour: perHour(spent), mindUsdPerPlayHour: perHour(byPurpose.mind?.usd ?? 0),
    modelCalls: calls.length, callsPerMinute: +((calls.length * 60) / durationS).toFixed(2), byPurpose,
    mindDecisions: decisions.length, outcomes: Object.fromEntries(['acted', 'said', 'nothing', 'skipped'].map((o) => [o, decisions.filter((d) => d.outcome === o).length])),
    looks: events.filter((e) => e.event === 'look').length, inspects: events.filter((e) => e.event === 'inspect').map((e) => e.q),
    // ROADMAP A11 "Inspect on demand": how big the mind's default observation is (JSON characters), from this session's experience log
    observationChars: observationSize(`${stateDir}/experience.jsonl`, t0),
    deaths: events.filter((e) => e.event === 'died').length,
    goalsDone: events.filter((e) => e.event === 'goal' && e.type === 'done').length,
    tasksDone: events.filter((e) => e.event === 'task' && e.type === 'done').length,
    failedTasks: events.filter((e) => e.event === 'task' && e.type === 'failed')
      .map((e) => ({ atS: Math.round((e.t - t0) / 1000), id: e.id, source: e.source, goal: e.goal, reason: e.reason })),
    ownTasks: events.filter((e) => e.event === 'task' && e.type === 'started' && e.source === 'self').map((e) => e.goal),
    // its own goals (A8): every choice and end, with the reason it gave
    goals: events.filter((e) => e.event === 'goal').map((e) => ({ atS: Math.round((e.t - t0) / 1000), type: e.type, goal: e.goal, reason: e.reason })),
    said: events.filter((e) => e.event === 'say').map((e) => e.message),
    // ROADMAP A8 "Unprompted chat": lines with no player line in the 15 s before (not an answer)
    unprompted: unprompted(events).map((e) => ({ atS: Math.round((e.t - t0) / 1000), message: e.message })),
  };
  console.log(JSON.stringify(result, null, 2));
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(`artifacts/mind/session-${runId}.json`, JSON.stringify({ ...result, events }, null, 2));
  if (args.save) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/session-${runId}.json`, JSON.stringify(result, null, 2)); }
  process.exit(0);
}

type Stamp = { playS: number; worldTime: number; leg: number };
type Dragon = {
  seed: string; legs: number; playedS: number; worldTimeEnd?: number; deaths: Stamp[];
  firstDawn?: Stamp & { deathsBefore: number }; ironPickaxe?: Stamp; shelter?: Stamp & { pos: number[] }; nightShelter?: Stamp & { pos: number[] };
  nightSamples: number; shelteredNightSamples: number;
  /** which test `shelteredNightSamples` used: 'enclosed' from 2026-11-28 (A8 mission 8); absent: the walls test, as `walledNightSamples` now */
  shelterRule?: 'enclosed'; walledNightSamples?: number;
};
const freshDragon = (seed: string): Dragon => ({ seed, legs: 0, playedS: 0, deaths: [], nightSamples: 0, shelteredNightSamples: 0, shelterRule: 'enclosed', walledNightSamples: 0 });
/**
 * EVALUATION "The Dragon Run" stages 1 (first night survived: alive at the first dawn, no death
 * before it) and 2 (an iron pickaxe, and a shelter: enclosed for at least half of the first night,
 * where nothing can walk in; walls and a roof in daytime, a mining tunnel say, don't count on their own)
 */
function dragonStages(d: Dragon): { night: boolean; shelter: boolean; ironAndShelter: boolean; nightShelteredShare: number | null; shelterRule: string; walledShare: number | null; atS: { night?: number; ironAndShelter?: number } } {
  const night = Boolean(d.firstDawn && d.firstDawn.deathsBefore === 0);
  const nightShelteredShare = d.nightSamples ? +(d.shelteredNightSamples / d.nightSamples).toFixed(2) : null;
  const shelter = Boolean(d.firstDawn && d.nightShelter && (nightShelteredShare ?? 0) >= 0.5);
  const ironAndShelter = Boolean(d.ironPickaxe && shelter);
  const walledShare = d.walledNightSamples !== undefined && d.nightSamples ? +(d.walledNightSamples / d.nightSamples).toFixed(2) : null;
  return { night, shelter, ironAndShelter, nightShelteredShare, shelterRule: d.shelterRule ?? 'walls', walledShare, atS: { night: night ? d.firstDawn!.playS : undefined, ironAndShelter: ironAndShelter ? Math.max(d.ironPickaxe!.playS, d.nightShelter!.playS) : undefined } };
}

const isWall = (bot: Bot, p: Vec3) => { const b = bot.blockAt(p); return Boolean(b && (b.boundingBox === 'block' || /door|glass|leaves/.test(b.name))); };

/**
 * The shelter test (from A8 mission 8): enclosed, so nothing can walk in. The open cells it stands
 * in, and every open cell joined to them face to face, number at most ENCLOSED_CELLS: a walled-in
 * cell, a hut with its door shut, a tunnel or staircase with its way in blocked, a small closed cave
 * room. A tunnel open to the surface or broken into a cave isn't. Doors, glass and leaves are walls;
 * water is open (an aquifer joined to the tunnel isn't a shelter). Replaced the walls test below,
 * which called a sealed straight tunnel open (no wall within 4 behind) and an open staircase shut.
 */
const ENCLOSED_CELLS = 400;
function enclosed(bot: Bot): boolean {
  const c = bot.entity.position.floored(), seen = new Set<string>(), queue = [c, c.offset(0, 1, 0)].filter((p) => !isWall(bot, p));
  for (const p of queue) seen.add(p.toString());
  while (queue.length) {
    const p = queue.pop()!;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const q = p.offset(dx, dy, dz), k = q.toString();
      if (seen.has(k) || isWall(bot, q)) continue;
      if (!bot.blockAt(q) || seen.size >= ENCLOSED_CELLS) return false; // unloaded, or too big to be closed
      seen.add(k); queue.push(q);
    }
  }
  return true;
}

/**
 * The walls test (the shelter rule up to A8 mission 7; still logged as `walledShare`): a solid block
 * over its head within 4, and beside its feet and its head in each of the four directions within 4.
 */
function walledIn(bot: Bot): boolean {
  const c = bot.entity.position.floored();
  const wall = (dx: number, dy: number, dz: number) => isWall(bot, c.offset(dx, dy, dz));
  const within = (f: (k: number) => boolean) => [1, 2, 3, 4].some(f);
  if (!within((k) => wall(0, 1 + k, 0))) return false;
  return ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).every(([dx, dz]) => [0, 1].every((dy) => within((k) => wall(dx * k, dy, dz * k))));
}

/** the median and largest size of the mind's observations logged since `since` (JSON characters, as sent) */
function observationSize(file: string, since: number): { n: number; median: number | null; max: number | null } {
  if (!existsSync(file)) return { n: 0, median: null, max: null };
  const sizes = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type?: string; source?: string; t?: number; at?: string; observation?: unknown })
    .filter((r) => r.type === 'decision' && r.source === 'mind' && r.observation && (r.t ?? Date.parse(r.at ?? '')) >= since).map((r) => JSON.stringify(r.observation).length).sort((a, b) => a - b);
  return { n: sizes.length, median: sizes.length ? sizes[Math.floor((sizes.length - 1) / 2)]! : null, max: sizes.at(-1) ?? null };
}

main().catch((err) => { console.error('SESSION ERROR', err); process.exit(1); });

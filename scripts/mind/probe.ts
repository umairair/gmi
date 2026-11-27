/**
 * Mind loop probe (ROADMAP A11 "its own mind loop"), on the live model: the agent is left alone in
 * the grove arena with nothing asked, then a player walks into view, asks it to come over, it gets
 * hurt, night falls, and then it is told to stop in an empty field (idle, its timer, work that fails). Records every wake-up and decision (`mind_wake`, `mind_decision`), the
 * wake -> first action latency (decisions that acted or spoke), whether it chose work of its own,
 * whether a player's request went ahead of its own task (and its own task came back after), and
 * model spend. Use the second server while anyone is on the main one (DEVELOPMENT.md).
 *
 *   npm run mind:probe [-- --save]      (needs AI_PLAYER_ANTHROPIC_API_KEY; a few cents at most)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { createAgent, OWN_SLOT } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { ARENAS, buildArena, ensureArenas, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'Sol_Mind', TESTER = 'Tester';
type Ev = { t: number; event: string; [k: string]: unknown };

async function waitFor(pred: () => boolean, ms: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return Date.now() - t0; await sleep(100); }
  return null;
}
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });

/** ROADMAP A11 "Experience": every mind decision is a line in the agent's experience log, and the own tasks they started have their outcome joined */
function experienceCheck(dir: string, mindDecisions: number) {
  const file = `${dir}/experience.jsonl`;
  const recs = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; source?: string; id?: number; task?: string; decision?: number; result?: string; observation?: unknown }) : [];
  const mind = recs.filter((r) => r.type === 'decision' && r.source === 'mind');
  const started = mind.filter((r) => r.task), outcomes = recs.filter((r) => r.type === 'outcome');
  const lessons = existsSync(`${dir}/lessons.json`) ? (JSON.parse(readFileSync(`${dir}/lessons.json`, 'utf8')) as { lessons: unknown[] }).lessons : [];
  return {
    file, mindDecisionsLogged: mind.length, mindDecisions, withObservation: mind.filter((r) => r.observation && typeof r.observation === 'object').length,
    tasksStarted: started.length, outcomesJoined: started.filter((r) => outcomes.some((o) => o.decision === r.id)).length, chatDecisionsLogged: recs.filter((r) => r.type === 'decision' && r.source === 'chat').length,
    lessons,
  };
}

async function main() {
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs AI_PLAYER_ANTHROPIC_API_KEY (env or .env.local)');
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (c: string) => rcon.send(c);
  await assertServerFree(cmd, [AGENT, TESTER]);
  const a = ARENAS.grove!;
  await buildArena(cmd, a);
  await ensureArenas(cmd, ['flat']);
  for (const c of ['gamerule advance_time false', 'time set 3000', 'gamerule spawn_mobs false', 'gamerule advance_weather false', 'weather clear', 'difficulty normal']) await cmd(c);

  const events: Ev[] = [];
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const stateDir = `artifacts/mind/agent-${new Date(t0).toISOString().replace(/[:.]/g, '-')}`;
  const stage = (name: string) => { events.push({ t: Date.now(), event: 'stage', name }); console.log(`[${(at() / 1000).toFixed(1)} s] ${name}`); };
  const agent = createAgent({
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION,
    chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.25,
    mind: { timerMs: 30_000 },
    // what it learns goes to a fresh directory per run: the experience log is checked below
    stateDir,
    log: (event, data) => {
      events.push({ t: Date.now(), event, ...data });
      if (event.startsWith('mind_') || event === 'say' || event === 'task') console.log(`[${(at() / 1000).toFixed(1)} s] ${event} ${JSON.stringify(data)}`);
    },
  });
  await spawned(agent);
  const [sx, sy, sz] = world(a, a.start[0] + 0.5, a.start[1], a.start[2] + 0.5);
  await cmd(`clear ${AGENT}`);
  // health and hunger carry over between runs on the same world: start full
  await cmd(`effect give ${AGENT} minecraft:instant_health 1 5 true`);
  await cmd(`effect give ${AGENT} minecraft:saturation 1 20 true`);
  await cmd(`tp ${AGENT} ${sx} ${sy} ${sz}`);

  stage('alone: nothing asked');
  await waitFor(() => events.some((e) => e.event === 'task' && e.type === 'started' && e.source === 'self'), 45_000);
  await sleep(15_000);

  stage('a player walks into view');
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
  await spawned(tester);
  const ap = agent.entity.position;
  await cmd(`tp ${TESTER} ${(ap.x + 7).toFixed(1)} ${sy} ${ap.z.toFixed(1)}`);
  const nSees = events.length;
  await waitFor(() => events.slice(nSees).some((e) => e.event === 'mind_decision'), 15_000);
  await sleep(3_000);

  stage('the player asks it to come over');
  const ownBefore = agent.tasks.arbiter.find((t) => t.slot === OWN_SLOT);
  const nCome = events.length;
  tester.chat(`${AGENT.split('_')[0]} come here`);
  const cameMs = await waitFor(() => agent.entity.position.distanceTo(tester.entity.position) <= 3.6, 30_000);
  const ownDuringCome = agent.tasks.arbiter.find((t) => t.slot === OWN_SLOT);
  await sleep(6_000);
  const mindActedDuringCome = events.slice(nCome).some((e) => e.event === 'mind_deferred');

  stage('it gets hurt');
  await cmd(`damage ${AGENT} 3 minecraft:generic`);
  await sleep(8_000);

  stage('night falls');
  await cmd('time set 12600');
  await sleep(12_000);
  await cmd('time set 3000');
  await sleep(2_000);

  stage('nothing around: told to stop in an empty field (idle, timer, a task that fails)');
  const f = ARENAS.flat!;
  const [fx, fy, fz] = world(f, f.start[0] + 0.5, f.start[1], f.start[2] + 0.5);
  tester.chat('stop');
  await sleep(500);
  await cmd(`tp ${AGENT} ${fx} ${fy} ${fz}`);
  await cmd(`tp ${TESTER} ${fx + 6} ${fy} ${fz}`);
  await sleep(65_000); // idle after 20 s; its timer (30 s here) after the last decision

  agent.quit(); tester.quit();
  await rcon.end();

  const decisions = events.filter((e) => e.event === 'mind_decision') as Array<Ev & { wakeMs: number; modelMs: number; outcome: string; woke: string[]; actions: unknown[]; reply: string | null; goal: string | null }>;
  const active = decisions.filter((d) => d.outcome === 'acted' || d.outcome === 'said').map((d) => d.wakeMs).sort((x, y) => x - y);
  const all = decisions.map((d) => d.wakeMs).sort((x, y) => x - y);
  const p50 = (xs: number[]) => (xs.length ? xs[Math.floor((xs.length - 1) / 2)]! : null);
  const calls = events.filter((e) => e.event === 'model_call') as Array<Ev & { spentUsd: number; inputTokens: number; outputTokens: number; ms: number }>;
  const ownTasks = events.filter((e) => e.event === 'task' && e.type === 'started' && e.source === 'self').map((e) => e.goal);
  const result = {
    run: new Date(t0).toISOString(), commit: spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim(),
    provider: conf.provider.name, durationS: Math.round(at() / 1000),
    decisions: decisions.length, outcomes: Object.fromEntries(['acted', 'said', 'nothing'].map((o) => [o, decisions.filter((d) => d.outcome === o).length])),
    wakeToFirstActionMsP50: p50(active), wakeToFirstActionMsMax: active.at(-1) ?? null, wakeToDecisionMsP50All: p50(all),
    ownTaskBeforeCome: ownBefore ? ownBefore.goal : null, ownTaskKeptDuringCome: Boolean(ownBefore && ownDuringCome && ownDuringCome.id === ownBefore.id),
    cameMs, mindDeferredDuringCome: mindActedDuringCome,
    modelCalls: calls.length, spentUsd: calls.at(-1)?.spentUsd ?? 0, inputTokensP50: p50(calls.map((c) => c.inputTokens).sort((x, y) => x - y)), modelMsP50: p50(calls.map((c) => c.ms).sort((x, y) => x - y)),
    said: events.filter((e) => e.event === 'say').map((e) => e.message),
    wakeKinds: Object.fromEntries([...new Set(events.filter((e) => e.event === 'mind_wake').map((e) => String(e.kind)))].map((k) => [k, events.filter((e) => e.event === 'mind_wake' && e.kind === k).length])),
    decidedOn: [...new Set(decisions.flatMap((d) => d.woke))],
    decisionLog: decisions.map((d) => ({ atS: +((d.t - t0) / 1000).toFixed(1), woke: d.woke, wakeMs: d.wakeMs, outcome: d.outcome, actions: d.actions, reply: d.reply, goal: d.goal })),
    ownTasksStarted: ownTasks,
    experience: experienceCheck(stateDir, decisions.length),
  };
  const file = `artifacts/mind/probe-${result.run.replace(/[:.]/g, '-')}.json`;
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(file, JSON.stringify({ ...result, events }, null, 2));
  if (process.argv.includes('--save')) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/probe-${result.run.replace(/[:.]/g, '-')}.json`, JSON.stringify(result, null, 2)); }
  const { decisionLog, ...head } = result;
  console.log(JSON.stringify(head, null, 2));
  for (const d of decisionLog) console.log(JSON.stringify(d));
  console.log(`-> ${file}`);
  process.exit(0);
}

main().catch((err) => { console.error('PROBE ERROR', err); process.exit(1); });

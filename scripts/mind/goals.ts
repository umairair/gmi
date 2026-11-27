/**
 * Its own goals (ROADMAP A8 "Its own goals" and "Interrupts"), on the live model: a fresh agent is
 * left alone in the grove arena until it has chosen a long-term goal of its own (with a reason) and
 * started on it; a player comes over and asks what it is up to and why; the player asks it for
 * something (2 logs), which goes ahead of its own work; once that is handed over it should go back
 * to its own goal; then the bot is restarted with the same state directory and should carry on with
 * the same goal. Checks come from the agent's goal log (`goals.jsonl`), its tasks and what it said.
 * Use the second server while anyone is on the main one (DEVELOPMENT.md).
 *
 *   npm run mind:goals [-- --save]     (needs AI_PLAYER_ANTHROPIC_API_KEY; about 4 minutes)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { createAgent, OWN_SLOT, type AgentBot } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { sameGoal } from '../../adapter/src/mind/goals.ts';
import { words } from '../../adapter/src/learn/library.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'Sol_Goals', TESTER = 'Tester';
type Ev = { t: number; session: number; event: string; [k: string]: unknown };

async function waitFor(pred: () => boolean, ms: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return Date.now() - t0; await sleep(100); }
  return null;
}
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });
const shares = (a: string, b: string) => { const x = words(a); for (const w of words(b)) if (x.has(w)) return true; return false; };

async function main() {
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs AI_PLAYER_ANTHROPIC_API_KEY (env or .env.local)');
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const cmd = (c: string) => rcon.send(c);
  await assertServerFree(cmd, [AGENT, TESTER]);
  const a = ARENAS.grove!;
  await buildArena(cmd, a);
  for (const c of ['gamerule advance_time false', 'time set 3000', 'gamerule spawn_mobs false', 'gamerule advance_weather false', 'weather clear', 'difficulty normal']) await cmd(c);

  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'adapter', 'scripts']).stdout.toString().trim().length > 0;
  const events: Ev[] = [];
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const runId = new Date(t0).toISOString().replace(/[:.]/g, '-');
  const stateDir = `artifacts/mind/goals-${runId}`;
  let session = 1;
  const stage = (name: string) => { events.push({ t: Date.now(), session, event: 'stage', name }); console.log(`[${(at() / 1000).toFixed(1)} s] == ${name}`); };
  const start = async () => {
    const bot = createAgent({
      host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION,
      chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 2, mind: { timerMs: 30_000 }, stateDir,
      log: (event, data) => {
        events.push({ t: Date.now(), session, event, ...data });
        if (['mind_decision', 'say', 'task', 'goal', 'chat_plan'].includes(event)) console.log(`[${(at() / 1000).toFixed(1)} s] ${event} ${JSON.stringify(data).slice(0, 260)}`);
      },
    });
    await spawned(bot);
    return bot as AgentBot;
  };
  const since = (n: number) => events.slice(n);
  const ownRunning = (b: AgentBot) => b.tasks.arbiter.find((t) => t.slot === OWN_SLOT && t.state === 'running');

  // ---- session 1 -------------------------------------------------------------------------------
  let agent = await start();
  const [sx, sy, sz] = world(a, a.start[0] + 0.5, a.start[1], a.start[2] + 0.5);
  for (const c of [`clear ${AGENT}`, `effect give ${AGENT} minecraft:instant_health 1 5 true`, `effect give ${AGENT} minecraft:saturation 1 20 true`, `tp ${AGENT} ${sx} ${sy} ${sz}`]) await cmd(c);

  stage('alone: chooses a goal of its own and starts on it');
  const choseMs = await waitFor(() => Boolean(agent.goals.current) && events.some((e) => e.event === 'task' && e.type === 'started' && e.source === 'self'), 60_000);
  const firstGoal = agent.goals.current ? { ...agent.goals.current } : null;
  await sleep(10_000);

  stage('a player comes over and asks what it is up to, and why');
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
  await spawned(tester);
  await cmd(`clear ${TESTER}`);
  await cmd(`effect give ${TESTER} minecraft:resistance 100000 4 true`);
  const ap = agent.entity.position;
  await cmd(`tp ${TESTER} ${(ap.x + 5).toFixed(1)} ${ap.y.toFixed(1)} ${ap.z.toFixed(1)}`);
  await sleep(6_000);
  const ask = async (line: string) => {
    const n = events.length;
    tester.chat(line);
    console.log(`[${(at() / 1000).toFixed(1)} s] tester: ${line}`);
    await waitFor(() => since(n).some((e) => e.event === 'say'), 20_000);
    await sleep(1500);
    return since(n).filter((e) => e.event === 'say').map((e) => String(e.message)).join(' / ');
  };
  const goalBeforeAsk = agent.goals.current?.text ?? '';
  const upTo = await ask('hey sol, what are you up to?');
  const why = await ask('why that?');
  const goalAtAsk = agent.goals.current ? { ...agent.goals.current } : null;

  stage('the player asks for something: it goes first, then back to its own goal');
  const goalBeforeRequest = agent.goals.current?.text ?? null;
  const ownBefore = agent.tasks.arbiter.find((t) => t.slot === OWN_SLOT);
  const nReq = events.length;
  tester.chat('can you bring me 2 logs?');
  console.log(`[${(at() / 1000).toFixed(1)} s] tester: can you bring me 2 logs?`);
  const reqStartMs = await waitFor(() => since(nReq).some((e) => e.event === 'task' && e.type === 'started' && e.source === 'player'), 20_000);
  const ownWhileRequest = agent.tasks.arbiter.find((t) => t.slot === OWN_SLOT);
  const reqEndMs = await waitFor(() => since(nReq).some((e) => e.event === 'task' && (e.type === 'done' || e.type === 'failed' || e.type === 'cancelled') && e.source === 'player'), 90_000);
  const reqEnd = since(nReq).find((e) => e.event === 'task' && (e.type === 'done' || e.type === 'failed' || e.type === 'cancelled') && e.source === 'player');
  const nAfter = events.length;
  const backMs = await waitFor(() => Boolean(ownRunning(agent)) || since(nAfter).some((e) => e.event === 'task' && (e.type === 'started' || e.type === 'resumed') && e.source === 'self'), 45_000);
  const ownAfter = ownRunning(agent) ?? agent.tasks.arbiter.find((t) => t.slot === OWN_SLOT);
  const goalAfterRequest = agent.goals.current?.text ?? null;
  const gotLogs = Object.entries(tester.inventory.items().reduce<Record<string, number>>((m, it) => ((m[it.name] = (m[it.name] ?? 0) + it.count), m), {})).filter(([k]) => k.endsWith('_log')).reduce((n, [, c]) => n + c, 0);
  await sleep(5_000);

  stage('the bot restarts: it carries on with the same goal');
  const goalBeforeRestart = agent.goals.current ? { ...agent.goals.current } : null;
  agent.quit();
  await sleep(4_000);
  session = 2;
  const nRestart = events.length;
  agent = await start();
  const firstDecisionMs = await waitFor(() => since(nRestart).some((e) => e.event === 'mind_decision'), 30_000);
  const firstDecision = since(nRestart).find((e) => e.event === 'mind_decision') as (Ev & { goal: string | null; goalChange?: string }) | undefined;
  const ownAfterRestartMs = await waitFor(() => since(nRestart).some((e) => e.event === 'task' && e.type === 'started' && e.source === 'self'), 60_000);
  await sleep(5_000);
  const goalAfterRestart = agent.goals.current ? { ...agent.goals.current } : null;
  agent.quit(); tester.quit();
  await rcon.end();

  // ---- results ---------------------------------------------------------------------------------
  const logFile = `${stateDir}/goals.jsonl`;
  const goalLog = existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; goal: string; reason: string; at: string }) : [];
  const chosen = goalLog.filter((g) => g.type === 'chosen');
  const startWake = since(nRestart).find((e) => e.event === 'mind_wake' && e.kind === 'start');
  const backWake = since(nAfter - 5).find((e) => e.event === 'mind_wake' && String(e.text).includes('back to your own goal'));
  const decisions = events.filter((e) => e.event === 'mind_decision') as Array<Ev & { wakeMs: number; outcome: string; goal: string | null }>;
  const active = decisions.filter((d) => d.outcome === 'acted' || d.outcome === 'said').map((d) => d.wakeMs).sort((x, y) => x - y);
  const calls = events.filter((e) => e.event === 'model_call') as Array<Ev & { spentUsd: number; purpose: string }>;
  const spent = calls.filter((c) => c.session === 1).at(-1)?.spentUsd as number ?? 0;
  const spent2 = calls.filter((c) => c.session === 2).at(-1)?.spentUsd as number ?? 0;
  const goalSaid = goalAtAsk ?? firstGoal;
  const checks = {
    choseGoalAlone: Boolean(firstGoal && choseMs !== null),
    everyChoiceHasReason: chosen.length > 0 && chosen.every((g) => g.reason.trim().length > 0),
    saidGoalWhenAsked: Boolean(goalSaid && (shares(upTo, goalSaid.text) || shares(upTo, goalBeforeAsk))),
    saidWhyWhenAsked: Boolean(goalSaid && why && (shares(why, goalSaid.why) || shares(why, goalSaid.text))),
    requestWentFirst: reqStartMs !== null && !(ownWhileRequest && ownWhileRequest.state === 'running'),
    requestDone: reqEnd?.type === 'done',
    backToItsGoal: backMs !== null && Boolean(goalBeforeRequest && goalAfterRequest && sameGoal(goalBeforeRequest, goalAfterRequest)),
    remindedOfGoal: Boolean(backWake),
    goalCarriedAcrossRestart: Boolean(goalBeforeRestart && startWake && String(startWake.text).includes(goalBeforeRestart.text) && goalLog.some((g) => g.type === 'resumed')
      && (firstDecision?.goalChange === undefined || firstDecision.goalChange === 'done') && (!firstDecision?.goal || sameGoal(firstDecision.goal, goalBeforeRestart.text) || firstDecision.goalChange === 'done')),
    workedOnItAfterRestart: ownAfterRestartMs !== null,
  };
  const result = {
    run: runId, commit, dirty, provider: conf.provider.name, durationS: Math.round(at() / 1000),
    pass: Object.values(checks).every(Boolean), checks,
    firstGoal, choseMs, upTo, why, goalAtAsk: goalAtAsk?.text ?? null,
    request: { startedMs: reqStartMs, endedMs: reqEndMs, result: reqEnd?.type ?? null, reason: reqEnd?.reason ?? null, testerLogs: gotLogs, ownBefore: ownBefore?.goal ? String(ownBefore.id) : null, ownStateWhileRequest: ownWhileRequest?.state ?? null },
    back: { ms: backMs, ownTask: ownAfter ? { id: ownAfter.id, state: ownAfter.state, sameAsBefore: ownAfter.id === ownBefore?.id } : null, goalBefore: goalBeforeRequest, goalAfter: goalAfterRequest, wake: backWake?.text ?? null },
    restart: { goalBefore: goalBeforeRestart?.text ?? null, startWake: startWake?.text ?? null, firstDecisionMs, firstDecisionGoal: firstDecision?.goal ?? null, firstDecisionChange: firstDecision?.goalChange ?? null, ownTaskMs: ownAfterRestartMs, goalAfter: goalAfterRestart?.text ?? null },
    goalLog,
    mindDecisions: decisions.length, wakeToFirstActionMsP50: active.length ? active[Math.floor((active.length - 1) / 2)] : null, wakeToFirstActionMsMax: active.at(-1) ?? null,
    modelCalls: calls.length, spentUsd: +(spent + spent2).toFixed(4),
    said: events.filter((e) => e.event === 'say').map((e) => `${e.session}: ${e.message}`),
    ownTasks: events.filter((e) => e.event === 'task' && e.type === 'started' && e.source === 'self').map((e) => `${e.session}: ${e.goal}`),
  };
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(`artifacts/mind/goals-${runId}.json`, JSON.stringify({ ...result, events }, null, 2));
  if (process.argv.includes('--save')) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/goals-${runId}.json`, JSON.stringify(result, null, 2)); }
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

main().catch((err) => { console.error('GOALS ERROR', err); process.exit(1); });

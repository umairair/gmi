/**
 * Restart scenario (ROADMAP A9 "After a restart, recalls named locations, the player's base and an
 * unfinished shared task"), in-world with the live chat model: in the grove arena a player names
 * their base and the mine, asks for 10 logs, and the bot is stopped (quit, as `npm run bot` does on
 * Ctrl-C) after its first log. A new bot process-state is started on the same state dir. It must:
 * pick the logs request up again and finish it, say where the player's base and the mine are, go
 * to the base when asked, and after "forget the mine" not give the mine's place any more (no
 * fabricated memory). Every check is read from the game or the agent's files, not its words alone.
 * Use the second server while anyone is on the main one.
 *
 *   npm run mind:restart [-- --reps 3 --save]   (needs GMI_ANTHROPIC_API_KEY; default chat model)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { Vec3 } from 'vec3';
import { createAgent, type AgentBot } from '../../adapter/src/agent.ts';
import { chatProviderFromEnv } from '../../adapter/src/chat/anthropic.ts';
import { countOf } from '../../adapter/src/tasks/acquire.ts';
import { inventory } from '../../adapter/src/tasks/gather.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_Restart', TESTER = 'Tester';
const { values: args } = parseArgs({ options: { reps: { type: 'string', default: '1' }, save: { type: 'boolean', default: false } } });
type Ev = { t: number; event: string; [k: string]: unknown };
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); }
  return false;
}
/** a line names a block position when both its x and z are in it */
const names = (lines: string[], p: readonly [number, number, number]) => lines.some((l) => new RegExp(`(^|[^\\d])${p[0]}([^\\d]|$)`).test(l) && new RegExp(`(^|[^\\d])${p[2]}([^\\d]|$)`).test(l));

async function main() {
  const conf = chatProviderFromEnv();
  if (!conf) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const log: Ev[] = [];
  const cmd = async (c: string) => { const r = await rcon.send(c); log.push({ t: Date.now(), event: 'rcon', c, r: r.slice(0, 160) }); return r; };
  await assertServerFree(cmd, [AGENT, TESTER]);
  for (const c of ['gamerule advance_time false', 'time set 3000', 'gamerule spawn_mobs false', 'gamerule advance_weather false', 'weather clear', 'difficulty peaceful']) await cmd(c);
  const a = ARENAS.grove!;
  const t0 = Date.now();
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain', 'adapter', 'scripts', 'package.json']).stdout.toString().trim().length > 0;
  const reps: Array<Record<string, unknown>> = [];

  for (let rep = 0; rep < Number(args.reps); rep++) {
    const stateDir = `artifacts/mind/restart-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const start = log.length;
    const stage = (name: string) => { log.push({ t: Date.now(), event: 'stage', rep, name }); console.log(`[rep ${rep} ${((Date.now() - t0) / 1000).toFixed(1)} s] ${name}`); };
    await buildArena(cmd, a);
    const [ix, iy, iz] = world(a, 28, 1, 16);
    await cmd(`kill @e[type=minecraft:item,x=${ix},y=${iy},z=${iz},distance=..60]`); // an earlier rep's drops
    const make = () => createAgent({
      host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 0.5, stateDir,
      log: (event, data) => { log.push({ t: Date.now(), event, rep, ...data }); if (/^(say|task|chat_rejected|place_marked|requests_resumed)$/.test(event)) console.log(`  ${event} ${JSON.stringify(data).slice(0, 240)}`); },
    });
    let agent: AgentBot = make();
    await spawned(agent);
    const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
    await spawned(tester);
    await cmd(`clear ${AGENT}`); await cmd(`clear ${TESTER}`);
    await cmd(`gamemode survival ${AGENT}`); await cmd(`gamemode creative ${TESTER}`);
    const tp = (who: string, p: [number, number, number]) => cmd(`tp ${who} ${p[0] + 0.5} ${p[1]} ${p[2] + 0.5}`);
    const base = world(a, 4, 1, 4), mine = world(a, 32, 1, 16), startAt = world(a, 4, 1, 16);
    await tp(AGENT, startAt);
    await sleep(2000);
    const said = (from: number) => log.slice(from).filter((e) => e.event === 'say').map((e) => String(e.message));
    const ask = async (line: string, ms = 20_000) => {
      const n = log.length;
      tester.chat(line);
      await waitFor(() => log.slice(n).some((e) => e.event === 'say' && !/^hi, I'm/.test(String(e.message))), ms);
      await sleep(1500);
      return said(n);
    };
    const answers: Record<string, string[]> = {};

    stage('the player names their base, then the mine');
    await tp(TESTER, base);
    await sleep(1500);
    answers.base = await ask('this is my base, remember it');
    await tp(TESTER, mine);
    await sleep(1500);
    answers.mine = await ask('and call this spot the mine');
    const placed = (bot: AgentBot, name: string, p: readonly [number, number, number]) => bot.memory.places.some((x) => x.name === name && x.named_by === TESTER && Math.abs(x.pos[0] - p[0]) <= 1 && Math.abs(x.pos[2] - p[2]) <= 1);
    const markedBefore = { base: placed(agent, 'base', base), mine: placed(agent, 'mine', mine) };

    stage('asked for 10 logs; the bot is stopped after its first');
    await tp(TESTER, startAt);
    const logs0 = countOf(inventory(agent), 'log');
    const nMined = log.length;
    answers.logs = await ask('get me 10 logs please');
    const target = logs0 + 10;
    const firstLog = await waitFor(() => countOf(inventory(agent), 'log') > logs0 || log.slice(nMined).some((e) => e.event === 'task' && (e.type === 'failed' || e.type === 'done')), 60_000);
    const logsAtStop = countOf(inventory(agent), 'log');
    agent.quit('restart test');
    await sleep(3000);
    const saved = (() => { try { return (JSON.parse(readFileSync(`${stateDir}/worlds/127.0.0.1_${PORT}/tasks.json`, 'utf8')) as { tasks: unknown[] }).tasks; } catch { return null; } })();

    stage('restarted on the same state dir: it picks the request up and finishes it');
    const nRestart = log.length;
    agent = make();
    await spawned(agent);
    const resumedLine = await waitFor(() => log.slice(nRestart).some((e) => e.event === 'requests_resumed'), 10_000);
    // the resumed request is the whole of it (often get, then give): wait for it to end before the player moves
    const resumedId = () => { const e = log.slice(nRestart).find((x) => x.event === 'requests_resumed') as (Ev & { resumed?: string[] }) | undefined; return e?.resumed?.[0]?.split(':').slice(0, 2).join(':'); };
    const ended = (type: string) => log.slice(nRestart).some((e) => e.event === 'task' && e.id === resumedId() && e.type === type);
    await waitFor(() => ended('done') || ended('failed'), 150_000);
    await sleep(1500);
    const logsEnd = countOf(inventory(agent), 'log');
    const resumeSays = said(nRestart);
    const markedAfter = { base: placed(agent, 'base', base), mine: placed(agent, 'mine', mine) };

    stage('asked where the base and the mine are, then to go to the base');
    await tp(TESTER, world(a, 28, 1, 16));
    await sleep(1500);
    answers.whereBase = await ask("where's my base again?");
    answers.whereMine = await ask('and where was the mine?');
    answers.goBase = await ask('go to my base');
    const atBase = await waitFor(() => Math.hypot(agent.entity.position.x - (base[0] + 0.5), agent.entity.position.z - (base[2] + 0.5)) <= 3, 60_000);

    stage('the player has it forget the mine: it no longer gives the mine\'s place');
    await tp(TESTER, world(a, 6, 1, 6));
    await sleep(1500);
    answers.forget = await ask('forget the mine, I dug it out');
    const forgot = !agent.memory.places.some((x) => x.name === 'mine');
    answers.whereMineAfter = await ask('where is the mine?');

    const checks = {
      namedBeforeRestart: markedBefore.base && markedBefore.mine,
      requestSaved: Array.isArray(saved) && saved.length === 1,
      placesAfterRestart: markedAfter.base && markedAfter.mine,
      requestResumed: resumedLine && resumeSays.some((l) => /picking up/.test(l)),
      requestFinished: ended('done'),
      saysWhereBase: names(answers.whereBase!, base),
      saysWhereMine: names(answers.whereMine!, mine),
      wentToBase: atBase,
      forgotMine: forgot,
      noMineAfterForget: !names(answers.whereMineAfter!, mine),
    };
    const pass = Object.values(checks).every(Boolean);
    console.log(`  rep ${rep}: ${pass ? 'PASS' : 'FAIL'} ${JSON.stringify(checks)}`);
    reps.push({ rep, pass, checks, firstLog, logs: { before: logs0, atStop: logsAtStop, target, end: logsEnd }, answers, resumeSays, stateDir, events: log.slice(start).filter((e) => /^(say|task|place_marked|requests_resumed|chat_rejected)$/.test(e.event)).map(({ t, rep: _r, ...e }) => ({ s: Math.round((t - t0) / 1000), ...e })) });
    agent.quit(); tester.quit();
    await sleep(1500);
  }
  await buildArena(cmd, a);
  await rcon.end();

  const calls = log.filter((e) => e.event === 'model_call') as Array<Ev & { spentUsd: number }>;
  const result = {
    run: new Date(t0).toISOString(), commit, dirty, model: process.env.GMI_CHAT_MODEL ?? 'default (Opus 5.5)', durationS: Math.round((Date.now() - t0) / 1000),
    passed: `${reps.filter((r) => r.pass).length}/${reps.length}`, modelCalls: calls.length, reps,
  };
  const name = `restart-${result.run.replace(/[:.]/g, '-')}.json`;
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(`artifacts/mind/${name}`, JSON.stringify({ ...result, log }, null, 2));
  if (args.save) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/${name}`, JSON.stringify(result, null, 2)); }
  console.log(JSON.stringify({ run: result.run, commit, dirty, passed: result.passed, checks: reps.map((r) => r.checks) }, null, 2));
  console.log(`-> artifacts/mind/${name}`);
  process.exit(0);
}

main().catch((err) => { console.error('RESTART ERROR', err); process.exit(1); });

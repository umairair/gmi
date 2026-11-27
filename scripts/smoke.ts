/**
 * In-world smoke test against the disposable local server.
 * Starts the server if needed, joins the agent plus a scripted "Tester" player, and checks:
 *   join (with its AI join line) -> greet -> "come here" arrival -> "follow me" catch-up -> "stop"
 *   cancellation -> "are you a bot?" disclosure -> a two-step line ("come here then go to x z") run
 *   in order -> a model outage (told once, keeps obeying through the fallback) and recovery.
 * Chat goes through a scripted model (the keyword parser behind the model interface, switchable
 * down/up) so the model path and the outage run without a network or a key.
 * `--live` adds a last stage on the configured real model (AI_PLAYER_ANTHROPIC_API_KEY): paraphrased
 * requests from 10 blocks away, timing line -> the agent's first movement (the A5 latency criterion
 * end to end) and checking the right goal started. Costs a few model calls (well under $0.01).
 * Writes a machine-readable result to artifacts/smoke-<timestamp>.json. Exit code 0 = all passed.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { assertServerFree } from './harness-guard.ts';
import { createAgent } from '../adapter/src/agent.ts';
import { ScriptedProvider, type ModelProvider, type ModelRequest, type ModelResponse } from '../adapter/src/chat/gateway.ts';
import { chatProviderFromEnv } from '../adapter/src/chat/anthropic.ts';
import { parseFallback } from '../adapter/src/chat/fallback.ts';

const VERSION = '1.21.11';
const PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'Sol_Smoke'; // distinct from the playtest bot (Sol_AI)
const TESTER = 'Tester';
const ANCHOR = { x: 64, z: 7 }; // dry ground near world spawn for the pinned seed

type Check = { name: string; pass: boolean; ms: number; detail?: Record<string, unknown> };
const checks: Check[] = [];
const events: unknown[] = [];

async function waitFor(pred: () => boolean, timeoutMs: number, stepMs = 100): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return Date.now() - t0;
    await sleep(stepMs);
  }
  return null;
}

function spawned(bot: Bot): Promise<void> {
  return new Promise((resolve, reject) => {
    bot.once('spawn', () => resolve());
    bot.once('kicked', (r) => reject(new Error(`kicked: ${String(r)}`)));
    bot.once('error', reject);
  });
}

const dist = (a: Bot, b: Bot) => a.entity.position.distanceTo(b.entity.position);

async function main() {
  const start = spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' });
  if (start.status !== 0) throw new Error('server failed to start');

  const rcon = await Rcon.connect({
    host: '127.0.0.1',
    port: Number(process.env.MC_RCON_PORT ?? 25575),
    password: readFileSync('.local/rcon-password', 'utf8').trim(),
  });
  const cmd = async (c: string) => { const r = await rcon.send(c); events.push({ t: Date.now(), event: 'rcon', cmd: c, response: r }); return r; };
  await assertServerFree(cmd, [AGENT, TESTER], process.argv.includes('--allow-players'));

  /** Teleport a player onto dry surface near (x, z); spreadplayers rejects liquids, so try nearby spots. */
  const spreadTo = async (name: string, x: number, z: number) => {
    for (const [dx, dz] of [[0, 0], [4, 0], [0, 4], [-4, 0], [0, -4], [8, 8], [-8, 8], [8, -8], [-8, -8]] as const) {
      const r = await cmd(`spreadplayers ${x + dx} ${z + dz} 0 1 false ${name}`);
      if (r.startsWith('Spread')) return;
    }
    throw new Error(`could not place ${name} near ${x} ${z}`);
  };

  // the "model": the keyword parser's calls plus a short reply, or an error while it is down
  let modelUp = true;
  let live: ModelProvider | null = null; // the --live stage hands the same agent to the real model
  let scripted: ((req: ModelRequest) => ModelResponse) | null = null; // a stage's own answers
  const model = new ScriptedProvider((req) => {
    if (live) return live.complete(req);
    if (scripted) return scripted(req);
    if (!modelUp) throw new Error('scripted outage');
    const last = req.messages.at(-1)!.content.split('\n').at(-1)!;
    const line = last.slice(last.indexOf(': ') + 2);
    const calls = parseFallback(line, { self: AGENT, speaker: TESTER, players: [TESTER] });
    return { text: calls.length ? 'on it' : `hey ${TESTER}`, calls, usage: { inputTokens: 500, outputTokens: 20 } };
  });
  const said: Array<{ t: number; m: string }> = [];
  // the tester joins first, so it hears the agent's join line
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
  tester.on('chat', (u, m) => { if (u === AGENT) said.push({ t: Date.now(), m }); });
  let t0 = Date.now();
  await spawned(tester);
  const agent = createAgent({
    chatProvider: model,
    locomotion: process.env.LOCO === 'baseline' ? 'baseline' : 'ours',
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION,
    log: (event, data) => events.push({ t: Date.now(), event, ...data }),
  });
  await spawned(agent);
  checks.push({ name: 'join', pass: true, ms: Date.now() - t0, detail: { list: await cmd('list') } });
  const joinLine = await waitFor(() => said.some((x) => /an AI player/.test(x.m)), 5000);
  checks.push({ name: 'join_says_ai', pass: joinLine !== null, ms: joinLine ?? 5000, detail: { said: said.map((x) => x.m) } });
  // Players keep their logout position between runs; re-anchor the tester so every run starts on the same terrain.
  await spreadTo(TESTER, ANCHOR.x, ANCHOR.z);
  await sleep(1500); // let chunks arrive

  // Greet
  let greeted = false;
  tester.on('chat', (u, m) => { if (u === AGENT && m.toLowerCase().includes('hey')) greeted = true; });
  t0 = Date.now();
  tester.chat('hey');
  checks.push({ name: 'greet_reply', pass: (await waitFor(() => greeted, 5000)) !== null, ms: Date.now() - t0 });

  // Come here: put the agent ~12 blocks away on the surface, then call it over.
  const tp = tester.entity.position;
  await spreadTo(AGENT, Math.floor(tp.x) + 12, Math.floor(tp.z));
  await sleep(1500);
  const startDist = dist(agent, tester);
  let sprintSamples = 0, samples = 0, jumps = 0, wasJumping = false;
  const sampler = setInterval(() => {
    samples++;
    if (agent.controlState.sprint) sprintSamples++;
    if (agent.controlState.jump && !wasJumping) jumps++;
    wasJumping = agent.controlState.jump;
  }, 100);
  t0 = Date.now();
  tester.chat('come here');
  const arrived = await waitFor(() => dist(agent, tester) <= 3.5, 30000);
  clearInterval(sampler);
  checks.push({
    name: 'come_here', pass: arrived !== null, ms: Date.now() - t0,
    detail: { startDist: +startDist.toFixed(2), endDist: +dist(agent, tester).toFixed(2), sprintFraction: samples ? +(sprintSamples / samples).toFixed(2) : 0, jumps },
  });

  // Follow: start following, then move the tester ~15 blocks and check catch-up.
  tester.chat('follow me');
  await sleep(1000);
  const tp2 = tester.entity.position;
  await spreadTo(TESTER, Math.floor(tp2.x) - 15, Math.floor(tp2.z) + 5);
  const moved = await waitFor(() => dist(agent, tester) > 8, 3000);
  if (moved === null) throw new Error(`tester teleport did not separate players (dist ${dist(agent, tester).toFixed(2)})`);
  const followStartDist = dist(agent, tester);
  t0 = Date.now();
  const caught = await waitFor(() => dist(agent, tester) <= 4.5, 30000);
  checks.push({ name: 'follow_catch_up', pass: caught !== null, ms: Date.now() - t0, detail: { startDist: +followStartDist.toFixed(2), endDist: +dist(agent, tester).toFixed(2) } });

  // Stop: goal must clear and the agent must stop moving.
  t0 = Date.now();
  tester.chat('stop');
  const stopped = await waitFor(() => agent.locomotion.state !== 'moving' && agent.entity.velocity.x === 0 && agent.entity.velocity.z === 0, 3000);
  checks.push({ name: 'stop_cancels', pass: stopped !== null, ms: Date.now() - t0 });

  // Disclosure, and facing the speaker: turned away first, asked directly; within 0.5 s its yaw as
  // the server shows it to the tester points at the tester (20 deg), and it says it is an AI.
  // it still attends to the tester from the last exchange (idle gaze would turn it back), so clear that first
  agent.locomotion.attend(null);
  const cur = agent.entity.position;
  await cmd(`tp ${AGENT} ${cur.x.toFixed(2)} ${cur.y.toFixed(2)} ${cur.z.toFixed(2)} ${((Math.atan2(-(cur.x - tester.entity.position.x), cur.z - tester.entity.position.z) * 180) / Math.PI).toFixed(1)} 0`); // Minecraft yaw facing directly away
  await sleep(1500);
  const facingErr = () => {
    const seen = tester.players[AGENT]?.entity;
    if (!seen) return 180;
    const want = Math.atan2(-(tester.entity.position.x - seen.position.x), -(tester.entity.position.z - seen.position.z));
    return Math.abs(((seen.yaw - want + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * 180 / Math.PI;
  };
  const errBefore = facingErr();
  let n = said.length;
  t0 = Date.now();
  tester.chat('wait are you a bot?');
  const faced = await waitFor(() => facingErr() <= 20, 2000, 25);
  const disclosed = await waitFor(() => said.slice(n).some((x) => /\bAI\b/.test(x.m)), 5000);
  checks.push({ name: 'disclosure', pass: disclosed !== null, ms: Date.now() - t0, detail: { said: said.slice(n).map((x) => x.m) } });
  checks.push({ name: 'faces_speaker', pass: faced !== null && faced <= 500 && errBefore > 90, ms: faced ?? 2000, detail: { errBeforeDeg: +errBefore.toFixed(1), errAfterDeg: +facingErr().toFixed(1) } });

  // Two steps in one line: come to the tester, then go to a point 10 blocks on; in that order.
  await spreadTo(AGENT, Math.floor(tester.entity.position.x) + 12, Math.floor(tester.entity.position.z));
  await sleep(1500);
  const tq = tester.entity.position;
  const target = { x: Math.floor(tq.x) - 10, z: Math.floor(tq.z) };
  const atTarget = () => Math.hypot(agent.entity.position.x - (target.x + 0.5), agent.entity.position.z - (target.z + 0.5)) <= 1.8;
  const evStart = events.length;
  t0 = Date.now();
  tester.chat(`come here then go to ${target.x} ${target.z}`);
  type TaskLog = { event?: string; type?: string; goal?: string };
  const taskLog = () => (events.slice(evStart) as TaskLog[]).filter((e) => e.event === 'task');
  const seqDone = await waitFor(() => atTarget() && taskLog().some((e) => e.type === 'done' && e.goal?.startsWith(`go to ${target.x}`)), 45000);
  const seqEvents = taskLog().map((e) => `${e.type} ${e.goal}`);
  // the "come" step finished before the "go to" step started
  const iCame = seqEvents.indexOf(`done go to ${TESTER}`), iGo = seqEvents.findIndex((e) => e.startsWith(`started go to ${target.x}`));
  const cameFirst = iCame >= 0 && iGo > iCame;
  checks.push({ name: 'two_step_line', pass: seqDone !== null && cameFirst, ms: Date.now() - t0, detail: { cameFirst, endDistToTarget: +Math.hypot(agent.entity.position.x - target.x - 0.5, agent.entity.position.z - target.z - 0.5).toFixed(2), tasks: seqEvents } });

  // Outage: the model goes down. The agent says so once, keeps obeying through the fallback, and
  // says it is back when a call succeeds again (after the gateway's 5 s backoff).
  const DOWN = /can't reach my thinking/, BACK = /thinking straight again/;
  n = said.length;
  modelUp = false;
  t0 = Date.now();
  tester.chat('could you come over here');
  const cameInOutage = await waitFor(() => dist(agent, tester) <= 4, 30000);
  tester.chat('hey can you follow me please');
  await sleep(1500);
  const followingInOutage = agent.tasks.arbiter.tasks().some((t) => t.goal.kind === 'follow');
  const downNotices = said.slice(n).filter((x) => DOWN.test(x.m)).length;
  modelUp = true;
  await sleep(6000);
  const callsBefore = model.calls;
  tester.chat('could you stop for a sec');
  const recovered = await waitFor(() => said.slice(n).some((x) => BACK.test(x.m)), 5000);
  const stoppedAfter = await waitFor(() => !agent.tasks.arbiter.tasks().length, 3000);
  checks.push({
    name: 'model_outage', pass: cameInOutage !== null && followingInOutage && downNotices === 1 && recovered !== null && stoppedAfter !== null && model.calls > callsBefore,
    ms: Date.now() - t0, detail: { cameInOutage: cameInOutage !== null, followingInOutage, downNotices, recovered: recovered !== null, stoppedAfter: stoppedAfter !== null, said: said.slice(n).map((x) => x.m) },
  });

  // Role by natural language persists until changed: bodyguard through other requests (come,
  // stop: tasks end, the role doesn't), following closer; back to companion on request.
  await sleep(1000);
  const role = () => ({ role: agent.role, guarding: agent.tasks.guarding });
  const roleLog: Array<{ line: string; role: string; guarding: string | null }> = [];
  t0 = Date.now();
  for (const line of ['be my bodyguard', 'come here', 'stop', 'follow me']) {
    tester.chat(line);
    await sleep(1500);
    roleLog.push({ line, ...role() });
  }
  const followDist = agent.tasks.arbiter.tasks().map((t) => t.goal).find((g) => g.kind === 'follow');
  tester.chat('ok back to normal mode');
  await sleep(1500);
  roleLog.push({ line: 'ok back to normal mode', ...role() });
  const kept = roleLog.slice(0, 4).every((r) => r.role === 'bodyguard' && r.guarding === TESTER);
  const reverted = roleLog[4]!.role === 'companion' && roleLog[4]!.guarding === null;
  const closer = followDist?.kind === 'follow' && followDist.distance === 2;
  checks.push({ name: 'role_persists', pass: kept && reverted && closer, ms: Date.now() - t0, detail: { kept, reverted, bodyguardFollowDistance: followDist?.kind === 'follow' ? followDist.distance : null, roleLog } });

  // A gathering request in chat, end to end: two logs put down in sight, "get me 2 logs" -> it
  // chops them, picks them up and says it has them.
  {
    tester.chat('stop');
    await sleep(1200);
    const a = agent.entity.position.floored();
    // the tester stands off, or it picks up the agent's drops (a player beside the tree would)
    await spreadTo(TESTER, a.x - 8, a.z);
    await cmd(`fill ${a.x + 2} ${a.y} ${a.z - 1} ${a.x + 4} ${a.y + 2} ${a.z + 1} minecraft:air`);
    await cmd(`setblock ${a.x + 3} ${a.y - 1} ${a.z} minecraft:dirt`);
    await cmd(`fill ${a.x + 3} ${a.y} ${a.z} ${a.x + 3} ${a.y + 1} ${a.z} minecraft:oak_log`);
    await sleep(500);
    const logs = () => agent.inventory.items().filter((i) => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0);
    const testerLogs = () => tester.inventory.items().filter((i) => i.name.endsWith('_log')).reduce((k, i) => k + i.count, 0);
    const before = logs(), n0 = said.length, testerBefore = testerLogs(), testerDist = +dist(agent, tester).toFixed(2);
    t0 = Date.now();
    tester.chat('get me 2 logs');
    const got = await waitFor(() => logs() >= before + 2 && said.slice(n0).some((x) => x.m.startsWith('got it')), 30000);
    checks.push({ name: 'chat_get', pass: got !== null, ms: Date.now() - t0, detail: { logs: logs() - before, testerPickedUp: testerLogs() - testerBefore, testerDist, said: said.slice(n0).map((x) => x.m) } });

    // and hands one over: "give me a log" -> walks up, throws it, the tester picks it up (the rest are stored next)
    const tBefore = testerLogs(), n1 = said.length;
    t0 = Date.now();
    tester.chat('give me a log');
    const distBefore = +dist(agent, tester).toFixed(2), agentLogs = logs();
    let distAtThrow: number | null = null, agentAfterThrow: number | null = null;
    const watch = () => { if (distAtThrow === null && said.slice(n1).some((x) => x.m === 'here you go')) { distAtThrow = +dist(agent, tester).toFixed(2); agentAfterThrow = logs(); } };
    const given = await waitFor(() => { watch(); return testerLogs() >= tBefore + 1 && said.slice(n1).some((x) => x.m === 'here you go'); }, 20000);
    checks.push({ name: 'chat_give', pass: given !== null, ms: Date.now() - t0, detail: { testerGot: testerLogs() - tBefore, distBefore, distAtThrow, agentLogs, agentAfterThrow, agentAtEnd: logs(), drops: Object.values(agent.entities).filter((e) => e.name === 'item').map((e) => +e.position.distanceTo(tester.entity.position).toFixed(2)), said: said.slice(n1).map((x) => x.m) } });

    // a chest put down in sight: "put the logs in the chest" -> walks over, opens it, deposits them all
    const b = agent.entity.position.floored();
    await cmd(`fill ${b.x - 4} ${b.y} ${b.z - 1} ${b.x - 2} ${b.y + 2} ${b.z + 1} minecraft:air`);
    await cmd(`setblock ${b.x - 3} ${b.y - 1} ${b.z} minecraft:dirt`);
    await cmd(`fill ${b.x - 12} ${b.y - 3} ${b.z - 12} ${b.x + 12} ${b.y + 3} ${b.z + 12} minecraft:air replace minecraft:chest`); // only this chest in sight
    await cmd(`setblock ${b.x - 3} ${b.y} ${b.z} minecraft:chest`);
    await sleep(500);
    const held = logs(), n2 = said.length;
    t0 = Date.now();
    tester.chat('put the logs in the chest');
    const stored = await waitFor(() => held > 0 && logs() === 0 && said.slice(n2).some((x) => x.m === 'put them away'), 20000);
    await sleep(1000); // the server applies the last clicks on its next tick
    const inChest = await cmd(`data get block ${b.x - 3} ${b.y} ${b.z} Items`);
    checks.push({ name: 'chat_store', pass: stored !== null && inChest.includes('_log'), ms: Date.now() - t0, detail: { held, left: logs(), chest: inChest.slice(-120), said: said.slice(n2).map((x) => x.m) } });
    await cmd(`setblock ${b.x - 3} ${b.y} ${b.z} minecraft:air`); // leave the anchor as we found it
  }

  // a failed program is replanned once: the first program fails, the model is asked again with why, and its second one runs
  {
    const asked: string[] = [];
    const run = (body: unknown[]): ModelResponse => ({ text: '', calls: [{ name: 'act', args: { say: null, steps: [{ tool: 'run', program: { body } }] } }], usage: { inputTokens: 500, outputTokens: 20 } });
    scripted = (req) => {
      const last = req.messages.at(-1)!.content;
      asked.push(last);
      return /\[your program for this line failed\][^\n]*first_try/.test(last) ? run([{ op: 'say', text: 'second try worked' }]) : run([{ op: 'fail', reason: 'first try' }]);
    };
    const n = said.length;
    t0 = Date.now();
    tester.chat('sol do the tricky thing');
    const ok = await waitFor(() => said.slice(n).some((x) => x.m === 'second try worked'), 15000);
    await sleep(1000);
    const lines = said.slice(n).map((x) => x.m);
    checks.push({ name: 'replan_once', pass: ok !== null && asked.length === 2 && !lines.some((m) => /first.try/.test(m)), ms: Date.now() - t0, detail: { modelCalls: asked.length, said: lines } });
    scripted = null;
  }

  if (process.argv.includes('--live')) {
    // Live model, end to end: paraphrases (not the fast path) from 10 blocks away; time from the
    // line to the first visible movement, and the goal kinds that started.
    const conf = chatProviderFromEnv();
    if (!conf) throw new Error('--live needs AI_PLAYER_ANTHROPIC_API_KEY (env or .env.local)');
    live = conf.provider;
    tester.chat('ok back to normal mode');
    await sleep(2500);
    const runs: Array<{ line: string; source?: string; firstMoveMs: number | null; goals: string[]; said: string[] }> = [];
    for (const [line, want] of [
      ['yo sol could u wander over to me', ['come']],
      ['can you make your way to where i am standing', ['come']],
      ['hmm swing by me first and after that wander to TX TZ', ['come', 'goto']],
      ['sol head on over to TX TZ would ya', ['goto']],
      ['walk with me for a bit, wherever i go', ['follow']],
    ] as const) {
      tester.chat('stop');
      await sleep(800);
      await spreadTo(AGENT, Math.floor(tester.entity.position.x) + 10, Math.floor(tester.entity.position.z));
      await sleep(1500);
      const tq2 = tester.entity.position;
      const text = line.replace('TX', String(Math.floor(tq2.x) - 8)).replace('TZ', String(Math.floor(tq2.z) + 4));
      const p0 = agent.entity.position.clone();
      const ev0 = events.length, n0 = said.length;
      t0 = Date.now();
      tester.chat(text);
      // walking toward the tester (or the point) moves it; following an adjacent player may not, so
      // follow starts the tester walking away after the line
      if (want[0] === 'follow') { tester.setControlState('forward', true); tester.setControlState('sprint', false); }
      const moved2 = await waitFor(() => agent.entity.position.distanceTo(p0) > 0.3, 8000, 25);
      tester.clearControlStates();
      await sleep(want.length > 1 ? 6000 : 1500);
      const evs = events.slice(ev0) as Array<{ event?: string; type?: string; goal?: string; source?: string; actions?: Array<{ tool: string }> }>;
      const plan = evs.find((e) => e.event === 'chat_plan');
      runs.push({ line: text, source: plan?.source, firstMoveMs: moved2, goals: (plan?.actions ?? []).map((a) => a.tool), said: said.slice(n0).map((x) => x.m) });
    }
    tester.chat('stop');
    await sleep(1000);
    const ms = runs.map((r) => r.firstMoveMs ?? Infinity).sort((a, b) => a - b);
    const right = runs.filter((r, i) => r.source === 'model' && JSON.stringify(r.goals) === JSON.stringify([['come'], ['come'], ['come', 'goto'], ['goto'], ['follow']][i])).length;
    checks.push({
      name: 'live_model_lines', pass: right === runs.length && ms.every((m) => m <= 3000), ms: ms[Math.floor(ms.length / 2)]!,
      detail: { provider: conf.provider.name, right, n: runs.length, firstMoveMsP50: ms[Math.floor(ms.length / 2)], firstMoveMsMax: ms.at(-1), runs },
    });
  }

  agent.quit();
  tester.quit();
  await rcon.end();

  const result = {
    run: new Date().toISOString(), mcVersion: VERSION, node: process.version,
    pass: checks.every((c) => c.pass), checks, events,
  };
  mkdirSync('artifacts', { recursive: true });
  const file = `artifacts/smoke-${result.run.replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify(result, null, 2));
  for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name.padEnd(16)} ${c.ms}ms ${c.detail ? JSON.stringify(c.detail) : ''}`);
  console.log(`${result.pass ? 'SMOKE PASSED' : 'SMOKE FAILED'} -> ${file}`);
  process.exit(result.pass ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE ERROR', err);
  for (const e of events.slice(-8)) console.error('  event', JSON.stringify(e));
  process.exit(1);
});

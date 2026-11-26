/**
 * In-world smoke test against the disposable local server.
 * Starts the server if needed, joins the agent plus a scripted "Tester" player, and checks:
 *   join -> greet -> "come here" arrival -> "follow me" catch-up -> "stop" cancellation.
 * Writes a machine-readable result to artifacts/smoke-<timestamp>.json. Exit code 0 = all passed.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { assertServerFree } from './harness-guard.ts';
import { createAgent } from '../adapter/src/agent.ts';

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

  const agent = createAgent({
    locomotion: process.env.LOCO === 'baseline' ? 'baseline' : 'ours',
    host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION,
    log: (event, data) => events.push({ t: Date.now(), event, ...data }),
  });
  const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });

  let t0 = Date.now();
  await Promise.all([spawned(agent), spawned(tester)]);
  checks.push({ name: 'join', pass: true, ms: Date.now() - t0, detail: { list: await cmd('list') } });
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

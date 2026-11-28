/**
 * One-click founder playtest (the dashboard's "Start playtest" button, or `npm run playtest -- --player <name>`):
 *  1. refuse while a test harness holds the server;
 *  2. update a private checkout (.local/playtest/checkout, a detached git worktree) to the latest pushed code
 *     (origin/main), reinstalling dependencies only when package-lock.json changed. The runner's checkout and its
 *     uncommitted work are never touched;
 *  3. stop any running interactive bot (adapter/src/main.ts) and restart the test server (.local/server);
 *  4. start the bot from that checkout (cwd stays the repo root, so it keeps its memory in .local/agents and
 *     the chat key in .env.local);
 *  5. wait for the player to join (localhost, Minecraft 1.21.11), then put both in survival at the same fresh,
 *     untouched spot of the open world (spreadplayers far from spawn and the arenas) and set the player's spawn there.
 * Progress goes to .local/playtest/state.json (the dashboard shows it) and .local/playtest/playtest.log; the
 * bot's output to .local/playtest/bot.log. The bot keeps running when this script ends.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync, appendFileSync, renameSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Rcon } from 'rcon-client';

export const STEPS = [
  { id: 'check', label: 'Check the server is free' },
  { id: 'code', label: 'Update to the latest pushed code' },
  { id: 'server', label: 'Restart the test server' },
  { id: 'bot', label: 'Start the AI player' },
  { id: 'join', label: 'Wait for you to join' },
  { id: 'teleport', label: 'Meet in the open world' },
] as const;
export type StepId = (typeof STEPS)[number]['id'];
export interface PlaytestState {
  pid: number;
  player: string;
  bot: string;
  startedAt: string;
  updatedAt: string;
  step: StepId | 'done' | 'failed';
  steps: { id: StepId; label: string; status: 'pending' | 'running' | 'done' | 'failed'; detail?: string }[];
  commit?: string;          // short hash of the code the bot runs
  commitSubject?: string;
  botPid?: number;
  location?: { x: number; y: number; z: number };
  error?: string;
}

/** Minecraft player names: 3-16 of letters, digits and underscore (also keeps RCON commands well-formed). */
export const validName = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(s);

/** A fresh spot far from spawn and the arenas: 1500-4000 blocks out in a random direction. */
export function pickSpot(rand = Math.random): { x: number; z: number } {
  const a = rand() * 2 * Math.PI, d = 1500 + rand() * 2500;
  return { x: Math.round(Math.cos(a) * d), z: Math.round(Math.sin(a) * d) };
}

/** Names from an RCON `list` reply: "There are 2 of a max of 8 players online: a, b". */
export const onlineNames = (reply: string) => (reply.split(':')[1] ?? '').replace(/§./g, '').split(',').map((s) => s.trim()).filter(Boolean);

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(process.env.RUNNER_ROOT ?? join(HERE, '..'));
const DIR = join(ROOT, '.local/playtest');
const CHECKOUT = join(DIR, 'checkout');
const STATE = join(DIR, 'state.json');
const LOG = join(DIR, 'playtest.log');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { values } = parseArgs({ options: { player: { type: 'string', default: process.env.PLAYTEST_PLAYER ?? 'umairforce' }, bot: { type: 'string', default: process.env.BOT_NAME ?? 'GMI_Alpha' }, 'join-timeout-min': { type: 'string', default: '10' } } });
  const player = values.player!, bot = values.bot!;
  if (!validName(player) || !validName(bot)) throw new Error(`not a Minecraft name: ${!validName(player) ? player : bot}`);
  mkdirSync(DIR, { recursive: true });
  const st: PlaytestState = {
    pid: process.pid, player, bot, startedAt: new Date().toISOString(), updatedAt: '', step: 'check',
    steps: STEPS.map((s) => ({ ...s, status: 'pending' as const })),
  };
  const save = () => { st.updatedAt = new Date().toISOString(); writeFileSync(STATE + '.tmp', JSON.stringify(st, null, 1)); renameSync(STATE + '.tmp', STATE); };
  const log = (m: string) => { const l = `${new Date().toISOString().slice(11, 19)}  ${m}`; appendFileSync(LOG, l + '\n'); console.log(l); };
  const step = (id: StepId, detail?: string) => {
    for (const s of st.steps) if (s.status === 'running') s.status = 'done';
    const s = st.steps.find((x) => x.id === id)!; s.status = 'running'; s.detail = detail; st.step = id; save(); log(`${s.label}${detail ? `: ${detail}` : ''}`);
  };
  const detail = (d: string) => { const s = st.steps.find((x) => x.id === st.step); if (s) s.detail = d; save(); log(`  ${d}`); };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (existsSync(STATE)) renameSync(STATE, STATE + '.prev');
  writeFileSync(LOG, '');
  save();
  try {
    // 1. A harness run owns the server until it ends.
    step('check');
    const lock = join(ROOT, '.local/movement-harness.lock');
    if (existsSync(lock)) {
      const pid = Number(readFileSync(lock, 'utf8').trim().split(/\s/)[0]);
      if (pid && (() => { try { process.kill(pid, 0); return true; } catch { return false; } })()) throw new Error(`a test harness is using the server (pid ${pid}); try again when it finishes`);
    }

    // 2. Latest pushed code in a private checkout.
    step('code', 'fetching origin/main');
    git('fetch', '--quiet', 'origin', 'main');
    if (!existsSync(join(CHECKOUT, '.git'))) { git('worktree', 'prune'); git('worktree', 'add', '--detach', '--force', CHECKOUT, 'origin/main'); }
    else execFileSync('git', ['checkout', '--detach', '--force', 'origin/main'], { cwd: CHECKOUT, stdio: 'ignore' });
    st.commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: CHECKOUT, encoding: 'utf8' }).trim();
    st.commitSubject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: CHECKOUT, encoding: 'utf8' }).trim();
    const lockHash = createHash('sha1').update(readFileSync(join(CHECKOUT, 'package-lock.json'))).digest('hex');
    const hashFile = join(DIR, 'deps-hash');
    if (!existsSync(join(CHECKOUT, 'node_modules')) || (existsSync(hashFile) ? readFileSync(hashFile, 'utf8') : '') !== lockHash) {
      detail(`${st.commit}: installing dependencies`);
      const r = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: CHECKOUT, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`npm ci failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
      writeFileSync(hashFile, lockHash);
    }
    detail(`${st.commit} ${st.commitSubject}`);

    // 3. Old bots off, server restarted. Hold the harness lock until the bot is in, so no test starts mid-restart
    // (once the player is online, harnesses refuse anyway: scripts/harness-guard.ts).
    if (!process.env.MC_SERVER_DIR) writeFileSync(lock, String(process.pid));
    process.on('exit', () => { try { if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock); } catch { /* gone */ } });
    step('server', 'stopping the AI player and the server');
    // Every interactive bot is on the main test server, which is being restarted (they'd be kicked anyway);
    // on another server (MC_SERVER_DIR, e.g. a test of this script) only the previous playtest's bot is stopped.
    const prev = (() => { try { return (JSON.parse(readFileSync(STATE + '.prev', 'utf8')) as PlaytestState).botPid; } catch { return undefined; } })();
    const old = process.env.MC_SERVER_DIR
      ? (prev ? [prev] : [])
      : spawnSync('pgrep', ['-f', 'adapter/src/main.ts'], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter((p) => p && p !== process.pid);
    for (const p of old) try { process.kill(p, 'SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 10 && old.some((p) => { try { process.kill(p, 0); return true; } catch { return false; } }); i++) await sleep(500);
    for (const p of old) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ }
    const server = (cmd: string) => { const r = spawnSync('bash', [join(ROOT, 'scripts/server.sh'), cmd], { cwd: ROOT, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`server ${cmd} failed: ${(r.stdout + r.stderr).trim().split('\n').slice(-3).join(' ')}`); };
    server('stop');
    detail('starting the server (about 20 s)');
    server('start');

    // 4. The bot, from the fresh checkout, with the repo root as its working directory.
    step('bot', `starting ${bot} on ${st.commit}`);
    const out = openSync(join(DIR, 'bot.log'), 'w');
    const child = spawn(join(CHECKOUT, 'node_modules/.bin/tsx'), [join(CHECKOUT, 'adapter/src/main.ts')], { cwd: ROOT, env: { ...process.env, BOT_NAME: bot }, detached: true, stdio: ['ignore', out, out] });
    child.unref();
    st.botPid = child.pid; save();
    const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync(join(ROOT, '.local/rcon-password'), 'utf8').trim() });
    const cmd = (c: string) => rcon.send(c);
    const online = async () => onlineNames(await cmd('list'));
    for (let i = 0; !(await online()).includes(bot); i++) {
      if (i > 90) throw new Error(`${bot} did not join within 90 s (see .local/playtest/bot.log)`);
      try { process.kill(child.pid!, 0); } catch { throw new Error(`${bot} exited while starting (see .local/playtest/bot.log)`); }
      await sleep(1000);
    }
    try { if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock); } catch { /* gone */ }

    // 5. The player joins; then both meet at a fresh spot.
    step('join', `join localhost (Minecraft 1.21.11) as ${player}`);
    const deadline = Date.now() + Number(values['join-timeout-min']) * 60_000;
    while (!(await online()).includes(player)) {
      if (Date.now() > deadline) throw new Error(`${player} did not join within ${values['join-timeout-min']} min; ${bot} is still online, click Start playtest again to retry`);
      await sleep(2000);
    }
    step('teleport');
    await sleep(2000); // let the client finish loading in
    const posOf = async (n: string) => {
      const m = (await cmd(`data get entity ${n} Pos`)).match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
      return m ? { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])), z: Math.round(Number(m[3])) } : null;
    };
    // spreadplayers finds the surface (not in fluid or a tree) near the spot; judge success by where the player is.
    for (let tries = 0; tries < 4 && !st.location; tries++) {
      const { x, z } = pickSpot();
      await cmd(`spreadplayers ${x} ${z} 0 16 false ${player}`);
      const at = await posOf(player);
      if (at && Math.hypot(at.x - x, at.z - z) < 40) st.location = at; else detail(`no safe ground near ${x} ${z}, trying elsewhere`);
    }
    if (!st.location) throw new Error('could not find safe ground for the meeting spot');
    await cmd(`gamemode survival ${player}`); await cmd(`gamemode survival ${bot}`);
    await cmd(`tp ${bot} ${player}`);
    await cmd(`execute at ${player} run spawnpoint ${player} ~ ~ ~`);
    await cmd(`tellraw ${player} {"text":"Playtest: ${bot} runs ${st.commit}. You both start here; your spawn point is set here.","color":"green"}`);
    await rcon.end();
    for (const s of st.steps) if (s.status === 'running') s.status = 'done';
    st.step = 'done'; save();
    log(`ready at ${st.location ? `${st.location.x} ${st.location.y} ${st.location.z}` : 'the meeting spot'}`);
  } catch (e) {
    for (const s of st.steps) if (s.status === 'running') { s.status = 'failed'; }
    st.step = 'failed'; st.error = (e as Error).message; save();
    log(`FAILED: ${st.error}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

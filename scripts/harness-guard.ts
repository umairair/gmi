import { spawnSync } from 'node:child_process';

/**
 * Test harnesses log their own bots in and teleport them around the world. They must never run
 * while someone is playing: a bot with the same name kicks the playtest bot ("logged in from
 * another location"), and arena rebuilds or teleports would disturb the player. Harness bots
 * have their own names; this check refuses to start when anyone else is online.
 */
export async function assertServerFree(cmd: (c: string) => Promise<string>, ownNames: string[], allow = false): Promise<void> {
  const r = await cmd('list');
  const names = (r.split(':')[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const others = names.filter((n) => !ownNames.includes(n));
  if (others.length && !allow) {
    throw new Error(`players online (${others.join(', ')}): not running tests during a playtest. Stop the bot / leave the server, or pass --allow-players.`);
  }
}

/**
 * A Mac with its lid closed on battery sleeps whatever `caffeinate -i` asserts: the server and bot
 * freeze while wall time runs, so every long run comes back `invalid:machine_slept` (2026-11-29 and
 * 2026-11-30, five runs). Refuse up front instead of spending 10 minutes on it. Not macOS: no check.
 */
export function assertCanStayAwake(): void {
  if (process.platform !== 'darwin') return;
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' }).stdout ?? '';
  const battery = /Battery Power/.test(run('pmset', ['-g', 'batt']));
  const lidClosed = /"AppleClamshellState" = Yes/.test(run('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1']));
  if (battery && lidClosed) throw new Error('this Mac is on battery with its lid closed, so it will sleep mid-run and the run would be invalid: plug it in or open the lid (and run under caffeinate -i)');
}

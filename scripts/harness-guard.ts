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

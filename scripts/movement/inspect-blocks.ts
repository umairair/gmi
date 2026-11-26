/** Print blocks around a position as the client sees them: npx tsx scripts/movement/inspect-blocks.ts x y z [r] */
import mineflayer from 'mineflayer';
import { Vec3 } from 'vec3';
const [x, y, z, r = 1] = process.argv.slice(2).map(Number) as [number, number, number, number?];
const bot = mineflayer.createBot({ host: '127.0.0.1', port: 25565, username: 'Inspector', version: '1.21.11', auth: 'offline' });
bot.once('spawn', async () => {
  const { Rcon } = await import('rcon-client');
  const fs = await import('node:fs');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: 25575, password: fs.readFileSync('.local/rcon-password', 'utf8').trim() });
  await rcon.send(`gamemode spectator Inspector`);
  await rcon.send(`tp Inspector ${x} ${y! + 6} ${z}`);
  await bot.waitForTicks(40);
  for (let dy = 2; dy >= -2; dy--) for (let dx = -r!; dx <= r!; dx++) for (let dz = -r!; dz <= r!; dz++) {
    const b = bot.blockAt(new Vec3(Math.floor(x!) + dx, Math.floor(y!) + dy, Math.floor(z!) + dz));
    if (b && b.name !== 'air') console.log(dx, dy, dz, b.name, b.boundingBox, JSON.stringify(b.shapes), JSON.stringify(b.getProperties()));
  }
  await rcon.end(); bot.quit(); process.exit(0);
});

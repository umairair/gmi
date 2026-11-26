/** One-shot RCON helper for the disposable server: `npx tsx scripts/rcon.ts "<command>" ...` */
import { readFileSync } from 'node:fs';
import { Rcon } from 'rcon-client';

const rcon = await Rcon.connect({
  host: '127.0.0.1',
  port: Number(process.env.MC_RCON_PORT ?? 25575),
  password: readFileSync('.local/rcon-password', 'utf8').trim(),
});
for (const c of process.argv.slice(2)) console.log(`> ${c}\n${await rcon.send(c)}`);
await rcon.end();

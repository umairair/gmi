/**
 * What an agent remembers, per world, for the user to look at and delete (ROADMAP A9 "Memory stored
 * locally, per world, inspectable and deletable by the user"). Reads and edits the agent's state
 * dir (`.local/agents/<name>/worlds/<server>/`: `seen.json` places, blocks seen, sightings, deaths and players;
 * `tasks.json` a player's unfinished requests). Each record names the agent that kept it and when.
 *
 *   npm run memory                                  list every world's memory for GMI_Alpha
 *   npm run memory -- --agent GMI_Beta --world localhost_25565
 *   npm run memory -- forget place base [--player Steve]   a named place (any player's, unless --player)
 *   npm run memory -- forget block iron             remembered blocks whose name contains it
 *   npm run memory -- forget player Steve           where it saw them and what passed between you
 *   npm run memory -- forget sighting zombie        threats and villagers seen (mobs, lava, drops) whose kind contains it
 *   npm run memory -- forget deaths | tasks | world everything of that kind (world: the whole folder)
 *
 * Stop the bot first: a running bot keeps its memory in RAM and writes it back on its next save.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Death, Person, Place, Seen, Sighting } from '../adapter/src/act/memory.ts';
import { placeName } from '../adapter/src/act/memory.ts';
import type { SavedRequests } from '../adapter/src/agent.ts';

const { values: o, positionals: pos } = parseArgs({ allowPositionals: true, options: { agent: { type: 'string', default: process.env.BOT_NAME ?? 'GMI_Alpha' }, world: { type: 'string' }, player: { type: 'string' }, dir: { type: 'string' } } });
const root = join(o.dir ?? `.local/agents/${o.agent}`, 'worlds');
interface Mem { seen?: Seen[]; deaths?: Death[]; people?: Record<string, Person>; places?: Place[]; sightings?: Sighting[] }
const when = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 16);
const readJson = <T>(f: string, d: T): T => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as T : d);

if (!existsSync(root)) { console.log(`no memory yet for ${o.agent} (${root})`); process.exit(0); }
const worlds = o.world ? [o.world] : readdirSync(root);
const [cmd = 'list', kind, ...rest] = pos;
const what = rest.join(' ');

for (const w of worlds) {
  const dir = join(root, w), seenFile = join(dir, 'seen.json'), tasksFile = join(dir, 'tasks.json');
  if (!existsSync(dir)) { console.log(`no world ${w} under ${root}`); continue; }
  const m = readJson<Mem>(seenFile, {}), saved = readJson<Partial<SavedRequests>>(tasksFile, {}), tasks = saved.tasks ?? [];
  if (cmd === 'list') {
    console.log(`\n== ${w} (${dir})`);
    console.log(`places (${m.places?.length ?? 0}):`);
    for (const p of m.places ?? []) console.log(`  ${p.name} at ${p.pos.join(' ')} ${p.dim}, named by ${p.named_by ?? p.by} ${when(p.at)}, kept by ${p.by}`);
    const kinds = new Map<string, number>();
    for (const s of m.seen ?? []) kinds.set(s.block, (kinds.get(s.block) ?? 0) + 1);
    console.log(`blocks seen (${m.seen?.length ?? 0}): ${[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
    const last = (m.seen ?? []).reduce((a, s) => Math.max(a, s.last), 0);
    if (last) console.log(`  last seen ${when(last)}, by ${[...new Set((m.seen ?? []).map((s) => s.by))].join(', ')}`);
    console.log(`sightings (${m.sightings?.length ?? 0}):`);
    for (const t of m.sightings ?? []) console.log(`  ${t.kind}${t.most > 1 ? ` x${t.most}` : ''}${t.depth ? ` depth ${t.depth}` : ''} at ${t.pos.join(' ')} ${t.dim}, first ${when(t.first)}, last ${when(t.last)} (${t.by})`);
    console.log(`deaths (${m.deaths?.length ?? 0}):`);
    for (const d of m.deaths ?? []) console.log(`  ${d.pos.join(' ')} ${d.dim} ${d.cause ?? 'unknown'} ${when(d.at)} (${d.by})`);
    console.log(`players (${Object.keys(m.people ?? {}).length}):`);
    for (const [name, p] of Object.entries(m.people ?? {})) console.log(`  ${name}: last seen ${p.last ? `at ${p.last.pos.join(' ')} ${when(p.last.at)}` : 'never'}; ${p.dealings.length} dealings${p.dealings.length ? `, latest "${p.dealings.at(-1)!.what}" ${when(p.dealings.at(-1)!.at)}` : ''}`);
    console.log(`unfinished requests (${tasks.length})${saved.at ? `, kept by ${saved.by} ${when(saved.at)}` : ''}:`);
    for (const t of tasks) console.log(`  ${t.id} for ${t.requester ?? '?'}: ${JSON.stringify(t.goal).slice(0, 120)}`);
    continue;
  }
  if (cmd !== 'forget') { console.error(`unknown command ${cmd} (list | forget)`); process.exit(2); }
  let n = 0;
  const save = () => writeFileSync(seenFile, JSON.stringify(m));
  switch (kind) {
    case 'place': {
      const name = placeName(what), before = m.places?.length ?? 0;
      m.places = (m.places ?? []).filter((p) => !(p.name === name && (!o.player || p.named_by === o.player)));
      n = before - m.places.length; save(); break;
    }
    case 'block': {
      const k = what.toLowerCase().replace(/\s+/g, '_'), before = m.seen?.length ?? 0;
      if (!k) { console.error('forget block <kind>'); process.exit(2); }
      m.seen = (m.seen ?? []).filter((s) => !s.block.includes(k));
      n = before - m.seen.length; save(); break;
    }
    case 'sighting': {
      const k = what.toLowerCase().replace(/\s+/g, '_'), before = m.sightings?.length ?? 0;
      if (!k) { console.error('forget sighting <kind>'); process.exit(2); }
      m.sightings = (m.sightings ?? []).filter((t) => !t.kind.includes(k));
      n = before - m.sightings.length; save(); break;
    }
    case 'player': {
      if (m.people?.[what]) { delete m.people[what]; n = 1; }
      m.places = (m.places ?? []).filter((p) => p.named_by !== what || (n++, false));
      save(); break;
    }
    case 'deaths': n = m.deaths?.length ?? 0; m.deaths = []; save(); break;
    case 'tasks': n = tasks.length; writeFileSync(tasksFile, JSON.stringify({ ...saved, tasks: [] })); break;
    case 'world': rmSync(dir, { recursive: true, force: true }); console.log(`deleted ${dir}`); continue;
    default: console.error('forget place <name> | block <kind> | sighting <kind> | player <name> | deaths | tasks | world'); process.exit(2);
  }
  console.log(`${w}: forgot ${n} ${kind} record(s)${what ? ` matching "${what}"` : ''}`);
}

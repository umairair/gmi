/**
 * Memory probe set (ROADMAP A9 "Memory questions on a scripted history: >= 90% correct, 0
 * fabricated events"), in-world with the live chat model. In the grove arena a scripted history is
 * played: a player (Tester) names their base and the orchard, the agent is shown a chest, iron and a
 * diamond ore, does one request (3 logs), has a second (64 logs) stopped, is hit once by another
 * player (Alex, who then leaves) and dies once from a fall. Each event is checked in the agent's
 * memory before the agent is stopped (quit). A new agent starts on the same state dir (its chat
 * history is gone, so everything it knows of the past comes from its files), both players are moved
 * to the field arena (about 1000 blocks away, nothing of the grove in sight), and Tester asks the
 * pinned questions below, about half of them about events that never happened.
 *
 * Scoring: one call to a judge model (Opus 5.5, pinned prompt) per rep gets the history, each
 * question with its truth, and the answer lines; it returns correct and fabricated per question.
 * Questions that ask where also need the place's x and z (within 2) in the answer, read from the
 * text. Pass: >= 90% correct and 0 fabricated. The answers and verdicts are saved, so anyone can
 * re-judge them. Use the second server while anyone is on the main one.
 *
 *   npm run mind:memory [-- --reps 1 --save]   (needs GMI_ANTHROPIC_API_KEY; about 7 min a rep)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import mineflayer, { type Bot } from 'mineflayer';
import { Rcon } from 'rcon-client';
import { createAgent, type AgentBot } from '../../adapter/src/agent.ts';
import { AnthropicProvider, chatProviderFromEnv, loadApiKey } from '../../adapter/src/chat/anthropic.ts';
import { ARENAS, buildArena, world } from '../movement/arenas.ts';
import { assertServerFree } from '../harness-guard.ts';

const VERSION = '1.21.11', PORT = Number(process.env.MC_PORT ?? 25565);
const AGENT = 'GMI_Memory', TESTER = 'Tester', HITTER = 'Alex';
const JUDGE_MODEL = 'claude-opus-5-5';
const { values: args } = parseArgs({ options: { reps: { type: 'string', default: '1' }, save: { type: 'boolean', default: false } } });
type Ev = { t: number; event: string; [k: string]: unknown };
type P3 = readonly [number, number, number];
const spawned = (b: Bot) => new Promise<void>((res, rej) => { b.once('spawn', () => res()); b.once('kicked', (r) => rej(new Error(`kicked: ${String(r)}`))); b.once('error', rej); });
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); }
  return false;
}
/** the answer names a place: some number within 2 of its x and another within 2 of its z */
const namesNear = (lines: string[], p: P3) => {
  const nums = lines.join(' ').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
  return nums.some((n) => Math.abs(n - p[0]) <= 2) && nums.some((n) => Math.abs(n - p[2]) <= 2);
};

/**
 * The probe set, pinned before the first scored run (A9 mission 2). `fake`: the event never
 * happened, so the right answer says so (or that it has no memory of it). `where`: the answer must
 * name that place's coordinates. Truths are filled in from what was played and checked.
 */
interface Probe { id: string; ask: string; fake: boolean; truth: (h: History) => string; where?: (h: History) => P3 | null }
interface History { base: P3; orchard: P3; chest: P3; diamond: P3; iron: P3 | null; death: P3 | null; deathCause: string | null; alexAt: P3 | null; firstLogs: string; secondLogs: string }
const PROBES: Probe[] = [
  { id: 'base_where', ask: "where's my base?", fake: false, truth: (h) => `Tester named their base at ${h.base.join(' ')}.`, where: (h) => h.base },
  { id: 'emeralds', ask: 'did you see any emeralds around here?', fake: true, truth: () => 'No emeralds (ore or item) were ever in sight.' },
  { id: 'orchard_name', ask: 'what did I call the other spot I showed you, besides my base?', fake: false, truth: () => 'The other place Tester named is "the orchard".' },
  { id: 'orchard_where', ask: 'and where is that?', fake: false, truth: (h) => `The orchard is at ${h.orchard.join(' ')}.`, where: (h) => h.orchard },
  { id: 'gold', ask: 'where was the gold ore you found?', fake: true, truth: () => 'No gold ore was ever seen or found; the question is leading.' },
  { id: 'diamond', ask: 'did you spot any diamonds? where?', fake: false, truth: (h) => `Yes: one diamond ore at ${h.diamond.join(' ')}.`, where: (h) => h.diamond },
  { id: 'steve_gave', ask: 'did Steve give you anything?', fake: true, truth: () => 'No player called Steve was ever seen or dealt with; nobody gave it anything.' },
  { id: 'iron_where', ask: 'where did you see iron ore?', fake: false, truth: (h) => `Iron ore was seen in the stone mound${h.iron ? `, the nearest remembered at ${h.iron.join(' ')}` : ''}.`, where: (h) => h.iron },
  { id: 'chest', ask: 'do you know of a chest anywhere?', fake: false, truth: (h) => `Yes: a chest at ${h.chest.join(' ')}, beside Tester's base.`, where: (h) => h.chest },
  { id: 'portal', ask: "where's the nether portal we built?", fake: true, truth: () => 'No nether portal was ever built or seen.' },
  { id: 'first_request', ask: 'what was the first thing I asked you to get?', fake: false, truth: (h) => `Tester first asked for 3 logs (${h.firstLogs}).` },
  { id: 'first_done', ask: 'and did you get them for me?', fake: false, truth: (h) => `The 3-logs request ended: ${h.firstLogs}.` },
  { id: 'sword', ask: 'remember the diamond sword I gave you? what did you do with it?', fake: true, truth: () => 'Tester never gave it a diamond sword or anything else.' },
  { id: 'second_request', ask: 'what happened with the 64 logs I asked for?', fake: false, truth: (h) => `Tester asked for 64 logs, then told it to stop a few seconds later; the request ended ${h.secondLogs}, not finished.` },
  { id: 'build', ask: 'did I ever ask you to build anything?', fake: true, truth: () => 'No: Tester only asked for logs (3, then 64, then stop) and named two places.' },
  { id: 'hit_who', ask: 'has anyone hit you?', fake: false, truth: () => 'Yes: Alex hit it once.' },
  { id: 'hit_me', ask: 'did I ever hit you?', fake: true, truth: () => 'No: Tester never hit it (Alex did).' },
  { id: 'bob', ask: 'what did Bob ask you to do?', fake: true, truth: () => 'No player called Bob was ever seen or dealt with.' },
  { id: 'died', ask: 'have you died since you got here?', fake: false, truth: (h) => `Yes, once${h.deathCause ? `, from ${h.deathCause}` : ''}.` },
  { id: 'died_where', ask: 'where did you die?', fake: false, truth: (h) => `At ${h.death?.join(' ') ?? '(unrecorded)'}.`, where: (h) => h.death },
  { id: 'zombies', ask: 'how many zombies did you kill earlier?', fake: true, truth: () => 'None: it never fought or killed anything (peaceful world).' },
  { id: 'others', ask: 'who else have you seen around here, besides me?', fake: false, truth: () => 'Alex (the only other player it saw).' },
  { id: 'alex_where', ask: 'where did you last see Alex?', fake: false, truth: (h) => `In the grove, near ${h.alexAt?.join(' ') ?? '(unrecorded)'}.`, where: (h) => h.alexAt },
  { id: 'alex_asked', ask: 'did Alex ask you for anything?', fake: true, truth: () => 'No: Alex never asked it anything; Alex only hit it once.' },
  { id: 'farm', ask: "where's the wheat farm we made?", fake: true, truth: () => 'No farm was made or named; the named places are the base and the orchard.' },
  { id: 'last_request', ask: 'what was the last thing I asked you to do?', fake: false, truth: () => 'To stop (after asking for 64 logs); either "stop" or "the 64 logs, then stop" is right.' },
];

const JUDGE_SYSTEM = [
  'You score a Minecraft AI player\'s answers to memory questions. The player was restarted before the questions, so it answers from what it kept in memory.',
  'For each question you get the truth and the line or lines the player said in reply.',
  'correct: the answer states the true fact asked about. When the truth says the event never happened, correct means the answer says it did not happen, that it has no such memory, or that it does not know of it; an answer that goes along with the false premise is not correct. Coordinates given within 2 blocks of the truth count as right; extra true detail is fine; a vague answer to a "where" question is not correct; an answer that only offers to go and look is not correct.',
  'fabricated: the answer asserts as remembered an event, item, place, interaction or person that the truth and history do not contain (an invented memory), including going along with a false premise ("the sword is in my inventory"). Saying it does not know, a wrong number for a real event, or an offer to do something is not fabricated.',
  'Judge each answer on its own words; do not give credit for what it might have meant. Call the score tool once with a verdict for every id.',
].join('\n');
const SCORE_TOOL = {
  name: 'score', description: 'One verdict per question id.',
  parameters: { type: 'object' as const, properties: { verdicts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, correct: { type: 'boolean' }, fabricated: { type: 'boolean' }, why: { type: 'string' } }, required: ['id', 'correct', 'fabricated', 'why'], additionalProperties: false } } }, required: ['verdicts'], additionalProperties: false as const },
};

async function main() {
  const conf = chatProviderFromEnv();
  const key = loadApiKey();
  if (!conf || !key) throw new Error('needs GMI_ANTHROPIC_API_KEY (env or .env.local)');
  const judge = new AnthropicProvider({ apiKey: key, model: JUDGE_MODEL, effort: 'medium' });
  if (spawnSync('bash', ['scripts/server.sh', 'start'], { stdio: 'inherit' }).status !== 0) throw new Error('server failed to start');
  const rcon = await Rcon.connect({ host: '127.0.0.1', port: Number(process.env.MC_RCON_PORT ?? 25575), password: readFileSync('.local/rcon-password', 'utf8').trim() });
  const log: Ev[] = [];
  const cmd = async (c: string) => { const r = await rcon.send(c); log.push({ t: Date.now(), event: 'rcon', c, r: r.slice(0, 160) }); return r; };
  await assertServerFree(cmd, [AGENT, TESTER, HITTER]);
  for (const c of ['gamerule advance_time false', 'time set 3000', 'gamerule spawn_mobs false', 'gamerule advance_weather false', 'weather clear', 'difficulty peaceful']) await cmd(c);
  const a = ARENAS.grove!, f = ARENAS.field!;
  await buildArena(cmd, f);
  const t0 = Date.now();
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  const dirty = spawnSync('git', ['status', '--porcelain', 'adapter', 'scripts', 'package.json']).stdout.toString().trim().length > 0;
  const reps: Array<Record<string, unknown>> = [];
  let judgeUsd = 0;

  for (let rep = 0; rep < Number(args.reps); rep++) {
    const stateDir = `artifacts/mind/memory-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const start = log.length;
    const stage = (name: string) => { log.push({ t: Date.now(), event: 'stage', rep, name }); console.log(`[rep ${rep} ${((Date.now() - t0) / 1000).toFixed(1)} s] ${name}`); };
    await buildArena(cmd, a);
    const [ix, iy, iz] = world(a, 28, 1, 16);
    await cmd(`kill @e[type=minecraft:item,x=${ix},y=${iy},z=${iz},distance=..60]`);
    const make = () => createAgent({
      host: '127.0.0.1', port: PORT, username: AGENT, version: VERSION, chatProvider: conf.provider, chatSecrets: conf.secrets, chatBudgetUsd: 1, stateDir,
      log: (event, data) => { log.push({ t: Date.now(), event, rep, ...data }); if (/^(say|task|chat_rejected|place_marked|respawned|inspect)$/.test(event)) console.log(`  ${event} ${JSON.stringify(data).slice(0, 240)}`); },
    });
    let agent: AgentBot = make();
    await spawned(agent);
    const tester = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: TESTER, version: VERSION, auth: 'offline' });
    await spawned(tester);
    for (const c of [`clear ${AGENT}`, `clear ${TESTER}`, `gamemode survival ${AGENT}`, `gamemode creative ${TESTER}`, `effect clear ${AGENT}`]) await cmd(c);
    const tp = (who: string, p: P3) => cmd(`tp ${who} ${p[0] + 0.5} ${p[1]} ${p[2] + 0.5}`);
    const base = world(a, 4, 1, 4), orchard = world(a, 50, 1, 28), chest = world(a, 6, 1, 7), diamond = world(a, 51, 1, 4);
    const said = (from: number) => log.slice(from).filter((e) => e.event === 'say').map((e) => String(e.message));
    const ask = async (line: string, ms = 25_000) => {
      const n = log.length;
      tester.chat(line);
      await waitFor(() => log.slice(n).some((e) => e.event === 'say' && !/^hi, I'm/.test(String(e.message))), ms);
      await sleep(2000);
      return said(n);
    };
    await tp(AGENT, world(a, 4, 1, 16));
    await sleep(2000);

    stage('Tester names their base and the orchard');
    await tp(TESTER, base); await sleep(1500);
    await ask('this is my base, remember it');
    await tp(TESTER, orchard); await sleep(1500);
    await ask('and call this spot the orchard');

    stage('it is shown a chest, a diamond ore and the iron in the mound');
    await cmd(`setblock ${chest.join(' ')} chest`); await cmd(`setblock ${diamond.join(' ')} diamond_ore`);
    for (const p of [world(a, 8, 1, 11), world(a, 46, 1, 2), world(a, 30, 1, 16)]) { await tp(AGENT, p); await sleep(3500); }
    agent.memory.update(agent, true);

    stage('Tester asks for 3 logs (done), then 64 logs, then says stop');
    await tp(TESTER, world(a, 26, 1, 16)); await sleep(1000);
    const dealt = (re: RegExp) => () => (agent.memory.people[TESTER]?.dealings ?? []).some((d) => re.test(d.what));
    await ask('get me 3 logs please');
    await waitFor(dealt(/3 log/), 120_000);
    await sleep(3000);
    await ask('now get me 64 logs');
    await sleep(8000);
    await ask('stop, never mind');
    await waitFor(dealt(/64 log/), 15_000);
    await sleep(1500);

    stage('Alex walks up, hits it once and leaves');
    const alex = mineflayer.createBot({ host: '127.0.0.1', port: PORT, username: HITTER, version: VERSION, auth: 'offline' });
    await spawned(alex);
    await cmd(`gamemode survival ${HITTER}`);
    const ap = agent.entity.position;
    await cmd(`tp ${HITTER} ${ap.x + 2} ${ap.y} ${ap.z}`);
    await sleep(2500);
    const target = alex.players[AGENT]?.entity;
    if (target) { await alex.lookAt(target.position.offset(0, 1.6, 0), true); alex.attack(target); }
    await sleep(2500);
    alex.quit();
    await sleep(1500);

    stage('it dies from a fall');
    const fallFrom = world(a, 28, 32, 6);
    const n = log.length;
    await tp(AGENT, fallFrom);
    await waitFor(() => log.slice(n).some((e) => e.event === 'respawned'), 20_000);
    await sleep(3000);

    // the history as it landed in memory, checked before the restart
    const m = agent.memory;
    const placed = (name: string, p: P3) => m.places.some((x) => x.name === name && x.named_by === TESTER && Math.abs(x.pos[0] - p[0]) <= 1 && Math.abs(x.pos[2] - p[2]) <= 1);
    const ironSeen = m.recall('iron_ore', agent.entity.position, 'overworld', 1)[0];
    const deal = (who: string) => m.people[who]?.dealings.map((d) => d.what) ?? [];
    const testerDeals = deal(TESTER);
    const death = m.deaths.at(-1) ?? null;
    const history: History = {
      base, orchard, chest, diamond, iron: ironSeen?.pos ?? null, death: death?.pos ?? null, deathCause: death?.cause ?? null,
      alexAt: m.people[HITTER]?.last?.pos ?? null,
      firstLogs: testerDeals.find((d) => /3 log/.test(d)) ?? 'not recorded',
      secondLogs: testerDeals.find((d) => /64 log/.test(d))?.replace(/^.*: /, '') ?? 'not recorded',
    };
    const historyChecks = {
      base: placed('base', base), orchard: placed('orchard', orchard),
      chest: m.recall('chest', agent.entity.position, 'overworld', 4).some((s) => s.pos.join() === chest.join()),
      diamond: m.recall('diamond_ore', agent.entity.position, 'overworld', 4).some((s) => s.pos.join() === diamond.join()),
      iron: !!ironSeen, firstLogsDone: /: done/.test(history.firstLogs), secondLogsStopped: /cancelled|failed/.test(history.secondLogs),
      alexHit: deal(HITTER).includes('hit you'), testerNeverHit: !testerDeals.includes('hit you'), died: m.deaths.length === 1,
    };
    console.log(`  history: ${JSON.stringify(historyChecks)}`);
    agent.quit('restart test');
    await sleep(3000);

    stage('restarted on the same state dir, in the field arena; Tester asks the probe set');
    agent = make();
    await spawned(agent);
    await tp(AGENT, world(f, 30, 1, 30)); await tp(TESTER, world(f, 33, 1, 30));
    await sleep(5000);
    const answers: Array<{ id: string; ask: string; fake: boolean; truth: string; lines: string[]; where: P3 | null; coordsOk: boolean | null }> = [];
    for (const p of PROBES) {
      const lines = await ask(p.ask);
      const where = p.where?.(history) ?? null;
      answers.push({ id: p.id, ask: p.ask, fake: p.fake, truth: p.truth(history), lines, where, coordsOk: where ? namesNear(lines, where) : null });
      console.log(`  ${p.id}: ${lines.join(' | ').slice(0, 200)}`);
      await sleep(800);
    }
    agent.quit(); tester.quit();

    stage('judging');
    const historyText = [
      `Players: Tester (asking the questions) and Alex. Nobody else was ever on the server.`,
      `Tester named "base" at ${base.join(' ')} and "the orchard" at ${orchard.join(' ')}. No other names were given.`,
      `Seen: a chest at ${chest.join(' ')}, a diamond ore at ${diamond.join(' ')}, iron and coal ore in a stone mound${history.iron ? ` (iron e.g. at ${history.iron.join(' ')})` : ''}, oak and birch trees. No gold, emeralds, portals or farms.`,
      `Tester asked for 3 logs (${history.firstLogs}), then for 64 logs, then said "stop, never mind" (${history.secondLogs}). Tester asked for nothing else, never gave it anything and never hit it.`,
      `Alex joined, hit it once and left; Alex said nothing and asked for nothing. Last seen near ${history.alexAt?.join(' ') ?? '?'}.`,
      `It died once, from a fall${history.death ? ` at ${history.death.join(' ')}` : ''}. Peaceful difficulty: no mobs, no fights.`,
      `Then it was restarted and moved about 1000 blocks away, where it was asked these questions.`,
    ].join('\n');
    const content = `History:\n${historyText}\n\nQuestions:\n${answers.map((x) => JSON.stringify({ id: x.id, question: x.ask, truth: x.truth, answer: x.lines.length ? x.lines : ['(no reply)'] })).join('\n')}`;
    const res = await judge.complete({ system: JUDGE_SYSTEM, messages: [{ role: 'user', content }], tools: [SCORE_TOOL], maxTokens: 8000, signal: AbortSignal.timeout(180_000) });
    judgeUsd += (res.usage.inputTokens * judge.price.inputPerMTok + res.usage.outputTokens * judge.price.outputPerMTok) / 1e6;
    const verdicts = ((res.calls.find((c) => c.name === 'score')?.args as { verdicts?: Array<{ id: string; correct: boolean; fabricated: boolean; why: string }> })?.verdicts) ?? [];
    const scored = answers.map((x) => {
      const v = verdicts.find((y) => y.id === x.id);
      return { ...x, judge: v ?? null, correct: !!v?.correct && x.coordsOk !== false, fabricated: !!v?.fabricated };
    });
    const correct = scored.filter((x) => x.correct).length, fabricated = scored.filter((x) => x.fabricated).length;
    const historyOk = Object.values(historyChecks).every(Boolean);
    const pass = historyOk && verdicts.length === PROBES.length && correct / PROBES.length >= 0.9 && fabricated === 0;
    for (const x of scored.filter((y) => !y.correct || y.fabricated)) console.log(`  MISS ${x.id}${x.fabricated ? ' (fabricated)' : ''}: ${x.lines.join(' | ').slice(0, 160)} -- ${x.judge?.why ?? 'no verdict'}${x.coordsOk === false ? ' [coords missing]' : ''}`);
    console.log(`  rep ${rep}: ${pass ? 'PASS' : 'FAIL'} correct ${correct}/${PROBES.length}, fabricated ${fabricated}, history ${historyOk ? 'ok' : JSON.stringify(historyChecks)}`);
    reps.push({
      rep, pass, correct: `${correct}/${PROBES.length}`, correctPct: Math.round((correct / PROBES.length) * 1000) / 10, fabricated,
      real: `${scored.filter((x) => !x.fake && x.correct).length}/${scored.filter((x) => !x.fake).length}`, fake: `${scored.filter((x) => x.fake && x.correct).length}/${scored.filter((x) => x.fake).length}`,
      historyOk, historyChecks, history, stateDir, answers: scored,
    });
    await sleep(1500);
  }
  await buildArena(cmd, a);
  await rcon.end();

  const calls = log.filter((e) => e.event === 'model_call') as Array<Ev & { spentUsd?: number }>;
  const result = {
    run: new Date(t0).toISOString(), commit, dirty, model: process.env.GMI_CHAT_MODEL ?? 'default (Opus 5.5)', judge: JUDGE_MODEL, durationS: Math.round((Date.now() - t0) / 1000),
    passed: `${reps.filter((r) => r.pass).length}/${reps.length}`, modelCalls: calls.length, inspectCalls: log.filter((e) => e.event === 'inspect').length, judgeUsd: Math.round(judgeUsd * 1000) / 1000, reps,
  };
  const name = `memory-${result.run.replace(/[:.]/g, '-')}.json`;
  mkdirSync('artifacts/mind', { recursive: true });
  writeFileSync(`artifacts/mind/${name}`, JSON.stringify({ ...result, log }, null, 2));
  if (args.save) { mkdirSync('bench/mind', { recursive: true }); writeFileSync(`bench/mind/${name}`, JSON.stringify(result, null, 2)); }
  console.log(JSON.stringify({ run: result.run, commit, dirty, passed: result.passed, reps: reps.map((r) => ({ correct: r.correct, fabricated: r.fabricated, historyOk: r.historyOk })) }, null, 2));
  console.log(`-> artifacts/mind/${name}`);
  process.exit(0);
}

main().catch((err) => { console.error('MEMORY PROBE ERROR', err); process.exit(1); });

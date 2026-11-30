/**
 * The agent: joins (saying it is an AI), answers chat, comes to / follows players, goes to
 * coordinates, eats, reports its state and changes role. Chat goes through the chat gateway
 * (`chat/`: a model when configured, else the deterministic fallback) and comes back as
 * validated actions; goals go to the task arbiter (`tasks/`), which grants controls per tick by
 * priority (reflexes such as eating interrupt a follow, then it resumes). All movement still goes
 * through the locomotion controller, the only writer of movement keys and camera.
 *
 * LOCO=baseline selects the stock mineflayer-pathfinder executor for side-by-side comparison.
 */
import mineflayer, { type Bot } from 'mineflayer';
import { askWorld, attachGod, godFor } from './act/god.ts';
import { Vec3 } from 'vec3';
import { addressedToOther, mentions } from './chat/fallback.ts';
import { ChatGateway, sanitizeReply, type ChatContext, type ChatPlan, type Failure, type ModelProvider } from './chat/gateway.ts';
import { watchChanges, type ChangeKind } from './tasks/disrupt.ts';
import type { Action, Role, ToolContext } from './chat/tools.ts';
import { Locomotion } from './locomotion/controller.ts';
import { BaselineLocomotion } from './locomotion/baseline.ts';
import { planAfterRespawn, TaskRuntime, type RespawnEvent } from './tasks/runtime.ts';
import { worldView } from './tasks/skills.ts';
import { PRIORITY, type TaskEvent, type TaskRecord } from './tasks/arbiter.ts';
import { currentStep, describeGoal, isMaintained, type StepGoal } from './tasks/goals.ts';
import { bestFood } from './tasks/skills.ts';
import { countOf, FAMILIES } from './tasks/acquire.ts';
import { acquirerFor, inventory } from './tasks/gather.ts';
import type { StyleName } from './playstyle.ts';
import { chestProgram, giveProgram } from './act/builtins.ts';
import { describeProgram } from './act/program.ts';
import { CONTAINER, facingOf, forgetContents, perceive, visibleBlocks, watchVariants } from './act/perceive.ts';
/** what store/take reach when the model names it (`at`); the nearest one by default is only ever a CONTAINER (wheat never goes in a furnace unasked) */
const NAMED_CONTAINER = new RegExp(`${CONTAINER.source.slice(0, -2)}|furnace|smoker|blast_furnace)$`);
import { startMind, type Mind } from './mind/wire.ts';
import { selfState, Senses, surroundings, timeOfDay } from './act/senses.ts';
import { WorldMemory, worldId } from './act/memory.ts';
import { BuiltBlocks } from './act/built.ts';
import { inspect } from './act/inspect.ts';
import { Goals } from './mind/goals.ts';
import type { MindLoopOptions } from './mind/loop.ts';
import { entityIds, firstPos, instantiate, SkillLibrary } from './learn/library.ts';
import { Experience } from './learn/experience.ts';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { describeView, lookNow } from './act/sight.ts';
import { isFuel } from './act/hands.ts';

export interface AgentOptions {
  host: string;
  port: number;
  username: string;
  version: string;
  locomotion?: 'ours' | 'baseline';
  /** chat model provider; none = deterministic fallback only (S2 T2 wires a live one) */
  chatProvider?: ModelProvider | null;
  chatBudgetUsd?: number;
  /** strings that must never reach chat (the provider's API key) */
  chatSecrets?: readonly string[];
  log?: (event: string, data?: Record<string, unknown>) => void;
  /** run the mind loop (needs a model provider): it acts on its own between requests; options for tests */
  mind?: boolean | Partial<Omit<MindLoopOptions, 'decide'>>;
  /** give mind decisions a thinking pass (slower: p50 ~1.6 s a call vs ~1.1 s on Haiku 5.5, bench/mind) */
  mindThinks?: boolean;
  /** where what it learns is kept (skills.json, lessons.json, experience.jsonl: `learn/`); absent: in memory only, for this run */
  stateDir?: string;
  /** sight (act/sight.ts): the model may ask for a picture of what it sees (default on) */
  sight?: boolean;
  /** save every picture it looked at here as look-<time>.png (evidence runs) */
  sightDir?: string;
}

export type Mover = Locomotion | BaselineLocomotion;
export type AgentBot = Bot & { locomotion: Mover; tasks: TaskRuntime; chatGateway: ChatGateway; role: Role; mind: Mind | null; skills: SkillLibrary; experienceLog: Experience; goals: Goals; senses: Senses | null; memory: WorldMemory; built: BuiltBlocks;
  /** a fresh start for an independent scene (benchmarks): no chat history, recently finished tasks, pending replans, remembered container contents or remembered places; what it learned stays */
  forget: () => void };

const FAIL_LINES: Record<string, string> = {
  no_path: "I can't find a way there",
  unreachable: "I can't get any closer to that",
  blocked: "something's blocking the way",
  stuck: "I'm stuck, give me a hand?",
  target_lost: 'I lost sight of you',
  died: 'ugh, I died',
  internal_error: 'something went wrong with my movement, stopping',
  goal_unmet: "I keep missing you, I'll stop here",
  no_source: "I can't see any of that around here",
  no_progress: "I can't get at it from here",
  too_long: "this is taking too long, I'll stop",
  no_skill: "I don't know how to do that yet",
  lane_blocked: "I can't dig on beside you here",
};

/** after spawning, how long until saved requests are judged (the players around arrive over the first second or two) */
const RESUME_AFTER_MS = 2500;

/** the arbiter slot of the agent's own current task (the mind loop's): one at a time */
export const OWN_SLOT = 'own';

/** what a finished program errand says, by the first word of its label */
const DONE_LINES: Record<string, string> = { give: 'here you go', store: 'put them away', take: 'got them' };

/** a killer's name or the game's damage type (runtime `recentDamage`) in words; others read "died to a <name>" */
const CAUSES: Record<string, string> = {
  lava: 'burned in lava', drowning: 'drowned', drown: 'drowned', in_wall: 'suffocated in a wall', fall: 'fell to my death', starve: 'starved',
  in_fire: 'burned', on_fire: 'burned', hot_floor: 'burned on magma', cactus: 'got pricked to death', sweet_berry_bush: 'got pricked to death', freeze: 'froze',
  explosion: 'got blown up', player_explosion: 'got blown up', falling_block: 'got squashed', falling_stalactite: 'got skewered', stalagmite: 'got skewered',
  lightning_bolt: 'got struck by lightning', out_of_world: 'fell out of the world', magic: 'died to magic', wither: 'withered away', generic: 'I died', generic_kill: 'I died',
};

const dimOf = (bot: Bot) => String(bot.game?.dimension ?? 'overworld').replace('minecraft:', '');

/** lines that carry a fact or a refusal (said even beside a model reply), not an acknowledgement */
const FACT_LINE = /^(I'm at|\d+\/20|I've got|my inventory|I can't|I don't)/;

/** a failure detail as data when it is JSON (a program step), else as the text it is */
function parseDetail(d: string): unknown {
  try { return JSON.parse(d); } catch { return d; }
}

/** What a failed player task says (when it isn't replanned). */
export function failLine(reason: string): string {
  const short = /^missing_ingredients: \S+ needs ([^;]+)/.exec(reason)?.[1];
  if (short) return `I don't have what that takes (${short})`;
  return FAIL_LINES[reason] ?? (reason.startsWith('no_tool_for_') ? "I can't get the tool I'd need for that" : reason.startsWith('gather:') ? "I couldn't finish getting that" : reason.startsWith('no_pickaxe') ? "I can't make a pickaxe here" : reason.startsWith('lane_blocked') ? FAIL_LINES.lane_blocked! : `I can't make it (${reason})`);
}

/** One short line after a respawn: what killed us, where our things are, and what happens now. */
export function respawnLine(e: RespawnEvent): string {
  const how = e.cause ? CAUSES[e.cause] ?? `died to a ${e.cause.replace(/_/g, ' ')}` : 'I died';
  const head = `ugh, ${how} (my stuff's at ${e.pos.join(' ')})`;
  const t = e.resumed.find((r) => r.source === 'player');
  if (t) {
    const g = currentStep(t.goal, t.step);
    if (g?.kind === 'follow' || g?.kind === 'near_player') return `${head}. Coming back to you`;
    if (g?.kind === 'at') return `${head}. Heading back to ${Math.floor(g.pos[0])} ${Math.floor(g.pos[2])}`;
    return `${head}. Picking up where I left off`;
  }
  const a = e.abandoned.find((x) => x.task.source === 'player');
  if (a?.reason === 'cant_see_player') return `${head}. I respawned somewhere I can't see you, send me coords?`;
  if (a?.reason === 'died_again') return `${head}. That's twice, I'm giving that one up`;
  return head;
}

/** A task in a player's words, not its internal form ("run mine iron", "have 5 oak_log"). */
export function taskWords(t: Pick<TaskRecord, 'goal' | 'step'>): string {
  return describeTask(t).replace(/(^|, then )run /g, '$1').replace(/(^|, then )have (\d+) (\w+)/g, (_m, a: string, n: string, i: string) => `${a}getting ${n} ${itemWords(i)}`);
}

/**
 * A player's unfinished requests, kept per world so a restart picks them up (A9 "an unfinished
 * shared task"): top-level live tasks a player asked for, except fights and getting clear of a
 * mob (those were about entities that are gone after a restart).
 */
export function pendingRequests(tasks: readonly TaskRecord[]): TaskRecord[] {
  return tasks.filter((t) => !t.parentId && t.source === 'player' && (t.state === 'running' || t.state === 'suspended' || t.state === 'pending') && t.goal.kind !== 'defeat' && t.goal.kind !== 'away_from');
}

/** `<world>/tasks.json`: the agent that kept them, when (ms), and the requests */
export interface SavedRequests { by: string; at: number; tasks: TaskRecord[] }

/** What a task is doing now; for a sequence, the current step and what is left after it. */
export function describeTask(t: Pick<TaskRecord, 'goal' | 'step'>): string {
  if (t.goal.kind !== 'sequence') return describeGoal(t.goal);
  const [now, ...rest] = t.goal.steps.slice(t.step ?? 0);
  return now ? `${describeGoal(now)}${rest.length ? `, then ${rest.map(describeGoal).join(', then ')}` : ''}` : 'nothing much';
}

export function createAgent(opts: AgentOptions): AgentBot {
  const log = opts.log ?? ((event, data) => console.log(JSON.stringify({ t: Date.now(), event, ...data })));
  const bot = mineflayer.createBot({
    host: opts.host,
    port: opts.port,
    username: opts.username,
    version: opts.version,
    auth: 'offline',
  }) as AgentBot;
  watchVariants(bot); // before login: the variant registries arrive during configuration
  const skills = bot.skills = new SkillLibrary(opts.username, opts.stateDir ? join(opts.stateDir, 'skills.json') : null, log);
  const experience = bot.experienceLog = new Experience(opts.username, opts.stateDir ?? null, log);
  const goals = bot.goals = new Goals(opts.username, opts.stateDir ?? null, log);
  // what it saw where, per world (the server it joined), kept with its other state
  const worldDir = opts.stateDir ? join(opts.stateDir, 'worlds', worldId(opts.host, opts.port)) : null;
  const memory = bot.memory = new WorldMemory(opts.username, worldDir ? join(worldDir, 'seen.json') : null, log);
  // blocks it saw players place, per world: what its tasks leave alone (act/built.ts)
  bot.built = new BuiltBlocks(bot, opts.username, worldDir ? join(worldDir, 'built.json') : null, log);
  bot.once('end', () => bot.built.stop());
  // a player's unfinished requests, per world: written on every task change, read back at the next spawn
  const tasksFile = worldDir ? join(worldDir, 'tasks.json') : null;
  let keepTasks = false;
  const saveTasks = () => {
    if (!tasksFile || !keepTasks || !bot.tasks) return;
    try { mkdirSync(worldDir!, { recursive: true }); writeFileSync(`${tasksFile}.tmp`, JSON.stringify({ by: bot.username, at: Date.now(), tasks: pendingRequests(bot.tasks.arbiter.snapshot()) } satisfies SavedRequests)); renameSync(`${tasksFile}.tmp`, tasksFile); }
    catch (err) { log('tasks_save_failed', { message: (err as Error).message.slice(0, 120) }); }
  };
  /** after a restart: what a player asked for and never saw finished is taken up again, if it still makes sense from here */
  const resumeRequests = () => {
    keepTasks = true;
    if (!tasksFile || !existsSync(tasksFile)) return;
    let saved: TaskRecord[] = [];
    try { saved = pendingRequests((JSON.parse(readFileSync(tasksFile, 'utf8')) as SavedRequests).tasks ?? []); } catch (err) { log('tasks_unreadable', { message: (err as Error).message.slice(0, 120) }); }
    // a player's newer request since this spawn wins
    if (!saved.length || runningRequest()) { saveTasks(); return; }
    const { resume, abandon } = planAfterRespawn(saved, worldView(bot, bot.username), new Map());
    bot.tasks.arbiter.restore(resume);
    log('requests_resumed', { resumed: resume.map((t) => `${t.id}:${describeTask(t)}`), abandoned: abandon.map((a) => `${a.task.id}:${a.reason}`) });
    const t = resume[0];
    if (t) { const w = taskWords(t); say(`back. picking up where I left off: ${w}${t.requester && !w.includes(t.requester) ? ` for ${t.requester}` : ''}`); }
    else if (abandon[0]?.task.requester) say(`back. I can't see ${abandon[0].task.requester} from here, so I've stopped what I was doing for them`);
    saveTasks();
  };
  bot.senses = null;
  const ask = (q: Parameters<typeof inspect>[1]) => inspect(bot, q, { memory, ...(bot.senses ? { senses: bot.senses } : {}) });
  // god mode: the block kinds a name stands for ("diamonds", "iron", "oak_log"), then the model's world tool
  const blocksFor = (name: string): string[] => {
    const reg = bot.registry.blocksByName, out = new Set<string>();
    for (const n of [name, name.replace(/e?s$/, '')]) {
      for (const b of [n, `${n}_ore`]) if (reg[b]) { out.add(b); if (reg[`deepslate_${b}`] && b.endsWith('_ore')) out.add(`deepslate_${b}`); }
    }
    if (!out.size) { const acq = acquirerFor(bot), item = acq.canonical(name); if (item) for (const b of acq.sources(item)) out.add(b); }
    return [...out];
  };
  const worldTool = (): ToolContext['world'] => { const mod = godFor(bot); return mod ? (q) => askWorld(bot, mod, q, blocksFor) : undefined; };
  const kind = opts.locomotion ?? (process.env.LOCO === 'baseline' ? 'baseline' : 'ours');

  bot.once('spawn', () => {
    void attachGod(bot, log, opts); // god mode when the server runs the GMI world mod (act/god.ts)
    bot.senses = new Senses(bot, { onNotable: (n) => bot.mind?.notice(n.what, /died/.test(n.what)), onPlayer: (name, what) => memory.dealt(name, what) });
    const remember = setInterval(() => { try { memory.update(bot); } catch (err) { log('error', { where: 'memory', message: (err as Error).message.slice(0, 120) }); } }, 1000);
    bot.once('end', () => { clearInterval(remember); bot.senses?.stop(); memory.save(); });
    bot.locomotion = kind === 'baseline' ? new BaselineLocomotion(bot) : new Locomotion(bot);
    bot.locomotion.on('arrived', () => log('arrived', { pos: bot.entity.position.toArray().map(Math.round) }));
    bot.locomotion.on('breath', (e: unknown) => log('breath', e as Record<string, unknown>));
    bot.locomotion.on('lava', (e: unknown) => log('lava', e as Record<string, unknown>));
    bot.tasks = new TaskRuntime(bot, bot.locomotion, bot.username, (text) => say(text));
    // no writes once the connection ends: tasks cancelled by the disconnect are still unfinished
    bot.prependOnceListener('end', () => { keepTasks = false; });
    setTimeout(() => { if (bot.entity && bot.tasks) resumeRequests(); }, RESUME_AFTER_MS);
    bot.tasks.arbiter.on('task', (e: TaskEvent) => {
      if (!e.task.parentId && e.task.source === 'player') saveTasks();
      log('task', { type: e.type, id: e.task.id, source: e.task.source, goal: describeGoal(e.task.goal), reason: e.task.reason, by: e.by });
      learnFrom(e);
      // what each player asked and how it ended, kept with the world (act/memory.ts)
      if ((e.type === 'done' || e.type === 'failed' || e.type === 'cancelled') && !e.task.parentId && e.task.source === 'player' && e.task.requester) memory.dealt(e.task.requester, `asked you to ${describeGoal(e.task.goal)}: ${e.type === 'done' ? 'done' : `${e.type} (${e.task.reason ?? 'unknown'})`}`);
      if ((e.type === 'done' || e.type === 'failed') && !e.task.parentId && e.task.source !== 'reflex') {

        finished.push({ at: Date.now(), what: `${describeGoal(e.task.goal)}${e.task.source === 'player' && e.task.requester ? ` (for ${e.task.requester})` : ''}`, result: e.type === 'done' ? 'done' : `failed (${e.task.reason ?? 'unknown'})` });
        if (finished.length > 6) finished.shift();
      }
      // a failed step fails its sequence with the same reason: say it once, for the sequence
      if (e.type === 'failed' && e.task.source === 'player' && !e.task.parentId) {
        if (!replan(e.task)) say(failLine(e.task.reason ?? 'unknown'));
      }
      // errands end with a word (following and walking show themselves)
      const last = e.task.goal.kind === 'sequence' ? e.task.goal.steps.at(-1) : e.task.goal;
      if (e.type === 'done' && e.task.source === 'player' && !e.task.parentId && last?.kind === 'have') say(`got it, ${countOf(inventory(bot), last.item)} ${itemWords(last.item)}`);
      if (e.type === 'done' && e.task.source === 'player' && !e.task.parentId && last?.kind === 'program') say(DONE_LINES[last.label.split(' ')[0]!] ?? 'done');
    });
    bot.tasks.on('died', (e) => log('died', e));
    bot.tasks.on('damage', (e) => log('damage', e as unknown as Record<string, unknown>));
    bot.tasks.on('respawned', (e: RespawnEvent) => {
      memory.died(e.pos, String(bot.game?.dimension ?? 'overworld').replace('minecraft:', ''), e.cause ?? null);
      log('respawned', { cause: e.cause, pos: e.pos, resumed: e.resumed.map((t) => t.id), abandoned: e.abandoned.map((a) => `${a.task.id}:${a.reason}`) });
      say(respawnLine(e));
    });
    const unwatch = watchChanges(bot, () => Boolean(runningRequest()), adapt);
    bot.once('end', unwatch);
    log('spawn', { pos: bot.entity.position.toArray().map(Math.round), locomotion: kind });
    if (opts.mind && gateway.status !== 'offline') {
      bot.mind = startMind({
        bot, gateway, say, log, describeTask, ownSlot: OWN_SLOT, lastSaid: () => lastSayAt,
        execute: (plan, own, line) => execute('', plan, own, line),
        skills: { relevant: (text) => skills.relevant(text, 3), resolve: skillFor },
        experience, goals, ...(bot.senses ? { senses: bot.senses } : {}), ...(view ? { view } : {}), inspect: ask, world: worldTool, god: () => godFor(bot), places: () => memory.placesFor(bot.entity.position, dimOf(bot)),
        chat: { busy: () => chatBusy > 0, seq: () => seq, partner: () => lastPartner },
        options: typeof opts.mind === 'object' ? opts.mind : undefined,
      });
      log('mind_started', {});
    }
  });
  bot.mind = null;
  bot.on('end', () => { bot.mind?.stop(); bot.mind = null; });

  const gateway = new ChatGateway({ provider: opts.chatProvider ?? null, budgetUsd: opts.chatBudgetUsd, secrets: opts.chatSecrets, mindThinks: opts.mindThinks, log });
  bot.chatGateway = gateway;
  bot.role = 'companion';
  let lastSayAt = 0;
  /** every line the agent sends goes through the sanitizer: never a slash command, one short line */
  const say = (msg: string) => {
    const line = sanitizeReply(msg, bot.username, opts.chatSecrets);
    if (!line) return;
    bot.chat(line);
    lastSayAt = Date.now();
    gateway.noteSaid(line);
    log('say', { message: line });
  };
  bot.once('spawn', () => say(`hi, I'm ${bot.username}, an AI player`));

  /** each player's last line that went to the model, so a failed program can be replanned once and a running one adapted */
  const requests = new Map<string, Request>();
  const lastGreet = new Map<string, number>();
  /** each player's last line (the situation a failed request's lesson is about) */
  const lastLine = new Map<string, string>();
  const lastExchange = new Map<string, number>();
  const latest = new Map<string, number>();
  let seq = 0, chatBusy = 0;
  /** its last finished tasks (chat sees them as done_recently, so it can't contradict what it did) */
  const finished: Array<{ at: number; what: string; result: string }> = [];
  let lastPartner: string | null = null;
  bot.forget = () => { bot.chatGateway?.forget(); finished.length = 0; requests.clear(); lastLine.clear(); lastExchange.clear(); forgetContents(bot); memory.clear(); };

  const MODE_LINE: Record<StyleName, string> = { human: 'ok, playing normally', expert: 'ok, tryhard mode', unrestrained: 'ok, no holding back' };
  const TEMPLATE: Partial<Record<Action['tool'], string>> = { follow: 'right behind you', come: 'on my way', stop: 'ok, stopping' };

  /**
   * Run validated actions in order; returns the lines that describe what happened. Goal actions
   * (come, follow, goto, eat, a bodyguard's follow) become the steps of one directive: a single goal
   * as is, several as a `sequence` run step by step (each done only when its predicate holds).
   * Nothing can come after a follow (it never ends), so later steps are dropped and not acknowledged.
   */
  /** the last `execute` refused a model's step it could have done another way (with nothing started); the one replan gets it */
  let refusal: { call: ChatPlan['actions'][number]; reason: string } | null = null;
  /** `line`: the request (or its own goal) these actions answer, kept with a program the skill library may learn */
  function execute(username: string, plan: Pick<ChatPlan, 'actions' | 'rejected'>, own = false, line = ''): string[] {
    const loco = bot.locomotion, tasks = bot.tasks;
    if (!loco || !tasks) return [];
    const lines: string[] = [];
    refusal = null;
    let steps: Array<{ goal: StepGoal; line: string }> = [];
    const addStep = (goal: StepGoal, line: string) => {
      const last = steps.at(-1);
      if (last && isMaintained(last.goal)) { log('plan_step_dropped', { requester: username, goal: describeGoal(goal) }); return; }
      steps.push({ goal, line });
    };
    const followDistance = () => (bot.role === 'bodyguard' ? 2 : 3);
    for (const a of plan.actions) {
      // its own decisions: roles, play styles and reports are the players' to set and ask for
      if (own && (a.tool === 'set_role' || a.tool === 'set_mode' || a.tool === 'report')) { lines.push(`I can't ${a.tool.replace('_', ' ')} for myself`); continue; }
      if (own && a.tool === 'stop') { steps = []; for (const t of tasks.arbiter.tasks()) if (t.slot === OWN_SLOT) tasks.arbiter.cancel(t.id, 'changed_mind'); continue; }
      switch (a.tool) {
        case 'stop':
          steps = [];
          tasks.nextGeneration();
          tasks.stop();
          lines.push(TEMPLATE.stop!);
          break;
        case 'come':
        case 'follow': {
          const ent = bot.players[a.args.player]?.entity;
          // only entities the server sends us are visible; no peeking at far-away positions
          if (!ent) { lines.push(a.args.player === username ? `I can't see you from here, ${username}. Send me coords?` : `I can't see ${a.args.player} from here`); break; }
          const who = a.args.player === username ? '' : ` ${a.args.player}`;
          const line = who ? (a.tool === 'come' ? `going to${who}` : `following${who}`) : TEMPLATE[a.tool]!;
          addStep(a.tool === 'come' ? { kind: 'near_player', player: a.args.player, distance: 3.6 } : { kind: 'follow', player: a.args.player, distance: followDistance() }, line);
          break;
        }
        case 'mine_with': {
          if (!bot.players[a.args.player]?.entity) { lines.push(a.args.player === username ? `I can't see you from here, ${username}. Send me coords?` : `I can't see ${a.args.player} from here`); break; }
          const pick = bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'));
          addStep({ kind: 'mine_with', player: a.args.player }, pick ? "let's go, I'll dig beside you" : "sure, I'll make a pickaxe and dig beside you");
          break;
        }
        case 'goto': {
          const { x, y, z } = a.args;
          const pos: [number, number, number] = [x + 0.5, y ?? bot.entity.position.y, z + 0.5];
          addStep({ kind: 'at', pos, range: y === null ? 1.6 : 1.4, xz: y === null }, `heading to ${x}${y === null ? '' : ' ' + y} ${z}`);
          break;
        }
        case 'eat':
          // judged now, not when the step comes up: a later step can't count on food we don't have
          if (!bestFood(bot)) lines.push("I don't have any food");
          else if (bot.food >= 20 && !steps.length) lines.push("I'm not hungry");
          else addStep({ kind: 'fed', atLeast: 20 }, 'eating');
          break;
        case 'report':
          lines.push(report(a.args.what));
          break;
        case 'set_role': {
          const r = a.args.role;
          if (r === 'rival') { lines.push("I can't play as a rival yet"); break; }
          bot.role = r;
          tasks.guard(r === 'bodyguard' ? username : null);
          if (r === 'independent') { steps = []; tasks.nextGeneration(); tasks.stop(); lines.push("ok, I'll do my own thing"); break; }
          lines.push(r === 'bodyguard' ? "ok, I've got your back" : "ok, I'll stick with you");
          if (bot.players[username]?.entity) addStep({ kind: 'follow', player: username, distance: followDistance() }, '');
          break;
        }
        case 'get': {
          // "get 8 logs" means 8 more than we hold now; the goal is the inventory it leaves us with
          const { item, count } = a.args;
          addStep({ kind: 'have', item, count: countOf(inventory(bot), item) + count }, `getting ${count === 1 && /_/.test(item) ? `a ${itemWords(item)}` : `${count} ${itemWords(item)}`}`);
          break;
        }
        case 'give': {
          const { player, item, count } = a.args;
          if (!bot.players[player]?.entity) { lines.push(player === username ? `I can't see you from here, ${username}` : `I can't see ${player} from here`); break; }
          // judged now only when nothing before it in this line could get the items
          if (!steps.length && countOf(inventory(bot), item) === 0) { lines.push(`I don't have any ${itemWords(item)}`); break; }
          const what = count === 'all' ? itemWords(item) : `${count} ${itemWords(item)}`;
          addStep({ kind: 'program', program: giveProgram(player, item, count), label: `give ${what} to ${player}` }, player === username ? 'coming over with them' : `taking them to ${player}`);
          break;
        }
        case 'store':
        case 'take': {
          // the one they meant (in sight), or the nearest
          const at = a.args.at;
          const chest = at ? visibleBlocks(bot, NAMED_CONTAINER, 16, 20).find((b) => b.position.x === at[0] && b.position.y === at[1] && b.position.z === at[2]) : visibleBlocks(bot, CONTAINER, 16, 1)[0];
          if (!chest) {
            // a block that isn't a container (a chiseled bookshelf, a lectern): the model may know another way, so it gets the one replan
            const there = at ? bot.blockAt(new Vec3(at[0], at[1], at[2]))?.name : undefined;
            refusal = { call: a, reason: there && there !== 'air' ? `not_a_container: ${there} at ${at!.join(' ')} (store/take reach chests, barrels, shulker boxes, hoppers, dispensers, droppers, and a furnace, smoker or blast furnace named by at)` : 'no_container_in_sight' };
            lines.push("I can't see a chest around here"); break;
          }
          const { item, count } = a.args;
          if (a.tool === 'store' && !steps.length && item !== '*' && countOf(inventory(bot), item) === 0) { lines.push(`I don't have any ${itemWords(item)}`); break; }
          const pos: [number, number, number] = [chest.position.x, chest.position.y, chest.position.z];
          const what = count === 'all' ? itemWords(item) : `${count} ${itemWords(item)}`;
          addStep({ kind: 'program', program: chestProgram(a.tool === 'store' ? 'deposit' : 'withdraw', pos, item, count, a.tool === 'store' && /^(furnace|smoker|blast_furnace)$/.test(chest.name) && item !== '*' && !isFuel(item) && bot.inventory.items().some((i) => isFuel(i.name) && i.name !== item)), label: `${a.tool} ${what} ${a.tool === 'store' ? 'in' : 'from'} the ${chest.name.replace(/_/g, ' ')}` }, a.tool === 'store' ? 'putting them in the chest' : 'getting them from the chest');
          break;
        }
        case 'run': {
          const label = a.args.label ?? describeProgram(a.args.program);
          const entities: Record<string, string> = {};
          for (const id of entityIds(a.args.program)) { const e = bot.entities[id]; if (e) entities[id] = e.type === 'player' ? 'player' : e.name ?? 'unknown'; }
          addStep({ kind: 'program', program: a.args.program, label: `run ${label}`, learn: { line, skill: a.args.skill ?? null, entities } }, 'on it');
          break;
        }
        case 'mark': {
          // where the speaker stands when they said "this is my base" (if we can see them), else where we stand
          const dim = dimOf(bot), who = own ? null : username;
          if (a.args.forget) { const p = memory.unmark(a.args.name, who); lines.push(p ? `ok, forgot ${p.name}` : `I don't know a place called ${a.args.name}`); break; }
          const ent = who ? bot.players[who]?.entity : undefined, here = (ent ?? bot.entity).position;
          const pos: [number, number, number] = a.args.at ?? [Math.floor(here.x), Math.floor(here.y), Math.floor(here.z)];
          const p = memory.mark(a.args.name, pos, dim, who);
          if (p) { log('place_marked', { name: p.name, pos: p.pos, named_by: who }); lines.push(`ok, ${p.name} is at ${pos.join(' ')}`); }
          break;
        }
        case 'set_mode':
          // a parameter change, not a task: whatever is running carries on in the new style
          tasks.setPlayStyle(a.args.mode);
          lines.push(MODE_LINE[a.args.mode]);
          break;
      }
    }
    if (steps.length) {
      if (!own) tasks.nextGeneration();
      const directive = own ? { slot: OWN_SLOT, source: 'self' as const, priority: PRIORITY.own } : { slot: 'directive', requester: username };
      tasks.arbiter.submit(steps.length === 1 ? steps[0]!.goal : { kind: 'sequence', steps: steps.map((st) => st.goal) }, directive);
      const said = steps.map((st) => st.line).filter(Boolean);
      if (said.length) lines.push(said.map((l, i) => (i ? `then ${l}` : l)).join(', '));
    }
    if (plan.rejected.length && !plan.actions.length) lines.push("I can't do that");
    return lines;
  }

  function report(what: 'position' | 'health' | 'inventory' | 'task'): string {
    switch (what) {
      case 'position': { const p = bot.entity.position; return `I'm at ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`; }
      case 'health': return `${Math.round(bot.health)}/20 health, ${bot.food}/20 food`;
      case 'inventory': {
        const inv = new Map<string, number>();
        for (const it of bot.inventory.items()) inv.set(it.name, (inv.get(it.name) ?? 0) + it.count);
        if (!inv.size) return 'my inventory is empty';
        const list = [...inv].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${c} ${n.replace(/_/g, ' ')}`);
        return `I've got ${list.slice(0, 6).join(', ')}${list.length > 6 ? ` and ${list.length - 6} more` : ''}`;
      }
      case 'task': {
        const t = bot.tasks?.arbiter.tasks().find((x) => x.state === 'running' && !x.parentId);
        // in words, not the task's internal form ("run mine iron", "have 5 oak_log")
        const words = t ? taskWords(t) : '';
        const own = goals.current?.text;
        if (t) return `right now: ${words}${own && t.source !== 'self' ? `, then back to ${own}` : own ? `, for my goal: ${own}` : ''}`;
        return own ? `working on my goal: ${own}` : 'nothing much, just standing around';
      }
    }
  }

  /** what the agent knows when it answers `username` (only legitimately perceived state) */
  /**
   * A finished model program: one that met its own check is learned (or counted, or a new
   * version); a learned skill's run counts for or against it (demoted when it keeps failing).
   * A death isn't the skill's fault, and a program without a check proves nothing.
   */
  function learnFrom(e: TaskEvent): void {
    const t = e.task;
    if (!t.parentId && t.source !== 'reflex' && (e.type === 'done' || e.type === 'failed' || e.type === 'cancelled')) {
      experience.taskEnded(t.id, e.type, t.reason ?? null);
      // a failure is a lesson (a death isn't the plan's fault; a stop isn't a failure)
      if (e.type === 'failed' && t.reason !== 'died') {
        const situation = t.source === 'player' ? lastLine.get(t.requester ?? '') ?? '' : bot.mind?.goal ?? '';
        const step = parseDetail(t.detail ?? '') as { op?: unknown; check?: unknown; pos?: unknown } | string | undefined;
        const where = step && typeof step === 'object' && Array.isArray(step.pos) ? ` (${step.pos.join(' ')})` : '';
        const at = step && typeof step === 'object' ? (typeof step.op === 'string' ? ` at its ${step.op} step${where}` : step.check ? ' at its check' : '') : '';
        experience.learnFailure(situation, describeTask({ goal: t.goal, step: undefined }), `${t.reason ?? 'unknown'}${at}`);
      }
    }
    const g = e.task.goal;
    if (g.kind !== 'program' || !g.learn || (e.type !== 'done' && e.type !== 'failed') || e.task.reason === 'died') return;
    if (g.learn.skill) { skills.outcome(g.learn.skill, e.type === 'done', e.task.reason ?? undefined); return; }
    const name = g.label.replace(/^run /, '');
    if (e.type !== 'done' || !g.program.check || name === 'steps') return;
    const at = firstPos(g.program);
    skills.learn({ name, line: g.learn.line, program: g.program, anchorBlock: at ? bot.blockAt(new Vec3(...at))?.name ?? null : null, entities: g.learn.entities });
  }

  /** a learned skill's program for now (validated again by the caller), or why not */
  function skillFor(name: string, at: [number, number, number] | null): { name: string; program: unknown } | string {
    const s = skills.get(name);
    if (!s) return `no skill called ${JSON.stringify(name.slice(0, 40))}`;
    if (s.status === 'demoted') return `skill ${s.name} was demoted: it kept failing (${s.lastFailure}); write a run program instead`;
    const nearest = (type: string) => perceive(bot, { blocks: false }).entities.find((x) => x.type === type)?.id ?? null;
    try { return { name: s.name, program: instantiate(s, at, nearest) }; } catch (err) { return `skill ${s.name}: ${(err as Error).message}`; }
  }

  /** what it sees now (or turned towards `at`), for the model's `look` */
  const view = opts.sight === false ? undefined : async (at: [number, number, number] | null) => {
    if (!bot.entity) return null;
    const v = await lookNow(bot, at);
    log('sight', { ms: v.ms, at, center: v.center, bytes: v.png.length });
    if (opts.sightDir) { mkdirSync(opts.sightDir, { recursive: true }); writeFileSync(join(opts.sightDir, `look-${new Date().toISOString().replace(/[:.]/g, '-')}.png`), v.png); }
    return { png: v.png.toString('base64'), note: describeView(v) };
  };

  function chatContext(username: string, inConversation: boolean, line = ''): ChatContext {
    const running = bot.tasks.arbiter.tasks().find((x) => x.state === 'running' && !x.parentId);
    const known = skills.relevant(line), lessons = experience.relevant(line);
    if (known.length) log('skills_offered', { names: known.map((k) => k.name) });
    if (lessons.length) log('lessons_offered', { lessons });
    return {
      self: bot.username, speaker: username,
      players: Object.keys(bot.players).filter((n) => n !== bot.username), item: (raw) => acquirerFor(bot).canonical(raw),
      skill: skillFor, skills: known, lessons, ...(view ? { view } : {}), inspect: ask, ...(worldTool() ? { world: worldTool()! } : {}),
      pos: bot.entity.position.toArray() as [number, number, number], facing: facingOf(bot.entity.yaw), health: bot.health, food: bot.food,
      inventory: inventory(bot), task: running ? describeTask(running) : null, role: bot.role, mode: bot.tasks.playStyle, seen: perceive(bot), time: timeOfDay(bot),
      body: selfState(bot, bot.senses ?? undefined), around: (({ time: _t, ...rest }) => rest)(surroundings(bot)), ...(bot.senses ? { noticed: bot.senses.recent() } : {}),
      inConversation, done: finished.map((f) => ({ ago_s: Math.round((Date.now() - f.at) / 1000), what: f.what, result: f.result })), goal: goals.describe(),
      places: memory.placesFor(bot.entity.position, dimOf(bot)), people: memory.peopleFor(dimOf(bot)), structures: memory.structuresFor(bot.entity.position, dimOf(bot)).slice(0, 5).map(({ kind, pos, dist, seen }) => ({ kind, pos, dist, seen })),
    };
  }

  /**
   * A player's `run` program (or a store or take: a chest can fail to open) failed (not stopped): ask the model once more with why, the program and
   * a fresh view, and do what it answers instead (one extra call, only on failure). false: not
   * eligible (not a model-written program, died, already retried), so the plain failure line is said.
   */
  function replan(t: TaskRecord): boolean {
    const g = t.goal.kind === 'sequence' ? t.goal.steps[t.step ?? 0] : t.goal;
    const req = t.requester ? requests.get(t.requester) : undefined;
    if (g?.kind !== 'program' || !/^(run|store|take) /.test(g.label) || t.reason === 'died' || !req || req.replanned || gateway.status !== 'ok') return false;
    const reason = t.reason ?? 'unknown';
    retry(t.requester!, req, { program: g.program, reason, ...(t.detail ? { failed_step: parseDetail(t.detail) } : {}), ...(t.goal.kind === 'sequence' && t.step ? { steps_done_before_it: t.step } : {}) }, failLine(reason));
    return true;
  }

  /** a player's request that is still running or paused (a reflex took over for a moment) */
  function runningRequest(): TaskRecord | undefined {
    return bot.tasks?.arbiter.find((t) => !t.parentId && t.source === 'player' && Boolean(t.requester) && (t.state === 'running' || t.state === 'suspended' || t.state === 'pending'));
  }

  /**
   * The world changed under a player's request that is still running (tasks/disrupt.ts): the model
   * decides whether to keep, change or drop it, and why, logged as `adapt` (ROADMAP A11 "Adapts
   * mid-plan"). Once per kind of change per request, at most three, one at a time.
   */
  function adapt(kind: ChangeKind, what: string): void {
    const t = runningRequest(), username = t?.requester;
    const req = username ? requests.get(username) : undefined;
    if (!t || !username || !req || latest.get(username) !== req.id || req.adapting || gateway.status !== 'ok') return;
    req.adapted ??= new Set();
    if (req.adapted.has(kind) || req.adapted.size >= 3) return;
    req.adapted.add(kind);
    req.adapting = true;
    log('adapt_asked', { from: username, kind, what, task: t.id });
    chatBusy++;
    gateway.adapt(req.line, { what, running: t.goal, ...(t.goal.kind === 'sequence' ? { step: t.step ?? 0 } : {}) }, chatContext(username, true, req.line)).finally(() => { chatBusy--; req.adapting = false; }).then((plan) => {
      const live = bot.tasks.arbiter.find((x) => x.id === t.id);
      if (!plan || latest.get(username) !== req.id || !live) { log('adapt', { from: username, kind, what, decision: plan?.decision ?? null, why: plan?.why ?? null, ms: plan?.ms, late: true }); return; }
      log('adapt', { from: username, kind, what, decision: plan.decision, why: plan.why, ms: plan.ms, actions: plan.actions, reply: plan.reply });
      if (plan.decision === 'drop') bot.tasks.arbiter.cancel(t.id, 'dropped');
      const lines = plan.decision === 'change' ? execute(username, plan, false, req.line) : [];
      if (plan.reply) say(plan.reply);
      const facts = lines.filter((l) => FACT_LINE.test(l));
      if (facts.length) say(facts.join(', '));
    }).catch((err) => log('error', { where: 'adapt', message: (err as Error).message }));
  }

  /** the one replan of a request: what the model answers instead runs, else `otherwise` is said */
  function retry(username: string, req: Request, failure: Failure, otherwise: string): void {
    req.replanned = true;
    const reason = failure.reason;
    log('replan', { from: username, reason, step: failure.failed_step });
    chatBusy++;
    gateway.replan(req.line, failure, chatContext(username, true, req.line)).finally(() => { chatBusy--; }).then((plan) => {
      if (latest.get(username) !== req.id) { log('chat_stale', { from: username, replan: true }); return; }
      log('chat_plan', { from: username, source: 'replan', ms: plan?.ms, actions: plan?.actions, rejected: plan?.rejected.length });
      const lines = plan?.actions.length ? execute(username, plan, false, req.line) : [];
      // it already said "on it" for this line: only a reply, a fact or a refusal is worth saying now
      const said = lines.filter((l) => FACT_LINE.test(l));
      if (plan?.reply) say(plan.reply);
      if (said.length) say(said.join(', '));
      else if (!plan?.reply && !plan?.actions.length) say(otherwise);
    }).catch((err) => { log('error', { where: 'replan', message: (err as Error).message }); say(otherwise); });
  }

  async function onChat(username: string, message: string) {
    if (!bot.tasks || !bot.entity) return;
    const id = ++seq;
    latest.set(username, id);
    lastLine.set(username, message.slice(0, 160));
    const now = Date.now();
    const others = Object.keys(bot.players).filter((n) => n !== bot.username);
    const inConversation = now - (lastExchange.get(username) ?? 0) < 60_000;
    // turn to whoever is talking to us when the line arrives, not after the model answers (a player
    // looks up as soon as they're spoken to); movement replaces this with its own camera
    const speaking = bot.players[username]?.entity;
    const forUs = !addressedToOther(message, { self: bot.username, speaker: username, players: others })
      && (inConversation || others.length <= 1 || mentions(message, bot.username));
    if (speaking && forUs && speaking.position.distanceTo(bot.entity.position) <= 16) bot.locomotion.attend(speaking, true);
    chatBusy++;
    const ctx = chatContext(username, inConversation, message);
    const plan = await gateway.interpret(message, ctx).finally(() => { chatBusy--; });
    log('chat_plan', { from: username, source: plan.source, ms: plan.ms, actions: plan.actions, rejected: plan.rejected.length });
    if (plan.source === 'ignored') return;
    // a newer line from this player while the model was thinking wins
    if (latest.get(username) !== id) { log('chat_stale', { from: username }); return; }
    lastExchange.set(username, Date.now());
    lastPartner = username;
    bot.mind?.engaged();
    if (plan.source === 'model' && plan.actions.length) requests.set(username, { line: message, id, replanned: false });
    for (const n of plan.notices) say(n);
    // a step the validator refused (malformed JSON, a missing field) with nothing else to do gets the same one retry, with the validator's reason
    const refused = plan.source === 'model' && !plan.actions.length ? plan.rejected[0] : undefined;
    if (refused && gateway.status === 'ok') {
      const req = { line: message, id, replanned: false };
      requests.set(username, req);
      const args = refused.call?.args as { program?: unknown } | undefined;
      const program = refused.call?.name === 'run' ? args?.program ?? null : `${String(refused.call?.name).slice(0, 20)} ${JSON.stringify(args ?? null).slice(0, 1200)}`;
      retry(username, req, { program, reason: `invalid: ${refused.error}` }, "I can't do that");
      return;
    }
    const before = bot.tasks.arbiter.find((t) => t.slot === 'directive')?.id;
    const lines = execute(username, plan, false, message);
    const after = bot.tasks.arbiter.find((t) => t.slot === 'directive')?.id;
    if (plan.source === 'model') experience.decision({ source: 'chat', trigger: [`${username}: ${message}`], observation: ctx, decision: { actions: plan.actions, reply: plan.reply, rejected: plan.rejected.length }, outcome: after !== before ? 'acted' : plan.reply || lines.length ? 'said' : 'nothing' }, after !== before ? after : undefined);
    if (refusal && plan.source === 'model' && plan.actions.length === 1 && gateway.status === 'ok') {
      const req = { line: message, id, replanned: false };
      requests.set(username, req);
      retry(username, req, { program: `${refusal.call.tool} ${JSON.stringify(refusal.call.args).slice(0, 600)}`, reason: refusal.reason }, "I can't see a chest around here");
      return;
    }
    if (plan.reply) {
      say(plan.reply);
      for (const l of lines) if (FACT_LINE.test(l)) say(l); // facts and refusals, not acknowledgements
    } else if (lines.length) {
      say(lines.join(', '));
    } else if (plan.source !== 'model' && /^(hi|hey|hello|yo|sup|hiya|howdy)\b/i.test(message.trim())) {
      // answer a greeting once; greeted again soon after, just look at them (no echo)
      if (now - (lastGreet.get(username) ?? 0) > 30_000) say(`hey ${username}`);
      lastGreet.set(username, now);
    }
  }

  bot.on('chat', (username, message) => {
    if (username === bot.username) return;
    log('chat', { from: username, message });
    if (bot.tasks?.hands.awaitsChat(username, message)) { log('chat_cue', { from: username }); return; } // a program's cue
    bot.mind?.note(`${username} said in chat: ${message.slice(0, 120)}`);
    onChat(username, message).catch((err) => log('error', { where: 'chat', message: (err as Error).message }));
  });

  bot.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason);
    log('kicked', { reason: text });
    if (text.includes('duplicate_login')) console.error(`${opts.username} was disconnected because another copy of the bot logged in with the same name (only one "npm run bot" at a time).`);
  });
  bot.on('error', (err) => log('error', { message: err.message }));
  bot.on('end', (reason) => log('end', { reason }));
  return bot;
}

/** a player's line that went to the model: its one replan, and the changes it was adapted to while running */
interface Request { line: string; id: number; replanned: boolean; adapted?: Set<ChangeKind>; adapting?: boolean }

/** an item name as a player would type it ("log" -> "logs", "wooden_pickaxe" -> "wooden pickaxe") */
export function itemWords(item: string): string {
  if (item === '*') return 'everything';
  return FAMILIES[item] ? (item.endsWith('s') ? item : `${item}s`) : item.replace(/_/g, ' ');
}
